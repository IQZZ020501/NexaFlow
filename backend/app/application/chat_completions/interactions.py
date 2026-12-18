"""Translate a single outstanding, server-authorized interaction into a function call."""

import hashlib
import json
import math

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.application import agents
from app.application.workflows.definitions import service as workflows
from app.domain.agents.models import agent_run_display_status
from app.entities.defaults import new_id
from app.entities.runs import AgentRun
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as runs
from app.schemas.responses import ApplicationResponse, FunctionCall, FunctionResult
from app.schemas.workflows.contracts import (
    WorkflowFormSubmitRequest,
    WorkflowPendingForm,
)


async def pending_call(
    db: AsyncSession, run: AgentRun, response_id: str
) -> tuple[FunctionCall, str]:
    if agent_run_display_status(run.status) == "awaiting_input":
        form = run.checkpoint.get("workflow_form")
        if not form:
            raise HTTPException(409, "No pending workflow form.")
        pending = WorkflowPendingForm.model_validate(form)
        target = pending.runtime_node_id
        name = "submit_form"
        arguments = pending.model_dump(mode="json", exclude={"runtime_node_id"})
    else:
        approvals = await agents.list_response_approvals(
            db, run.agent_id, run.id, run.consumer_id
        )
        if not approvals:
            raise HTTPException(409, "No pending approval.")
        approval = approvals[0]
        target = approval.id
        name = "approve_tool"
        arguments = {
            "name": approval.name,
            "server_label": approval.server_label,
            "argument_types": approval.arguments,
        }
    # Bind the ID to the turn as well as the actual node or ledger entry.
    digest = hashlib.sha256(f"{response_id}:{name}:{target}".encode()).hexdigest()[:32]
    return FunctionCall(
        name=name,
        id=f"fc_{digest}",
        call_id=f"call_{digest}",
        arguments=json.dumps(arguments, ensure_ascii=False, separators=(",", ":")),
    ), target


def _unique_object(pairs: list[tuple[str, object]]) -> dict:
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("Duplicate keys.")
    return data


def _parse_result(output: str) -> dict:
    try:
        values = json.loads(output, object_pairs_hook=_unique_object)
        if not isinstance(values, dict) or len(values) > 50:
            raise ValueError("Expected a small object.")
        for key, value in values.items():
            if isinstance(value, (list, dict)) or (
                isinstance(value, float) and not math.isfinite(value)
            ):
                raise ValueError("Invalid field.")
            if "\x00" in key or (isinstance(value, str) and "\x00" in value):
                raise ValueError("Invalid field.")
        json.dumps(values, ensure_ascii=False).encode()
        return values
    except (ValueError, RecursionError) as exc:
        raise HTTPException(400, "Invalid function output.") from exc


async def resume(
    db: AsyncSession,
    settings: Settings,
    run: AgentRun,
    previous: ApplicationResponse,
    result: FunctionResult,
    background: bool,
) -> str:
    if agent_run_display_status(run.status) not in {
        "awaiting_input",
        "awaiting_approval",
    }:
        raise HTTPException(409, "No outstanding function call.")
    call, target = await pending_call(db, run, previous.id)
    if call.call_id != result.call_id:
        raise HTTPException(409, "Function call does not match this response.")
    values = _parse_result(result.output)
    if call.name == "approve_tool" and (
        set(values) != {"approve"} or not isinstance(values["approve"], bool)
    ):
        raise HTTPException(400, "Expected an explicit boolean approval.")
    previous.status = "completed"
    previous.output = [call]
    response_id = f"resp_{run.id.replace('-', '')}_{new_id().replace('-', '')}"
    # RunState is locked. Both native resume paths commit this transition with
    # their validation and requeue, before dispatching the next delivery.
    await runs.append_agent_run_event(
        db,
        run.workspace_id,
        run.id,
        {
            "type": "response_continuation",
            "previous": previous.model_dump(mode="json"),
            "response_id": response_id,
            "background": background,
        },
    )
    if call.name == "submit_form":
        await workflows.submit_external_workflow_form(
            db,
            run.agent_id,
            run.id,
            "api",
            run.consumer_id,
            WorkflowFormSubmitRequest(runtime_node_id=target, form_data=values),
            settings,
            responses=True,
        )
    else:
        await agents.resolve_response_approval(
            db,
            run.agent_id,
            run.id,
            run.consumer_id,
            settings,
            approval_id=target,
            approve=values["approve"],
        )
    return response_id
