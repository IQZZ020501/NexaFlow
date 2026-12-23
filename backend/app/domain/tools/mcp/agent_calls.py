"""Owner choices for ordinary Agent calls, independent of MCP tool definitions."""

from app.entities.tools import McpServer, ToolSnapshot


def default_timeout(tool_name: str) -> int | None:
    # A research report can take minutes even on a healthy synchronous endpoint.
    return 180 if tool_name == "tavily_research" else None


def eligible_for_delegation(tool: ToolSnapshot) -> bool:
    hints = tool.execution_spec.get("annotations") or {}
    return (
        tool.kind == "mcp"
        and not tool.execution_spec.get("long_task")
        and tool.approval == "each_call"
        and tool.effect == "unknown"
        and hints.get("readOnlyHint") is True
        and hints.get("destructiveHint") is False
    )


def agent_call_options(server: McpServer, tool: ToolSnapshot) -> dict:
    """Pin the owner decision to the exact version and policy under review."""
    if tool.kind != "mcp" or tool.execution_spec.get("long_task"):
        return {}
    saved = server.agent_call_settings.get(tool.version_id, {})
    options = {}
    timeout = saved.get("timeout_seconds") or default_timeout(
        tool.execution_spec.get("tool_name", "")
    )
    if timeout:
        options["mcp_timeout_seconds"] = timeout
    if (
        eligible_for_delegation(tool)
        and saved.get("subagent_policy_revision") == tool.policy_revision
    ):
        options["subagent_read"] = True
    return options
