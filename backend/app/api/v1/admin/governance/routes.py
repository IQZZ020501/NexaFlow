from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    AppSettingsDep,
    DbSessionDep,
    GlobalAdminDep,
    get_settings,
    require_global_admin,
)
from app.application.governance.service import (
    get_admin_health,
    get_network_policy,
    update_network_policy,
)
from app.entities.identity.user import User
from app.infra.config.settings import Settings
from app.infra.db.session import get_db
from app.schemas.governance.contracts import (
    AdminHealthResponse,
    NetworkPolicyResponse,
    NetworkPolicyUpdate,
)

router = APIRouter(prefix="/governance", tags=["governance"])


@router.get("/network-policy")
async def network_policy(
    _: GlobalAdminDep, settings: AppSettingsDep, db: DbSessionDep
) -> NetworkPolicyResponse:
    return await get_network_policy(db, settings)


@router.put("/network-policy")
async def replace_network_policy(
    payload: NetworkPolicyUpdate, actor: GlobalAdminDep, settings: AppSettingsDep, db: DbSessionDep
) -> NetworkPolicyResponse:
    return await update_network_policy(db, settings, actor, payload)


@router.get("/health", response_model=AdminHealthResponse)
async def health(
    _: Annotated[User, Depends(require_global_admin)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AdminHealthResponse:
    """Retrieve the application's administrative health status.
    
    Parameters:
    	settings (Settings): Application settings used to assess health.
    	db (AsyncSession): Database session used to assess health.
    
    Returns:
    	AdminHealthResponse: The current administrative health status.
    """
    return await get_admin_health(db, settings)
