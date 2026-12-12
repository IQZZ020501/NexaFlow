"""Atomic quota reservation and idempotent settlement in short transactions."""

from zoneinfo import ZoneInfo

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from app.domain.governance.models import ModelUsageReservation, WorkspaceTokenMonth
from app.domain.platform.models import WorkspaceGovernance
from app.entities.defaults import APP_TIMEZONE_NAME, utc_now
from app.entities.governance import ModelUsageReservation as ReservationEntity
from app.infra.db.mapping import to_entity, to_orm
from app.infra.db.repositories.governance.alerts import record_quota_threshold
from app.infra.db.repositories.governance.model_limits import reserve_model_minute
from app.ports.llm import ModelQuotaExceeded


async def reserve(db, workspace_id, model_id, identity, tokens, *, admission=None):
    deadline, run_id = None, None
    if admission is not None:
        from app.infra.db.repositories.governance.admission import reserve_request_slot

        deadline, run_id = await reserve_request_slot(db, model_id, admission)
    try:
        capped = await reserve_model_minute(db, workspace_id, model_id, tokens)
    except Exception as exc:
        from app.infra.models.admission import model_run_scope
        from app.ports.llm import ModelAdmissionBusy, ModelProviderStatusError

        if admission is not None and model_run_scope.get() and isinstance(exc, ModelProviderStatusError) and exc.status_code == 429:
            raise ModelAdmissionBusy("model_rate_limit", exc.retry_after or 2) from exc
        raise
    governance = await db.get(WorkspaceGovernance, workspace_id)
    limit = governance.monthly_token_limit if governance else None
    period = (
        utc_now()
        .astimezone(ZoneInfo(governance.timezone if governance else APP_TIMEZONE_NAME))
        .strftime("%Y-%m")
    )
    insert = pg_insert if db.bind.dialect.name == "postgresql" else sqlite_insert
    await db.execute(
        insert(WorkspaceTokenMonth)
        .values(
            workspace_id=workspace_id,
            period=period,
            used_tokens=0,
            reserved_tokens=0,
        )
        .on_conflict_do_nothing(index_elements=["workspace_id", "period"])
    )
    statement = update(WorkspaceTokenMonth).where(
        WorkspaceTokenMonth.workspace_id == workspace_id,
        WorkspaceTokenMonth.period == period,
    )
    if limit is not None:
        statement = statement.where(
            WorkspaceTokenMonth.used_tokens
            + WorkspaceTokenMonth.reserved_tokens
            + tokens
            <= limit
        )
    changed = await db.execute(statement.values(
        reserved_tokens=WorkspaceTokenMonth.reserved_tokens + tokens
    ).returning(WorkspaceTokenMonth.used_tokens + WorkspaceTokenMonth.reserved_tokens))
    used = changed.scalar_one_or_none()
    if used is None:
        raise ModelQuotaExceeded()
    if limit is not None:
        await record_quota_threshold(
            db, workspace_id, "monthly_tokens", period, used, limit,
            governance.alert_threshold_percent,
        )
    db.add(
        to_orm(
            ModelUsageReservation,
            ReservationEntity(
                id=identity,
                workspace_id=workspace_id,
                period=period,
                model_id=model_id,
                reserved_tokens=tokens,
                request_expires_at=deadline,
                run_id=run_id,
            ),
        )
    )
    await db.flush()
    return limit is not None or capped


async def settle(db, identity, actual):
    record = await db.scalar(
        select(ModelUsageReservation)
        .where(ModelUsageReservation.id == identity)
        .with_for_update()
    )
    if record is None or record.state not in {"dispatched", "uncertain"}:
        return
    # A missing usage report or an interrupted request may already be billable.
    if actual is None:
        record.state = "uncertain"
        await db.flush()
        return
    changed = await db.execute(
        update(ModelUsageReservation)
        .where(
            ModelUsageReservation.id == identity,
            ModelUsageReservation.state.in_(("dispatched", "uncertain")),
        )
        .values(state="settled", charged_tokens=actual, request_expires_at=None)
    )
    if changed.rowcount != 1:
        return
    await db.execute(
        update(WorkspaceTokenMonth)
        .where(
            WorkspaceTokenMonth.workspace_id == record.workspace_id,
            WorkspaceTokenMonth.period == record.period,
        )
        .values(
            used_tokens=WorkspaceTokenMonth.used_tokens + actual,
            reserved_tokens=WorkspaceTokenMonth.reserved_tokens
            - record.reserved_tokens,
        )
    )


async def get_reservation(db, identity):
    record = await db.get(ModelUsageReservation, identity)
    return to_entity(ReservationEntity, record) if record else None


async def release_request_slot(db, identity):
    """Release only confirmed responses/rejections; billing may stay uncertain."""
    await db.execute(update(ModelUsageReservation).where(
        ModelUsageReservation.id == identity,
    ).values(request_expires_at=None))
