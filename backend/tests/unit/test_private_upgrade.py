from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy import create_engine

from app.api.deps import AuthenticationError, check_model_access
from app.db.private_upgrade import prepare_private_upgrade
from app.services import stream_preview


def test_legacy_cache_conversion_once():
    with create_engine("sqlite://").begin() as conn:
        sql = conn.exec_driver_sql
        sql("CREATE TABLE service_providers (id INTEGER, protocol TEXT)")
        sql("INSERT INTO service_providers VALUES (1, 'openai')")
        sql("""CREATE TABLE model_mapping_providers (
            provider_id INTEGER, billing_mode TEXT, cache_billing_enabled BOOLEAN,
            cached_input_price NUMERIC, cached_output_price NUMERIC,
            cache_creation_price NUMERIC, input_price NUMERIC, output_price NUMERIC)""")
        sql("INSERT INTO model_mapping_providers VALUES (1,'token',1,5,2,0,10,20)")
        with pytest.raises(RuntimeError, match="Review legacy"):
            prepare_private_upgrade(conn)
        sql("UPDATE service_providers SET protocol='anthropic'")
        for _ in range(2):
            prepare_private_upgrade(conn)
            assert sql("""SELECT cached_input_price, cached_output_price,
                cache_creation_input_price, legacy_cache_write_price,
                legacy_cache_read_price FROM model_mapping_providers""").one() == (2, None, 0, 5, 2)


def test_model_access():
    key = SimpleNamespace(key_name="test", allowed_models=["public"])
    check_model_access(key, "public")
    with pytest.raises(AuthenticationError):
        check_model_access(key, "other")
    key.allowed_models = []
    check_model_access(key, "other")


def test_empty_response_preserves_tools_and_thinking():
    empty = {"message": {"role": "assistant", "content": " "}}
    assert stream_preview.empty_chat_response(b'{"content":[]}')
    assert stream_preview.empty_chat_response({"choices": [empty]})
    for field in ("tool_calls", "reasoning_content", "content"):
        assert not stream_preview.empty_chat_response(
            {"choices": [empty, {"message": {field: "result"}}]}
        )


@pytest.mark.asyncio
async def test_preview_privacy_throttle_cleanup(monkeypatch):
    redis = AsyncMock()
    monkeypatch.setattr(stream_preview, "get_redis", lambda: redis)
    usage = SimpleNamespace(current_output_text="preview")
    await stream_preview.LivePreview("off", False).publish(usage)
    redis.setex.assert_not_called()
    preview = stream_preview.LivePreview("on", True)
    await preview.publish(usage)
    await preview.publish(usage)
    redis.setex.assert_awaited_once_with("live:content:on", 300, "preview")
    await preview.close()
    redis.delete.assert_awaited_once_with("live:content:on")
