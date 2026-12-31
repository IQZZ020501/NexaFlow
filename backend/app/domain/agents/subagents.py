"""Frozen, isolated tasks delegated by an interactive Agent."""

import json

from app.domain.agents.approval import (
    agent_tool_requires_approval,
    model_decides_mcp_approval,
    run_agent_approval_mode,
)
from app.domain.agents.model_settings import agent_model_parameters
from app.domain.agents.models import (
    AGENT_RUN_UNIFIED_QUEUED_STATUS,
    agent_run_display_status,
)
from app.domain.applications.admission import aware
from app.domain.tools.mcp.agent_calls import eligible_for_delegation
from app.domain.tools.runtime import (
    tool_access_source_allowed,
    tool_snapshot_from_payload,
)
from app.entities.agents import AgentToolCall
from app.entities.defaults import new_id
from app.entities.runs import AgentRun
from app.entities.tools import ToolSnapshot
from app.schemas.agents.subagents import SpawnAgent

MAX_SUBAGENTS = 4
MAX_PARALLEL_SUBAGENTS = 2
MAX_RESULT_CHARS = 4000
SUBAGENT_VERSION = 2
SUBAGENT_TOOLS = frozenset(
    {"spawn_agent", "wait_agent", "send_message", "followup_task"}
)


def supports_subagent_messages(run: AgentRun) -> bool:
    return (
        run.application_snapshot.get("interactive_tools", {}).get("subagents")
        == SUBAGENT_VERSION
    )


def can_delegate(run: AgentRun) -> bool:
    if (
        run.application_snapshot.get("interactive_tools", {}).get("subagents")
        not in (1, SUBAGENT_VERSION)
        or run.depth != 0
        or run.root_run_id != run.id
        or run.parent_run_id is not None
        or not run.consumer_id
    ):
        return False
    if run.access_source == "public":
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


def delegated_mcp_read(run: AgentRun, tool: ToolSnapshot) -> bool:
    """Only a full-access chat can pass the owner's version-specific grant."""
    options = run.application_snapshot.get("mcp_calls", {}).get(tool.version_id, {})
    return (
        options.get("subagent_read") is True
        and eligible_for_delegation(tool)
        and tool_access_source_allowed(tool.allowed_access_sources, run.access_source)
        and (
            (can_delegate(run) and run_agent_approval_mode(run) == "full_access")
            or (run.depth == 1 and bool(run.application_snapshot.get("subagent")))
        )
    )


def delegated_read_tools(parent: AgentRun) -> list[dict]:
    allowed = []
    for payload in parent.tool_snapshots:
        tool = tool_snapshot_from_payload(payload)
        if delegated_mcp_read(parent, tool) or (
            (
                tool.kind == "mcp"
                or (
                    tool.kind == "builtin"
                    and tool.execution_spec.get("builtin") == "web_search"
                )
            )
            and tool.approval == "auto"
            and tool.effect in {"pure", "external_read"}
            and tool_access_source_allowed(
                tool.allowed_access_sources, parent.access_source
            )
            and not agent_tool_requires_approval(
                run_agent_approval_mode(parent),
                tool,
                model_decides_mcp=model_decides_mcp_approval(parent),
            )
        ):
            allowed.append(payload)
    return allowed


def delegated_goal(request: SpawnAgent) -> str:
    return json.dumps(request.model_dump(exclude_defaults=True), ensure_ascii=False)


def delegated_run(
    parent: AgentRun, call: AgentToolCall, request: SpawnAgent
) -> AgentRun:
    if not can_delegate(parent) or not parent.execution_deadline_at:
        raise ValueError("Delegation requires a running top-level chat.")
    deadline = aware(parent.execution_deadline_at)
    turns = min(8, parent.max_turns)
    calls = min(12, parent.max_tool_calls)
    limits = {
        "max_turns": turns,
        "max_tool_calls": calls,
        "max_knowledge_calls": min(calls, parent.max_knowledge_calls),
        "max_knowledge_rounds": min(turns, parent.max_knowledge_rounds),
        "max_model_tokens": parent.max_model_tokens,
    }
    tools = delegated_read_tools(parent)
    calls_by_version = parent.application_snapshot.get("mcp_calls", {})
    mcp_calls = {
        tool["version_id"]: calls_by_version[tool["version_id"]]
        for tool in tools
        if tool["kind"] == "mcp" and tool["version_id"] in calls_by_version
    }
    # Build an allowlist from the parent's immutable snapshot. Never copy its
    # checkpoint, files, personal integrations, interactive grants or sandbox.
    model = parent.application_snapshot.get("subagent_model")
    parameters = {} if model else agent_model_parameters(parent.application_snapshot)
    return AgentRun(
        workspace_id=parent.workspace_id,
        agent_id=parent.agent_id,
        requested_by_user_id=parent.requested_by_user_id,
        execution_user_id=parent.execution_user_id,
        access_source=parent.access_source,
        consumer_id=parent.consumer_id,
        root_run_id=parent.id,
        parent_run_id=parent.id,
        parent_node_id=call.id,
        depth=1,
        goal=delegated_goal(request),
        instructions=parent.instructions,
        knowledge_base_ids=parent.knowledge_base_ids,
        knowledge_resource_snapshot=parent.knowledge_resource_snapshot,
        snapshot_schema_version=parent.snapshot_schema_version,
        configuration_source=parent.configuration_source,
        agent_publication_version_id=parent.agent_publication_version_id,
        application_snapshot_hash=parent.application_snapshot_hash,
        application_snapshot={
            "schema_version": parent.snapshot_schema_version,
            "runtime_protocol": parent.application_snapshot["runtime_protocol"],
            "approval_mode": "ask_risky",
            **({"knowledge_scope": parent.application_snapshot["knowledge_scope"]}
               if "knowledge_scope" in parent.application_snapshot else {}),
            **(
                {"configuration": {"interaction_config": parameters}}
                if parameters
                else {}
            ),
            **({"mcp_calls": mcp_calls} if mcp_calls else {}),
            "runtime_limits": {"deadline_at": deadline.isoformat(), **limits},
            "subagent": {
                "version": parent.application_snapshot["interactive_tools"][
                    "subagents"
                ],
                "role": request.role,
                "turn": call.turn,
                "call_id": call.call_id,
            },
        },
        tool_snapshots=tools,
        model_id=model["id"] if model else parent.model_id,
        model_name=model["name"] if model else parent.model_name,
        model_runtime_snapshot=model["snapshot"]
        if model
        else parent.model_runtime_snapshot,
        max_runtime_seconds=parent.max_runtime_seconds,
        execution_deadline_at=deadline,
        status=AGENT_RUN_UNIFIED_QUEUED_STATUS,
        trace_id=new_id(),
        max_turns=turns,
        max_tool_calls=calls,
        max_knowledge_calls=limits["max_knowledge_calls"],
        max_knowledge_rounds=limits["max_knowledge_rounds"],
        max_model_tokens=parent.max_model_tokens,
    )


def child_result(child: AgentRun, *, limit: int = MAX_RESULT_CHARS) -> dict:
    item = {
        "agent_id": child.id,
        "role": child.application_snapshot["subagent"]["role"],
        "status": agent_run_display_status(child.status),
    }
    if child.status == "succeeded":
        return _limit_report({**item, "result": child.result}, limit)
    return item


def _limit_report(report: dict, limit: int) -> dict:
    text = report.get("result", "")
    if len(text) <= limit:
        return report
    # Do not leave an incomplete citation target for the parent to copy.
    prefix = text[:limit]
    link = prefix.rfind("]")
    if link >= 0 and text.startswith("](#nexaflow-source-", link) and ")" not in prefix[link:]:
        prefix = prefix[:link + 1]
    return {**report, "result": prefix, "truncated": True}


def share_report_budget(reports: list[dict]) -> list[dict]:
    """Spend short reports' unused space on longer findings, preserving order."""
    bounded = list(reports)
    remaining = MAX_RESULT_CHARS
    by_length = sorted(range(len(reports)), key=lambda i: len(reports[i].get("result", "")))
    for count, index in enumerate(by_length):
        bounded[index] = _limit_report(reports[index], remaining // (len(reports) - count))
        remaining -= len(bounded[index].get("result", ""))
    return bounded


def fit_delegated_results(content: str, available: int) -> str:
    """Keep every outcome and budget for JSON escaping as well as prose."""
    if len(content) <= available:
        return content
    reports = json.loads(content)

    def encode(limit: int) -> str:
        return json.dumps(
            [_limit_report(report, limit) for report in reports],
            ensure_ascii=False, separators=(",", ":"),
        )

    # Leave evidence for normal context compaction even if space runs out.
    low, high = 160, max((len(item.get("result", "")) for item in reports), default=0)
    best = encode(low)
    while low < high:
        middle = (low + high + 1) // 2
        candidate = encode(middle)
        if len(candidate) <= available:
            low, best = middle, candidate
        else:
            high = middle - 1
    return best


def progress_event(child: AgentRun) -> dict:
    """Project only call labels and outcomes. No nested arguments or reasoning."""
    meta = child.application_snapshot["subagent"]
    output = child_result(child)
    output["tools"] = [
        {
            "name": str(event["tool_name"])[:120],
            "label": str(event.get("tool_label") or "")[:120],
            "status": event["status"],
        }
        for event in child.events
        if event.get("type") == "tool"
        and event.get("tool_name")
        and event.get("summary") != "agent.preparing_tool_call"
    ][:12]
    status = output["status"]
    return {
        "type": "process",
        "event": {
            "type": "tool",
            "tool_name": "spawn_agent",
            "tool_kind": "builtin",
            "turn": meta["turn"],
            "call_id": meta["call_id"],
            "summary": "agent.subagent",
            "status": "failed"
            if status in {"failed", "cancelled"}
            else "succeeded"
            if status == "succeeded"
            else "running",
            "input": {},
            "output": output,
        },
    }
