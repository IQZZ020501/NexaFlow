"""Own outbound connection pools at the API and worker lifecycle boundary."""

import asyncio
from collections.abc import Callable
from http.cookiejar import CookieJar, DefaultCookiePolicy
from threading import Lock
from typing import Protocol, TypeVar, cast
from weakref import WeakKeyDictionary

import httpx

from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger

logger = get_logger(__name__)


class _AsyncResource(Protocol):
    async def aclose(self) -> None: ...


_Resource = TypeVar("_Resource", bound=_AsyncResource)
_async_resources: WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[str, _AsyncResource]
] = WeakKeyDictionary()
_sync_transports: dict[str, httpx.BaseTransport] = {}
_lock = Lock()


def shared_async_http_resource(name: str, create: Callable[[], _Resource]) -> _Resource:
    loop = asyncio.get_running_loop()
    with _lock:
        resources = _async_resources.setdefault(loop, {})
        if name not in resources:
            resources[name] = create()
        return cast(_Resource, resources[name])


class BorrowedHTTPTransport(httpx.BaseTransport):
    """An SDK may close its client without closing the process-owned pool."""

    def __init__(self, name: str, create: Callable[[], httpx.BaseTransport]) -> None:
        self.name = name
        self.create = create

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        with _lock:
            if self.name not in _sync_transports:
                _sync_transports[self.name] = self.create()
            transport = _sync_transports[self.name]
        return transport.handle_request(request)


class BorrowedAsyncHTTPTransport(httpx.AsyncBaseTransport):
    """Resolve the pool at first use, including clients built off the event loop."""

    def __init__(self, name: str, create: Callable[[], httpx.AsyncBaseTransport]) -> None:
        self.name = name
        self.create = create

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        transport = shared_async_http_resource(self.name, self.create)
        return await transport.handle_async_request(request)


class _RejectCookies(DefaultCookiePolicy):
    def set_ok(self, cookie, request) -> bool:
        return False


def stateless_cookie_jar() -> CookieJar:
    return CookieJar(policy=_RejectCookies())


async def close_http_clients() -> None:
    loop = asyncio.get_running_loop()
    with _lock:
        resources = _async_resources.pop(loop, {})
        transports = dict(_sync_transports)
        _sync_transports.clear()
    results = await asyncio.gather(
        *(resource.aclose() for resource in resources.values()),
        *(asyncio.to_thread(transport.close) for transport in transports.values()),
        return_exceptions=True,
    )
    for result in results:
        if isinstance(result, Exception):
            log_error(logger, "Outbound HTTP cleanup failed.", result)
