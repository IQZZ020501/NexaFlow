import asyncio
import os
import threading
from collections.abc import Coroutine
from concurrent.futures import ThreadPoolExecutor
from typing import Any, TypeVar

from celery.signals import worker_process_shutdown, worker_shutdown

from app.infra.config.settings import Settings
from app.infra.db.session import configure_database
from app.infra.http_clients import close_http_clients
from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger
from app.infra.runtime.event_loop import new_event_loop
from app.infra.security.keyring import initialize_secret_keys

# One task event loop serves every Celery thread of a threads-pool worker, so
# its default executor carries all of their blocking provider calls; the stdlib
# default of cpu_count + 4 would serialize them. Threads start on demand.
TASK_LOOP_EXECUTOR_THREADS = 64

_configured_process_id: int | None = None
# ponytail: global init lock; split by settings only if worker setup becomes dynamic.
_configure_lock = threading.Lock()
_event_loop: asyncio.AbstractEventLoop | None = None
_event_loop_process_id: int | None = None
_event_loop_lock = threading.Lock()
_T = TypeVar("_T")
logger = get_logger(__name__)


def configure_task_worker(settings: Settings) -> None:
    global _configured_process_id

    process_id = os.getpid()
    if _configured_process_id == process_id:
        return
    with _configure_lock:
        if _configured_process_id == process_id:
            return
        configure_database(settings, worker_process=True)
        run_task_async(initialize_secret_keys(settings))
        _configured_process_id = process_id


def _get_task_event_loop() -> asyncio.AbstractEventLoop:
    global _event_loop, _event_loop_process_id

    process_id = os.getpid()
    if (
        _event_loop_process_id == process_id
        and _event_loop is not None
        and _event_loop.is_running()
    ):
        return _event_loop
    with _event_loop_lock:
        if (
            _event_loop_process_id == process_id
            and _event_loop is not None
            and _event_loop.is_running()
        ):
            return _event_loop
        loop = new_event_loop()
        loop.set_default_executor(
            ThreadPoolExecutor(
                max_workers=TASK_LOOP_EXECUTOR_THREADS,
                thread_name_prefix="nexaflow-task-io",
            )
        )
        ready = threading.Event()

        def run_event_loop() -> None:
            asyncio.set_event_loop(loop)
            ready.set()
            loop.run_forever()

        threading.Thread(
            target=run_event_loop,
            name="nexaflow-task-event-loop",
            daemon=True,
        ).start()
        ready.wait()
        _event_loop = loop
        _event_loop_process_id = process_id
        return loop


def run_task_async(coro: Coroutine[Any, Any, _T]) -> _T:
    settled = threading.Event()

    async def run() -> _T:
        try:
            return await coro
        finally:
            settled.set()

    future = asyncio.run_coroutine_threadsafe(run(), _get_task_event_loop())
    try:
        return future.result()
    except BaseException:
        future.cancel()
        settled.wait()
        raise


@worker_shutdown.connect
@worker_process_shutdown.connect
def close_task_http_clients(**kwargs) -> None:
    loop = _event_loop
    if _event_loop_process_id != os.getpid() or loop is None or not loop.is_running():
        return
    future = asyncio.run_coroutine_threadsafe(close_http_clients(), loop)
    try:
        future.result(timeout=5)
    except Exception as exc:
        future.cancel()
        log_error(logger, "Worker outbound connection cleanup failed.", exc)
