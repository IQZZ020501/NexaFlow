"""Resolve the owner of a personal integration at the dispatch boundary."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agents.access.permissions import private_run_allowed
from app.domain.agents.integrations import matches_integration_selection
from app.domain.agents.models import AGENT_RUN_RUNNING_STATUSES
from app.domain.tools.runtime import tool_snapshot_payload
from app.entities.runs import AgentRun
from app.entities.tools import ToolInvocation, ToolSnapshot
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.automations import repository as automations
from app.infra.db.repositories.tools import weixin
from app.ports.tools import ToolInvocationContext


def _granted(run: AgentRun, snapshot: ToolSnapshot) -> bool:
    """A committed in-chat grant replaces the initial tools for its provider."""
    selection = run.application_snapshot.get("interactive_tools", {}).get(
        "selected_integration"
    )
    if not matches_integration_selection(snapshot, selection):
        return False
    provider = snapshot.execution_spec["provider"]
    harness = run.checkpoint.get("harness", {})
    grant = harness.get("integration_grants", {}).get(provider)
    if grant is None:
        return tool_snapshot_payload(snapshot) in run.tool_snapshots
    return (
        run.access_source in {"console", "public"}
        and tool_snapshot_payload(snapshot) in grant["tools"]
        and any(
            question.get("id") == grant["question_id"]
            and question.get("integration") == provider
            and question.get("answer") == "connect"
            for question in harness.get("questions", [])
        )
    )


async def integration_run(
    db: AsyncSession,
    context: ToolInvocation | ToolInvocationContext,
    snapshot: ToolSnapshot,
) -> AgentRun | None:
    """Use the stored caller and grant, never the publisher or a model argument."""
    if (
        context.origin != "agent"
        or not context.run_id
        or context.run_id != context.root_run_id
        or context.access_source not in {"console", "public", "automation"}
        or context.execution_user_id != snapshot.bound_by_user_id
    ):
        return None
    run = await runs.get_agent_run_by_id(db, context.run_id)
    if (
        not run
        or run.workspace_id != context.workspace_id
        or run.access_source != context.access_source
        or run.status not in AGENT_RUN_RUNNING_STATUSES
        or run.parent_run_id
        or run.depth
        or run.root_run_id != run.id
        or run.consumer_id != context.execution_user_id
        or run.requested_by_user_id
        != (None if run.access_source == "public" else run.consumer_id)
        or not _granted(run, snapshot)
    ):
        return None
    if run.access_source == "console":
        return run if run.consumer_id == run.execution_user_id else None
    if run.configuration_source != "published" or not run.agent_publication_version_id:
        return None
    resources = run.application_snapshot.get("resources", {})
    channel_id = run.application_snapshot.get("weixin_channel_id")
    if channel_id and (
        run.access_source != "public" or not await weixin.can_run(db, channel_id, run)
    ):
        return None
    if run.access_source == "automation":
        execution = (
            await automations.get_execution(db, run.request_id)
            if run.request_id
            else None
        )
        if (
            not execution
            or execution.workspace_id != run.workspace_id
            or execution.run_id != run.id
            or execution.owner_user_id != run.consumer_id
            or execution.trigger_source not in {"schedule", "manual"}
        ):
            return None
        if resources.get("personal_mailbox") is True:
            return run if run.consumer_id == run.execution_user_id else None
    private = resources.get("publication_scope") == "private"
    if not private or channel_id:
        # Weixin and schedules reuse consent to published operations without
        # exposing an interactive connection tool. Never use publisher bindings.
        scope = (
            resources
            if channel_id or run.access_source == "automation"
            else run.application_snapshot.get("interactive_tools", {})
        )
        spec = snapshot.execution_spec
        contract = scope.get("integrations", {}).get(spec["provider"])
        if not contract or spec["operation"] not in contract.get("operations", ()):
            return None
    if private:
        return run if await private_run_allowed(db, run) else None

    agent = await runs.get_agent_by_id(db, run.agent_id)
    if (
        not agent
        or agent.workspace_id != run.workspace_id
        or agent.status != "active"
        or agent.app_type != "agent"
        or not agent.published
        or agent.publication_scope != "workspace"
        or agent.published_by_user_id != run.execution_user_id
    ):
        return None
    return run
