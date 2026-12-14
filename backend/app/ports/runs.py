"""Stable Run dispatch capability for API, Agent and Workflow producers."""

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.entities.runs import AgentRun
    from app.infra.config.settings import Settings


async def dispatch_automation_tool(
    db: "AsyncSession",
    run: "AgentRun",
    name: str,
    arguments: dict[str, Any],
    settings: "Settings",
    *,
    preview: bool,
) -> dict[str, Any]:
    """Run the automation use case inside the caller's invocation transaction."""
    from app.bootstrap.runs import dispatch_automation_tool as dispatch

    return await dispatch(db, run, name, arguments, settings, preview=preview)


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
    "dispatch_automation_tool",
    "enqueue_agent_run",
    "wake_agent_runs",
]
