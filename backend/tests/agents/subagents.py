"""Chat delegation through the real queue, checkpoint and tool ledger."""

import asyncio
import json
from dataclasses import replace
from datetime import timedelta
from unittest.mock import AsyncMock, patch

import tests.support  # noqa: F401
from langchain_core.messages import HumanMessage, ToolMessage
from tests.agents.agents import (
    AgentModelHandler,
    StreamingProvider,
    agent_model_server,
    agents_url,
    model_payload,
)
from tests.agents.interactive import _call, _current, _drive
from tests.support import activate_admin, auth_headers, test_client
from tests.support import settings as test_settings

from app.application.agents.access.service import sanitize_external_agent_stream
from app.application.agents.runs.children import reconcile_workflow_agent_children
from app.application.agents.runs.executor import run_durable_agent_run
from app.application.agents.runs.snapshots import AgentRuntimePolicy
from app.application.agents.tools.builder import knowledge_source_ref
from app.application.agents.tools.subagents import run_subagent_tool, subagent_tools
from app.domain.agents.model_settings import configured_agent_model
from app.domain.agents.models import AgentRunState
from app.domain.agents.runtime import AgentToolBusy
from app.domain.agents.runtime.capabilities import CapabilityRegistry
from app.domain.agents.runtime.extensions import AgentExtension, ExtensionRuntime
from app.domain.agents.subagents import (
    can_delegate,
    delegated_run,
    fit_delegated_results,
    share_report_budget,
)
from app.domain.tools.catalog.web_search import build_web_search_tool
from app.domain.tools.runtime import build_tool_snapshot, tool_snapshot_payload
from app.entities.agents import AgentToolCall
from app.entities.defaults import utc_now
from app.entities.models import RegisteredModel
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


def _model_overrides():
    params = {"extra_body": {"max_tokens": 400, "temperature": 0.8, "keep": 1}}
    model = RegisteredModel(
        workspace_id="workspace",
        name="Model",
        provider="model_openai_provider",
        model_type="LLM",
        model_name="o3",
        created_by_user_id="owner",
        meta={"request_params": params},
    )
    assert configured_agent_model(model, {}) is model
    config = {"max_tokens": 999, "temperature": 0, "reasoning_effort": "low"}
    snapshot = {"configuration": {"interaction_config": config}}
    runtime = configured_agent_model(model, snapshot)
    assert runtime.meta["request_params"] == {
        "max_completion_tokens": 400,
        "temperature": 0,
        "extra_body": {"keep": 1},
        "reasoning_effort": "low",
    }
    assert params["extra_body"]["temperature"] == 0.8
    assert config["max_tokens"] == 999
    params["reasoning"] = {"effort": "medium", "summary": "auto"}
    runtime = configured_agent_model(model, snapshot)
    assert runtime.meta["request_params"]["reasoning"] == {
        "effort": "low",
        "summary": "auto",
    }
    assert "reasoning_effort" not in runtime.meta["request_params"]


def _delegated_model(client, workspace, owner, model_url, main_id):
    models = f"/api/v1/workspaces/{workspace}/models"

    def create_model(name, visibility):
        response = client.post(
            models,
            headers=owner,
            json={
                **model_payload(model_url, name),
                "model_name": "deepseek-v4-flash",
                "visibility": visibility,
                "request_params": {"max_tokens": 512, "temperature": 0.7},
            },
        )
        response.raise_for_status()
        return response.json()["id"]

    child_id = create_model("Reviewer", "workspace")
    personal_id = create_model("Personal", "personal")
    payload = {"name": "Delegated model", "model_id": main_id}
    for bad in (
        {"subagent_model_id": "absent"},
        {"max_tokens": 0},
        {"temperature": 2},
        {"reasoning_effort": "medium"},  # DeepSeek has a different protocol.
    ):
        rejected = client.post(
            agents_url(workspace),
            headers=owner,
            json={**payload, "interaction_config": bad},
        )
        assert rejected.status_code == 422, rejected.text
    response = client.post(
        agents_url(workspace),
        headers=owner,
        json={**payload, "interaction_config": {"subagent_model_id": personal_id}},
    )
    response.raise_for_status()
    base = agents_url(workspace, "/" + response.json()["id"])
    share = {"published": True, "publication_scope": "workspace"}
    assert client.patch(base, headers=owner, json=share).status_code == 422
    config = {"subagent_model_id": child_id, "temperature": 0, "max_tokens": 256}
    client.patch(
        base, headers=owner, json={"interaction_config": config}
    ).raise_for_status()
    client.patch(base, headers=owner, json=share).raise_for_status()
    public = "/api/v1/public/agents/" + response.json()["id"]
    identity = _start(client, public, owner)
    # Later draft changes cannot alter the published or already queued delegation.
    client.patch(
        base, headers=owner, json={"interaction_config": {}}
    ).raise_for_status()
    assert client.delete(f"{models}/{child_id}", headers=owner).status_code == 409
    provider = _provider(_spawn(1), _call("wait_agent", {}), _answer("Done"))
    assert _drive(identity, provider) == "awaiting_child"
    parent = _read_run(identity)
    (child,) = asyncio.run(_children(parent))
    assert child.model_id == child_id and child.model_name == "Reviewer"
    assert (
        child.model_runtime_snapshot
        == parent.application_snapshot["subagent_model"]["snapshot"]
    )
    assert child.execution_deadline_at == parent.execution_deadline_at
    # Use the real SDK against the local fixture, with admission and usage accounting.
    AgentModelHandler.calls.clear()
    assert (
        asyncio.run(run_durable_agent_run(child.id, test_settings(), "child"))
        == "finished"
    )
    assert _read_run(child.id).status == "succeeded"
    assert AgentModelHandler.calls[0]["model"] == "deepseek-v4-flash"
    assert AgentModelHandler.calls[0]["max_tokens"] == 512
    assert AgentModelHandler.calls[0]["temperature"] == 0.7
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, provider) == "finished"
    fresh = _start(client, public, owner)
    AgentModelHandler.calls.clear()
    assert (
        asyncio.run(run_durable_agent_run(fresh, test_settings(), "parent"))
        == "finished"
    )
    assert _read_run(fresh).status == "succeeded"
    assert AgentModelHandler.calls[0]["temperature"] == 0
    assert AgentModelHandler.calls[0]["max_tokens"] == 256
    # A changed registry entry must not be silently picked up by the child.
    queued = _start(client, public, owner)
    client.patch(
        f"{models}/{child_id}",
        headers=owner,
        json={"request_params": {"temperature": 0.4}},
    ).raise_for_status()
    provider = _provider(_spawn(1), _call("wait_agent", {}), _answer("Unavailable"))
    assert _drive(queued, provider) == "awaiting_child"
    (child,) = asyncio.run(_children(_read_run(queued)))
    blocked = _provider(_answer("Do not call"))
    assert _drive(child.id, blocked) == "finished"
    assert _read_run(child.id).status == "failed" and not blocked.requests
    assert asyncio.run(reconcile_workflow_agent_children()) == [queued]
    assert _drive(queued, provider) == "finished"
    client.patch(base, headers=owner, json=share).raise_for_status()
    assert client.delete(f"{models}/{child_id}", headers=owner).status_code == 204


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
    reports = json.loads(results[-1])
    assert reports[1]["truncated"] and reports[2]["truncated"]
    lengths = [len(item.get("result", "")) for item in reports]
    assert sum(lengths) == 4000 and abs(lengths[1] - lengths[2]) <= 1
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
    legacy = replace(
        parent,
        application_snapshot={
            **parent.application_snapshot,
            "interactive_tools": {"subagents": 1},
        },
    )
    assert can_delegate(legacy)
    assert {t.name for t in subagent_tools(legacy)} == {"spawn_agent", "wait_agent"}
    extension = AgentExtension("chat", "1", tuple(subagent_tools(parent)))
    registry = CapabilityRegistry(ExtensionRuntime([extension]), [])
    registry.restore({"active_tools": []})
    assert registry.active_names == ["spawn_agent"]
    directory = registry.catalog_message()
    assert directory and "spawn_agent directly" in directory.text
    assert "authoring guide" not in directory.text
    registry.restore({"active_tools": [], "open_subagents": ["child"]})
    assert set(registry.active_names) == {"spawn_agent", "send_message", "wait_agent"}
    directory = registry.catalog_message()
    assert directory and "spawn_agent directly" not in directory.text
    registry.restore({"open_subagents": ["child"], "joined_subagents": ["other"]})
    assert set(registry.active_names) == {
        "spawn_agent",
        "send_message",
        "followup_task",
        "wait_agent",
    }
    registry.restore(
        {**registry.snapshot(), "open_subagents": [], "joined_subagents": ["child"]}
    )
    assert set(registry.active_names) == {"spawn_agent", "followup_task"}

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
        spawn = next(t for t in subagent_tools(restricted) if t.name == "spawn_agent")
        assert ("lookup" in spawn.description) == (mcp in expected)
        assert (search.function_name in spawn.description) == (search in expected)
        if not expected:
            assert "no web or MCP tools" in spawn.description


def _duplicate_tasks(client, base, owner, enqueue):
    identity = _start(client, base, owner)
    tasks = [
        {"role": "Compare", "task": "Check prices"},
        {"task": " Check prices ", "role": "Compare", "expected_output": ""},
        {"role": "Compare", "task": "Check prices", "expected_output": "Cite sources"},
    ]
    batch = ModelCompletion("", tuple(
        ModelToolCall(f"request-{i}", "spawn_agent", json.dumps(task))
        for i, task in enumerate(tasks)
    ), "tool_calls")
    provider = _provider(batch, _call("wait_agent", {}), _answer("Combined"))
    enqueue.reset_mock()
    assert _drive(identity, provider) == "awaiting_child"
    parent = _read_run(identity)
    children = asyncio.run(_children(parent))
    assert len(children) == enqueue.await_count == 2
    assert set(parent.checkpoint["waiting_subagents"]) == {child.id for child in children}
    assert len(asyncio.run(_ready())) == 2
    receipts = [json.loads(m.text) for m in provider.requests[1] if isinstance(m, ToolMessage)]
    assert receipts[0]["agent_id"] == receipts[1]["agent_id"] != receipts[2]["agent_id"]
    assert receipts[1]["reused"] is True
    for child in children:
        assert _drive(child.id, _provider(_answer("Report"))) == "finished"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, provider) == "finished"
    final = _read_run(identity)
    assert final.result == "Combined" and final.checkpoint["tool_call_count"] == 4
    calls = client.get(f"{base}/runs/{identity}/tool-calls", headers=owner).json()
    assert len([item for item in calls if item["tool_name"] == "spawn_agent"]) == 3


def _tight_report_budget():
    reports = [
        {"agent_id": "a", "status": "succeeded", "result": 'a"b\n' * 850},
        {"agent_id": "b", "status": "succeeded", "result": "Short"},
        {"agent_id": "c", "status": "failed"},
    ]
    encoded = json.dumps(reports)
    fitted = fit_delegated_results(encoded, 1900)
    assert 1895 <= len(fitted) <= 1900
    first, *rest = json.loads(fitted)
    assert first["truncated"] and rest == reports[1:]
    assert len(json.loads(fit_delegated_results(encoded, 0))[0]["result"]) == 160
    with_link = {"result": "x" * 1970 + "[source](#nexaflow-source-1234567890)"}
    shared = share_report_budget([with_link, {"result": "y" * 4000}])
    assert shared[0]["result"].endswith("[source]") and shared[0]["truncated"]
    assert sum(len(report["result"]) for report in shared) == 4000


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


def _followup_requires_target_report(client, base, owner, enqueue):
    identity = _start(client, base, owner)
    provider = _provider(
        _spawn(2), _call("wait_agent", {}), _call("followup_task", {}),
        _call("followup_task", {}), _call("wait_agent", {}), _answer("Both collected"),
    )
    targets = []

    async def dispatched(child_id, *_args, **_kwargs):
        targets.append(child_id)
        provider.completions[0] = _call("wait_agent", {"agent_ids": targets[:1]})

    enqueue.side_effect = dispatched
    try:
        assert _drive(identity, provider) == "awaiting_child"
    finally:
        enqueue.side_effect = None
    first, second = targets
    assert _drive(first, _provider(_answer("First report"))) == "finished"
    assert _drive(second, _provider(_answer("Second report"))) == "finished"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    provider.completions[0] = _call("followup_task", {"agent_id": second, "task": "Refine"})
    provider.completions[1] = _call("followup_task", {"agent_id": first, "task": "Refine"})
    # Only the collected child is eligible for queue admission.
    with patch(
        "app.application.agents.tools.subagents.admission_limits",
        return_value=replace(admission_limits(test_settings()), queue_size=1),
    ):
        assert _drive(identity, provider) == "finished"
    errors = [
        m.content for m in provider.requests[-2]
        if isinstance(m, ToolMessage) and m.status == "error"
    ]
    assert len(errors) == 2 and "wait_agent" in errors[0] and "queue is full" in errors[1]
    assert "Second report" in str(provider.requests[-1])
    assert _read_run(second).result == "Second report"
    assert not _read_run(second).session_inputs


def _budget_and_sources(client, base, owner):
    # Exactly one spawn, one join and one synthesis fit this policy. The
    # runtime must collect the result without asking the model to spend a turn.
    policy = AgentRuntimePolicy(120, 3, 2, 1, 1, 100_000)
    with patch.object(AgentRuntimePolicy, "from_settings", return_value=policy):
        identity = _start(client, base, owner)
    answer = "With sources [source](#nexaflow-source-chunk)"
    provider = _provider(_spawn(1), _answer(answer))
    assert _drive(identity, provider) == "awaiting_child"
    parent = _read_run(identity)
    (child,) = asyncio.run(_children(parent))
    assert (child.max_turns, child.max_tool_calls) == (3, 2)
    assert len(provider.requests) == 1

    async def save_source(child, chunks):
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
                        "summary": f"agent.knowledge_chunks_returned:{len(chunks)}",
                        "input": {"query": "private search terms"},
                        "output": {
                            "hits": [
                                {
                                    "chunk_id": chunk,
                                    "document": "Source",
                                    "content": "Evidence",
                                } for chunk in chunks
                            ]
                        },
                    },
                },
            )
            await db.commit()

    asyncio.run(save_source(child, ["chunk"]))
    assert _drive(child.id, _provider(_answer("x" * 4200))) == "finished"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, provider) == "finished"
    final = _read_run(identity)
    assert final.result == answer and final.checkpoint["tool_call_count"] == 2
    joined = [m.content for m in provider.requests[-1] if isinstance(m, ToolMessage)][
        -1
    ]
    assert isinstance(joined, str)
    report = json.loads(joined)[0]
    assert len(report["result"]) == 4000 and report["truncated"]
    loaded = client.get(f"{base}/runs/{identity}", headers=owner).json()
    assert loaded["sources"][0]["source_ref"] == knowledge_source_ref("chunk")
    assert "private search terms" not in json.dumps(loaded)

    # A citation in the last report must survive the 20-item event projection.
    identity = _start(client, base, owner)
    last_ref = knowledge_source_ref("chunk-2-7")
    provider = _provider(
        _spawn(3), _call("wait_agent", {}), _answer(f"[source](#nexaflow-source-{last_ref})")
    )
    assert _drive(identity, provider) == "awaiting_child"
    for index, child in enumerate(asyncio.run(_children(_read_run(identity)))):
        chunks = [f"chunk-{index}-{n}" for n in range(8)]
        chunks[0] = "shared"
        asyncio.run(save_source(child, chunks))
        report = f"Finding [evidence](#nexaflow-source-{chunks[-1]})"
        assert _drive(child.id, _provider(_answer(report))) == "finished"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, provider) == "finished"
    loaded = client.get(f"{base}/runs/{identity}", headers=owner).json()
    assert [source["source_ref"] for source in loaded["sources"]] == [last_ref]
    reports = [m.content for m in provider.requests[-1] if isinstance(m, ToolMessage)][-1]
    assert f"#nexaflow-source-{last_ref})" in reports
    joined = next(e for e in loaded["events"] if e.get("tool_name") == "wait_agent")
    assert len({hit["chunk_id"] for hit in joined["output"]["hits"]}) == 20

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


def _messages_and_followup(client, base, owner, enqueue):
    identity = _start(client, base, owner)
    url = f"{base}/runs/{identity}"

    def progress():
        loaded = client.get(url, headers=owner).json()
        steps = loaded.get("events", loaded.get("progress"))
        (task,) = [s for s in steps if s.get("tool_name") == "spawn_agent"]
        return task

    provider = _provider(
        _spawn(1),
        _call("send_message", {}),
        _call("wait_agent", {}),
        _call("followup_task", {}),
        _answer("premature"),
        _answer("Revised synthesis"),
    )
    # Fill in the runtime-assigned ID when the child is dispatched. Reuse
    # the same provider call ID across turns, including the resumed join.
    enqueue.reset_mock()

    async def dispatched(child_id, *_args, **_kwargs):
        provider.completions[0] = _call(
            "send_message", {"agent_id": child_id, "message": "Include operating costs"}
        )
        provider.completions[2] = _call(
            "followup_task", {"agent_id": child_id, "task": "Check the annual total"}
        )

    enqueue.side_effect = dispatched
    assert _drive(identity, provider) == "awaiting_child"
    enqueue.side_effect = None
    parent = _read_run(identity)
    (child,) = asyncio.run(_children(parent))
    assert parent.application_snapshot["interactive_tools"]["subagents"] == 2
    assert "without waiting for the user" in str(provider.requests[0][0].content)
    assert "one task per candidate" in str(provider.requests[0][0].content)
    assert len(child.session_inputs) == 1
    assert child.session_inputs[0]["status"] == "queued"
    first = _provider(_answer("Initial estimate"))
    assert _drive(child.id, first) == "finished"
    assert any(
        isinstance(m, HumanMessage) and m.content == "Include operating costs"
        for m in first.requests[0]
    )
    assert "Private parent context" not in str(first.requests)
    completed = progress()
    assert completed["output"]["result"] == "Initial estimate"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]

    # A delivery failure after commit must not append the task twice.
    enqueue.side_effect = AgentToolBusy("same-id", "interrupted")
    assert _drive(identity, provider) == "busy"
    enqueue.side_effect = None
    assert _drive(identity, provider) == "awaiting_child"
    assert enqueue.await_count == 2
    assert _read_run(identity).checkpoint["waiting_subagents"] == [child.id]
    (resumed,) = asyncio.run(_children(parent))
    assert resumed.id == child.id and resumed.status == "queued_v2"
    assert resumed.execution_deadline_at == child.execution_deadline_at
    assert len(resumed.session_inputs) == 2 and not resumed.result
    queued = progress()
    assert queued["sequence"] > completed["sequence"]
    assert queued["status"] == "running" and "result" not in queued["output"]
    assert resumed.checkpoint["turn"] == 1
    assert resumed.id in asyncio.run(_ready())
    second = _provider(_answer("Updated estimate"))
    assert _drive(resumed.id, second) == "finished"
    contents = [m.content for m in second.requests[0]]
    for content in (
        "Include operating costs",
        "Initial estimate",
        "Check the annual total",
    ):
        assert contents.count(content) == 1
    assert _read_run(child.id).checkpoint["turn"] == 2
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, provider) == "finished"
    final = _read_run(identity)
    assert final.result == "Revised synthesis" and final.model_usage["model_calls"] == 8
    assert final.checkpoint["harness"]["open_subagents"] == []
    assert "Updated estimate" in str(provider.requests[-1])
    assert "premature" not in str(provider.requests[-1])
    loaded = client.get(url, headers=owner).json()
    steps = loaded.get("events", loaded.get("progress"))
    delegated = [s for s in steps if s.get("tool_name") == "spawn_agent"]
    assert (
        len(delegated) == 1
        and delegated[0]["sequence"] > queued["sequence"]
        and delegated[0]["output"]["result"] == "Updated estimate"
    )
    calls = client.get(f"{url}/tool-calls", headers=owner).json()
    for name in ("send_message", "followup_task"):
        matching = [item for item in calls if item["tool_name"] == name]
        assert len(matching) == 1 and matching[0]["status"] == "succeeded"
    if parent.access_source == "public":
        for private in (child.id, "Include operating costs", "Check the annual total"):
            assert private not in json.dumps([loaded, calls])


def _steer_running_child(client, base, owner, enqueue, foreign_id):
    identity = _start(client, base, owner)
    parent = _provider(_spawn(1), _call("wait_agent", {}), _answer("Done"))
    child = _provider(_call("search_tools", {"query": "data"}), _answer("Revised"))
    stream = child.astream
    correction = "Use the revised figures"

    async def dispatched(child_id, *_args, **_kwargs):
        async def invoke(call_id, name, **arguments):
            return await run_subagent_tool(
                identity,
                "interactive-worker",
                2,
                call_id,
                name,
                {"agent_id": child_id, **arguments},
                test_settings(),
            )

        async def steer(messages):
            if not child.requests:
                # The first model request is already in flight. A retried
                # delivery must reach the very next turn exactly once.
                for _ in range(2):
                    receipt = await invoke(
                        "message", "send_message", message=correction
                    )
                    assert receipt.output["input_queued"]
                early = await invoke("early", "followup_task", task="More")
                assert early.is_error and "successful" in early.content
            async for chunk in stream(messages):
                yield chunk

        with (
            patch.object(child, "astream", new=steer),
            patch(
                "app.application.agents.runs.executor.build_chat_model",
                return_value=child,
            ),
        ):
            assert (
                await run_durable_agent_run(child_id, test_settings(), "child")
                == "finished"
            )
        late = await invoke("late", "send_message", message="Too late")
        assert late.is_error and "no longer active" in late.content
        with patch("app.application.agents.tools.subagents.MAX_SESSION_INPUTS", 1):
            limited = await invoke("limited", "followup_task", task="More")
            assert limited.is_error and "no remaining" in limited.content
        for name, key in (("send_message", "message"), ("followup_task", "task")):
            foreign = await invoke(
                "foreign-" + key, name, agent_id=foreign_id, **{key: "Wrong parent"}
            )
            assert foreign.is_error and "Select only" in foreign.content
            for index, value in enumerate(("   ", "x" * 4001)):
                invalid = await invoke(f"invalid-{key}-{index}", name, **{key: value})
                assert invalid.is_error and "Invalid delegation" in invalid.content

    enqueue.side_effect = dispatched
    assert _drive(identity, parent) == "finished"
    enqueue.side_effect = None
    assert _read_run(identity).result == "Done"
    (finished,) = asyncio.run(_children(_read_run(identity)))
    assert finished.result == "Revised" and len(finished.session_inputs) == 1
    assert not _read_run(foreign_id).session_inputs
    assert len(child.requests) == 2 and correction not in str(child.requests[0])
    assert [m.content for m in child.requests[1]].count(correction) == 1


async def _private_tool_inputs():
    async def events():
        for name in ("send_message", "followup_task"):
            yield {
                "type": "tool_input_delta",
                "tool_name": name,
                "field": "agent_id",
                "delta": "private",
            }
        yield {"type": "answer_delta", "delta": "visible"}

    public = [event async for event in sanitize_external_agent_stream(events())]
    assert public == [{"type": "answer_delta", "delta": "visible"}]


def _legacy_run(client, base, owner):
    with patch("app.application.agents.tools.interactive.SUBAGENT_VERSION", 1):
        identity = _start(client, base, owner)

    def legacy_child(*args):
        child = delegated_run(*args)
        child.application_snapshot["subagent"].pop("version")
        return child

    model = _provider(_spawn(1), _call("wait_agent", {}), _answer("Legacy answer"))
    with patch("app.application.agents.tools.subagents.delegated_run", legacy_child):
        assert _drive(identity, model) == "awaiting_child"
    assert "send_message" not in str(model.requests)
    assert "followup_task" not in str(model.requests)
    (child,) = asyncio.run(_children(_read_run(identity)))
    assert _drive(child.id, _provider(_answer("Original report"))) == "finished"
    assert _read_run(child.id).result == "Original report"
    assert asyncio.run(reconcile_workflow_agent_children()) == [identity]
    assert _drive(identity, model) == "finished"
    assert _read_run(identity).result == "Legacy answer"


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
    _tight_report_budget()
    _model_overrides()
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
        _delegated_model(client, workspace, owner, model_url, model["id"])
        agent = client.post(
            agents_url(workspace),
            headers=owner,
            json={"name": "Delegation", "model_id": model["id"]},
        ).json()
        base = agents_url(workspace, "/" + agent["id"])
        _duplicate_tasks(client, base, owner, enqueue)
        foreign_id = _join(client, base, owner, enqueue)
        _steer_running_child(client, base, owner, enqueue, foreign_id)
        _legacy_run(client, base, owner)
        asyncio.run(_private_tool_inputs())
        _messages_and_followup(client, base, owner, enqueue)
        _partial_wait_and_replay(client, base, owner, enqueue, foreign_id)
        _followup_requires_target_report(client, base, owner, enqueue)
        _budget_and_sources(client, base, owner)
        _cancel_and_expire(client, base, owner)
        client.patch(base, headers=owner, json={"published": True}).raise_for_status()
        public = "/api/v1/public/agents/" + agent["id"]
        _join(client, public, owner, enqueue)
        _messages_and_followup(client, public, owner, enqueue)
        _revoked_publication(client, base, public, owner)


if __name__ == "__main__":
    assert_subagents()
    print("AGENT_SUBAGENTS_OK")
