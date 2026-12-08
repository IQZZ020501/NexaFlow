"""Persist one visible operations alert per workspace quota period."""

from dataclasses import asdict

from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.governance.models import WorkspaceQuotaAlertPeriod
from app.entities.governance.models import WorkspaceQuotaAlertPeriod as AlertPeriod
from app.infra.observability.system_log import record_system_log


async def record_quota_threshold(
    db: AsyncSession,
    workspace_id: str,
    metric: str,
    period: str,
    used: int,
    limit: int,
    threshold: int,
) -> None:
    if used * 100 < limit * threshold:
        return
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    alerts = WorkspaceQuotaAlertPeriod
    statement = insert(alerts).values(**asdict(AlertPeriod(workspace_id, metric, period)))
    claimed = await db.execute(statement.on_conflict_do_update(
        index_elements=[alerts.workspace_id, alerts.metric],
        set_={"period": statement.excluded.period},
        where=alerts.period < statement.excluded.period,
    ).returning(alerts.workspace_id))
    if claimed.scalar_one_or_none() is not None:
        record_system_log(
            db, "warning", "workspace.quota_threshold",
            "Workspace usage reached its quota alert threshold.",
            details={
                "workspace_id": workspace_id,
                "metric": metric,
                "period": period,
                "used": used,
                "limit": limit,
                "threshold_percent": threshold,
            },
        )
