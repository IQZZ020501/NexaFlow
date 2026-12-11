"""Compatibility contracts for frozen Runs and their durable checkpoints.

Versions describe persisted protocols, not application releases. Unversioned
Runs remain readable by the original v1 decoders; unknown versions must never
reach a model or a Tool.
"""

from collections.abc import Mapping
from typing import Any, Literal

RuntimeKind = Literal["agent", "workflow"]
RUNTIME_PROTOCOL_KEY = "runtime_protocol"


def runtime_protocol(kind: RuntimeKind) -> dict[str, str | int]:
    return {
        "runtime_type": "langgraph" if kind == "agent" else "workflow",
        "runtime_version": 1,
        "checkpoint_schema_version": 1,
        "tool_protocol_version": 1,
    }


def require_runtime_compatibility(
    kind: RuntimeKind,
    *,
    snapshot: Mapping[str, Any] | None = None,
    checkpoint: Mapping[str, Any] | None = None,
) -> None:
    expected = runtime_protocol(kind)
    for label, value in (("snapshot", snapshot), ("checkpoint", checkpoint)):
        if value is None:
            continue
        if not isinstance(value, Mapping):
            raise ValueError(f"Run {label} must be an object.")
        if RUNTIME_PROTOCOL_KEY not in value:
            continue
        protocol = value[RUNTIME_PROTOCOL_KEY]
        if not isinstance(protocol, Mapping) or any(
            type(protocol.get(key)) is not type(supported)
            or protocol.get(key) != supported
            for key, supported in expected.items()
        ):
            raise ValueError(f"Run {label} runtime protocol is not supported.")

    # New, versioned Runs may initially contain only queued input/form data.
    # Once execution state exists, a missing envelope is no longer legacy data.
    if snapshot and RUNTIME_PROTOCOL_KEY in snapshot and checkpoint:
        state_keys = (
            {
                "messages",
                "turn",
                "tool_call_count",
                "pending_tool_calls",
                "final_answer",
            }
            if kind == "agent"
            else {"workflow_engine", "workflow_llm"}
        )
        if (
            state_keys.intersection(checkpoint)
            and RUNTIME_PROTOCOL_KEY not in checkpoint
        ):
            raise ValueError("Run checkpoint runtime protocol is missing.")


def versioned_checkpoint(
    kind: RuntimeKind, checkpoint: dict[str, Any]
) -> dict[str, Any]:
    require_runtime_compatibility(kind, checkpoint=checkpoint)
    return {**checkpoint, RUNTIME_PROTOCOL_KEY: runtime_protocol(kind)}
