"""Admin-only encrypted configuration export and restore."""

import os

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.exc import SQLAlchemyError

from app.api.deps import DbSession, require_admin_auth
from app.common.admin_auth import is_admin_auth_enabled
from app.config import get_settings
from app.services.config_backup import MAX_BYTES, BackupConflict, export_config, restore_config


def require_backup_settings():
    settings = get_settings()
    if not is_admin_auth_enabled(settings.ADMIN_USERNAME, settings.ADMIN_PASSWORD):
        raise HTTPException(403, "Administrator login required")
    if not os.environ.get("ENCRYPTION_KEY"):
        raise HTTPException(409, "Configure a persistent ENCRYPTION_KEY first")
    if settings.COMMERCIAL_ENABLED:
        raise HTTPException(409, "Commercial installations require a database backup")


router = APIRouter(prefix="/admin/backup", tags=["Admin - Backup"],
                   dependencies=[Depends(require_admin_auth), Depends(require_backup_settings)])


class BackupFile(BaseModel):
    token: str = Field(min_length=1, max_length=MAX_BYTES)


@router.get("")
async def download(db: DbSession):
    try:
        token = await export_config(db)
    except OverflowError:
        raise HTTPException(413, "Configuration exceeds 16 MiB") from None
    return JSONResponse({"token": token}, headers={"Cache-Control": "no-store"})


@router.post("")
async def restore(file: BackupFile, db: DbSession):
    try:
        return await restore_config(db, file.token)
    except BackupConflict:
        raise HTTPException(409, "Restore requires an empty database") from None
    except (ValueError, KeyError, TypeError, ArithmeticError):
        raise HTTPException(400, "Invalid backup, schema or encryption key") from None
    except SQLAlchemyError:
        raise HTTPException(409, "Restore failed. Check database availability and schema") from None
