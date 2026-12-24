"""Additional API caller confirmation for already authorized, read-only Tools."""

from dataclasses import dataclass
from datetime import datetime, timedelta

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents.runs.service import enqueue_prepared_agent_run
from app.application.tools.runtime.service import preflight_tool_snapshot
from app.domain.agents.approval import is_responses_run
from app.domain.agents.models import AGENT_RUN_AWAITING_APPROVAL_STATUSES
from app.domain.applications.admission import aware
from app.domain.tools.runtime import (
    TOOL_APPROVAL_AUTO,
    TOOL_INVOCATION_AWAITING_APPROVAL,
    TOOL_SAFE_EXTERNAL_EFFECTS,
    tool_snapshot_from_payload,
)
from app.entities.runs import AgentRun
from app.entities.tools import ToolInvocation, ToolSnapshot
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.tools import repository as tools
from app.infra.db.repositories.workflows import repository as workflows
from app.infra.db.session import database_now


@dataclass(frozen=True)
class ResponseApproval:
    id: str
    name: str
    server_label: str
    arguments: dict[str, str]


async def _pending(
    db: AsyncSession,
    agent_id: str,
    run_id: str,
    consumer_id: str,
    *,
    lock: bool = False,
) -> tuple[AgentRun, datetime, list[ToolInvocation]]:
    run = await agents.get_agent_run_by_id(db, run_id)
    if (
        run is None
        or run.agent_id != agent_id
        or run.consumer_id != consumer_id
        or not is_responses_run(run)
    ):
        raise HTTPException(404, "Response not found.")
    if lock:
        # Ownership is immutable. Serialize the decision with cancellation and expiry.
        run = await agents.get_agent_run_by_id(db, run_id, for_update=True)
    if run is None or run.status not in AGENT_RUN_AWAITING_APPROVAL_STATUSES:
        raise HTTPException(409, "Response is not awaiting approval.")
    deadline = run.execution_deadline_at
    if run.application_snapshot.get("application_type") == "workflow":
        detail = await workflows.get_run_detail(db, run.id)
        if detail is None:
            raise HTTPException(404, "Response not found.")
        if deadline is None or aware(detail.deadline_at) < aware(deadline):
            deadline = detail.deadline_at
    if deadline is None or aware(deadline) <= await database_now(db):
        raise HTTPException(409, "Response approval has expired.")
    pending = [
        item
        for item in await tools.list_tool_invocations(db, run.workspace_id, run.id)
        if item.status == TOOL_INVOCATION_AWAITING_APPROVAL
    ]
    return run, aware(deadline), pending


def _snapshot(invocation: ToolInvocation) -> ToolSnapshot:
    try:
        snapshot = tool_snapshot_from_payload(
            invocation.policy_snapshot.get("tool_snapshot")
        )
    except ValueError as exc:
        raise HTTPException(409, "Tool is unavailable for API approval.") from exc
    if (
        invocation.access_source != "api"
        or invocation.origin not in {"agent", "workflow"}
        or invocation.policy_snapshot.get("approval_required") is not True
        or snapshot.approval != TOOL_APPROVAL_AUTO
        or snapshot.effect not in TOOL_SAFE_EXTERNAL_EFFECTS
        or "api" not in snapshot.allowed_access_sources
    ):
        raise HTTPException(409, "Tool is unavailable for API approval.")
    return snapshot


def _preview(invocation: ToolInvocation) -> ResponseApproval:
    snapshot = _snapshot(invocation)
    # Only disclose declared parameter names and types. Even a read-only call
    # may include sensitive data copied from the publisher's private context.
    properties = snapshot.input_schema.get("properties")
    arguments = {}
    if isinstance(properties, dict):
        for name, schema in properties.items():
            if name in invocation.arguments and isinstance(schema, dict):
                value_type = schema.get("type")
                arguments[name] = value_type if isinstance(value_type, str) else "any"
    return ResponseApproval(
        invocation.id, snapshot.function_name, snapshot.kind, arguments
    )


async def list_response_approvals(
    db: AsyncSession, agent_id: str, run_id: str, consumer_id: str
) -> list[ResponseApproval]:
    _, _, pending = await _pending(db, agent_id, run_id, consumer_id)
    return [_preview(item) for item in pending]


async def resolve_response_approval(
    db: AsyncSession,
    agent_id: str,
    run_id: str,
    consumer_id: str,
    settings: Settings,
    *,
    approval_id: str,
    approve: bool,
) -> AgentRun:
    if not isinstance(approve, bool):
        raise HTTPException(400, "Tool approval must be a boolean.")
    run, deadline, pending = await _pending(
        db, agent_id, run_id, consumer_id, lock=True
    )
    if not pending or pending[0].id != approval_id:
        raise HTTPException(409, "This tool approval is no longer pending.")
    invocation = pending[0]
    snapshot = _snapshot(invocation)
    if approve and await preflight_tool_snapshot(
        db,
        snapshot,
        origin=invocation.origin,
        workspace_id=run.workspace_id,
        execution_user_id=run.execution_user_id,
        access_source="api",
    ):
        raise HTTPException(409, "Tool is no longer available.")
    now = await database_now(db)
    if now >= deadline:
        raise HTTPException(409, "Response approval has expired.")
    timeout = invocation.policy_snapshot.get("resource_snapshot", {}).get(
        "mcp_timeout_seconds", settings.agent_tool_timeout_seconds
    )
    # A machine confirmation never impersonates the publishing user.
    if not await tools.resolve_tool_invocation_approval(
        db,
        run.workspace_id,
        invocation.id,
        None,
        now,
        min(deadline, now + timedelta(seconds=timeout)),
        approve=approve,
    ):
        raise HTTPException(409, "This tool approval is no longer pending.")
    await agents.append_agent_run_event(
        db,
        run.workspace_id,
        run.id,
        {
            "type": "approval_resolved",
            "call_id": invocation.invocation_id,
            "approval_id": invocation.id,
            "api_credential_id": consumer_id,
            "decision": "approved" if approve else "rejected",
        },
    )
    resume = len(pending) == 1
    if resume and not await agents.queue_agent_run(db, run.id):
        await db.rollback()
        raise HTTPException(409, "Response is not awaiting approval.")
    await db.commit()
    if resume:
        await enqueue_prepared_agent_run(run.id, settings)
    return await agents.refresh_agent_run(db, run)
