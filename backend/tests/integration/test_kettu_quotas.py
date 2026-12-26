"""Offline ASGI tests with generated keys and an isolated SQLite database."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from secrets import token_hex
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_db, require_admin_auth
from app.config import get_settings
from app.db.models import ApiKey, RequestLog
from app.domain.log import ApiKeyPeriodCosts
from app.main import app
from app.middleware.rate_limit import RateLimitMiddleware
from app.services.api_key_service import ApiKeyService
from app.services.log_service import LogService
from app.services.proxy_service import ProxyService

pytestmark = pytest.mark.asyncio
ADMIN = "/api/admin/api-keys"
PATH = "/v1/kettu/quotas"


@pytest_asyncio.fixture
async def client(db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[AsyncClient]:
    monkeypatch.setattr(app, "dependency_overrides", {
        get_db: lambda: db_session,
        require_admin_auth: lambda: None,
    })
    with patch.object(ProxyService, "process_request", new_callable=AsyncMock) as proxy:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
            yield ac
        proxy.assert_not_called()


async def create(client: AsyncClient, name: str = "private-name") -> dict:
    result = await client.post(ADMIN, json={"key_name": name})
    assert result.status_code == 201
    return result.json()


async def update(client: AsyncClient, key: dict, **changes: object) -> dict:
    result = await client.put(f"{ADMIN}/{key['id']}", json=changes)
    assert result.status_code == 200
    return result.json()


def private(result: Response, status: int) -> None:
    assert result.status_code == status
    assert result.headers["cache-control"] == "private, no-store"
    assert "authorization" in result.headers["vary"].lower()
    assert "x-api-key" in result.headers["vary"].lower()


async def quota(client: AsyncClient, key: dict, **params: int) -> list:
    result = await client.get(PATH, headers={"x-api-key": key["key_value"]}, params=params)
    private(result, 200)
    assert key["key_name"] not in result.text and key["key_value"] not in result.text
    data = result.json()
    assert type(data["version"]) is int
    assert data == {"version": 1, "nextRefreshSeconds": 300, "cards": data["cards"]}
    return data["cards"]


def entry(key: dict, date: str, cost: float, completed: bool = True) -> RequestLog:
    return RequestLog(api_key_id=key["id"], api_key_name="sample", total_cost=cost,
                      request_time=datetime.fromisoformat(date), is_completed=completed)


async def test_edit_clear_and_isolation(client: AsyncClient, db_session: AsyncSession) -> None:
    a, b = await create(client), await create(client, "other")
    assert await quota(client, a) == []
    await update(client, a, daily_cost_limit=0.000001, weekly_cost_limit=2, allowed_models=["ok"])
    saved = await update(client, a, monthly_cost_limit=9999.999999, weekly_cost_limit=None)
    assert saved["daily_cost_limit"] == 0.000001 and saved["allowed_models"] == ["ok"]
    await update(client, b, daily_cost_limit=1)
    db_session.add_all([entry(b, datetime.now(UTC).date().isoformat(), 0.25),
                        entry(a, datetime.now(UTC).date().isoformat(), 1, False)])
    await db_session.commit()

    with patch.object(ApiKeyService, "_write_last_used", new_callable=AsyncMock) as writes:
        (card,) = await quota(client, a, api_key_id=b["id"])
        assert [x["window"] for x in card["limits"]] == ["daily", "monthly"]
        assert [x["amount"]["total"] for x in card["limits"]] == [0.000001, 9999.999999]
        assert all(x["amount"]["used"] == 0 for x in card["limits"])
        bearer = await client.get(PATH, headers={"Authorization": "bearer " + b["key_value"]})
        private(bearer, 200)
        assert bearer.json()["cards"] == await quota(client, b)
        assert bearer.json()["cards"][0]["limits"][0]["usedPercent"] == 25
        writes.assert_not_called()
    assert (await db_session.scalars(select(ApiKey.last_used_at))).all() == [None, None]
    assert await db_session.scalar(select(func.count()).select_from(RequestLog)) == 2
    await update(client, a, monthly_cost_limit=None, daily_cost_limit=None)
    assert await quota(client, a) == []
    denied = await client.post("/v1/chat/completions", headers={"x-api-key": a["key_value"]},
                               json={"model": "denied", "messages": []})
    assert denied.json()["error"]["code"] == "model_not_allowed"


@pytest.mark.parametrize("field", ["daily", "weekly", "monthly"])
@pytest.mark.parametrize("used,total", [(0, 0), (0.0001, 0.0001), (0.0001, 0.000001), (1.25, 1)])
async def test_block_paid_but_allow_lookup(
    client: AsyncClient, db_session: AsyncSession, field: str, used: float, total: float
) -> None:
    key = await create(client)
    await update(client, key, **{field + "_cost_limit": total})
    if used:
        db_session.add(entry(key, datetime.now(UTC).date().isoformat(), used))
        await db_session.commit()
    blocked = await client.post("/v1/chat/completions", headers={"x-api-key": key["key_value"]},
                                json={"model": "sample", "messages": []})
    assert blocked.status_code == 401
    assert blocked.json()["error"]["code"] == "spending_limit_exceeded"
    if total == 0.000001:
        assert "$0.000001" in blocked.json()["error"]["message"]
    (card,) = await quota(client, key)
    (limit,) = card["limits"]
    assert limit["window"] == field and limit["usedPercent"] == 100
    assert limit["amount"] == {"used": used, "total": total, "unit": "$"}


@pytest.mark.parametrize("today,expected,resets", [
    ("2024-02-29", [1, 3, 7], ["2024-03-01", "2024-03-04", "2024-03-01"]),
    ("2024-03-01", [8, 11, 8], ["2024-03-02", "2024-03-04", "2024-04-01"]),
    ("2024-03-04", [0, 0, 8], ["2024-03-05", "2024-03-11", "2024-04-01"]),
    ("2024-12-31", [16, 16, 16], ["2025-01-01", "2025-01-06", "2025-01-01"]),
    ("2025-01-01", [0, 16, 0], ["2025-01-02", "2025-01-06", "2025-02-01"]),
])
async def test_calendar_and_admin_parity(
    client: AsyncClient, db_session: AsyncSession, today: str, expected: list, resets: list
) -> None:
    key = await create(client)
    await update(client, key, daily_cost_limit=20, weekly_cost_limit=20, monthly_cost_limit=20)
    db_session.add_all([entry(key, "2024-02-01", 4), entry(key, "2024-02-26", 2),
                        entry(key, "2024-02-29", 1), entry(key, "2024-03-01", 8),
                        entry(key, "2024-12-31", 16)])
    await db_session.commit()
    now = datetime.fromisoformat(today).replace(tzinfo=UTC)
    with patch("app.common.time.utc_now", return_value=now) as clock:
        (card,) = await quota(client, key)
        clock.assert_called_once()
        (item,) = (await client.get(ADMIN)).json()["items"]
    assert card["id"] == "gateway" and card["title"] == "网关消费"
    assert set(card) == {"id", "title", "limits"}
    periods = [("daily", "每日"), ("weekly", "每周"), ("monthly", "每月")]
    for limit, (period, label), used, end in zip(card["limits"], periods, expected, resets, strict=True):
        assert used == item[period + "_cost"]
        assert limit == {
            "window": period, "label": label, "usedPercent": used * 5,
            "resetsAt": int(datetime.fromisoformat(end).replace(tzinfo=UTC).timestamp()) * 1000,
            "amount": {"used": used, "total": 20, "unit": "$"},
        }


async def test_invalid_headers_and_disabled_key(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    key = await create(client)
    from app.common.admin_auth import create_admin_token

    expired = create_admin_token(admin_username="demo", admin_password=token_hex(24), ttl_seconds=1, now=1)
    private(await client.get(PATH, headers={"Authorization": "Bearer " + expired}), 401)
    value = key["key_value"]
    bearer = ("authorization", "Bearer " + value)
    xkey = ("x-api-key", value)
    for headers in [[], [("Authorization", value)], [("Authorization", "Basic " + value)],
                    [("x-api-key", "invalid")], [("authorization", "Bearer ")],
                    [xkey, bearer], [xkey, xkey], [bearer, bearer], [("x-api-key", value + ",x")]]:
        result = await client.get(PATH, headers=headers)
        private(result, 401)
        assert result.json()["error"]["code"] == "invalid_api_key"
        assert value not in result.text
    await update(client, key, weekly_cost_limit=1)
    monkeypatch.setattr(get_settings(), "PROXY_REDIS_RUNTIME", True)
    with patch("app.services.redis_runtime.RuntimeApiKeys") as runtime:
        with patch("app.services.redis_runtime.enqueue") as enqueue:
            private(await client.get(PATH, headers=[bearer]), 200)
            enqueue.assert_not_called()
        await update(client, key, is_active=False)
        private(await client.get(PATH, headers=[bearer]), 401)
        runtime.assert_not_called()


async def test_invalid_commercial_grant(
    client: AsyncClient, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    import app.db.session as database
    from squirrel_commercial.core import BillingError, digest

    value = "sqb-" + token_hex(16)
    db_session.add(ApiKey(key_name="commercial", key_value=digest(value)))
    await db_session.commit()
    monkeypatch.setattr(get_settings(), "COMMERCIAL_ENABLED", True)
    monkeypatch.setattr(database, "engine", db_session.bind)
    for reason in ("commercial_key_disabled", "oauth_grant_disabled", "account_blocked"):
        with patch("squirrel_commercial.core.key_state", side_effect=BillingError(reason)) as state:
            result = await client.get(PATH, headers={"x-api-key": value})
            private(result, 401)
            state.assert_awaited_once()
            assert reason not in result.text and value not in result.text


async def test_safe_errors(client: AsyncClient, monkeypatch: pytest.MonkeyPatch, caplog) -> None:
    key = await create(client)
    headers = {"x-api-key": key["key_value"]}
    monkeypatch.setattr(get_settings(), "DEBUG", True)
    with patch.object(ApiKeyService, "verify_identity", side_effect=RuntimeError("sensitive-marker")):
        result = await client.get(PATH, headers=headers)
        private(result, 503)
        assert "sensitive-marker" not in result.text + caplog.text
        assert key["key_value"] not in result.text + caplog.text
    await update(client, key, daily_cost_limit=2)
    other = ApiKeyPeriodCosts(api_key_id=key["id"] + 1, daily_cost=100)
    with patch.object(LogService, "get_api_key_period_costs", return_value=[other]):
        private(await client.get(PATH, headers=headers), 503)
    middleware = app.middleware_stack
    while not isinstance(middleware, RateLimitMiddleware):
        middleware = middleware.app
    monkeypatch.setattr(middleware, "enabled", True)
    with patch.object(middleware._limiter, "is_allowed", return_value=(False, 0, 30)):
        private(await client.get(PATH, headers=headers), 429)


@pytest.mark.parametrize("bad", [True, False, -1, 10000, 1e-7, "", "1x", "NaN", "Infinity",
                                 "9999.9999991", " 2", "0x1", [], {}])
async def test_bad_edits_do_not_clear(client: AsyncClient, bad: object) -> None:
    key = await create(client)
    await update(client, key, weekly_cost_limit=2)
    result = await client.put(f"{ADMIN}/{key['id']}", json={"weekly_cost_limit": bad})
    assert result.status_code == 422
    (card,) = await quota(client, key)
    assert card["limits"][0]["amount"]["total"] == 2


@pytest.mark.parametrize("number", ["1e999", "-1e999", "NaN"])
async def test_nonfinite_input_returns_validation_error(client: AsyncClient, number: str) -> None:
    key = await create(client)
    result = await client.put(
        f"{ADMIN}/{key['id']}", headers={"content-type": "application/json"},
        content='{"daily_cost_limit":' + number + '}',
    )
    assert result.status_code == 422
    assert "input" not in result.json()["detail"][0]
    assert await quota(client, key) == []
