import asyncio
import json
import logging
import time
import traceback
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from io import StringIO
from typing import Any

from langchain_core.tools import StructuredTool
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents.runs.chat import select_chat_knowledge
from app.application.agents.runs.legacy_tool_ledger import DurableToolLedger
from app.application.agents.runs.memory import (
    PreparedConversationMemory,
    prepare_conversation_memory,
)
from app.application.agents.runs.snapshots import (
    require_knowledge_resource_snapshot,
    require_model_runtime_snapshot,
)
from app.application.agents.runs.suggestions import generate_suggested_questions
from app.application.agents.tools.automations import (
    automation_tools,
    run_automation_tool,
)
from app.application.agents.tools.builder import (
    build_knowledge_search_tool,
    build_mcp_agent_tool,
    build_unified_agent_tool,
    safe_agent_error,
)
from app.application.agents.tools.images import ImageViewer
from app.application.agents.tools.integrations import can_connect, effective_tools
from app.application.agents.tools.interactive import (
    QuestionPaused,
    ask_user,
    connection_tool,
    question_tool,
)
from app.application.agents.tools.runtime import UnifiedAgentToolRuntime
from app.application.agents.tools.subagents import (
    SubagentsPaused,
    publish_progress,
    require_delegation_access,
    run_subagent_tool,
    subagent_tools,
)
from app.application.memories import memory_context, queue_memory_job
from app.application.runs.leases import (
    RunLeaseLost,
    maintain_agent_run_lease,
    run_with_lease,
)
from app.application.runs.lifecycle import (
    cancel_run_tree,
    close_cancelled_execution_sessions,
    require_agent_run_access,
)
from app.application.workspaces.service import build_workspace_context
from app.domain.agent_skills.catalog import skill_execution_context
from app.domain.agent_skills.contracts import agent_skill_snapshot_from_payload
from app.domain.agents.approval import (
    can_manage_automations,
    model_decides_mcp_approval,
)
from app.domain.agents.history import is_interactive_chat
from app.domain.agents.model_settings import configured_agent_model
from app.domain.agents.models import (
    AGENT_RUN_FAILED_STATUS,
    AGENT_RUN_RUNNING_STATUS,
    AGENT_RUN_RUNNING_STATUSES,
    AGENT_RUN_SUCCEEDED_STATUS,
    AGENT_RUN_UNIFIED_RUNNING_STATUS,
    AGENT_TOOL_UNCERTAIN_ERROR,
)
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolUncertain,
    empty_usage,
    run_agent,
)
from app.domain.agents.runtime.callbacks import compaction_event
from app.domain.agents.runtime.graph import MODEL_FIRST_CHUNK_TIMEOUT_SECONDS
from app.domain.agents.runtime.usage import merge_usage
from app.domain.agents.service import (
    accessible_agent_knowledge_bases,
    get_agent_model,
)
from app.domain.agents.subagents import (
    SUBAGENT_VERSION,
    can_delegate,
    delegated_mcp_read,
)
from app.domain.applications.runtime import require_runtime_compatibility
from app.domain.tools.integrations.guides import integration_guides
from app.domain.tools.mcp.service import (
    ResolvedMcpTool,
    effective_mcp_tool_policy_mode,
    get_mcp_tool_policy,
    resolve_mcp_tools,
)
from app.domain.tools.runtime import tool_snapshot_from_payload
from app.entities.agent_skills import AgentSkillSnapshot
from app.entities.defaults import new_id, utc_now
from app.entities.identity.user import User
from app.entities.knowledge import KnowledgeBase
from app.entities.models import RegisteredModel
from app.entities.runs import AgentRun
from app.entities.tools import ToolSnapshot
from app.infra.agents.live_stream import AgentLiveStreamPublisher
from app.infra.config.admission import admission_limits
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.knowledge import repository as knowledge_repository
from app.infra.db.repositories.tools import repository as tool_repository
from app.infra.db.session import database_now, get_session_factory
from app.infra.models.admission import ModelRunScope, model_run_scope
from app.infra.observability.errors import classify_error, log_error
from app.infra.observability.logger import get_logger, log_event
from app.infra.observability.system_log import record_system_log
from app.infra.observability.telemetry import execution_span, record_execution_outcome
from app.ports.llm import ModelAdmissionBusy, build_chat_model

logger = get_logger(__name__)

RUN_FINISHED = "finished"
RUN_BUSY = "busy"
# Another worker holds a live lease. The holder finishes the run, and recovery
# re-publishes it once that lease expires, so this delivery is redundant.
RUN_LEASED = "leased"
RUN_AWAITING_APPROVAL = "awaiting_approval"
RUN_AWAITING_INPUT = "awaiting_input"
AGENT_EVENT_REPLAY_PAGE_SIZE = 500


def _run_limits(
    run: AgentRun,
    settings: Settings,
) -> tuple[datetime, int, int, int, int, int]:
    max_runtime_seconds = float(run.max_runtime_seconds)
    max_turns = run.max_turns
    max_tool_calls = run.max_tool_calls
    max_knowledge_calls = run.max_knowledge_calls
    max_knowledge_rounds = run.max_knowledge_rounds
    max_model_tokens = run.max_model_tokens
    deadline = run.execution_deadline_at
    if deadline is not None and deadline.tzinfo is None:
        # SQLite-based tests discard timezone metadata; production PostgreSQL
        # stores this as timestamptz. All persisted run timestamps are UTC.
        deadline = deadline.replace(tzinfo=UTC)
    if run.depth == 1:
        limits = run.application_snapshot.get("runtime_limits")
        if not isinstance(limits, dict):
            raise AgentRunnerError("Nested Agent runtime limits are invalid.")
        deadline_value = limits.get("deadline_at")
        try:
            legacy_deadline = datetime.fromisoformat(str(deadline_value))
        except ValueError as exc:
            raise AgentRunnerError("Nested Agent deadline is invalid.") from exc
        if legacy_deadline.tzinfo is None:
            raise AgentRunnerError("Nested Agent deadline is invalid.")
        deadline = deadline or legacy_deadline
        values = (
            limits.get("max_turns"),
            limits.get("max_tool_calls"),
            limits.get("max_knowledge_calls", max_knowledge_calls),
            limits.get("max_knowledge_rounds", max_knowledge_rounds),
            limits.get("max_model_tokens"),
        )
        if any(
            not isinstance(value, int) or isinstance(value, bool) or value <= 0
            for value in values
        ):
            raise AgentRunnerError("Nested Agent runtime limits are invalid.")
        (
            max_turns,
            max_tool_calls,
            max_knowledge_calls,
            max_knowledge_rounds,
            max_model_tokens,
        ) = values
    elif run.depth != 0:
        raise AgentRunnerError("Agent runtime depth is invalid.")
    if (
        max_runtime_seconds <= 0
        or max_turns <= 0
        or max_tool_calls <= 0
        or max_knowledge_calls <= 0
        or max_knowledge_calls > max_tool_calls
        or max_knowledge_rounds <= 0
        or max_knowledge_rounds > max_turns
        or max_model_tokens <= 0
    ):
        raise AgentRunnerError("Agent runtime limits are invalid.")
    deadline = deadline or (
        utc_now() + timedelta(seconds=max_runtime_seconds)
    )
    if deadline.tzinfo is None:
        raise AgentRunnerError("Agent execution deadline is invalid.")
    if (deadline - utc_now()).total_seconds() <= 0:
        raise AgentRunnerError("Agent execution deadline exceeded.")
    return (
        deadline,
        max_turns,
        max_tool_calls,
        max_knowledge_calls,
        max_knowledge_rounds,
        max_model_tokens,
    )


def _remaining_run_seconds(deadline: datetime) -> float:
    remaining = (deadline - utc_now()).total_seconds()
    if remaining <= 0:
        raise AgentRunnerError("Agent execution deadline exceeded.")
    return remaining


@dataclass(frozen=True)
class ExecutionScope:
    run: AgentRun
    actor: User
    workspace_role: str | None
    model: RegisteredModel
    knowledge_bases: list[KnowledgeBase]
    tool_snapshots: list[ToolSnapshot]
    skill_snapshots: list[AgentSkillSnapshot]
    mcp_tools: list[tuple[ResolvedMcpTool, str]]


def _upsert_process_event(
    events: list[dict[str, Any]], event: dict[str, Any], *, sequence: int | None = None
) -> None:
    if sequence is not None:
        event = {**event, "sequence": sequence}
    call_id = event.get("call_id")
    for index, current in enumerate(events):
        same_event = (
            current.get("turn") == event.get("turn") and current.get("call_id") == call_id
            if call_id
            else not current.get("call_id")
            and current.get("type") == event.get("type")
            and current.get("turn") == event.get("turn")
            and current.get("tool_name") == event.get("tool_name")
        )
        if same_event:
            events[index] = event
            return
    events.append(event)


def _completed_process_events(
    events: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    return [event for event in events if event.get("status") != "running"]


async def _list_all_agent_run_events(db: Any, run_id: str) -> list[Any]:
    rows: list[Any] = []
    cursor = 0
    while True:
        page = await agent_repository.list_agent_run_events(
            db,
            run_id,
            after=cursor,
            limit=AGENT_EVENT_REPLAY_PAGE_SIZE,
        )
        rows.extend(page)
        if len(page) < AGENT_EVENT_REPLAY_PAGE_SIZE:
            return rows
        last_id = page[-1].id
        if last_id is None or last_id <= cursor:
            raise AgentRunnerError("Agent event replay cursor did not advance.")
        cursor = last_id


async def _current_knowledge_bases(db, run, actor):
    bases = await accessible_agent_knowledge_bases(
        db, run.workspace_id, run.knowledge_base_ids, actor
    )
    if "knowledge_scope" in run.application_snapshot:
        from fastapi import HTTPException

        try:
            return await select_chat_knowledge(
                db, run.workspace_id, bases, run.knowledge_base_ids, run.consumer_id, actor.id
            )
        except HTTPException as exc:
            raise AgentRunnerError("Agent knowledge access changed after run creation.") from exc
    return bases


async def _load_execution_scope(run_id: str) -> ExecutionScope:
    async with get_session_factory()() as db:
        run = await agent_repository.get_agent_run_by_id(db, run_id, include_events=True)
        if run is None or run.status not in AGENT_RUN_RUNNING_STATUSES:
            raise AgentRunnerError("Agent run is not executable.")
        try:
            require_runtime_compatibility(
                "agent", snapshot=run.application_snapshot, checkpoint=run.checkpoint
            )
        except ValueError as exc:
            raise AgentRunnerError(str(exc)) from exc
        await require_agent_run_access(db, run)
        if run.access_source == "public" and can_connect(run):
            consumer = await user_repository.get_user_by_id(db, run.consumer_id)
            if not consumer or not consumer.is_active:
                raise AgentRunnerError("Agent run user is unavailable.")
            await build_workspace_context(db, consumer, run.workspace_id)
        actor = await user_repository.get_user_by_id(db, run.execution_user_id)
        if actor is None or not actor.is_active:
            raise AgentRunnerError("Agent run user is unavailable.")
        context = await build_workspace_context(db, actor, run.workspace_id)
        if run.application_snapshot.get("subagent") or (
            can_delegate(run) and run.checkpoint.get("harness", {}).get("open_subagents")
        ):
            await require_delegation_access(db, run, actor)
        model = await get_agent_model(
            db,
            run.workspace_id,
            run.model_id,
            user_id=run.execution_user_id
            if run.access_source == "console"
            or run.application_snapshot.get("resources", {}).get("publication_scope") == "private"
            or (
                run.access_source == "automation"
                and run.application_snapshot.get("resources", {}).get("personal_mailbox")
                is True
            )
            else None,
        )
        try:
            require_model_runtime_snapshot(model, run.model_runtime_snapshot)
            model = configured_agent_model(model, run.application_snapshot)
        except ValueError as exc:
            raise AgentRunnerError(str(exc)) from exc
        knowledge_bases = await _current_knowledge_bases(db, run, actor)
        if {item.id for item in knowledge_bases} != set(run.knowledge_base_ids):
            raise AgentRunnerError(
                "Agent knowledge access changed after run creation."
            )
        knowledge_content_revisions = (
            await knowledge_repository.list_knowledge_content_revisions(
                db,
                run.workspace_id,
                run.knowledge_base_ids,
            )
        )
        try:
            require_knowledge_resource_snapshot(
                knowledge_bases,
                run.knowledge_resource_snapshot,
                knowledge_content_revisions,
            )
        except ValueError as exc:
            raise AgentRunnerError(str(exc)) from exc
        tool_snapshots = (
            [tool_snapshot_from_payload(item) for item in run.tool_snapshots]
            if run.configuration_source in {"draft", "published"}
            else []
        )
        tool_snapshots = effective_tools(run, tool_snapshots)
        try:
            skill_snapshots = (
                [agent_skill_snapshot_from_payload(item) for item in run.skill_snapshots]
                if run.configuration_source in {"draft", "published"}
                else []
            )
        except ValueError as exc:
            raise AgentRunnerError("Agent Skill snapshot is invalid.") from exc
        resolved_mcp_tools = (
            await resolve_mcp_tools(
                db,
                run.workspace_id,
                run.mcp_tools,
                strict=False,
                application_id=run.agent_id,
            )
            if run.configuration_source == "legacy"
            else []
        )
        mcp_tools: list[tuple[ResolvedMcpTool, str]] = []
        for tool in resolved_mcp_tools:
            policy = await get_mcp_tool_policy(
                db,
                run.workspace_id,
                tool.server.id,
                tool.definition.name,
            )
            policy_mode = effective_mcp_tool_policy_mode(tool.definition, policy)
            allowed = (
                policy_mode == "read_only"
                if run.access_source == "api"
                else policy_mode != "disabled"
            )
            if allowed:
                mcp_tools.append((tool, policy_mode))
        event_rows = await _list_all_agent_run_events(db, run.id)
    process_events: list[dict[str, Any]] = []
    for row in event_rows:
        event = row.event.get("event", {})
        if row.event.get("type") == "process":
            _upsert_process_event(process_events, event, sequence=row.id)
    run.events = _completed_process_events(process_events)
    return ExecutionScope(
        run=run,
        actor=actor,
        workspace_role=context.membership_role,
        model=model,
        knowledge_bases=knowledge_bases,
        tool_snapshots=tool_snapshots,
        skill_snapshots=skill_snapshots,
        mcp_tools=mcp_tools,
    )


async def _require_current_knowledge_snapshot(scope: ExecutionScope) -> None:
    if not scope.run.knowledge_base_ids:
        return
    async with get_session_factory()() as db:
        knowledge_bases = await _current_knowledge_bases(db, scope.run, scope.actor)
        if {item.id for item in knowledge_bases} != set(
            scope.run.knowledge_base_ids
        ):
            raise AgentRunnerError(
                "Agent knowledge access changed after run creation."
            )
        content_revisions = (
            await knowledge_repository.list_knowledge_content_revisions(
                db,
                scope.run.workspace_id,
                scope.run.knowledge_base_ids,
            )
        )
    try:
        require_knowledge_resource_snapshot(
            knowledge_bases,
            scope.run.knowledge_resource_snapshot,
            content_revisions,
        )
    except ValueError as exc:
        raise AgentRunnerError(str(exc)) from exc


async def _append_event(
    run: AgentRun,
    event: dict[str, Any],
    *,
    worker_task_id: str | None = None,
) -> int:
    async with get_session_factory()() as db:
        if worker_task_id is None:
            stored = await agent_repository.append_agent_run_event(
                db,
                run.workspace_id,
                run.id,
                event,
            )
        else:
            stored = await agent_repository.append_owned_agent_run_event(
                db,
                run.workspace_id,
                run.id,
                worker_task_id,
                event,
            )
            if stored is None:
                raise AgentToolBusy("", "Agent run lease was lost.")
            step = event.get("event", {})
            if run.application_snapshot.get("subagent") and step.get("type") == "tool":
                _upsert_process_event(run.events, step)
                await publish_progress(db, run)
        await db.commit()
    if stored.id is None:
        raise RuntimeError("Persisted Agent event has no sequence.")
    return stored.id


async def _pause_agent_run_for_tool(
    run_id: str,
    worker_task_id: str,
    call_id: str,
    reason: str,
) -> tuple[bool, bool]:
    async with get_session_factory()() as db:
        paused = await agent_repository.pause_agent_run(
            db,
            run_id,
            worker_task_id,
            reason,
        )
        requeued = False
        if paused:
            run = await agent_repository.get_agent_run_by_id(db, run_id)
            if run is None:
                raise AgentRunnerError("Agent run no longer exists.")
            if run.configuration_source in {"draft", "published"}:
                calls = await tool_repository.list_tool_invocations(
                    db,
                    run.workspace_id,
                    run_id,
                )
                call = next(
                    (
                        item
                        for item in calls
                        if item.invocation_id == call_id
                    ),
                    None,
                )
            else:
                call = await agent_repository.get_agent_tool_call_by_call_id(
                    db,
                    run_id,
                    call_id,
                )
            if call is not None and call.status in {"approved", "rejected"}:
                requeued = await agent_repository.queue_agent_run(db, run_id)
            if not requeued:
                event_call_id = call_id.partition(":")[2] or call_id
                await agent_repository.append_agent_run_event(
                    db,
                    run.workspace_id,
                    run_id,
                    {
                        "type": "approval_required",
                        "call_id": event_call_id,
                        "reason": reason,
                    },
                )
        await db.commit()
    return paused, requeued




async def _finalize_failed_agent_run(
    db: AsyncSession,
    run_id: str,
    worker_task_id: str,
    process_events: list[dict[str, Any]],
    error: str,
    *,
    partial_answer: str = "",
) -> bool:
    finished_at = utc_now()
    finalized = await agent_repository.finalize_agent_run(
        db,
        run_id,
        worker_task_id,
        status=AGENT_RUN_FAILED_STATUS,
        result=partial_answer,
        events=_completed_process_events(process_events),
        last_error=error,
        finished_at=finished_at,
    )
    if finalized:
        failed = await agent_repository.get_agent_run_by_id(db, run_id)
        if failed and failed.application_snapshot.get("subagent"):
            failed.events = process_events
            await publish_progress(db, failed)
        elif failed and can_delegate(failed):
            await cancel_run_tree(db, run_id)
        # A sibling call may still be waiting for approval or execution.
        await tool_repository.settle_exhausted_agent_tool_invocations(
            db, [run_id], finished_at, failure_message=error
        )
    return finalized


async def _execute_claimed_agent_run(
    run_id: str,
    worker_task_id: str,
    settings: Settings,
    lease_lost: asyncio.Event,
) -> str:
    """
    Execute a claimed agent run with durable tool handling, checkpointing, event recording, and lease monitoring.
    
    Parameters:
    	run_id (str): Identifier of the agent run to execute.
    	worker_task_id (str): Identifier of the worker holding the run lease.
    	lease_lost (asyncio.Event): Event set when the run lease is lost.
    
    Returns:
    	str: A run status indicating whether execution finished, remains busy, or is awaiting approval.
    """
    if lease_lost.is_set():
        return RUN_LEASED
    scope = await _load_execution_scope(run_id)
    run = scope.run
    from app.infra.execution.profile import require_execution_profile

    if settings.execution_enabled and "execution_profile" in run.application_snapshot:
        try:
            require_execution_profile(settings, run.application_snapshot["execution_profile"])
        except ValueError as exc:
            raise AgentRunnerError(str(exc)) from exc
    (
        run_deadline,
        max_turns,
        max_tool_calls,
        _legacy_knowledge_calls,
        _legacy_knowledge_rounds,
        _legacy_model_tokens,
    ) = _run_limits(run, settings)
    if run.depth == 1 and any(
        (snapshot.approval != "auto" or snapshot.effect not in {"pure", "external_read"})
        and not delegated_mcp_read(run, snapshot)
        for snapshot in scope.tool_snapshots
    ):
        raise AgentRunnerError(
            "Nested Agent Tools must be automatic and read-only."
        )
    process_events = list(run.events)
    started_at = time.perf_counter()
    knowledge_tool = (
        build_knowledge_search_tool(
            scope.knowledge_bases,
            run.workspace_id,
            scope.actor,
            scope.workspace_role,
            settings,
            shared_models_only=run.access_source != "console",
        )
        if scope.knowledge_bases
        else None
    )
    tools: list[StructuredTool] = []
    if knowledge_tool is not None:
        tools.append(knowledge_tool)
    tools.extend(
        build_mcp_agent_tool(
            tool,
            settings,
            run.agent_id,
            policy_mode,
            model_decides_approval=model_decides_mcp_approval(run),
        )
        for tool, policy_mode in scope.mcp_tools
    )
    tools.extend(
        build_unified_agent_tool(
            snapshot, model_decides_approval=model_decides_mcp_approval(run)
        )
        for snapshot in scope.tool_snapshots
    )
    from app.application.agents.runs.memory import (
        _configured_context_window,
        _summary_options,
    )
    from app.application.agents.runs.service import (
        execution_messages,
    )
    from app.domain.agents.runtime.capabilities import CapabilityRegistry
    from app.domain.agents.runtime.context import AgentContextManager
    from app.domain.agents.runtime.extensions import AgentExtension, ExtensionRuntime
    from app.domain.agents.runtime.session import AgentSession
    from app.infra.db.repositories.runs.session_inputs import pending_session_inputs

    interactive = run.application_snapshot.get("interactive_tools", {})
    selection = interactive.get("selected_integration")
    needs_consent = (
        selection is not None
        and not run.checkpoint
        and not any(item.kind == "integration" for item in scope.tool_snapshots)
    )
    chat_model = build_chat_model(
        settings, scope.model, timeout=MODEL_FIRST_CHUNK_TIMEOUT_SECONDS
    )
    viewer = None
    if run.depth == 0 and run.access_source in {"console", "public"}:
        if can_connect(run):
            contracts = interactive["integrations"]
            if selection and selection.get("operation"):
                contracts = {selection["provider"]: {"operations": [selection["operation"]]}}
            async with get_session_factory()() as db:
                tools.append(await connection_tool(db, run, contracts, scope.tool_snapshots, settings))
        if can_delegate(run):
            tools.extend(subagent_tools(run))
        if interactive.get("ask_user"):
            tools.append(question_tool())
        if can_manage_automations(run):
            tools.extend(automation_tools(run))
        if interactive.get("view_image") and settings.execution_enabled and any(
            item.execution_spec.get("builtin") == "shell" for item in scope.tool_snapshots
        ):
            candidate = ImageViewer(run, settings, worker_task_id, chat_model)
            if candidate.native or candidate.vision:
                viewer = candidate
                tools.append(viewer.tool())

    capability_groups = {"knowledge": [], "mcp": [], "tools": []}
    for tool in tools:
        kind = (tool.metadata or {}).get("kind")
        group = kind if kind in {"knowledge", "mcp"} else "tools"
        capability_groups[group].append(tool)
    extensions = ExtensionRuntime(
        [
            AgentExtension(name, "1", tuple(group))
            for name, group in capability_groups.items()
        ]
    )

    guides = (
        integration_guides(run, scope.tool_snapshots)
        if can_connect(run) or run.application_snapshot.get("weixin_channel_id")
        else []
    )
    skills = [*scope.skill_snapshots, *guides]

    async def authorize_skill(snapshot):
        from app.application.agent_skills.execution import require_pinned_skill_access

        if any(snapshot is guide for guide in guides):
            return
        async with get_session_factory()() as db:
            await require_pinned_skill_access(db, run.workspace_id, snapshot)

    from functools import partial

    from app.application.agents.runs.history import (
        conversation_references,
        read_conversation_history,
        read_referenced_conversation,
        search_conversation_history,
    )
    from app.application.agents.tools.results import read_run_tool_result

    async def result_reader(result_id: str, offset: int, limit: int):
        return await read_run_tool_result(run, result_id, offset, limit)

    async def history_reader(source_run_id, field, offset, limit, result_id):
        return await read_conversation_history(
            run, source_run_id, field, offset, limit, result_id
        )

    async def reference_source():
        return await conversation_references(run)

    delegated = bool(run.application_snapshot.get("subagent"))
    receives_messages = (
        (run.application_snapshot.get("subagent") or {}).get("version") == SUBAGENT_VERSION
    )
    chat = not delegated and is_interactive_chat(run)
    registry = CapabilityRegistry(
        extensions,
        skills,
        authorize_skill,
        result_reader=result_reader,
        history_reader=None if delegated else history_reader,
        history_searcher=partial(search_conversation_history, run) if chat else None,
        reference_reader=partial(read_referenced_conversation, run) if chat else None,
        reference_count=len(run.application_snapshot.get("conversation_references", [])),
    )

    async def session_inputs(consumed: list[int]):
        async with get_session_factory()() as db:
            return await pending_session_inputs(db, run.id, consumed)

    async def personal_context(state):
        inputs = (state.get("harness") or {}).get("inputs", [])
        query = inputs[-1]["content"] if inputs else run.goal
        async with get_session_factory()() as db:
            return await memory_context(db, run, query)

    context_window = _configured_context_window(scope.model, chat_model)
    session = AgentSession(
        registry,
        AgentContextManager(
            chat_model,
            context_window,
            summary_options=_summary_options(scope.model, context_window),
        ),
        session_inputs if not delegated or receives_messages else None,
        None if delegated else reference_source,
        None if delegated else personal_context,
        receive_before_turn=receives_messages,
        turn_window=run.application_snapshot.get("shell_turn_window"),
        image_messages=viewer.messages if viewer else None,
    )
    tools = registry.tools
    base_messages = execution_messages(
        run,
        skill_context=skill_execution_context(skills),
    )
    memory = PreparedConversationMemory(messages=[], model_usage=empty_usage())
    compaction_status = None

    async def record_compaction(status):
        nonlocal compaction_status
        event = compaction_event(0, status)
        sequence = await _append_event(
            run, {"type": "process", "event": event}, worker_task_id=worker_task_id
        )
        _upsert_process_event(process_events, event, sequence=sequence)
        compaction_status = status

    if not run.checkpoint and not delegated:
        # Use the bounded history without requesting a model summary before
        # the caller answers the first integration question.
        memory_timeout = 0.0 if needs_consent else min(60.0, _remaining_run_seconds(run_deadline))
        try:
            async with get_session_factory()() as memory_db:
                memory = await prepare_conversation_memory(
                    memory_db,
                    run,
                    scope.model,
                    chat_model,
                    base_messages,
                    tools,
                    timeout_seconds=memory_timeout,
                    on_compaction=record_compaction,
                )
                await memory_db.commit()
        except Exception as exc:
            if compaction_status in {"running", "succeeded"}:
                await record_compaction("failed")
            # A summary is an optimization; a failed compaction must not lose the
            # current request. The durable transcript remains available for retry.
            log_error(
                logger,
                "Conversation compaction was skipped.",
                exc,
                agent_run_id=run.id,
                trace_id=run.trace_id,
            )
            memory = PreparedConversationMemory(messages=[], model_usage=empty_usage())
    messages = execution_messages(
        run,
        skill_context=skill_execution_context(skills),
        context_messages=memory.messages,
    )

    async def tool_progress(event: dict[str, Any]) -> None:
        await record_event(event)

    if run.configuration_source in {"draft", "published"}:
        unified_runtime = UnifiedAgentToolRuntime(
            run,
            scope.tool_snapshots,
            worker_task_id,
            settings,
            lease_lost,
            on_event=tool_progress,
        )
        internal_ledger = DurableToolLedger(
            run,
            worker_task_id,
            settings,
            lease_lost,
        )

        async def before_tool_call(turn, call, metadata, arguments):
            if (
                metadata.get("kind") == "knowledge"
                or metadata.get("policy_mode") == "workspace_image"
            ):
                return await internal_ledger.before(
                    turn,
                    call,
                    metadata,
                    arguments,
                )
            return await unified_runtime.before(turn, call, metadata, arguments)

        async def after_tool_call(turn, call, metadata, arguments, result):
            if (
                metadata.get("kind") == "knowledge"
                or metadata.get("policy_mode") == "workspace_image"
            ):
                await internal_ledger.after(
                    turn,
                    call,
                    metadata,
                    arguments,
                    result,
                )
                if metadata.get("kind") == "knowledge":
                    await _require_current_knowledge_snapshot(scope)
                return
            await unified_runtime.after(
                turn,
                call,
                metadata,
                arguments,
                result,
            )
    else:
        legacy_ledger = DurableToolLedger(run, worker_task_id, settings, lease_lost)
        before_tool_call = legacy_ledger.before

        async def after_tool_call(turn, call, metadata, arguments, result):
            await legacy_ledger.after(
                turn,
                call,
                metadata,
                arguments,
                result,
            )
            if metadata.get("kind") == "knowledge":
                await _require_current_knowledge_snapshot(scope)

    durable_before = before_tool_call
    durable_after = after_tool_call

    async def before_tool_call(turn, call, metadata, arguments):
        if metadata.get("policy_mode") == "harness_internal":
            return None
        if metadata.get("policy_mode") == "subagent":
            return await run_subagent_tool(
                run.id, worker_task_id, turn, call["id"], call["name"], arguments, settings
            )
        if metadata.get("policy_mode") == "automation":
            return await run_automation_tool(
                run.id,
                worker_task_id,
                turn,
                call["id"],
                call["name"],
                arguments,
                settings,
                model_requires_approval=metadata.get("model_requires_approval")
                != "false",
            )
        if metadata.get("policy_mode") == "question" and call["name"] in {
            "ask_user", "connect_integration",
        }:
            return await ask_user(
                run.id, worker_task_id, turn, call["id"], arguments,
                tool_name=call["name"], snapshots=scope.tool_snapshots, settings=settings,
            )
        return await durable_before(turn, call, metadata, arguments)

    async def after_tool_call(turn, call, metadata, arguments, result):
        if metadata.get("policy_mode") == "harness_internal":
            return
        await durable_after(turn, call, metadata, arguments, result)

    live_stream = AgentLiveStreamPublisher(settings, run.id)
    # Tool selection can retract a draft, and retrieval can rewrite source links.
    # Only label ordinary API answers for consumers that cannot apply resets.
    stream_answer = (
        run.access_source == "api"
        and not run.depth
        and not skills
        and not scope.mcp_tools
        and knowledge_tool is None
        and all(
            item.execution_spec.get("builtin") == "shell"
            or (
                item.execution_spec.get("builtin") == "skill_guide"
                and item.execution_spec.get("skill") == "skill-creator"
            )
            for item in scope.tool_snapshots
        )
    )
    answer_offset = 0
    # Keep only user-visible text for this claim. A tool selection or a
    # follow-up retracts the draft, just as it does in the live chat.
    draft = StringIO() if is_interactive_chat(run) else None

    async def record_event(event: dict[str, Any]) -> None:
        nonlocal answer_offset
        event_type = event.get("type")
        if event_type in {
            "answer_delta",
            "answer_reset",
            "reasoning_delta",
            "tool_input_delta",
            "command_log",
        }:
            if event_type == "answer_delta":
                if draft is not None:
                    draft.write(event["delta"])
                if stream_answer:
                    event = {**event, "answer_offset": answer_offset}
                    answer_offset += len(event["delta"])
            elif event_type == "answer_reset":
                answer_offset = 0
                if draft is not None:
                    draft.seek(0)
                    draft.truncate()
            await live_stream.publish({**event, "stream_epoch": worker_task_id})
            return
        if event_type != "process":
            return
        process_event = {
            **event.get("event", {}),
            "stream_epoch": worker_task_id,
            "live_sequence": live_stream.cursor,
        }
        # Creation already committed the queued step. Replaying it here could
        # overwrite a child's running or terminal update from another worker.
        if process_event.get("summary") == "agent.subagent_spawned":
            return
        sequence = await _append_event(
            run, {**event, "event": process_event}, worker_task_id=worker_task_id
        )
        _upsert_process_event(process_events, process_event, sequence=sequence)

    async def save_checkpoint(checkpoint: dict[str, Any], phase: str) -> None:
        if lease_lost.is_set():
            raise AgentToolBusy("", "Agent run lease was lost.")
        if needs_consent and selection and phase == "agent":
            # Persist the initial conversation and the question atomically.
            # A successful request raises QuestionPaused, just like model consent.
            await ask_user(
                run.id, worker_task_id, 1, "composer-integration",
                {"provider": selection["provider"]},
                tool_name="connect_integration", initial_checkpoint=checkpoint,
            )
            raise AgentRunnerError("Could not request integration access.")
        async with get_session_factory()() as db:
            saved = await agent_repository.save_agent_run_checkpoint(
                db,
                run.id,
                worker_task_id,
                checkpoint,
                phase,
            )
            await db.commit()
        if not saved:
            lease_lost.set()
            raise AgentToolBusy("", "Agent run checkpoint lease was lost.")
        # Tool routing must see follow-ups consumed during this worker claim.
        run.checkpoint = checkpoint

    terminal = False
    try:
        try:
            async with asyncio.timeout(_remaining_run_seconds(run_deadline)):
                await live_stream.start()
                result = await run_agent(
                    chat_model,
                    messages,
                    tools,
                    on_event=record_event,
                    run_id=run.id,
                    tool_timeout_seconds=settings.agent_tool_timeout_seconds,
                    checkpoint=run.checkpoint or None,
                    on_checkpoint=save_checkpoint,
                    before_tool_call=before_tool_call,
                    after_tool_call=after_tool_call,
                    initial_usage=memory.model_usage,
                    max_turns=max_turns,
                    max_tool_calls=max_tool_calls,
                    session=session,
                    execution_deadline_at=run_deadline,
                )
        except AgentToolUncertain:
            # The invocation may have taken effect. Preserve its ledger entry
            # and fail this Run without re-approval or an automatic retry.
            raise AgentRunnerError(AGENT_TOOL_UNCERTAIN_ERROR) from None
        except TimeoutError as exc:
            raise AgentRunnerError("Agent run timed out.") from exc
        suggested_questions: list[str] = []
        model_usage = result.model_usage
        delivery_error = result.harness.get("delivery_error")
        if (
            not delivery_error
            and is_interactive_chat(run)
            and not lease_lost.is_set()
        ):
            inputs = result.harness.get("inputs", [])
            question = inputs[-1]["content"] if inputs else run.goal
            async with get_session_factory()() as context_db:
                personal = await memory_context(context_db, run, question)
            project_context = run.application_snapshot.get("chat_project", {})
            related_context = ""
            if personal or project_context:
                recent = [
                    {"role": item["role"], "content": item["content"][:2000]}
                    for item in memory.messages[-4:]
                ]
                related_context = json.dumps(
                    {
                        "recent_conversation": recent,
                        "recent_user_inputs": [
                            {"content": item.get("content", "")[:2000]}
                            for item in inputs[-3:]
                        ],
                        "project": {
                            key: project_context.get(key)
                            for key in ("name", "instructions")
                        },
                        "user_memories": personal,
                    },
                    ensure_ascii=False,
                )
            suggested_questions, suggestion_usage = await generate_suggested_questions(
                chat_model,
                question,
                result.content,
                provider_type=scope.model.provider_type,
                request_params=(scope.model.meta or {}).get("request_params") or {},
                timeout_seconds=max(0.0, (run_deadline - utc_now()).total_seconds()),
                related_context=related_context,
            )
            model_usage = merge_usage(model_usage, suggestion_usage)
        async with get_session_factory()() as db:
            if "open_subagents" in result.harness and can_delegate(run):
                # The chat summary counts each child once, even after partial
                # waits or retries. Provider requests own actual quota charges.
                model_usage = merge_usage(
                    model_usage, *await agent_repository.child_model_usage(db, run.id)
                )
            finalized = await agent_repository.finalize_agent_run(
                db,
                run.id,
                worker_task_id,
                status=AGENT_RUN_FAILED_STATUS if delivery_error else AGENT_RUN_SUCCEEDED_STATUS,
                result=result.content,
                events=_completed_process_events(process_events),
                last_error=delivery_error,
                finished_at=utc_now(),
                model_usage=model_usage,
                suggested_questions=suggested_questions,
                session_input_ids=result.harness.get("input_ids", []),
            )
            if finalized and not delivery_error:
                # Persist intent with the successful answer. Beat recovers dispatch.
                current = await agent_repository.get_agent_run_by_id(db, run.id)
                if current is None:
                    raise AgentRunnerError("Finalized Agent run is unavailable.")
                if current.application_snapshot.get("subagent"):
                    current.events = process_events
                    await publish_progress(db, current)
                else:
                    await queue_memory_job(db, current)
            await db.commit()
        if not finalized:
            raise AgentToolBusy("", "Agent run finalization lease was lost.")
        terminal = True
        current = await _current_run(run.id)
        if delivery_error:
            record_execution_outcome("failed", failed=True)
            await _append_event(run, {"type": "error", "run": _run_payload(current)})
            return RUN_FINISHED
        record_execution_outcome("succeeded")
        await _append_event(
            run,
            {"type": "complete", "run": _run_payload(current)},
        )
        log_event(
            logger,
            logging.INFO,
            "Durable agent run succeeded.",
            agent_run_id=run.id,
            trace_id=run.trace_id,
            duration_ms=round((time.perf_counter() - started_at) * 1000),
        )
        return RUN_FINISHED
    except AgentToolBusy:
        if lease_lost.is_set():
            return RUN_LEASED
        async with get_session_factory()() as db:
            await agent_repository.requeue_owned_agent_run(db, run.id, worker_task_id)
            await db.commit()
        return RUN_BUSY
    except SubagentsPaused:
        return "awaiting_child"
    except QuestionPaused:
        return RUN_AWAITING_INPUT
    except AgentExecutionPaused as exc:
        paused, requeued = await _pause_agent_run_for_tool(
            run.id,
            worker_task_id,
            exc.call_id,
            exc.reason,
        )
        if requeued:
            return RUN_BUSY
        if not paused:
            return RUN_BUSY
        return RUN_AWAITING_APPROVAL
    except ModelAdmissionBusy:
        raise
    except Exception as exc:
        error = safe_agent_error(exc)
        log_error(
            logger,
            "Durable agent run failed.",
            exc,
            agent_run_id=run.id,
            trace_id=run.trace_id,
            workspace_id=run.workspace_id,
        )
        async with get_session_factory()() as db:
            finalized = await _finalize_failed_agent_run(
                db, run.id, worker_task_id, process_events, error,
                partial_answer=draft.getvalue() if draft is not None else "",
            )
            await db.commit()
            await close_cancelled_execution_sessions(db)
        try:
            async with get_session_factory()() as log_db:
                record_system_log(
                    log_db,
                    level="error",
                    event="agent.execution_failed",
                    message=error,
                    status_code=500,
                    user_id=scope.actor.id,
                    username=scope.actor.username,
                    details={
                        "agent_id": run.agent_id,
                        "agent_run_id": run.id,
                        "exception_type": exc.__class__.__name__,
                        "source": classify_error(exc),
                        "trace_id": run.trace_id,
                        "workspace_id": run.workspace_id,
                    },
                    stack_trace="".join(traceback.format_exception(exc)),
                )
                await log_db.commit()
        except Exception as log_exc:
            log_error(logger, "Failed to record agent execution error.", log_exc)
        if finalized:
            terminal = True
            record_execution_outcome("failed", failed=True)
            current = await _current_run(run.id)
            await _append_event(
                run,
                {"type": "error", "run": _run_payload(current)},
            )
        return RUN_FINISHED
    finally:
        if terminal:
            from app.ports.execution import close_execution_session
            from app.ports.mcp import close_mcp_run_sessions

            try:
                await close_mcp_run_sessions(run.id)
            except Exception as exc:
                log_error(
                    logger,
                    "Failed to close Agent MCP session.",
                    exc,
                    agent_run_id=run.id,
                    workspace_id=run.workspace_id,
                )
            try:
                await close_execution_session(settings, run.workspace_id, run.id)
            except Exception as exc:
                log_error(
                    logger,
                    "Failed to close Agent execution session.",
                    exc,
                    agent_run_id=run.id,
                    workspace_id=run.workspace_id,
                )
        await live_stream.close()


async def _current_run(run_id: str) -> AgentRun:
    async with get_session_factory()() as db:
        run = await agent_repository.get_agent_run_by_id(db, run_id, include_events=True)
    if run is None:
        raise AgentRunnerError("Agent run no longer exists.")
    return run


def _run_payload(run: AgentRun) -> dict[str, Any]:
    from app.application.agents.tools.builder import run_to_response

    return run_to_response(run, trace_id=run.trace_id).model_dump(mode="json")


async def _fail_unhandled_claimed_run(
    run_id: str,
    worker_task_id: str,
    exc: Exception,
) -> str:
    error = safe_agent_error(exc)
    log_error(
        logger,
        "Durable agent run crashed outside the execution loop.",
        exc,
        agent_run_id=run_id,
    )
    async with get_session_factory()() as db:
        run = await agent_repository.get_agent_run_by_id(db, run_id)
        if run is None:
            return RUN_FINISHED
        event_rows = await _list_all_agent_run_events(db, run_id)
        process_events: list[dict[str, Any]] = []
        for row in event_rows:
            if row.event.get("type") == "process":
                _upsert_process_event(
                    process_events, row.event.get("event", {}), sequence=row.id
                )
        finalized = await _finalize_failed_agent_run(
            db, run_id, worker_task_id, process_events, error
        )
        if finalized:
            record_system_log(
                db,
                level="error",
                event="agent.execution_failed",
                message=error,
                status_code=500,
                user_id=run.execution_user_id,
                details={
                    "agent_id": run.agent_id,
                    "agent_run_id": run.id,
                    "exception_type": exc.__class__.__name__,
                    "source": classify_error(exc),
                    "trace_id": run.trace_id,
                    "workspace_id": run.workspace_id,
                },
                stack_trace="".join(traceback.format_exception(exc)),
            )
        await db.commit()
        await close_cancelled_execution_sessions(db)
    if not finalized:
        current = await _current_run(run_id)
        return (
            RUN_BUSY
            if current.status in {"queued", "queued_v2", *AGENT_RUN_RUNNING_STATUSES}
            else RUN_FINISHED
        )
    current = await _current_run(run_id)
    await _append_event(
        run,
        {"type": "error", "run": _run_payload(current)},
    )
    return RUN_FINISHED


async def _run_durable_agent_run(
    run_id: str,
    settings: Settings,
    worker_task_id: str | None = None,
    *,
    generation: str,
) -> str:
    worker_task_id = worker_task_id or new_id()
    async with get_session_factory()() as db:
        now = await database_now(db)
        pending = await agent_repository.get_agent_run_by_id(db, run_id)
        if pending is None:
            return RUN_FINISHED
        claimed = await agent_repository.claim_agent_run(
            db,
            run_id,
            worker_task_id,
            now,
            now + timedelta(seconds=settings.agent_executor_lease_seconds),
            generation=generation,
            execution_deadline_at=now + timedelta(seconds=pending.max_runtime_seconds),
            admission_limits=admission_limits(settings),
        )
        if claimed:
            if pending.application_snapshot.get("subagent"):
                pending.status = AGENT_RUN_UNIFIED_RUNNING_STATUS
                await publish_progress(db, pending)
            if generation == "legacy":
                await agent_repository.mark_expired_agent_tool_calls(db, run_id, now)
        else:
            await fail_exhausted_agent_runs(db, now, generation=generation)
        await db.commit()
    if not claimed:
        async with get_session_factory()() as db:
            current = await agent_repository.get_agent_run_by_id(db, run_id)
        expected_running = (
            AGENT_RUN_UNIFIED_RUNNING_STATUS
            if generation == "unified"
            else AGENT_RUN_RUNNING_STATUS
        )
        return RUN_LEASED if current and current.status == expected_running else RUN_FINISHED

    model_scope_token = model_run_scope.set(ModelRunScope(run_id, worker_task_id))
    lease_lost = asyncio.Event()
    heartbeat = asyncio.create_task(
        maintain_agent_run_lease(
            run_id,
            worker_task_id,
            settings,
            lease_lost,
        )
    )
    try:
        try:
            with execution_span("agent.run", {
                "workspace.id": pending.workspace_id,
                "run.id": run_id,
                "run.trace_id": pending.trace_id,
                "agent.id": pending.agent_id,
                "runtime.type": "langgraph",
                "run.attempt": pending.attempts + 1,
            }) as span:
                outcome = await run_with_lease(
                    _execute_claimed_agent_run(run_id, worker_task_id, settings, lease_lost),
                    lease_lost,
                )
                span.set_attribute("run.delivery_outcome", outcome)
                return outcome
        except ModelAdmissionBusy as exc:
            from app.infra.db.repositories.runs.admission import wait_for_model

            async with get_session_factory()() as db:
                await wait_for_model(db, run_id, worker_task_id, exc.reason, exc.retry_after, admission_limits(settings))
                await db.commit()
            return "waiting"
        except RunLeaseLost:
            async with get_session_factory()() as db:
                current = await agent_repository.get_agent_run_poll_state(db, run_id)
            return RUN_LEASED if current and current[0] in AGENT_RUN_RUNNING_STATUSES else RUN_FINISHED
        except Exception as exc:
            return await _fail_unhandled_claimed_run(
                run_id,
                worker_task_id,
                exc,
            )
    finally:
        model_run_scope.reset(model_scope_token)
        heartbeat.cancel()
        with suppress(asyncio.CancelledError):
            await heartbeat


async def _list_recoverable_agent_run_ids(
    settings: Settings,
    *,
    generation: str,
) -> list[str]:
    async with get_session_factory()() as db:
        now = await database_now(db)
        await fail_exhausted_agent_runs(db, now, generation=generation)
        run_ids = await agent_repository.list_recoverable_agent_run_ids(
            db,
            now,
            generation=generation,
            redispatch_after=timedelta(
                seconds=settings.agent_executor_lease_seconds
            ),
        )
        await agent_repository.mark_agent_runs_redispatched(db, run_ids, now)
        await db.commit()
    return run_ids


async def list_recoverable_agent_run_ids(settings: Settings) -> list[str]:
    return await _list_recoverable_agent_run_ids(settings, generation="legacy")


async def list_recoverable_unified_agent_run_ids(settings: Settings) -> list[str]:
    return await _list_recoverable_agent_run_ids(settings, generation="unified")


async def list_recoverable_legacy_agent_run_ids(settings: Settings) -> list[str]:
    return await _list_recoverable_agent_run_ids(settings, generation="legacy")


async def fail_exhausted_agent_runs(
    db: AsyncSession,
    now: datetime,
    *,
    generation: str = "legacy",
) -> int:
    run_ids = await agent_repository.fail_exhausted_agent_run_ids(
        db,
        now,
        generation=generation,
    )
    if generation == "unified":
        await tool_repository.settle_exhausted_agent_tool_invocations(
            db,
            run_ids,
            now,
        )
    return len(run_ids)


async def run_durable_agent_run(
    run_id: str,
    settings: Settings,
    worker_task_id: str | None = None,
) -> str:
    async with get_session_factory()() as db:
        run = await agent_repository.get_agent_run_by_id(db, run_id)
    if run is None:
        return RUN_FINISHED
    return await _run_durable_agent_run(
        run_id,
        settings,
        worker_task_id,
        generation=(
            "unified"
            if run.configuration_source in {"draft", "published"}
            else "legacy"
        ),
    )


async def run_durable_unified_agent_run(
    run_id: str,
    settings: Settings,
    worker_task_id: str | None = None,
) -> str:
    return await _run_durable_agent_run(
        run_id,
        settings,
        worker_task_id,
        generation="unified",
    )


async def run_durable_legacy_agent_run(
    run_id: str,
    settings: Settings,
    worker_task_id: str | None = None,
) -> str:
    return await _run_durable_agent_run(
        run_id,
        settings,
        worker_task_id,
        generation="legacy",
    )
