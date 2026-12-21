"""Drive private gateway features through real API, routing, SQL and provider adapters."""

import json
from unittest.mock import AsyncMock

import httpx
import pytest
from sqlalchemy import select

from app.api.deps import get_db, get_proxy_service, require_admin_auth
from app.db.models import ApiKey, ModelMapping, ModelMappingProvider, RequestLog, ServiceProvider
from app.main import app
from app.repositories.sqlalchemy.log_repo import SQLAlchemyLogRepository
from app.repositories.sqlalchemy.model_repo import SQLAlchemyModelRepository
from app.repositories.sqlalchemy.provider_repo import SQLAlchemyProviderRepository
from app.services.proxy_service import ProxyService


@pytest.fixture
async def gateway(db_session, monkeypatch):
    db_session.add_all([
        ModelMapping(requested_model="chat", strategy="priority"),
        ModelMapping(requested_model="other"),
        ApiKey(key_name="limited", key_value="test-key", allowed_models=["chat"]),
    ])
    for i in (1, 2, 3):
        db_session.add(ServiceProvider(
            id=i, name=f"p{i}", protocol="openai", api_key="fake",
            base_url=f"https://p{i}.invalid", is_active=i != 3,
            extra_query_params={"tenant": f"team {i}&+"},
        ))
    await db_session.flush()
    for i in (1, 2, 3):
        db_session.add(ModelMappingProvider(
            id=i, requested_model="chat", provider_id=i, is_active=i != 3,
            priority=i, target_model_name=f"model-{i}",
        ))
    await db_session.commit()
    proxy = ProxyService(
        model_repo=SQLAlchemyModelRepository(db_session),
        provider_repo=SQLAlchemyProviderRepository(db_session, validate_reads=False),
        log_repo=SQLAlchemyLogRepository(db_session),
    )
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db_session)
    monkeypatch.setitem(app.dependency_overrides, get_proxy_service, lambda: proxy)
    monkeypatch.setitem(app.dependency_overrides, require_admin_auth, lambda: None)
    calls = []
    redis = AsyncMock()
    monkeypatch.setattr("app.services.stream_preview.get_redis", lambda: redis)

    async def upstream(self, request):
        body = json.loads(request.content)
        calls.append((request.url, body))
        content = "" if body["messages"][-1]["content"] == "empty" else "answer"
        if body.get("stream"):
            delta = {"choices": [{"index": 0, "delta": {"content": content}}]}
            raw = f"data: {json.dumps(delta)}\n\ndata: [DONE]\n\n"
            return httpx.Response(200, headers={"content-type": "text/event-stream"},
                                  stream=httpx.ByteStream(raw.encode()))
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", upstream)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                                 headers={"Authorization": "Bearer test-key"}) as client:
        yield client, calls, redis


def chat(prompt="hello", stream=False):
    return {"model": "chat", "messages": [{"role": "user", "content": prompt}], "stream": stream}


async def test_restricted_key_list_and_routes(gateway):
    client, calls, _ = gateway
    models = await client.get("/v1/models")
    assert [model["id"] for model in models.json()["data"]] == ["chat"]
    for path in ("chat/completions", "messages", "responses", "embeddings", "systemone"):
        response = await client.post("/v1/" + path, json={**chat(), "model": "other"})
        assert response.status_code == 401, (path, response.text)
        assert "model_not_allowed" in response.text
    assert not calls


@pytest.mark.parametrize("stream", [False, True])
async def test_admin_can_target_disabled_without_enabling(gateway, db_session, stream):
    client, calls, _ = gateway
    response = await client.post("/api/admin/models/chat/test", json={
        "provider_id": 3, "protocol": "openai", "prompt": "  私有测试  ", "stream": stream,
    })
    assert response.status_code == 200, response.text
    assert response.json()["content"] == "answer", response.text
    (url, body), = calls
    assert url.host == "p3.invalid" and url.params["tenant"] == "team 3&+"
    assert body["model"] == "model-3" and body["messages"][-1]["content"] == "私有测试"
    assert bool(body.get("stream")) == stream
    assert not (await db_session.get(ServiceProvider, 3)).is_active
    assert not (await db_session.get(ModelMappingProvider, 3)).is_active


async def test_priority_reorder_routes_normal_traffic(gateway):
    client, calls, _ = gateway
    response = await client.post("/api/admin/model-providers/bulk-reorder", json={
        "items": [{"id": i, "priority": rank} for rank, i in enumerate((3, 2, 1), 1)]})
    assert response.status_code == 200, response.text
    assert response.json()["updated"] == 3
    result = await client.post("/v1/chat/completions", json=chat())
    assert result.status_code == 200, result.text
    assert calls[0][0].host == "p2.invalid"


@pytest.mark.parametrize("stream", [False, True])
@pytest.mark.parametrize("empty", [False, True])
async def test_chat_content_log_and_preview(gateway, db_session, stream, empty):
    client, calls, redis = gateway
    response = await client.post("/v1/chat/completions", json=chat("empty" if empty else "hi", stream))
    assert response.status_code == (520 if empty and not stream else 200), response.text
    assert ("empty_response" if empty else "answer") in response.text, response.text
    log = (await db_session.scalars(select(RequestLog))).one()
    assert log.is_completed and log.response_status == (520 if empty else 200)
    assert len(calls) == 1 and bool(calls[0][1].get("stream")) == stream
    if stream and not empty:
        redis.setex.assert_awaited_once_with(f"live:content:{log.trace_id}", 300, "answer")
        redis.delete.assert_awaited_once_with(f"live:content:{log.trace_id}")
    else:
        redis.setex.assert_not_awaited()


async def test_stale_reorder_cannot_partially_change_priorities(gateway, db_session):
    client, _, _ = gateway
    result = await client.post("/api/admin/model-providers/bulk-reorder", json={
        "items": [{"id": 1, "priority": 99}, {"id": 999, "priority": 1}]})
    assert result.status_code == 409
    assert await db_session.scalar(select(ModelMappingProvider.priority).where(
        ModelMappingProvider.id == 1)) == 1


@pytest.mark.parametrize("stream", [True, False])
async def test_anthropic_params_thinking_and_text(gateway, db_session, monkeypatch, stream):
    client, _, redis = gateway
    provider = await db_session.get(ServiceProvider, 1)
    provider.protocol = "anthropic"
    await db_session.commit()

    async def upstream(self, request):
        assert request.url.params["tenant"] == "team 1&+"
        if not stream:
            return httpx.Response(200, json={"content": [{"type": "text", "text": "answer"}]})
        events = [{"type": "content_block_delta", "index": i,
                   "delta": {"type": field + "_delta", field: value}}
                  for i, (field, value) in enumerate([("thinking", "思考"), ("text", "answer")])]
        events.append({"type": "message_stop"})
        raw = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              stream=httpx.ByteStream(raw.encode()))

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", upstream)
    response = await client.post("/v1/messages", json={**chat(stream=stream), "max_tokens": 100})
    assert response.status_code == 200 and "answer" in response.text, response.text
    if stream:
        assert "思考" in redis.setex.await_args.args[2]
        redis.delete.assert_awaited_once()


@pytest.mark.parametrize("anthropic", [False, True])
async def test_provider_cache_usage_to_persisted_invoice(gateway, db_session, monkeypatch, anthropic):
    client, _, _ = gateway
    provider = await db_session.get(ServiceProvider, 1)
    provider.protocol = "anthropic" if anthropic else "openai"
    mapping = await db_session.get(ModelMappingProvider, 1)
    mapping.billing_mode = "token_flat"
    mapping.input_price, mapping.output_price = 5, 15
    mapping.cache_billing_enabled = True
    mapping.cached_input_price, mapping.cache_creation_input_price = 1, 10
    await db_session.commit()

    async def upstream(self, request):
        if anthropic:
            return httpx.Response(200, json={
                "content": [{"type": "text", "text": "answer"}],
                "usage": {"input_tokens": 1000, "output_tokens": 1000,
                          "cache_read_input_tokens": 2000, "cache_creation_input_tokens": 3000},
            })
        return httpx.Response(200, json={
            "choices": [{"message": {"content": "answer"}}],
            "usage": {"prompt_tokens": 3000, "completion_tokens": 1000,
                      "prompt_tokens_details": {"cached_tokens": 2000}},
        })

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", upstream)
    path = "/v1/messages" if anthropic else "/v1/chat/completions"
    response = await client.post(path, json={**chat(), "max_tokens": 1000})
    assert response.status_code == 200, response.text
    log = (await db_session.scalars(select(RequestLog))).one()
    assert log.input_tokens == (6000 if anthropic else 3000)
    assert log.cache_read_tokens == 2000
    assert (log.cache_creation_tokens or 0) == (3000 if anthropic else 0)
    # Regular input $0.005 + read $0.002 + output $0.015 + optional write $0.030.
    assert float(log.total_cost) == (0.052 if anthropic else 0.022)


async def test_no_preview_if_details_disabled(gateway, db_session):
    client, _, redis = gateway
    key = await db_session.scalar(select(ApiKey))
    key.record_details = False
    await db_session.commit()
    result = await client.post("/v1/chat/completions", json=chat(stream=True))
    assert "answer" in result.text
    redis.setex.assert_not_awaited()
    redis.delete.assert_not_awaited()


async def test_tool_only_stream_is_not_empty(gateway, monkeypatch):
    client, _, _ = gateway

    async def upstream(self, request):
        tool = {"index": 0, "id": "call-1", "type": "function",
                "function": {"name": "weather", "arguments": "{}"}}
        delta = {"choices": [{"index": 0, "delta": {"tool_calls": [tool]}}]}
        raw = f"data: {json.dumps(delta)}\n\ndata: [DONE]\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"},
                              stream=httpx.ByteStream(raw.encode()))

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", upstream)
    result = await client.post("/v1/chat/completions", json=chat(stream=True))
    assert "weather" in result.text and "empty_response" not in result.text
