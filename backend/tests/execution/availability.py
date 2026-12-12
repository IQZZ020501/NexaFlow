"""OpenSandbox fleet startup checks without network, database or guest access."""

import asyncio
import json
from dataclasses import replace
from unittest.mock import AsyncMock, patch

import httpx
from tests.support import settings

from app.adapters.execution import availability
from app.infra.config.execution_hosts import SandboxHost
from app.main import create_app
from app.ports.execution import verify_execution_hosts


async def assert_execution_host_startup():
    east = SandboxHost("east", "https://east.example.com", "east-test-key")
    west = SandboxHost("west", "https://west.example.com", "west-test-key")
    production = replace(
        settings(),
        environment="production",
        public_app_url="https://app.example.com",
        opensandbox_hosts=(east, west),
        opensandbox_api_key="",
        opensandbox_url="",
        opensandbox_image="example.com/image@sha256:" + "a" * 64,
    )
    with patch.object(availability.httpx, "AsyncClient") as client:
        await verify_execution_hosts(replace(production, environment="development"))
        await verify_execution_hosts(replace(production, opensandbox_hosts=()))
        client.assert_not_called()

    requests = []
    slow_started = asyncio.Event()
    slow_finished = asyncio.Event()
    page = json.dumps({"items": [], "pagination": {}}).encode()
    outcomes = {"east.example.com": "slow", "west.example.com": "ok"}

    async def respond(request):
        requests.append(request)
        outcome = outcomes[request.url.host]
        if outcome == "slow":
            slow_started.set()
            try:
                await asyncio.Event().wait()
            finally:
                slow_finished.set()
        if outcome == "ok":
            await slow_started.wait()
            return httpx.Response(200, stream=httpx.ByteStream(page))
        if outcome == "error":
            raise httpx.ConnectError(request.headers["OPEN-SANDBOX-API-KEY"])
        if outcome == "redirect":
            return httpx.Response(
                307, headers={"Location": "https://other.example.com"}
            )
        if isinstance(outcome, bytes):
            return httpx.Response(200, stream=httpx.ByteStream(outcome))
        return httpx.Response(outcome)

    real_client = httpx.AsyncClient

    def build_client(**kwargs):
        assert not kwargs["trust_env"] and not kwargs["follow_redirects"]
        assert 0 < kwargs["timeout"] <= 3
        return real_client(transport=httpx.MockTransport(respond), **kwargs)

    with patch.object(availability.httpx, "AsyncClient", side_effect=build_client):
        await asyncio.wait_for(verify_execution_hosts(production), 1)
        assert slow_finished.is_set()
        assert len(requests) == 2
        for request in requests:
            assert request.method == "GET" and request.url.path == "/v1/sandboxes"
            assert request.url.params["pageSize"] == "1"
            host = east if request.url.host == "east.example.com" else west
            assert request.headers["OPEN-SANDBOX-API-KEY"] == host.api_key
            assert host.api_key not in str(request.url)

        app = create_app(production)
        for left, right in (
            ("redirect", "error"),
            (401, 403),
            (b"<html>login</html>", b"{}"),
            (b" " * 65536 + page, 503),
            ("slow", "slow"),
        ):
            requests.clear()
            outcomes.update({"east.example.com": left, "west.example.com": right})
            with (
                patch.object(availability, "_PROBE_TIMEOUT_SECONDS", 0.1),
                patch("app.main.seed_bootstrap_admin", AsyncMock()) as seed,
            ):
                try:
                    async with asyncio.timeout(1), app.router.lifespan_context(app):
                        raise AssertionError(
                            "Unavailable hosts accepted during startup"
                        )
                except RuntimeError as exc:
                    assert "OPENSANDBOX_HOSTS" in str(exc), str(exc)
                    assert east.api_key not in str(exc) and west.api_key not in str(exc)
                    assert exc.__context__ is None
                seed.assert_not_awaited()
            assert len(requests) == 2
