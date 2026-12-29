import os
import traceback
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.v1.api import api_router
from app.api.v1.chat_completions import router as chat_completions_router
from app.api.v1.responses import router as responses_router
from app.bootstrap.feishu_chat import listen as listen_for_feishu_chat
from app.bootstrap.weixin import listen as listen_for_weixin
from app.infra.bootstrap.seed import seed_bootstrap_admin
from app.infra.config.settings import Settings
from app.infra.db.session import configure_database, get_session_factory
from app.infra.http_clients import close_http_clients
from app.infra.observability.errors import classify_error, log_error
from app.infra.observability.logger import get_logger, setup_logging
from app.infra.observability.system_log import record_system_log
from app.infra.observability.telemetry import (
    HttpTelemetryMiddleware,
    metrics_response,
    tracing_enabled,
)
from app.infra.runtime.request_body_limit import RequestBodyLimitMiddleware
from app.infra.runtime.timezone import configure_process_timezone
from app.infra.security.keyring import initialize_secret_keys
from app.ports.execution import verify_execution_hosts

logger = get_logger(__name__)


class RecordUnhandledErrorsMiddleware:
    """ASGI middleware that logs unhandled 500s without buffering streams."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def send_wrapper(message: Message) -> None:
            nonlocal response_started
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:
            route_path = getattr(scope.get("route"), "path", None) or "<unmatched>"
            method = str(scope.get("method") or "")
            exception_type = exc.__class__.__name__
            source = classify_error(exc)
            # Exception messages (including SQL parameters) may repeat bearer
            # URLs or submitted credentials. Retain frames without their values.
            stack_trace = "".join(traceback.format_tb(exc.__traceback__))
            log_error(
                logger,
                "Unhandled request error.",
                source=source,
                exception_type=exception_type,
                stack_trace=stack_trace,
                path=route_path,
                method=method,
                status_code=500,
            )
            client = scope.get("client")
            ip_address = client[0] if client else None

            try:
                async with get_session_factory()() as db:
                    record_system_log(
                        db,
                        level="error",
                        event="request.unhandled_exception",
                        message=f"Unhandled {exception_type}.",
                        path=route_path,
                        method=method or None,
                        status_code=500,
                        ip_address=ip_address or None,
                        details={
                            "exception_type": exception_type,
                            "source": source,
                        },
                        stack_trace=stack_trace,
                    )
                    await db.commit()
            except Exception as log_exc:
                log_error(
                    logger,
                    "Failed to record system log.",
                    exception_type=type(log_exc).__name__,
                )
            if response_started:
                raise
            await JSONResponse(
                status_code=500,
                content={"detail": "Internal Server Error"},
            )(scope, receive, send)


class ApiSecurityHeadersMiddleware:
    """ASGI middleware setting default cache-control and security headers."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "")

        async def send_wrapper(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                # API responses are authenticated and tenant-scoped: they must
                # never be stored by browsers or shared caches, while streaming
                # endpoints opting into `Cache-Control: no-cache` stay intact.
                if path.startswith(("/api/", "/v1/")) and "cache-control" not in headers:
                    headers["Cache-Control"] = "no-store"
                headers.setdefault("X-Content-Type-Options", "nosniff")
                headers.setdefault("Referrer-Policy", "no-referrer")
            await send(message)

        await self.app(scope, receive, send_wrapper)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env(require_bootstrap=False)
    configure_process_timezone()
    setup_logging(level=settings.log_level)
    configure_database(settings)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
        settings.validate()
        await verify_execution_hosts(settings)
        async with get_session_factory()() as db:
            await seed_bootstrap_admin(db, settings)
        # Create or adopt the signing/encryption keys before serving traffic.
        await initialize_secret_keys(settings)
        try:
            async with listen_for_feishu_chat(settings), listen_for_weixin(settings):
                yield
        finally:
            await close_http_clients()

    app = FastAPI(
        title="NexaFlow API",
        lifespan=lifespan,
        docs_url=None if settings.environment == "production" else "/docs",
        redoc_url=None if settings.environment == "production" else "/redoc",
        openapi_url=None if settings.environment == "production" else "/openapi.json",
    )
    app.state.settings = settings
    metrics_token = os.environ.get("NEXAFLOW_METRICS_TOKEN", "")
    if metrics_token or tracing_enabled():
        app.add_middleware(HttpTelemetryMiddleware, metrics=bool(metrics_token))

    @app.get("/metrics", include_in_schema=False)
    async def read_metrics(request: Request) -> Response:
        return metrics_response(request.headers.get("authorization"), metrics_token)

    app.add_middleware(RequestBodyLimitMiddleware)
    app.add_middleware(RecordUnhandledErrorsMiddleware)

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=list(settings.cors_origins),
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
            expose_headers=["X-Total-Count"],
        )

    app.add_middleware(ApiSecurityHeadersMiddleware)

    @app.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(api_router)
    app.include_router(responses_router)
    app.include_router(chat_completions_router)
    return app


app = create_app()
