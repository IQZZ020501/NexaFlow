"""Thin Agent bridge for the provider-neutral durable Tool runtime."""

import asyncio
import hashlib
import json
import re
from datetime import UTC, datetime, timedelta
from typing import Any

from app.application.agents.tools.integrations import can_connect
from app.application.tools.runtime.service import (
    ToolInvocationBusy,
    ToolInvocationConflict,
    execute_tool_invocation,
    queue_tool_invocation,
)
from app.domain.agents.approval import (
    agent_tool_requires_approval,
    model_decides_mcp_approval,
    run_agent_approval_mode,
)
from app.domain.agents.models import AGENT_TOOL_UNCERTAIN_ERROR
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    AgentToolUncertain,
)
from app.domain.agents.runtime.callbacks import (
    AgentEventBus,
    AgentEventHandler,
    NexaFlowCallback,
    safe_event_value,
)
from app.domain.agents.runtime.state import PendingToolCall
from app.domain.agents.scheduling import blocks_reminder_substitution
from app.domain.agents.subagents import delegated_mcp_read
from app.domain.tools.runtime import TOOL_INVOCATION_AWAITING_APPROVAL
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.entities.tools import ToolSnapshot
from app.infra.config.settings import Settings
from app.infra.db.session import get_session_factory
from app.ports.tools import (
    ToolInvocationContext,
    ToolRuntimeResult,
)


def agent_tool_invocation_identity(
    run_id: str,
    turn: int,
    call_id: str,
) -> tuple[str, str]:
    invocation_id = f"{turn}:{call_id}"
    if len(invocation_id) > 255:
        raise ValueError("Agent Tool invocation identity is too long.")
    identity = f"agent:{run_id}:{invocation_id}"
    return invocation_id, hashlib.sha256(identity.encode()).hexdigest()


def tool_runtime_result_to_agent_result(result: ToolRuntimeResult) -> AgentToolResult:
    if isinstance(result.data, str):
        content = result.data
    elif result.data is not None:
        content = json.dumps(result.data, ensure_ascii=False)
    else:
        content = result.error_message or result.summary
    return AgentToolResult(
        content=content,
        summary=result.summary,
        output=result.data,
        is_error=not result.ok,
        outcome_uncertain=result.outcome == "uncertain",
    )


def mcp_timeout_message(name: object, *, uncertain: bool) -> str | None:
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", name):
        return None
    message = f"MCP tool {name} timed out."
    return f"{message} {AGENT_TOOL_UNCERTAIN_ERROR}" if uncertain else message


def frozen_agent_image_model_id(run: AgentRun) -> str | None:
    """Return the image model frozen for this run, if the Agent selected one.

    The selection lives in the frozen application configuration, so a retry or
    lease takeover can never switch the image model that was authorized when the
    run was created. ``None`` keeps the workspace fallback: the single active
    image model of the workspace.
    """
    configuration = run.application_snapshot.get("configuration")
    if not isinstance(configuration, dict):
        return None
    image_model_id = configuration.get("image_model_id")
    return (
        image_model_id if isinstance(image_model_id, str) and image_model_id else None
    )


class UnifiedAgentToolRuntime:
    """Executes frozen Agent Tool snapshots through ``ToolInvocation`` only."""

    def __init__(
        self,
        run: AgentRun,
        snapshots: list[ToolSnapshot],
        worker_task_id: str,
        settings: Settings,
        lease_lost: asyncio.Event,
        *,
        on_event: AgentEventHandler | None = None,
    ) -> None:
        self.run = run
        self.snapshots = {snapshot.function_name: snapshot for snapshot in snapshots}
        if len(self.snapshots) != len(snapshots):
            raise ValueError("Agent Tool function names must be unique.")
        self.worker_task_id = worker_task_id
        self.settings = settings
        self.lease_lost = lease_lost
        self.on_event = on_event
        self.image_model_id = frozen_agent_image_model_id(run)

    async def before(
        self,
        turn: int,
        call: PendingToolCall,
        metadata: dict[str, str],
        arguments: dict[str, Any],
    ) -> AgentToolResult | None:
        snapshot = self.snapshots.get(call["name"])
        if snapshot is None:
            return None
        if self.lease_lost.is_set():
            raise AgentToolBusy(call["id"], "Agent run lease was lost.")
        if snapshot.kind == "integration" and blocks_reminder_substitution(
            self.run, snapshot.execution_spec, arguments
        ):
            return AgentToolResult(
                content=(
                    "No external task was created. For scheduled work use create_automation. "
                    "If unavailable or declined, explain that scheduling did not succeed. "
                    "Ask before creating a separate reminder."
                ),
                summary="External scheduling requires an explicit request.",
                is_error=True,
            )

        invocation_id, idempotency_key = agent_tool_invocation_identity(
            self.run.id,
            turn,
            call["id"],
        )
        options = self._mcp_options(snapshot)
        context = ToolInvocationContext(
            workspace_id=self.run.workspace_id,
            origin="agent",
            root_run_id=self.run.root_run_id,
            run_id=self.run.id,
            invocation_id=invocation_id,
            # The publisher still executes the Agent's shared resources. Personal
            # credentials and any approval must belong to the logged-in caller.
            execution_user_id=(
                self.run.consumer_id
                if snapshot.kind == "integration"
                else self.run.execution_user_id
            ),
            access_source=self.run.access_source,
            deadline_at=self._tool_deadline(snapshot, arguments),
            idempotency_key=idempotency_key,
            image_model_id=self.image_model_id,
            resource_snapshot=options,
            approval_required=not options.get("subagent_read") and agent_tool_requires_approval(
                run_agent_approval_mode(self.run),
                snapshot,
                model_decides_mcp=model_decides_mcp_approval(self.run),
                model_requires_approval=metadata.get("model_requires_approval")
                != "false",
            ),
        )
        try:
            async with get_session_factory()() as db:
                invocation = await queue_tool_invocation(
                    db,
                    snapshot,
                    arguments,
                    context,
                )
                await db.commit()
        except ToolInvocationConflict as exc:
            raise AgentToolUncertain(invocation_id, str(exc)) from exc
        except ValueError as exc:
            return AgentToolResult(
                content=f"Tool parameters are invalid. {exc}",
                summary="Invalid tool parameters.",
                is_error=True,
            )

        if invocation.status == TOOL_INVOCATION_AWAITING_APPROVAL:
            if self.run.depth == 1:
                raise AgentRunnerError("Nested Agent Tool approval is not allowed.")
            raise AgentExecutionPaused(
                invocation_id,
                "Tool call requires user approval.",
            )

        async def report_step(result: AgentToolResult | None = None) -> None:
            if self.on_event is not None:
                await self.on_event(
                    {
                        "type": "process",
                        "event": NexaFlowCallback(AgentEventBus()).tool_event(
                            turn=turn,
                            tool_name=call["name"],
                            call_id=call["id"],
                            metadata=metadata,
                            input_value=arguments,
                            result=result,
                        ),
                    }
                )

        async def command_log(tail: str) -> None:
            if self.on_event is not None and not self.lease_lost.is_set():
                await self.on_event({
                    "type": "command_log",
                    "call_id": call["id"],
                    "tail": safe_event_value(tail),
                })

        try:
            result = await execute_tool_invocation(
                invocation.id,
                self.settings,
                f"{self.worker_task_id}:{invocation_id}",
                run_worker_task_id=self.worker_task_id,
                lease_lost=self.lease_lost,
                on_started=report_step if self.on_event is not None else None,
                on_log=command_log if self.on_event and call["name"] in {"bash", "network_bash"} else None,
            )
        except ToolInvocationBusy as exc:
            raise AgentToolBusy(call["id"], str(exc), exc.resource_wait) from exc
        mapped = tool_runtime_result_to_agent_result(result)
        if result.error_code == "tool_deadline_exceeded" and snapshot.kind == "mcp":
            message = mcp_timeout_message(
                snapshot.execution_spec.get("tool_name"), uncertain=mapped.outcome_uncertain
            )
            if message:
                await report_step(
                    AgentToolResult(content=message, summary=message, is_error=True)
                )
                # The ledger already records whether dispatch was uncertain. End
                # this Run without turning a timeout into a replayable tool error.
                raise AgentRunnerError(message)
        if mapped.outcome_uncertain:
            await report_step(
                AgentToolResult(
                    content=AGENT_TOOL_UNCERTAIN_ERROR,
                    summary=AGENT_TOOL_UNCERTAIN_ERROR,
                    is_error=True,
                )
            )
            if self.run.depth == 1:
                raise AgentRunnerError("Nested Agent Tool outcome is uncertain.")
            raise AgentToolUncertain(invocation_id, AGENT_TOOL_UNCERTAIN_ERROR)
        if result.error_code in {"tool_deadline_exceeded", "tool_resource_wait_expired"}:
            await report_step(mapped)
            if result.error_code == "tool_resource_wait_expired":
                raise AgentRunnerError("Waiting for execution resources timed out.")
            raise AgentRunnerError("Tool invocation deadline expired.")
        if (
            snapshot.kind == "integration"
            and result.error_code == "integration_unavailable"
            and can_connect(self.run)
            and snapshot.execution_spec["provider"]
            in self.run.application_snapshot["interactive_tools"]["integrations"]
        ):
            return AgentToolResult(
                content=(
                    f"{mapped.content} Call connect_integration alone for "
                    f"{snapshot.execution_spec['provider']} to request authorization."
                ),
                summary=mapped.summary,
                is_error=True,
            )
        if result.error_code == "approval_required":
            if self.run.depth == 1:
                raise AgentRunnerError("Nested Agent Tool approval is not allowed.")
            raise AgentExecutionPaused(
                invocation_id,
                "Tool call requires user approval.",
            )
        return mapped

    def _mcp_options(self, snapshot: ToolSnapshot) -> dict:
        if snapshot.kind != "mcp" or snapshot.execution_spec.get("long_task"):
            return {}
        calls = self.run.application_snapshot.get("mcp_calls", {})
        options = dict(calls.get(snapshot.version_id, {}))
        if self.run.depth != 1 or not delegated_mcp_read(self.run, snapshot):
            options.pop("subagent_read", None)
        return options

    def _tool_deadline(
        self,
        snapshot: ToolSnapshot | None = None,
        arguments: dict | None = None,
    ) -> datetime:
        # Approval and image generation share a deadline; allow time for a
        # person to approve before the image provider's slower response.
        timeout_seconds = (
            max(self.settings.agent_tool_timeout_seconds, 300)
            if snapshot is not None
            and snapshot.execution_spec.get("builtin") == "image_generation"
            else self.settings.agent_tool_timeout_seconds
        )
        if snapshot is not None and snapshot.execution_spec.get("builtin") in {"shell", "network_bash"}:
            command_timeout = (arguments or {}).get("timeout_seconds", 60)
            if type(command_timeout) is int and 1 <= command_timeout <= 300:
                timeout_seconds = command_timeout + 60
        if snapshot is not None and snapshot.kind == "mcp":
            timeout_seconds = self._mcp_options(snapshot).get(
                "mcp_timeout_seconds", timeout_seconds
            )
        deadline = utc_now() + timedelta(seconds=timeout_seconds)
        run_deadline = getattr(self.run, "execution_deadline_at", None)
        if run_deadline is not None and run_deadline.tzinfo is None:
            run_deadline = run_deadline.replace(tzinfo=UTC)
        if (
            run_deadline is not None
            and snapshot is not None
            and snapshot.execution_spec.get("long_task")
            and snapshot.kind == "mcp"
        ):
            # Polling a durable job uses the already frozen Run budget. Each
            # individual MCP request retains its short transport timeout.
            return run_deadline
        if run_deadline is not None:
            return min(deadline, run_deadline)
        if self.run.depth == 1:
            limits = self.run.application_snapshot.get("runtime_limits")
            if isinstance(limits, dict):
                try:
                    legacy_deadline = datetime.fromisoformat(
                        str(limits.get("deadline_at"))
                    )
                except ValueError:
                    legacy_deadline = None
                if legacy_deadline is not None and legacy_deadline.tzinfo is not None:
                    return min(deadline, legacy_deadline)
        return deadline


__all__ = [
    "UnifiedAgentToolRuntime",
    "agent_tool_invocation_identity",
    "mcp_timeout_message",
    "tool_runtime_result_to_agent_result",
]
