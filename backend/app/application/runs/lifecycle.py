"""Agent run orchestration.

Sibling module of ``app.application.agents`` (which re-exports the public
surface): preparing, executing, streaming, and listing agent runs.
"""


from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agents.access.permissions import private_run_allowed, require_agent_view
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.execution import sessions as execution_repository
from app.infra.db.repositories.tools import repository as tool_repository

AGENT_EVENT_PAGE_SIZE = 200


async def require_agent_run_access(db: AsyncSession, run: AgentRun) -> None:
    """Recheck publication scope on initial claim and every worker resume."""
    if binding_id := run.application_snapshot.get("feishu_chat_id"):
        from app.infra.db.repositories.tools import feishu_chat

        if not await feishu_chat.can_run(db, binding_id, run):
            raise HTTPException(403, "Agent access denied.")
    if channel_id := run.application_snapshot.get("weixin_channel_id"):
        from app.infra.db.repositories.tools import weixin

        if not await weixin.can_run(db, channel_id, run):
            raise HTTPException(403, "Agent access denied.")
    if run.access_source == "automation":
        await require_automation_caller_access(db, run)
        if not run.parent_run_id:
            return
    if run.application_snapshot.get("resources", {}).get("publication_scope") == "private":
        if not await private_run_allowed(db, run):
            raise HTTPException(403, "Agent owner required.")
    elif run.access_source != "console" or run.agent_publication_version_id:
        # A workspace version pinned in a Workflow or already queued for a
        # member must stop when the target becomes private.
        agent = await agent_repository.get_agent_by_id(db, run.agent_id)
        if agent is None or agent.workspace_id != run.workspace_id or agent.publication_scope == "private":
            raise HTTPException(403, "Agent access denied.")


async def require_automation_caller_access(db: AsyncSession, run) -> None:
    """Recheck the automation caller before a queued or resumed Run executes."""
    if run.access_source != "automation":
        return
    from app.application.workspaces.service import build_workspace_context
    from app.infra.db.repositories.identity import users

    if run.root_run_id and run.root_run_id != run.id:
        root = await agent_repository.get_agent_run_by_id(db, run.root_run_id)
        if root is None or root.workspace_id != run.workspace_id or root.consumer_id != run.consumer_id:
            raise HTTPException(403, "Automation root run is unavailable.")
        run = root
    owner = await users.get_user_by_id(db, run.consumer_id)
    if owner is None or not owner.is_active:
        raise HTTPException(403, "Automation owner is unavailable.")
    await build_workspace_context(db, owner, run.workspace_id)
    agent = await agent_repository.get_agent_by_id(db, run.agent_id)
    if agent is None or agent.status != "active" or agent.workspace_id != run.workspace_id:
        raise HTTPException(403, "Automation application is unavailable.")
    if run.application_snapshot.get("resources", {}).get("personal_mailbox") is True:
        if (
            run.parent_run_id
            or agent.app_type != "agent"
            or agent.created_by_user_id != owner.id
            or run.execution_user_id != owner.id
            or run.requested_by_user_id != owner.id
        ):
            raise HTTPException(403, "Mailbox access requires the account owner.")
    elif run.application_snapshot.get("resources", {}).get("publication_scope") == "private":
        if not await private_run_allowed(db, run):
            raise HTTPException(403, "Agent owner required.")
    elif not agent.published or agent.publication_scope == "private":
        raise HTTPException(403, "Automation application is unavailable.")
    await require_agent_view(db, agent, owner)



async def cancel_run_tree(db: AsyncSession, run_id: str) -> bool:
    now = utc_now()
    run_ids = await agent_repository.cancel_agent_run_tree(db, run_id, now)
    if not run_ids:
        return False
    await tool_repository.settle_cancelled_agent_tool_invocations(db, run_ids, now)
    from app.infra.db.repositories.tools import remote_tasks

    await remote_tasks.cancel_runs(db, run_ids)
    await execution_repository.close_runs(db, run_ids)
    db.info.setdefault("cancelled_execution_runs", set()).update(run_ids)
    return True


async def close_cancelled_execution_sessions(db: AsyncSession) -> None:
    """Close after cancellation commits; durable closing rows cover outages."""
    from app.infra.config.settings import Settings
    from app.ports.execution import build_execution_platform
    from app.ports.mcp import close_mcp_run_sessions

    run_ids = db.info.pop("cancelled_execution_runs", set())
    if not run_ids:
        return
    platform = build_execution_platform(Settings.from_env(require_bootstrap=False))
    for run_id in run_ids:
        run = await agent_repository.get_agent_run_by_id(db, run_id)
        if run:
            import logging

            logger = logging.getLogger(__name__)
            try:
                await close_mcp_run_sessions(run_id)
            except Exception:
                logger.warning("Run MCP cleanup will be retried", exc_info=True)
            try:
                await platform.close_session(run.workspace_id, run_id)
            except Exception:
                # Beat retries the cleanup intent committed with cancellation.
                logger.warning("Run sandbox cleanup will be retried", exc_info=True)
    if run_ids:
        from app.ports.runs import wake_agent_runs

        await wake_agent_runs(Settings.from_env(require_bootstrap=False))


__all__ = [
    "cancel_run_tree",
    "close_cancelled_execution_sessions",
    "require_agent_run_access",
    "require_automation_caller_access",
]
