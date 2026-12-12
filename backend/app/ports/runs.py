"""Stable Run dispatch capability for API, Agent and Workflow producers."""

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.infra.config.settings import Settings


async def enqueue_agent_run(
    run_id: str,
    settings: "Settings",
    *,
    generation: str = "legacy",
) -> bool:
    from app.bootstrap.runs import enqueue_agent_run as dispatch

    return await dispatch(run_id, settings, generation=generation)


async def wake_agent_runs(settings: "Settings") -> bool:
    from app.bootstrap.runs import wake_agent_runs as wake

    return await wake(settings)


__all__ = [
    "enqueue_agent_run",
    "wake_agent_runs",
]
