"""Compare completed tool rounds without retaining another copy of their data."""

import hashlib
import json
from typing import Any

from app.domain.agents.runtime.tools import AgentToolResult, tool_failed
from app.domain.tools.runtime import TOOL_SAFE_EXTERNAL_EFFECTS

# An identical round, or a short cycle such as search -> read -> search -> read.
MAX_CYCLE = 3


def progress_key(
    name: str,
    arguments: dict[str, Any] | None,
    metadata: dict[str, str],
    result: AgentToolResult,
) -> str | None:
    failed = tool_failed(name, result)
    if arguments is None or metadata.get("policy_mode") in {
        "subagent",
        "question",
        "automation",
    }:
        return None
    # Equal acknowledgements can represent different successful writes. Even
    # a failed shell command can have produced a new version of an artifact.
    output = result.output
    if isinstance(output, dict) and (
        output.get("artifacts") or output.get("artifact_id")
    ):
        return None
    # "pure" in a frozen policy can still change state inside the Run guest.
    if not failed and name in {"bash", "network_bash", "run_skill_script"}:
        return None
    if not failed and not (
        metadata.get("kind") == "knowledge"
        or metadata.get("effect") in TOOL_SAFE_EXTERNAL_EFFECTS
        or metadata.get("policy_mode") in {"read_only", "harness_internal"}
    ):
        return None
    # Knowledge trace IDs vary per request. Compare the retrieved material.
    content: Any = result.content
    if (
        metadata.get("kind") == "knowledge"
        and isinstance(output, dict)
        and isinstance(output.get("hits"), list)
    ):
        content = [
            (hit.get("chunk_id"), hit.get("content"))
            for hit in output["hits"]
            if isinstance(hit, dict)
        ]
    payload = [name, arguments, failed, content, sorted(result.evidence_ids)]
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def record_round(harness: dict[str, Any], keys: list[str | None]) -> None:
    if not keys or None in keys:
        harness.pop("tool_rounds", None)
        return
    # Compare a whole batch once, independent of call IDs, ordering and replay.
    batch = sorted(key for key in keys if key is not None)
    rounds = harness.get("tool_rounds", [])
    harness["tool_rounds"] = [*rounds, batch][-3 * MAX_CYCLE :]


def repeated_rounds(harness: dict[str, Any]) -> int:
    rounds = harness.get("tool_rounds", [])
    repeats = 0
    for size in range(1, min(MAX_CYCLE, len(rounds) // 2) + 1):
        cycle = rounds[-size:]
        if rounds[-2 * size : -size] == cycle:
            if rounds[-3 * size : -2 * size] == cycle:
                return 3
            repeats = 2
    return repeats
