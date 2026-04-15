"""
StreamResponseCollector: Collect upstream SSE stream and reconstruct a non-streaming response.

Used when the gateway forces stream=true to the upstream even though the client requested
non-streaming, in order to enable real-time preview.  After all chunks are consumed, this
collector builds the equivalent non-streaming JSON response body so that the rest of the
pipeline (protocol conversion, billing, logging) continues unchanged.
"""

from __future__ import annotations

import json
import time
from typing import Any, Optional

from app.common.stream_usage import SSEDecoder


# Paths that support chat/completion streaming (all other paths are left alone).
_STREAM_ELIGIBLE_PATHS = {
    "/v1/chat/completions",
    "/v1/messages",
    "/v1/completions",
    "/v1/responses",
}


def is_stream_eligible(path: str) -> bool:
    """Return True if the given supplier path is eligible for forced streaming."""
    if not path:
        return False
    # Strip query string before comparison
    base = path.split("?")[0].rstrip("/")
    return base in _STREAM_ELIGIBLE_PATHS


class StreamResponseCollector:
    """
    Parse upstream SSE events and reconstruct a non-streaming JSON response body.

    Supports OpenAI, Anthropic, and Gemini (SSE) supplier protocols.
    """

    def __init__(self, supplier_protocol: str) -> None:
        proto = (supplier_protocol or "openai").lower()
        if "anthropic" in proto:
            self._protocol = "anthropic"
        elif "gemini" in proto:
            self._protocol = "gemini"
        else:
            self._protocol = "openai"

        self._sse_decoder = SSEDecoder()

        # ── OpenAI accumulation ───────────────────────────────────────────────
        self._oa_id: Optional[str] = None
        self._oa_model: Optional[str] = None
        self._oa_created: Optional[int] = None
        self._oa_system_fingerprint: Optional[str] = None
        self._oa_service_tier: Optional[str] = None
        self._oa_content_parts: list[str] = []
        self._oa_tool_calls: dict[int, dict[str, Any]] = {}
        self._oa_finish_reason: Optional[str] = None
        self._oa_usage: Optional[dict[str, Any]] = None

        # ── Anthropic accumulation ────────────────────────────────────────────
        self._an_id: Optional[str] = None
        self._an_model: Optional[str] = None
        self._an_stop_reason: Optional[str] = None
        self._an_stop_sequence: Optional[str] = None
        self._an_input_tokens: Optional[int] = None
        self._an_output_tokens: Optional[int] = None
        self._an_cache_creation_input_tokens: Optional[int] = None
        self._an_cache_read_input_tokens: Optional[int] = None
        # Keyed by block index
        self._an_blocks: dict[int, dict[str, Any]] = {}

        # ── Gemini accumulation ───────────────────────────────────────────────
        self._gemini_text_parts: list[str] = []
        self._gemini_tool_calls: list[dict[str, Any]] = []
        self._gemini_finish_reason: Optional[str] = None
        self._gemini_usage: Optional[dict[str, Any]] = None
        self._gemini_model: Optional[str] = None

        # Current output text (for live preview)
        self._current_text = ""

        # Error detected in stream (message, type)
        self._stream_error: Optional[tuple[str, str]] = None

    # ─────────────────────────────────────────────────────────────────────────
    # Public interface
    # ─────────────────────────────────────────────────────────────────────────

    def feed(self, chunk: bytes) -> None:
        """Feed a raw bytes chunk from the upstream stream."""
        if not chunk:
            return
        for payload in self._sse_decoder.feed(chunk):
            self._handle_sse_payload(payload)

    @property
    def current_text(self) -> str:
        """Return accumulated output text so far (for live preview)."""
        return self._current_text

    @property
    def stream_error(self) -> Optional[tuple[str, str]]:
        """Return (message, type) if an error event was received in the stream, else None."""
        return self._stream_error

    def build_response(self) -> Optional[dict[str, Any]]:
        """
        Build and return the reconstructed non-streaming response dict.

        Returns None only if no parseable data was collected.
        """
        if self._protocol == "anthropic":
            return self._build_anthropic()
        elif self._protocol == "gemini":
            return self._build_gemini()
        else:
            return self._build_openai()

    # ─────────────────────────────────────────────────────────────────────────
    # SSE dispatch
    # ─────────────────────────────────────────────────────────────────────────

    def _handle_sse_payload(self, payload: str) -> None:
        if not payload or payload.strip() == "[DONE]":
            return
        try:
            data = json.loads(payload)
        except Exception:
            return

        if self._protocol == "anthropic":
            self._handle_anthropic_event(data)
        elif self._protocol == "gemini":
            self._handle_gemini_event(data)
        else:
            self._handle_openai_event(data)

    # ─────────────────────────────────────────────────────────────────────────
    # OpenAI event handling
    # ─────────────────────────────────────────────────────────────────────────

    def _handle_openai_event(self, data: dict[str, Any]) -> None:
        # OpenAI sometimes sends {"error": {...}} in the stream
        if "error" in data and "choices" not in data:
            err = data["error"]
            if isinstance(err, dict):
                self._stream_error = (
                    err.get("message") or str(err),
                    err.get("type") or "error",
                )
            return

        if data.get("id"):
            self._oa_id = data["id"]
        if data.get("model"):
            self._oa_model = data["model"]
        if data.get("created"):
            self._oa_created = data["created"]
        if data.get("system_fingerprint"):
            self._oa_system_fingerprint = data["system_fingerprint"]
        if data.get("service_tier"):
            self._oa_service_tier = data["service_tier"]

        usage = data.get("usage")
        if isinstance(usage, dict) and usage:
            self._oa_usage = usage

        choices = data.get("choices")
        if not isinstance(choices, list):
            return

        for choice in choices:
            if not isinstance(choice, dict):
                continue

            fr = choice.get("finish_reason")
            if fr:
                self._oa_finish_reason = fr

            delta = choice.get("delta")
            if not isinstance(delta, dict):
                continue

            content = delta.get("content")
            if isinstance(content, str) and content:
                self._oa_content_parts.append(content)
                self._current_text += content

            tool_calls = delta.get("tool_calls")
            if tool_calls:
                for tc in tool_calls:
                    idx = tc.get("index", 0)
                    if idx not in self._oa_tool_calls:
                        self._oa_tool_calls[idx] = {
                            "index": idx,
                            "id": tc.get("id"),
                            "type": tc.get("type", "function"),
                            "function": {"name": "", "arguments": ""},
                        }
                    buf = self._oa_tool_calls[idx]
                    if tc.get("id"):
                        buf["id"] = tc["id"]
                    if tc.get("type"):
                        buf["type"] = tc["type"]
                    fn = tc.get("function") or {}
                    if fn.get("name"):
                        buf["function"]["name"] += fn["name"]
                    if fn.get("arguments"):
                        buf["function"]["arguments"] += fn["arguments"]

    # ─────────────────────────────────────────────────────────────────────────
    # Anthropic event handling
    # ─────────────────────────────────────────────────────────────────────────

    def _handle_anthropic_event(self, data: dict[str, Any]) -> None:
        event_type = data.get("type")

        if event_type == "error":
            err = data.get("error") or {}
            self._stream_error = (
                err.get("message") or str(data),
                err.get("type") or "error",
            )
            return

        if event_type == "message_start":
            msg = data.get("message") or {}
            self._an_id = msg.get("id")
            self._an_model = msg.get("model")
            usage = msg.get("usage") or {}
            self._an_input_tokens = usage.get("input_tokens")
            self._an_cache_creation_input_tokens = usage.get("cache_creation_input_tokens")
            self._an_cache_read_input_tokens = usage.get("cache_read_input_tokens")

        elif event_type == "content_block_start":
            idx = data.get("index", 0)
            block = data.get("content_block") or {}
            btype = block.get("type")
            if btype == "text":
                self._an_blocks[idx] = {"type": "text", "text": ""}
            elif btype == "thinking":
                self._an_blocks[idx] = {"type": "thinking", "thinking": block.get("thinking", "")}
            elif btype == "tool_use":
                self._an_blocks[idx] = {
                    "type": "tool_use",
                    "id": block.get("id", ""),
                    "name": block.get("name", ""),
                    "input": {},
                    "_raw_input_json": "",
                }

        elif event_type == "content_block_delta":
            idx = data.get("index", 0)
            delta = data.get("delta") or {}
            dtype = delta.get("type")
            block = self._an_blocks.get(idx)
            if block is None:
                return
            if dtype == "text_delta":
                text = delta.get("text", "")
                block["text"] = block.get("text", "") + text
                self._current_text += text
            elif dtype == "thinking_delta":
                thinking = delta.get("thinking", "")
                block["thinking"] = block.get("thinking", "") + thinking
            elif dtype == "input_json_delta":
                block["_raw_input_json"] = block.get("_raw_input_json", "") + delta.get("partial_json", "")

        elif event_type == "content_block_stop":
            idx = data.get("index", 0)
            block = self._an_blocks.get(idx)
            if block and block.get("type") == "tool_use":
                raw_json = block.pop("_raw_input_json", "")
                try:
                    block["input"] = json.loads(raw_json) if raw_json else {}
                except Exception:
                    block["input"] = {}

        elif event_type == "message_delta":
            delta = data.get("delta") or {}
            if delta.get("stop_reason"):
                self._an_stop_reason = delta["stop_reason"]
            if delta.get("stop_sequence") is not None:
                self._an_stop_sequence = delta["stop_sequence"]
            usage = data.get("usage") or {}
            if usage.get("output_tokens") is not None:
                self._an_output_tokens = usage["output_tokens"]
            if usage.get("cache_creation_input_tokens") is not None:
                self._an_cache_creation_input_tokens = usage["cache_creation_input_tokens"]
            if usage.get("cache_read_input_tokens") is not None:
                self._an_cache_read_input_tokens = usage["cache_read_input_tokens"]

    # ─────────────────────────────────────────────────────────────────────────
    # Gemini event handling
    # ─────────────────────────────────────────────────────────────────────────

    def _handle_gemini_event(self, data: dict[str, Any]) -> None:
        if data.get("model"):
            self._gemini_model = data["model"]

        usage = data.get("usageMetadata") or data.get("usage_metadata")
        if isinstance(usage, dict):
            self._gemini_usage = usage

        candidates = data.get("candidates")
        if not isinstance(candidates, list):
            return

        for candidate in candidates:
            if not isinstance(candidate, dict):
                continue
            fr = candidate.get("finishReason")
            if fr:
                self._gemini_finish_reason = fr
            content = candidate.get("content") or {}
            parts = content.get("parts") or []
            for part in parts:
                if not isinstance(part, dict):
                    continue
                text = part.get("text")
                if isinstance(text, str) and text:
                    self._gemini_text_parts.append(text)
                    self._current_text += text
                fc = part.get("functionCall")
                if isinstance(fc, dict):
                    args = fc.get("args") or {}
                    self._gemini_tool_calls.append({
                        "name": fc.get("name", ""),
                        "args": args,
                    })

    # ─────────────────────────────────────────────────────────────────────────
    # Response builders
    # ─────────────────────────────────────────────────────────────────────────

    def _build_openai(self) -> dict[str, Any]:
        content = "".join(self._oa_content_parts)

        message: dict[str, Any] = {"role": "assistant", "content": content or None}
        if self._oa_tool_calls:
            sorted_calls = [call for _, call in sorted(self._oa_tool_calls.items())]
            # Remove internal "index" field to match non-stream format
            for call in sorted_calls:
                call.pop("index", None)
            message["tool_calls"] = sorted_calls

        choice: dict[str, Any] = {
            "index": 0,
            "message": message,
            "finish_reason": self._oa_finish_reason or "stop",
            "logprobs": None,
        }

        response: dict[str, Any] = {
            "id": self._oa_id or "chatcmpl-reconstructed",
            "object": "chat.completion",
            "created": self._oa_created or int(time.time()),
            "model": self._oa_model or "",
            "choices": [choice],
        }
        if self._oa_system_fingerprint:
            response["system_fingerprint"] = self._oa_system_fingerprint
        if self._oa_service_tier:
            response["service_tier"] = self._oa_service_tier
        if self._oa_usage:
            response["usage"] = self._oa_usage

        return response

    def _build_anthropic(self) -> dict[str, Any]:
        content_list: list[dict[str, Any]] = []
        for idx in sorted(self._an_blocks.keys()):
            block = dict(self._an_blocks[idx])
            block.pop("_raw_input_json", None)
            content_list.append(block)

        usage: dict[str, Any] = {}
        if self._an_input_tokens is not None:
            usage["input_tokens"] = self._an_input_tokens
        if self._an_output_tokens is not None:
            usage["output_tokens"] = self._an_output_tokens
        if self._an_cache_creation_input_tokens is not None:
            usage["cache_creation_input_tokens"] = self._an_cache_creation_input_tokens
        if self._an_cache_read_input_tokens is not None:
            usage["cache_read_input_tokens"] = self._an_cache_read_input_tokens

        return {
            "id": self._an_id or "msg_reconstructed",
            "type": "message",
            "role": "assistant",
            "content": content_list,
            "model": self._an_model or "",
            "stop_reason": self._an_stop_reason,
            "stop_sequence": self._an_stop_sequence,
            "usage": usage,
        }

    def _build_gemini(self) -> dict[str, Any]:
        text = "".join(self._gemini_text_parts)
        parts: list[dict[str, Any]] = []
        if text:
            parts.append({"text": text})
        for tc in self._gemini_tool_calls:
            parts.append({"functionCall": tc})

        candidate: dict[str, Any] = {
            "content": {"role": "model", "parts": parts},
            "finishReason": self._gemini_finish_reason or "STOP",
            "index": 0,
        }

        response: dict[str, Any] = {"candidates": [candidate]}
        if self._gemini_usage:
            response["usageMetadata"] = self._gemini_usage
        if self._gemini_model:
            response["model"] = self._gemini_model

        return response
