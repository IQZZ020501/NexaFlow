"""Short, serialized admission transactions over the authoritative Run state.

PostgreSQL is the admission authority; Redis is only the delivery transport.
No network or model call is made while holding the admission lock.
"""

from collections import Counter, defaultdict, deque
from datetime import datetime, timedelta

from sqlalchemy import func, or_, select, text, update
from sqlalchemy.orm import load_only

from app.domain.agents.models import (
    AGENT_RUN_ACTIVE_STATUSES,
    AGENT_RUN_RUNNING_STATUSES,
    AgentRun,
    AgentRunEvent,
    AgentRunSnapshot,
    AgentRunState,
)
from app.domain.agents.subagents import MAX_PARALLEL_SUBAGENTS
from app.domain.applications.admission import (
    AdmissionLimits,
    RunQueueFull,
    aware,
    waiting_state,
)
from app.infra.db.session import database_now

QUEUED = ("queued", "queued_v2")
LOCK_ID = 1381322305
DELIVERY_RETRY_SECONDS = 1


async def lock_admission(db, key=LOCK_ID):
    if db.get_bind().dialect.name == "postgresql":
        await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


def record_waiting(db, row):
    waiting = waiting_state(row)
    if waiting:
        waiting = {
            key: value.isoformat() if isinstance(value, datetime) else value
            for key, value in waiting.items()
        }
    db.add(
        AgentRunEvent(
            workspace_id=row.workspace_id,
            run_id=row.run_id,
            event={
                "type": "waiting",
                "status": "queued" if row.status in QUEUED else "running",
                "waiting": waiting,
            },
        )
    )


async def initialize_waiters(db, now, limits):
    # Resumed approvals/forms and pre-upgrade Runs also get a bounded wait.
    rows = await db.scalars(
        select(AgentRunState).where(
            AgentRunState.status.in_(QUEUED),
            AgentRunState.wait_reason.is_(None),
        )
    )
    for row in rows:
        row.queued_at = now
        row.queue_deadline_at = min(
            now + timedelta(seconds=limits.wait_seconds),
            aware(row.execution_deadline_at)
            if row.execution_deadline_at
            else now + timedelta(seconds=limits.wait_seconds),
        )
        row.next_attempt_at = now
        row.wait_reason = "worker"
        row.state_version += 1
        record_waiting(db, row)
    await db.flush()


async def expire_waiters(db, now):
    failure = "Run queue wait deadline exceeded."
    expired = list(
        await db.scalars(
            update(AgentRunState)
            .where(
                AgentRunState.status.in_(QUEUED),
                AgentRunState.queue_deadline_at <= now,
            )
            .values(
                status="failed",
                last_error=failure,
                wait_reason=None,
                finished_at=now,
                worker_task_id=None,
                lease_expires_at=None,
                state_version=AgentRunState.state_version + 1,
                updated_at=now,
            )
            .returning(AgentRunState.run_id)
        )
    )
    if expired:
        from app.domain.workflows.models import WorkflowNodeExecution
        from app.infra.db.repositories.execution import sessions
        from app.infra.db.repositories.tools import repository as tools

        await tools.settle_exhausted_agent_tool_invocations(
            db, expired, now, failure_message=failure
        )
        await db.execute(
            update(WorkflowNodeExecution)
            .where(
                WorkflowNodeExecution.run_id.in_(expired),
                WorkflowNodeExecution.status.in_(
                    ("running", "awaiting_input", "awaiting_approval", "awaiting_child")
                ),
            )
            .values(
                status="failed",
                error=failure,
                finished_at=now,
                updated_at=now,
            )
        )
        await sessions.close_runs(db, expired)


async def prepare_queue(db, run, limits: AdmissionLimits):
    await lock_admission(db)
    now = await database_now(db)
    await initialize_waiters(db, now, limits)
    await expire_waiters(db, now)
    counts = dict(
        (
            await db.execute(
                select(
                    AgentRunState.workspace_id,
                    func.count(),
                )
                .where(AgentRunState.status.in_(AGENT_RUN_ACTIVE_STATUSES))
                .group_by(AgentRunState.workspace_id)
            )
        ).all()
    )
    if sum(counts.values()) >= limits.queue_size:
        raise RunQueueFull("Run queue is full. Please try again later.")
    if counts.get(run.workspace_id, 0) >= limits.workspace_queue_size:
        raise RunQueueFull("Workspace run queue is full. Please try again later.")
    run.queued_at = now
    run.queue_deadline_at = now + timedelta(seconds=limits.wait_seconds)
    if run.execution_deadline_at:
        run.queue_deadline_at = min(run.queue_deadline_at, aware(run.execution_deadline_at))
    run.next_attempt_at = now
    run.wait_reason = "worker"


async def candidates(db, now, limits: AdmissionLimits):
    """Round-robin workspaces, FIFO among runnable work of each workspace."""
    from app.domain.automations.models import Automation, AutomationExecution

    # Keep checkpoints and result bodies out of the admission lock. Only
    # selected waiters need writable ORM state for their delivery stamp.
    identity = (
        AgentRunState.run_id,
        AgentRunState.workspace_id,
        AgentRunState.access_source,
        AgentRunState.consumer_id,
    )
    live = (await db.execute(
        select(*identity).where(
            AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
            AgentRunState.lease_expires_at > now,
        )
    )).all()
    free = limits.run_concurrency - len(live)
    if free <= 0:
        return []

    paused = (
        select(AutomationExecution.id)
        .join(
            Automation,
            Automation.id == AutomationExecution.automation_id,
        )
        .where(
            AutomationExecution.run_id == AgentRunState.run_id,
            AutomationExecution.dispatch_status == "pending_dispatch",
            Automation.status == "paused",
        )
        .exists()
    )
    waiting = list(
        (
            await db.scalars(
                select(AgentRunState)
                .options(load_only(
                    *identity,
                    AgentRunState.queued_at,
                    AgentRunState.redispatched_at,
                    AgentRunState.worker_generation,
                ))
                .join(
                    AgentRun,
                    AgentRun.id == AgentRunState.run_id,
                )
                .where(
                    ~paused,
                    or_(
                        AgentRunState.status.in_(QUEUED),
                        (
                            AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES)
                            & or_(
                                AgentRunState.lease_expires_at.is_(None),
                                AgentRunState.lease_expires_at <= now,
                            )
                        ),
                    ),
                    AgentRunState.attempts < AgentRunState.max_attempts,
                    or_(
                        AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
                        AgentRunState.queue_deadline_at.is_(None),
                        AgentRunState.queue_deadline_at > now,
                    ),
                    or_(
                        # Recover lost running deliveries even after their
                        # deadline so the executor can finalize them safely.
                        AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
                        AgentRunState.execution_deadline_at.is_(None),
                        AgentRunState.execution_deadline_at > now,
                    ),
                    or_(
                        AgentRunState.next_attempt_at.is_(None),
                        AgentRunState.next_attempt_at <= now,
                    ),
                )
                .order_by(
                    func.coalesce(AgentRunState.queued_at, AgentRun.created_at),
                    AgentRun.id,
                )
            )
        ).all()
    )
    if not waiting:
        return []
    workspaces = Counter(item.workspace_id for item in live)
    consumers = Counter(
        (item.workspace_id, item.access_source, item.consumer_id) for item in live
    )
    # The ordinary consumer ceiling often already bounds siblings. Retain
    # the per-parent limit when operators raise that ceiling.
    parents = {}
    if limits.consumer_concurrency > MAX_PARALLEL_SUBAGENTS:
        parents = dict((await db.execute(
            select(AgentRun.id, AgentRun.parent_run_id)
            .join(AgentRunSnapshot, AgentRunSnapshot.run_id == AgentRun.id)
            .where(
                AgentRun.id.in_([item.run_id for item in (*live, *waiting)]),
                AgentRun.parent_run_id.is_not(None),
                AgentRunSnapshot.application_snapshot["subagent"]["call_id"].as_string().is_not(None),
            )
        )).all())
    siblings = Counter(parents[item.run_id] for item in live if item.run_id in parents)
    queues = defaultdict(deque)
    for item in waiting:
        queues[item.workspace_id].append(item)
    recent = {}
    if len(queues) > 1:
        recent = dict((await db.execute(
            select(AgentRunState.workspace_id, func.max(AgentRunState.admitted_at))
            .where(AgentRunState.workspace_id.in_(queues.keys()))
            .group_by(AgentRunState.workspace_id)
        )).all())
    order = sorted(
        queues,
        key=lambda workspace: (
            aware(recent[workspace]).timestamp() if recent.get(workspace) else 0,
            aware(queues[workspace][0].queued_at).timestamp()
            if queues[workspace][0].queued_at
            else 0,
            workspace,
        ),
    )
    selected = []
    while free and order:
        next_round = []
        for workspace in order:
            if not free:
                break
            if workspaces[workspace] >= limits.workspace_concurrency:
                continue
            queue = queues[workspace]
            candidate = next(
                (
                    item
                    for item in queue
                    if consumers[(workspace, item.access_source, item.consumer_id)]
                    < limits.consumer_concurrency
                    and siblings[parents.get(item.run_id)] < MAX_PARALLEL_SUBAGENTS
                ),
                None,
            )
            if candidate is None:
                continue
            queue.remove(candidate)
            selected.append(candidate)
            if candidate.run_id in parents:
                siblings[parents[candidate.run_id]] += 1
            free -= 1
            workspaces[workspace] += 1
            consumers[(workspace, candidate.access_source, candidate.consumer_id)] += 1
            if queue:
                next_round.append(workspace)
        order = next_round
    return selected


async def allow_claim(db, run_id: str, now: datetime, limits: AdmissionLimits):
    await lock_admission(db)
    await initialize_waiters(db, now, limits)
    await expire_waiters(db, now)
    row = await db.get(AgentRunState, run_id, populate_existing=True)
    if row is None:
        return False
    if row.status not in (*QUEUED, *AGENT_RUN_RUNNING_STATUSES):
        return False
    if (
        row.status in AGENT_RUN_RUNNING_STATUSES
        and row.lease_expires_at
        and aware(row.lease_expires_at) > now
    ):
        return False
    eligible = await candidates(db, now, limits)
    if any(item.run_id == run_id for item in eligible):
        return True
    dirty = False
    if row.redispatched_at is not None:
        # This delivery is being dropped because capacity was taken before
        # claim; release the delivery stamp so the next wake can re-dispatch
        # once a slot opens instead of waiting for the full lease window.
        row.redispatched_at = None
        dirty = True
    if row.wait_reason in {None, "worker"}:
        row.wait_reason = "run_capacity"
        row.state_version += 1
        record_waiting(db, row)
        dirty = True
    if dirty:
        await db.flush()
    return False


async def ready_deliveries(db, limits: AdmissionLimits, *, redispatch_after=90):
    await lock_admission(db)
    now = await database_now(db)
    await initialize_waiters(db, now, limits)
    await expire_waiters(db, now)
    selected = await candidates(db, now, limits)
    result = []
    for item in selected:
        if item.redispatched_at and aware(item.redispatched_at) > now - timedelta(
            seconds=redispatch_after
        ):
            continue
        item.redispatched_at = now
        result.append((item.run_id, item.worker_generation))
    await db.flush()
    return result


async def wait_for_model(db, run_id, worker_task_id, reason, delay, limits):
    row = await db.scalar(
        select(AgentRunState)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
            AgentRunState.worker_task_id == worker_task_id,
        )
        .with_for_update()
    )
    if row is None:
        return False
    now = await database_now(db)
    if row.wait_reason not in {"model_capacity", "model_rate_limit"}:
        row.queued_at = now
        row.queue_deadline_at = min(
            now + timedelta(seconds=limits.wait_seconds),
            aware(row.execution_deadline_at)
            if row.execution_deadline_at
            else now + timedelta(seconds=limits.wait_seconds),
        )
    row.status = "queued_v2" if row.worker_generation == "unified" else "queued"
    row.wait_reason = reason
    row.next_attempt_at = now + timedelta(seconds=max(1, delay))
    row.worker_task_id = None
    row.lease_expires_at = None
    row.redispatched_at = None
    row.attempts = max(0, row.attempts - 1)
    row.state_version += 1
    row.updated_at = now
    record_waiting(db, row)
    await db.flush()
    return True
