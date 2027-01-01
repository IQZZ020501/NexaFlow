"""Replaceable model feedback from the actual frozen Run execution limits."""

import re
from datetime import UTC, datetime
from typing import Any

from langchain_core.messages import HumanMessage

from app.domain.agents.runtime.state import AgentState

RUNTIME_STATUS_MARKER = "nexaflow_runtime_status"


def _omitted_exports(event: dict[str, Any]) -> set[str]:
    """Read both inspection and size/count warnings from the shell protocol."""
    output = event.get("output")
    if not isinstance(output, dict) or not isinstance(output.get("warnings"), list):
        return set()
    omitted = set()
    for warning in output["warnings"]:
        if not isinstance(warning, str) or not warning.startswith("Output omitted:"):
            continue
        detail = warning.removeprefix("Output omitted:").lstrip()
        # A path may itself contain ": ". Prefer the supervisor's limit or
        # exception marker before falling back to an older plain diagnostic.
        parts = re.split(
            r" \(limit: |: (?=\w+(?:Error|Exception): |File inspection )", detail, maxsplit=1
        )
        omitted.add(parts[0] if len(parts) == 2 else detail.partition(": ")[0])
    return omitted


def turn_limit(state: AgentState, maximum: int, window: int | None) -> int:
    """A follow-up can use the remaining frozen reserve. Never renew the Run."""
    if window is None:
        return maximum
    harness = state["harness"]
    limit = min(maximum, harness.get("segment_start", 0) + window)
    if "repair_until" in harness:
        return min(maximum, harness["repair_until"])
    if state["turn"] + 1 == limit and limit < maximum:
        # Permit one bounded repair and verification before the final answer.
        if state["finish_reason"] == "length" or any(
            event.get("turn") == state["turn"] and event.get("tool_name") in {"bash", "network_bash"}
            and (event.get("status") == "failed" or _omitted_exports(event))
            for event in state["events"]
        ):
            limit = min(maximum, limit + 2)
            harness["repair_until"] = limit
    return limit


def unfinished_delivery(state: AgentState, *, exhausted: bool) -> str | None:
    """Distinguish a rejected export from an intentional nonzero command."""
    start = state["harness"].get("segment_start", 0)
    guide = False
    failed = False
    earlier_files = False
    omitted: set[str] = set()
    for event in state["events"]:
        name = event.get("tool_name")
        current = event.get("turn", 0) > start
        if name in {"documents_skill", "pdf_skill", "pptx_skill", "spreadsheets_skill"}:
            if current and event.get("status") == "succeeded":
                guide = True
        elif name in {"bash", "network_bash"}:
            output = event.get("output")
            artifacts = output.get("artifacts") if isinstance(output, dict) else None
            if isinstance(artifacts, list) and artifacts:
                earlier_files = True
                for artifact in artifacts:
                    if isinstance(artifact, dict):
                        path = artifact.get("relative_path") or artifact.get("filename")
                        if isinstance(path, str):
                            omitted.discard(path)
                if current:
                    guide = False
            omitted.update(_omitted_exports(event))
            if current:
                failed = event.get("status") == "failed"
    if omitted or (exhausted and guide and failed):
        return "Agent file delivery incomplete." if earlier_files else "Agent file delivery failed."
    return None


def runtime_status(
    turn: int,
    max_turns: int,
    tool_calls: int,
    max_tool_calls: int,
    deadline: datetime | None,
    *,
    retry_truncated: bool = False,
    repeats: int = 0,
) -> HumanMessage:
    tool_turns_left = 0 if repeats >= 3 else max(0, max_turns - turn)
    calls_left = max(0, max_tool_calls - tool_calls)
    seconds = None
    if deadline is not None:
        seconds = max(0, int((deadline - datetime.now(UTC)).total_seconds()))
    text = (
        f"Runtime status: model turn {turn}/{max_turns}; "
        f"tool calls used {tool_calls}/{max_tool_calls}; "
        f"{tool_turns_left} model turns that may call tools remain, including this turn. "
    )
    if retry_truncated:
        text += (
            "The previous response was truncated and discarded. Answer more briefly. "
            "If creating a large file with bash, append small complete chunks to a scratch "
            "file in separate calls, verify it, then copy it into /workspace/outputs/. "
            "Do not repeat previously completed actions. "
        )
    if seconds is not None:
        text += f"Execution deadline in approximately {seconds} seconds. "
    if repeats >= 3:
        text += "Repeated tool calls made no progress. Tools are disabled for this answer. "
    elif not calls_left:
        text += "The tool-call budget is exhausted. Do not call tools. "
    elif not tool_turns_left:
        text += "This is the final model turn (model-turn limit reached). Do not call tools. "
    elif repeats == 2:
        text += "The same tool calls returned unchanged results. Please change approach or finish now. "
    elif (
        tool_turns_left <= min(4, max_turns // 3)
        or calls_left <= min(8, max_tool_calls // 3)
        or (seconds is not None and seconds <= 120)
    ):
        text += (
            "Prioritize completing the requested deliverable and verifying it now; "
            "avoid further optional exploration. Tools are still available within these limits. "
        )
    if not calls_left or not tool_turns_left:
        text += "Answer using the information already available and explain anything that remains incomplete."
    return HumanMessage(content=text, additional_kwargs={RUNTIME_STATUS_MARKER: True})
