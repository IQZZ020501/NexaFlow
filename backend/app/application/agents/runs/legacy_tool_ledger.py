"""Tool invocation compatibility for snapshots predating versioned capabilities."""

import asyncio
import hashlib
import json
from datetime import timedelta
from typing import Any

from app.application.agents.tools.builder import set_agent_tool_idempotency_key
from app.domain.agents.approval import (
    agent_mcp_requires_approval,
    model_decides_mcp_approval,
    run_agent_approval_mode,
)
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    AgentToolUncertain,
    safe_event_value,
)
from app.domain.agents.runtime.state import PendingToolCall
from app.domain.tools.mcp.service import (
    get_mcp_tool_policy,
    mcp_tool_definition_hash,
    resolve_mcp_tools,
)
from app.entities.agents import AgentToolCall
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.entities.tools import McpToolPolicy
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.session import get_session_factory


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
            if metadata.get("policy_mode") == "workspace_image":
                # The read only needs the Run lease. Claim and finish atomically
                # after it returns, so capacity waits leave it replayable.
                return None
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
        del arguments
        async with get_session_factory()() as db:
            stored = await agent_repository.get_agent_tool_call(
                db,
                self.run.id,
                turn,
                call["id"],
            )
            if stored is None:
                raise AgentRunnerError("Tool ledger entry is missing.")
            if metadata.get("policy_mode") == "workspace_image":
                current = await agent_repository.get_agent_run_by_id(
                    db, self.run.id, for_update=True
                )
                now = utc_now()
                if (
                    current is None
                    or current.worker_task_id != self.worker_task_id
                    or not await agent_repository.claim_agent_tool_call(
                        db,
                        stored.id,
                        self.worker_task_id,
                        now,
                        now + timedelta(seconds=self.settings.agent_executor_lease_seconds),
                    )
                ):
                    raise AgentToolBusy(call["id"], "Agent run lease was lost.")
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
