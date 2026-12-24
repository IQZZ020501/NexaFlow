"""Responses and model discovery through the OpenAI SDK and real local Runs."""

import asyncio
import json
from contextlib import contextmanager
from datetime import timedelta
from unittest.mock import patch

import httpx
from openai import APIStatusError, OpenAI
from openai.types.responses import Response
from tests.agents.agent_access import agent_model_server, model_payload
from tests.agents.chat_completions import publish
from tests.support import activate_admin, auth_headers, test_client
from tests.workflows.workflows import graph

from app.bootstrap.runs import enqueue_agent_run
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.session import get_session_factory


def openai_client(client, token: str) -> OpenAI:
    # Bridge httpx to Starlette's httpx2 transport. Keep the real SDK's request
    # encoder, SSE state machine and HTTP error handling in the test.
    def forward(request: httpx.Request) -> httpx.Response:
        response = client.request(
            request.method,
            request.url.raw_path.decode("ascii"),
            content=request.content,
            headers=dict(request.headers),
        )
        if response.status_code == 200 and request.url.path.startswith("/v1/responses"):
            assert response.headers["cache-control"] == "no-store"
            if request.content and json.loads(request.content).get("stream"):
                assert response.headers["content-type"].startswith("text/event-stream")
            else:
                # The SDK normally tolerates missing fields when parsing a response.
                Response.model_validate_json(response.content)
        return httpx.Response(
            response.status_code,
            content=response.content,
            headers=dict(response.headers),
        )

    return OpenAI(
        api_key=token,
        base_url="https://test.invalid/v1",
        http_client=httpx.Client(transport=httpx.MockTransport(forward)),
        max_retries=0,
    )


@contextmanager
def expect_error(status):
    try:
        yield
    except APIStatusError as exc:
        assert exc.status_code == status, exc
        assert exc.response.json()["error"]["message"]
        assert "private value" not in exc.response.text
    else:
        raise AssertionError(f"Expected HTTP {status}")


def check_sdk(sdk, model, question, expected, kind):
    models = sdk.models.list()
    assert [item.id for item in models.data] == [model]
    details = sdk.models.retrieve(model)
    assert details.object == "model" and details == models.data[0]
    assert details.name == kind and details.application_type == kind

    reply = sdk.responses.create(model=model, input=question)
    assert reply.object == "response" and reply.model == model
    assert reply.status == "completed" and reply.output_text == expected
    assert reply.output[0].role == "assistant"
    assert sdk.responses.retrieve(reply.id).output == reply.output
    with expect_error(400):
        sdk.responses.cancel(reply.id)

    with sdk.responses.stream(
        model=model,
        input=[{"role": "user", "content": [{"type": "input_text", "text": question}]}],
    ) as stream:
        events = list(stream)
        final = stream.get_final_response()
    assert events[0].type == "response.created"
    assert events[-1].type == "response.completed"
    sequences = [event.sequence_number for event in events]
    assert sequences == sorted(set(sequences))
    assert events[0].response.id == final.id != reply.id
    deltas = [
        event.delta for event in events if event.type == "response.output_text.delta"
    ]
    assert "".join(deltas) == final.output_text == expected
    assert sdk.responses.retrieve(final.id).output_text == expected

    continued = sdk.responses.create(
        model=model, previous_response_id=reply.id, input="Follow up"
    )
    assert continued.previous_response_id == reply.id != continued.id
    assert continued.status == "completed" and continued.output_text
    assert sdk.responses.retrieve(continued.id).previous_response_id == reply.id
    with expect_error(409):
        sdk.responses.create(model=model, previous_response_id=reply.id, input="Branch")
    return reply.id


def check_foreground_poll(sdk, model):
    # Delay actual execution until the HTTP observer has seen a queued Run.
    read_state = runs.get_agent_run_poll_state

    async def deliver(db, run_id):
        state = await read_state(db, run_id)
        if state and state[0] == "queued_v2":
            await db.rollback()
            assert dispatch.await_args is not None
            await enqueue_agent_run(
                *dispatch.await_args.args, **dispatch.await_args.kwargs
            )
        return state

    with (
        patch("app.bootstrap.runs.enqueue_agent_run", return_value=True) as dispatch,
        patch.object(runs, "get_agent_run_poll_state", side_effect=deliver) as poll,
    ):
        reply = sdk.responses.create(model=model, input="Delayed")
    assert reply.status == "completed" and reply.output_text == "Completed."
    assert poll.await_count >= 2


async def claim(run_id):
    async with get_session_factory()() as db:
        now = utc_now()
        assert await runs.claim_agent_run(
            db,
            run_id,
            "test-worker",
            now,
            now + timedelta(minutes=1),
            generation="unified",
        )
        await db.commit()


def check_background(sdk, model, other):
    done = sdk.responses.create(model=model, input="Background", background=True)
    retrieved = sdk.responses.retrieve(done.id)
    assert retrieved.background and retrieved.status == "completed"
    assert retrieved.output_text == "Completed."

    # Stop only delivery so the eager test worker leaves a persisted queued Run.
    with patch("app.bootstrap.runs.enqueue_agent_run", return_value=True) as dispatch:
        queued = sdk.responses.create(model=model, input="Cancel", background=True)
        dispatch.assert_awaited_once()
    assert queued.status == "queued" and not queued.output
    with expect_error(404):
        other.responses.cancel(queued.id)
    assert sdk.responses.retrieve(queued.id).status == "queued"
    assert dispatch.await_args is not None
    asyncio.run(claim(dispatch.await_args.args[0]))
    assert sdk.responses.retrieve(queued.id).status == "in_progress"
    with expect_error(409):
        sdk.responses.create(model=model, previous_response_id=queued.id, input="Wait")
    cancelled = sdk.responses.cancel(queued.id)
    assert cancelled.id == queued.id and cancelled.status == "cancelled"
    assert sdk.responses.retrieve(queued.id).status == "cancelled"
    assert sdk.responses.cancel(queued.id).status == "cancelled"


def check_form(client, workspace, admin, sdk, model, other):
    definition = graph()
    definition["nodes"][1]["data"] = {
        "type": "form-node",
        "title": "Form",
        "config": {
            "form_field_list": [
                {
                    "variable": "name",
                    "name": "Name",
                    "type": "input",
                    "is_required": True,
                }
            ],
            "form_content_format": "Enter name {{ form }}",
        },
    }
    definition["nodes"][-1]["data"]["config"]["outputs"] = {"result": "{{value.name}}"}
    workflow = f"{workspace}/workflows/{model}"
    saved = client.put(
        f"{workflow}/definition",
        headers=admin,
        json={"expected_revision": 2, "graph": definition},
    )
    assert saved.status_code == 200, saved.text
    published = client.post(f"{workflow}/publish", headers=admin)
    assert published.status_code == 201, published.text

    with sdk.responses.stream(model=model, input="Ask") as stream:
        events = list(stream)
        pending = stream.get_final_response()
    assert events[-1].type == "response.completed"
    assert pending.status == "completed"
    (call,) = pending.output
    assert call.type == "function_call" and call.name == "submit_form"
    arguments = json.loads(call.arguments)
    assert "Enter name" in arguments["content"]
    assert arguments["fields"][0]["variable"] == "name"
    assert (
        "".join(
            event.delta
            for event in events
            if event.type == "response.function_call_arguments.delta"
        )
        == call.arguments
    )

    def submit(api, output):
        return api.responses.create(
            model=model,
            previous_response_id=pending.id,
            input=[
                {
                    "type": "function_call_output",
                    "call_id": call.call_id,
                    "output": output,
                }
            ],
        )

    valid = json.dumps({"name": "Ada"})
    with expect_error(404):
        submit(other, valid)
    for invalid in (
        "not JSON",
        "[]",
        "{}",
        '{"name":false}',
        '{"name":"one","name":"two"}',
        '{"name":NaN}',
        '{"name":[]}',
        '{"extra":"private value"}',
    ):
        with expect_error(400):
            submit(sdk, invalid)
    resumed = submit(sdk, valid)
    assert resumed.status == "completed" and resumed.output_text == "Ada"
    assert resumed.id != pending.id and resumed.previous_response_id == pending.id
    with expect_error(409):
        submit(sdk, valid)
    (stored,) = sdk.responses.retrieve(pending.id).output
    # The SDK's stream helper adds a parsed_arguments field to function calls.
    assert stored.model_dump(exclude_none=True) == call.model_dump(exclude_none=True)
    assert sdk.responses.retrieve(resumed.id).output_text == "Ada"


def check_invalid_requests(sdk, model):
    for invalid in (
        {"input": " "},
        {"input": "a\x00b"},
        {"input": []},
        {"input": [{"role": "user", "content": [{"type": "input_image"}]}]},
        {
            "input": [
                {"type": "function_call_output", "call_id": "call_1", "output": "{}"}
            ]
        },
        {"input": "x" * 4001},
        {"stream": True, "background": True},
        {"store": False},
        {"tools": [{"type": "function", "name": "private value"}]},
        {"extra_body": {"approval_mode": "full_access"}},
    ):
        with expect_error(400):
            sdk.responses.create(**{"model": model, "input": "Hello", **invalid})


def run():
    with test_client() as client, agent_model_server() as model_base:
        login, workspace_id = activate_admin(client)
        admin = auth_headers(login)
        workspace = f"/api/v1/workspaces/{workspace_id}"
        model = client.post(
            f"{workspace}/models", headers=admin, json=model_payload(model_base)
        )
        assert model.status_code == 201, model.text
        model_id = model.json()["id"]
        agent, token, key_id = publish(client, workspace, admin, model_id, "agent")
        workflow, workflow_token, _ = publish(
            client, workspace, admin, model_id, "workflow"
        )
        second = client.post(
            f"{workspace}/agents/{workflow}/api-credentials",
            headers=admin,
            json={"name": "Second"},
        )
        assert second.status_code == 201, second.text
        with (
            openai_client(client, token) as agent_api,
            openai_client(client, workflow_token) as workflow_api,
            openai_client(client, second.json()["token"]) as second_api,
        ):
            check_invalid_requests(agent_api, agent)
            agent_response = check_sdk(
                agent_api, agent, "Hello!", "Completed.", "agent"
            )
            question = "长文本 \u2028 hello!\n" * 120 + "done"
            workflow_response = check_sdk(
                workflow_api, workflow, question, question, "workflow"
            )
            for other in (agent_api, second_api):
                with expect_error(404):
                    other.responses.retrieve(workflow_response)
            with expect_error(404):
                second_api.responses.create(
                    model=workflow, previous_response_id=workflow_response, input="Next"
                )
            with expect_error(404):
                agent_api.models.retrieve(workflow)
            check_foreground_poll(agent_api, agent)
            check_background(agent_api, agent, workflow_api)
            check_form(client, workspace, admin, workflow_api, workflow, second_api)

            revoked = client.delete(
                f"{workspace}/agents/{agent}/api-credentials/{key_id}", headers=admin
            )
            assert revoked.status_code == 204, revoked.text
            with expect_error(401):
                agent_api.responses.retrieve(agent_response)
            with expect_error(401):
                agent_api.models.list()
            with expect_error(401):
                agent_api.responses.create(model=agent, input="After revocation")


if __name__ == "__main__":
    run()
