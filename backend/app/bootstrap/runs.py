from app.application.agents.runs.children import reconcile_workflow_agent_children
from app.application.agents.runs.executor import (
    run_durable_legacy_agent_run,
    run_durable_unified_agent_run,
)
from app.application.automations import (
    dispatch_automation_tool as dispatch_automation_tool,
)
from app.application.workflows.runs.executor import run_durable_workflow_run
from app.infra.config.settings import Settings
from app.infra.db.repositories.workflows import repository as workflow_repository
from app.infra.db.session import get_session_factory
from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger, log_event
from app.infra.queue.celery import publish_task

logger = get_logger(__name__)


async def run_durable_application_run(
    run_id: str,
    settings: Settings,
    worker_task_id: str | None = None,
    *,
    generation: str = "legacy",
) -> str:
    try:
        return await _run_application(run_id, settings, worker_task_id, generation=generation)
    finally:
        await wake_agent_runs(settings)


async def _run_application(run_id, settings, worker_task_id=None, *, generation="legacy"):
    async with get_session_factory()() as db:
        workflow = await workflow_repository.get_run_detail(db, run_id)
    if workflow is not None:
        return await run_durable_workflow_run(
            run_id,
            settings,
            worker_task_id,
            generation=generation,
        )
    runner = (
        run_durable_unified_agent_run
        if generation == "unified"
        else run_durable_legacy_agent_run
    )
    outcome = await runner(run_id, settings, worker_task_id)
    await reconcile_workflow_agent_children(
        settings,
        child_run_id=run_id,
    )
    return outcome


async def wake_agent_runs(settings: Settings, delay: float = 1) -> bool:
    """Coalesce release notifications; database admission remains authoritative."""
    if settings.celery_task_always_eager:
        return False
    import hashlib

    from redis.asyncio import Redis

    key = "nexaflow:runs:wake:" + hashlib.sha256(settings.database_url.encode()).hexdigest()[:20]
    client = Redis.from_url(settings.celery_broker_url, socket_connect_timeout=1, socket_timeout=1)
    try:
        if not await client.set(key, "1", nx=True, ex=max(1, int(delay))):
            return True
        await publish_task("app.runs.wake", settings=settings, countdown=delay)
        return True
    except Exception:
        logger.warning("Run admission wake deferred to periodic recovery.")
        return False
    finally:
        await client.aclose()


async def dispatch_waiting_runs(settings: Settings):
    from sqlalchemy import select

    from app.domain.agents.models import AgentRunState
    from app.infra.config.admission import admission_limits
    from app.infra.db.repositories.runs import leases
    from app.infra.db.repositories.runs.admission import (
        DELIVERY_RETRY_SECONDS,
        QUEUED,
        lock_admission,
        ready_deliveries,
    )

    async with get_session_factory()() as db:
        from app.infra.db.session import database_now

        await lock_admission(db)
        now = await database_now(db)
        for generation in ("legacy", "unified"):
            await leases.fail_exhausted_agent_run_ids(db, now, generation=generation)
        deliveries = await ready_deliveries(db, admission_limits(settings), redispatch_after=settings.agent_executor_lease_seconds)
        remaining = await db.scalar(select(AgentRunState.run_id).where(AgentRunState.status.in_(QUEUED)).limit(1))
        await db.commit()
    for run_id, generation in deliveries:
        await publish_task("app.agents.run", (run_id, generation), settings=settings,
                           queue="agents-v2" if generation == "unified" else "agents-legacy")
    if remaining:
        await wake_agent_runs(settings, delay=DELIVERY_RETRY_SECONDS)


async def enqueue_agent_run(
    run_id: str,
    settings: Settings,
    *,
    generation: str = "legacy",
) -> bool:
    """Publish an agent run by stable task name; eager mode runs it inline."""
    import logging
    import os

    if settings.celery_task_always_eager:
        await run_durable_application_run(
            run_id,
            settings,
            generation=generation,
        )
        return True

    try:
        if not await wake_agent_runs(settings):
            return False
    except Exception as exc:
        log_error(
            logger,
            "Agent queue dispatch deferred to recovery beat.",
            exc,
            agent_run_id=run_id,
            worker_pid=os.getpid(),
        )
        return False
    else:
        log_event(
            logger,
            logging.INFO,
            "Agent run queued.",
            agent_run_id=run_id,
        )
        return True
