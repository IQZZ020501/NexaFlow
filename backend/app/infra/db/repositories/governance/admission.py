"""Model occupancy admission, independent from uncertain billing reservations."""

from datetime import timedelta

from sqlalchemy import func, select

from app.domain.agents.models import AGENT_RUN_RUNNING_STATUSES, AgentRunState
from app.domain.applications.admission import AdmissionLimits, aware
from app.domain.governance.models import ModelUsageReservation
from app.infra.db.repositories.runs.admission import lock_admission, record_waiting
from app.infra.db.session import database_now
from app.infra.models.admission import model_run_scope
from app.ports.llm import ModelAdmissionBusy, ModelProviderError


async def reserve_request_slot(db, model_id, limits: AdmissionLimits):
    await lock_admission(db, key=1381322306)
    now = await database_now(db)
    scope = model_run_scope.get()
    run = None
    deadline = now + timedelta(seconds=360)
    if scope:
        run = await db.scalar(
            select(AgentRunState)
            .where(
                AgentRunState.run_id == scope.run_id,
                AgentRunState.worker_task_id == scope.worker_task_id,
                AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
                AgentRunState.lease_expires_at > now,
            )
            .with_for_update()
        )
        if run is None:
            raise ModelProviderError("Run no longer owns model execution.")
        if run.execution_deadline_at:
            if aware(run.execution_deadline_at) <= now:
                raise ModelProviderError("Run execution deadline exceeded.")
            deadline = aware(run.execution_deadline_at) + timedelta(seconds=60)
    total, own = (
        await db.execute(
            select(
                func.count(),
                func.count().filter(ModelUsageReservation.model_id == model_id),
            ).where(ModelUsageReservation.request_expires_at > now)
        )
    ).one()
    if total >= limits.model_global_concurrency or own >= limits.model_concurrency:
        raise ModelAdmissionBusy()
    if scope:
        was_waiting = bool(run.wait_reason)
        run.wait_reason = None
        run.queue_deadline_at = None
        run.next_attempt_at = None
        run.state_version += 1
        if was_waiting:
            record_waiting(db, run)
    return deadline, scope.run_id if scope else None
