import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text

from app.api.deps import get_db
from app.common.time import utc_now_naive
from app.config import get_settings
from app.db.models import ModelMapping, ModelMappingProvider, RequestLog, ServiceProvider
from app.main import app


@pytest.mark.asyncio
async def test_delete_provider_preserves_request_history(db_session, monkeypatch):
    monkeypatch.delenv("ADMIN_USERNAME", raising=False)
    monkeypatch.delenv("ADMIN_PASSWORD", raising=False)
    get_settings.cache_clear()
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db_session)
    if db_session.get_bind().dialect.name == "sqlite":
        await db_session.execute(text("PRAGMA foreign_keys=ON"))
    providers = [
        ServiceProvider(name=name, base_url="https://example.com", protocol="openai")
        for name in ("removed", "retained")
    ]
    db_session.add_all(providers)
    await db_session.flush()
    logs = [
        RequestLog(request_time=utc_now_naive(), provider_id=p.id, provider_name=p.name)
        for p in providers
    ]
    db_session.add_all(logs)
    db_session.add(ModelMapping(requested_model="example"))
    await db_session.flush()
    db_session.add(ModelMappingProvider(
        requested_model="example", provider_id=providers[0].id, target_model_name="target"
    ))
    await db_session.commit()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        url = f"/api/admin/providers/{providers[0].id}"
        assert (await client.delete(url)).status_code == 409
        await db_session.refresh(logs[0])
        assert logs[0].provider_id == providers[0].id
        assert (await client.delete("/api/admin/models/example")).status_code == 204
        response = await client.delete(url)
    assert response.status_code == 204
    assert await db_session.get(ServiceProvider, providers[0].id) is None
    for log in logs:
        await db_session.refresh(log)
    # Upstream removes the FK so historical provider IDs survive deletion.
    assert logs[0].provider_id == providers[0].id
    assert logs[0].provider_name == "removed"
    assert logs[1].provider_id == providers[1].id
