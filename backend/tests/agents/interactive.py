"""Interactive harness tests with real Run state and local scripted providers."""

import asyncio
import base64
import hashlib
import json
from unittest.mock import AsyncMock, patch

import tests.support  # noqa: F401
from langchain_core.messages import AIMessage, ToolMessage
from tests.agents.agents import (
    StreamingProvider,
    agent_model_server,
    agents_url,
    model_payload,
)
from tests.support import activate_admin, auth_headers, create_active_user, test_client
from tests.support import settings as test_settings

from app.application.agents.runs.executor import run_durable_agent_run
from app.application.agents.tools.images import ImageViewer
from app.bootstrap.runs import dispatch_waiting_runs
from app.infra.db.repositories.agents import repository
from app.infra.db.session import get_session_factory
from app.ports.execution import ExecutionBusy
from app.ports.llm import ModelCompletion, ModelToolCall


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
    (question,) = snapshot["questions"]
    assert question["options"] == ["Team", "Customers"]
    assert question["turn"] == 2
    first = {"question_id": question["id"], "answer": "Customers"}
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
    assert q1["answer"] == "Customers" and not q2["answer"] and q1["id"] != q2["id"]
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
    events = [json.loads(line) for line in replay.text.splitlines() if line.strip()]
    assert [e["question"]["answer"] for e in events if e["type"] == "question"] == [
        None,
        "Customers",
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
    assert [json.loads(r)["answer"] for r in replies[-2:]] == ["Customers", "Tomorrow"]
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
    with patch(
        "app.application.uploads.service.build_chat_model", return_value=provider
    ):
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
            json=model_payload(model_url),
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
        client.patch(base, headers=owner, json={"published": True}).raise_for_status()
        _questions(client, base, owner, stranger)
        _questions(client, "/api/v1/public/agents/" + agent["id"], owner, stranger)
        _cancel_question(client, base, owner)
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


if __name__ == "__main__":
    assert_interactive_tools()
