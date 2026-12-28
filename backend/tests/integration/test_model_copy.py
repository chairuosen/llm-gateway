"""Exercise the admin copy endpoint against an isolated SQLite database."""

import json
from datetime import datetime
from unittest.mock import AsyncMock, Mock

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.api.admin.models import router
from app.api.deps import get_model_service, require_admin_auth
from app.common.errors import ConflictError
from app.config import get_settings
from app.db.models import ModelMapping as Model, ModelMappingProvider as Mapping, ServiceProvider
from app.repositories.sqlalchemy.model_repo import SQLAlchemyModelRepository
from app.services.redis_runtime import RedisRuntime

pytestmark = pytest.mark.asyncio
URL = "/api/admin/models/copy"
BODY = {"source_model": "org/a", "new_name": "org/b"}


@pytest_asyncio.fixture
async def client(db_session):
    app = FastAPI()
    app.include_router(router, prefix="/api")
    app.dependency_overrides[get_model_service] = lambda: get_model_service(db_session)
    app.dependency_overrides[require_admin_auth] = lambda: None
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        yield http


async def seed(session):
    for i in (1, 2, 3):
        session.add(ServiceProvider(id=i, name=f"p{i}", protocol="openai",
                                    base_url="https://example.invalid", is_active=i != 3))
    session.add(Model(
        requested_model="org/a", strategy="priority", matching_rules={"rule": [1]},
        latency_routing={"enabled": True}, capabilities={"vision": True},
        disable_thinking=True, is_active=False, input_price=2, output_price=3,
        billing_mode="token_flat", cache_billing_enabled=True, cached_input_price=1,
        cache_creation_input_price=4,
        providers=[
            Mapping(provider_id=i, target_model_name=f"up/{i}", priority=7 if i != 2 else 1,
                    weight=i, is_active=i != 1, paused_until=datetime(2035, 1, 2),
                    provider_rules={"route": i}, cached_input_price=0, cache_creation_input_price=5,
                    billing_mode="inherit_model_default" if i == 1 else "token_flat")
            for i in (3, 1, 2)
        ],
    ))
    await session.commit()
    session.expunge_all()


def config(row):
    return {c.key: getattr(row, c.key) for c in row.__table__.columns
            if c.key not in {"id", "requested_model", "created_at", "updated_at"}}


async def rows(session, name):
    return list(await session.scalars(select(Mapping).where(
        Mapping.requested_model == name).order_by(Mapping.priority, Mapping.id)))


async def test_copy_all_fields_and_runtime(client, db_session, async_engine):
    await seed(db_session)
    for column in ("legacy_cache_read_price", "legacy_cache_write_price"):
        await db_session.execute(text(f"ALTER TABLE model_mapping_providers ADD COLUMN {column} NUMERIC"))
        await db_session.execute(text(f"UPDATE model_mapping_providers SET {column}=999"))
    await db_session.commit()
    response = await client.post(URL, json=BODY)
    assert response.status_code == 200 and response.json() == {"success": True}
    db_session.expunge_all()
    assert config(await db_session.get(Model, "org/a")) == config(await db_session.get(Model, "org/b"))
    before, after = await rows(db_session, "org/a"), await rows(db_session, "org/b")
    assert [r.provider_id for r in after] == [2, 3, 1]
    assert [config(r) for r in before] == [config(r) for r in after]
    assert {r.id for r in before}.isdisjoint(r.id for r in after)
    assert after[-1].cached_input_price == 0 and after[-1].cache_creation_input_price == 5

    redis = AsyncMock()
    await RedisRuntime(redis, async_sessionmaker(async_engine)).refresh()
    snapshot = json.loads(redis.set.await_args.args[1])
    assert snapshot["models"]["org/b"]["matching_rules"] == {"rule": [1]}
    assert [r["provider_id"] for r in snapshot["mappings"]["org/b"]] == [2, 3, 1]


@pytest.fixture
def copy_logger(monkeypatch):
    # The full suite configures non-propagating app loggers. Inspect the call itself.
    logger = Mock()
    monkeypatch.setattr("app.repositories.sqlalchemy.model_repo.logger", logger)
    return logger


async def test_second_insert_failure_rolls_back(client, db_session, copy_logger):
    await seed(db_session)
    await db_session.execute(text("""
        CREATE TRIGGER reject_mapping BEFORE INSERT ON model_mapping_providers
        WHEN NEW.requested_model='org/b' AND NEW.provider_id=1
        BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END
    """))
    await db_session.commit()
    response = await client.post(URL, json=BODY)
    assert response.status_code == 500 and "synthetic failure" not in response.text
    copy_logger.error.assert_called_once_with(
        "Model copy failed stage=%s type=%s", "commit", "IntegrityError"
    )
    assert await db_session.get(Model, "org/b") is None
    assert not await rows(db_session, "org/b")
    assert len(await rows(db_session, "org/a")) == 3


async def test_unexpected_error_is_redacted(client, db_session, monkeypatch, copy_logger):
    await seed(db_session)
    monkeypatch.setattr(db_session, "commit", AsyncMock(side_effect=RuntimeError("synthetic detail")))
    response = await client.post(URL, json=BODY)
    assert response.status_code == 500
    assert "synthetic detail" not in response.text
    copy_logger.error.assert_called_once_with(
        "Model copy failed stage=%s type=%s", "commit", "RuntimeError"
    )
    assert await db_session.get(Model, "org/b") is None
    assert not await rows(db_session, "org/b")


async def test_alias_preserves_reference_only(client, db_session):
    await seed(db_session)
    db_session.add(Model(requested_model="alias", model_type="alias", alias_target_model="org/a"))
    await db_session.commit()
    result = await client.post(URL, json={**BODY, "source_model": "alias"})
    assert result.status_code == 200
    alias = await db_session.get(Model, "org/b")
    assert (alias.model_type, alias.alias_target_model) == ("alias", "org/a")
    assert not await rows(db_session, "org/b")


async def test_missing_and_conflict(client, db_session):
    assert (await client.post(URL, json=BODY)).status_code == 404
    await seed(db_session)
    assert (await client.post(URL, json=BODY)).status_code == 200
    assert (await client.post(URL, json=BODY)).status_code == 409
    # Bypass the precheck as if another transaction won the race.
    db_session.expunge_all()
    with pytest.raises(ConflictError):
        await SQLAlchemyModelRepository(db_session).copy_mapping("org/a", "org/b")
    assert len(await rows(db_session, "org/b")) == 3


@pytest.mark.parametrize("changes", [
    {"new_name": "  "}, {"new_name": " org/a "}, {"new_name": "x" * 101},
    {"source_model": " "}, {"source_model": 1}, {"providers": []},
])
async def test_invalid_request(client, changes):
    assert (await client.post(URL, json={**BODY, **changes})).status_code == 422


async def test_admin_guard(monkeypatch):
    monkeypatch.setattr(get_settings(), "ALLOW_UNAUTHENTICATED_ADMIN", False)
    app = FastAPI()
    app.include_router(router, prefix="/api")
    app.dependency_overrides[get_model_service] = lambda: None
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        assert (await http.post(URL, json=BODY)).status_code == 401
