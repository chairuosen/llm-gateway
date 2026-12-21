export const isStreamPayload = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  return value.split(/\r?\n/).some((line) => /^\s*data:\s*/.test(line));
};

interface _MsgContentPart {
  type: string;
  text?: string;
  image_url?: { url: string };
  content?: unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [k: string]: any;
}

export interface _ChatMsg {
  role: string;
  content?: string | _MsgContentPart[] | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tool_calls?: any[];
  tool_call_id?: string;
}

export function _getLastUserMsg(messages: unknown): _ChatMsg | null {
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

export function _extractAssistantMsg(body: unknown): _AssistantMsg | null {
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
          thinking: typeof msg.reasoning_content === "string" ? msg.reasoning_content : null,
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
  let thinking = "";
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
      if (typeof delta.reasoning_content === "string") thinking += delta.reasoning_content;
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
    thinking: thinking || null,
  };
}

/**
 * Parse <thinking>...</thinking> markers from live content text.
 * Returns { thinking, text } with markers stripped.
 */
export function _parseLiveContent(raw: string): { thinking: string | null; text: string } {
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
