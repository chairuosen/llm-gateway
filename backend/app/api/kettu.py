"""Read-only Kettu quota protocol. No proxy dispatch or usage tracking."""

import logging
import re
from typing import Any

from fastapi import APIRouter, Request
from starlette.datastructures import MutableHeaders
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.deps import ApiKeyServiceDep, LogServiceDep
from app.common.errors import AppError, AuthenticationError
from app.common.time import SpendingWindows

router = APIRouter()
QUOTA_PATH = "/v1/kettu/quotas"
logger = logging.getLogger(__name__)


class QuotaPrivacyMiddleware:
    """Cover early responses (including 429) and failures even in debug mode."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].rstrip("/").endswith(QUOTA_PATH):
            await self.app(scope, receive, send)
            return

        started = False

        async def private_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "private, no-store"
                headers.add_vary_header("Authorization, X-API-Key")
            await send(message)

        try:
            await self.app(scope, receive, private_send)
        except Exception as exc:
            # SQL exceptions can contain credentials. Never forward their text.
            logger.error("Quota lookup failed (%s)", type(exc).__name__)
            if started:
                raise RuntimeError("Quota response interrupted") from None
            response = JSONResponse({"error": {"code": "quota_unavailable"}}, status_code=503)
            await response(scope, receive, private_send)


def _credential(request: Request) -> str:
    auth = request.headers.getlist("authorization")
    keys = request.headers.getlist("x-api-key")
    if len(auth) + len(keys) == 1:
        if auth:
            scheme, _, value = auth[0].partition(" ")
            if scheme.lower() != "bearer":
                value = ""
        else:
            value = keys[0]
        # Also reject duplicate headers merged by intermediaries.
        if re.fullmatch(r"[^,\s]+", value) and value.isascii() and value.isprintable():
            return value
    raise AuthenticationError(message="Invalid API Key", code="invalid_api_key")


@router.get(QUOTA_PATH, tags=["Usage"])
async def get_quotas(
    request: Request, keys: ApiKeyServiceDep, logs: LogServiceDep
) -> dict[str, Any]:
    """Revalidate against SQL, including when the proxy uses a Redis snapshot."""
    try:
        key = await keys.verify_identity(_credential(request))
    except AppError as exc:
        if exc.status_code >= 500:
            raise RuntimeError("Identity service unavailable") from None
        raise AuthenticationError(message="Invalid API Key", code="invalid_api_key") from None

    response: dict[str, Any] = {"version": 1, "nextRefreshSeconds": 300, "cards": []}
    totals = (key.daily_cost_limit, key.weekly_cost_limit, key.monthly_cost_limit)
    if all(total is None for total in totals):
        return response

    windows = SpendingWindows.current()
    try:
        (costs,) = await logs.get_api_key_period_costs([key.id], windows=windows)
    except AppError:
        # Do not expose backend error details through the global debug handler.
        raise RuntimeError("Usage service unavailable") from None
    if costs.api_key_id != key.id:
        raise RuntimeError("Unexpected quota owner")
    limits = []
    for window, label, used, total, reset in (
        ("daily", "每日", costs.daily_cost, key.daily_cost_limit, windows.next_day),
        ("weekly", "每周", costs.weekly_cost, key.weekly_cost_limit, windows.next_week),
        ("monthly", "每月", costs.monthly_cost, key.monthly_cost_limit, windows.next_month),
    ):
        if total is None:
            continue
        limits.append({
            "window": window,
            "label": label,
            "usedPercent": 100 if total == 0 or used >= total else max(0, used * 100 / total),
            "resetsAt": int(reset.timestamp()) * 1000,
            "amount": {"used": used, "total": total, "unit": "$"},
        })

    response["cards"].append({"id": "gateway", "title": "网关消费", "limits": limits})
    return response
