"""Durable, idempotent spawn and join operations for interactive chats."""

import json

from fastapi import HTTPException
from pydantic import ValidationError

from app.application.publications.service import get_workspace_published_agent_context
from app.application.runs.admission import persist_queued_run
from app.domain.agents.access.permissions import require_agent_view
from app.domain.agents.models import (
    AGENT_RUN_ACTIVE_STATUSES,
    AGENT_RUN_RUNNING_STATUSES,
)
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    create_agent_tool,
)
from app.domain.agents.subagents import (
    MAX_RESULT_CHARS,
    MAX_SUBAGENTS,
    can_delegate,
    child_result,
    delegated_run,
    progress_event,
)
from app.domain.applications.admission import aware
from app.domain.tools.runtime import tool_arguments_hash
from app.entities.agents import AgentToolCall
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.runs.admission import lock_admission
from app.infra.db.session import get_session_factory
from app.ports.runs import enqueue_agent_run
from app.schemas.agents.subagents import SpawnAgent, WaitAgent


class SubagentsPaused(AgentExecutionPaused):
    """The worker has saved the join targets and released its lease."""


def subagent_tools():
    async def unavailable(_raw):
        raise AgentRunnerError("Delegation requires a durable chat Run.")

    return [
        create_agent_tool(
            name=name,
            description=description,
            parameters=schema.model_json_schema(),
            execute=unavailable,
            kind="builtin",
            policy_mode="subagent",
        )
        for name, schema, description in (
            (
                "spawn_agent",
                SpawnAgent,
                "Start one self-contained read-only task. Short role in user's language. "
                "No chat history, files, secrets, shell or integrations. Max 4 tasks, 2 parallel.",
            ),
            (
                "wait_agent",
                WaitAgent,
                "Collect results from spawn_agent. Omit agent_ids to wait for all. Call alone.",
            ),
        )
    ]


async def require_delegation_access(db, run, actor):
    """Check current access without replacing the frozen publisher or model."""
    parent = run
    if run.application_snapshot.get("subagent"):
        parent = await repository.get_agent_run_by_id(db, run.parent_run_id)
        if (
            not parent
            or not can_delegate(parent)
            or parent.status not in AGENT_RUN_ACTIVE_STATUSES
            or parent.id != run.root_run_id
            or parent.workspace_id != run.workspace_id
            or parent.agent_id != run.agent_id
            or parent.access_source != run.access_source
            or parent.consumer_id != run.consumer_id
            or parent.execution_user_id != run.execution_user_id
            or parent.agent_publication_version_id != run.agent_publication_version_id
        ):
            raise AgentRunnerError("Delegation parent is unavailable.")
    if parent.access_source == "public":
        consumer = await users.get_user_by_id(db, parent.consumer_id)
        if not consumer or not consumer.is_active:
            raise AgentRunnerError("Delegation caller is unavailable.")
        context = await get_workspace_published_agent_context(
            db, parent.agent_id, consumer
        )
        if context.agent.workspace_id != parent.workspace_id:
            raise AgentRunnerError("Delegation workspace changed.")
    else:
        agent = await repository.get_agent_by_id(db, parent.agent_id)
        if (
            not agent
            or agent.workspace_id != parent.workspace_id
            or agent.status != "active"
        ):
            raise AgentRunnerError("Delegation application is unavailable.")
        await require_agent_view(db, agent, actor)


async def publish_progress(db, child):
    if child.parent_run_id and child.application_snapshot.get("subagent"):
        await repository.append_agent_run_event(
            db, child.workspace_id, child.parent_run_id, progress_event(child)
        )


def _result(call):
    return AgentToolResult(
        content=call.result_content,
        summary=call.result_summary,
        output=call.result_output,
        is_error=call.result_is_error,
    )


async def _wait(db, parent, call, request, children):
    by_id = {child.id: child for child in children}
    ids = list(dict.fromkeys(request.agent_ids)) or list(by_id)
    if not ids or any(key not in by_id for key in ids):
        return "Select only agent_ids returned by spawn_agent in this Run."
    selected = [by_id[key] for key in ids]
    if any(child.status in AGENT_RUN_ACTIVE_STATUSES for child in selected):
        # Child completion takes the same parent lock before checking the wait.
        # A finish between this check and commit cannot miss the wake-up.
        checkpoint = {**parent.checkpoint, "waiting_subagents": ids}
        if not await repository.save_agent_run_checkpoint(
            db, parent.id, parent.worker_task_id, checkpoint, "tool"
        ) or not await repository.pause_agent_run_for_child(
            db, parent.id, parent.worker_task_id
        ):
            raise AgentToolBusy(call.call_id, "Agent run lease was lost.")
        await db.commit()
        raise SubagentsPaused(call.call_id, "Waiting for delegated tasks.")

    hits = []
    for child in selected:
        await publish_progress(db, child)
        if child.status == "succeeded":
            for event in child.events:
                output = event.get("output")
                if (
                    event.get("tool_kind") == "knowledge"
                    and event.get("status") == "succeeded"
                    and isinstance(output, dict)
                    and isinstance(output.get("hits"), list)
                ):
                    hits.extend(output["hits"])
    call.result_output = {"agent_ids": ids, "hits": hits[:20]}
    # Keep a batch within one tool-result budget even for four long reports.
    limit = MAX_RESULT_CHARS // len(selected)
    call.result_content = json.dumps(
        [child_result(child, limit=limit) for child in selected], ensure_ascii=False
    )
    call.result_summary = "agent.subagents_collected"
    return None


async def run_subagent_tool(
    run_id, worker_task_id, turn, call_id, name, arguments, settings
):
    spawned = None
    async with get_session_factory()() as db:
        if name == "spawn_agent":
            # Admission and claim transactions lock capacity before Run state.
            await lock_admission(db)
        parent = await repository.get_agent_run_by_id(db, run_id, for_update=True)
        now = utc_now()
        if (
            not parent
            or parent.status not in AGENT_RUN_RUNNING_STATUSES
            or parent.worker_task_id != worker_task_id
            or not parent.lease_expires_at
            or aware(parent.lease_expires_at) <= now
        ):
            raise AgentToolBusy(call_id, "Agent run lease was lost.")
        if not can_delegate(parent) or name not in {"spawn_agent", "wait_agent"}:
            raise AgentRunnerError("Delegation is unavailable for this Run.")
        if (
            not parent.execution_deadline_at
            or aware(parent.execution_deadline_at) <= now
        ):
            raise AgentRunnerError("Agent execution deadline exceeded.")

        digest = tool_arguments_hash(arguments)
        call = await repository.get_agent_tool_call(db, parent.id, turn, call_id)
        if call is None:
            call = await repository.create_agent_tool_call(
                db,
                AgentToolCall(
                    workspace_id=parent.workspace_id,
                    run_id=parent.id,
                    turn=turn,
                    call_id=call_id,
                    tool_name=name,
                    tool_kind="builtin",
                    policy_mode="subagent",
                    arguments=arguments,
                    arguments_hash=digest,
                ),
                effect="pure",
            )
        if (
            call.tool_name != name
            or call.policy_mode != "subagent"
            or call.arguments_hash != digest
        ):
            raise AgentRunnerError("Delegated tool call changed while resuming.")
        if call.status in {"succeeded", "failed"}:
            return _result(call)

        children = await repository.list_agent_child_runs(
            db, parent.workspace_id, parent.id
        )
        error = None
        try:
            if name == "wait_agent":
                error = await _wait(
                    db, parent, call, WaitAgent.model_validate(arguments), children
                )
            elif len(children) >= MAX_SUBAGENTS:
                error = (
                    "Subagent limit reached. Collect existing tasks with wait_agent."
                )
            else:
                child = delegated_run(
                    parent, call, SpawnAgent.model_validate(arguments)
                )
                spawned = await persist_queued_run(db, child, settings)
                await publish_progress(db, spawned)
                call.result_output = child_result(spawned)
                call.result_content = json.dumps(call.result_output, ensure_ascii=False)
                call.result_summary = "agent.subagent_spawned"
        except ValidationError:
            error = "Invalid delegation arguments. Check the tool schema."
        except HTTPException as exc:
            if exc.status_code != 429:
                raise
            error = "Subagent queue is full. Continue without delegation."

        if not await repository.claim_agent_tool_call(
            db, call.id, worker_task_id, now, parent.lease_expires_at
        ):
            raise AgentToolBusy(call_id, "Delegation invocation is already claimed.")
        call.status = "failed" if error else "succeeded"
        call.result_is_error = bool(error)
        if error:
            call.result_content = call.result_summary = call.last_error = error
        call.finished_at = call.updated_at = utc_now()
        if not await repository.save_agent_tool_call_result(
            db, call.id, worker_task_id, call
        ):
            raise AgentToolBusy(call_id, "Delegation invocation lease was lost.")
        await db.commit()

    if spawned:
        await enqueue_agent_run(spawned.id, settings, generation="unified")
    return _result(call)
