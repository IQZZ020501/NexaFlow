import asyncio
import sys
from collections.abc import Coroutine
from typing import Any, TypeVar

_T = TypeVar("_T")


def new_event_loop() -> asyncio.AbstractEventLoop:
    """Async psycopg cannot use the default Windows ProactorEventLoop."""
    if sys.platform == "win32":
        return asyncio.SelectorEventLoop()
    return asyncio.new_event_loop()


def run_async(coro: Coroutine[Any, Any, _T]) -> _T:
    """Run a database CLI with an explicit loop factory, including on Python 3.11."""
    with asyncio.Runner(loop_factory=new_event_loop) as runner:
        return runner.run(coro)
