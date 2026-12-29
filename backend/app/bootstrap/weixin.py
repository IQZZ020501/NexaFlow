"""Own bounded iLink long polls for the lifetime of the API process."""

import asyncio
from contextlib import asynccontextmanager

from app.application.weixin.receiver import StaleChannel, process
from app.infra.db.repositories.tools import weixin
from app.infra.db.session import get_session_factory
from app.infra.observability.logger import get_logger

_logger = get_logger(__name__)


async def _guarded(channel, settings):
    try:
        await process(channel, settings)
    except StaleChannel:
        pass
    except Exception as exc:
        # A failed DB write leaves the previous encrypted checkpoint and a finite lease.
        _logger.error("Weixin channel interrupted (%s).", type(exc).__name__)


async def _run(settings):
    """Bound concurrent long polls per API replica. PostgreSQL leases fence restarts."""
    active = set()
    try:
        while True:
            try:
                if len(active) < 64:
                    async with get_session_factory()() as db:
                        channels = await weixin.claim(db, 64 - len(active))
                        await db.commit()
                    for channel in channels:
                        task = asyncio.create_task(_guarded(channel, settings))
                        active.add(task)
                        task.add_done_callback(active.discard)
            except Exception as exc:
                _logger.error("Weixin listener unavailable (%s).", type(exc).__name__)
                await asyncio.sleep(10)
            await asyncio.sleep(1)
    finally:
        for task in active:
            task.cancel()
        await asyncio.gather(*active, return_exceptions=True)


@asynccontextmanager
async def listen(settings):
    if settings.environment == "test":
        yield
        return
    task = asyncio.create_task(_run(settings))
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
