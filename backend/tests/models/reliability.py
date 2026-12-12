"""Deterministic request faults and concurrent provider calls; no live API."""

import asyncio
from contextlib import aclosing
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage

from app.infra.models import metering
from app.infra.models.retry import model_retry_delay
from app.ports.llm import ModelProviderStatusError, ModelProviderTimeoutError


def registered(identity="model", workspace="workspace"):
    return SimpleNamespace(
        id=identity,
        name="test-model",
        workspace_id=workspace,
        provider_type="openai_compatible",
        meta={},
    )


class Provider:
    profile = None

    def __init__(self, failures=(), *, fail_after_chunk=False):
        self.failures = list(failures)
        self.calls = 0
        self.closed = 0
        self.fail_after_chunk = fail_after_chunk

    async def ainvoke(self, messages, **kwargs):
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        return AIMessage(
            content=messages[0].content,
            usage_metadata={"input_tokens": 2, "output_tokens": 1, "total_tokens": 3},
        )

    async def astream(self, messages, **kwargs):
        self.calls += 1
        try:
            if self.failures:
                raise self.failures.pop(0)
            yield AIMessageChunk(content="first")
            if self.fail_after_chunk:
                raise ModelProviderStatusError(503)
            yield AIMessageChunk(
                content="last",
                usage_metadata={
                    "input_tokens": 2,
                    "output_tokens": 1,
                    "total_tokens": 3,
                },
            )
        finally:
            self.closed += 1


async def assert_model_request_reliability():
    session = AsyncMock()
    session.__aenter__.return_value = session
    reserve, settle, sleep = AsyncMock(), AsyncMock(), AsyncMock()
    messages = [HumanMessage(content="private prompt")]
    with (
        patch.object(metering, "get_session_factory", return_value=lambda: session),
        patch.object(metering.tokens, "reserve", reserve),
        patch.object(metering.tokens, "settle", settle),
        patch.object(metering.asyncio, "sleep", sleep),
    ):
        provider = Provider(
            [ModelProviderStatusError(429), ModelProviderStatusError(503)]
        )
        response = await metering.MeteredChatModel(provider, registered()).ainvoke(
            messages
        )
        assert response.content == "private prompt" and provider.calls == 3
        assert sleep.await_count == 2 and reserve.await_count == 3
        identities = [item.args[3] for item in reserve.await_args_list]
        assert len(set(identities)) == 3
        assert [item.args[2] for item in settle.await_args_list] == [None, None, 3]
        assert 0.5 <= sleep.await_args_list[0].args[0] <= 1
        assert 1 <= sleep.await_args_list[1].args[0] <= 2

        for error, expected in (
            (ModelProviderStatusError(503), 3),
            (ModelProviderStatusError(401), 1),
            (ModelProviderStatusError(429, retry_after=60), 1),
            (ModelProviderTimeoutError("timeout"), 1),
        ):
            provider = Provider([error] * 3)
            try:
                await metering.MeteredChatModel(provider, registered()).ainvoke(
                    messages
                )
            except type(error):
                pass
            else:
                raise AssertionError("Expected bounded provider failure")
            assert provider.calls == expected

        reserve.reset_mock()
        reserve.side_effect = ModelProviderStatusError(429)
        provider = Provider()
        try:
            await metering.MeteredChatModel(provider, registered()).ainvoke(messages)
        except ModelProviderStatusError:
            pass
        else:
            raise AssertionError("Local admission rejection was ignored")
        assert provider.calls == 0 and reserve.await_count == 1
        reserve.side_effect = None

        for partial in (False, True):
            provider = Provider(
                [] if partial else [ModelProviderStatusError(503)],
                fail_after_chunk=partial,
            )
            chunks = []
            try:
                async with aclosing(
                    metering.MeteredChatModel(provider, registered()).astream(messages)
                ) as stream:
                    async for chunk in stream:
                        chunks.append(chunk.content)
            except ModelProviderStatusError:
                assert partial
            assert chunks == (["first"] if partial else ["first", "last"])
            assert provider.calls == (1 if partial else 2)
            assert provider.closed == provider.calls
            assert settle.await_args.args[2] == (None if partial else 3)

        provider = Provider()
        async with aclosing(
            metering.MeteredChatModel(provider, registered()).astream(messages)
        ) as stream:
            await anext(stream)
        assert provider.closed == 1 and settle.await_args.args[2] is None

    assert model_retry_delay(ModelProviderStatusError(429, retry_after=8), 1) == 8
    assert model_retry_delay(ModelProviderStatusError(503), 3) is None


async def assert_cancellation_during_model_backoff():
    session = AsyncMock()
    session.__aenter__.return_value = session
    waiting = asyncio.Event()

    async def backoff(_delay):
        waiting.set()
        await asyncio.Event().wait()

    provider = Provider([ModelProviderStatusError(503)])
    with (
        patch.object(metering, "get_session_factory", return_value=lambda: session),
        patch.object(metering.tokens, "reserve", AsyncMock()) as reserve,
        patch.object(metering.tokens, "settle", AsyncMock()) as settle,
        patch.object(metering.asyncio, "sleep", backoff),
    ):
        task = asyncio.create_task(
            metering.MeteredChatModel(provider, registered()).ainvoke(
                [HumanMessage(content="cancel")]
            )
        )
        await asyncio.wait_for(waiting.wait(), 2)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        else:
            raise AssertionError("Cancellation was swallowed")
        assert provider.calls == 1 and reserve.await_count == 1
        assert settle.await_args.args[2] is None


async def assert_concurrent_model_requests():
    """100 overlapping requests retain their own workspace and reservation."""
    active = 0
    peak = 0
    all_entered = asyncio.Event()
    reservations = {}
    settlements = {}
    session = AsyncMock()
    session.__aenter__.return_value = session

    class ConcurrentProvider(Provider):
        async def ainvoke(self, messages, **kwargs):
            nonlocal active, peak
            active += 1
            peak = max(peak, active)
            if active == 100:
                all_entered.set()
            try:
                await asyncio.wait_for(all_entered.wait(), 5)
                return await super().ainvoke(messages, **kwargs)
            finally:
                active -= 1

    async def reserve(_db, workspace, model, identity, _amount, **_kwargs):
        assert identity not in reservations
        reservations[identity] = (workspace, model)

    async def settle(_db, identity, actual):
        assert identity in reservations and identity not in settlements
        settlements[identity] = actual

    with (
        patch.object(metering, "get_session_factory", return_value=lambda: session),
        patch.object(metering.tokens, "reserve", reserve),
        patch.object(metering.tokens, "settle", settle),
    ):
        responses = await asyncio.gather(
            *(
                metering.MeteredChatModel(
                    ConcurrentProvider(),
                    registered(f"model-{index}", f"workspace-{index}"),
                ).ainvoke([HumanMessage(content=str(index))])
                for index in range(100)
            )
        )
    assert peak == 100 and active == 0
    assert [response.content for response in responses] == [
        str(index) for index in range(100)
    ]
    assert len(reservations) == len(settlements) == 100
    assert len(set(reservations.values())) == 100
    assert set(settlements.values()) == {3}
