# ruff: noqa: F401
import hashlib
import json
from dataclasses import fields
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import and_, case, delete, exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.domain.agents.models import (
    AGENT_CHAT_WAIT_ERROR,
    AGENT_CHAT_WAIT_LIMIT,
    AGENT_RUN_ACTIVE_STATUSES,
    AGENT_RUN_AWAITING_APPROVAL_STATUS,
    AGENT_RUN_AWAITING_APPROVAL_STATUSES,
    AGENT_RUN_AWAITING_CHILD_STATUS,
    AGENT_RUN_AWAITING_CHILD_STATUSES,
    AGENT_RUN_AWAITING_INPUT_STATUS,
    AGENT_RUN_AWAITING_INPUT_STATUSES,
    AGENT_RUN_CANCELLED_STATUS,
    AGENT_RUN_FAILED_STATUS,
    AGENT_RUN_LEGACY_CLAIMABLE_STATUSES,
    AGENT_RUN_QUEUED_STATUS,
    AGENT_RUN_RUNNING_STATUS,
    AGENT_RUN_RUNNING_STATUSES,
    AGENT_RUN_SUCCEEDED_STATUS,
    AGENT_RUN_UNIFIED_AWAITING_APPROVAL_STATUS,
    AGENT_RUN_UNIFIED_AWAITING_CHILD_STATUS,
    AGENT_RUN_UNIFIED_AWAITING_INPUT_STATUS,
    AGENT_RUN_UNIFIED_CLAIMABLE_STATUSES,
    AGENT_RUN_UNIFIED_QUEUED_STATUS,
    AGENT_RUN_UNIFIED_RUNNING_STATUS,
    AGENT_TOOL_UNCERTAIN_ERROR,
    Agent,
    AgentApiCredential,
    AgentKnowledgeBase,
    AgentPublicationVersion,
    AgentRun,
    AgentRunEvent,
    AgentRunSnapshot,
    AgentRunState,
    agent_run_storage_statuses,
)
from app.domain.applications.admission import resumed_execution_deadline
from app.domain.platform.models import ResourcePermission as ResourcePermissionORM
from app.domain.tools.models import ToolInvocation
from app.domain.workflows.models import WorkflowNodeExecution, WorkflowRunDetail
from app.entities.agents import Agent as AgentEntity
from app.entities.agents import AgentApiCredential as AgentApiCredentialEntity
from app.entities.agents import (
    AgentPublicationVersion as AgentPublicationVersionEntity,
)
from app.entities.agents import AgentToolCall as AgentToolCallEntity
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun as AgentRunEntity
from app.entities.runs import AgentRunEvent as AgentRunEventEntity
from app.entities.tools import ToolInvocation as ToolInvocationEntity
from app.infra.db.mapping import (
    refresh_entity,
    save,
    to_entity,
    to_orm,
)
from app.infra.db.repositories.runs.responses import response_snapshot_exists


async def claim_agent_run(
    db: AsyncSession,
    run_id: str,
    worker_task_id: str,
    started_at: datetime,
    lease_expires_at: datetime,
    *,
    generation: str = "legacy",
    execution_deadline_at: datetime | None = None,
    admission_limits=None,
) -> bool:
    if admission_limits is not None:
        from app.infra.db.repositories.runs.admission import allow_claim

        if not await allow_claim(db, run_id, started_at, admission_limits):
            return False
    claimable_statuses = (
        AGENT_RUN_UNIFIED_CLAIMABLE_STATUSES
        if generation == "unified"
        else AGENT_RUN_LEGACY_CLAIMABLE_STATUSES
    )
    running_status = (
        AGENT_RUN_UNIFIED_RUNNING_STATUS
        if generation == "unified"
        else AGENT_RUN_RUNNING_STATUS
    )
    values: dict[str, Any] = {
        "status": running_status,
        "attempts": AgentRunState.attempts + 1,
        "state_version": AgentRunState.state_version + 1,
        "worker_task_id": worker_task_id,
        "lease_expires_at": lease_expires_at,
        "started_at": func.coalesce(AgentRunState.started_at, started_at),
        "finished_at": None,
        "updated_at": started_at,
        "admitted_at": started_at,
        "queue_deadline_at": case(
            (AgentRunState.wait_reason.in_(("model_capacity", "model_rate_limit")), AgentRunState.queue_deadline_at),
            else_=None,
        ),
        "next_attempt_at": None,
        "wait_reason": case(
            (AgentRunState.wait_reason.in_(("model_capacity", "model_rate_limit")), AgentRunState.wait_reason),
            else_=None,
        ),
    }
    if execution_deadline_at is not None:
        values["execution_deadline_at"] = func.coalesce(
            AgentRunState.execution_deadline_at,
            execution_deadline_at,
        )
    result = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.worker_generation == generation,
            AgentRunState.attempts < AgentRunState.max_attempts,
            or_(
                AgentRunState.status == claimable_statuses[0],
                and_(
                    AgentRunState.status == claimable_statuses[1],
                    or_(
                        AgentRunState.lease_expires_at.is_(None),
                        AgentRunState.lease_expires_at <= started_at,
                    ),
                ),
            ),
        )
        .values(**values)
    )
    if admission_limits is not None and result.rowcount:
        from app.infra.db.repositories.runs.admission import record_waiting

        row = await db.get(AgentRunState, run_id, populate_existing=True)
        record_waiting(db, row)
    return bool(result.rowcount)

async def renew_agent_run_lease(
    db: AsyncSession,
    run_id: str,
    worker_task_id: str,
    lease_expires_at: datetime,
) -> bool:
    # Admission can reuse the slot as soon as the lease expires, even if
    # nobody has reclaimed this particular Run.
    now = func.clock_timestamp() if db.get_bind().dialect.name == "postgresql" else utc_now()
    result = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
            AgentRunState.worker_task_id == worker_task_id,
            AgentRunState.lease_expires_at > now,
        )
        .execution_options(synchronize_session="fetch")
        .values(
            lease_expires_at=lease_expires_at,
            state_version=AgentRunState.state_version + 1,
            updated_at=func.now(),
        )
    )
    return bool(result.rowcount)

async def save_agent_run_checkpoint(
    db: AsyncSession,
    run_id: str,
    worker_task_id: str,
    checkpoint: dict,
    checkpoint_phase: str,
) -> bool:
    values = {
        "checkpoint": checkpoint,
        "checkpoint_phase": checkpoint_phase,
        "state_version": AgentRunState.state_version + 1,
        "updated_at": func.now(),
    }
    if "model_usage" in checkpoint:
        values["model_usage"] = checkpoint["model_usage"]
    result = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
            AgentRunState.worker_task_id == worker_task_id,
        )
        .values(**values)
    )
    return bool(result.rowcount)

async def requeue_owned_agent_run(
    db: AsyncSession,
    run_id: str,
    worker_task_id: str,
) -> bool:
    updated = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
            AgentRunState.worker_task_id == worker_task_id,
        )
        .values(
            status=case(
                (
                    AgentRunState.worker_generation == "unified",
                    AGENT_RUN_UNIFIED_QUEUED_STATUS,
                ),
                else_=AGENT_RUN_QUEUED_STATUS,
            ),
            attempts=case(
                (AgentRunState.attempts > 0, AgentRunState.attempts - 1),
                else_=0,
            ),
            state_version=AgentRunState.state_version + 1,
            worker_task_id=None,
            lease_expires_at=None,
            updated_at=func.now(),
        )
    )
    return bool(updated.rowcount)


async def expire_agent_chat_waits(
    db: AsyncSession, now: datetime, *, run_id: str | None = None
) -> dict[str, str]:
    """Lock RunState before calls, just like approval, answer and cancellation."""
    from app.infra.db.repositories.execution import sessions
    from app.infra.db.repositories.tools import repository as tools

    waiting = (*AGENT_RUN_AWAITING_APPROVAL_STATUSES, *AGENT_RUN_AWAITING_INPUT_STATUSES)
    # Old workers paused an already dispatched, unconfirmed call as an approval.
    uncertain = exists().where(
        ToolInvocation.run_id == AgentRunState.run_id,
        ToolInvocation.status == "uncertain",
    )
    chat_expired = and_(
        AgentRunState.access_source.in_(("console", "public")),
        ~exists().where(WorkflowRunDetail.run_id == AgentRunState.run_id),
        or_(AgentRunState.updated_at <= now - AGENT_CHAT_WAIT_LIMIT, uncertain),
    )
    response_expired = and_(
        AgentRunState.access_source == "api",
        response_snapshot_exists(),
        or_(
            AgentRunState.execution_deadline_at <= now,
            exists().where(
                WorkflowRunDetail.run_id == AgentRunState.run_id,
                WorkflowRunDetail.deadline_at <= now,
            ),
            AgentRunState.updated_at <= now - AGENT_CHAT_WAIT_LIMIT,
            uncertain,
        ),
    )
    query = select(AgentRunState.run_id).where(
        AgentRunState.status.in_(waiting), or_(chat_expired, response_expired)
    )
    if run_id is not None:
        query = query.where(AgentRunState.run_id == run_id)
    candidates = (
        query.order_by(AgentRunState.updated_at, AgentRunState.run_id)
        .limit(200)
        .with_for_update(skip_locked=run_id is None)
    )
    rows = await db.execute(
        update(AgentRunState)
        .where(AgentRunState.run_id.in_(candidates))
        .values(
            status=AGENT_RUN_FAILED_STATUS,
            state_version=AgentRunState.state_version + 1,
            last_error=case(
                (uncertain, AGENT_TOOL_UNCERTAIN_ERROR), else_=AGENT_CHAT_WAIT_ERROR
            ),
            worker_task_id=None,
            lease_expires_at=None,
            wait_reason=None,
            queue_deadline_at=None,
            next_attempt_at=None,
            finished_at=now,
            updated_at=now,
        )
        .returning(AgentRunState.run_id, AgentRunState.last_error)
    )
    expired = {identity: error for identity, error in rows}
    if not expired:
        return {}
    for message in set(expired.values()):
        ids = [key for key, error in expired.items() if error == message]
        await tools.settle_exhausted_agent_tool_invocations(
            db, ids, now, failure_message=message
        )
    await db.execute(
        update(WorkflowNodeExecution)
        .where(
            WorkflowNodeExecution.run_id.in_(list(expired)),
            WorkflowNodeExecution.status.in_(("awaiting_input", "awaiting_approval")),
        )
        .values(
            status="failed", error=AGENT_CHAT_WAIT_ERROR, finished_at=now, updated_at=now
        )
    )
    await sessions.close_runs(db, list(expired))
    return expired


async def _resumed_execution_deadline(
    db: AsyncSession,
    run_id: str,
    statuses: tuple[str, ...],
    resumed_at: datetime,
) -> datetime | None:
    paused = (
        await db.execute(
            select(
                AgentRunState.execution_deadline_at,
                AgentRunState.updated_at,
                AgentRunState.access_source,
                response_snapshot_exists().label("is_response"),
            )
            .where(
                AgentRunState.run_id == run_id,
                AgentRunState.status.in_(statuses),
            )
            .with_for_update()
        )
    ).first()
    if paused is None or paused.execution_deadline_at is None:
        return None
    if paused.is_response:
        return paused.execution_deadline_at
    return resumed_execution_deadline(
        paused.execution_deadline_at, paused.updated_at, resumed_at, paused.access_source
    )


async def queue_agent_run(
    db: AsyncSession,
    run_id: str,
) -> bool:
    resumed_at = utc_now()
    execution_deadline_at = await _resumed_execution_deadline(
        db,
        run_id,
        AGENT_RUN_AWAITING_APPROVAL_STATUSES,
        resumed_at,
    )
    updated = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_AWAITING_APPROVAL_STATUSES),
        )
        .values(
            status=case(
                (
                    AgentRunState.worker_generation == "unified",
                    AGENT_RUN_UNIFIED_QUEUED_STATUS,
                ),
                else_=AGENT_RUN_QUEUED_STATUS,
            ),
            state_version=AgentRunState.state_version + 1,
            last_error=None,
            worker_task_id=None,
            lease_expires_at=None,
            # The previous delivery was consumed before the pause. A resume
            # needs its own first delivery, then normal duplicate suppression.
            redispatched_at=None,
            execution_deadline_at=execution_deadline_at,
            updated_at=resumed_at,
        )
    )
    return bool(updated.rowcount)

async def queue_agent_run_from_input(
    db: AsyncSession,
    run_id: str,
    checkpoint: dict,
) -> bool:
    resumed_at = utc_now()
    execution_deadline_at = await _resumed_execution_deadline(
        db,
        run_id,
        AGENT_RUN_AWAITING_INPUT_STATUSES,
        resumed_at,
    )
    updated = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_AWAITING_INPUT_STATUSES),
        )
        .values(
            status=case(
                (
                    AgentRunState.worker_generation == "unified",
                    AGENT_RUN_UNIFIED_QUEUED_STATUS,
                ),
                else_=AGENT_RUN_QUEUED_STATUS,
            ),
            checkpoint=checkpoint,
            state_version=AgentRunState.state_version + 1,
            last_error=None,
            worker_task_id=None,
            lease_expires_at=None,
            redispatched_at=None,
            execution_deadline_at=execution_deadline_at,
            updated_at=resumed_at,
        )
    )
    return bool(updated.rowcount)

async def queue_agent_run_from_child(
    db: AsyncSession,
    run_id: str,
) -> bool:
    updated = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_AWAITING_CHILD_STATUSES),
        )
        .values(
            status=case(
                (
                    AgentRunState.worker_generation == "unified",
                    AGENT_RUN_UNIFIED_QUEUED_STATUS,
                ),
                else_=AGENT_RUN_QUEUED_STATUS,
            ),
            state_version=AgentRunState.state_version + 1,
            last_error=None,
            worker_task_id=None,
            lease_expires_at=None,
            redispatched_at=None,
            updated_at=func.now(),
        )
    )
    return bool(updated.rowcount)

async def fail_agent_run_waiting_for_child(
    db: AsyncSession,
    run_id: str,
    error: str,
    finished_at: datetime,
) -> bool:
    updated = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_AWAITING_CHILD_STATUSES),
        )
        .values(
            status=AGENT_RUN_FAILED_STATUS,
            state_version=AgentRunState.state_version + 1,
            last_error=error,
            worker_task_id=None,
            lease_expires_at=None,
            finished_at=finished_at,
            updated_at=finished_at,
        )
    )
    return bool(updated.rowcount)

async def cancel_agent_run_tree(
    db: AsyncSession,
    run_id: str,
    finished_at: datetime,
) -> list[str]:
    # Serialize with spawn before enumerating children. Under READ COMMITTED
    # the next statement also sees a child committed while this lock waited.
    await db.execute(
        select(AgentRunState.run_id)
        .where(AgentRunState.run_id == run_id)
        .with_for_update()
    )
    cancelled = list(
        await db.scalars(
            select(AgentRun.id)
            .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
            .where(
                or_(AgentRun.id == run_id, AgentRun.root_run_id == run_id),
                AgentRunState.status.in_(AGENT_RUN_ACTIVE_STATUSES),
            )
            .with_for_update(of=AgentRunState)
        )
    )
    if not cancelled:
        return []
    await db.execute(
        update(AgentRunState)
        .where(AgentRunState.run_id.in_(cancelled))
        .values(
            status=AGENT_RUN_CANCELLED_STATUS,
            state_version=AgentRunState.state_version + 1,
            last_error="Cancelled by user.",
            wait_reason=None,
            queue_deadline_at=None,
            next_attempt_at=None,
            worker_task_id=None,
            lease_expires_at=None,
            finished_at=finished_at,
            updated_at=finished_at,
        )
    )
    from app.infra.db.repositories.tools import repository as tool_repository

    await tool_repository.settle_cancelled_agent_tool_invocations(
        db, cancelled, finished_at
    )
    await db.execute(
        update(WorkflowNodeExecution)
        .where(
            WorkflowNodeExecution.run_id.in_(cancelled),
            WorkflowNodeExecution.status.in_(
                ("running", "awaiting_input", "awaiting_approval", "awaiting_child")
            ),
        )
        .values(
            status="failed",
            error="Workflow run was cancelled.",
            finished_at=finished_at,
            updated_at=finished_at,
        )
    )
    return cancelled

async def list_recoverable_agent_run_ids(
    db: AsyncSession,
    now: datetime,
    limit: int = 200,
    *,
    generation: str = "legacy",
    redispatch_after: timedelta,
) -> list[str]:
    """Return claimable runs whose last delivery is overdue.

    A queued run already had a message published when it entered the queue, so
    it is only re-published once that message has had ``redispatch_after`` to be
    consumed. A run whose lease expired gets one delivery right away; further
    deliveries again wait ``redispatch_after``.
    """
    claimable_statuses = (
        AGENT_RUN_UNIFIED_CLAIMABLE_STATUSES
        if generation == "unified"
        else AGENT_RUN_LEGACY_CLAIMABLE_STATUSES
    )
    from app.domain.automations.models import Automation, AutomationExecution

    paused_dispatch = select(AutomationExecution.id).join(
        Automation, Automation.id == AutomationExecution.automation_id,
    ).where(
        AutomationExecution.run_id == AgentRunState.run_id,
        AutomationExecution.dispatch_status == "pending_dispatch",
        Automation.status == "paused",
    ).exists()
    delivery_overdue_at = now - redispatch_after
    not_recently_redispatched = or_(
        AgentRunState.redispatched_at.is_(None),
        AgentRunState.redispatched_at <= delivery_overdue_at,
    )
    rows = await db.scalars(
        select(AgentRunState.run_id)
        .join(AgentRun, AgentRun.id == AgentRunState.run_id)
        .where(
            ~paused_dispatch,
            AgentRunState.worker_generation == generation,
            AgentRunState.attempts < AgentRunState.max_attempts,
            or_(
                and_(
                    AgentRunState.status == claimable_statuses[0],
                    AgentRunState.updated_at <= delivery_overdue_at,
                    not_recently_redispatched,
                ),
                and_(
                    AgentRunState.status == claimable_statuses[1],
                    or_(
                        AgentRunState.lease_expires_at.is_(None),
                        AgentRunState.lease_expires_at <= now,
                    ),
                    or_(
                        not_recently_redispatched,
                        AgentRunState.redispatched_at
                        < AgentRunState.lease_expires_at,
                    ),
                ),
            ),
        )
        .order_by(AgentRun.created_at, AgentRun.id)
        .limit(limit)
    )
    return list(rows.all())


async def mark_agent_runs_redispatched(
    db: AsyncSession,
    run_ids: list[str],
    redispatched_at: datetime,
) -> None:
    if not run_ids:
        return
    await db.execute(
        update(AgentRunState)
        .where(AgentRunState.run_id.in_(run_ids))
        .values(
            redispatched_at=redispatched_at,
            # Recovery and resume read updated_at as the time a run entered its
            # current status; a re-published message is not a status change.
            updated_at=AgentRunState.updated_at,
        )
    )

async def fail_exhausted_agent_run_ids(
    db: AsyncSession,
    now: datetime,
    *,
    generation: str = "legacy",
) -> list[str]:
    claimable_statuses = (
        AGENT_RUN_UNIFIED_CLAIMABLE_STATUSES
        if generation == "unified"
        else AGENT_RUN_LEGACY_CLAIMABLE_STATUSES
    )
    updated = await db.scalars(
        update(AgentRunState)
        .where(
            AgentRunState.worker_generation == generation,
            AgentRunState.attempts >= AgentRunState.max_attempts,
            or_(
                AgentRunState.status == claimable_statuses[0],
                and_(
                    AgentRunState.status == claimable_statuses[1],
                    or_(
                        AgentRunState.lease_expires_at.is_(None),
                        AgentRunState.lease_expires_at <= now,
                    ),
                ),
            ),
        )
        .values(
            status=AGENT_RUN_FAILED_STATUS,
            state_version=AgentRunState.state_version + 1,
            last_error="Agent run retry limit reached.",
            worker_task_id=None,
            lease_expires_at=None,
            finished_at=now,
            updated_at=now,
        )
        .returning(AgentRunState.run_id)
    )
    exhausted_run_ids = list(updated.all())
    if not exhausted_run_ids:
        return []
    from app.infra.db.repositories.tools import repository as tool_repository

    await tool_repository.settle_exhausted_agent_tool_invocations(
        db, exhausted_run_ids, now
    )
    await db.execute(
        update(WorkflowNodeExecution)
        .where(
            WorkflowNodeExecution.run_id.in_(exhausted_run_ids),
            WorkflowNodeExecution.status == "running",
        )
        .values(
            status="failed",
            error=(
                "Workflow run retry limit reached before the node result was "
                "durably recorded."
            ),
            finished_at=now,
            updated_at=now,
        )
    )
    return exhausted_run_ids

async def fail_exhausted_agent_runs(db: AsyncSession, now: datetime) -> int:
    return len(await fail_exhausted_agent_run_ids(db, now))
