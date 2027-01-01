"""Check both OpenAI streams before the Agent or Workflow worker can finish."""

import asyncio
import json
from dataclasses import replace
from functools import partial
from unittest.mock import patch

import httpx
from langchain_core.messages import AIMessageChunk
from openai import APIError, AsyncOpenAI
from tests.agents.agent_access import agent_model_server, model_payload
from tests.agents.agents import GatedStreamingProvider
from tests.agents.chat_completions import publish
from tests.support import activate_admin, auth_headers, settings, test_client
from tests.workflows.workflows import graph

from app.application.agents.runs import executor as agent_executor
from app.application.workflows.nodes import executor as workflow_executor
from app.bootstrap.runs import enqueue_agent_run
from app.infra.agents.live_stream import AgentLiveStreamPublisher, AgentLiveStreamReader


class GatedProvider(GatedStreamingProvider):
    def astream(self, _messages, **_kwargs):
        # Workflow nodes also pass per-call model parameters.
        return super().astream(_messages)


class SearchProvider(GatedStreamingProvider):
    def bind_tools(self, tools, **_kwargs):
        assert "web_search" in {tool.name for tool in tools}
        return self

    async def astream(self, _messages):
        yield AIMessageChunk(content="Let me check.")
        self.chunk_emitted.set()
        await self.finish.wait()
        yield AIMessageChunk(
            content="",
            tool_calls=[
                {"id": "call-1", "name": "web_search", "args": {"query": "news"}}
            ],
            response_metadata={"finish_reason": "tool_calls"},
        )


async def check_live(
    app, token, model, executor, responses, interrupted=False, *, search=False
):
    provider_cls = SearchProvider if search else GatedProvider
    provider = provider_cls(asyncio.Event(), asyncio.Event())
    live = asyncio.Queue()

    async def publish_delta(_publisher, event):
        if event.get("delta") == "Live":
            # The native stream also carries internal events for the console.
            await live.put(
                {**event, "type": "reasoning_delta", "delta": "private reasoning"}
            )
            if interrupted:
                await live.put({**event, "delta": "Previous draft"})
                await live.put({**event, "type": "answer_reset"})
                return
        await live.put(event)

    async def read_delta(_reader, after, block_ms):
        try:
            event = await asyncio.wait_for(live.get(), block_ms / 1000)
        except TimeoutError:
            return []
        if search and event.get("type") == "answer_delta":
            # Deliver the draft and the later retraction in separate batches.
            provider.finish.set()
        return [(f"{int((after or '0-0').split('-')[0]) + 1}-0", event)]

    async def observe(scope, receive, send):
        # ASGITransport buffers the whole body. Inspect each frame at send()
        # so a terminal answer split into chunks cannot pass this test.
        worker = None

        async def forward(message):
            nonlocal worker
            await send(message)
            if message["type"] == "http.response.start":
                assert message["status"] == 200
                assert dict(message["headers"])[b"x-accel-buffering"] == b"no"
                # Delay eager delivery until the client has opened the stream.
                dispatch.assert_awaited_once()
                call = dispatch.await_args
                assert call is not None
                worker = tasks.create_task(enqueue_agent_run(*call.args, **call.kwargs))
                await provider.chunk_emitted.wait()
                return
            if message["type"] != "http.response.body":
                return
            assert b"private reasoning" not in message["body"]
            if provider.finish.is_set():
                return
            for line in message["body"].splitlines():
                if not line.startswith(b"data: "):
                    continue
                event = json.loads(line[6:])
                if responses:
                    if event["type"] != "response.output_text.delta":
                        continue
                    text = event["delta"]
                else:
                    text = event["choices"][0]["delta"].get("content")
                if text:
                    assert text == ("Previous draft" if interrupted else "Live")
                    assert message["more_body"]
                    assert worker is not None and not worker.done()
                    provider.finish.set()
                    await worker

        await app(scope, receive, forward)

    async with (
        asyncio.timeout(10),
        asyncio.TaskGroup() as tasks,
        AsyncOpenAI(
            api_key=token,
            base_url="https://test.invalid/v1",
            http_client=httpx.AsyncClient(transport=httpx.ASGITransport(app=observe)),
            max_retries=0,
        ) as sdk,
    ):
        with (
            patch(
                "app.bootstrap.runs.enqueue_agent_run", return_value=True
            ) as dispatch,
            patch.object(executor, "build_chat_model", return_value=provider),
            patch.object(AgentLiveStreamPublisher, "start"),
            patch.object(AgentLiveStreamPublisher, "publish", new=publish_delta),
            patch.object(AgentLiveStreamReader, "read", new=read_delta),
        ):
            if responses:
                async with sdk.responses.stream(model=model, input="Hello") as stream:
                    events = [event async for event in stream]
                    if interrupted:
                        assert events[-1].type == "error"
                        assert not any(e.type == "response.completed" for e in events)
                        return
                    final = await stream.get_final_response()
                if search:
                    assert not any(
                        e.type == "response.output_text.delta" for e in events
                    )
                    (approval,) = final.output
                    assert (
                        approval.type == "function_call"
                        and approval.name == "approve_tool"
                    )
                    return
                assert final.output_text == "Live answer."
                assert sum(e.type == "response.output_item.added" for e in events) == 1
                assert sum(e.type == "response.content_part.added" for e in events) == 1
                deltas = [
                    e.delta for e in events if e.type == "response.output_text.delta"
                ]
            else:
                chunks = await sdk.chat.completions.create(
                    model=model,
                    messages=[{"role": "user", "content": "Hello"}],
                    stream=True,
                )
                try:
                    events = [chunk async for chunk in chunks]
                except APIError as exc:
                    assert interrupted and "Application run did not succeed" in str(exc)
                    return
                assert not interrupted
                assert events[-1].choices[0].finish_reason == "stop"
                deltas = [e.choices[0].delta.content or "" for e in events]
            assert provider.finish.is_set()
            assert "".join(deltas) == "Live answer."


def publish_llm(client, path, admin):
    definition = graph()
    definition["nodes"][1]["data"] = {
        "type": "llm",
        "title": "Answer",
        "config": {"prompt": "{{start.question}}"},
    }
    definition["nodes"][-1]["data"]["config"]["outputs"] = {"result": "{{value.text}}"}
    saved = client.put(
        f"{path}/definition",
        headers=admin,
        json={"expected_revision": 2, "graph": definition},
    )
    assert saved.status_code == 200, saved.text
    published = client.post(f"{path}/publish", headers=admin)
    assert published.status_code == 201, published.text


def check_streams(*, search=False):
    with test_client() as client, agent_model_server() as base:
        login, workspace_id = activate_admin(client)
        admin = auth_headers(login)
        workspace = f"/api/v1/workspaces/{workspace_id}"
        registered = client.post(
            f"{workspace}/models", headers=admin, json=model_payload(base)
        )
        assert registered.status_code == 201, registered.text
        assert client.portal is not None
        for kind, executor in (
            ("agent", agent_executor),
            ("workflow", workflow_executor),
        ):
            model, token, _ = publish(
                client, workspace, admin, registered.json()["id"], kind
            )
            if search:
                client.portal.call(
                    partial(check_live, search=True),
                    client.app,
                    token,
                    model,
                    executor,
                    True,
                )
                return
            if kind == "workflow":
                publish_llm(client, f"{workspace}/workflows/{model}", admin)
            for responses in (True, False):
                client.portal.call(
                    check_live, client.app, token, model, executor, responses
                )
                if kind == "agent":
                    client.portal.call(
                        check_live, client.app, token, model, executor, responses, True
                    )


def run():
    check_streams()
    configured = replace(settings(), searxng_url="https://search.example.org")
    with patch("tests.support.settings", return_value=configured):
        check_streams(search=True)


if __name__ == "__main__":
    run()
