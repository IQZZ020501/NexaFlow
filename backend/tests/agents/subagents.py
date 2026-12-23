"""Chat delegation through the real queue, checkpoint and tool ledger."""

import asyncio
import json
from dataclasses import replace
from datetime import timedelta
from unittest.mock import AsyncMock, patch

import tests.support  # noqa: F401
from langchain_core.messages import ToolMessage
from tests.agents.agents import (
    StreamingProvider,
    agent_model_server,
    agents_url,
    model_payload,
)
from tests.agents.interactive import _call, _current, _drive
from tests.support import activate_admin, auth_headers, test_client
from tests.support import settings as test_settings

from app.application.agents.runs.children import reconcile_workflow_agent_children
from app.application.agents.runs.snapshots import AgentRuntimePolicy
from app.application.agents.tools.builder import knowledge_source_ref
from app.domain.agents.models import AgentRunState
from app.domain.agents.runtime import AgentToolBusy
from app.domain.agents.subagents import can_delegate, delegated_run
from app.domain.tools.catalog.web_search import build_web_search_tool
from app.domain.tools.runtime import build_tool_snapshot, tool_snapshot_payload
from app.entities.agents import AgentToolCall
from app.entities.defaults import utc_now
from app.entities.tools import ToolSource
from app.infra.config.admission import admission_limits
from app.infra.db.repositories.agents import repository
from app.infra.db.repositories.runs.admission import candidates
from app.infra.db.session import get_session_factory
from app.ports.llm import ModelCompletion, ModelToolCall
from app.schemas.agents.subagents import SpawnAgent


def _spawn(count):
    return ModelCompletion(
        "",
        tuple(
            ModelToolCall(
                f"spawn-{i}",
                "spawn_agent",
                json.dumps({"role": f"Review {i}", "task": f"Inspect {i}"}),
            )
            for i in range(count)
        ),
        "tool_calls",
    )


def _provider(*steps):
    return StreamingProvider(list(steps), [[] for _ in steps])


def _answer(text):
    return ModelCompletion(text, (), "stop")


def _read_run(identity):
    run = asyncio.run(_current(identity))
    assert run is not None
    return run


async def _children(parent):
    async with get_session_factory()() as db:
        return await repository.list_agent_child_runs(
            db, parent.workspace_id, parent.id
        )


async def _ready():
    async with get_session_factory()() as db:
        return [
            row.run_id
            for row in await candidates(
                db, utc_now(), admission_limits(test_settings())
            )
        ]


def _start(client, base, owner):
    response = client.post(
        f"{base}/runs", headers=owner, json={"goal": "Private parent context"}
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _join(client, base, owner, enqueue):
    identity = _start(client, base, owner)
    provider = _provider(_spawn(5), _call("wait_agent", {}), _answer("Synthesis"))
    enqueue.reset_mock()
    outcome = _drive(identity, provider)
    parent = _read_run(identity)
    assert outcome == "awaiting_child", (outcome, parent.status, parent.last_error)
    assert parent.status == "awaiting_child_v2" and not parent.worker_task_id
    assert parent.attempts == 0 and parent.checkpoint["turn"] == 2
    assert can_delegate(parent)
    for other in (
        replace(parent, access_source="api"),
        replace(parent, access_source="automation"),
        replace(parent, application_snapshot={}),
    ):
        assert not can_delegate(other)
    children = asyncio.run(_children(parent))
    assert len(children) == enqueue.await_count == 4
    assert len(asyncio.run(_ready())) == 2
    url = f"{base}/runs/{identity}"
    loaded = client.get(url, headers=owner).json()
    assert loaded["status"] == "awaiting_child", loaded
    events = loaded.get("events", loaded.get("progress"))
    assert (
        sum(
            step["status"] == "running" and step["tool_name"] == "spawn_agent"
            for step in events
        )
        == 4
    )
    listing = client.get(f"{base}/runs", headers=owner)
    listing.raise_for_status()
    page = listing.json()
    items = page["items"] if isinstance(page, dict) else page
    visible = {item["id"] for item in items}
    assert identity in visible and visible.isdisjoint(child.id for child in children)
    for index, child in enumerate(children):
        assert child.depth == 1 and not can_delegate(child)
        assert child.conversation_id != parent.conversation_id
        assert child.execution_deadline_at == parent.execution_deadline_at
        assert (
            child.consumer_id == parent.consumer_id
            and child.execution_user_id == parent.execution_user_id
        )
        assert child.model_runtime_snapshot == parent.model_runtime_snapshot
        assert (child.max_turns, child.max_tool_calls) == (8, 12)
        assert not child.tool_snapshots and not child.skill_snapshots
        assert (
            not {"project", "user_memory", "interactive_tools", "execution_profile"}
            & child.application_snapshot.keys()
        )
        assert client.get(f"{base}/runs/{child.id}", headers=owner).status_code == 404
        # One task fails. Its siblings still finish and the parent sees the failure.
        text = f"Finding {index}" if index else ""
        if index in (1, 2):
            text += "x" * 4100
        model = _provider(_answer(text))
        assert _drive(child.id, model) == "finished"
        assert "Private parent context" not in str(model.requests)
        if index < 3:
            assert not asyncio.run(
                reconcile_workflow_agent_children(child_run_id=child.id)
            )
    # Beat can recover a missed notification. Redeliveries cannot requeue twice.
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert not asyncio.run(
        reconcile_workflow_agent_children(child_run_id=children[-1].id)
    )
    assert _drive(identity, provider) == "finished"
    final = _read_run(identity)
    assert final.status == "succeeded" and final.result == "Synthesis", final.last_error
    assert final.execution_deadline_at == parent.execution_deadline_at
    assert final.model_usage["model_calls"] == 6, final.model_usage
    assert final.checkpoint["tool_call_count"] == 6
    assert final.checkpoint["harness"]["open_subagents"] == []
    results = [m.content for m in provider.requests[2] if isinstance(m, ToolMessage)]
    assert isinstance(results[-1], str)
    assert "limit reached" in results[-2]
    assert [item["status"] for item in json.loads(results[-1])] == [
        "failed",
        "succeeded",
        "succeeded",
        "succeeded",
    ]
    assert "Finding 3" in results[-1]
    assert json.loads(results[-1])[1]["truncated"]
    calls = client.get(f"{url}/tool-calls", headers=owner).json()
    assert len([item for item in calls if item["tool_name"] == "wait_agent"]) == 1
    assert len(asyncio.run(_children(parent))) == 4
    loaded = client.get(url, headers=owner).json()
    if parent.access_source == "public":
        assert all(call["arguments"] == {} for call in calls)
        assert "Inspect 0" not in json.dumps(loaded)
        assert all(child.id not in json.dumps(loaded) for child in children)
    steps = loaded.get("events", loaded.get("progress"))
    assert any(
        (s.get("output") or {}).get("result") == "Finding 3"
        for s in steps
        if isinstance(s.get("output"), dict)
    )

    return children[0].id


def _tool_scope(parent):
    tool, version, policy = build_web_search_tool(parent.workspace_id)
    search = build_tool_snapshot(
        tool,
        ToolSource(id=tool.source_id, workspace_id=parent.workspace_id, kind="builtin"),
        version,
        policy,
        parent.execution_user_id,
    )
    mcp = replace(search, kind="mcp", function_name="lookup", execution_spec={})
    candidates_to_test = [
        search,
        mcp,
        replace(mcp, approval="each_call"),
        replace(mcp, effect="external_write"),
        replace(mcp, allowed_access_sources=("api",)),
        replace(search, kind="integration"),
        replace(search, execution_spec={"builtin": "shell"}),
    ]
    for mode, expected in (
        ("always_ask", []),
        ("ask_risky", [search]),
        ("full_access", [search, mcp]),
    ):
        restricted = replace(
            parent,
            application_snapshot={
                **parent.application_snapshot,
                "approval_mode": mode,
                "mcp_approval_version": 2,
            },
            tool_snapshots=list(map(tool_snapshot_payload, candidates_to_test)),
        )
        child = delegated_run(
            restricted, AgentToolCall(), SpawnAgent(role="Reader", task="Read")
        )
        assert child.tool_snapshots == list(map(tool_snapshot_payload, expected))


def _partial_wait_and_replay(client, base, owner, enqueue, foreign_id):
    identity = _start(client, base, owner)
    provider = _provider(
        _spawn(2),
        _call("wait_agent", {"agent_ids": [foreign_id]}),
        _call("wait_agent", {}),
        _answer("too early"),
        _answer("Collected both"),
    )

    # Fail after the first child and invocation commit but before the graph
    # saves its tool checkpoint. The next worker must reuse that same child.
    enqueue.reset_mock()
    enqueue.side_effect = AgentToolBusy("spawn-0", "delivery interrupted")
    assert _drive(identity, provider) == "busy"
    enqueue.side_effect = None
    (first,) = asyncio.run(_children(_read_run(identity)))
    provider.completions[1] = _call("wait_agent", {"agent_ids": [first.id]})
    assert _drive(identity, provider) == "awaiting_child"
    parent = _read_run(identity)
    _tool_scope(parent)
    assert any(
        "Select only agent_ids" in str(item.content) for item in provider.requests[-1]
    )
    assert parent.checkpoint["waiting_subagents"] == [first.id]
    children = asyncio.run(_children(parent))
    assert len(children) == enqueue.await_count == 2 and children[0].id == first.id
    assert _drive(first.id, _provider(_answer("First"))) == "finished"
    assert asyncio.run(reconcile_workflow_agent_children(child_run_id=first.id)) == [
        identity
    ]
    assert _drive(identity, provider) == "awaiting_child"
    assert _read_run(identity).checkpoint["waiting_subagents"] == [children[1].id]
    assert _drive(children[1].id, _provider(_answer("Second"))) == "finished"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, provider) == "finished"
    final = _read_run(identity)
    assert final.result == "Collected both" and final.model_usage["model_calls"] == 7
    assert "too early" not in str(provider.requests[-1])


def _budget_and_sources(client, base, owner):
    # Exactly one spawn, one join and one synthesis fit this policy. The
    # runtime must collect the result without asking the model to spend a turn.
    policy = AgentRuntimePolicy(120, 3, 2, 1, 1, 100_000)
    with patch.object(AgentRuntimePolicy, "from_settings", return_value=policy):
        identity = _start(client, base, owner)
    provider = _provider(_spawn(1), _answer("With sources"))
    assert _drive(identity, provider) == "awaiting_child"
    parent = _read_run(identity)
    (child,) = asyncio.run(_children(parent))
    assert (child.max_turns, child.max_tool_calls) == (3, 2)
    assert len(provider.requests) == 1

    async def save_source():
        async with get_session_factory()() as db:
            await repository.append_agent_run_event(
                db,
                child.workspace_id,
                child.id,
                {
                    "type": "process",
                    "event": {
                        "type": "tool",
                        "turn": 1,
                        "call_id": "search",
                        "tool_name": "search_knowledge",
                        "tool_kind": "knowledge",
                        "status": "succeeded",
                        "summary": "agent.knowledge_chunks_returned:1",
                        "input": {"query": "private search terms"},
                        "output": {
                            "hits": [
                                {
                                    "chunk_id": "chunk",
                                    "document": "Source",
                                    "content": "Evidence",
                                }
                            ]
                        },
                    },
                },
            )
            await db.commit()

    asyncio.run(save_source())
    assert _drive(child.id, _provider(_answer("x" * 4200))) == "finished"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, provider) == "finished"
    final = _read_run(identity)
    assert final.result == "With sources" and final.checkpoint["tool_call_count"] == 2
    joined = [m.content for m in provider.requests[-1] if isinstance(m, ToolMessage)][
        -1
    ]
    assert isinstance(joined, str)
    report = json.loads(joined)[0]
    assert len(report["result"]) == 4000 and report["truncated"]
    loaded = client.get(f"{base}/runs/{identity}", headers=owner).json()
    assert loaded["sources"][0]["source_ref"] == knowledge_source_ref("chunk")
    assert "private search terms" not in json.dumps(loaded)

    with patch.object(
        AgentRuntimePolicy,
        "from_settings",
        return_value=replace(policy, max_tool_calls=1),
    ):
        identity = _start(client, base, owner)
    provider = _provider(_spawn(1), _answer("Direct answer"))
    assert _drive(identity, provider) == "finished"
    assert not asyncio.run(_children(_read_run(identity)))
    assert _read_run(identity).result == "Direct answer"


def _revoked_publication(client, base, public, owner):
    identity = _start(client, public, owner)
    provider = _provider(_spawn(1), _call("wait_agent", {}))
    assert _drive(identity, provider) == "awaiting_child"
    (child,) = asyncio.run(_children(_read_run(identity)))
    client.patch(base, headers=owner, json={"published": False}).raise_for_status()
    blocked = _provider(_answer("No longer allowed"))
    assert _drive(child.id, blocked) == "finished"
    assert _read_run(child.id).status == "failed"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, blocked) == "finished"
    assert _read_run(identity).status == "failed"
    assert not blocked.requests


def _cancel_and_expire(client, base, owner):
    for expire in (False, True):
        identity = _start(client, base, owner)
        provider = _provider(_spawn(2), _answer("premature"))
        assert _drive(identity, provider) == "awaiting_child"
        parent = _read_run(identity)
        if expire:

            async def move_deadline():
                async with get_session_factory()() as db:
                    row = await db.get(AgentRunState, identity)
                    assert row is not None
                    row.execution_deadline_at = utc_now() - timedelta(seconds=1)
                    await db.commit()

            asyncio.run(move_deadline())
            assert not asyncio.run(reconcile_workflow_agent_children())
            assert _read_run(identity).status == "failed"
        else:
            response = client.post(f"{base}/runs/{identity}/cancel", headers=owner)
            assert (
                response.status_code == 200 and response.json()["status"] == "cancelled"
            )
        children = asyncio.run(_children(parent))
        assert len(children) == 2 and all(
            child.status == "cancelled" for child in children
        )
        assert not asyncio.run(
            reconcile_workflow_agent_children(child_run_id=children[0].id)
        )


def assert_subagents():
    with (
        test_client() as client,
        agent_model_server() as model_url,
        patch(
            "app.application.agents.runs.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.access.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.access.service.enforce_external_agent_rate_limit",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.tools.subagents.enqueue_agent_run", new=AsyncMock()
        ) as enqueue,
    ):
        token, workspace = activate_admin(client)
        owner = auth_headers(token)
        model = client.post(
            f"/api/v1/workspaces/{workspace}/models",
            headers=owner,
            json=model_payload(model_url),
        ).json()
        agent = client.post(
            agents_url(workspace),
            headers=owner,
            json={"name": "Delegation", "model_id": model["id"]},
        ).json()
        base = agents_url(workspace, "/" + agent["id"])
        foreign_id = _join(client, base, owner, enqueue)
        _partial_wait_and_replay(client, base, owner, enqueue, foreign_id)
        _budget_and_sources(client, base, owner)
        _cancel_and_expire(client, base, owner)
        client.patch(base, headers=owner, json={"published": True}).raise_for_status()
        public = "/api/v1/public/agents/" + agent["id"]
        _join(client, public, owner, enqueue)
        _revoked_publication(client, base, public, owner)


if __name__ == "__main__":
    assert_subagents()
    print("AGENT_SUBAGENTS_OK")
