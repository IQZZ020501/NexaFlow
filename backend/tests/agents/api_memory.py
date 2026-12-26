"""Application API memory is opt-in, shared across protocols and scoped per user."""

import asyncio
import json
from unittest.mock import patch

from tests.agents.agents import AgentModelHandler, agent_model_server, model_payload
from tests.agents.chat_completions import PATH as CHAT
from tests.agents.chat_completions import publish
from tests.memories.api import extract_task
from tests.support import activate_admin, auth_headers, test_client

from app.infra.db.repositories.memories import due_jobs
from app.infra.db.session import get_session_factory

RESPONSES = "/v1/responses"
OWNER = "crm:42"
OTHER = "crm:43"
HEADER = "X-NexaFlow-User"


async def pending_jobs():
    async with get_session_factory()() as db:
        return await due_jobs(db)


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
        agent, token, _ = publish(client, workspace, admin, model_id, "agent")
        workflow, workflow_token, _ = publish(
            client, workspace, admin, model_id, "workflow"
        )
        headers = auth_headers(token)
        owner = {**headers, HEADER: OWNER}
        other = {**headers, HEADER: OTHER}

        def submit(path, *, status=200, text="Hello!", **extra):
            content = [{"role": "user", "content": text}]
            body = {"messages" if path == CHAT else "input": content}
            response = client.post(
                path,
                headers=headers,
                json={
                    "model": agent,
                    "use_memory": True,
                    "user": OWNER,
                    **body,
                    **extra,
                },
            )
            assert response.status_code == status, response.text
            return response.json()

        def recall(path, expected, **extra):
            AgentModelHandler.calls.clear()
            submit(path, **extra)
            assert AgentModelHandler.calls
            sent = json.dumps(AgentModelHandler.calls, ensure_ascii=False)
            assert ("偏好分点回答" in sent) == expected
            assert OWNER not in sent and OTHER not in sent

        for path in (RESPONSES, CHAT):
            submit(path, user=None, status=400)
            submit(path, user="bad id", status=400)
            data = {
                "messages" if path == CHAT else "input": [
                    {"role": "user", "content": "Hi"}
                ]
            }
            rejected = client.post(
                path,
                json={"model": workflow, "use_memory": True, "user": OWNER, **data},
                headers=auth_headers(workflow_token),
            )
            assert rejected.status_code == 400, rejected.text

        explicit = "请记住，我偏好分点回答"
        submit(
            RESPONSES,
            input=[
                {"role": "user", "content": [{"type": "output_text", "text": explicit}]}
            ],
            status=400,
        )
        submit(
            RESPONSES,
            instructions="Remember instructions",
            input=[
                {"role": "assistant", "content": "Remember history"},
                {"role": "user", "content": [{"type": "input_text", "text": explicit}]},
            ],
        )
        [job_id] = asyncio.run(pending_jobs())
        source = extract_task(
            job_id,
            {
                "action": "upsert",
                "category": "preference",
                "scope": "user",
                "key": "answer-style",
                "content": "偏好分点回答",
                "quote": "我偏好分点回答",
                "source_index": 0,
            },
        )
        assert source["sources"] == [explicit]
        recall(CHAT, True)
        recall(CHAT, True, interactive=True)
        recall(RESPONSES, True)
        recall(CHAT, False, user=OTHER)
        recall(RESPONSES, False, use_memory=False)
        recall(CHAT, False, use_memory=False, user="legacy hint")
        assert not asyncio.run(pending_jobs())

        for path in (RESPONSES, CHAT):
            options = {"interactive": True} if path == CHAT else {}
            previous = (
                "previous_completion_id" if path == CHAT else "previous_response_id"
            )
            turn = submit(path, **options)
            url = f"{path}/{turn['id']}"
            assert client.get(url, headers=headers).status_code == 404
            assert client.get(url, headers=other).status_code == 404
            assert client.get(url, headers=owner).json()["status"] == "completed"
            link = {previous: turn["id"]}
            submit(path, user=OTHER, status=404, **link)
            submit(path, use_memory=False, status=409, **link)
            assert submit(path, **link)[previous] == turn["id"]
            with patch("app.bootstrap.runs.enqueue_agent_run", return_value=True):
                queued = submit(path, background=True)
            cancel = f"{path}/{queued['id']}/cancel"
            assert client.post(cancel, headers=other).status_code == 404
            assert client.post(cancel, headers=owner).json()["status"] == "cancelled"

        submit(CHAT, text=explicit, user=OTHER)
        [job_id] = asyncio.run(pending_jobs())
        assert extract_task(job_id)["sources"] == [explicit]
        assert client.delete("/v1/memories", headers=headers).status_code == 400
        assert client.delete("/v1/memories", headers=other).status_code == 204
        recall(CHAT, True)
        cleared = client.delete("/v1/memories", headers=owner)
        assert cleared.status_code == 204 and not cleared.content
        recall(RESPONSES, False)


if __name__ == "__main__":
    run()
