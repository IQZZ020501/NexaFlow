"""Meter each provider request, including bound tools and compaction requests."""

import asyncio
import json
from collections.abc import Mapping
from time import perf_counter
from typing import Any
from uuid import uuid4

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages.utils import count_tokens_approximately
from opentelemetry import trace
from pydantic import Field

from app.domain.agents.runtime.usage import usage_from_message
from app.domain.applications.admission import AdmissionLimits
from app.infra.db.repositories.governance import tokens
from app.infra.db.session import get_session_factory
from app.infra.models.output import (
    DEFAULT_MODEL_OUTPUT_TOKENS,
    OUTPUT_KEYS,
    configured_output_tokens,
    context_window_tokens,
    normalize_output_parameters,
)
from app.infra.models.retry import MAX_MODEL_ATTEMPTS, model_retry_delay
from app.infra.observability.telemetry import execution_span
from app.ports.llm import ModelProviderError, ModelProviderStatusError


class MeteredChatModel(BaseChatModel):
    wrapped: Any = Field(exclude=True)
    registered: Any = Field(exclude=True)
    parameters: dict = Field(default_factory=dict)
    tools: list = Field(default_factory=list)
    admission: Any = Field(exclude=True)

    def __init__(self, model, registered, *, parameters=None, tools=None, admission=None):
        super().__init__(
            wrapped=model,
            registered=registered,
            parameters=parameters or {},
            tools=tools or [],
            admission=admission or AdmissionLimits(),
            profile=getattr(model, "profile", None),
        )

    @property
    def model(self):
        return self.wrapped

    @property
    def _llm_type(self):
        return "metered-chat"

    def __getattr__(self, name):
        try:
            return super().__getattr__(name)
        except AttributeError:
            return getattr(self.wrapped, name)

    def _generate(self, *_args, **_kwargs):
        raise ModelProviderError("Metered chat calls require async execution.")

    def bind_tools(self, tools, **kwargs):
        from langchain_core.utils.function_calling import convert_to_openai_tool

        return MeteredChatModel(
            self.model.bind_tools(tools, **kwargs),
            self.registered,
            admission=self.admission,
            parameters={
                **self.parameters,
                **{key: value for key, value in kwargs.items() if key in OUTPUT_KEYS},
            },
            tools=[convert_to_openai_tool(tool) for tool in tools],
        )

    def bind(self, **kwargs):
        return MeteredChatModel(
            self.model,
            self.registered,
            admission=self.admission,
            parameters={**self.parameters, **kwargs},
            tools=self.tools,
        )

    async def _reserve(self, messages, kwargs):
        params = {**self.parameters, **kwargs}
        metadata = self.registered.meta or {}
        configured = metadata.get("request_params") or {}
        provider = self.registered.provider_type
        # Reserve UTF-8 bytes plus schema/framing overhead, never a billing estimate.
        inputs = (
            messages.to_messages()
            if hasattr(messages, "to_messages")
            else [messages]
            if isinstance(messages, str)
            else messages
        )
        profile = self.profile or {}
        try:
            configured_limit = configured_output_tokens(configured)
            ceilings = [
                value
                for value in (configured_limit, profile.get("max_output_tokens"))
                if type(value) is int and value > 0
            ]
            window = context_window_tokens(metadata, profile)
            if window is not None:
                remaining = window - count_tokens_approximately(
                    inputs, tools=self.tools, chars_per_token=1.0
                )
                if remaining <= 0:
                    raise ModelProviderError("Model context window exceeded.")
                ceilings.append(remaining)
            params = normalize_output_parameters(
                provider,
                params,
                default=configured_limit or DEFAULT_MODEL_OUTPUT_TOKENS,
                ceiling=min(ceilings) if ceilings else None,
            )
        except ValueError as exc:
            raise ModelProviderError(str(exc)) from exc
        output = next(params[key] for key in OUTPUT_KEYS if key in params)
        payload = [
            message.model_dump() if hasattr(message, "model_dump") else message
            for message in inputs
        ]
        input_bound = (
            len(
                json.dumps(
                    [payload, self.tools], ensure_ascii=False, default=str
                ).encode()
            )
            + 4096
        )
        identity = str(uuid4())
        async with get_session_factory()() as db:
            await tokens.reserve(
                db,
                self.registered.workspace_id,
                self.registered.id,
                identity,
                input_bound + output,
                admission=self.admission,
            )
            await db.commit()
        return identity, params

    async def _settle(self, identity, message, *, rejected=False):
        usage = usage_from_message(message) if message is not None else None
        response = getattr(message, "response_metadata", None) or {}
        response = response if isinstance(response, Mapping) else {}
        sources = [
            getattr(message, "usage_metadata", None) or {},
            response.get("usage") or {},
            response.get("token_usage") or {},
            response,
        ]
        sources = [source for source in sources if isinstance(source, Mapping)]

        def reported(*keys):
            return any(
                type(value := source.get(key)) is int
                and value >= 0
                or isinstance(value, str)
                and value.isdigit()
                for source in sources
                for key in keys
            )

        complete = reported("total_tokens") or (
            reported("input_tokens", "prompt_tokens")
            and reported("output_tokens", "completion_tokens")
        )
        actual = usage["total_tokens"] if usage and complete else None
        async with get_session_factory()() as db:
            await tokens.settle(db, identity, actual)
            # A confirmed response or rejection ends occupancy. Timeouts and
            # cancelled streams retain a bounded slot until provider reconciliation.
            if message is not None or rejected:
                await tokens.release_request_slot(db, identity)
            await db.commit()
        return usage if complete else None

    def _request_span(self, identity, attempt, *, streaming):
        return execution_span("model.request", {
            "workspace.id": self.registered.workspace_id,
            "model.id": self.registered.id,
            "model.provider": self.registered.provider_type,
            "model.name": getattr(self.registered, "name", ""),
            "model.request_id": identity,
            "model.attempt": attempt,
            "model.operation": "stream" if streaming else "invoke",
        }, activate=not streaming)

    async def _backoff(self, error, attempt):
        delay = model_retry_delay(error, attempt)
        if delay is None:
            return False
        trace.get_current_span().add_event("model.retry", {
            "model.provider": self.registered.provider_type,
            "model.attempt": attempt,
            "error.status_code": error.status_code,
            "retry.delay_seconds": delay,
        })
        await asyncio.sleep(delay)
        return True

    async def ainvoke(self, messages, config=None, **kwargs):
        if config is not None:
            kwargs["config"] = config
        for attempt in range(1, MAX_MODEL_ATTEMPTS + 1):
            # Admission failures are local, so only provider calls are retried.
            identity, params = await self._reserve(messages, kwargs)
            response = None
            rejected = False
            try:
                with self._request_span(identity, attempt, streaming=False) as span:
                    try:
                        response = await self.model.ainvoke(messages, **params)
                        return response
                    except ModelProviderStatusError as exc:
                        rejected = 400 <= exc.status_code < 500
                        raise
                    finally:
                        usage = await asyncio.shield(self._settle(identity, response, rejected=rejected))
                        if usage:
                            span.set_attributes({
                                "model.input_tokens": usage["input_tokens"],
                                "model.output_tokens": usage["output_tokens"],
                            })
            except ModelProviderStatusError as exc:
                if not await self._backoff(exc, attempt):
                    raise

    async def astream(self, messages, config=None, **kwargs):
        from contextlib import aclosing

        if config is not None:
            kwargs["config"] = config
        for attempt in range(1, MAX_MODEL_ATTEMPTS + 1):
            identity, params = await self._reserve(messages, kwargs)
            aggregate = None
            complete = False
            emitted = False
            rejected = False
            started = perf_counter()
            try:
                with self._request_span(identity, attempt, streaming=True) as span:
                    try:
                        async with aclosing(self.model.astream(messages, **params)) as stream:
                            while True:
                                # Do not leave an active provider span in the
                                # consumer's context while yielding a chunk.
                                with trace.use_span(
                                    span, end_on_exit=False, record_exception=False,
                                    set_status_on_exception=False,
                                ):
                                    try:
                                        chunk = await anext(stream)
                                    except StopAsyncIteration:
                                        break
                                if not emitted:
                                    latency = perf_counter() - started
                                    span.set_attribute("model.first_chunk_seconds", latency)
                                emitted = True
                                aggregate = chunk if aggregate is None else aggregate + chunk
                                yield chunk
                            complete = True
                    except ModelProviderStatusError as exc:
                        rejected = not emitted and 400 <= exc.status_code < 500
                        raise
                    finally:
                        usage = await asyncio.shield(
                            self._settle(identity, aggregate if complete else None, rejected=rejected)
                        )
                        if usage:
                            span.set_attributes({
                                "model.input_tokens": usage["input_tokens"],
                                "model.output_tokens": usage["output_tokens"],
                            })
                return
            except ModelProviderStatusError as exc:
                if emitted or not await self._backoff(exc, attempt):
                    raise

    def invoke(self, *_args, **_kwargs):
        raise ModelProviderError("Metered chat calls require async execution.")
