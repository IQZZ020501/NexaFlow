"""Periodic recovery orchestration behind one Celery task interface."""

from collections.abc import Callable

from app.application.agents.runs.children import reconcile_workflow_agent_children
from app.application.artifacts.service import cleanup_expired_generated_artifacts
from app.application.audit import cleanup_expired_audit_logs
from app.application.audit.system_logs import cleanup_expired_system_logs
from app.application.email.delivery import list_due_email_delivery_ids
from app.application.memories.extraction import list_due_memory_jobs
from app.application.tools.runtime.service import (
    list_recoverable_tool_test_invocation_ids,
)
from app.bootstrap.runs import dispatch_waiting_runs
from app.domain.knowledge.storage.cleanup import (
    list_due_knowledge_storage_cleanup_ids,
)
from app.domain.knowledge.tasks.runner import list_recoverable_knowledge_task_ids
from app.domain.uploads.service import prepare_due_upload_cleanups
from app.entities.defaults import utc_now
from app.infra.config.settings import Settings
from app.infra.db.repositories.email.delivery import (
    delete_expired_password_reset_tokens,
)
from app.infra.db.repositories.governance.model_limits import prune_model_minute_usage
from app.infra.db.repositories.identity.enterprise import delete_expired_login_states
from app.infra.db.repositories.identity.users import delete_expired_refresh_sessions
from app.infra.db.repositories.runs.leases import expire_agent_chat_waits
from app.infra.db.session import database_now, get_session_factory
from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger
from app.infra.queue.celery import celery_app
from app.tasks.email.jobs import run_email_delivery_job
from app.tasks.knowledge.jobs import run_knowledge_task_job
from app.tasks.mcp.jobs import recover_mcp_revocations_job, recover_mcp_tasks_job
from app.tasks.memories.jobs import extract_user_memories_job
from app.tasks.runtime import configure_task_worker, run_task_async
from app.tasks.storage.jobs import run_storage_cleanup_job
from app.tasks.tools.jobs import run_tool_invocation_job

logger = get_logger(__name__)

MaintenanceStep = tuple[str, Callable[[Settings], None]]


def _recover_knowledge_tasks(settings: Settings) -> None:
    task_ids = run_task_async(list_recoverable_knowledge_task_ids(settings))
    for task_id in task_ids:
        run_knowledge_task_job.apply_async(args=(task_id,))


def _recover_unified_agent_runs(settings: Settings) -> None:
    run_task_async(reconcile_workflow_agent_children(settings))
    run_task_async(dispatch_waiting_runs(settings))


def _recover_legacy_agent_runs(settings: Settings) -> None:
    # One admission authority selects both worker generations; recent delivery
    # markers coalesce this second recovery pass without bypassing fairness.
    run_task_async(dispatch_waiting_runs(settings))


def _recover_tool_invocations(_settings: Settings) -> None:
    invocation_ids = run_task_async(list_recoverable_tool_test_invocation_ids())
    for invocation_id in invocation_ids:
        run_tool_invocation_job.apply_async(args=(invocation_id,))


def _recover_email_deliveries(_settings: Settings) -> None:
    delivery_ids = run_task_async(list_due_email_delivery_ids())
    for delivery_id in delivery_ids:
        run_email_delivery_job.apply_async(args=(delivery_id,))


def _cleanup_expired_artifacts(_settings: Settings) -> None:
    run_task_async(cleanup_expired_generated_artifacts())


def _cleanup_expired_audit_logs(_settings: Settings) -> None:
    run_task_async(cleanup_expired_audit_logs())


def _cleanup_expired_system_logs(_settings: Settings) -> None:
    run_task_async(cleanup_expired_system_logs())


def _recover_mcp_revocations(_settings: Settings) -> None:
    recover_mcp_revocations_job.apply_async()
    recover_mcp_tasks_job.apply_async()


def _reclaim_execution_sessions(settings: Settings) -> None:
    from app.ports.execution import build_execution_platform
    run_task_async(build_execution_platform(settings).reclaim_sessions())


def _recover_knowledge_storage_cleanups(_settings: Settings) -> None:
    cleanup_ids = run_task_async(list_due_knowledge_storage_cleanup_ids())
    for cleanup_id in cleanup_ids:
        run_storage_cleanup_job.apply_async(args=("knowledge", cleanup_id))
    document_cleanup_ids = run_task_async(
        list_due_knowledge_storage_cleanup_ids(document=True)
    )
    for cleanup_id in document_cleanup_ids:
        run_storage_cleanup_job.apply_async(args=("knowledge-document", cleanup_id))


def _recover_upload_storage_cleanups(_settings: Settings) -> None:
    cleanup_ids = run_task_async(prepare_due_upload_cleanups())
    for cleanup_id in cleanup_ids:
        run_storage_cleanup_job.apply_async(args=("upload", cleanup_id))


def _recover_user_memories(_settings):
    for job_id in run_task_async(list_due_memory_jobs()):
        extract_user_memories_job.apply_async(args=(job_id,))


def _run_automations(settings: Settings) -> None:
    from app.application.automations import run_automation_maintenance

    run_task_async(run_automation_maintenance(settings))


async def _expire_agent_chat_waits() -> None:
    async with get_session_factory()() as db:
        await expire_agent_chat_waits(db, await database_now(db))
        await db.commit()


async def _prune_expired_credentials() -> None:
    now = utc_now()
    async with get_session_factory()() as db:
        await delete_expired_refresh_sessions(db, now)
        await delete_expired_password_reset_tokens(db, now)
        await delete_expired_login_states(db, now)
        await prune_model_minute_usage(db)
        await db.commit()


FREQUENT_MAINTENANCE_STEPS: tuple[MaintenanceStep, ...] = (
    ("recover_user_memories", _recover_user_memories),
    ("recover_knowledge_tasks", _recover_knowledge_tasks),
    ("recover_unified_agent_runs", _recover_unified_agent_runs),
    ("recover_legacy_agent_runs", _recover_legacy_agent_runs),
    ("recover_tool_invocations", _recover_tool_invocations),
    ("recover_email_deliveries", _recover_email_deliveries),
    ("recover_mcp_revocations", _recover_mcp_revocations),
    ("run_automations", _run_automations),
)
MINUTELY_MAINTENANCE_STEPS: tuple[MaintenanceStep, ...] = (
    ("expire_agent_chat_waits", lambda _settings: run_task_async(_expire_agent_chat_waits())),
    ("prune_expired_credentials", lambda _settings: run_task_async(_prune_expired_credentials())),
    ("reclaim_execution_sessions", _reclaim_execution_sessions),
    ("cleanup_expired_artifacts", _cleanup_expired_artifacts),
    ("cleanup_expired_audit_logs", _cleanup_expired_audit_logs),
    ("cleanup_expired_system_logs", _cleanup_expired_system_logs),
    ("recover_knowledge_storage_cleanups", _recover_knowledge_storage_cleanups),
    ("recover_upload_storage_cleanups", _recover_upload_storage_cleanups),
)


def _run_maintenance_steps(
    steps: tuple[MaintenanceStep, ...],
    settings: Settings,
) -> None:
    for step_name, step in steps:
        try:
            step(settings)
        except Exception as exc:
            log_error(
                logger,
                "Periodic maintenance step failed; the next sweep will retry.",
                exc,
                task_name=step_name,
            )


@celery_app.task(name="app.maintenance.run", ignore_result=True)
def run_maintenance_job(cadence: str) -> None:
    if cadence == "frequent":
        steps = FREQUENT_MAINTENANCE_STEPS
    elif cadence == "minutely":
        steps = MINUTELY_MAINTENANCE_STEPS
    else:
        raise ValueError(f"Unsupported maintenance cadence: {cadence}")
    settings = Settings.from_env(require_bootstrap=False)
    configure_task_worker(settings)
    _run_maintenance_steps(steps, settings)


__all__ = [
    "run_maintenance_job",
]
