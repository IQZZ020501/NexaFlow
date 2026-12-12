import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import Request
from fastapi.testclient import TestClient
from tests.support import settings as testing_settings
from uvicorn import Config, Server

from app.api import deps
from app.application.notifications import live
from app.infra.db.base import Base
from app.infra.db.session import get_engine
from app.infra.runtime.request_body_limit import RequestBodyLimitMiddleware
from app.main import create_app
from scripts import dev


async def check_reload_drains_message_stream() -> None:
    app = create_app(testing_settings())
    app.dependency_overrides[deps.require_password_changed] = lambda: SimpleNamespace(id="user")
    app.dependency_overrides[deps.get_db] = lambda: AsyncMock()
    config = Config(app, http=dev.HTTP_PROTOCOL, log_config=None, timeout_graceful_shutdown=1)
    config.load()
    server = Server(config)
    server.servers = []
    server.lifespan = AsyncMock()
    protocol = config.http_protocol_class(
        config=config, server_state=server.server_state, app_state={}
    )
    transport = Mock()
    transport.get_extra_info.return_value = None
    transport.is_closing.return_value = False

    def close():
        if transport.close.call_count == 1:
            asyncio.get_running_loop().call_soon(protocol.connection_lost, None)

    transport.close.side_effect = close
    started = asyncio.Event()

    async def read(**kwargs):
        started.set()
        await asyncio.Event().wait()

    readers = [
        SimpleNamespace(available=True, read=AsyncMock(side_effect=read), close=AsyncMock())
        for _ in range(2)
    ]
    with (
        patch.object(live, "build_announcement_live_stream_reader", return_value=readers[0]),
        patch.object(live, "build_notification_live_stream_reader", return_value=readers[1]),
        patch("uvicorn.server.logger.error") as error,
    ):
        protocol.connection_made(transport)
        protocol.data_received(b"GET /api/v1/messages/stream HTTP/1.1\r\nHost: localhost\r\n\r\n")
        await asyncio.wait_for(started.wait(), 2)
        await server.shutdown()
        error.assert_not_called()
        assert not server.server_state.tasks
        for reader in readers:
            reader.close.assert_awaited_once()


async def check_streaming_request_body_limit() -> None:
    downstream_called = False

    async def app(scope, receive, send) -> None:
        nonlocal downstream_called
        downstream_called = True
        while (await receive()).get("more_body", False):
            pass

    messages = iter(
        [
            {"type": "http.request", "body": b"123", "more_body": True},
            {"type": "http.request", "body": b"456", "more_body": False},
        ]
    )
    sent = []

    async def receive():
        return next(messages)

    async def send(message):
        sent.append(message)

    await RequestBodyLimitMiddleware(app, max_bytes=5)(
        {
            "type": "http",
            "method": "POST",
            "path": "/upload",
            "headers": [],
            "query_string": b"",
        },
        receive,
        send,
    )
    assert downstream_called
    assert sent[0]["status"] == 413


def check_unhandled_500_includes_cors_headers() -> None:
    from dataclasses import replace

    cors_app = create_app(
        replace(testing_settings(), cors_origins=("https://app.example",))
    )

    @cors_app.get("/boom-cors")
    async def boom_cors() -> None:
        raise RuntimeError("cors 500 check")

    async def create_schema() -> None:
        async with get_engine().begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(create_schema())
    with TestClient(cors_app, raise_server_exceptions=False) as client:
        response = client.get(
            "/boom-cors",
            headers={"Origin": "https://app.example"},
        )
        assert response.status_code == 500, response.text
        assert response.headers.get("access-control-allow-origin") == "https://app.example"


def check_api_security_headers_preserve_streaming_cache_control() -> None:
    from fastapi.responses import StreamingResponse

    header_app = create_app(testing_settings())

    @header_app.get("/api/v1/plain-test")
    async def plain_endpoint() -> dict[str, str]:
        return {"ok": "1"}

    @header_app.get("/api/v1/stream-test")
    async def stream_endpoint() -> StreamingResponse:
        async def body():
            yield b"data: ok\n\n"

        return StreamingResponse(
            body(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache"},
        )

    async def create_schema() -> None:
        async with get_engine().begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(create_schema())
    with TestClient(header_app) as client:
        plain = client.get("/api/v1/plain-test")
        assert plain.status_code == 200
        assert plain.headers.get("cache-control") == "no-store"
        assert plain.headers.get("x-content-type-options") == "nosniff"
        assert plain.headers.get("referrer-policy") == "no-referrer"

        stream = client.get("/api/v1/stream-test")
        assert stream.status_code == 200
        assert stream.headers.get("cache-control") == "no-cache"
        assert stream.headers.get("x-content-type-options") == "nosniff"


def main() -> None:
    asyncio.run(check_reload_drains_message_stream())
    asyncio.run(check_streaming_request_body_limit())
    check_unhandled_500_includes_cors_headers()
    check_api_security_headers_preserve_streaming_cache_control()
    app = create_app(testing_settings())

    @app.get("/boom/{token}")
    async def boom(token: str, request: Request) -> None:
        raise RuntimeError(f"Failure for {token}: {request.url}")

    async def create_schema() -> None:
        async with get_engine().begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(create_schema())

    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 200, health.text
        assert health.json() == {"status": "ok"}

        login = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "NexaFlow@123."},
        )
        assert login.status_code == 200, login.text
        assert login.headers.get("cache-control") == "no-store"

        admin_token = login.json()["access_token"]
        me = client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert me.status_code == 200, me.text
        assert me.json()["user"]["username"] == "admin"
        assert me.json()["user"]["must_change_password"] is True
        assert me.json()["memberships"] == []
        assert me.json()["user"]["workspaces"] == []
        assert me.json()["user"]["teams"] == []
        assert me.headers.get("cache-control") == "no-store"

        # The bootstrap admin must change the password before admin APIs
        # accept the session; do it so the error-log assertion below works.
        changed_password = client.post(
            "/api/v1/auth/change-password",
            headers={"Authorization": f"Bearer {admin_token}"},
            json={
                "current_password": "NexaFlow@123.",
                "new_password": "Admin@123.",
            },
        )
        assert changed_password.status_code == 204, changed_password.text
        refreshed = client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "Admin@123."},
        )
        assert refreshed.status_code == 200, refreshed.text
        admin_token = refreshed.json()["access_token"]

        oversized = client.post(
            "/api/v1/auth/login",
            headers={"content-length": str(111 * 1024 * 1024)},
            content=b"{}",
        )
        assert oversized.status_code == 413, oversized.text

        unknown = client.get("/no-such-route")
        assert unknown.status_code == 404, unknown.text

        # Unhandled route exceptions are logged as system errors and the
        # client still receives a 500 (TestClient re-raises by default, so
        # the middleware path is exercised through a non-raising client).
        with TestClient(app, raise_server_exceptions=False) as boom_client:
            boom = boom_client.get(
                "/boom/synthetic-path-marker?state=synthetic-query-marker",
                headers={"x-forwarded-for": "203.0.113.9"},
            )
            assert boom.status_code == 500, boom.text
        logged = client.get(
            "/api/v1/admin/system-logs?event=request.unhandled_exception",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert logged.status_code == 200, logged.text
        assert any(item["message"] == "Unhandled RuntimeError." and item["path"] == "/boom/{token}" for item in logged.json())
        assert "synthetic-path-marker" not in logged.text
        assert "synthetic-query-marker" not in logged.text

    from dataclasses import replace

    prod_app = create_app(
        replace(
            testing_settings(),
            environment="production",
            public_app_url="https://nexaflow.example",
            opensandbox_api_key="single-host-fixture",
            opensandbox_url="https://execution.example",
            opensandbox_image="example.com/image@sha256:" + "a" * 64,
            opensandbox_max_sandboxes=4,
        )
    )
    asyncio.run(create_schema())
    with (
        patch("app.adapters.execution.availability.verify_execution_hosts") as probe,
        TestClient(prod_app) as prod_client,
    ):
        probe.assert_not_awaited()
        assert prod_client.get("/docs").status_code == 404
        assert prod_client.get("/redoc").status_code == 404
        assert prod_client.get("/openapi.json").status_code == 404
        assert prod_client.get("/metrics").status_code == 404

    with patch.dict("os.environ", {"NEXAFLOW_METRICS_TOKEN": "test-metrics-token"}):
        metrics_app = create_app(testing_settings())
    asyncio.run(create_schema())
    with TestClient(metrics_app) as metrics_client:
        assert metrics_client.get("/health").status_code == 200
        assert metrics_client.get("/metrics").status_code == 401
        metrics = metrics_client.get(
            "/metrics", headers={"Authorization": "Bearer test-metrics-token"}
        )
        assert metrics.status_code == 200, metrics.text
        assert 'nexaflow_http_requests_total{method="GET",route="/health",status="200"}' in metrics.text


if __name__ == "__main__":
    main()
