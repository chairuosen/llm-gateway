"""Private gateway extensions for chat response validation and live previews."""

import asyncio
import json
import logging
import time

from app.db.redis import get_redis

logger = logging.getLogger(__name__)


def empty_chat_response(body: object) -> bool:
    if isinstance(body, (bytes, str)):
        try:
            body = json.loads(body)
        except (ValueError, UnicodeError):
            return False
    if not isinstance(body, dict) or body.get("error"):
        return False
    if isinstance(body.get("content"), list):
        return not body["content"]
    choices = body.get("choices")
    if not isinstance(choices, list) or not choices:
        return False
    for choice in choices:
        if not isinstance(choice, dict) or not isinstance(choice.get("message"), dict):
            return False
        message = choice["message"]
        if any(value and str(value).strip() for key, value in message.items() if key != "role"):
            return False
    return True


class LivePreview:
    def __init__(self, trace_id: str, enabled: bool) -> None:
        self.key = f"live:content:{trace_id}"
        self.enabled = enabled
        self.next_update = 0.0
        self.written = False

    async def publish(self, usage) -> None:
        if not self.enabled or time.monotonic() < self.next_update:
            return
        content = usage.current_output_text
        if not content:
            return
        self.next_update = time.monotonic() + 1
        try:
            async with asyncio.timeout(0.2):
                await get_redis().setex(self.key, 300, content[-100_000:])
            self.written = True
        except Exception:
            self.enabled = False
            logger.debug("Live preview unavailable", exc_info=True)

    async def close(self) -> None:
        if self.written:
            try:
                async with asyncio.timeout(0.2):
                    await get_redis().delete(self.key)
            except Exception:
                logger.debug("Live preview will expire automatically", exc_info=True)


def empty_stream_error(protocol: str) -> bytes:
    error = {"type": "empty_response", "message": "Upstream returned no content or tool calls"}
    if protocol == "anthropic":
        body = json.dumps({"type": "error", "error": error})
        return f"event: error\ndata: {body}\n\n".encode()
    error["code"] = "EMPTY_UPSTREAM_RESPONSE"
    return ('data: ' + json.dumps({"error": error}) + '\n\ndata: [DONE]\n\n').encode()
