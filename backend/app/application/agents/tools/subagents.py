"""Durable, idempotent delegation and messaging for interactive chats."""

import json

from fastapi import HTTPException
from pydantic import ValidationError

from app.application.agents.tools.builder import (
    cited_source_refs,
    knowledge_source_ref,
    normalize_agent_source_links,
)
from app.application.publications.service import get_workspace_published_agent_context
from app.application.runs.admission import persist_queued_run
from app.domain.agents.access.permissions import require_agent_view
from app.domain.agents.models import (
    AGENT_RUN_ACTIVE_STATUSES,
    AGENT_RUN_RUNNING_STATUSES,
    AGENT_RUN_SUCCEEDED_STATUS,
    AGENT_RUN_UNIFIED_CLAIMABLE_STATUSES,
)
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    create_agent_tool,
)
from app.domain.agents.runtime.callbacks import MAX_EVENT_LIST_ITEMS
from app.domain.agents.subagents import (
    MAX_SUBAGENTS,
    SUBAGENT_TOOLS,
    can_delegate,
    child_result,
    delegated_goal,
    delegated_read_tools,
    delegated_run,
    progress_event,
    share_report_budget,
    supports_subagent_messages,
)
from app.domain.applications.admission import RunQueueFull, aware
from app.domain.tools.runtime import tool_arguments_hash
from app.entities.agents import AgentToolCall
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.infra.config.admission import admission_limits
from app.infra.db.repositories.agents import repository
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.runs.admission import lock_admission, prepare_queue
from app.infra.db.repositories.runs.session_inputs import (
    MAX_SESSION_INPUTS,
    enqueue_session_input,
    queue_subagent_followup,
)
from app.infra.db.session import get_session_factory
from app.ports.runs import enqueue_agent_run
from app.schemas.agents.subagents import (
    FollowupTask,
    SendMessage,
    SpawnAgent,
    WaitAgent,
)


class SubagentsPaused(AgentExecutionPaused):
    """The worker has saved the join targets and released its lease."""


def subagent_tools(parent: AgentRun):
    async def unavailable(_raw):
        raise AgentRunnerError("Delegation requires a durable chat Run.")

    # Describe exactly the same frozen permissions used to build a child.
    names = [tool["function_name"] for tool in delegated_read_tools(parent)]
    access = (
        "Child web/MCP tools: " + ", ".join(names) + "."
        if names else "Child has no web or MCP tools. Supply facts for analysis."
    )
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
                "Delegate one independent read-only investigation or analysis. "
                "Provide facts, a distinct scope and a short role in the user's language. "
                "Identical active tasks reuse the same agent_id. "
                "No chat history, files, secrets, shell or integrations. Max 4 tasks, 2 parallel. "
                + access,
            ),
            (
                "wait_agent",
                WaitAgent,
                "Collect results from spawn_agent. Omit agent_ids to wait for all. Call alone.",
            ),
            (
                "send_message",
                SendMessage,
                "Queue facts or corrections for a queued or running child in this Run. "
                "Returns a receipt. Collect results with wait_agent.",
            ),
            (
                "followup_task",
                FollowupTask,
                "Continue a successful child only after collecting its report with wait_agent. "
                "Reuse its context and remaining budget. Collect the new result with wait_agent.",
            ),
        )
        if name in {"spawn_agent", "wait_agent"} or supports_subagent_messages(parent)
    ]


def _is_direct_child(parent: AgentRun, child: AgentRun) -> bool:
    meta = child.application_snapshot.get("subagent")
    return (
        child.parent_run_id == child.root_run_id == parent.id
        and child.depth == 1
        and child.workspace_id == parent.workspace_id
        and child.agent_id == parent.agent_id
        and child.access_source == parent.access_source
        and child.consumer_id == parent.consumer_id
        and child.execution_user_id == parent.execution_user_id
        and child.agent_publication_version_id == parent.agent_publication_version_id
        # Existing v1 children predate the version field.
        and isinstance(meta, dict)
        and meta.get("version", 1)
        == parent.application_snapshot["interactive_tools"]["subagents"]
    )


async def require_delegation_access(db, run, actor):
    """Check current access without replacing the frozen publisher or model."""
    parent = run
    if run.application_snapshot.get("subagent"):
        parent = await repository.get_agent_run_by_id(db, run.parent_run_id)
        if (
            not parent
            or not can_delegate(parent)
            or parent.status not in AGENT_RUN_ACTIVE_STATUSES
            or not _is_direct_child(parent, run)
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

    hits = {}
    cited = set()
    reports = []
    for child in selected:
        await publish_progress(db, child)
        report = child_result(child)
        reports.append(report)
        if child.status == "succeeded":
            report["result"] = normalize_agent_source_links(report["result"], child.events)
            for event in child.events:
                output = event.get("output")
                if (
                    event.get("tool_kind") == "knowledge"
                    and event.get("status") == "succeeded"
                    and isinstance(output, dict)
                    and isinstance(output.get("hits"), list)
                ):
                    for hit in output["hits"]:
                        chunk = hit.get("chunk_id") if isinstance(hit, dict) else None
                        if isinstance(chunk, str) and chunk:
                            hits.setdefault(knowledge_source_ref(chunk), hit)
    reports = share_report_budget(reports)
    for report in reports:
        cited.update(cited_source_refs(report.get("result", "")))
    # Prioritize the reports' citations before the event projection caps the list.
    ordered = sorted(hits, key=lambda ref: ref not in cited)
    call.result_output = {
        "agent_ids": ids,
        "hits": [hits[ref] for ref in ordered[:MAX_EVENT_LIST_ITEMS]],
    }
    call.result_content = json.dumps(reports, ensure_ascii=False, separators=(",", ":"))
    call.result_summary = "agent.subagents_collected"
    return None


async def _message_child(db, parent, call, request, children, settings):
    # Scope the ID before taking its state lock. A child can finish between
    # model selection and delivery; decide using the state under that lock.
    unavailable = "Select only agent_ids returned by spawn_agent in this Run."
    if not any(child.id == request.agent_id for child in children):
        return unavailable
    child = await repository.get_agent_run_by_id(
        db, request.agent_id, for_update=True, include_events=True
    )
    if not child or not _is_direct_child(parent, child):
        return unavailable
    followup = isinstance(request, FollowupTask)
    if followup:
        if child.status != AGENT_RUN_SUCCEEDED_STATUS or not child.checkpoint.get(
            "final_answer"
        ):
            return "Only a successful subtask can be continued. Use send_message for active work."
    elif child.status not in AGENT_RUN_ACTIVE_STATUSES:
        return "Subtask is no longer active. Use followup_task only after success."

    # A running model call might already be using its last turn.
    remaining = child.max_turns - child.checkpoint.get("turn", 0)
    if (
        not child.execution_deadline_at
        or aware(child.execution_deadline_at) <= utc_now()
        or remaining <= 0
        or (remaining == 1 and child.status in AGENT_RUN_RUNNING_STATUSES)
        or len(child.session_inputs) >= MAX_SESSION_INPUTS
    ):
        return "Subtask has no remaining time, turns or message capacity."

    if followup:
        if child.id not in parent.checkpoint.get("harness", {}).get("joined_subagents", []):
            return "Collect this subtask's report with wait_agent before following up."
        try:
            await prepare_queue(db, child, admission_limits(settings))
        except RunQueueFull:
            return "Subagent queue is full. Continue without delegation."
        await queue_subagent_followup(db, child)
    # The internal invocation ID is unique across turns even when a provider
    # reuses its call ID. Commit the input and acknowledgement together.
    await enqueue_session_input(
        db,
        parent.workspace_id,
        child.id,
        call.id,
        request.task if followup else request.message,
    )
    if followup:
        await publish_progress(db, child)
    call.result_output = {**child_result(child), "input_queued": True}
    call.result_content = json.dumps(call.result_output, ensure_ascii=False)
    call.result_summary = (
        "agent.subagent_resumed" if followup else "agent.subagent_message_queued"
    )
    return None


async def run_subagent_tool(
    run_id, worker_task_id, turn, call_id, name, arguments, settings
):
    dispatch_id = None
    async with get_session_factory()() as db:
        if name in {"spawn_agent", "followup_task"}:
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
        if (
            not can_delegate(parent)
            or name not in SUBAGENT_TOOLS
            or (
                name in {"send_message", "followup_task"}
                and not supports_subagent_messages(parent)
            )
        ):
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

        if name in {"send_message", "followup_task"}:
            actor = await users.get_user_by_id(db, parent.execution_user_id)
            if not actor or not actor.is_active:
                raise AgentRunnerError("Delegation caller is unavailable.")
            await require_delegation_access(db, parent, actor)

        children = await repository.list_agent_child_runs(
            db, parent.workspace_id, parent.id
        )
        error = None
        try:
            if name == "wait_agent":
                error = await _wait(
                    db, parent, call, WaitAgent.model_validate(arguments), children
                )
            elif name in {"send_message", "followup_task"}:
                schema = SendMessage if name == "send_message" else FollowupTask
                request = schema.model_validate(arguments)
                error = await _message_child(
                    db, parent, call, request, children, settings
                )
                if not error and name == "followup_task":
                    dispatch_id = request.agent_id
            else:
                request = SpawnAgent.model_validate(arguments)
                goal = delegated_goal(request)
                # The parent lock serializes new IDs as well as replay. A
                # steered or resumed child no longer has the original task.
                active = next((
                    child for child in children
                    if child.status in AGENT_RUN_UNIFIED_CLAIMABLE_STATUSES
                    and child.goal == goal and not child.session_inputs
                    and _is_direct_child(parent, child)
                ), None)
                if active is not None:
                    call.result_output = {**child_result(active), "reused": True}
                elif len(children) >= MAX_SUBAGENTS:
                    error = "Subagent limit reached. Collect existing tasks with wait_agent."
                else:
                    child = delegated_run(parent, call, request)
                    spawned = await persist_queued_run(db, child, settings)
                    dispatch_id = spawned.id
                    await publish_progress(db, spawned)
                    call.result_output = child_result(spawned)
                if not error:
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

    if dispatch_id:
        await enqueue_agent_run(dispatch_id, settings, generation="unified")
    return _result(call)
