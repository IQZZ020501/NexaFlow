"""Real HTTP transports and unsupported transport rejection regression checks."""

import asyncio
import socket
import subprocess
import sys
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx2
import tests.support  # noqa: F401  (sets required env before app imports)
from tests.support import settings

from app.adapters.mcp.client import (
    McpClientError,
    McpConnection,
    call_mcp_tool,
    discover_mcp_tools,
)

BACKEND_DIR = Path(__file__).resolve().parents[2]
TEST_MODULE = "tests.support.mcp_test_server"
TOKEN = "transport-test-token"


def free_port() -> int:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return int(listener.getsockname()[1])


def start_http_server(transport: str, *, long_tasks: bool = False) -> tuple[subprocess.Popen[bytes], str]:
    port = free_port()
    process = subprocess.Popen(
        [
            sys.executable,
            "-m",
            TEST_MODULE,
            "--transport",
            transport,
            "--port",
            str(port),
            "--token",
            TOKEN,
            *(["--long-tasks"] if long_tasks else []),
        ],
        cwd=BACKEND_DIR,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(500):
        if process.poll() is not None:
            raise AssertionError(f"MCP test server exited with {process.returncode}")
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.05):
                path = "/sse/" if transport == "sse" else "/mcp"
                return process, f"http://127.0.0.1:{port}{path}"
        except OSError:
            import time

            time.sleep(0.02)
    process.terminate()
    raise AssertionError("MCP test server did not start")


def stop_process(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait(timeout=3)


async def assert_remote_transport(transport: str) -> None:
    process, url = start_http_server(transport)
    try:
        runtime_settings = replace(
            settings(),
            mcp_allow_private_networks=True,
            mcp_request_timeout_seconds=5,
        )
        connection = McpConnection(
            transport="sse" if transport == "sse" else "streamable_http",
            url=url,
            bearer_token=TOKEN,
            network_policy="deployment",
        )
        discovery = await discover_mcp_tools(connection, runtime_settings)
        assert {tool["name"] for tool in discovery.tools} == {"echo", "wait"}
        result = await call_mcp_tool(
            connection,
            runtime_settings,
            "echo",
            {"message": transport},
        )
        assert not result.is_error
        assert result.structured_content["message"] == transport

        try:
            await discover_mcp_tools(
                replace(connection, bearer_token="wrong"), runtime_settings
            )
        except McpClientError as exc:
            assert not exc.request_sent
            if transport == "sse":
                assert str(exc) == "MCP server authentication failed (HTTP 401)."
        else:
            raise AssertionError(f"{transport} accepted an invalid bearer token")
    finally:
        stop_process(process)


async def assert_discovery_errors() -> None:
    runtime_settings = replace(settings(), mcp_allow_private_networks=True)
    connection = McpConnection(
        transport="streamable_http",
        url=f"http://127.0.0.1:{free_port()}/mcp",
        network_policy="deployment",
    )
    try:
        await discover_mcp_tools(connection, runtime_settings)
    except McpClientError as exc:
        assert not exc.request_sent
        assert str(exc) == "MCP server connection failed."
    else:
        raise AssertionError("Discovery succeeded without a server")

    def status_error(status: int) -> httpx2.HTTPStatusError:
        return httpx2.HTTPStatusError(
            "private details",
            request=httpx2.Request("POST", "https://example.test/mcp"),
            response=httpx2.Response(status, text="private details"),
        )

    for failure, expected in (
        (TimeoutError("private details"), "MCP server request timed out."),
        (ExceptionGroup("transport", [status_error(403)]), "MCP server access denied (HTTP 403)."),
        (status_error(500), "MCP server request failed."),
        (RuntimeError("403 private details"), "MCP server request failed."),
    ):
        client = AsyncMock()
        client.__aenter__.return_value.list_tools.side_effect = failure
        with patch("app.adapters.mcp.client.Client", return_value=client):
            try:
                await discover_mcp_tools(connection, runtime_settings)
            except McpClientError as exc:
                assert exc.request_sent
                assert str(exc) == expected, str(exc)
            else:
                raise AssertionError("Discovery accepted a failed tools/list")


async def assert_unsupported_transport_rejected() -> None:
    runtime_settings = settings()
    for action in (
        lambda: discover_mcp_tools(McpConnection(transport="stdio"), runtime_settings),
        lambda: call_mcp_tool(
            McpConnection(transport="stdio"),
            runtime_settings,
            "echo",
            {},
        ),
    ):
        try:
            await action()
        except McpClientError as exc:
            assert not exc.request_sent
            assert "Unsupported MCP transport" in str(exc)
        else:
            raise AssertionError("Unsupported stdio transport was accepted")


async def assert_run_session_reuse() -> None:
    from unittest.mock import patch

    from app.adapters.mcp import client as client_module
    from app.adapters.mcp import sessions
    from app.adapters.mcp.sessions import session_pool
    from app.ports.execution import ExecutionScope, execution_scope
    from app.ports.mcp import close_mcp_run_sessions

    process, url = start_http_server("streamable-http")
    original_client = client_module.Client
    opened: list[str] = []

    def counting_client(*args, **kwargs):
        opened.append(url)
        return original_client(*args, **kwargs)

    runtime_settings = replace(
        settings(),
        mcp_allow_private_networks=True,
        mcp_request_timeout_seconds=5,
    )
    connection = McpConnection(
        transport="streamable_http",
        url=url,
        bearer_token=TOKEN,
        network_policy="deployment",
    )

    async def echo(message: str, config=runtime_settings) -> str:
        result = await call_mcp_tool(connection, config, "echo", {"message": message})
        return result.structured_content["message"]

    try:
        with patch.object(client_module, "Client", side_effect=counting_client):
            scope = execution_scope.set(ExecutionScope("tenant-a", "call-1", "run-reuse"))
            try:
                assert await asyncio.gather(echo("one"), echo("two")) == ["one", "two"]
                assert await echo("three") == "three"
                assert len(opened) == 1

                # A later research call needs a transport with its own timeout.
                longer = replace(runtime_settings, mcp_request_timeout_seconds=180)
                assert await echo("research", longer) == "research"
                assert await echo("again", longer) == "again"
                assert len(opened) == 2

                try:
                    await call_mcp_tool(
                        connection,
                        replace(runtime_settings, mcp_request_timeout_seconds=0.2),
                        "wait",
                        {"seconds": 2},
                    )
                except McpClientError as exc:
                    assert exc.request_sent
                else:
                    raise AssertionError("A timed-out MCP call was accepted")
                assert await echo("four") == "four"
                assert len(opened) == 3
            finally:
                execution_scope.reset(scope)

            other = execution_scope.set(ExecutionScope("tenant-a", "call-2", "run-other"))
            try:
                assert await echo("other") == "other"
                assert len(opened) == 4
            finally:
                execution_scope.reset(other)

            with patch.object(sessions, "IDLE_SECONDS", 0.2):
                idle = execution_scope.set(ExecutionScope("tenant-a", "call-4", "run-idle"))
                try:
                    assert await echo("idle") == "idle"
                finally:
                    execution_scope.reset(idle)
                await asyncio.sleep(0.6)
                assert all(
                    key.run_id != "run-idle" for key in session_pool()._sessions
                )

            await close_mcp_run_sessions("run-reuse")
            await close_mcp_run_sessions("run-other")
            assert not session_pool()._sessions

        dead = replace(connection, url=f"http://127.0.0.1:{free_port()}/mcp")
        for run_id in (None, "run-dead"):
            scope = (
                execution_scope.set(ExecutionScope("tenant-a", "call-3", run_id))
                if run_id
                else None
            )
            try:
                await call_mcp_tool(dead, runtime_settings, "echo", {"message": "x"})
            except McpClientError as exc:
                assert not exc.request_sent
                assert str(exc) == "MCP server request failed."
            else:
                raise AssertionError("An unreachable MCP server accepted a call")
            finally:
                if scope is not None:
                    execution_scope.reset(scope)
    finally:
        stop_process(process)


async def assert_execution_cancellation() -> None:
    from tests.execution.unit import assert_failure_and_cancellation_cleanup

    await assert_failure_and_cancellation_cleanup()


async def assert_session_pool_concurrency_and_cleanup() -> None:
    from contextlib import asynccontextmanager
    from unittest.mock import patch

    from app.adapters.mcp import sessions
    from app.adapters.mcp.sessions import SessionKey, SessionPool

    pool = SessionPool()

    # 1. Failed open cleans up both _sessions and _locks.
    bad_key = SessionKey("run-fail", "https://example.test/mcp", "tok", "deployment", "ws-1")

    @asynccontextmanager
    async def failing_opener():
        raise RuntimeError("boom")
        yield  # pragma: no cover

    try:
        await pool.call(bad_key, failing_opener, lambda _client: asyncio.sleep(0))
    except RuntimeError:
        pass
    else:
        raise AssertionError("failing opener must propagate error")
    await asyncio.sleep(0)
    assert not pool._sessions
    assert not pool._locks

    # 2. Cancelling one waiter during open does not retire a shared waiter's session.
    shared_key = SessionKey("run-shared", "https://example.test/mcp", "tok", "deployment", "ws-1")
    open_started = asyncio.Event()
    allow_open = asyncio.Event()
    closed = False
    open_calls = 0

    @asynccontextmanager
    async def slow_opener():
        nonlocal closed, open_calls
        open_calls += 1
        open_started.set()
        await allow_open.wait()
        try:
            yield "client-1"
        finally:
            closed = True

    task1 = asyncio.create_task(
        pool.call(shared_key, slow_opener, lambda c: asyncio.sleep(0, result=c))
    )
    await open_started.wait()
    task2 = asyncio.create_task(
        pool.call(shared_key, slow_opener, lambda c: asyncio.sleep(0, result=c))
    )
    await asyncio.sleep(0)
    task1.cancel()
    try:
        await task1
    except asyncio.CancelledError:
        pass
    allow_open.set()
    assert await task2 == "client-1"
    assert open_calls == 1
    assert not closed
    await pool.close_run("run-shared")
    assert closed
    assert not pool._sessions
    assert not pool._locks

    # 3. close_run does not tear down an in-flight call waiting to start, and
    # force-cancels stuck cleanup tasks past CLOSE_WAIT_SECONDS.
    race_key = SessionKey("run-race", "https://example.test/mcp", "tok", "deployment", "ws-1")
    in_op = asyncio.Event()
    release_op = asyncio.Event()
    op_saw_closed = None
    hang_on_exit = asyncio.Event()

    @asynccontextmanager
    async def sticky_opener():
        nonlocal op_saw_closed
        client_state = {"closed": False}
        try:
            yield client_state
        finally:
            client_state["closed"] = True
            await hang_on_exit.wait()

    async def op(state):
        nonlocal op_saw_closed
        in_op.set()
        await release_op.wait()
        op_saw_closed = state["closed"]
        return "done"

    call_task = asyncio.create_task(pool.call(race_key, sticky_opener, op))
    await in_op.wait()
    with patch.object(sessions, "CLOSE_WAIT_SECONDS", 0.05):
        close_task = asyncio.create_task(pool.close_run("run-race"))
        await asyncio.sleep(0.02)
        release_op.set()
        assert await call_task == "done"
        assert op_saw_closed is False
        await close_task
    assert not pool._sessions
    assert not pool._locks


async def run_suite() -> None:
    await assert_discovery_errors()
    await assert_remote_transport("streamable-http")
    await assert_remote_transport("sse")
    await assert_run_session_reuse()
    await assert_unsupported_transport_rejected()
    await assert_execution_cancellation()
    await assert_session_pool_concurrency_and_cleanup()


def main() -> None:
    asyncio.run(run_suite())
    print("MCP_TRANSPORTS_SUITE_OK")


if __name__ == "__main__":
    main()
