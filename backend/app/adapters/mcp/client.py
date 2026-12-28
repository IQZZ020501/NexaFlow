import asyncio
import hashlib
import ipaddress
import json
import logging
import socket
import time
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from functools import partial
from typing import Any
from urllib.parse import urlparse

import httpcore2
import httpx2
from mcp import Client
from mcp.client.sse import sse_client
from mcp.client.streamable_http import streamable_http_client

from app.adapters.mcp.sessions import SessionKey, session_pool
from app.infra.config.settings import Settings
from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger, log_event
from app.ports.execution import execution_scope
from app.ports.mcp import (
    MAX_MCP_RESULT_BYTES,
    MAX_MCP_STORED_RESULT_BYTES,
    MAX_MCP_TOOL_PAGES,
    McpCallResult,
    McpClientError,
    McpConnection,
    McpDiscovery,
    McpServerBusy,
    normalize_mcp_url,
)

logger = get_logger(__name__)

MAX_MCP_TOOLS = 64
MAX_MCP_TOOL_DESCRIPTION_CHARS = 1_000
MAX_MCP_TOOL_SCHEMA_CHARS = 20_000


@dataclass(frozen=True)
class McpResolvedDestination:
    hostname: str
    port: int
    addresses: tuple[str, ...]


class _PinnedNetworkBackend(httpcore2.AsyncNetworkBackend):
    def __init__(self, destination: McpResolvedDestination) -> None:
        self.destination = destination
        self._backend = httpcore2.AnyIOBackend()

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options=None,
    ):
        if host.lower() != self.destination.hostname or port != self.destination.port:
            raise httpcore2.ConnectError("MCP request destination changed.")

        last_error: Exception | None = None
        for address in self.destination.addresses:
            try:
                return await self._backend.connect_tcp(
                    address,
                    port,
                    timeout=timeout,
                    local_address=local_address,
                    socket_options=socket_options,
                )
            except (httpcore2.ConnectError, httpcore2.ConnectTimeout) as exc:
                last_error = exc
        if last_error is None:
            raise httpcore2.ConnectError("MCP destination has no addresses.")
        raise last_error

    async def connect_unix_socket(
        self,
        path: str,
        timeout: float | None = None,
        socket_options=None,
    ):
        raise httpcore2.ConnectError("MCP Unix sockets are not allowed.")

    async def sleep(self, seconds: float) -> None:
        await self._backend.sleep(seconds)


def _pinned_http_transport(
    destination: McpResolvedDestination,
) -> httpx2.AsyncHTTPTransport:
    transport = httpx2.AsyncHTTPTransport(trust_env=False)
    # httpx2 has no public resolver hook; its pool accepts the backend
    # internally and is covered by the pinned-connection regression test.
    transport._pool._network_backend = _PinnedNetworkBackend(destination)
    return transport


class _PublicNetworkBackend(httpcore2.AnyIOBackend):
    async def connect_tcp(
        self, host, port, timeout=None, local_address=None, socket_options=None
    ):
        try:
            destination = await _resolve_destination(host, port)
        except McpClientError as exc:
            raise httpcore2.ConnectError("Public destination could not be resolved.") from exc
        return await _PinnedNetworkBackend(destination).connect_tcp(
            host, port, timeout, local_address, socket_options
        )

    async def connect_unix_socket(self, *args, **kwargs):
        raise httpcore2.ConnectError("Unix sockets are not allowed.")


def public_http_transport() -> httpx2.AsyncHTTPTransport:
    transport = httpx2.AsyncHTTPTransport(trust_env=False)
    transport._pool._network_backend = _PublicNetworkBackend()
    return transport


def is_private_address(value: str) -> bool:
    address = ipaddress.ip_address(value.split("%", 1)[0])
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped is not None:
        address = address.ipv4_mapped
    return (
        not address.is_global
        or address.is_private
        or address.is_loopback
        or address.is_link_local
        or address.is_multicast
        or address.is_reserved
        or address.is_unspecified
    )


async def validate_mcp_destination(
    url: str,
    allow_private_networks: bool,
) -> McpResolvedDestination | None:
    if allow_private_networks:
        return None
    parsed = urlparse(url)
    hostname = parsed.hostname
    if hostname is None:
        raise McpClientError("Invalid MCP server URL.")
    return await _resolve_destination(
        hostname, parsed.port or (80 if parsed.scheme == "http" else 443)
    )


async def _resolve_destination(hostname: str, port: int) -> McpResolvedDestination:
    try:
        addresses = await asyncio.to_thread(
            socket.getaddrinfo,
            hostname,
            port,
            type=socket.SOCK_STREAM,
        )
    except OSError as exc:
        raise McpClientError("MCP server hostname could not be resolved.") from exc
    resolved = tuple(dict.fromkeys(item[4][0] for item in addresses))
    if not resolved or any(is_private_address(address) for address in resolved):
        raise McpClientError("Private MCP server addresses are not allowed.")
    return McpResolvedDestination(
        hostname=hostname.encode("idna").decode("ascii").lower(),
        port=port,
        addresses=resolved,
    )


class _OAuthTransport(httpx2.AsyncBaseTransport):
    def __init__(self, transport, refresh_token):
        self.transport = transport
        self.refresh_token = refresh_token
        self.replaced_tokens: tuple[str, str] | None = None

    async def aclose(self) -> None:
        await self.transport.aclose()

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        authorization = request.headers.get("Authorization", "")
        if self.replaced_tokens and authorization == self.replaced_tokens[0]:
            authorization = self.replaced_tokens[1]
            request.headers["Authorization"] = authorization
        response = await self.transport.handle_async_request(request)
        if response.status_code != 401 or not authorization.startswith("Bearer "):
            return response
        await response.aclose()
        fresh = await self.refresh_token(authorization.removeprefix("Bearer "))
        refreshed = f"Bearer {fresh}"
        original = self.replaced_tokens[0] if self.replaced_tokens else authorization
        self.replaced_tokens = (original, refreshed)
        request.headers["Authorization"] = refreshed
        return await self.transport.handle_async_request(request)


@asynccontextmanager
async def _hardened_http_client_factory(
    *,
    headers: dict[str, Any] | None = None,
    auth: httpx2.Auth | None = None,
    timeout: httpx2.Timeout | None = None,
    destination: McpResolvedDestination | None = None,
    refresh_token=None,
) -> AsyncIterator[httpx2.AsyncClient]:
    transport = _pinned_http_transport(destination) if destination is not None else None
    if refresh_token is not None:
        transport = _OAuthTransport(
            transport or httpx2.AsyncHTTPTransport(trust_env=False), refresh_token
        )
    async with httpx2.AsyncClient(
        headers=headers,
        auth=auth,
        timeout=timeout,
        transport=transport,
        follow_redirects=False,
        trust_env=False,
    ) as client:
        yield client


def _exception_leaves(exc: BaseException) -> list[BaseException]:
    if isinstance(exc, BaseExceptionGroup):
        leaves: list[BaseException] = []
        for child in exc.exceptions:
            leaves.extend(_exception_leaves(child))
        return leaves
    return [exc]


def _extract_mcp_error(exc: BaseException) -> McpClientError | None:
    leaves = _exception_leaves(exc)
    for leaf in leaves:
        if isinstance(leaf, McpServerBusy):
            return leaf
    for leaf in leaves:
        if isinstance(leaf, McpClientError):
            return leaf
    return None


def _is_pre_send_connect_error(exc: BaseException) -> bool:
    leaves = _exception_leaves(exc)
    if not leaves:
        return False
    for leaf in leaves:
        current: BaseException | None = leaf
        matched = False
        while current is not None:
            if isinstance(
                current,
                (
                    httpx2.ConnectError,
                    httpx2.ConnectTimeout,
                    httpcore2.ConnectError,
                    httpcore2.ConnectTimeout,
                ),
            ):
                matched = True
                break
            current = current.__cause__
        if not matched:
            return False
    return True


@asynccontextmanager
async def _open_remote_client(
    connection: McpConnection,
    settings: Settings,
    timeout_seconds: float,
) -> AsyncIterator[Client]:
    """Connect and initialize within ``timeout_seconds``; no tool call is sent."""
    async with AsyncExitStack() as stack:
        try:
            async with asyncio.timeout(timeout_seconds):
                if connection.url is None:
                    raise McpClientError("MCP server URL is required.")
                normalized_url = normalize_mcp_url(
                    connection.url,
                    preserve_trailing_slash=connection.transport == "sse",
                )
                destination = await validate_mcp_destination(
                    normalized_url,
                    settings.mcp_allow_private_networks
                    and connection.network_policy == "deployment",
                )
                headers = (
                    {"Authorization": f"Bearer {connection.bearer_token}"}
                    if connection.bearer_token
                    else {}
                )
                if connection.transport == "streamable_http":
                    http_client = await stack.enter_async_context(
                        _hardened_http_client_factory(
                            headers=headers,
                            timeout=timeout_seconds,
                            destination=destination,
                            refresh_token=connection.refresh_token,
                        )
                    )
                    transport = streamable_http_client(
                        normalized_url,
                        http_client=http_client,
                    )
                else:
                    transport = sse_client(
                        normalized_url,
                        headers=headers,
                        timeout=timeout_seconds,
                        sse_read_timeout=timeout_seconds,
                        httpx_client_factory=partial(
                            _hardened_http_client_factory,
                            destination=destination,
                            refresh_token=connection.refresh_token,
                        ),
                    )
                client = await stack.enter_async_context(
                    Client(
                        transport,
                        read_timeout_seconds=timeout_seconds,
                        cache=None,
                    )
                )
        except McpClientError as exc:
            exc.request_sent = False
            raise
        except Exception as exc:
            nested = _extract_mcp_error(exc)
            if nested is not None:
                nested.request_sent = False
                raise nested from exc
            log_error(
                logger,
                "MCP server connection failed.",
                exc,
                transport=connection.transport,
                target=connection.url or "",
            )
            raise McpClientError(
                "MCP server request failed.", request_sent=False
            ) from exc
        yield client


@asynccontextmanager
async def mcp_client(
    connection: McpConnection,
    settings: Settings,
    timeout_seconds: float,
) -> AsyncIterator[Client]:
    target = connection.url or ""
    entered = False
    try:
        async with asyncio.timeout(timeout_seconds):
            if connection.transport in {"streamable_http", "sse"}:
                async with _open_remote_client(
                    connection, settings, timeout_seconds
                ) as client:
                    entered = True
                    yield client
            else:
                raise McpClientError(
                    "Unsupported MCP transport.", request_sent=False
                )
    except McpClientError as exc:
        if not entered:
            exc.request_sent = False
        raise
    except Exception as exc:
        nested = _extract_mcp_error(exc)
        if nested is not None:
            if not entered:
                nested.request_sent = False
            raise nested from exc
        log_error(
            logger,
            "MCP server request failed.",
            exc,
            transport=connection.transport,
            target=target,
        )
        request_sent = entered and not _is_pre_send_connect_error(exc)
        raise McpClientError(
            "MCP server request failed.", request_sent=request_sent
        ) from exc


async def discover_mcp_tools(
    connection: McpConnection,
    settings: Settings,
) -> McpDiscovery:
    try:
        return await _discover_mcp_tools(connection, settings)
    except McpClientError as exc:
        cause = exc.__cause__
        if cause is None or str(exc) != "MCP server request failed.":
            raise
        # Only classify transport evidence. Protocol messages may contain remote text.
        leaves = _exception_leaves(cause)
        timeouts = (TimeoutError, httpx2.TimeoutException, httpcore2.TimeoutException)
        if all(isinstance(leaf, timeouts) for leaf in leaves):
            detail = "MCP server request timed out."
        elif _is_pre_send_connect_error(cause):
            detail = "MCP server connection failed."
        elif len(leaves) == 1 and isinstance(leaves[0], httpx2.HTTPStatusError):
            match leaves[0].response.status_code:
                case 401:
                    detail = "MCP server authentication failed (HTTP 401)."
                case 403:
                    detail = "MCP server access denied (HTTP 403)."
                case _:
                    raise
        else:
            raise
        raise McpClientError(detail, request_sent=exc.request_sent) from exc


async def _discover_mcp_tools(
    connection: McpConnection,
    settings: Settings,
) -> McpDiscovery:
    discovered: list[dict[str, Any]] = []
    names: set[str] = set()
    async with mcp_client(
        connection,
        settings,
        settings.mcp_request_timeout_seconds,
    ) as client:
        cursor: str | None = None
        for _ in range(MAX_MCP_TOOL_PAGES):
            result = await client.list_tools(cursor=cursor, cache_mode="reload")
            for tool in result.tools:
                if tool.name in names:
                    continue
                if not tool.name or len(tool.name) > 255:
                    raise McpClientError("MCP server returned an invalid tool name.")
                if len(discovered) >= MAX_MCP_TOOLS:
                    raise McpClientError("MCP server exposes too many tools.")
                input_schema = tool.input_schema
                if (
                    not isinstance(input_schema, dict)
                    or input_schema.get("type") != "object"
                ):
                    raise McpClientError("MCP server returned an invalid tool schema.")
                try:
                    schema_size = len(json.dumps(input_schema, ensure_ascii=False))
                except (TypeError, ValueError) as exc:
                    raise McpClientError(
                        "MCP server returned an invalid tool schema."
                    ) from exc
                if schema_size > MAX_MCP_TOOL_SCHEMA_CHARS:
                    raise McpClientError("MCP tool schema is too large.")
                names.add(tool.name)
                discovered.append(
                    {
                        "name": tool.name,
                        "description": (tool.description or "")[
                            :MAX_MCP_TOOL_DESCRIPTION_CHARS
                        ],
                        "input_schema": input_schema,
                        "annotations": (
                            tool.annotations.model_dump(
                                mode="json",
                                by_alias=True,
                                exclude_none=True,
                            )
                            if getattr(tool, "annotations", None) is not None
                            else None
                        ),
                    }
                )
            cursor = result.next_cursor
            if cursor is None:
                break
        else:
            raise McpClientError("MCP server returned too many tool pages.")
    log_event(
        logger,
        logging.INFO,
        "MCP tool discovery completed.",
        tool_count=len(discovered),
        transport=connection.transport,
    )
    return McpDiscovery(tools=discovered)


async def call_mcp_tool(
    connection: McpConnection,
    settings: Settings,
    tool_name: str,
    arguments: dict[str, Any],
    idempotency_key: str | None = None,
) -> McpCallResult:
    started_at = time.perf_counter()
    timeout_seconds = settings.mcp_request_timeout_seconds
    meta = {"nexaflow/idempotencyKey": idempotency_key} if idempotency_key else None

    async def invoke(client) -> Any:
        return await client.call_tool(
            tool_name,
            arguments,
            read_timeout_seconds=timeout_seconds,
            meta=meta,
        )

    scope = execution_scope.get()
    if (
        connection.transport == "streamable_http"
        and scope is not None
        and scope.run_id
    ):
        result = await _call_in_run_session(
            connection, settings, scope.run_id, invoke
        )
    else:
        async with mcp_client(connection, settings, timeout_seconds) as client:
            result = await invoke(client)

    call_result = _bounded_call_result(
        McpCallResult(
            structured_content=result.structured_content,
            content=[
                item.model_dump(mode="json", by_alias=True, exclude_none=True)
                for item in result.content
            ],
            is_error=bool(result.is_error),
            meta=getattr(result, "meta", None),
        )
    )
    log_event(
        logger,
        logging.INFO,
        "MCP tool call completed.",
        tool_name=tool_name,
        is_error=bool(result.is_error),
        duration_ms=round((time.perf_counter() - started_at) * 1000),
    )
    return call_result


async def _call_in_run_session(connection, settings, run_id, invoke) -> Any:
    """Reuse sessions only for calls with the same transport timeout."""
    if connection.url is None:
        raise McpClientError("MCP server URL is required.", request_sent=False)
    timeout_seconds = settings.mcp_request_timeout_seconds
    key = SessionKey(
        run_id=run_id,
        url=connection.url,
        credential=hashlib.sha256(
            (connection.bearer_token or "").encode()
        ).hexdigest(),
        network_policy=connection.network_policy,
        workspace_id=connection.workspace_id,
        timeout_seconds=timeout_seconds,
    )

    async def bounded(client) -> Any:
        async with asyncio.timeout(timeout_seconds):
            return await invoke(client)

    try:
        return await session_pool().call(
            key,
            partial(_open_remote_client, connection, settings, timeout_seconds),
            bounded,
        )
    except McpClientError:
        raise
    except Exception as exc:
        nested = _extract_mcp_error(exc)
        if nested is not None:
            raise nested from exc
        log_error(
            logger,
            "MCP server request failed.",
            exc,
            transport=connection.transport,
            target=connection.url or "",
        )
        raise McpClientError(
            "MCP server request failed.",
            request_sent=not _is_pre_send_connect_error(exc),
        ) from exc


def _bounded_call_result(result: McpCallResult) -> McpCallResult:
    """Preserve results for durable storage, with a hard transport safety cap."""
    try:
        encoded = json.dumps(result.payload(), ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise McpClientError("MCP tool returned an invalid result.") from exc
    size = len(encoded.encode())
    if size <= MAX_MCP_STORED_RESULT_BYTES:
        return result
    raw = encoded.encode()
    notice = (
        f"\n[Result exceeds the {MAX_MCP_STORED_RESULT_BYTES}-byte storage limit "
        f"({size} bytes). Only this prefix is available; the full result was not "
        "saved. Request a narrower result if the server supports it.]"
    )
    budget = MAX_MCP_RESULT_BYTES
    while True:
        prefix = raw[:budget].decode("utf-8", errors="ignore")
        truncated = McpCallResult(
            content=[{"type": "text", "text": prefix + notice}],
            is_error=result.is_error,
            meta={
                "nexaflow/truncated": True,
                "nexaflow/full_result_available": False,
                "nexaflow/result_bytes": size,
            },
        )
        bounded = json.dumps(truncated.payload(), ensure_ascii=False)
        if len(bounded.encode()) <= MAX_MCP_RESULT_BYTES:
            return truncated
        budget = budget * 3 // 4


class MultiTransportMcpClient:
    """Adapter implementing the ``app.ports.mcp.McpClient`` contract."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings

    async def discover_mcp_tools(
        self,
        connection: McpConnection,
    ) -> McpDiscovery:
        return await discover_mcp_tools(connection, self.settings)

    async def call_mcp_tool(
        self,
        connection: McpConnection,
        tool_name: str,
        arguments: dict[str, Any],
        idempotency_key: str | None = None,
    ) -> McpCallResult:
        return await call_mcp_tool(
            connection,
            self.settings,
            tool_name,
            arguments,
            idempotency_key,
        )
