"""Shared ownership heartbeat for durable Agent and Workflow runs."""

import asyncio
from collections.abc import Coroutine
from datetime import timedelta
from typing import Any, TypeVar

from app.entities.defaults import utc_now
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.session import get_session_factory

MAX_CONSECUTIVE_HEARTBEAT_ERRORS = 3
_Result = TypeVar("_Result")


class RunLeaseLost(Exception):
    """The Run worker no longer owns its lease."""


async def run_with_lease(
    work: Coroutine[Any, Any, _Result], lease_lost: asyncio.Event
) -> _Result:
    operation = asyncio.create_task(work)
    ownership = asyncio.create_task(lease_lost.wait())
    try:
        done, _ = await asyncio.wait(
            {operation, ownership}, return_when=asyncio.FIRST_COMPLETED
        )
        if operation in done:
            return operation.result()
        raise RunLeaseLost
    finally:
        operation.cancel()
        ownership.cancel()
        await asyncio.gather(operation, ownership, return_exceptions=True)


async def maintain_agent_run_lease(
    run_id: str,
    worker_task_id: str,
    settings: Settings,
    lease_lost: asyncio.Event,
) -> None:
    consecutive_errors = 0
    delay: float = settings.agent_executor_heartbeat_seconds
    while True:
        await asyncio.sleep(delay)
        try:
            async with get_session_factory()() as db:
                renewed = await agent_repository.renew_agent_run_lease(
                    db,
                    run_id,
                    worker_task_id,
                    utc_now()
                    + timedelta(seconds=settings.agent_executor_lease_seconds),
                )
                await db.commit()
        except Exception:
            consecutive_errors += 1
            if consecutive_errors >= MAX_CONSECUTIVE_HEARTBEAT_ERRORS:
                lease_lost.set()
                return
            delay = min(1.0, max(0.0, settings.agent_executor_heartbeat_seconds))
            continue
        if not renewed:
            lease_lost.set()
            return
        consecutive_errors = 0
        delay = settings.agent_executor_heartbeat_seconds


__all__ = [
    "RunLeaseLost",
    "maintain_agent_run_lease",
    "run_with_lease",
]
