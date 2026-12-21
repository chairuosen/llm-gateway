from decimal import Decimal

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError

from app.common.encryption import get_encryption_service

from app.api.deps import get_db, require_admin_auth
from app.config import get_settings
from app.db.models import ApiKey, ModelMapping, ModelMappingProvider, ServiceProvider
from app.main import app
from app.services.config_backup import TABLES


@pytest.mark.asyncio
async def test_config_backup_roundtrip(db_session, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "ADMIN_USERNAME", "test")
    monkeypatch.setattr(settings, "ADMIN_PASSWORD", "test")
    monkeypatch.setattr(settings, "COMMERCIAL_ENABLED", False)
    monkeypatch.setattr(settings, "ALLOW_PRIVATE_IP_PROVIDER", True)
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db_session)
    url = "/api/admin/backup"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        assert (await ac.get(url)).status_code == 401
        monkeypatch.setitem(app.dependency_overrides, require_admin_auth, lambda: None)
        monkeypatch.delenv("ENCRYPTION_KEY", raising=False)
        assert (await ac.get(url)).status_code == 409
        monkeypatch.setenv("ENCRYPTION_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
        provider = ServiceProvider(id=7, name="example", protocol="openai",
                                   base_url="https://127.0.0.1", extra_query_params={"mode": "a"})
        provider.api_key = "provider-secret"
        db_session.add_all([provider, ApiKey(key_name="key", key_value="client-secret",
                            allowed_models=["alias"], daily_cost_limit=Decimal("1.250001")),
                            ModelMapping(requested_model="chat")])
        await db_session.flush()
        db_session.add_all([ModelMapping(requested_model="alias", model_type="alias",
                                        alias_target_model="chat"),
                            ModelMappingProvider(provider_id=7, requested_model="chat",
                                                 target_model_name="upstream")])
        await db_session.commit()
        response = await ac.get(url)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert "secret" not in response.text
        file = response.json()
        await db_session.rollback()
        assert (await ac.post(url, json=file)).status_code == 409
        for table in reversed(TABLES):
            await db_session.execute(delete(table))
        await db_session.commit()
        db_session.expunge_all()
        assert (await ac.post(url, json={"token": file["token"][10:]})).status_code == 400
        with monkeypatch.context() as patch:
            patch.setattr(get_encryption_service(), "_key", bytes(range(32)))
            assert (await ac.post(url, json=file)).status_code == 400

        execute = db_session.execute

        async def fail_on_mapping(statement, *args, **kwargs):
            if getattr(statement, "table", None) is ModelMappingProvider.__table__:
                raise SQLAlchemyError("Simulated write failure")
            return await execute(statement, *args, **kwargs)

        with monkeypatch.context() as patch:
            patch.setattr(db_session, "execute", fail_on_mapping)
            assert (await ac.post(url, json=file)).status_code == 409
        # A retry can succeed only if all earlier writes were rolled back.
        restored = await ac.post(url, json=file)
        assert restored.status_code == 200, restored.text
        assert restored.json()["model_mappings"] == 2
        key = await db_session.scalar(select(ApiKey))
        assert key.key_value == "client-secret"
        assert key.daily_cost_limit == Decimal("1.250001")
        assert key.allowed_models == ["alias"]
        assert (await db_session.get(ServiceProvider, 7)).api_key == "provider-secret"
        assert (await db_session.get(ModelMapping, "alias")).alias_target_model == "chat"
        assert (await db_session.scalar(select(ModelMappingProvider))).provider_id == 7
