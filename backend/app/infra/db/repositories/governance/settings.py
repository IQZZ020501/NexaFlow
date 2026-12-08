from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.platform.models import WorkspaceGovernance as WorkspaceGovernanceOrm
from app.entities.governance.models import WorkspaceGovernance
from app.infra.db import mapping


async def get(
    db: AsyncSession,
    workspace_id: str,
    *,
    lock: bool = False,
) -> WorkspaceGovernance | None:
    """
    Retrieve workspace governance data for a workspace.
    
    Parameters:
        workspace_id (str): Identifier of the workspace.
        lock (bool): Whether to acquire a row-level lock for quota serialization.
    
    Returns:
        WorkspaceGovernance | None: The workspace governance entity, or `None` if no matching governance row exists.
    """
    if lock:
        statement = (
            select(WorkspaceGovernanceOrm)
            .where(WorkspaceGovernanceOrm.workspace_id == workspace_id)
            .with_for_update()
        )
        row = (await db.execute(statement)).scalar_one_or_none()
    else:
        row = await db.get(WorkspaceGovernanceOrm, workspace_id)
    return mapping.to_entity(WorkspaceGovernance, row) if row is not None else None


async def save(
    db: AsyncSession,
    entity: WorkspaceGovernance,
) -> WorkspaceGovernance:
    """
    Create or update governance settings for a workspace.
    
    Parameters:
    	entity (WorkspaceGovernance): Governance settings to persist.
    
    Returns:
    	WorkspaceGovernance: The persisted workspace governance settings.
    """
    row = await db.get(WorkspaceGovernanceOrm, entity.workspace_id)
    if row is None:
        row = WorkspaceGovernanceOrm(
            workspace_id=entity.workspace_id,
            daily_run_limit=entity.daily_run_limit,
            monthly_token_limit=entity.monthly_token_limit,
            alert_threshold_percent=entity.alert_threshold_percent,
            retention_days=entity.retention_days,
            timezone=entity.timezone,
            updated_by_user_id=entity.updated_by_user_id,
            created_at=entity.created_at,
            updated_at=entity.updated_at,
        )
        db.add(row)
    else:
        for field in (
            "daily_run_limit",
            "monthly_token_limit",
            "alert_threshold_percent",
            "retention_days",
            "timezone",
            "updated_by_user_id",
            "updated_at",
        ):
            setattr(row, field, getattr(entity, field))
    await db.flush()
    return mapping.to_entity(WorkspaceGovernance, row)
async def list_retention_workspace_ids(db: AsyncSession) -> list[str]:
    return list(await db.scalars(
        select(WorkspaceGovernanceOrm.workspace_id)
        .where(WorkspaceGovernanceOrm.retention_days.is_not(None))
        .order_by(WorkspaceGovernanceOrm.workspace_id)
    ))
