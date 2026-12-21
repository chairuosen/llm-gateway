"""Authenticated snapshots of gateway configuration, excluding traffic and usage."""

import asyncio
import base64
import json
from datetime import datetime
from decimal import Decimal

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import DateTime, Numeric, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.encryption import get_encryption_service
from app.common.url_validator import validate_provider_url
from app.db.models import ApiKey, ModelMapping, ModelMappingProvider, RequestLog, ServiceProvider

TABLES = tuple(model.__table__ for model in (ServiceProvider, ApiKey, ModelMapping, ModelMappingProvider))
FORMAT = "llm-gateway/config/v1"
MAX_BYTES = 16 * 1024 * 1024


class BackupConflict(Exception):
    pass


def _cipher() -> Fernet:
    # Separate the file format from provider credential encryption.
    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=None,
               info=FORMAT.encode()).derive(get_encryption_service().key)
    return Fernet(base64.urlsafe_b64encode(key))


async def export_config(db: AsyncSession) -> str:
    if db.get_bind().dialect.name == "postgresql":
        await db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
    data = {}
    for table in TABLES:
        rows = await db.execute(select(table))
        data[table.name] = [dict(row) for row in rows.mappings()]
    raw = json.dumps({"format": FORMAT, "tables": data}, default=str).encode()
    token = _cipher().encrypt(raw)
    if len(token) > MAX_BYTES:
        raise OverflowError
    return token.decode("ascii")


def _decode(token: str) -> dict:
    try:
        payload = json.loads(_cipher().decrypt(token.encode("ascii")))
    except (InvalidToken, UnicodeError, ValueError):
        raise ValueError("Invalid backup") from None
    data = payload["tables"]
    if payload["format"] != FORMAT or set(data) != {table.name for table in TABLES}:
        raise ValueError("Incompatible backup")
    for table in TABLES:
        for row in data[table.name]:
            if set(row) != set(table.c.keys()):
                raise ValueError("Incompatible columns")
            for col in table.c:
                value = row[col.name]
                if value is not None:
                    if isinstance(col.type, DateTime):
                        row[col.name] = datetime.fromisoformat(value)
                    elif isinstance(col.type, Numeric):
                        row[col.name] = Decimal(value)
    models = data["model_mappings"]
    models.sort(key=lambda row: bool(row["alias_target_model"]))
    targets = {row["requested_model"] for row in models if not row["alias_target_model"]}
    if any(row["alias_target_model"] and row["alias_target_model"] not in targets for row in models):
        raise ValueError("Missing alias target")
    providers = {row["id"] for row in data["service_providers"]}
    for row in data["model_mapping_providers"]:
        if row["provider_id"] not in providers or row["requested_model"] not in targets:
            raise ValueError("Invalid mapping")
    return data


async def restore_config(db: AsyncSession, token: str) -> dict[str, int]:
    data = _decode(token)
    for provider in data["service_providers"]:
        await asyncio.to_thread(validate_provider_url, provider["base_url"])
    postgres = db.get_bind().dialect.name == "postgresql"
    async with db.begin():
        if postgres:
            await db.execute(text(
                "LOCK TABLE service_providers, api_keys, model_mappings, "
                "model_mapping_providers, request_logs IN SHARE ROW EXCLUSIVE MODE NOWAIT"
            ))
        for table in (*TABLES, RequestLog.__table__):
            if (await db.execute(select(table.primary_key.columns[0]).limit(1))).first():
                raise BackupConflict
        for table in TABLES:
            rows = data[table.name]
            if rows:
                await db.execute(table.insert(), rows)
                if postgres and "id" in table.c:
                    await db.execute(text(
                        "SELECT setval(pg_get_serial_sequence(:table, 'id'), :last_id, true)"
                    ), {"table": table.name, "last_id": max(row["id"] for row in rows)})
    return {name: len(rows) for name, rows in data.items()}
