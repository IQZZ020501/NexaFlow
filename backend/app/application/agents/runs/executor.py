import asyncio
import hashlib
import json
import logging
import time
import traceback
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from langchain_core.tools import StructuredTool
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents.runs.memory import (
    PreparedConversationMemory,
    prepare_conversation_memory,
)
from app.application.agents.runs.snapshots import (
    require_knowledge_resource_snapshot,
    require_model_runtime_snapshot,
)
from app.application.agents.runs.suggestions import generate_suggested_questions
from app.application.agents.tools.builder import (
    build_knowledge_search_tool,
    build_mcp_agent_tool,
    build_unified_agent_tool,
    safe_agent_error,
    set_agent_tool_idempotency_key,
)
from app.application.agents.tools.runtime import UnifiedAgentToolRuntime
from app.application.memories import memory_context, queue_memory_job
from app.application.runs.leases import (
    RunLeaseLost,
    maintain_agent_run_lease,
    run_with_lease,
)
from app.application.workspaces.service import build_workspace_context
from app.domain.agent_skills.catalog import skill_execution_context
from app.domain.agent_skills.contracts import agent_skill_snapshot_from_payload
from app.domain.agents.approval import (
    agent_mcp_requires_approval,
    model_decides_mcp_approval,
    run_agent_approval_mode,
)
from app.domain.agents.models import (
    AGENT_RUN_FAILED_STATUS,
    AGENT_RUN_RUNNING_STATUS,
    AGENT_RUN_RUNNING_STATUSES,
    AGENT_RUN_SUCCEEDED_STATUS,
    AGENT_RUN_UNIFIED_RUNNING_STATUS,
)
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    AgentToolUncertain,
    empty_usage,
    run_agent,
    safe_event_value,
)
from app.domain.agents.runtime.callbacks import compaction_event
from app.domain.agents.runtime.state import PendingToolCall
from app.domain.agents.runtime.usage import merge_usage
from app.domain.agents.service import (
    accessible_agent_knowledge_bases,
    get_agent_model,
)
from app.domain.tools.mcp.service import (
    ResolvedMcpTool,
    effective_mcp_tool_policy_mode,
    get_mcp_tool_policy,
    mcp_tool_definition_hash,
    resolve_mcp_tools,
)
from app.domain.tools.runtime import tool_snapshot_from_payload
from app.entities.agent_skills import AgentSkillSnapshot
from app.entities.agents import AgentToolCall
from app.entities.defaults import new_id, utc_now
from app.entities.identity.user import User
from app.entities.knowledge import KnowledgeBase
from app.entities.models import RegisteredModel
from app.entities.runs import AgentRun
from app.entities.tools import McpToolPolicy, ToolSnapshot
from app.infra.agents.live_stream import AgentLiveStreamPublisher
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.knowledge import repository as knowledge_repository
from app.infra.db.repositories.tools import repository as tool_repository
from app.infra.db.session import database_now, get_session_factory
from app.infra.observability.errors import classify_error, log_error
from app.infra.observability.logger import get_logger, log_event
from app.infra.observability.system_log import record_system_log
from app.ports.llm import build_chat_model

logger = get_logger(__name__)

RUN_FINISHED = "finished"
RUN_BUSY = "busy"
# Another worker holds a live lease. The holder finishes the run, and recovery
# re-publishes it once that lease expires, so this delivery is redundant.
RUN_LEASED = "leased"
RUN_AWAITING_APPROVAL = "awaiting_approval"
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
            current.get("call_id") == call_id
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


def _arguments_hash(arguments: dict[str, Any]) -> str:
    return hashlib.sha256(
        json.dumps(
            arguments,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
    ).hexdigest()


def _stored_tool_result(call: AgentToolCall) -> AgentToolResult:
    if call.status == "rejected":
        return AgentToolResult(
            content=call.result_content or "Tool call was rejected by the user.",
            summary=call.result_summary or "Tool call rejected.",
            is_error=True,
        )
    return AgentToolResult(
        content=call.result_content,
        summary=call.result_summary,
        output=call.result_output,
        is_error=call.result_is_error,
        evidence_ids=frozenset(call.result_evidence_ids),
    )


def current_mcp_policy_mode(
    access_source: str,
    metadata: dict[str, str],
    policy: McpToolPolicy | None,
    current_definition_hash: str | None = None,
) -> str:
    """Reconcile a durable MCP call with the policy currently in the database."""
    if access_source == "api":
        # API consumers are machine-to-machine: only verified read-only tools
        # are allowed; anything else is disabled.
        snapshot_definition_hash = metadata.get("definition_hash", "")
        if (
            policy is not None
            and policy.mode == "read_only"
            and current_definition_hash == snapshot_definition_hash
            and policy.definition_hash == current_definition_hash
        ):
            return "read_only"
        return "disabled"
    if policy is None:
        return metadata.get("policy_mode", "")
    if policy.mode == "disabled":
        # An explicit disable is authoritative; a drifted definition must
        # not make the tool approvable again.
        return "disabled"
    if policy.definition_hash != metadata.get("definition_hash", ""):
        return "approval_required"
    if (
        current_definition_hash is not None
        and current_definition_hash != metadata.get("definition_hash", "")
    ):
        # The live tool definition drifted from the durable call snapshot;
        # require renewed approval before the call may resume.
        return "approval_required"
    return policy.mode


class DurableToolLedger:
    def __init__(
        self,
        run: AgentRun,
        worker_task_id: str,
        settings: Settings,
        lease_lost: asyncio.Event,
    ) -> None:
        self.run = run
        self.worker_task_id = worker_task_id
        self.settings = settings
        self.lease_lost = lease_lost

    async def before(
        self,
        turn: int,
        call: PendingToolCall,
        metadata: dict[str, str],
        arguments: dict[str, Any],
    ) -> AgentToolResult | None:
        if self.lease_lost.is_set():
            raise AgentToolBusy(call["id"], "Agent run lease was lost.")
        arguments_hash = _arguments_hash(arguments)
        approval_required = (
            metadata["kind"] == "mcp"
            and agent_mcp_requires_approval(
                run_agent_approval_mode(self.run),
                metadata.get("policy_mode", ""),
                model_decides_mcp=model_decides_mcp_approval(self.run),
                model_requires_approval=metadata.get("model_requires_approval") != "false",
            )
        )
        idempotency_key = hashlib.sha256(
            f"{self.run.id}:{turn}:{call['id']}:{arguments_hash}".encode()
        ).hexdigest()
        now = utc_now()
        async with get_session_factory()() as db:
            policy_mode = metadata.get("policy_mode", "")
            if metadata["kind"] == "mcp":
                policy = await get_mcp_tool_policy(
                    db,
                    self.run.workspace_id,
                    metadata.get("server_id", ""),
                    metadata.get("source_tool_name", ""),
                )
                current_definition_hash = None
                if self.run.access_source in {"public", "api"}:
                    resolved_tools = await resolve_mcp_tools(
                        db,
                        self.run.workspace_id,
                        [
                            {
                                "server_id": metadata.get("server_id", ""),
                                "tool_name": metadata.get("source_tool_name", ""),
                            }
                        ],
                        strict=False,
                        application_id=self.run.agent_id,
                    )
                    if resolved_tools:
                        current_definition_hash = mcp_tool_definition_hash(
                            resolved_tools[0].definition
                        )
                policy_mode = current_mcp_policy_mode(
                    self.run.access_source,
                    metadata,
                    policy,
                    current_definition_hash,
                )
                snapshot_definition_hash = metadata.get("definition_hash", "")
                definition_changed = policy_mode != "disabled" and (
                    (
                        policy is not None
                        and policy.definition_hash != snapshot_definition_hash
                    )
                    or (
                        current_definition_hash is not None
                        and current_definition_hash != snapshot_definition_hash
                    )
                )
                approval_required = self.run.access_source != "api" and (
                    definition_changed
                    or agent_mcp_requires_approval(
                        run_agent_approval_mode(self.run),
                        policy_mode,
                        model_decides_mcp=model_decides_mcp_approval(self.run),
                        model_requires_approval=metadata.get("model_requires_approval") != "false",
                    )
                )
            existing = await agent_repository.get_agent_tool_call(
                db,
                self.run.id,
                turn,
                call["id"],
            )
            if existing is None:
                existing = await agent_repository.create_agent_tool_call(
                    db,
                    AgentToolCall(
                        workspace_id=self.run.workspace_id,
                        run_id=self.run.id,
                        turn=turn,
                        call_id=call["id"],
                        tool_name=call["name"],
                        tool_kind=metadata["kind"],
                        server_name=metadata["server_name"],
                        arguments=safe_event_value(
                            arguments,
                            max_string_chars=None,
                            max_list_items=None,
                        ),
                        arguments_hash=arguments_hash,
                        definition_hash=metadata.get("definition_hash", ""),
                        policy_mode=policy_mode,
                        idempotency_key=idempotency_key,
                        status=(
                            "awaiting_approval" if approval_required else "approved"
                        ),
                        approval_required=approval_required,
                    ),
                )
                await db.commit()
            if (
                existing.tool_name != call["name"]
                or existing.arguments_hash != arguments_hash
            ):
                raise AgentToolUncertain(
                    call["id"],
                    "Tool call identity changed while resuming; manual review is required.",
                )
            if existing.definition_hash != metadata.get("definition_hash", ""):
                await agent_repository.block_agent_tool_call(
                    db,
                    existing.id,
                    "MCP tool definition changed after this call was created; start a new run.",
                    now,
                    "MCP tool definition changed.",
                )
                await db.commit()
                blocked = await agent_repository.get_agent_tool_call(
                    db,
                    self.run.id,
                    turn,
                    call["id"],
                )
                if blocked is None:
                    raise AgentToolBusy(call["id"], "Tool call could not be recorded.")
                return _stored_tool_result(blocked)
            if policy_mode == "disabled":
                await agent_repository.block_agent_tool_call(
                    db,
                    existing.id,
                    "MCP tool is disabled by workspace policy.",
                    now,
                    "Tool disabled by workspace policy.",
                )
                await db.commit()
                blocked = await agent_repository.get_agent_tool_call(
                    db,
                    self.run.id,
                    turn,
                    call["id"],
                )
                if blocked is None:
                    raise AgentToolBusy(call["id"], "Tool call could not be recorded.")
                return _stored_tool_result(blocked)
            if (
                approval_required
                and not existing.approval_required
                and existing.approved_by_user_id is None
            ):
                await agent_repository.require_agent_tool_call_approval(
                    db,
                    existing.id,
                    policy_mode,
                    now,
                )
                await db.commit()
                existing = await agent_repository.get_agent_tool_call(
                    db,
                    self.run.id,
                    turn,
                    call["id"],
                )
                if existing is None:
                    raise AgentToolBusy(call["id"], "Tool call state is missing.")
            if existing.status in {"succeeded", "failed", "rejected"}:
                return _stored_tool_result(existing)
            if existing.status == "awaiting_approval":
                raise AgentExecutionPaused(
                    call["id"],
                    "Tool call requires user approval.",
                )
            if existing.status == "uncertain":
                raise AgentToolUncertain(
                    call["id"],
                    existing.last_error or "Tool outcome is uncertain.",
                )
            if existing.status == "running":
                raise AgentToolBusy(call["id"], "Tool call is owned by another worker.")
            claimed = await agent_repository.claim_agent_tool_call(
                db,
                existing.id,
                self.worker_task_id,
                now,
                now + timedelta(seconds=self.settings.agent_executor_lease_seconds),
            )
            await db.commit()
            if not claimed:
                raise AgentToolBusy(call["id"], "Tool call could not be claimed.")
        set_agent_tool_idempotency_key(idempotency_key)
        return None

    async def after(
        self,
        turn: int,
        call: PendingToolCall,
        metadata: dict[str, str],
        arguments: dict[str, Any],
        result: AgentToolResult,
    ) -> None:
        del metadata, arguments
        async with get_session_factory()() as db:
            stored = await agent_repository.get_agent_tool_call(
                db,
                self.run.id,
                turn,
                call["id"],
            )
            if stored is None:
                raise AgentRunnerError("Tool ledger entry is missing.")
            stored.status = (
                "uncertain"
                if result.outcome_uncertain
                else "failed" if result.is_error else "succeeded"
            )
            stored.result_content = result.content
            stored.result_summary = result.summary
            stored.result_output = safe_event_value(result.output)
            stored.result_is_error = result.is_error
            stored.result_evidence_ids = sorted(result.evidence_ids)
            stored.last_error = result.summary if result.is_error else None
            stored.finished_at = utc_now()
            stored.updated_at = stored.finished_at
            saved = await agent_repository.save_agent_tool_call_result(
                db,
                stored.id,
                self.worker_task_id,
                stored,
                full_result=result.full_result,
            )
            await db.commit()
            if not saved:
                raise AgentToolUncertain(
                    call["id"],
                    "Tool result could not be durably recorded; confirm the external state.",
                )
            if result.outcome_uncertain:
                raise AgentToolUncertain(
                    call["id"],
                    "Tool execution may have reached the external system; confirm its state before continuing.",
                )


async def _load_execution_scope(run_id: str) -> ExecutionScope:
    async with get_session_factory()() as db:
        run = await agent_repository.get_agent_run_by_id(db, run_id, include_events=True)
        if run is None or run.status not in AGENT_RUN_RUNNING_STATUSES:
            raise AgentRunnerError("Agent run is not executable.")
        from app.application.runs.lifecycle import require_automation_caller_access

        await require_automation_caller_access(db, run)
        actor = await user_repository.get_user_by_id(db, run.execution_user_id)
        if actor is None or not actor.is_active:
            raise AgentRunnerError("Agent run user is unavailable.")
        context = await build_workspace_context(db, actor, run.workspace_id)
        model = await get_agent_model(
            db,
            run.workspace_id,
            run.model_id,
            user_id=run.execution_user_id if run.access_source == "console" else None,
        )
        try:
            require_model_runtime_snapshot(model, run.model_runtime_snapshot)
        except ValueError as exc:
            raise AgentRunnerError(str(exc)) from exc
        knowledge_bases = await accessible_agent_knowledge_bases(
            db,
            run.workspace_id,
            run.knowledge_base_ids,
            actor,
        )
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
        knowledge_bases = await accessible_agent_knowledge_bases(
            db,
            scope.run.workspace_id,
            scope.run.knowledge_base_ids,
            scope.actor,
        )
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
    scope = await _load_execution_scope(run_id)
    run = scope.run
    from app.infra.execution.profile import require_execution_profile

    if "execution_profile" in run.application_snapshot:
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
        snapshot.approval != "auto"
        or snapshot.effect not in {"pure", "external_read"}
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
    from app.application.agents.runs.memory import _configured_context_window
    from app.application.agents.runs.service import (
        execution_messages,
    )
    from app.domain.agents.runtime.capabilities import CapabilityRegistry
    from app.domain.agents.runtime.context import AgentContextManager
    from app.domain.agents.runtime.extensions import AgentExtension, ExtensionRuntime
    from app.domain.agents.runtime.session import AgentSession
    from app.infra.db.repositories.runs.session_inputs import pending_session_inputs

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

    async def authorize_skill(snapshot):
        from app.application.agent_skills.execution import require_pinned_skill_access

        async with get_session_factory()() as db:
            await require_pinned_skill_access(db, run.workspace_id, snapshot)

    from app.application.agents.runs.history import (
        conversation_references,
        read_conversation_history,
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

    registry = CapabilityRegistry(
        extensions,
        scope.skill_snapshots,
        authorize_skill,
        result_reader=result_reader,
        history_reader=history_reader,
    )
    chat_model = build_chat_model(settings, scope.model)

    async def session_inputs(consumed: list[int]):
        async with get_session_factory()() as db:
            return await pending_session_inputs(db, run.id, consumed)

    async def personal_context(state):
        inputs = (state.get("harness") or {}).get("inputs", [])
        query = inputs[-1]["content"] if inputs else run.goal
        async with get_session_factory()() as db:
            return await memory_context(db, run, query)

    session = AgentSession(
        registry,
        AgentContextManager(
            chat_model, _configured_context_window(scope.model, chat_model)
        ),
        session_inputs,
        reference_source,
        personal_context,
    )
    tools = registry.tools
    base_messages = execution_messages(
        run,
        skill_context=skill_execution_context(scope.skill_snapshots),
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

    if not run.checkpoint:
        memory_timeout = min(60.0, _remaining_run_seconds(run_deadline))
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
        skill_context=skill_execution_context(scope.skill_snapshots),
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
        knowledge_ledger = DurableToolLedger(
            run,
            worker_task_id,
            settings,
            lease_lost,
        )

        async def before_tool_call(turn, call, metadata, arguments):
            if metadata.get("kind") == "knowledge":
                return await knowledge_ledger.before(
                    turn,
                    call,
                    metadata,
                    arguments,
                )
            return await unified_runtime.before(turn, call, metadata, arguments)

        async def after_tool_call(turn, call, metadata, arguments, result):
            if metadata.get("kind") == "knowledge":
                await knowledge_ledger.after(
                    turn,
                    call,
                    metadata,
                    arguments,
                    result,
                )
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
        return await durable_before(turn, call, metadata, arguments)

    async def after_tool_call(turn, call, metadata, arguments, result):
        if metadata.get("policy_mode") == "harness_internal":
            return
        await durable_after(turn, call, metadata, arguments, result)

    live_stream = AgentLiveStreamPublisher(settings, run.id)

    async def record_event(event: dict[str, Any]) -> None:
        event_type = event.get("type")
        if event_type in {
            "answer_delta",
            "answer_reset",
            "reasoning_delta",
            "tool_input_delta",
        }:
            await live_stream.publish({**event, "stream_epoch": worker_task_id})
            return
        if event_type != "process":
            return
        process_event = {
            **event.get("event", {}),
            "stream_epoch": worker_task_id,
            "live_sequence": live_stream.cursor,
        }
        sequence = await _append_event(
            run, {**event, "event": process_event}, worker_task_id=worker_task_id
        )
        _upsert_process_event(process_events, process_event, sequence=sequence)

    async def save_checkpoint(checkpoint: dict[str, Any], phase: str) -> None:
        if lease_lost.is_set():
            raise AgentToolBusy("", "Agent run lease was lost.")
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
        except TimeoutError as exc:
            raise AgentRunnerError("Agent run timed out.") from exc
        suggested_questions: list[str] = []
        model_usage = result.model_usage
        if (
            run.depth == 0
            and run.access_source in {"console", "public"}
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
            finalized = await agent_repository.finalize_agent_run(
                db,
                run.id,
                worker_task_id,
                status=AGENT_RUN_SUCCEEDED_STATUS,
                result=result.content,
                events=_completed_process_events(process_events),
                last_error=None,
                finished_at=utc_now(),
                model_usage=model_usage,
                suggested_questions=suggested_questions,
                grounding_status="skipped",
                grounding_meta={},
                session_input_ids=result.harness.get("input_ids", []),
            )
            if finalized:
                # Persist intent with the successful answer. Beat recovers dispatch.
                current = await agent_repository.get_agent_run_by_id(db, run.id)
                await queue_memory_job(db, current)
            await db.commit()
        if not finalized:
            raise AgentToolBusy("", "Agent run finalization lease was lost.")
        terminal = True
        current = await _current_run(run.id)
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
        async with get_session_factory()() as db:
            await agent_repository.requeue_owned_agent_run(db, run.id, worker_task_id)
            await db.commit()
        return RUN_BUSY
    except (AgentExecutionPaused, AgentToolUncertain) as exc:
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
            finalized = await agent_repository.finalize_agent_run(
                db,
                run.id,
                worker_task_id,
                status=AGENT_RUN_FAILED_STATUS,
                result="",
                events=_completed_process_events(process_events),
                last_error=error,
                finished_at=utc_now(),
                grounding_status="skipped",
                grounding_meta={},
            )
            await db.commit()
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
        finalized = await agent_repository.finalize_agent_run(
            db,
            run_id,
            worker_task_id,
            status=AGENT_RUN_FAILED_STATUS,
            result="",
            events=_completed_process_events(process_events),
            last_error=error,
            finished_at=utc_now(),
            grounding_status="skipped",
            grounding_meta={},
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
        )
        if claimed:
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
            return await run_with_lease(
                _execute_claimed_agent_run(run_id, worker_task_id, settings, lease_lost),
                lease_lost,
            )
        except RunLeaseLost:
            return RUN_LEASED
        except Exception as exc:
            return await _fail_unhandled_claimed_run(
                run_id,
                worker_task_id,
                exc,
            )
    finally:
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
