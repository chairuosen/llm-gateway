/**
 * Log Detail Component
 * Displays detailed information of a request log, including request/response body, headers, etc.
 */

"use client";

import React, { useRef, useEffect, useMemo, useState } from "react";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertCircle,
  ArrowRight,
  Bug,
  Check,
  Clock,
  Columns,
  Copy,
  Loader2,
  Play,
  RotateCcw,
  Rows,
  Server,
  Shield,
  Terminal,
  User,
  FlaskConical,
  WrapText,
  Waves,
} from "lucide-react";
import { RequestLogDetail } from "@/types";
import {
  copyToClipboard,
  formatDateTime,
  formatDuration,
  formatUsd,
} from "@/lib/utils";
import { ConfirmDialog, JsonViewer, TokenCount } from "@/components/common";
import {
  StreamJsonViewer,
  isStreamPayload,
} from "@/components/common/StreamJsonViewer";
import { useTranslations } from "next-intl";
import { getStoredAdminToken } from "@/lib/api/client";
import { getConvertedRequest } from "@/lib/api/logs";
import { PromptView, hasPromptContent } from "./PromptView";

// ─── Conversation Preview Helpers ──────────────────────────────────────────

interface _MsgContentPart {
  type: string;
  text?: string;
  image_url?: { url: string };
  content?: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [k: string]: any;
}

interface _ChatMsg {
  role: string;
  content?: string | _MsgContentPart[] | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tool_calls?: any[];
  tool_call_id?: string;
}

function _getLastUserMsg(messages: unknown): _ChatMsg | null {
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as _ChatMsg;
    if (m.role === "user" || m.role === "tool") return m;
  }
  return null;
}

interface _AssistantMsg {
  content: string | null;
  tool_calls: unknown[];
  thinking: string | null;
}

function _extractAssistantMsg(body: unknown): _AssistantMsg | null {
  if (!body) return null;

  // Non-streaming JSON — OpenAI format
  if (typeof body === "object" && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    // OpenAI: { choices: [{ message: { content, tool_calls } }] }
    if (Array.isArray(b.choices) && b.choices.length > 0) {
      const msg = (b.choices[0] as Record<string, unknown>).message as
        | Record<string, unknown>
        | undefined;
      if (msg)
        return {
          content: (msg.content as string | null) ?? null,
          tool_calls: (msg.tool_calls as unknown[]) ?? [],
          thinking: null,
        };
    }
    // Anthropic non-stream: { content: [{ type, text } | { type, name, input }] }
    if (Array.isArray(b.content)) {
      return _extractAnthropicContent(b.content);
    }
  }

  // Streaming SSE
  if (isStreamPayload(body)) {
    const text = typeof body === "string" ? body : "";
    // Detect Anthropic SSE by presence of "event:" lines
    if (/^event:/m.test(text)) {
      return _extractAnthropicStream(text);
    }
    return _extractOpenAIStream(text);
  }
  return null;
}

function _extractAnthropicContent(blocks: unknown[]): _AssistantMsg {
  let text = "";
  let thinking = "";
  const tool_calls: unknown[] = [];
  for (const blk of blocks) {
    const b = blk as Record<string, unknown>;
    if (b.type === "thinking") thinking += (b.thinking as string) ?? "";
    if (b.type === "text") text += (b.text as string) ?? "";
    if (b.type === "tool_use") {
      tool_calls.push({
        id: b.id,
        function: {
          name: b.name,
          arguments:
            typeof b.input === "string"
              ? b.input
              : JSON.stringify(b.input ?? {}, null, 2),
        },
      });
    }
  }
  return { content: text || null, tool_calls, thinking: thinking || null };
}

function _extractAnthropicStream(text: string): _AssistantMsg {
  let content = "";
  let thinking = "";
  const tcMap: Record<
    number,
    { id: string; name: string; input_json: string }
  > = {};

  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^data:\s*(.+)$/);
    if (!m) continue;
    try {
      const ev = JSON.parse(m[1].trim());
      if (ev.type === "content_block_start") {
        if (ev.content_block?.type === "tool_use") {
          tcMap[ev.index as number] = {
            id: ev.content_block.id,
            name: ev.content_block.name,
            input_json: "",
          };
        }
      }
      if (ev.type === "content_block_delta") {
        const d = ev.delta as Record<string, unknown>;
        if (d.type === "text_delta") content += (d.text as string) ?? "";
        if (d.type === "thinking_delta") thinking += (d.thinking as string) ?? "";
        if (d.type === "input_json_delta")
          tcMap[ev.index as number].input_json +=
            (d.partial_json as string) ?? "";
      }
    } catch {
      /* skip */
    }
  }

  const tool_calls = Object.values(tcMap).map((tc) => ({
    id: tc.id,
    function: { name: tc.name, arguments: tc.input_json },
  }));
  return { content: content || null, tool_calls, thinking: thinking || null };
}

function _extractOpenAIStream(text: string): _AssistantMsg {
  let content = "";
  const tcMap: Record<
    number,
    { id?: string; function: { name: string; arguments: string } }
  > = {};

  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^data:\s*(.+)$/);
    if (!m) continue;
    const p = m[1].trim();
    if (p === "[DONE]") continue;
    try {
      const chunk = JSON.parse(p);
      const delta = chunk?.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === "string") content += delta.content;
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx: number = tc.index ?? 0;
          if (!tcMap[idx])
            tcMap[idx] = {
              id: tc.id,
              function: { name: tc.function?.name ?? "", arguments: "" },
            };
          else {
            if (tc.id) tcMap[idx].id = tc.id;
            if (tc.function?.name)
              tcMap[idx].function.name += tc.function.name;
          }
          if (tc.function?.arguments)
            tcMap[idx].function.arguments += tc.function.arguments;
        }
      }
    } catch {
      /* skip */
    }
  }
  return {
    content: content || null,
    tool_calls: Object.values(tcMap),
    thinking: null,
  };
}

/**
 * Parse <thinking>...</thinking> markers from live content text.
 * Returns { thinking, text } with markers stripped.
 */
function _parseLiveContent(raw: string): { thinking: string | null; text: string } {
  const match = raw.match(/^<thinking>\n([\s\S]*?)\n<\/thinking>(?:\n\n([\s\S]*))?$/);
  if (match) {
    return { thinking: match[1] ?? null, text: match[2] ?? "" };
  }
  // Thinking-only (stream still in progress, text not yet started)
  const thinkingOnly = raw.match(/^<thinking>\n([\s\S]*)$/);
  if (thinkingOnly) {
    return { thinking: thinkingOnly[1] ?? null, text: "" };
  }
  return { thinking: null, text: raw };
}

function _renderUserContent(msg: _ChatMsg): React.ReactNode {
  const { content, role, tool_call_id } = msg;

  if (role === "tool") {
    const text =
      typeof content === "string"
        ? content
        : JSON.stringify(content, null, 2);
    return (
      <div>
        {tool_call_id && (
          <div className="mb-1 font-mono text-xs text-muted-foreground">
            id: {tool_call_id}
          </div>
        )}
        <pre className="whitespace-pre-wrap break-words rounded bg-muted/50 p-2 font-mono text-xs">
          {text}
        </pre>
      </div>
    );
  }

  if (typeof content === "string") {
    return <p className="whitespace-pre-wrap break-words">{content}</p>;
  }

  if (Array.isArray(content)) {
    return (
      <div className="space-y-2">
        {content.map((part, i) => {
          if (part.type === "text") {
            return (
              <p key={i} className="whitespace-pre-wrap break-words">
                {part.text}
              </p>
            );
          }
          if (part.type === "image_url") {
            const url = (part.image_url?.url as string) ?? "";
            return (
              <div
                key={i}
                className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs text-muted-foreground"
              >
                [image{url && !url.startsWith("data:") ? `: ${url}` : ""}]
              </div>
            );
          }
          if (part.type === "tool_result" || part.type === "tool_use") {
            const inner =
              typeof part.content === "string"
                ? part.content
                : JSON.stringify(part.content, null, 2);
            return (
              <pre
                key={i}
                className="whitespace-pre-wrap break-words rounded bg-muted/50 p-2 font-mono text-xs"
              >
                {inner}
              </pre>
            );
          }
          return (
            <span key={i} className="text-xs text-muted-foreground">
              [{part.type}]
            </span>
          );
        })}
      </div>
    );
  }

  return <span className="text-xs text-muted-foreground">—</span>;
}


interface LogDetailProps {
  /** Log data */
  log: RequestLogDetail | null;
}

interface DebugSection {
  title: string;
  language: "json" | "text";
  content: unknown;
}

const RETRY_TIMEOUT_MS = 5 * 60 * 1000;

const MAX_DEBUG_FIELD_LENGTH = 200;

function truncateDebugValue(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.length <= MAX_DEBUG_FIELD_LENGTH) return value;
    return `${value.slice(0, MAX_DEBUG_FIELD_LENGTH)}... [truncated ${
      value.length - MAX_DEBUG_FIELD_LENGTH
    } chars]`;
  }

  if (Array.isArray(value)) {
    return value.map((item) => truncateDebugValue(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, truncateDebugValue(item)]),
    );
  }

  return value;
}

function renderMarkdownCodeLine(line: string, key: string) {
  if (line.startsWith("```")) {
    return (
      <div key={key}>
        <span className="text-emerald-300">{line || " "}</span>
      </div>
    );
  }

  if (line.startsWith("# ")) {
    return (
      <div key={key}>
        <span className="text-sky-300">{line || " "}</span>
      </div>
    );
  }

  if (line.startsWith("## ")) {
    return (
      <div key={key}>
        <span className="text-cyan-300">{line || " "}</span>
      </div>
    );
  }

  return (
    <div key={key}>
      <span>{line || " "}</span>
    </div>
  );
}

function resolveOriginalRequestUrl(
  requestUrl: string | undefined,
  requestPath: string | undefined,
  requestHeaders: Record<string, string> | undefined,
  clientOrigin: string | null,
) {
  if (requestUrl) return requestUrl;
  if (!requestPath) return null;

  const forwardedProto =
    requestHeaders?.["x-forwarded-proto"] || requestHeaders?.["X-Forwarded-Proto"];
  const forwardedHost =
    requestHeaders?.["x-forwarded-host"] || requestHeaders?.["X-Forwarded-Host"];
  const host = requestHeaders?.host || requestHeaders?.Host;
  const origin = requestHeaders?.origin || requestHeaders?.Origin;

  const baseUrl =
    (forwardedProto && forwardedHost && `${forwardedProto}://${forwardedHost}`) ||
    (host && `${forwardedProto || "http"}://${host}`) ||
    origin ||
    clientOrigin;

  if (!baseUrl) return requestPath;

  try {
    return new URL(requestPath, baseUrl).toString();
  } catch {
    return requestPath;
  }
}

/**
 * Log Detail Component
 */
export function LogDetail({ log }: LogDetailProps) {
  const t = useTranslations("logs");
  const tc = useTranslations("common");
  const [activeTab, setActiveTab] = useState<
    "prompt" | "request" | "response" | "headers"
  >("prompt");
  const [layout, setLayout] = useState<"vertical" | "horizontal">("vertical");
  const [traceCopied, setTraceCopied] = useState(false);
  const [originalCurlCopied, setOriginalCurlCopied] = useState(false);
  const [convertedCurlCopied, setConvertedCurlCopied] = useState(false);
  // Full (non-truncated) converted upstream request body, reconstructed on
  // demand from the server. Falls back to log.converted_request_body when not
  // yet loaded or when reconstruction fails.
  const [fullConvertedBody, setFullConvertedBody] = useState<Record<
    string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  > | null>(null);
  const [fullConvertedUrl, setFullConvertedUrl] = useState<string | null>(null);
  const [debugDialogOpen, setDebugDialogOpen] = useState(false);
  const [debugCopied, setDebugCopied] = useState(false);
  const [retryConfirmOpen, setRetryConfirmOpen] = useState(false);
  const [retryDialogOpen, setRetryDialogOpen] = useState(false);
  const [retryWrapLines, setRetryWrapLines] = useState(false);
  const [retryStreamContent, setRetryStreamContent] = useState("");
  const [retryLoading, setRetryLoading] = useState(false);
  const [retryIsStreamingResult, setRetryIsStreamingResult] = useState(false);
  const [retryResult, setRetryResult] = useState<{
    response_status: number;
    response_body?: unknown;
    new_log_id?: number | null;
  } | null>(null);
  const [retryErrorMessage, setRetryErrorMessage] = useState<string | null>(null);
  const [clientOrigin, setClientOrigin] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setClientOrigin(window.location.origin);
  }, []);

  // Reconstruct the full converted upstream request body for the current log.
  // The stored body is truncated for storage, so we fetch the complete one
  // and use it for both the JSON display and "Copy as cURL".
  const logId = log?.id;
  const hasConvertedBody = Boolean(log?.converted_request_body);
  useEffect(() => {
    setFullConvertedBody(null);
    setFullConvertedUrl(null);
    if (!logId || !hasConvertedBody) return;
    let cancelled = false;
    getConvertedRequest(logId)
      .then((res) => {
        if (cancelled) return;
        if (res.converted_request_body) {
          setFullConvertedBody(res.converted_request_body);
        }
        if (res.upstream_url) {
          setFullConvertedUrl(res.upstream_url);
        }
      })
      .catch(() => {
        // Reconstruction failed (e.g. detail expired, provider removed).
        // Fall back to the stored truncated body silently.
      });
    return () => {
      cancelled = true;
    };
  }, [logId, hasConvertedBody]);

  const liveContentRef = useRef<HTMLPreElement>(null);

  // Auto-scroll live content to bottom as new text arrives
  useEffect(() => {
    if (liveContentRef.current) {
      liveContentRef.current.scrollTop = liveContentRef.current.scrollHeight;
    }
  }, [log?.live_content]);

  const responseStatus = log?.response_status;
  const statusVariant = useMemo<BadgeProps["variant"]>(() => {
    const status = responseStatus;
    if (status === null || status === undefined) return "outline";
    if (status >= 200 && status < 300) return "success";
    if (status >= 400 && status < 500) return "warning";
    if (status >= 500) return "error";
    return "outline";
  }, [responseStatus]);

  // Whether the request body can be rendered as a friendly chat/prompt view.
  const showPromptTab = useMemo(
    () => hasPromptContent(log?.request_body, log?.request_protocol),
    [log?.request_body, log?.request_protocol],
  );
  // The Prompt tab is the default; fall back to Request when it is unavailable.
  useEffect(() => {
    if (!showPromptTab && activeTab === "prompt") {
      setActiveTab("request");
    }
  }, [showPromptTab, activeTab]);

  const modelMapping = useMemo(() => {
    const requestedModel = log?.requested_model;
    const resolvedModel = log?.resolved_model;
    const targetModel = log?.target_model;
    const route = [requestedModel, resolvedModel, targetModel].reduce<string[]>(
      (models, model) => {
        if (model && models[models.length - 1] !== model) models.push(model);
        return models;
      },
      [],
    );
    return route.length > 0 ? route.join(" → ") : "-";
  }, [log?.requested_model, log?.resolved_model, log?.target_model]);

  const originalRequestUrl = useMemo(
    () =>
      resolveOriginalRequestUrl(
        log?.request_url,
        log?.request_path,
        log?.request_headers,
        clientOrigin,
      ),
    [clientOrigin, log?.request_headers, log?.request_path, log?.request_url],
  );

  // Token usage details - only show fields with non-zero values
  const tokenUsageItems = useMemo(() => {
    const details = log?.usage_details;
    if (!details) return [];

    const labelMap: Record<string, string> = {
      cached_tokens: t("detail.tokenUsage.cachedTokens"),
      cache_creation_input_tokens: t("detail.tokenUsage.cacheCreation"),
      cache_read_input_tokens: t("detail.tokenUsage.cacheRead"),
      input_audio_tokens: t("detail.tokenUsage.inputAudio"),
      output_audio_tokens: t("detail.tokenUsage.outputAudio"),
      input_image_tokens: t("detail.tokenUsage.inputImage"),
      output_image_tokens: t("detail.tokenUsage.outputImage"),
      input_video_tokens: t("detail.tokenUsage.inputVideo"),
      output_video_tokens: t("detail.tokenUsage.outputVideo"),
      reasoning_tokens: t("detail.tokenUsage.reasoning"),
      tool_tokens: t("detail.tokenUsage.toolTokens"),
    };

    return Object.entries(labelMap)
      .filter(([key]) => {
        const value = details[key];
        return typeof value === "number" && value > 0;
      })
      .map(([key, label]) => ({
        key,
        label,
        value: details[key] as number,
      }));
  }, [log?.usage_details, t]);

  const handleCopyTraceId = async () => {
    const traceId = log?.trace_id;
    if (!traceId) return;
    const ok = await copyToClipboard(traceId);
    if (!ok) return;
    setTraceCopied(true);
    setTimeout(() => setTraceCopied(false), 1500);
  };

  const handleCopyOriginalAsCurl = async () => {
    if (!log) return;
    const method = (log.request_method || "POST").toUpperCase();
    const url = originalRequestUrl || "<URL>";
    const body = JSON.stringify(log.request_body || {}, null, 2);
    const lines = [
      `curl -X ${method} '${url}'`,
      `  -H 'Content-Type: application/json'`,
      `  -H 'Authorization: Bearer YOUR_AUTH_TOKEN'`,
      `  -d '${body.replace(/'/g, "'\\''")}'`,
    ];
    const curl = lines.join(" \\\n");
    const ok = await copyToClipboard(curl);
    if (!ok) return;
    setOriginalCurlCopied(true);
    setTimeout(() => setOriginalCurlCopied(false), 1500);
  };

  const handleCopyConvertedAsCurl = async () => {
    const convertedBody = fullConvertedBody ?? log?.converted_request_body;
    if (!convertedBody) return;
    const method = (log?.request_method || "POST").toUpperCase();
    const url = fullConvertedUrl || log?.upstream_url || "<URL>";
    const body = JSON.stringify(convertedBody, null, 2);
    const lines = [
      `curl -X ${method} '${url}'`,
      `  -H 'Content-Type: application/json'`,
      `  -H 'Authorization: Bearer YOUR_AUTH_TOKEN'`,
      `  -d '${body.replace(/'/g, "'\\''")}'`,
    ];
    const curl = lines.join(" \\\n");
    const ok = await copyToClipboard(curl);
    if (!ok) return;
    setConvertedCurlCopied(true);
    setTimeout(() => setConvertedCurlCopied(false), 1500);
  };

  const handleOpenPlayground = () => {
    if (!log?.id || typeof window === "undefined") return;
    const currentLocation = `${window.location.pathname}${window.location.search}`;
    window.location.href =
      `/playground?id=${encodeURIComponent(String(log.id))}` +
      `&returnTo=${encodeURIComponent(currentLocation)}`;
  };

  const debugSections = useMemo<DebugSection[]>(() => {
    if (!log) return [];

    return [
      {
        title: t("detail.debugSections.userRequestUrl"),
        language: "text",
        content: `${(log.request_method || "POST").toUpperCase()} ${originalRequestUrl || "-"}`,
      },
      {
        title: t("detail.debugSections.userRequestBody"),
        language: "json",
        content: truncateDebugValue(log.request_body || {}),
      },
      {
        title: t("detail.debugSections.userResponseBody"),
        language: "json",
        content: truncateDebugValue(log.response_body || {}),
      },
      {
        title: t("detail.debugSections.forwardedRequest"),
        language: "json",
        content: {
          method: (log.request_method || "POST").toUpperCase(),
          url: log.upstream_url || null,
          body: truncateDebugValue(log.converted_request_body || {}),
        },
      },
      {
        title: t("detail.debugSections.forwardedResponse"),
        language: "json",
        content: truncateDebugValue(log.upstream_response_body || {}),
      },
      {
        title: t("detail.debugSections.requestHeaders"),
        language: "json",
        content: truncateDebugValue(log.request_headers || {}),
      },
      {
        title: t("detail.debugSections.responseHeaders"),
        language: "json",
        content: truncateDebugValue(log.response_headers || {}),
      },
      {
        title: t("detail.debugSections.failure"),
        language: "json",
        content: {
          error_info: log.error_info || null,
          status: log.response_status ?? null,
          retry_count: log.retry_count ?? 0,
          trace_id: log.trace_id || null,
          user_id: log.user_id || null,
          provider: log.provider_name || null,
          requested_model: log.requested_model || null,
          target_model: log.target_model || null,
          request_protocol: log.request_protocol || null,
          supplier_protocol: log.supplier_protocol || null,
          request_time: log.request_time || null,
        },
      },
    ];
  }, [log, originalRequestUrl, t]);

  const debugMarkdown = useMemo(() => {
    if (!log) return "";

    return [
      `# ${t("detail.debugDialogTitle")}`,
      "",
      t("detail.debugDialogDescription"),
      "",
      ...debugSections.flatMap((section) => [
        `## ${section.title}`,
        "",
        `\`\`\`${section.language}`,
        section.language === "json"
          ? JSON.stringify(section.content, null, 2)
          : String(section.content ?? "-"),
        "```",
        "",
      ]),
    ].join("\n");
  }, [debugSections, log, t]);

  const handleCopyDebugMarkdown = async () => {
    if (!debugMarkdown) return;
    const ok = await copyToClipboard(debugMarkdown);
    if (!ok) return;
    setDebugCopied(true);
    setTimeout(() => setDebugCopied(false), 1500);
  };

  const handleRetryRequest = async () => {
    if (!log?.id) return;
    setRetryDialogOpen(true);
    setRetryWrapLines(false);
    setRetryStreamContent("");
    setRetryIsStreamingResult(Boolean(log.is_stream));
    setRetryResult(null);
    setRetryErrorMessage(null);
    setRetryLoading(true);

    try {
      const token = getStoredAdminToken();
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => {
        controller.abort();
      }, RETRY_TIMEOUT_MS);
      try {
        const response = await fetch(`/api/admin/logs/${log.id}/retry`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: controller.signal,
        });

        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(errorText || t("detail.retryFailed"));
        }

        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("text/event-stream")) {
          const reader = response.body?.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let streamedContent = "";
          if (!reader) {
            throw new Error(t("detail.retryFailed"));
          }

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            let separatorIndex = buffer.indexOf("\n\n");
            while (separatorIndex >= 0) {
              const rawEvent = buffer.slice(0, separatorIndex);
              buffer = buffer.slice(separatorIndex + 2);

              const lines = rawEvent.split(/\r?\n/);
              const eventType =
                lines.find((line) => line.startsWith("event:"))?.slice(6).trim() ||
                "message";
              const dataPayload = lines
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trim())
                .join("\n");

              if (dataPayload) {
                const payload = JSON.parse(dataPayload) as {
                  content?: string;
                  response_status?: number;
                  new_log_id?: number | null;
                };

                if (eventType === "status") {
                  setRetryResult((current) => ({
                    response_status:
                      payload.response_status ?? current?.response_status ?? 0,
                    response_body: current?.response_body,
                    new_log_id: current?.new_log_id,
                  }));
                } else if (eventType === "chunk") {
                  const chunk = payload.content || "";
                  streamedContent += chunk;
                  setRetryStreamContent(streamedContent);
                } else if (eventType === "done") {
                  setRetryResult({
                    response_status: payload.response_status ?? 0,
                    response_body: streamedContent,
                    new_log_id: payload.new_log_id ?? null,
                  });
                }
              }

              separatorIndex = buffer.indexOf("\n\n");
            }
          }
        } else {
          const result = await response.json();
          setRetryIsStreamingResult(false);
          setRetryResult(result);
        }
      } finally {
        window.clearTimeout(timeoutId);
      }
    } catch (error) {
      setRetryErrorMessage(
        error instanceof Error && error.name === "AbortError"
          ? t("detail.retryTimeout")
          : error instanceof Error
            ? error.message
            : t("detail.retryFailed"),
      );
    } finally {
      setRetryLoading(false);
    }
  };

  const handleOpenRetriedLog = () => {
    const newLogId = retryResult?.new_log_id;
    if (!newLogId || typeof window === "undefined") return;
    const currentLocation = `${window.location.pathname}${window.location.search}`;
    window.location.href =
      `/logs/detail?id=${encodeURIComponent(String(newLogId))}` +
      `&returnTo=${encodeURIComponent(currentLocation)}`;
  };

  const previewUserMsg = useMemo(
    () => log ? _getLastUserMsg(log.request_body?.messages) : null,
    [log],
  );
  const previewAssistantMsg = useMemo(
    () => log ? _extractAssistantMsg(log.response_body) : null,
    [log],
  );


  const tabButtonClass = (tab: typeof activeTab) =>
    `inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
      activeTab === tab
        ? "bg-background text-foreground shadow-sm"
        : "text-muted-foreground hover:text-foreground"
    }`;

  const renderPayloadViewer = (payload: unknown, maxHeight: string) => {
    if (isStreamPayload(payload)) {
      return (
        <StreamJsonViewer
          data={payload}
          defaultRawView
          defaultWrapLines
          maxHeight={maxHeight}
        />
      );
    }
    return (
      <JsonViewer
        data={payload}
        defaultRawView
        defaultWrapLines
        maxHeight={maxHeight}
      />
    );
  };

  if (!log) return null;

  const detailExpired = log.detail_available === false;
  // Whether any heavy payload (bodies/headers) is present. When an API Key has
  // detail logging disabled, all of these are empty, so we hide the payload card
  // and its empty request/response/header viewers entirely.
  const hasHeaders = (headers?: Record<string, string>) =>
    Boolean(headers && Object.keys(headers).length > 0);
  const hasPayloadDetail = Boolean(
    log.request_body ||
      log.response_body ||
      log.converted_request_body ||
      log.upstream_response_body ||
      hasHeaders(log.request_headers) ||
      hasHeaders(log.response_headers),
  );
  const retryUnsupported =
    detailExpired ||
    !log.request_path ||
    !log.api_key_id ||
    log.request_body === null ||
    log.request_body === undefined ||
    (typeof log.request_body === "object" &&
      log.request_body !== null &&
      "_files" in log.request_body);
  const retryUnsupportedReason = detailExpired
    ? t("detail.detailExpiredRetryUnsupported")
    : t("detail.retryUnsupported");
  const playgroundDisabled =
    detailExpired || log.request_body === null || log.request_body === undefined;
  const curlDisabled =
    detailExpired || log.request_body === null || log.request_body === undefined;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <CardTitle className="text-base">
                {t("detail.overview")}
              </CardTitle>
              <div className="mt-1 text-sm text-muted-foreground">
                {t("detail.overviewDescription")}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:justify-end">
              {log.is_stream && (
                <span title={t("list.streamRequest")}>
                  <Waves
                    className="h-4 w-4 text-blue-500"
                    suppressHydrationWarning
                  />
                </span>
              )}
              <Badge variant={statusVariant}>
                {log.response_status ?? t("unknown")}
              </Badge>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">
                {t("detail.traceId")}
              </div>
              <div className="truncate font-mono text-sm" title={log.trace_id}>
                {log.trace_id || "-"}
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-8 gap-1 px-2"
              onClick={handleCopyTraceId}
              disabled={!log.trace_id}
            >
              {traceCopied ? (
                <>
                  <Check
                    className="h-3.5 w-3.5 text-green-600"
                    suppressHydrationWarning
                  />
                  <span className="text-green-600">{t("detail.copied")}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" suppressHydrationWarning />
                  <span>{t("detail.copy")}</span>
                </>
              )}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5">
            <div className="flex items-start gap-2">
              <Clock
                className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="min-w-0">
                <div className="text-muted-foreground">
                  {t("detail.requestTime")}
                </div>
                <div
                  className="truncate font-medium"
                  title={formatDateTime(log.request_time, {
                    showTime: true,
                    showSeconds: true,
                  })}
                >
                  {formatDateTime(log.request_time)}
                </div>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Server
                className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="min-w-0">
                <div className="text-muted-foreground">
                  {t("detail.provider")}
                </div>
                <div className="truncate font-medium" title={log.provider_name}>
                  {log.provider_name || "-"}
                </div>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Shield
                className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="min-w-0">
                <div className="text-muted-foreground">
                  {t("detail.apiKey")}
                </div>
                <div className="truncate font-medium" title={log.api_key_name}>
                  {log.api_key_name || "-"}
                  {log.api_key_id ? (
                    <span className="text-muted-foreground">
                      {" "}
                      ({log.api_key_id})
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Play
                className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="min-w-0">
                <div className="text-muted-foreground">
                  {t("detail.modelMapping")}
                </div>
                <div className="truncate font-medium" title={modelMapping}>
                  {modelMapping}
                </div>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <User
                className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="min-w-0">
                <div className="text-muted-foreground">
                  {t("detail.userId")}
                </div>
                <div className="truncate font-medium" title={log.user_id}>
                  {log.user_id || "-"}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-lg border bg-muted/30 p-3">
            <div className="mb-2 text-sm font-medium">
              {t("detail.metrics")}
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-7">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("detail.ttfb")}
                </span>
                <span className="font-medium">
                  {formatDuration(log.first_byte_delay_ms)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("detail.total")}
                </span>
                <span className="font-medium">
                  {formatDuration(log.total_time_ms || 0)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("detail.input")}
                </span>
                <span className="font-medium">
                  <TokenCount value={log.input_tokens ?? 0} />
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("detail.output")}
                </span>
                <span className="font-medium">
                  <TokenCount value={log.output_tokens ?? 0} />
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("detail.retries")}
                </span>
                <span className="font-medium">{log.retry_count ?? 0}</span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">
                  {t("detail.tokens")}
                </span>
                <span className="font-medium">
                  <TokenCount
                    value={(log.input_tokens ?? 0) + (log.output_tokens ?? 0)}
                  />
                </span>
              </div>
              <div
                className="flex items-center justify-between gap-2"
                title={t("detail.costTooltip", {
                  input: formatUsd(log.input_cost),
                  output: formatUsd(log.output_cost),
                  cacheCreation: formatUsd(log.cache_creation_cost),
                })}
              >
                <span className="text-muted-foreground">
                  {t("detail.cost")}
                </span>
                <span className="font-medium font-mono">
                  {formatUsd(log.total_cost)}
                </span>
              </div>
            </div>
          </div>

          {(log.input_cost != null || log.cache_creation_cost != null || log.cached_input_cost != null) && (
            <div className="rounded-lg border bg-muted/30 p-3">
              <div className="mb-2 text-sm font-medium">
                {t("detail.costBreakdown")}
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-5">
                {log.input_cost != null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t("detail.costBreakdownInput")}</span>
                    <span className="font-medium font-mono">{formatUsd(log.input_cost)}</span>
                  </div>
                )}
                {log.output_cost != null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t("detail.costBreakdownOutput")}</span>
                    <span className="font-medium font-mono">{formatUsd(log.output_cost)}</span>
                  </div>
                )}
                {(log.cached_input_cost ?? 0) > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t("detail.costBreakdownCachedInput")}</span>
                    <span className="font-medium font-mono">{formatUsd(log.cached_input_cost)}</span>
                  </div>
                )}
                {(log.cached_output_cost ?? 0) > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t("detail.costBreakdownCachedOutput")}</span>
                    <span className="font-medium font-mono">{formatUsd(log.cached_output_cost)}</span>
                  </div>
                )}
                {(log.cache_creation_cost ?? 0) > 0 && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t("detail.costBreakdownCacheCreation")}</span>
                    <span className="font-medium font-mono">{formatUsd(log.cache_creation_cost)}</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {tokenUsageItems.length > 0 && (
            <div className="rounded-lg border bg-muted/30 p-3">
              <div className="mb-2 text-sm font-medium">
                {t("detail.tokenUsageDetails")}
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
                {tokenUsageItems.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between gap-2"
                  >
                    <span className="text-muted-foreground">{item.label}</span>
                    <span className="font-medium">
                      <TokenCount value={item.value} />
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-lg border bg-muted/30 p-3">
            <div className="mb-2 text-sm font-medium">
              {t("detail.requestFlow")}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <div className="inline-flex items-center rounded-md border bg-background px-2 py-1">
                <span className="text-muted-foreground">
                  {t("detail.apiKey")}
                </span>
                <span className="ml-2 font-medium">
                  {log.api_key_name || "-"}
                </span>
              </div>
              <ArrowRight
                className="h-4 w-4 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="inline-flex items-center rounded-md border bg-background px-2 py-1">
                <span className="text-muted-foreground">
                  {t("detail.userId")}
                </span>
                <span className="ml-2 font-medium">
                  {log.user_id || "-"}
                </span>
              </div>
              <ArrowRight
                className="h-4 w-4 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="inline-flex items-center rounded-md border bg-background px-2 py-1">
                <span className="text-muted-foreground">
                  {t("detail.provider")}
                </span>
                <span className="ml-2 font-medium">
                  {log.provider_name || "-"}
                </span>
              </div>
              <ArrowRight
                className="h-4 w-4 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="inline-flex items-center rounded-md border bg-background px-2 py-1">
                <span className="text-muted-foreground">
                  {t("detail.model")}
                </span>
                <span className="ml-2 font-medium">{modelMapping}</span>
              </div>
              <ArrowRight
                className="h-4 w-4 text-muted-foreground"
                suppressHydrationWarning
              />
              <div className="inline-flex items-center rounded-md border bg-background px-2 py-1">
                <span className="text-muted-foreground">
                  {t("detail.status")}
                </span>
                <span className="ml-2 font-medium">
                  {log.response_status ?? t("unknown")}
                </span>
              </div>
              {log.request_protocol &&
                log.supplier_protocol &&
                log.request_protocol !== log.supplier_protocol && (
                  <>
                    <ArrowRight
                      className="h-4 w-4 text-muted-foreground"
                      suppressHydrationWarning
                    />
                    <div className="inline-flex items-center rounded-md border bg-background px-2 py-1">
                      <span className="text-muted-foreground">
                        {t("detail.protocol")}
                      </span>
                      <span className="ml-2 font-medium">
                        {log.request_protocol} → {log.supplier_protocol}
                      </span>
                    </div>
                  </>
                )}
            </div>
          </div>
        </CardContent>
      </Card>

      {detailExpired && (
        <Card className="border-amber-200 bg-amber-50/70">
          <CardContent className="flex items-start gap-3 p-4 text-sm text-amber-900">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" suppressHydrationWarning />
            <div className="space-y-1">
              <div className="font-medium">{t("detail.detailExpiredTitle")}</div>
              <div>{t("detail.detailExpiredDescription")}</div>
            </div>
          </CardContent>
        </Card>
      )}

      {(log.is_completed === false || log.live_content) && (() => {
        const raw = log.live_content || '';
        const { thinking: liveThinking, text: liveText } = _parseLiveContent(raw);
        const isEmpty = !raw && log.is_completed === false;
        return (
          <Card className="border-blue-200">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base">
                {log.is_completed === false && (
                  <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-blue-500" />
                )}
                实时输出
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 pt-0">
              {isEmpty && (
                <p className="font-mono text-sm text-muted-foreground">等待响应...</p>
              )}
              {liveThinking && (
                <details open={!liveText}>
                  <summary className="cursor-pointer select-none text-xs font-medium text-purple-600">
                    思考过程{log.is_completed === false && !liveText && (
                      <span className="ml-1 animate-pulse">…</span>
                    )}
                  </summary>
                  <pre className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded border border-purple-200 bg-purple-50/50 p-3 font-mono text-xs text-purple-900 dark:bg-purple-950/20 dark:text-purple-200">
                    {liveThinking}
                  </pre>
                </details>
              )}
              {liveText && (
                <pre
                  ref={liveContentRef}
                  className="max-h-96 overflow-y-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-3 font-mono text-sm"
                >
                  {liveText}
                </pre>
              )}
            </CardContent>
          </Card>
        );
      })()}

      {(previewUserMsg ||
        (previewAssistantMsg &&
          (previewAssistantMsg.thinking ||
            previewAssistantMsg.content ||
            (previewAssistantMsg.tool_calls?.length ?? 0) > 0))) && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">
              {t("detail.conversationPreview")}
            </CardTitle>
            <div className="text-sm text-muted-foreground">
              {t("detail.conversationPreviewDescription")}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {previewUserMsg && (
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="mb-2 flex items-center gap-2">
                  <Badge variant="outline" className="font-mono text-xs">
                    {previewUserMsg.role === "tool" ? "tool result" : "user"}
                  </Badge>
                  {previewUserMsg.role === "tool" &&
                    previewUserMsg.tool_call_id && (
                      <span className="font-mono text-xs text-muted-foreground">
                        {previewUserMsg.tool_call_id}
                      </span>
                    )}
                </div>
                <div className="max-h-56 overflow-y-auto text-sm">
                  {_renderUserContent(previewUserMsg)}
                </div>
              </div>
            )}
            {previewAssistantMsg &&
              (previewAssistantMsg.thinking ||
                previewAssistantMsg.content ||
                (previewAssistantMsg.tool_calls?.length ?? 0) > 0) && (
                <div className="rounded-lg border bg-muted/30 p-3">
                  <div className="mb-2">
                    <Badge
                      variant="outline"
                      className="border-blue-300 font-mono text-xs text-blue-600"
                    >
                      assistant
                    </Badge>
                  </div>
                  <div className="space-y-2 text-sm">
                    {previewAssistantMsg.thinking && (
                      <details>
                        <summary className="cursor-pointer select-none text-xs font-medium text-purple-600">
                          思考过程
                        </summary>
                        <pre className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded border border-purple-200 bg-purple-50/50 p-2 font-mono text-xs text-purple-900 dark:bg-purple-950/20 dark:text-purple-200">
                          {previewAssistantMsg.thinking}
                        </pre>
                      </details>
                    )}
                    <div className="max-h-56 space-y-2 overflow-y-auto">
                      {previewAssistantMsg.content && (
                        <p className="whitespace-pre-wrap break-words">
                          {previewAssistantMsg.content}
                        </p>
                      )}
                      {Array.isArray(previewAssistantMsg.tool_calls) &&
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any
                        previewAssistantMsg.tool_calls.map((tc: any, i) => {
                          const name = tc.function?.name || "(unknown)";
                          let args = "";
                          try {
                            args = JSON.stringify(
                              JSON.parse(tc.function?.arguments || "{}"),
                              null,
                              2,
                            );
                          } catch {
                            args = tc.function?.arguments || "";
                          }
                          return (
                            <div
                              key={i}
                              className="rounded border bg-muted/50 p-2 font-mono text-xs"
                            >
                              <div className="mb-1 font-semibold text-blue-600">
                                {name}()
                              </div>
                              <pre className="whitespace-pre-wrap break-words text-muted-foreground">
                                {args}
                              </pre>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </div>
              )}
          </CardContent>
        </Card>
      )}

      {log.error_info && (
        <Card className="border-red-200 bg-red-50/50">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base text-red-700">
              <AlertCircle className="h-4 w-4" suppressHydrationWarning />
              {t("detail.error")}
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="break-words font-mono text-sm text-red-700">
              {log.error_info}
            </div>
          </CardContent>
        </Card>
      )}

      {!hasPayloadDetail && !detailExpired && (
        <Card>
          <CardContent className="flex items-start gap-3 p-4 text-sm text-muted-foreground">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" suppressHydrationWarning />
            <div className="space-y-1">
              <div className="font-medium text-foreground">
                {t("detail.detailNotRecordedTitle")}
              </div>
              <div>{t("detail.detailNotRecordedDescription")}</div>
            </div>
          </CardContent>
        </Card>
      )}

      {hasPayloadDetail && (
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div>
            <CardTitle className="text-base">{t("detail.payload")}</CardTitle>
            <div className="mt-1 text-sm text-muted-foreground">
              {t("detail.payloadDescription")}
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => setRetryConfirmOpen(true)}
              disabled={retryLoading || retryUnsupported}
              title={retryUnsupported ? retryUnsupportedReason : undefined}
            >
              {retryLoading ? (
                <Loader2
                  className="h-4 w-4 animate-spin"
                  suppressHydrationWarning
                />
              ) : (
                <RotateCcw className="h-4 w-4" suppressHydrationWarning />
              )}
              <span>
                {retryLoading
                  ? t("detail.retryRunning")
                  : t("detail.retry")}
              </span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={() => setDebugDialogOpen(true)}
            >
              <Bug className="h-4 w-4" suppressHydrationWarning />
              <span>{t("detail.debug")}</span>
            </Button>
            {(activeTab === "request" || activeTab === "response") && (
              <div className="inline-flex rounded-lg border bg-muted/30 p-1">
                <button
                  onClick={() => setLayout("vertical")}
                  className={`inline-flex items-center rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                    layout === "vertical"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  title={t("detail.verticalLayout")}
                >
                  <Rows className="h-3.5 w-3.5" suppressHydrationWarning />
                </button>
                <button
                  onClick={() => setLayout("horizontal")}
                  className={`inline-flex items-center rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                    layout === "horizontal"
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  title={t("detail.horizontalLayout")}
                >
                  <Columns className="h-3.5 w-3.5" suppressHydrationWarning />
                </button>
              </div>
            )}
            <div className="inline-flex w-full rounded-lg border bg-muted/30 p-1 sm:w-auto">
              {showPromptTab && (
                <button
                  className={tabButtonClass("prompt")}
                  onClick={() => setActiveTab("prompt")}
                >
                  {t("detail.prompt.tab")}
                </button>
              )}
              <button
                className={tabButtonClass("request")}
                onClick={() => setActiveTab("request")}
              >
                {t("detail.request")}
              </button>
              <button
                className={tabButtonClass("response")}
                onClick={() => setActiveTab("response")}
              >
                {t("detail.response")}
              </button>
              <button
                className={tabButtonClass("headers")}
                onClick={() => setActiveTab("headers")}
              >
                {t("detail.headers")}
              </button>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {activeTab === "prompt" && (
            <PromptView
              body={log.request_body}
              protocol={log.request_protocol}
            />
          )}
          {activeTab === "request" && (
            <div
              className={
                layout === "horizontal" && log.converted_request_body
                  ? "grid grid-cols-1 gap-6 lg:grid-cols-2"
                  : "space-y-6"
              }
            >
              {(log.request_url || log.request_path || log.upstream_url) && (
                <div
                  className={
                    layout === "horizontal" && log.converted_request_body
                      ? "col-span-full"
                      : ""
                  }
                >
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                    {originalRequestUrl && (
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-muted-foreground shrink-0">
                          {t("detail.requestUrl")}
                        </span>
                        <code className="truncate font-mono text-xs">
                          {log.request_method && (
                            <span className="font-semibold">
                              {log.request_method}{" "}
                            </span>
                          )}
                          {originalRequestUrl}
                        </code>
                      </div>
                    )}
                    {originalRequestUrl && log.upstream_url && (
                      <ArrowRight
                        className="h-4 w-4 shrink-0 text-muted-foreground"
                        suppressHydrationWarning
                      />
                    )}
                    {log.upstream_url && (
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-muted-foreground shrink-0">
                          {t("detail.upstreamUrl")}
                        </span>
                        <code className="truncate font-mono text-xs">
                          {log.request_method && (
                            <span className="font-semibold">
                              {log.request_method}{" "}
                            </span>
                          )}
                          {log.upstream_url}
                        </code>
                      </div>
                    )}
                  </div>
                </div>
              )}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium">
                    {t("detail.originalRequest")}
                  </div>
                  {log.request_protocol && (
                    <Badge variant="outline" className="font-mono text-xs">
                      {log.request_protocol}
                    </Badge>
                  )}
                </div>
                <JsonViewer
                  data={log.request_body}
                  defaultRawView
                  defaultWrapLines
                  maxHeight={layout === "horizontal" ? "65vh" : "45vh"}
                  extraActions={
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2"
                        onClick={handleOpenPlayground}
                        disabled={playgroundDisabled}
                        title={
                          playgroundDisabled
                            ? t("detail.detailExpiredPlaygroundUnsupported")
                            : undefined
                        }
                      >
                        <FlaskConical
                          className="h-3.5 w-3.5"
                          suppressHydrationWarning
                        />
                        <span>{t("detail.openPlayground")}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2"
                        onClick={handleCopyOriginalAsCurl}
                        disabled={curlDisabled}
                        title={
                          curlDisabled
                            ? t("detail.detailExpiredCurlUnsupported")
                            : undefined
                        }
                      >
                        {originalCurlCopied ? (
                          <>
                            <Check
                              className="h-3.5 w-3.5 text-green-600"
                              suppressHydrationWarning
                            />
                            <span className="text-green-600">
                              {t("detail.copied")}
                            </span>
                          </>
                        ) : (
                          <>
                            <Terminal
                              className="h-3.5 w-3.5"
                              suppressHydrationWarning
                            />
                            <span>{t("detail.copyAsCurl")}</span>
                          </>
                        )}
                      </Button>
                    </>
                  }
                />
              </div>

              {log.converted_request_body && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-medium">
                      {t("detail.convertedRequest")}
                    </div>
                    {log.supplier_protocol && (
                      <Badge variant="outline" className="font-mono text-xs">
                        {log.supplier_protocol}
                      </Badge>
                    )}
                  </div>
                  <JsonViewer
                    data={fullConvertedBody ?? log.converted_request_body}
                    defaultRawView
                    defaultWrapLines
                    maxHeight={layout === "horizontal" ? "65vh" : "45vh"}
                    extraActions={
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 px-2"
                        onClick={handleCopyConvertedAsCurl}
                      >
                        {convertedCurlCopied ? (
                          <>
                            <Check
                              className="h-3.5 w-3.5 text-green-600"
                              suppressHydrationWarning
                            />
                            <span className="text-green-600">
                              {t("detail.copied")}
                            </span>
                          </>
                        ) : (
                          <>
                            <Terminal
                              className="h-3.5 w-3.5"
                              suppressHydrationWarning
                            />
                            <span>{t("detail.copyAsCurl")}</span>
                          </>
                        )}
                      </Button>
                    }
                  />
                </div>
              )}
            </div>
          )}

          {activeTab === "response" && (
            <div
              className={
                layout === "horizontal" && log.upstream_response_body
                  ? "grid grid-cols-1 gap-6 lg:grid-cols-2"
                  : "space-y-6"
              }
            >
              {log.upstream_response_body && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="text-sm font-medium">
                      {t("detail.originalResponse")}
                    </div>
                    {log.supplier_protocol && (
                      <Badge variant="outline" className="font-mono text-xs">
                        {log.supplier_protocol}
                      </Badge>
                    )}
                  </div>
                  {renderPayloadViewer(
                    log.upstream_response_body,
                    layout === "horizontal" ? "65vh" : "45vh",
                  )}
                </div>
              )}

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-sm font-medium">
                    {t("detail.convertedResponse")}
                  </div>
                  {log.request_protocol && (
                    <Badge variant="outline" className="font-mono text-xs">
                      {log.request_protocol}
                    </Badge>
                  )}
                </div>
                {renderPayloadViewer(
                  log.response_body || {},
                  layout === "horizontal" ? "65vh" : "45vh",
                )}
              </div>
            </div>
          )}

          {activeTab === "headers" && log && (
            <div className="space-y-6">
              <div className="space-y-3">
                <h3 className="text-sm font-medium">
                  {t("detail.requestHeaders")}
                </h3>
                <JsonViewer
                  data={log.request_headers || {}}
                  defaultRawView
                  defaultWrapLines
                />
              </div>
              <div className="space-y-3">
                <h3 className="text-sm font-medium">
                  {t("detail.responseHeaders")}
                </h3>
                <JsonViewer
                  data={log.response_headers || {}}
                  defaultRawView
                  defaultWrapLines
                />
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      )}

      <Dialog open={debugDialogOpen} onOpenChange={setDebugDialogOpen}>
        <DialogContent className="h-[85vh] max-h-[85vh] w-[min(96vw,1100px)] max-w-none overflow-hidden p-0">
          <div className="flex h-full min-h-0 min-w-0 flex-col p-6">
            <DialogHeader className="pr-8">
              <DialogTitle>{t("detail.debugDialogTitle")}</DialogTitle>
              <DialogDescription>
                {t("detail.debugDialogDescription")}
              </DialogDescription>
            </DialogHeader>

            <div className="mt-4 flex shrink-0 items-center justify-end gap-2">
              <Button
                variant="outline"
                size="sm"
                className="gap-2"
                onClick={handleCopyDebugMarkdown}
              >
                {debugCopied ? (
                  <>
                    <Check
                      className="h-4 w-4 text-green-600"
                      suppressHydrationWarning
                    />
                    <span className="text-green-600">{t("detail.copied")}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" suppressHydrationWarning />
                    <span>{t("detail.copy")}</span>
                  </>
                )}
              </Button>
            </div>

            <div className="mt-4 min-h-0 min-w-0 flex-1 overflow-hidden rounded-lg border bg-slate-950">
              <div className="h-full max-w-full overflow-x-auto overflow-y-auto">
                <pre className="min-h-full min-w-full max-w-full p-4 font-mono text-xs leading-6 text-slate-100 select-text">
                  <code className="block min-w-max max-w-full">
                  {debugMarkdown.split("\n").map((line, index) =>
                    renderMarkdownCodeLine(line, `${index}-${line}`),
                  )}
                  </code>
                </pre>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={retryConfirmOpen}
        onOpenChange={setRetryConfirmOpen}
        title={t("detail.retryConfirmTitle")}
        description={t("detail.retryConfirmDescription")}
        confirmText={t("detail.retryConfirmAction")}
        onConfirm={() => {
          setRetryConfirmOpen(false);
          void handleRetryRequest();
        }}
        loading={retryLoading}
      />

      <Dialog open={retryDialogOpen} onOpenChange={setRetryDialogOpen}>
        <DialogContent className="w-[min(96vw,1000px)] max-w-none overflow-hidden">
          <div className="flex min-h-0 min-w-0 flex-col">
            <DialogHeader className="pr-8">
              <DialogTitle>{t("detail.retryDialogTitle")}</DialogTitle>
              <DialogDescription>
                {t("detail.retryDialogDescription")}
              </DialogDescription>
            </DialogHeader>

            <div className="mt-4 flex items-center justify-between gap-3 text-sm">
              <div className="text-muted-foreground">
                {t("detail.retryStatus")}
              </div>
              <div className="font-medium">
                {retryResult?.response_status ?? "-"}
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="text-sm font-medium">
                  {t("detail.retryResult")}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  onClick={() => setRetryWrapLines((value) => !value)}
                >
                  <WrapText className="h-4 w-4" suppressHydrationWarning />
                  <span>
                    {retryWrapLines
                      ? tc("jsonViewer.noWrap")
                      : tc("jsonViewer.wrap")}
                  </span>
                </Button>
              </div>
              {retryErrorMessage ? (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
                  {retryErrorMessage}
                </div>
              ) : retryLoading ? (
                <div className="flex min-h-32 items-center justify-center rounded-lg border bg-muted/30">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      suppressHydrationWarning
                    />
                    <span>{t("detail.retryRunning")}</span>
                  </div>
                </div>
              ) : retryIsStreamingResult ? (
                <div className="min-w-0 max-w-full overflow-hidden rounded-lg border bg-muted/50">
                  <div
                    className="max-w-full overflow-x-auto overflow-y-auto p-3 text-sm font-mono"
                    style={{ maxHeight: "50vh" }}
                  >
                    <code
                      className={
                        retryWrapLines
                          ? "block min-w-0 whitespace-pre-wrap break-words"
                          : "block min-w-max whitespace-pre"
                      }
                    >
                      {retryStreamContent}
                    </code>
                  </div>
                </div>
              ) : (
                <JsonViewer
                  data={retryResult?.response_body ?? {}}
                  maxHeight="50vh"
                  wrapLines={retryWrapLines}
                  onWrapLinesChange={setRetryWrapLines}
                  showWrapToggle={false}
                />
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setRetryDialogOpen(false)}
              >
                {tc("close")}
              </Button>
              <Button
                onClick={handleOpenRetriedLog}
                disabled={!retryResult?.new_log_id}
              >
                {t("detail.openRetriedLog")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
