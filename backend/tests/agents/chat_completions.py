"""OpenAI SDK against published Agent and Workflow Runs on the local test app."""

import json
from unittest.mock import patch

import httpx
from openai import OpenAI
from tests.agents.agent_access import agent_model_server, model_payload
from tests.support import activate_admin, auth_headers, test_client
from tests.workflows.workflows import graph

from app.infra.security.agent_rate_limit import AgentRateLimitExceeded

PATH = "/v1/chat/completions"
MESSAGES = [{"role": "user", "content": "Hello!"}]


def publish(client, workspace, admin, model_id, kind):
    response = client.post(
        f"{workspace}/agents",
        headers=admin,
        json={"name": kind, "app_type": kind, "model_id": model_id},
    )
    assert response.status_code == 201, response.text
    app_id = response.json()["id"]
    management = f"{workspace}/agents/{app_id}"
    if kind == "workflow":
        workflow = f"{workspace}/workflows/{app_id}"
        definition = graph()
        definition["nodes"][-1]["data"]["config"]["outputs"] = {
            "result": "{{start.question}}"
        }
        saved = client.put(
            f"{workflow}/definition",
            headers=admin,
            json={"expected_revision": 1, "graph": definition},
        )
        assert saved.status_code == 200, saved.text
        result = client.post(f"{workflow}/publish", headers=admin)
        assert result.status_code == 201, result.text
    else:
        result = client.patch(management, headers=admin, json={"published": True})
        assert result.status_code == 200, result.text
    credential = client.post(
        f"{management}/api-credentials", headers=admin, json={"name": "Chat"}
    )
    assert credential.status_code == 201, credential.text
    return app_id, credential.json()["token"], credential.json()["credential"]["id"]


def check_sdk(client, model, token, expected):
    # The installed Starlette TestClient uses httpx2. Bridge only the transport
    # so the actual OpenAI SDK encodes requests and parses both response modes.
    def forward(request: httpx.Request):
        assert request.url.path == PATH
        response = client.post(
            PATH, content=request.content, headers=dict(request.headers)
        )
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        if json.loads(request.content).get("stream"):
            assert response.headers["content-type"].startswith("text/event-stream")
            assert response.text.endswith("data: [DONE]\n\n")
            assert (
                "reasoning" not in response.text and "tool_calls" not in response.text
            )
        return httpx.Response(
            response.status_code,
            content=response.content,
            headers=dict(response.headers),
        )

    with OpenAI(
        api_key=token,
        base_url="https://test.invalid/v1",
        http_client=httpx.Client(transport=httpx.MockTransport(forward)),
        max_retries=0,
    ) as sdk:
        reply = sdk.chat.completions.create(
            model=model, messages=[{"role": "user", "content": "Hello!"}]
        )
        assert reply.model == model and reply.object == "chat.completion"
        assert reply.choices[0].message.content == expected
        assert reply.choices[0].finish_reason == "stop"
        chunks = list(
            sdk.chat.completions.create(
                model=model,
                messages=[{"role": "user", "content": "Hello!"}],
                stream=True,
                stream_options={"include_usage": True},
            )
        )
        assert all(
            c.model == model and c.object == "chat.completion.chunk" for c in chunks
        )
        assert len({c.id for c in chunks}) == 1 and chunks[0].id != reply.id
        assert chunks[0].choices[0].delta.role == "assistant"
        assert chunks[-2].choices[0].finish_reason == "stop"
        assert not chunks[-1].choices and chunks[-1].usage == reply.usage
        assert (
            "".join(c.choices[0].delta.content or "" for c in chunks[:-1]) == expected
        )


def check_workflow_interaction(client, workspace, admin, workflow, token):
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
                },
            ],
            "form_content_format": "Fill {{ form }}",
        },
    }
    workflow_base = f"{workspace}/workflows/{workflow}"
    saved = client.put(
        f"{workflow_base}/definition",
        headers=admin,
        json={"expected_revision": 2, "graph": definition},
    )
    assert saved.status_code == 200, saved.text
    published = client.post(f"{workflow_base}/publish", headers=admin)
    assert published.status_code == 201, published.text
    response = client.post(
        PATH,
        headers=auth_headers(token),
        json={"model": workflow, "messages": MESSAGES},
    )
    assert response.status_code == 406, response.text
    assert response.json()["error"]["code"] == "interaction_required"
    latest = client.get(f"{workspace}/agents/{workflow}/logs", headers=admin)
    assert latest.status_code == 200, latest.text
    assert latest.json()["items"][0]["status"] == "cancelled", latest.text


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
        body = {"model": agent, "messages": MESSAGES}
        headers = auth_headers(token)
        for invalid in ({}, admin, auth_headers(workflow_token)):
            response = client.post(PATH, headers=invalid, json=body)
            assert response.status_code == 401, response.text
            assert response.json()["error"]["code"] == "invalid_api_key"
        for invalid_payload in (
            {"messages": []},
            {"messages": [{"role": "user", "content": " "}]},
            {"messages": [{"role": "user", "content": "a\u0000b"}]},
            {"messages": [{"role": "assistant", "content": "Hi!"}]},
            {"messages": [{"role": "user", "content": [{"type": "image_url"}]}]},
            {"messages": [{"role": "user", "content": "x" * 2000}] * 2},
            {"n": 2},
            {"stream_options": {"include_usage": True}},
            {"tools": [{"type": "function", "secret": "private value"}]},
            {"approval_mode": "full_access"},
        ):
            response = client.post(
                PATH, headers=headers, json={**body, **invalid_payload}
            )
            assert response.status_code == 400, response.text
            assert response.json()["error"]["type"] == "invalid_request_error"
            assert "private value" not in response.text
        with patch(
            "app.application.agents.access.service.enforce_external_agent_rate_limit",
            side_effect=AgentRateLimitExceeded(21),
        ):
            response = client.post(PATH, headers=headers, json=body)
            assert (
                response.status_code == 429 and response.headers["retry-after"] == "21"
            )

        check_sdk(client, agent, token, "Completed.")
        check_sdk(client, workflow, workflow_token, "Hello!")
        previous = [
            {"role": "system", "content": "Speak briefly."},
            {"role": "user", "content": "One"},
            {"role": "assistant", "content": "Two"},
            {"role": "user", "content": [{"type": "text", "text": "Three"}]},
        ]
        response = client.post(
            PATH,
            headers=auth_headers(workflow_token),
            json={"model": workflow, "messages": previous, "user": "someone-else"},
        )
        assert response.status_code == 200, response.text
        assert response.json()["choices"][0]["message"]["content"] == (
            "system: Speak briefly.\n\nuser: One\n\nassistant: Two\n\nuser: Three"
        )

        original = "长文本 \u2028 hello!\n" * 180 + "done"
        response = client.post(
            PATH,
            headers=auth_headers(workflow_token),
            json={
                "model": workflow,
                "stream": True,
                "messages": [{"role": "user", "content": original}],
            },
        )
        frames = [
            json.loads(line.removeprefix("data: "))
            for line in response.text.splitlines()
            if line.startswith("data: ") and line != "data: [DONE]"
        ]
        assert len(frames) > 3 and all("usage" not in frame for frame in frames)
        assert (
            "".join(frame["choices"][0]["delta"].get("content", "") for frame in frames)
            == original
        )
        check_workflow_interaction(client, workspace, admin, workflow, workflow_token)

        with patch(
            "app.application.chat_completions.published.runs.get_agent_run_poll_state",
            return_value=("failed", None),
        ):
            failed = client.post(PATH, headers=headers, json=body)
            assert (
                failed.status_code == 502
                and failed.headers["x-should-retry"] == "false"
            )
            stream = client.post(PATH, headers=headers, json={**body, "stream": True})
            assert stream.status_code == 200 and "run_failed" in stream.text
            assert "[DONE]" not in stream.text

        revoked = client.delete(
            f"{workspace}/agents/{agent}/api-credentials/{key_id}",
            headers=admin,
        )
        assert revoked.status_code == 204, revoked.text
        assert client.post(PATH, headers=headers, json=body).status_code == 401


if __name__ == "__main__":
    run()
