"""Optional OpenTelemetry tracing and authenticated Prometheus metrics."""

import asyncio
import hmac
import os
from contextlib import contextmanager, nullcontext
from functools import cache
from time import perf_counter

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Histogram, generate_latest
from starlette.responses import Response

REQUESTS = Counter(
    "nexaflow_http_requests_total", "HTTP requests by route and response status",
    ("method", "route", "status"),
)
REQUEST_DURATION = Histogram(
    "nexaflow_http_request_duration_seconds", "HTTP request duration",
    ("method", "route"),
)
_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})
_trace_context = TraceContextTextMapPropagator()


def tracing_enabled() -> bool:
    return bool(
        os.environ.get("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT")
        or os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT")
    )


@cache
def _tracer_provider() -> TracerProvider:
    provider = TracerProvider(resource=Resource.create({
        "service.name": os.environ.get("OTEL_SERVICE_NAME", "nexaflow"),
    }))
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter()))
    return provider


def inject_trace_headers() -> dict[str, str]:
    headers: dict[str, str] = {}
    if tracing_enabled():
        # Propagate only W3C trace context. Baggage may contain caller data.
        _trace_context.inject(headers)
    return headers


@contextmanager
def execution_span(name: str, attributes: dict, *, activate: bool = True):
    """Trace identifiers and timings only; never record exception bodies.

    Streaming callers activate the span only while advancing the provider
    iterator, so yielding to a consumer cannot leak its span into that consumer.
    """
    if not tracing_enabled():
        yield trace.INVALID_SPAN
        return
    span = _tracer_provider().get_tracer(__name__).start_span(name, attributes=attributes)
    scope = trace.use_span(
        span, end_on_exit=False, record_exception=False, set_status_on_exception=False,
    ) if activate else nullcontext()
    with scope:
        try:
            yield span
        except BaseException as exc:
            span.set_attributes({
                "error.type": type(exc).__name__,
                "execution.outcome": (
                    "cancelled" if isinstance(exc, (asyncio.CancelledError, GeneratorExit))
                    else "error"
                ),
            })
            status_code = getattr(exc, "status_code", None)
            if type(status_code) is int and 100 <= status_code < 600:
                span.set_attribute("error.status_code", status_code)
            span.set_status(trace.StatusCode.ERROR)
            raise
        finally:
            span.end()


def record_execution_outcome(outcome: str, *, failed: bool = False) -> None:
    """Record a confirmed business result even when the caller handles errors."""
    span = trace.get_current_span()
    span.set_attribute("execution.outcome", outcome)
    if failed:
        span.set_status(trace.StatusCode.ERROR)


@contextmanager
def celery_task_span(name: str, headers: dict | None):
    if not tracing_enabled():
        yield
        return
    tracer = _tracer_provider().get_tracer(__name__)
    with tracer.start_as_current_span(
        name,
        context=_trace_context.extract(headers or {}),
        kind=trace.SpanKind.CONSUMER,
        record_exception=False,
        set_status_on_exception=False,
    ) as span:
        try:
            yield
        except Exception:
            span.set_status(trace.StatusCode.ERROR)
            raise


class HttpTelemetryMiddleware:
    def __init__(self, app, *, metrics: bool):
        self.app = app
        self.metrics = metrics

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["path"] == "/metrics":
            await self.app(scope, receive, send)
            return
        method = scope["method"] if scope["method"] in _METHODS else "OTHER"
        started = perf_counter()
        response_status = 500

        async def observe(message):
            nonlocal response_status
            if message["type"] == "http.response.start":
                response_status = message["status"]
            await send(message)

        tracer = (
            _tracer_provider().get_tracer(__name__)
            if tracing_enabled() else trace.get_tracer(__name__)
        )
        with tracer.start_as_current_span(method, kind=trace.SpanKind.SERVER,
                                          record_exception=False, set_status_on_exception=False) as span:
            try:
                await self.app(scope, receive, observe)
            finally:
                route = getattr(scope.get("route"), "path", None) or "<unmatched>"
                span.update_name(f"{method} {route}")
                span.set_attributes({
                    "http.request.method": method,
                    "http.route": route,
                    "http.response.status_code": response_status,
                })
                if response_status >= 500:
                    span.set_status(trace.StatusCode.ERROR)
                if self.metrics:
                    REQUESTS.labels(method, route, response_status).inc()
                    REQUEST_DURATION.labels(method, route).observe(perf_counter() - started)


def metrics_response(authorization: str | None, token: str) -> Response:
    if not token:
        return Response(status_code=404)
    if not hmac.compare_digest((authorization or "").encode(), f"Bearer {token}".encode()):
        return Response(status_code=401, headers={"WWW-Authenticate": "Bearer"})
    return Response(generate_latest(), headers={"Content-Type": CONTENT_TYPE_LATEST})
