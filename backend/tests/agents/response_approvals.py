"""Exercise Responses confirmations with real SDK requests and durable Tool calls."""

import asyncio
import json
from copy import deepcopy
from datetime import timedelta
from unittest.mock import patch

from tests.agents.agents import agent_model_server, model_payload
from tests.agents.responses import expect_error, openai_client
from tests.support import activate_admin, auth_headers, test_client
from tests.workflows.workflows import graph

from app.domain.agents.models import AgentRunState
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.runs.leases import expire_agent_chat_waits
from app.infra.db.repositories.tools import repository as tools
from app.infra.db.repositories.workflows import repository as workflows
from app.infra.db.session import get_session_factory
from app.ports.mcp import McpCallResult, McpDiscovery


def read_only_tool(client, workspace, admin):
    discovery = McpDiscovery(
        tools=[
            {
                "name": "lookup",
                "description": "Read a topic",
                "input_schema": {
                    "type": "object",
                    "properties": {"topic": {"type": "string"}},
                    "required": ["topic"],
                },
            }
        ]
    )
    with patch(
        "app.domain.tools.mcp.service.discover_mcp_tools", return_value=discovery
    ):
        server = client.post(
            f"{workspace}/mcp-servers",
            headers=admin,
            json={
                "name": "Read-only",
                "url": "https://example.invalid/mcp",
                "bearer_token": "private value",
            },
        )
    assert server.status_code == 201, server.text
    policy = f"{workspace}/mcp-servers/{server.json()['id']}/tools/lookup/policy"
    allowed = client.put(policy, headers=admin, json={"mode": "read_only"})
    assert allowed.status_code == 200, allowed.text
    catalog = client.get(f"{workspace}/tools", headers=admin).json()
    (tool,) = [item for item in catalog if item["kind"] == "mcp"]
    return {"tool_id": tool["id"], "version_id": tool["current_version_id"]}, policy


def publish(client, workspace, admin, model_id, tool, kind):
    config = {"name": kind, "app_type": kind, "model_id": model_id}
    if kind == "agent":
        config["tools"] = [tool]
    created = client.post(f"{workspace}/agents", headers=admin, json=config)
    assert created.status_code == 201, created.text
    app_id = created.json()["id"]
    if kind == "agent":
        published = client.patch(
            f"{workspace}/agents/{app_id}", headers=admin, json={"published": True}
        )
        assert published.status_code == 200, published.text
    else:
        workflow = f"{workspace}/workflows/{app_id}"
        definition = graph()
        definition["nodes"][1]["data"] = {
            "type": "tool",
            "title": "Lookup",
            "config": {"tool": tool, "arguments": {"topic": "{{start.question}}"}},
        }
        # Parallel reads must both receive independent decisions before requeue.
        second = deepcopy(definition["nodes"][1])
        second["id"] = "other"
        second["data"]["config"]["arguments"]["topic"] = "other"
        definition["nodes"].insert(2, second)
        definition["edges"].extend(
            [
                {"id": "e3", "source": "start", "target": "other"},
                {"id": "e4", "source": "other", "target": "end"},
            ]
        )
        saved = client.put(
            f"{workflow}/definition",
            headers=admin,
            json={"expected_revision": 1, "graph": definition},
        )
        assert saved.status_code == 200, saved.text
        published = client.post(f"{workflow}/publish", headers=admin)
        assert published.status_code == 201, published.text
    return app_id


def credential(client, workspace, admin, app_id, name):
    result = client.post(
        f"{workspace}/agents/{app_id}/api-credentials",
        headers=admin,
        json={"name": name},
    )
    assert result.status_code == 201, result.text
    return result.json()["token"], result.json()["credential"]["id"]


async def latest(app_id, key_id):
    async with get_session_factory()() as db:
        (run,) = await agents.list_agent_runs(db, app_id, "api", key_id, limit=1)
        calls = await tools.list_tool_invocations(db, run.workspace_id, run.id)
        detail = await workflows.get_run_detail(db, run.id)
        deadline = detail.deadline_at if detail else run.execution_deadline_at
        assert deadline is not None
        return run, calls, deadline


async def approvals(run_id):
    async with get_session_factory()() as db:
        return [
            row.event
            for row in await agents.list_agent_run_events(db, run_id)
            if row.event.get("type") == "approval_resolved"
        ]


def decide(sdk, pending, decision, *, call_id=None):
    return sdk.responses.create(
        model=pending.model,
        previous_response_id=pending.id,
        input=[
            {
                "type": "function_call_output",
                "call_id": call_id or pending.output[0].call_id,
                "output": json.dumps({"approve": decision}),
            }
        ],
    )


def check_approval(client, sdk, other, app_id, key_id, invoke, kind):
    count = invoke.await_count
    pending = sdk.responses.create(model=app_id, input="private value")
    assert pending.status == "completed"
    (item,) = pending.output
    assert item.type == "function_call" and item.name == "approve_tool"
    assert json.loads(item.arguments)["argument_types"] == {"topic": "string"}
    assert (
        "private value" not in item.arguments
        and "example.invalid" not in item.arguments
    )
    assert invoke.await_count == count
    run, calls, deadline = asyncio.run(latest(app_id, key_id))
    assert run.application_snapshot.get("responses")
    assert run.requested_by_user_id is None and run.consumer_id == key_id
    # No fallback route can disclose the Run's private tool arguments.
    native = f"/api/v1/{kind}-api/{app_id}/runs/{run.id}"
    for path in (native, f"{native}/stream"):
        detail = client.get(path, headers=auth_headers(sdk.api_key))
        assert detail.status_code == 404, detail.text
    assert len(calls) == (2 if kind == "workflow" else 1)
    assert all(call.status == "awaiting_approval" for call in calls)
    with expect_error(404):
        decide(other, pending, True)
    for invalid in ("true", 1, None):
        with expect_error(400):
            decide(sdk, pending, invalid)
    assert invoke.await_count == count
    reply = decide(sdk, pending, True)
    assert reply.status == "completed" and reply.previous_response_id == pending.id
    with expect_error(409):
        decide(sdk, pending, True)
    if kind == "workflow":
        assert reply.output[0].name == "approve_tool"
        assert reply.output[0].call_id != item.call_id
        assert reply.completed_at >= reply.created_at
        with expect_error(409):
            decide(sdk, reply, True, call_id=item.call_id)
        assert invoke.await_count == count
        reply = decide(sdk, reply, True)
        assert reply.status == "completed" and reply.output_text == "done"
    else:
        assert reply.output_text == "Completed."
    assert sdk.responses.retrieve(pending.id).output == [item]
    assert invoke.await_count == count + len(calls)
    current, resolved, after = asyncio.run(latest(app_id, key_id))
    assert run.id == current.id and after == deadline
    assert [entry.id for entry in resolved] == [entry.id for entry in calls]
    for invocation in resolved:
        assert invocation.status == "succeeded"
        assert invocation.approved_by_user_id is None and invocation.approved_at is None
    decisions = asyncio.run(approvals(current.id))
    assert len(decisions) == len(calls)
    assert all(
        event.get("api_credential_id") == key_id and event.get("decision") == "approved"
        for event in decisions
    )


async def expire(run_id):
    async with get_session_factory()() as db:
        state = await db.get(AgentRunState, run_id)
        assert state is not None
        state.execution_deadline_at = utc_now() - timedelta(seconds=1)
        await db.commit()


async def sweep(run_id):
    async with get_session_factory()() as db:
        assert run_id in await expire_agent_chat_waits(db, utc_now(), run_id=run_id)
        await db.commit()


def check_agent(sdk, app_id, key_id, invoke):
    count = invoke.await_count
    pending = sdk.responses.create(model=app_id, input="Reject the call")
    rejected = decide(sdk, pending, False)
    assert rejected.output_text == "Completed."
    _, calls, _ = asyncio.run(latest(app_id, key_id))
    assert calls[0].status == "rejected" and calls[0].approved_by_user_id is None
    assert invoke.await_count == count
    pending = sdk.responses.create(model=app_id, input="Expire the call")
    run, _, _ = asyncio.run(latest(app_id, key_id))
    asyncio.run(expire(run.id))
    with expect_error(409):
        decide(sdk, pending, True)
    asyncio.run(sweep(run.id))
    assert sdk.responses.retrieve(pending.id).status == "failed"

    # Polling must not offer an expired approval between periodic sweeps.
    pending = sdk.responses.create(model=app_id, input="Expire before polling")
    run, _, _ = asyncio.run(latest(app_id, key_id))
    asyncio.run(expire(run.id))
    failed = sdk.responses.retrieve(pending.id)
    assert failed.status == "failed" and failed.error and not failed.output
    assert failed.completed_at is None
    assert sdk.responses.retrieve(pending.id) == failed
    assert invoke.await_count == count
    reply = sdk.chat.completions.create(
        model=app_id, messages=[{"role": "user", "content": "Normal API run"}]
    )
    assert reply.choices[0].message.content == "Completed."
    assert invoke.await_count == count + 1
    run, _, _ = asyncio.run(latest(app_id, key_id))
    assert "responses" not in run.application_snapshot

    # Even a second user of the same application key cannot approve this call.
    chat = sdk.chat.completions
    waiting = chat.create(
        model=app_id,
        messages=[{"role": "user", "content": "Check this tool"}],
        user="crm:1",
        extra_body={"interactive": True, "use_memory": True},
    )
    choice = waiting.choices[0]
    assert choice.finish_reason == "tool_calls"
    (call,) = choice.message.tool_calls
    assert call.function.name == "approve_tool"

    def reject(user):
        return chat.create(
            model=app_id,
            messages=[
                {
                    "role": "tool",
                    "tool_call_id": call.id,
                    "content": '{"approve":false}',
                }
            ],
            user=user,
            extra_body={"previous_completion_id": waiting.id},
        )

    with expect_error(404):
        reject("crm:2")
    assert reject("crm:1").choices[0].message.content == "Completed."
    assert invoke.await_count == count + 1
    _, calls, _ = asyncio.run(latest(app_id, key_id))
    assert calls[0].status == "rejected"


def run():
    with (
        test_client() as client,
        agent_model_server() as model_url,
        patch(
            "app.application.tools.runtime.adapters.mcp.call_mcp_tool",
            return_value=McpCallResult(content=[], structured_content={"result": "ok"}),
        ) as invoke,
    ):
        login, workspace_id = activate_admin(client)
        admin = auth_headers(login)
        workspace = f"/api/v1/workspaces/{workspace_id}"
        model = client.post(
            f"{workspace}/models", headers=admin, json=model_payload(model_url)
        )
        assert model.status_code == 201, model.text
        tool, policy = read_only_tool(client, workspace, admin)
        for kind in ("agent", "workflow"):
            app_id = publish(client, workspace, admin, model.json()["id"], tool, kind)
            token, key_id = credential(client, workspace, admin, app_id, "First")
            second, _ = credential(client, workspace, admin, app_id, "Second")
            with (
                openai_client(client, token) as sdk,
                openai_client(client, second) as other,
            ):
                check_approval(client, sdk, other, app_id, key_id, invoke, kind)
                if kind == "agent":
                    check_agent(sdk, app_id, key_id, invoke)
                else:
                    count = invoke.await_count
                    waiting = sdk.responses.create(model=app_id, input="Policy change")
                    changed = client.put(
                        policy, headers=admin, json={"mode": "approval_required"}
                    )
                    assert changed.status_code == 200, changed.text
                    with expect_error(409):
                        decide(sdk, waiting, True)
                    with expect_error(409):
                        sdk.responses.create(model=app_id, input="Forbidden")
                    assert invoke.await_count == count


if __name__ == "__main__":
    run()
