"""Run admission policy and safe waiting-state projection."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any


@dataclass(frozen=True)
class AdmissionLimits:
    run_concurrency: int = 24
    workspace_concurrency: int = 12
    consumer_concurrency: int = 4
    queue_size: int = 1000
    workspace_queue_size: int = 100
    wait_seconds: float = 300
    model_concurrency: int = 16
    model_global_concurrency: int = 24


class RunQueueFull(RuntimeError):
    pass


def waiting_state(value: Any) -> dict[str, Any] | None:
    get = (
        value.get
        if isinstance(value, dict)
        else lambda key, default=None: getattr(value, key, default)
    )
    if get("status") not in {"queued", "queued_v2", "running", "running_v2"}:
        return None
    reason = get("wait_reason")
    if not reason:
        return None
    return {
        "reason": reason,
        "since": get("queued_at"),
        "deadline_at": get("queue_deadline_at"),
    }


def aware(value: datetime) -> datetime:
    from datetime import UTC

    return value.replace(tzinfo=UTC) if value.tzinfo is None else value


def resumed_execution_deadline(
    deadline: datetime, paused_at: datetime, resumed_at: datetime, access_source: str
) -> datetime:
    """Interactive waits preserve the remaining budget. Automations keep wall time."""
    if access_source == "automation":
        return aware(deadline)
    return aware(deadline) + (resumed_at - aware(paused_at))
