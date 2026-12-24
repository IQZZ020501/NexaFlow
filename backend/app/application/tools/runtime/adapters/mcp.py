"""Provider adapters behind the unified Tool runtime contract."""

from dataclasses import replace
from typing import Any

from app.application.tools.runtime.adapters._common import _failure
from app.domain.tools.mcp.service import resolved_mcp_server_connection
from app.domain.tools.results import prepare_mcp_result
from app.domain.tools.runtime import TOOL_UNCERTAIN_EFFECTS
from app.entities.tools import McpServer, ToolKind, ToolSnapshot
from app.infra.config.settings import Settings
from app.ports.mcp import McpClientError, McpServerBusy, call_mcp_tool
from app.ports.tools import (
    ToolAdapterBusy,
    ToolInvocationContext,
    ToolRuntimeResult,
)


class McpToolAdapter:
    kind: ToolKind = "mcp"

    def __init__(self, settings: Settings, server: McpServer) -> None:
        self.settings = settings
        self.server = server

    async def invoke(
        self,
        snapshot: ToolSnapshot,
        arguments: dict[str, Any],
        context: ToolInvocationContext,
    ) -> ToolRuntimeResult:
        tool_name = snapshot.execution_spec.get("tool_name")
        if not isinstance(tool_name, str) or not tool_name:
            return _failure("invalid_mcp_tool", "MCP Tool is unavailable.")
        try:
            if snapshot.execution_spec.get("long_task"):
                from app.application.tools.remote_tasks import execute_remote_task

                result = await execute_remote_task(
                    snapshot, arguments, context, self.settings
                )
            else:
                settings = self.settings
                timeout = context.resource_snapshot.get("mcp_timeout_seconds")
                if context.origin == "agent" and timeout is not None:
                    settings = replace(settings, mcp_request_timeout_seconds=timeout)
                result = await call_mcp_tool(
                    await resolved_mcp_server_connection(self.server, self.settings),
                    settings,
                    tool_name,
                    arguments,
                    idempotency_key=context.idempotency_key,
                )
        except McpServerBusy as exc:
            raise ToolAdapterBusy("MCP server host is busy.") from exc
        except McpClientError as exc:
            uncertain = exc.request_sent and snapshot.effect in TOOL_UNCERTAIN_EFFECTS
            message = str(exc)[:1000] or "MCP Tool request failed."
            return ToolRuntimeResult(
                ok=False,
                data=None,
                summary="MCP Tool request failed.",
                error_code=(
                    "tool_deadline_exceeded"
                    if isinstance(exc.__cause__, TimeoutError)
                    and context.origin == "agent"
                    else "mcp_request_failed"
                ),
                error_message=message,
                outcome="uncertain" if uncertain else "confirmed",
                usage={},
            )
        is_error = result.is_error
        data, full_result = prepare_mcp_result(
            result.payload(), context.idempotency_key
        )
        return ToolRuntimeResult(
            ok=not is_error,
            data=data,
            full_result=full_result,
            summary="MCP Tool completed."
            if not is_error
            else "MCP Tool returned an error.",
            error_code="mcp_tool_error" if is_error else None,
            error_message="MCP Tool returned an error." if is_error else None,
            outcome="confirmed",
            usage={},
        )
