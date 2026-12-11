"""Trace parenting, streaming context and sensitive-error regression checks."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import aclosing
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from app.infra.models import metering
from app.infra.observability import telemetry
from app.ports.llm import ModelProviderStatusError


def test_execution_traces():
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    session = AsyncMock()
    session.__aenter__.return_value = session
    registered = SimpleNamespace(
        id="model",
        workspace_id="workspace",
        provider_type="openai_compatible",
        meta={},
        name="model",
    )

    class Model:
        profile = None

        async def ainvoke(self, messages, **kwargs):
            if messages[0].content == "secret error body":
                raise ModelProviderStatusError(401, "secret error body")
            await asyncio.sleep(0)
            return AIMessage(content="private response")

        async def astream(self, messages, **kwargs):
            yield AIMessageChunk(content="private response")

    async def check():
        model = metering.MeteredChatModel(Model(), registered)

        async def run(index):
            with telemetry.execution_span(
                "agent.run", {"run.id": str(index)}
            ) as run_span:
                await model.ainvoke([HumanMessage(content="private prompt")])
                async with aclosing(
                    model.astream([HumanMessage(content="private prompt")])
                ) as stream:
                    await anext(stream)
                    assert trace.get_current_span() is run_span
                    with telemetry.execution_span("consumer.work", {}):
                        pass
                    # Async generators may be finalized by a separate task.
                    await asyncio.create_task(stream.aclose())
                assert trace.get_current_span() is run_span

        await asyncio.gather(*(run(index) for index in range(20)))
        with telemetry.execution_span("agent.run", {"run.id": "failure"}):
            try:
                await model.ainvoke([HumanMessage(content="secret error body")])
            except ModelProviderStatusError:
                pass
            else:
                raise AssertionError("Provider failure was hidden")
            telemetry.record_execution_outcome("failed", failed=True)

    try:
        with (
            patch.object(telemetry, "tracing_enabled", return_value=True),
            patch.object(telemetry, "_tracer_provider", return_value=provider),
            patch.object(metering, "get_session_factory", return_value=lambda: session),
            patch.object(metering.tokens, "reserve", AsyncMock()),
            patch.object(metering.tokens, "settle", AsyncMock()),
        ):
            asyncio.run(check())
            from app.tasks.runtime import run_task_async

            async def worker_call(expected):
                await asyncio.sleep(0)
                with telemetry.execution_span("worker.child", {"expected": expected}):
                    return trace.get_current_span().get_span_context().trace_id

            def submit(index):
                with telemetry.execution_span(
                    "worker.parent", {"index": index}
                ) as span:
                    actual = run_task_async(worker_call(index))
                    assert actual == span.get_span_context().trace_id

            with ThreadPoolExecutor(max_workers=8) as executor:
                list(executor.map(submit, range(20)))
        spans = exporter.get_finished_spans()
        runs = {
            span.context.span_id: span for span in spans if span.name == "agent.run"
        }
        requests = [span for span in spans if span.name == "model.request"]
        assert len(runs) == 21 and len(requests) == 41
        failed_run = next(
            span for span in runs.values() if span.attributes["run.id"] == "failure"
        )
        assert failed_run.attributes["execution.outcome"] == "failed"
        assert failed_run.status.status_code == trace.StatusCode.ERROR
        for span in spans:
            if span.name in {"model.request", "consumer.work"}:
                assert span.parent is not None and span.parent.span_id in runs
                assert (
                    span.context.trace_id == runs[span.parent.span_id].context.trace_id
                )
        worker_parents = {
            span.context.span_id: span for span in spans if span.name == "worker.parent"
        }
        children = [span for span in spans if span.name == "worker.child"]
        assert len(children) == len(worker_parents) == 20
        for child in children:
            assert child.parent is not None
            parent = worker_parents[child.parent.span_id]
            assert child.attributes["expected"] == parent.attributes["index"]
        failed = next(
            span
            for span in requests
            if span.attributes.get("error.type") == "ModelProviderStatusError"
        )
        assert failed.status.status_code == trace.StatusCode.ERROR
        assert failed.attributes["error.type"] == "ModelProviderStatusError"
        assert failed.attributes["error.status_code"] == 401
        assert not failed.events
        trace_data = str(
            [
                (dict(span.attributes), span.events, span.status.description)
                for span in spans
            ]
        )
        assert "private prompt" not in trace_data
        assert "private response" not in trace_data
        assert "secret error body" not in trace_data
        assert len({span.attributes["model.request_id"] for span in requests}) == 41
    finally:
        provider.shutdown()
