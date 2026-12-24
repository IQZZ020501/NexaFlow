"""Per-run approval preferences for Agent tool execution."""

from typing import Literal, TypeAlias

from app.domain.tools.catalog.visibility import INTERACTIVE_SANDBOX_TOOLS
from app.domain.tools.runtime import TOOL_APPROVAL_EACH_CALL, is_mailbox_tool
from app.entities.runs import AgentRun
from app.entities.tools import ToolSnapshot

AgentApprovalMode: TypeAlias = Literal[
    "always_ask",
    "ask_risky",
    "full_access",
]

DEFAULT_AGENT_APPROVAL_MODE: AgentApprovalMode = "always_ask"
AGENT_APPROVAL_MODES = frozenset({"always_ask", "ask_risky", "full_access"})
AUTOMATION_TOOLS_VERSION = 2


def normalize_agent_approval_mode(value: object) -> AgentApprovalMode:
    if isinstance(value, str) and value in AGENT_APPROVAL_MODES:
        return value  # type: ignore[return-value]
    return DEFAULT_AGENT_APPROVAL_MODE


def is_responses_run(run: AgentRun) -> bool:
    return (
        run.access_source == "api"
        and run.depth == 0
        and not run.parent_run_id
        and bool(run.application_snapshot.get("responses"))
    )


def run_agent_approval_mode(run: AgentRun) -> AgentApprovalMode:
    if run.access_source == "api":
        # Responses can require extra confirmation for otherwise permitted reads.
        # API preflight and the Tool runtime still enforce the machine policy.
        return "always_ask" if is_responses_run(run) else "ask_risky"
    return normalize_agent_approval_mode(run.application_snapshot.get("approval_mode"))


def can_manage_automations(run: AgentRun) -> bool:
    """For both chat surfaces the authenticated consumer owns the schedules."""
    if (
        run.depth != 0
        or run.parent_run_id
        or not run.consumer_id
        or run.application_snapshot.get("interactive_tools", {}).get("automations")
        not in (1, AUTOMATION_TOOLS_VERSION)
    ):
        return False
    if run.access_source == "public":
        # The published Agent executes as its publisher. The requester's
        # account is the consumer, never the publication's execution identity.
        return (
            run.configuration_source == "published"
            and bool(run.agent_publication_version_id)
            and run.requested_by_user_id is None
        )
    return (
        run.access_source == "console"
        and run.configuration_source in {"draft", "published"}
        and run.requested_by_user_id == run.execution_user_id == run.consumer_id
    )


def automation_approval_mode(run: AgentRun) -> AgentApprovalMode:
    """Version 1 runs promised confirmation and have no model decision field."""
    version = run.application_snapshot.get("interactive_tools", {}).get("automations")
    if version != AUTOMATION_TOOLS_VERSION:
        return "always_ask"
    return run_agent_approval_mode(run)


def automation_change_requires_approval(
    run: AgentRun, *, model_requires_approval: bool | None = None
) -> bool:
    mode = automation_approval_mode(run)
    if mode == "full_access":
        return False
    if mode == "ask_risky":
        return model_requires_approval is not False
    return True


def can_use_allowed_network(run: AgentRun) -> bool:
    """Only an interactive top-level Run can use explicit admin allowances."""
    return (
        run.depth == 0
        and run.access_source in {"console", "public"}
        and run_agent_approval_mode(run) == "full_access"
    )


def model_decides_mcp_approval(run: AgentRun) -> bool:
    """Only new interactive Runs delegate individual MCP decisions to the model."""
    return (
        run.access_source in {"console", "public", "automation"}
        and run.application_snapshot.get("mcp_approval_version") == 2
        and run_agent_approval_mode(run) == "ask_risky"
    )


def agent_tool_requires_approval(
    mode: AgentApprovalMode,
    snapshot: ToolSnapshot,
    *,
    model_decides_mcp: bool = False,
    model_requires_approval: bool | None = None,
) -> bool:
    """Apply interactive consent without weakening the frozen Tool policy."""
    if snapshot.execution_spec.get("builtin") in (*INTERACTIVE_SANDBOX_TOOLS, "skill_dependency_install"):
        return True
    if is_mailbox_tool(snapshot) and snapshot.effect != "external_read":
        return True
    if mode == "full_access":
        return False
    if mode == "always_ask":
        return snapshot.kind in {"mcp", "integration"} or snapshot.effect != "pure"
    if snapshot.kind in {"mcp", "integration"} and model_decides_mcp:
        return model_requires_approval is not False
    return snapshot.approval == TOOL_APPROVAL_EACH_CALL


def agent_mcp_requires_approval(
    mode: AgentApprovalMode,
    policy_mode: str,
    *,
    model_decides_mcp: bool = False,
    model_requires_approval: bool | None = None,
) -> bool:
    """Return whether an enabled legacy MCP call needs interactive consent."""
    if mode == "full_access":
        return False
    if mode == "always_ask":
        return policy_mode != "disabled"
    if model_decides_mcp:
        return model_requires_approval is not False
    return policy_mode != "read_only"


__all__ = [
    "AGENT_APPROVAL_MODES",
    "AUTOMATION_TOOLS_VERSION",
    "DEFAULT_AGENT_APPROVAL_MODE",
    "AgentApprovalMode",
    "agent_mcp_requires_approval",
    "agent_tool_requires_approval",
    "automation_approval_mode",
    "automation_change_requires_approval",
    "can_manage_automations",
    "can_use_allowed_network",
    "is_responses_run",
    "model_decides_mcp_approval",
    "normalize_agent_approval_mode",
    "run_agent_approval_mode",
]
