"""Interactive harness tests with real Run state and local scripted providers."""

import asyncio
import base64
import hashlib
import json
from dataclasses import replace
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import tests.support  # noqa: F401
from langchain_core.messages import AIMessage, ToolMessage
from tests.agents.agents import (
    StreamingProvider,
    agent_model_server,
    agents_url,
    model_payload,
)
from tests.agents.configuration import assert_agent_configuration
from tests.agents.skill_drafts import assert_skill_drafts
from tests.support import (
    activate_admin,
    auth_headers,
    create_active_user,
    run_stream_events,
    test_client,
)
from tests.support import settings as test_settings

from app.application.agents.runs.executor import run_durable_agent_run
from app.application.agents.tools.images import ImageViewer
from app.application.automations import (
    process_due_automations,
    reconcile_automation_notifications,
)
from app.bootstrap.runs import dispatch_waiting_runs
from app.domain.agents.approval import can_manage_automations
from app.domain.agents.models import AGENT_CHAT_WAIT_ERROR, AgentRunState
from app.entities.defaults import new_id, utc_now
from app.infra.db.repositories.agents import repository
from app.infra.db.repositories.tools import repository as tool_repository
from app.infra.db.session import get_session_factory
from app.ports import integrations as provider_api
from app.ports.execution import ExecutionBusy
from app.ports.llm import ModelCompletion, ModelProviderStatusError, ModelToolCall


def _call(name, arguments):
    return ModelCompletion(
        "", (ModelToolCall("same-id", name, json.dumps(arguments)),), "tool_calls"
    )


def _drive(run_id, provider):
    with patch(
        "app.application.agents.runs.executor.build_chat_model", return_value=provider
    ):
        return asyncio.run(
            run_durable_agent_run(run_id, test_settings(), "interactive-worker")
        )


async def _current(run_id):
    async with get_session_factory()() as db:
        return await repository.get_agent_run_by_id(db, run_id, include_events=True)


async def _dispatch_once(run_id):
    # Go through admission before every worker claim, including both answers.
    settings = test_settings()
    with patch("app.bootstrap.runs.publish_task", new=AsyncMock()) as publish:
        await dispatch_waiting_runs(settings)
        assert publish.await_count == 1, (
            "The first sweep skipped a ready interactive Run"
        )
        assert publish.await_args.args[:2] == ("app.agents.run", (run_id, "unified"))
        await dispatch_waiting_runs(settings)
        assert publish.await_count == 1, "Unclaimed delivery was duplicated"


def _automations(client, workspace, base, owner, stranger):
    endpoint = f"/api/v1/workspaces/{workspace}/automations"

    def records():
        return client.get(endpoint, headers=owner).json()["items"]

    async def check_automatic_invocation(identity, name):
        async with get_session_factory()() as db:
            (entry,) = await tool_repository.list_tool_invocations(
                db, workspace, identity
            )
            assert entry.attempts == 1 and entry.approved_by_user_id is None
            assert entry.policy_snapshot["internal_tool"]["effect"] == (
                "external_read" if name == "list_automations" else "external_write"
            )
            assert "requires_approval" not in entry.arguments

    def invoke(
        name,
        arguments,
        *,
        decision="approve",
        headers=owner,
        before=None,
        mode="always_ask",
    ):
        run = client.post(
            f"{base}/runs",
            headers=headers,
            json={
                "goal": name,
                "approval_mode": mode,
                "conversation_id": new_id(),
            },
        )
        assert run.status_code == 201, run.text
        identity = run.json()["id"]
        url = f"{base}/runs/{identity}/tool-calls"
        steps = [_call(name, arguments), ModelCompletion("Done", (), "stop")]
        if name not in {"create_automation", "list_automations"}:
            steps.insert(0, _call("activate_tools", {"names": [name]}))
        provider = StreamingProvider(steps, [[] for _ in steps])
        result = _drive(identity, provider)
        if decision:
            assert result == "awaiting_approval", (
                result,
                client.get(url, headers=headers).text,
            )
            (pending,) = client.get(url, headers=headers).json()
            assert (
                pending["status"] == "awaiting_approval"
                and pending["approval_required"]
            )
            if before:
                before(pending["arguments"])
            approval = f"{url}/{pending['turn']}:{pending['call_id']}"
            assert (
                client.post(f"{url}/same-id/approve", headers=headers).status_code
                == 404
            )
            assert (
                client.post(f"{approval}/approve", headers=stranger).status_code == 404
            )
            client.post(f"{approval}/{decision}", headers=headers).raise_for_status()
            result = _drive(identity, provider)
            if decision == "approve":
                client.post(f"{approval}/approve", headers=headers).raise_for_status()
        assert result == "finished", result
        (call,) = client.get(url, headers=headers).json()
        assert call["approval_required"] == (decision is not None)
        if call["status"] == "succeeded" and not decision:
            asyncio.run(check_automatic_invocation(identity, name))
        call["response"] = next(
            message.content
            for message in reversed(provider.requests[-1])
            if isinstance(message, ToolMessage)
        )
        return call

    create = {
        "name": "Reminder",
        "trigger_type": "once",
        "delay_minutes": 3,
        "prompt": "Reply automation test passed",
    }
    preview = {}

    def check_pending(arguments):
        assert not records()
        assert arguments["target_app_name"] == "Interactive"
        assert arguments["target_version_number"] == 1
        due = datetime.fromisoformat(arguments["trigger_config"]["run_at"])
        assert timedelta(minutes=2) < due - utc_now() <= timedelta(minutes=3)
        preview.update(arguments)

    unpublished = invoke("create_automation", create, decision=None)
    assert unpublished["status"] == "failed" and "published" in unpublished["response"]
    client.patch(base, headers=owner, json={"published": True}).raise_for_status()
    for invalid in (
        {**create, "target_app_id": "another-agent"},
        {**create, "delay_minutes": -1},
        {**create, "hour": 5},
        {
            "name": "Past",
            "prompt": "Test",
            "trigger_type": "once",
            "run_at": "2001-01-01T00:00:00",
        },
    ):
        assert invoke("create_automation", invalid, decision=None)["status"] == "failed"
    assert (
        invoke("create_automation", create, decision="reject")["status"] == "rejected"
    )
    with patch(
        "app.application.automations.agent_tools.utc_now",
        side_effect=[utc_now(), utc_now(), utc_now() + timedelta(minutes=4)],
    ):
        expired = invoke("create_automation", create)
        assert expired["status"] == "failed" and "passed" in expired["response"]
    assert not records()
    assert (
        invoke("create_automation", create, before=check_pending)["status"]
        == "succeeded"
    )
    (item,) = records()
    assert item["trigger_config"] == preview["trigger_config"]
    assert item["publication_version_id"] == preview["publication_version_id"]
    assert (
        item["approval_mode"] == "ask_risky"
        and item["notification_config"]["on_succeeded"]
    )
    assert item["input_config"]["text"] == create["prompt"]
    target = {"automation_id": item["id"]}
    listed = invoke("list_automations", {}, decision=None)
    assert listed["status"] == "succeeded"
    assert item["id"] in str(listed) and create["prompt"] not in str(listed)
    assert f"/app/automations/{item['id']}" in listed["response"]
    other = invoke("list_automations", {}, headers=stranger, decision=None)
    assert other["status"] == "succeeded" and item["id"] not in other["response"]
    denied = invoke("delete_automation", target, headers=stranger, decision=None)
    assert denied["status"] == "failed" and "Reminder" not in str(denied)

    def change_during_review(_arguments):
        client.patch(
            f"{endpoint}/{item['id']}", headers=owner, json={"name": "Edited elsewhere"}
        ).raise_for_status()

    conflict = invoke("delete_automation", target, before=change_during_review)
    assert conflict["status"] == "failed"
    assert records()[0]["name"] == "Edited elsewhere"
    assert invoke("pause_automation", target)["status"] == "succeeded"
    assert records()[0]["status"] == "paused"
    assert invoke("resume_automation", target)["status"] == "succeeded"
    assert records()[0]["status"] == "active"
    assert (
        invoke(
            "update_automation",
            {
                **target,
                "name": "New name",
                "trigger_type": "weekly",
                "hour": 9,
                "minute": 30,
                "weekdays": [1, 5],
            },
        )["status"]
        == "succeeded"
    )
    assert records()[0]["trigger_config"]["weekdays"] == [1, 5]
    assert records()[0]["input_config"]["text"] == create["prompt"]
    assert (
        invoke(
            "update_automation", {**target, "trigger_type": "once", "delay_minutes": 3}
        )["status"]
        == "succeeded"
    )
    due = datetime.fromisoformat(records()[0]["trigger_config"]["run_at"])
    settings = test_settings()
    with patch(
        "app.application.automations.service.enqueue_prepared_agent_run",
        new=AsyncMock(return_value=True),
    ) as enqueue:
        assert (
            asyncio.run(
                process_due_automations(settings, now=due - timedelta(seconds=1))
            )
            == []
        )
        (receipt,) = asyncio.run(process_due_automations(settings, now=due))
        assert not asyncio.run(process_due_automations(settings, now=due))
        enqueue.assert_awaited_once()
    background = asyncio.run(_current(enqueue.await_args.args[0]))
    assert (
        background.access_source == "automation" and background.goal == create["prompt"]
    )
    assert "interactive_tools" not in background.application_snapshot
    assert not can_manage_automations(background)
    provider = StreamingProvider(
        [
            _call("create_automation", create),
            ModelCompletion("automation test passed", (), "stop"),
        ],
        [[], []],
    )
    assert _drive(background.id, provider) == "finished"
    execution = client.get(
        f"{endpoint}/{item['id']}/executions/{receipt}", headers=owner
    ).json()
    assert execution["agent_run"]["result"] == "automation test passed", execution
    assert len(records()) == 1 and records()[0]["status"] == "completed"
    with patch(
        "app.application.automations.scheduler.publish_live_task_notification",
        new=AsyncMock(),
    ):
        assert asyncio.run(reconcile_automation_notifications(settings)) == 1
        assert asyncio.run(reconcile_automation_notifications(settings)) == 0
    assert invoke("delete_automation", target)["status"] == "succeeded"
    assert not records()

    # Full access removes only the interactive gate, including for deletion.
    def automatic(name, args):
        call = invoke(name, args, decision=None, mode="full_access")
        assert call["status"] == "succeeded" and call["approved_at"] is None

    automatic("create_automation", create)
    (created,) = records()
    assert created["approval_mode"] == "ask_risky"
    target = {"automation_id": created["id"]}
    automatic("pause_automation", target)
    assert records()[0]["status"] == "paused"
    automatic("resume_automation", target)
    assert records()[0]["status"] == "active"
    automatic("update_automation", {**target, "name": "Revised"})
    assert records()[0]["name"] == "Revised"

    # Only an explicit boolean false may skip approval in policy mode.
    listed = invoke("list_automations", {}, mode="ask_risky", decision=None)
    assert listed["status"] == "succeeded" and "Revised" in listed["response"]
    change = {**target, "name": "Policy edit"}
    for choice in ({"requires_approval": True}, {}, {"requires_approval": "false"}):
        call = invoke(
            "update_automation",
            {"arguments": change, **choice},
            mode="ask_risky",
            decision="reject",
        )
        assert call["status"] == "rejected" and records()[0]["name"] == "Revised"
    reviewed = invoke(
        "update_automation",
        {"arguments": {**target, "name": "Reviewed"}, "requires_approval": True},
        mode="ask_risky",
    )
    assert reviewed["status"] == "succeeded" and records()[0]["name"] == "Reviewed"
    call = invoke(
        "update_automation",
        {"arguments": change, "requires_approval": False},
        mode="ask_risky",
        decision=None,
    )
    assert call["status"] == "succeeded" and records()[0]["name"] == "Policy edit"
    assert (
        invoke(
            "delete_automation",
            target,
            headers=stranger,
            mode="full_access",
            decision=None,
        )["status"]
        == "failed"
    )
    assert len(records()) == 1
    automatic("delete_automation", target)
    assert not records()

    # A retried approval for one turn cannot authorize a later, different proposal.
    run = client.post(
        f"{base}/runs",
        headers=owner,
        json={"goal": "Schedule", "conversation_id": new_id()},
    ).json()
    identity = run["id"]
    current = asyncio.run(_current(identity))
    assert can_manage_automations(current)
    for source in ("public", "api", "automation"):
        assert not can_manage_automations(replace(current, access_source=source))
    assert not can_manage_automations(replace(current, depth=1))
    assert not can_manage_automations(replace(current, application_snapshot={}))
    proposals = StreamingProvider(
        [
            _call("create_automation", create),
            _call("create_automation", {**create, "name": "Another"}),
            ModelCompletion("Done", (), "stop"),
        ],
        [[], [], []],
    )
    url = f"{base}/runs/{identity}/tool-calls"
    assert _drive(identity, proposals) == "awaiting_approval"
    client.post(f"{url}/1:same-id/approve", headers=owner).raise_for_status()
    assert _drive(identity, proposals) == "awaiting_approval"
    client.post(f"{url}/1:same-id/approve", headers=owner).raise_for_status()
    assert [row["status"] for row in client.get(url, headers=owner).json()] == [
        "succeeded",
        "awaiting_approval",
    ]
    client.post(f"{url}/2:same-id/reject", headers=owner).raise_for_status()
    assert _drive(identity, proposals) == "finished"
    (only,) = records()
    assert only["name"] == "Reminder"
    client.delete(f"{endpoint}/{only['id']}", headers=owner).raise_for_status()


def _published_automations(client, workspace, agent_id, publisher, caller, caller_id):
    """Published chat runs as the publisher, but the caller owns every schedule."""
    base = f"/api/v1/public/agents/{agent_id}/runs"
    schedules = f"/api/v1/workspaces/{workspace}/automations"
    create = {
        "name": "Weekly notes",
        "prompt": "Summarize this week's meeting minutes",
        "trigger_type": "weekly",
        "weekdays": [5],
        "hour": 18,
        "minute": 0,
    }

    def start(goal, mode="always_ask"):
        response = client.post(
            base, headers=caller, json={"goal": goal, "approval_mode": mode}
        )
        assert response.status_code == 201, response.text
        return response.json()["id"]

    identity = start("每周五下午六点整理本周会议纪要")
    current = asyncio.run(_current(identity))
    assert current.consumer_id == caller_id != current.execution_user_id
    assert current.requested_by_user_id is None
    assert can_manage_automations(current), current.application_snapshot[
        "interactive_tools"
    ].keys()
    assert not can_manage_automations(replace(current, access_source="api"))
    assert not can_manage_automations(replace(current, depth=1))
    assert not can_manage_automations(replace(current, application_snapshot={}))
    assert not can_manage_automations(replace(current, consumer_id=""))
    assert "integrations" not in current.application_snapshot["interactive_tools"]
    # The chat version stays pinned even when a new one is published before
    # the model proposes the schedule.
    republished = client.patch(
        agents_url(workspace, f"/{agent_id}"),
        headers=publisher,
        json={"instructions": "New version", "published": True},
    )
    republished.raise_for_status()
    assert (
        republished.json()["current_published_version_id"]
        != current.agent_publication_version_id
    )
    provider = StreamingProvider(
        [_call("create_automation", create), ModelCompletion("Done", (), "stop")],
        [[], []],
    )
    assert _drive(identity, provider) == "awaiting_approval"
    assert "NexaFlow create_automation" in provider.requests[0][0].content
    url = f"{base}/{identity}"
    (pending,) = client.get(f"{url}/tool-calls", headers=caller).json()
    assert (
        pending["arguments"]["publication_version_id"]
        == current.agent_publication_version_id
    )
    assert not client.get(schedules, headers=caller).json()["items"]
    approve = f"{url}/tool-calls/1:same-id/approve"
    assert client.post(approve, headers=publisher).status_code == 404
    client.post(approve, headers=caller).raise_for_status()
    assert _drive(identity, provider) == "finished"
    (item,) = client.get(schedules, headers=caller).json()["items"]
    assert item["owner_user_id"] == caller_id and item["trigger_config"][
        "weekdays"
    ] == [5]
    assert not client.get(schedules, headers=publisher).json()["items"]
    progress = client.get(url, headers=caller).json()["progress"]
    assert any(
        event["tool_kind"] == "builtin"
        and event["tool_name"] == "create_automation"
        and event["output"]["id"] == item["id"]
        for event in progress
    )

    identity = start("列出我的自动化并暂停周报")
    provider = StreamingProvider(
        [
            _call("list_automations", {}),
            _call("activate_tools", {"names": ["pause_automation"]}),
            _call("pause_automation", {"automation_id": item["id"]}),
            ModelCompletion("Done", (), "stop"),
        ],
        [[], [], [], []],
    )
    assert _drive(identity, provider) == "awaiting_approval"
    assert item["id"] in str(provider.requests[1])
    client.post(
        f"{base}/{identity}/tool-calls/3:same-id/reject", headers=caller
    ).raise_for_status()
    assert _drive(identity, provider) == "finished"
    assert (
        client.get(schedules, headers=caller).json()["items"][0]["status"] == "active"
    )

    identity = start("把周报改到每周五下午五点", "full_access")
    provider = StreamingProvider(
        [
            _call("list_automations", {}),
            _call("activate_tools", {"names": ["update_automation"]}),
            _call(
                "update_automation",
                {
                    "automation_id": item["id"],
                    "trigger_type": "weekly",
                    "weekdays": [5],
                    "hour": 17,
                    "minute": 0,
                },
            ),
            ModelCompletion("Updated", (), "stop"),
        ],
        [[], [], [], []],
    )
    assert _drive(identity, provider) == "finished"
    calls = client.get(f"{base}/{identity}/tool-calls", headers=caller).json()
    assert len(calls) == 2 and all(
        c["status"] == "succeeded" and not c["approval_required"] for c in calls
    )
    (item,) = client.get(schedules, headers=caller).json()["items"]
    assert item["trigger_config"]["hour"] == 17 and item["owner_user_id"] == caller_id

    with patch(
        "app.application.automations.service.enqueue_prepared_agent_run",
        new=AsyncMock(return_value=True),
    ) as enqueue:
        due = datetime.fromisoformat(item["next_run_at"])
        (receipt,) = asyncio.run(process_due_automations(test_settings(), now=due))
    background = asyncio.run(_current(enqueue.await_args.args[0]))
    assert background.requested_by_user_id == caller_id
    assert background.execution_user_id == current.execution_user_id
    assert (
        background.agent_publication_version_id == current.agent_publication_version_id
    )
    assert not can_manage_automations(background)
    assert (
        _drive(
            background.id,
            StreamingProvider([ModelCompletion("Summary", (), "stop")], [[]]),
        )
        == "finished"
    )
    detail = f"{schedules}/{item['id']}"
    assert (
        client.get(f"{detail}/executions/{receipt}", headers=caller).json()[
            "agent_run"
        ]["result"]
        == "Summary"
    )
    client.delete(detail, headers=caller).raise_for_status()

    # Workspace chat access alone does not authorize scheduling a publication.
    grant = agents_url(workspace, f"/{agent_id}/permissions/{caller_id}")
    client.delete(grant, headers=publisher).raise_for_status()
    identity = start("每周五整理会议纪要", "full_access")
    provider = StreamingProvider(
        [
            _call("create_automation", create),
            ModelCompletion("Unavailable", (), "stop"),
        ],
        [[], []],
    )
    assert _drive(identity, provider) == "finished"
    (call,) = client.get(f"{base}/{identity}/tool-calls", headers=caller).json()
    assert call["status"] == "failed" and not call["approval_required"]
    assert "Agent access denied." in str(provider.requests[-1])
    assert not client.get(schedules, headers=caller).json()["items"]
    client.put(grant, headers=publisher, json={"permission": "view"}).raise_for_status()


def _provider_failure(client, base, owner, field):
    response = client.post(f"{base}/runs", headers=owner, json={"goal": "Check balance"})
    response.raise_for_status()
    identity = response.json()["id"]
    url = f"{base}/runs/{identity}"
    failure = ModelProviderStatusError(
        402, '{"code": "insufficient_balance_error", "request_id": "private-id"}'
    )
    provider = StreamingProvider([], [])
    with patch.object(provider, "next_completion", side_effect=failure):
        assert _drive(identity, provider) == "finished"

    expected = "Provider returned status 402: insufficient quota."
    assert asyncio.run(_current(identity)).last_error == expected
    assert client.get(url, headers=owner).json()[field] == expected
    replay = client.get(f"{url}/stream", headers=owner)
    events = run_stream_events(replay)
    assert events[-1]["type"] == "error"
    assert events[-1]["run"][field] == expected
    assert "private-id" not in replay.text


def _questions(client, base, owner, stranger):
    run = client.post(
        f"{base}/runs",
        headers=owner,
        json={"goal": "Make a deck", "approval_mode": "full_access"},
    )
    assert run.status_code == 201, run.text
    identity = run.json()["id"]
    url = f"{base}/runs/{identity}"
    provider = StreamingProvider(
        [
            _call("ask_user", {"question": "  "}),
            _call(
                "ask_user", {"question": "Audience?", "options": ["Team", "Customers"]}
            ),
            _call("ask_user", {"question": "Deadline?"}),
            ModelCompletion("Ready", (), "stop"),
        ],
        [[], [], [], []],
    )
    asyncio.run(_dispatch_once(identity))
    assert _drive(identity, provider) == "awaiting_input"
    snapshot = client.get(url, headers=owner).json()
    assert snapshot["status"] == "awaiting_input", snapshot
    if "/public/" in base:
        assert can_manage_automations(asyncio.run(_current(identity)))
    (question,) = snapshot["questions"]
    assert question["options"] == ["Team", "Customers"]
    assert question["turn"] == 2
    audience = "Team\nCustomers\n\nFocus on new users."
    first = {"question_id": question["id"], "answer": audience}
    assert (
        client.post(f"{url}/answers", headers=stranger, json=first).status_code == 404
    )
    assert (
        client.post(
            f"{url}/answers", headers=owner, json={**first, "answer": " "}
        ).status_code
        == 422
    )
    assert (
        client.post(f"{url}/tool-calls/same-id/approve", headers=owner).status_code
        == 409
    )
    assert client.post(f"{url}/answers", headers=owner, json=first).status_code == 200
    assert client.post(f"{url}/answers", headers=owner, json=first).status_code == 200
    asyncio.run(_dispatch_once(identity))
    assert _drive(identity, provider) == "awaiting_input"
    snapshot = client.get(url, headers=owner).json()
    q1, q2 = snapshot["questions"]
    assert q1["answer"] == audience and not q2["answer"] and q1["id"] != q2["id"]
    assert (
        client.post(
            f"{url}/answers", headers=owner, json={**first, "answer": "Tomorrow"}
        ).status_code
        == 409
    )
    answer = {"question_id": q2["id"], "answer": "Tomorrow"}
    assert client.post(f"{url}/answers", headers=owner, json=answer).status_code == 200
    asyncio.run(_dispatch_once(identity))
    assert _drive(identity, provider) == "finished"
    saved = asyncio.run(_current(identity))
    assert saved.status == "succeeded" and saved.result == "Ready", saved.last_error
    assert saved.checkpoint["tool_call_count"] == 3
    replay = client.get(f"{url}/stream", headers=owner)
    replay.raise_for_status()
    events = run_stream_events(replay)
    assert [e["question"]["answer"] for e in events if e["type"] == "question"] == [
        None,
        audience,
        None,
        "Tomorrow",
    ]
    assert events[-1]["run"]["questions"][-1]["answer"] == "Tomorrow"
    assert [q["turn"] for q in events[-1]["run"]["questions"]] == [2, 3]
    assert [e["question"]["turn"] for e in events if e["type"] == "question"] == [
        2,
        2,
        3,
        3,
    ]
    # All three calls use the same provider ID. Replay and reload must keep
    # the failed attempt and both answered questions in their original turns.
    for value in (events[-1]["run"], client.get(url, headers=owner).json()):
        steps = value.get("progress", value.get("events", []))
        assert [
            (step["turn"], step["status"])
            for step in steps
            if step.get("tool_name") == "ask_user"
        ] == [(1, "failed"), (2, "succeeded"), (3, "succeeded")]
    replies = [m.content for m in provider.requests[3] if isinstance(m, ToolMessage)]
    assert [json.loads(r)["answer"] for r in replies[-2:]] == [audience, "Tomorrow"]
    assert (
        len(
            [
                c
                for c in client.get(f"{url}/tool-calls", headers=owner).json()
                if c["tool_name"] == "ask_user" and c["status"] == "succeeded"
            ]
        )
        == 2
    )


def _expired_waits(client, base, owner):
    """A late decision cannot resume a Run between maintenance sweeps."""

    async def backdate(identity):
        async with get_session_factory()() as db:
            state = await db.get(AgentRunState, identity)
            assert state is not None
            state.updated_at -= timedelta(minutes=31)
            await db.commit()

    for name, arguments, expected in (
        ("ask_user", {"question": "Audience?"}, "awaiting_input"),
        (
            "create_automation",
            {
                "name": "Reminder",
                "trigger_type": "once",
                "delay_minutes": 3,
                "prompt": "Reminder",
            },
            "awaiting_approval",
        ),
    ):
        response = client.post(
            f"{base}/runs",
            headers=owner,
            json={"goal": name, "approval_mode": "always_ask"},
        )
        response.raise_for_status()
        identity = response.json()["id"]
        url = f"{base}/runs/{identity}"
        provider = StreamingProvider([_call(name, arguments)], [[]])
        assert _drive(identity, provider) == expected
        asyncio.run(backdate(identity))
        if name == "ask_user":
            (question,) = client.get(url, headers=owner).json()["questions"]
            result = client.post(
                f"{url}/answers",
                headers=owner,
                json={"question_id": question["id"], "answer": "Team"},
            )
        else:
            (call,) = client.get(f"{url}/tool-calls", headers=owner).json()
            result = client.post(
                f"{url}/tool-calls/{call['turn']}:{call['call_id']}/approve",
                headers=owner,
            )
        assert result.status_code == 409, result.text
        run = asyncio.run(_current(identity))
        assert run is not None
        assert run.status == "failed" and run.last_error == AGENT_CHAT_WAIT_ERROR
        (call,) = client.get(f"{url}/tool-calls", headers=owner).json()
        assert call["status"] == "failed"


def _cancel_question(client, base, owner):
    response = client.post(f"{base}/runs", headers=owner, json={"goal": "Make a deck"})
    identity = response.json()["id"]
    url = f"{base}/runs/{identity}"
    provider = StreamingProvider([_call("ask_user", {"question": "Audience?"})], [[]])
    assert _drive(identity, provider) == "awaiting_input"
    question = client.get(url, headers=owner).json()["questions"][0]
    cancelled = client.post(f"{url}/cancel", headers=owner)
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled", (
        cancelled.text
    )
    late = client.post(
        f"{url}/answers",
        headers=owner,
        json={"question_id": question["id"], "answer": "Team"},
    )
    assert late.status_code == 409
    assert client.get(f"{url}/tool-calls", headers=owner).status_code == 200


def _images(client, base, owner, *, native):
    preview = b"\xff\xd8\xffexample-test-preview\xff\xd9"
    encoded = base64.b64encode(preview).decode()
    platform = AsyncMock()
    platform.execute.return_value = {
        "ok": True,
        "artifact": {
            "content_base64": encoded,
            "size_bytes": len(preview),
            "sha256": hashlib.sha256(preview).hexdigest(),
        },
    }
    path = "/workspace/project/chart.png"
    provider = StreamingProvider(
        [
            _call("view_image", {"path": path, "prompt": "Check labels"}),
            _call("view_image", {"path": "/workspace/../other.png"}),
            ModelCompletion("Reviewed", (), "stop"),
        ],
        [[], [], []],
    )
    provider.profile = {"image_inputs": native}
    payload = {"goal": "Review the chart"}
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )
    upload = client.post(
        f"{base}/uploads",
        headers=owner,
        files={"files": ("chart.png", png, "image/png")},
    )
    assert upload.status_code == 201, upload.text
    payload["file_ids"] = [upload.json()[0]["id"]]
    run = client.post(f"{base}/runs", headers=owner, json=payload)
    assert run.status_code == 201, run.text
    identity = run.json()["id"]
    with (
        patch(
            "app.application.agents.tools.images.build_execution_platform",
            return_value=platform,
        ),
        patch("app.application.agents.tools.images.build_vision_model") as vision,
    ):
        vision.return_value.ainvoke = AsyncMock(
            return_value=AIMessage("Labels overlap")
        )
        if native:
            platform.execute.side_effect = [
                ExecutionBusy("No free slot"),
                platform.execute.return_value,
            ]
            assert _drive(identity, provider) == "busy"
            assert len(provider.requests) == 1
        assert _drive(identity, provider) == "finished"
    saved = asyncio.run(_current(identity))
    assert saved.status == "succeeded", saved.last_error
    assert platform.execute.await_count == (2 if native else 1), str(
        provider.requests[1][-1]
    )[:400]
    assert encoded not in str(saved.checkpoint) and encoded not in str(saved.events)
    assert encoded not in str(provider.requests[2])
    imports = platform.execute.await_args.kwargs["imports"]
    assert "chart.png" in [name for plan in imports for _, name, _ in plan.files]
    assert "view_image" in saved.attachment_context
    if native:
        vision.assert_not_called()
        assert encoded in str(provider.requests[1]), str(provider.requests[1][-1])[:400]
        assert "Check labels" in str(provider.requests[1][-1].content)
        # On another worker, the recorded digest binds the review to the original content.
        viewer = ImageViewer(saved, test_settings(), "successor", provider)
        event = next(
            e
            for e in saved.checkpoint["events"]
            if e["tool_name"] == "view_image" and e["status"] == "succeeded"
        )
        state = {"events": [event], "turn": event["turn"]}
        with patch.object(viewer, "read", AsyncMock(return_value=preview)) as read:
            assert encoded in str(asyncio.run(viewer.messages(state)))
            read.return_value = b"different content"
            (missing,) = asyncio.run(viewer.messages(state))
            assert "no longer available" in missing.content
    else:
        vision.return_value.ainvoke.assert_awaited_once()
        assert encoded in str(vision.return_value.ainvoke.await_args)
        assert "Labels overlap" in str(provider.requests[1])
        assert encoded not in str(provider.requests[1])


def _integration_chat(client, workspace, base, owner, stranger):
    from app.application.agents.tools.integrations import can_connect, effective_tools
    from app.domain.tools.integrations.guides import integration_guides

    root = f"/api/v1/workspaces/{workspace}/integrations/dida"
    selection = {"provider": "dida", "operations": ["list_projects", "create_task"]}
    client.patch(base, headers=owner, json={"integrations": [selection]}).raise_for_status()
    calls = [_call("connect_integration", {"provider": "dida"})]
    # Keep earlier image scenarios out of this scripted approval conversation.
    new = client.post(
        f"{base}/runs",
        headers=owner,
        json={"goal": "List Dida projects", "conversation_id": new_id()},
    )
    new.raise_for_status()
    identity = new.json()["id"]
    url = f"{base}/runs/{identity}"
    asyncio.run(_dispatch_once(identity))
    assert _drive(identity, StreamingProvider(calls, [[]])) == "awaiting_input"
    before = asyncio.run(_current(identity))
    assert not can_connect(replace(before, access_source="public"))
    assert not can_connect(replace(before, depth=1))
    assert not can_connect(replace(before, configuration_source="published"))
    (card,) = client.get(url, headers=owner).json()["questions"]
    assert card["integration"] == "dida" and card["options"] == []
    answer = {"question_id": card["id"], "answer": "connect"}
    assert (
        client.post(url + "/answers", headers=stranger, json=answer).status_code == 404
    )
    assert client.post(url + "/answers", headers=owner, json=answer).status_code == 409
    assert (
        client.post(
            url + "/answers", headers=owner, json={**answer, "answer": "yes"}
        ).status_code
        == 422
    )
    with (
        patch.object(provider_api, "install_cli", new=AsyncMock()),
        patch.object(
            provider_api,
            "register_public_client",
            new=AsyncMock(return_value="fixture-client"),
        ),
        patch.object(
            provider_api,
            "exchange_tokens",
            new=AsyncMock(
                return_value={
                    "access_token": "fixture-personal-token",
                    "token_type": "bearer",
                    "expires_in": 3600,
                }
            ),
        ),
    ):
        state = client.post(root + "/authorize", headers=owner).json()["state"]
        assert (
            client.post(
                root + "/cancel", headers=owner, json={"state": state}
            ).status_code
            == 204
        )
        assert (
            client.post(
                root + "/callback",
                headers=owner,
                json={"state": state, "code": "fixture"},
            ).status_code
            == 400
        )
        current = client.post(root + "/authorize", headers=owner).json()["state"]
        pending = client.post(
            root + "/callback", headers=owner, json={"state": current}
        )
        assert pending.json()["status"] == "disconnected"
        for headers, nonce in ((owner, state), (stranger, current)):
            client.post(
                root + "/cancel", headers=headers, json={"state": nonce}
            ).raise_for_status()
        connected = client.post(
            root + "/callback",
            headers=owner,
            json={"state": current, "code": "fixture"},
        )
        connected.raise_for_status()
        assert (
            client.post(
                root + "/callback", headers=owner, json={"state": current}
            ).json()["status"]
            == "connected"
        )
        assert (
            client.post(
                root + "/callback", headers=owner, json={"state": state}
            ).status_code
            == 400
        )
        client.post(
            root + "/cancel", headers=owner, json={"state": current}
        ).raise_for_status()
    answer["connection_generation"] = connected.json()["generation"]
    for _ in range(2):
        client.post(url + "/answers", headers=owner, json=answer).raise_for_status()
    after = asyncio.run(_current(identity))
    assert before.tool_snapshots == after.tool_snapshots
    # The ordinary interactive wait suspends the remaining runtime budget.
    assert before.execution_deadline_at - before.updated_at == (
        after.execution_deadline_at - after.updated_at
    )
    assert "fixture-personal-token" not in str(after.checkpoint)
    granted = effective_tools(after, [])
    (guide,) = integration_guides(after, granted)
    read = next(
        tool for tool in granted if tool.execution_spec["operation"] == "list_projects"
    )
    provider = StreamingProvider(
        [
            _call("load_skill", {"version_id": guide.version_id}),
            _call("search_tools", {"query": "dida_list_projects"}),
            _call("activate_tools", {"names": [read.function_name]}),
            _call(read.function_name, {}),
            ModelCompletion("Done", (), "stop"),
        ],
        [[], [], [], [], []],
    )
    asyncio.run(_dispatch_once(identity))

    async def fake_cli(*_args, check_connection, **_options):
        await check_connection()
        return {"projects": ["Demo"]}

    with patch(
        "app.application.tools.runtime.adapters.integration.call_integration",
        new=AsyncMock(side_effect=fake_cli),
    ) as invoke:
        outcome = _drive(identity, provider)
        assert outcome == "awaiting_approval", outcome
        invoke.assert_not_awaited()
        decision = client.post(f"{url}/tool-calls/same-id/approve", headers=owner)
        assert decision.status_code == 200, decision.text
        asyncio.run(_dispatch_once(identity))
        assert _drive(identity, provider) == "finished"
        saved = asyncio.run(_current(identity))
        assert saved.status == "succeeded", saved.last_error
        invoke.assert_awaited_once()
    assert guide.version_id in saved.checkpoint["harness"]["loaded_skills"]
    assert guide.version_id in str(provider.requests[0])
    assert read.function_name not in str(provider.requests[0])
    assert any(
        read.function_name in str(msg.content)
        for msg in provider.requests[2]
        if isinstance(msg, ToolMessage)
    )
    assert "fixture-personal-token" not in str(provider.requests)
    fresh = client.post(
        f"{base}/runs", headers=owner, json={"goal": "Next task", "conversation_id": new_id()}
    ).json()["id"]
    next_run = asyncio.run(_current(fresh))
    assert {
        item["execution_spec"]["operation"] for item in next_run.tool_snapshots
        if item["kind"] == "integration"
    } == set(selection["operations"])
    asyncio.run(_dispatch_once(fresh))
    assert (
        _drive(
            fresh,
            StreamingProvider(
                [_call("connect_integration", {"provider": "dida"})], [[]]
            ),
        )
        == "awaiting_input"
    )
    url = f"{base}/runs/{fresh}"
    (card,) = client.get(url, headers=owner).json()["questions"]
    client.post(
        url + "/answers",
        headers=owner,
        json={"question_id": card["id"], "answer": "cancel"},
    ).raise_for_status()
    assert not effective_tools(asyncio.run(_current(fresh)), [])
    asyncio.run(_dispatch_once(fresh))
    assert (
        _drive(
            fresh, StreamingProvider([ModelCompletion("Cancelled", (), "stop")], [[]])
        )
        == "finished"
    )

    write = next(
        tool for tool in granted if tool.execution_spec["operation"] == "create_task"
    )
    _scheduling_with_dida(client, workspace, base, owner, write)
    _reconnect_bound_account(client, root, base, owner, read)


def _scheduling_with_dida(client, workspace, base, owner, write):
    """Even full access cannot substitute a Dida task for scheduled Agent work."""
    client.patch(
        base,
        headers=owner,
        json={"integrations": [], "tools": [{"tool_id": write.tool_id, "version_id": write.version_id}]},
    ).raise_for_status()
    client.patch(base, headers=owner, json={"published": True}).raise_for_status()
    public = f"/api/v1/public/agents/{base.rsplit('/', 1)[-1]}/runs"

    def start(goal):
        new = client.post(
            public, headers=owner, json={"goal": goal, "approval_mode": "full_access"}
        )
        assert new.status_code == 201, new.text
        return new.json()["id"]

    # The shared publication now needs an explicit grant, even for the publisher.
    grant_id = start("Use my tasks")
    assert _drive(grant_id, StreamingProvider(
        [_call("connect_integration", {"provider": "dida"})], [[]]
    )) == "awaiting_input"
    grant_url = f"{public}/{grant_id}"
    (question,) = client.get(grant_url, headers=owner).json()["questions"]
    client.post(
        grant_url + "/answers", headers=owner,
        json={
            "question_id": question["id"], "answer": "connect",
            "connection_generation": write.execution_spec["generation"],
        },
    ).raise_for_status()
    assert _drive(grant_id, StreamingProvider([ModelCompletion("Done", (), "stop")], [[]])) == "finished"
    activate = _call("activate_tools", {"names": [write.function_name]})
    task = _call(
        write.function_name, {"project_id": "project-1", "title": "整理本周会议纪要"}
    )
    schedule = _call(
        "create_automation",
        {
            "name": "会议周报",
            "prompt": "获取腾讯会议本周的会议纪要并整理",
            "trigger_type": "weekly",
            "weekdays": [5],
            "hour": 18,
            "minute": 0,
        },
    )
    done = ModelCompletion("Done", (), "stop")
    identity = start("帮我创建一个自动化任务")
    url = f"{public}/{identity}"
    provider = StreamingProvider(
        [
            _call("ask_user", {"question": "具体要执行什么任务？"}),
            activate,
            task,
            schedule,
            done,
        ],
        [[], [], [], [], []],
    )
    with patch(
        "app.application.tools.runtime.adapters.integration.call_integration",
        new=AsyncMock(return_value={"id": "test-task"}),
    ) as invoke:
        assert _drive(identity, provider) == "awaiting_input"
        (card,) = client.get(url, headers=owner).json()["questions"]
        client.post(
            url + "/answers",
            headers=owner,
            json={
                "question_id": card["id"],
                "answer": "每周五下午6点把腾讯会议里面获取本周的会议纪要内容，帮我整理一下",
            },
        ).raise_for_status()
        outcome = _drive(identity, provider)
        invoke.assert_not_awaited()
        assert outcome == "finished", outcome
        assert any(
            isinstance(m, ToolMessage) and "create_automation" in m.content
            for m in provider.requests[3]
        )
        calls = client.get(url + "/tool-calls", headers=owner).json()
        assert all(call["tool_name"] != write.function_name for call in calls)
        (created,) = [
            call for call in calls if call["tool_name"] == "create_automation"
        ]
        assert created["status"] == "succeeded" and not created["approval_required"]
        schedules = f"/api/v1/workspaces/{workspace}/automations"
        (item,) = client.get(schedules, headers=owner).json()["items"]
        assert item["name"] == "会议周报" and item["trigger_config"]["hour"] == 18
        client.delete(f"{schedules}/{item['id']}", headers=owner).raise_for_status()

        explicit = start("在滴答清单新建一个待办，提醒我整理本周会议纪要")
        assert (
            _drive(explicit, StreamingProvider([activate, task, done], [[], [], []]))
            == "finished"
        )
        invoke.assert_awaited_once()


def _reconnect_bound_account(client, root, base, owner, read):
    from app.application.agents.tools.integrations import effective_tools

    update = client.patch(
        base,
        headers=owner,
        json={"tools": [{"tool_id": read.tool_id, "version_id": read.version_id}]},
    )
    assert update.status_code == 200, update.text
    new = client.post(
        f"{base}/runs",
        headers=owner,
        json={
            "goal": "Read my project list",
            "approval_mode": "full_access",
        },
    )
    new.raise_for_status()
    identity = new.json()["id"]
    provider = StreamingProvider(
        [
            _call(read.function_name, {}),
            _call("connect_integration", {"provider": "dida"}),
            _call(read.function_name, {}),
            ModelCompletion("Connected", (), "stop"),
        ],
        [[], [], [], []],
    )
    asyncio.run(_dispatch_once(identity))
    with patch(
        "app.application.tools.runtime.adapters.integration.call_integration",
        new=AsyncMock(
            side_effect=provider_api.IntegrationProviderError(
                "Expired", unauthorized=True
            )
        ),
    ) as invoke:
        assert _drive(identity, provider) == "awaiting_input"
        invoke.assert_awaited_once()
    assert any(
        "Call connect_integration alone for dida" in str(msg.content)
        for msg in provider.requests[1]
        if isinstance(msg, ToolMessage)
    )
    with (
        patch.object(provider_api, "install_cli", new=AsyncMock()),
        patch.object(
            provider_api,
            "register_public_client",
            new=AsyncMock(return_value="fixture-client"),
        ),
        patch.object(
            provider_api,
            "exchange_tokens",
            new=AsyncMock(
                return_value={
                    "access_token": "fixture-replacement",
                    "token_type": "bearer",
                    "expires_in": 3600,
                }
            ),
        ),
    ):
        state = client.post(root + "/authorize", headers=owner).json()["state"]
        client.post(
            root + "/callback", headers=owner, json={"state": state, "code": "fixture"}
        ).raise_for_status()
    url = f"{base}/runs/{identity}"
    (card,) = client.get(url, headers=owner).json()["questions"]
    client.post(
        url + "/answers",
        headers=owner,
        json={
            "question_id": card["id"],
            "answer": "connect",
        },
    ).raise_for_status()
    resumed = asyncio.run(_current(identity))
    (allowed,) = effective_tools(resumed, [])
    assert allowed.tool_id == read.tool_id and allowed.version_id != read.version_id
    assert allowed.execution_spec["generation"] > read.execution_spec["generation"]
    assert [
        item["version_id"]
        for item in resumed.tool_snapshots
        if item["kind"] == "integration"
    ] == [read.version_id]
    asyncio.run(_dispatch_once(identity))
    with patch(
        "app.application.tools.runtime.adapters.integration.call_integration",
        new=AsyncMock(return_value={"projects": ["Demo"]}),
    ) as invoke:
        assert _drive(identity, provider) == "finished"
        invoke.assert_awaited_once()
    # A later draft may request the bound operation again, never silently adopt it.
    fresh = client.post(f"{base}/runs", headers=owner, json={"goal": "Another read"})
    assert fresh.status_code == 201, fresh.text
    new_run = asyncio.run(_current(fresh.json()["id"]))
    assert not any(item["kind"] == "integration" for item in new_run.tool_snapshots)
    assert new_run.application_snapshot["interactive_tools"]["integrations"]["dida"][
        "operations"
    ] == ["list_projects"]


def assert_interactive_tools():
    with (
        test_client() as client,
        agent_model_server() as model_url,
        patch(
            "app.application.agents.runs.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.runs.session.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ) as enqueue,
        patch(
            "app.application.agents.access.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.access.service.enforce_external_agent_rate_limit",
            new=AsyncMock(),
        ),
    ):
        token, workspace = activate_admin(client)
        owner = auth_headers(token)
        other_id, other_token = create_active_user(client, token, "interactive-other")
        stranger = auth_headers(other_token)
        client.post(
            f"/api/v1/workspaces/{workspace}/members",
            headers=owner,
            json={"user_id": other_id, "role": "admin"},
        ).raise_for_status()
        model = client.post(
            f"/api/v1/workspaces/{workspace}/models",
            headers=owner,
            json={**model_payload(model_url), "model_name": "deepseek-v4-flash"},
        ).json()
        agent = client.post(
            agents_url(workspace),
            headers=owner,
            json={"name": "Interactive", "model_id": model["id"]},
        ).json()
        base = agents_url(workspace, "/" + agent["id"])
        client.put(
            f"{base}/permissions/{other_id}", headers=owner, json={"permission": "view"}
        ).raise_for_status()
        _automations(client, workspace, base, owner, stranger)
        _published_automations(client, workspace, agent["id"], owner, stranger, other_id)
        assert_skill_drafts(client, workspace, base, agent["id"], owner, stranger, _drive)
        _provider_failure(client, base, owner, "last_error")
        _provider_failure(client, "/api/v1/public/agents/" + agent["id"], owner, "error")
        _questions(client, base, owner, stranger)
        _questions(client, "/api/v1/public/agents/" + agent["id"], owner, stranger)
        _cancel_question(client, base, owner)
        _expired_waits(client, base, owner)
        assert enqueue.await_count == 4
        _images(client, base, owner, native=True)
        _images(client, "/api/v1/public/agents/" + agent["id"], owner, native=True)
        vision = client.post(
            f"/api/v1/workspaces/{workspace}/models",
            headers=owner,
            json={
                **model_payload(model_url, "Vision"),
                "model_type": "VISION",
                "model_name": "test-vision",
            },
        )
        assert vision.status_code == 201, vision.text
        _images(client, base, owner, native=False)
        _integration_chat(client, workspace, base, owner, stranger)
        assert_agent_configuration(client, workspace, owner, stranger, model["id"])


if __name__ == "__main__":
    assert_interactive_tools()
