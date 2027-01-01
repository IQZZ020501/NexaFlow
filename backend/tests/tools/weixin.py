"""Exercise the personal iLink channel without contacting Weixin or a live model."""

import asyncio
import json
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException
from sqlalchemy import select, update
from tests.agents.interactive import _call, _current, _drive
from tests.agents.personal_integrations import model
from tests.automations.api import _seed_model
from tests.support import (
    activate_admin,
    auth_headers,
    create_active_user,
    settings,
    test_client,
)
from tests.tools.mailbox import ACCOUNT, OUTGOING

from app.adapters.integrations import weixin as adapter
from app.application.agents.tools.integrations import can_connect
from app.application.artifacts.service import create_generated_artifact
from app.application.runs.lifecycle import require_agent_run_access
from app.application.weixin import disconnect, receiver
from app.application.weixin.receiver import StaleChannel, process
from app.domain.tools.integrations import service
from app.domain.tools.integrations.guides import integration_guides
from app.domain.tools.integrations.models import WeixinChannel
from app.domain.tools.integrations.service import unseal
from app.domain.tools.integrations.weixin import message_content, receive
from app.domain.tools.runtime import tool_snapshot_from_payload
from app.entities.defaults import utc_now
from app.entities.tools.integrations import IntegrationConnection
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.tools import integrations, weixin
from app.infra.db.session import get_session_factory
from app.ports import weixin as api
from app.ports.llm import ModelCompletion

GRANT = {
    "status": "connected",
    "host": api.API_HOST,
    "owner": "test-owner",
    "bot": "test-bot",
    "token": "test-private-bot-token",
}


def message(mid=1):
    return {
        "from_user_id": GRANT["owner"],
        "to_user_id": GRANT["bot"],
        "message_type": 1,
        "message_id": mid,
        "create_time_ms": int(utc_now().timestamp() * 1000),
        "context_token": f"private-context-{mid}",
        "item_list": [{"type": 1, "text_item": {"text": f"Question {mid}"}}],
    }


async def claim():
    async with get_session_factory()() as db:
        await db.execute(
            update(WeixinChannel).values(lease_until=utc_now() - timedelta(seconds=1))
        )
        (channel,) = await weixin.claim(db, 1)
        await db.commit()
        assert not await weixin.claim(db, 1)
        return channel


async def step():
    channel = await claim()
    await process(channel, settings())
    async with get_session_factory()() as db:
        row = await db.scalar(select(WeixinChannel))
        if not row:
            return {}
        assert "private-context" not in row.state_ciphertext
        assert GRANT["token"] not in row.state_ciphertext
        return unseal(row.state_ciphertext, settings())


async def delivered_file(workspace, run_id):
    async with get_session_factory()() as db:
        link = await create_generated_artifact(
            db,
            settings(),
            workspace_id=workspace,
            run_id=run_id,
            idempotency_key=f"artifact:{run_id}",
            artifact_format="txt",
            filename="report.txt",
            content=b"report",
        )
        await db.commit()
        return link.download_url


async def authorization(run, allowed):
    async with get_session_factory()() as db:
        assert await runs.private_conversation_run_ids(db, [run.id]) == {run.id}
        try:
            await require_agent_run_access(db, run)
        except HTTPException as exc:
            assert exc.status_code == 403 and not allowed
        else:
            assert allowed


def channel_test():
    fake = AsyncMock()
    fake.qr.return_value = ("qr-private", "weixin://test")
    fake.login.return_value = GRANT
    configured = replace(settings(), searxng_url="https://search.example.org")
    with (
        patch("tests.support.settings", return_value=configured),
        patch(f"{__name__}.settings", return_value=configured),
        patch("tests.agents.interactive.test_settings", return_value=configured),
        test_client() as client,
        patch("app.ports.weixin.client", return_value=fake),
        patch(
            "app.application.agents.access.service.enqueue_prepared_agent_run"
        ) as enqueue,
        patch("app.adapters.llm.network.public_addresses", return_value=("8.8.8.8",)),
    ):
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        root = f"/api/v1/workspaces/{workspace}"
        url = root + "/integrations/weixin"
        assert client.get(url).status_code == 401
        assert client.get(url, headers=headers).json()["agents"] == []
        payload = {
            "name": "Weixin test",
            "model_id": _seed_model(client, token, workspace),
            "integrations": [{"provider": "mailbox", "operations": ["list_emails"]}],
        }
        response = client.post(root + "/agents", headers=headers, json=payload)
        response.raise_for_status()
        agent_id = response.json()["id"]
        agent = root + "/agents/" + agent_id

        def post(suffix, data):
            return client.post(url + suffix, headers=headers, json=data)

        target = {"agent_id": agent_id}
        assert post("/qr", target).status_code == 404
        assert not fake.qr.called
        client.patch(
            agent, headers=headers, json={"published": True}
        ).raise_for_status()
        assert client.get(url, headers=headers).json()["agents"] == [
            {"id": agent_id, "name": "Weixin test"}
        ]
        first = post("/qr", target).json()
        assert "qr-private" not in str(first)
        assert post("/cancel", {"state": first["state"]}).status_code == 204
        assert post("/poll", {"state": first["state"]}).json()["status"] == "expired"
        qr = post("/qr", target).json()
        poll = {"state": qr["state"]}
        denied = post("/poll", {"pin": "098712"})
        assert denied.status_code == 422 and "098712" not in denied.text
        member_id, member_token = create_active_user(client, token, "wechat-user")
        member = auth_headers(member_token)
        client.post(
            root + "/members",
            headers=headers,
            json={"user_id": member_id, "role": "member"},
        ).raise_for_status()
        assert (
            client.post(url + "/poll", headers=member, json=poll).json()["status"]
            == "expired"
        )
        assert not fake.login.called
        fake.login.side_effect = [{"status": "pin"}, GRANT]
        assert post("/poll", poll).json()["status"] == "pin"
        assert post("/poll", {**poll, "pin": "bad"}).status_code == 422
        response = post("/poll", {**poll, "pin": "0123"})
        assert response.json() == {"status": "connected"}
        fake.login.assert_awaited_with(api.API_HOST, "qr-private", "0123")
        assert post("/poll", poll).json()["status"] == "expired"
        assert post("/qr", target).status_code == 409
        assert client.get(url, headers=headers).json()["agent_id"] == agent_id
        first = message()
        second = message(2)
        second["item_list"] = [
            {"type": 3, "voice_item": {"text": "read this file"}},
            {"type": 4, "file_item": {"file_name": "notes.txt"}},
        ]
        fake.download.return_value = ("notes.txt", b"text")
        fake.updates.return_value = {
            "msgs": [
                {**first, "group_id": "group"},
                {**first, "from_user_id": "stranger"},
                {**first, "to_user_id": "another"},
                {**first, "create_time_ms": 1},
                first,
                first,
                second,
            ],
            "get_updates_buf": "next",
        }
        state = asyncio.run(step())
        assert len(state["inbox"]) == 2 and state["cursor"] == "next"
        state = asyncio.run(step())
        run_id = state["inbox"][0]["run"]
        run = asyncio.run(_current(run_id))
        assert run.goal == "Question 1" and run.agent_id == agent_id
        chat = f"/api/v1/public/agents/{agent_id}/runs"
        assert run.conversation_id.startswith("wx:")
        assert run.application_snapshot["approval_mode"] == "full_access"
        assert not run.application_snapshot["user_memory"]["enabled"]
        interactive = run.application_snapshot["interactive_tools"]
        assert not {"integrations", "subagents", "automations"}.intersection(
            interactive
        )
        assert (
            client.post(
                f"{chat}/{run.id}/inputs",
                headers=headers,
                json={"input_id": "other", "content": "Browser input"},
            ).status_code
            == 403
        )
        assert "private-context" not in str(run)
        asyncio.run(authorization(run, True))
        link = asyncio.run(delivered_file(workspace, run_id))
        search_call = _call("web_search", {"query": "example"})
        reply = ModelCompletion(f"Reply [report]({link})", (), "stop")
        with patch("app.adapters.searxng.search", return_value=[]) as search:
            assert _drive(run_id, model(search_call, reply)) == "finished"
            search.assert_awaited_once_with(configured.searxng_url, "example")
        state = asyncio.run(step())
        assert len(state["inbox"][0]["reply"]) == 2, state["inbox"][0]
        asyncio.run(step())
        assert fake.send_text.await_args.args[1:] == (
            "private-context-1",
            "Reply report",
        )
        asyncio.run(step())
        assert fake.send_file.await_args.args[1:] == (
            "private-context-1",
            "report.txt",
            b"report",
        )
        assert (
            client.post(
                chat,
                headers=headers,
                json={
                    "conversation_id": run.conversation_id,
                    "goal": "New browser turn",
                },
            ).status_code
            == 403
        )
        state = asyncio.run(step())
        next_run = asyncio.run(_current(state["inbox"][0]["run"]))
        assert next_run.goal == "read this file"
        assert next_run.application_snapshot["approval_mode"] == "full_access"
        assert (
            next_run.application_snapshot["attachments"][0]["filename"] == "notes.txt"
        )
        assert (
            next_run.conversation_id == run.conversation_id and enqueue.await_count == 2
        )
        waiting = model(_call("ask_user", {"question": "Which file?"}))
        assert _drive(next_run.id, waiting) == "awaiting_input"
        asyncio.run(step())
        asyncio.run(step())
        assert "NexaFlow" in fake.send_text.await_args.args[2]
        assert "reply" not in asyncio.run(step())["inbox"][0]
        assert fake.send_text.await_count == 2
        # Only the owner can answer a pending question in the authenticated web UI.
        endpoint = f"{chat}/{next_run.id}"
        (question,) = client.get(endpoint, headers=headers).json()["questions"]
        answer = {"question_id": question["id"], "answer": "notes.txt"}
        with patch("app.application.agents.runs.session.enqueue_prepared_agent_run"):
            assert (
                client.post(
                    endpoint + "/answers", headers=member, json=answer
                ).status_code
                == 404
            )
            client.post(
                endpoint + "/answers", headers=headers, json=answer
            ).raise_for_status()
        assert (
            _drive(next_run.id, model(ModelCompletion("Done", (), "stop")))
            == "finished"
        )
        asyncio.run(step())
        # An uncertain send must never be replayed after a lost response.
        fake.send_text.side_effect = api.ChannelError
        assert not asyncio.run(step())["inbox"]
        assert client.get(url, headers=headers).json()["last_error"] == "delivery"
        assert not asyncio.run(step())["inbox"]
        assert fake.send_text.await_count == 3
        # The same published Agent still asks before a web search in a browser.
        web = client.post(
            chat,
            headers=headers,
            json={"conversation_id": "browser", "goal": "Search the web"},
        )
        web.raise_for_status()
        web_run = asyncio.run(_current(web.json()["id"]))
        assert web_run.application_snapshot["approval_mode"] == "always_ask"
        assert _drive(web_run.id, model(search_call)) == "awaiting_approval"
        late = asyncio.run(claim())
        assert client.delete(url, headers=headers).status_code == 204
        asyncio.run(authorization(next_run, False))
        try:
            asyncio.run(process(late, settings()))
        except StaleChannel:
            pass
        else:
            raise AssertionError("A disconnected binding resumed")
        assert client.get(url, headers=headers).json()["status"] == "disconnected"

        fake.login.side_effect = None
        new_qr = client.post(url + "/qr", headers=member, json=target).json()
        response = client.post(
            url + "/poll", headers=member, json={"state": new_qr["state"]}
        )
        assert response.json()["status"] == "connected"
        fake.updates.return_value = {"msgs": [message(3), message(4)]}
        asyncio.run(step())
        state = asyncio.run(step())
        pending_run = asyncio.run(_current(state["inbox"][0]["run"]))
        assert pending_run.conversation_id != run.conversation_id
        assert pending_run.consumer_id == member_id != pending_run.execution_user_id
        asyncio.run(authorization(pending_run, True))
        question = model(_call("ask_user", {"question": "Which account?"}))
        assert _drive(pending_run.id, question) == "awaiting_input"
        state = asyncio.run(step())
        assert state["inbox"][0]["reply"]
        # Simulate a pre-upgrade checkpoint with a channel-wide version pin.
        state["version"] = state["inbox"][0].pop("version")
        legacy = asyncio.run(claim())
        legacy.state_ciphertext = service.seal(state, settings())
        updated = client.patch(
            agent, headers=headers, json={"published": True, "integrations": []}
        )
        updated.raise_for_status()
        asyncio.run(authorization(pending_run, False))
        # A question from a superseded Run must not block or leak into the next turn.
        asyncio.run(process(legacy, settings()))
        assert client.get(url, headers=member).json()["status"] == "connected"
        assert asyncio.run(_current(pending_run.id)).status == "cancelled"
        asyncio.run(step())
        assert "Agent 已更新" in fake.send_text.await_args.args[2]
        state = asyncio.run(step())
        current = asyncio.run(_current(state["inbox"][0]["run"]))
        assert current.conversation_id == pending_run.conversation_id
        assert (
            current.agent_publication_version_id
            == updated.json()["current_published_version_id"]
        )
        assert current.goal == "Question 4"
        asyncio.run(authorization(current, True))


def publication_test():
    """QR confirmation, temporary access loss and new turns follow the same Agent."""
    fake = AsyncMock()
    fake.qr.return_value = ("qr-private", "weixin://test")
    fake.login.return_value = GRANT
    with (
        test_client() as client,
        patch("app.ports.weixin.client", return_value=fake),
        patch("app.application.agents.access.service.enqueue_prepared_agent_run"),
        patch("app.adapters.llm.network.public_addresses", return_value=("8.8.8.8",)),
    ):
        token, workspace = activate_admin(client)
        admin = auth_headers(token)
        root = f"/api/v1/workspaces/{workspace}"
        user_id, member_token = create_active_user(client, token, "wechat-reader")
        member = auth_headers(member_token)
        client.post(
            root + "/members",
            headers=admin,
            json={"user_id": user_id, "role": "member"},
        ).raise_for_status()
        created = client.post(
            root + "/agents",
            headers=admin,
            json={"name": "Helper", "model_id": _seed_model(client, token, workspace)},
        )
        created.raise_for_status()
        agent_id = created.json()["id"]
        agent = root + "/agents/" + agent_id
        url = root + "/integrations/weixin"

        def publish(**changes):
            response = client.patch(
                agent, headers=admin, json={"published": True, **changes}
            )
            response.raise_for_status()
            return response.json()["current_published_version_id"]

        def info():
            return client.get(url, headers=member).json()

        original = publish()
        qr = client.post(url + "/qr", headers=member, json={"agent_id": agent_id})
        first_version = publish(instructions="Answer briefly.")
        assert first_version != original
        confirmation = client.post(
            url + "/poll", headers=member, json={"state": qr.json()["state"]}
        )
        assert confirmation.json() == {"status": "connected"}
        fake.updates.return_value = {"msgs": [message(1)], "get_updates_buf": "cursor"}
        asyncio.run(step())
        state = asyncio.run(step())
        first = asyncio.run(_current(state["inbox"][0]["run"]))
        assert first.agent_publication_version_id == first_version
        assert (
            _drive(first.id, model(ModelCompletion("Old reply", (), "stop")))
            == "finished"
        )
        assert asyncio.run(step())["inbox"][0]["reply"]

        # Unpublishing or restricting the audience pauses all iLink I/O.
        for changes in ({"published": False}, {"publication_scope": "private"}):
            publish(**changes)
            assert asyncio.run(step())["cursor"] == "cursor"
            assert info()["last_error"] == "paused"
            assert info()["agent_id"] == agent_id
            fake.send_text.assert_not_awaited()
            fake.updates.assert_awaited_once()
        paused = message(2)
        latest = publish(
            publication_scope="workspace", instructions="Answer in detail."
        )
        fake.updates.return_value = {"msgs": [message(1), paused, message(3)]}
        asyncio.run(step())
        asyncio.run(step())
        assert "Old reply" not in fake.send_text.await_args.args[2]
        assert len(asyncio.run(step())["inbox"]) == 1
        state = asyncio.run(step())
        current = asyncio.run(_current(state["inbox"][0]["run"]))
        assert current.goal == "Question 3"
        assert current.agent_publication_version_id == latest
        assert current.conversation_id == first.conversation_id
        assert info()["status"] == "connected" and info()["last_error"] is None
        fake.login.assert_awaited_once()
        assert (
            _drive(current.id, model(ModelCompletion("New reply", (), "stop")))
            == "finished"
        )
        asyncio.run(step())
        asyncio.run(step())
        assert fake.send_text.await_args.args[2] == "New reply"

        def unpublish_during_poll(_):
            publish(published=False)
            return {"msgs": [message(4)]}

        fake.updates.side_effect = unpublish_during_poll
        assert not asyncio.run(step())["inbox"]
        assert info()["last_error"] == "paused"
        publish()
        fake.updates.side_effect = api.LoginExpired
        assert not asyncio.run(step())
        assert info()["status"] == "reauthorization_required"
        assert info()["agent_id"] is None


async def install_github(workspace, user_id):
    connection = IntegrationConnection(
        workspace_id=workspace, user_id=user_id, provider="github", generation=1
    )
    service.accept_tokens(
        connection, {"access_token": "fixture-" + user_id}, settings()
    )
    async with get_session_factory()() as db:
        await integrations.save_connection(db, connection)
        await service.install_tools(db, connection)
        await db.commit()


def personal_integrations_test():
    """Only the channel owner's existing web consents can supply personal tools."""
    fake = AsyncMock()
    fake.qr.return_value = ("qr-private", "weixin://test")
    fake.login.return_value = GRANT
    done = ModelCompletion("Done", (), "stop")
    with (
        test_client() as client,
        patch("app.ports.weixin.client", return_value=fake),
        patch("app.application.agents.access.service.enqueue_prepared_agent_run"),
        patch("app.application.agents.runs.session.enqueue_prepared_agent_run"),
        patch("app.application.agents.runs.service.enqueue_prepared_agent_run"),
        patch("app.ports.integrations.verify_mailbox"),
        patch(
            "app.ports.integrations.call_mailbox", return_value={"sent": True}
        ) as mail,
        patch("app.adapters.llm.network.public_addresses", return_value=("8.8.8.8",)),
    ):
        token, workspace = activate_admin(client)
        admin = auth_headers(token)
        publisher = client.get("/api/v1/auth/me", headers=admin).json()["user"]["id"]
        owner, user_token = create_active_user(client, token, "wechat-member")
        member = auth_headers(user_token)
        root = f"/api/v1/workspaces/{workspace}"
        client.post(
            root + "/members", headers=admin, json={"user_id": owner, "role": "member"}
        ).raise_for_status()
        for user_id in (publisher, owner):
            asyncio.run(install_github(workspace, user_id))
        agent = client.post(
            root + "/agents",
            headers=admin,
            json={
                "name": "Shared helper",
                "model_id": _seed_model(client, token, workspace),
                "integrations": [
                    {
                        "provider": "github",
                        "operations": ["list_commits", "create_issue"],
                    },
                    {"provider": "mailbox", "operations": ["send_email"]},
                ],
            },
        )
        agent.raise_for_status()
        agent_id = agent.json()["id"]
        client.patch(
            root + "/agents/" + agent_id, headers=admin, json={"published": True}
        ).raise_for_status()
        chat = f"/api/v1/public/agents/{agent_id}/runs"

        def consent(headers, provider, generation):
            response = client.post(
                chat,
                headers=headers,
                json={"goal": "Use account", "integration": {"provider": provider}},
            )
            response.raise_for_status()
            identity = response.json()["id"]
            assert _drive(identity, model()) == "awaiting_input"
            endpoint = f"{chat}/{identity}"
            (question,) = client.get(endpoint, headers=headers).json()["questions"]
            client.post(
                endpoint + "/answers",
                headers=headers,
                json={
                    "answer": "connect",
                    "question_id": question["id"],
                    "connection_generation": generation,
                },
            ).raise_for_status()
            assert _drive(identity, model(done)) == "finished"

        url = root + "/integrations/weixin"

        def bind(headers, *messages):
            qr = client.post(url + "/qr", headers=headers, json={"agent_id": agent_id})
            poll = client.post(
                url + "/poll", headers=headers, json={"state": qr.json()["state"]}
            )
            assert poll.json()["status"] == "connected"
            fake.updates.return_value = {"msgs": [message(mid) for mid in messages]}
            asyncio.run(step())

        def next_run(consumer=owner):
            identity = asyncio.run(step())["inbox"][0]["run"]
            run = asyncio.run(_current(identity))
            assert run.consumer_id == consumer and run.execution_user_id == publisher
            assert not can_connect(run)
            return run

        # Installation and the publisher's consent are both insufficient.
        consent(admin, "github", 1)
        bind(member, 1, 2, 3, 4, 5)
        first = next_run()
        assert not any(t["kind"] == "integration" for t in first.tool_snapshots)
        assert _drive(first.id, model(done)) == "finished"
        asyncio.run(step())
        asyncio.run(step())

        consent(member, "github", 1)
        mailbox = client.post(
            root + "/integrations/mailbox/connect", headers=member, json=ACCOUNT
        )
        consent(member, "mailbox", mailbox.json()["generation"])
        run = next_run()
        personal = [t for t in run.tool_snapshots if t["kind"] == "integration"]
        assert {t["bound_by_user_id"] for t in personal} == {owner}
        names = {t["execution_spec"]["operation"]: t["function_name"] for t in personal}
        assert set(names) == {"list_commits", "create_issue", "send_email"}
        (guide,) = integration_guides(
            run, [tool_snapshot_from_payload(t) for t in personal]
        )

        async def github(
            provider, operation, args, grant, *_, check_connection, **kwargs
        ):
            await check_connection()
            assert provider == "github" and grant == {
                "access_token": "fixture-" + owner
            }
            return {"operation": operation}

        repo = {"repo": "example/demo"}
        stream = model(
            _call("load_skill", {"version_id": guide.version_id}),
            _call("search_tools", {"query": "github"}),
            _call("activate_tools", {"names": list(names.values())}),
            _call(names["list_commits"], repo),
            _call(names["create_issue"], {**repo, "title": "Review changes"}),
            _call(names["send_email"], OUTGOING),
            done,
        )
        with patch(
            "app.application.tools.runtime.adapters.integration.call_integration",
            side_effect=github,
        ) as cli:
            assert _drive(run.id, stream) == "awaiting_approval"
            assert [c.args[1] for c in cli.await_args_list] == [
                "list_commits",
                "create_issue",
            ]
            assert guide.version_id in str(stream.requests[0])
            assert names["list_commits"] in str(stream.requests[2])
            assert "connect_integration" not in str(stream.requests)
            mail.assert_not_awaited()
            calls = f"{chat}/{run.id}/tool-calls"
            pending = client.get(calls, headers=member).json()[-1]
            approve = f"{calls}/{pending['call_id']}/approve"
            assert client.post(approve, headers=admin).status_code == 404
            client.post(approve, headers=member).raise_for_status()
            assert _drive(run.id, stream) == "finished"
            mail.assert_awaited_once()
            assert mail.await_args.args[1] == "send_email"
        asyncio.run(step())
        asyncio.run(step())

        # Only the expanded GitHub scope needs fresh web consent.
        client.patch(
            root + "/agents/" + agent_id,
            headers=admin,
            json={
                "published": True,
                "integrations": [
                    {
                        "provider": "github",
                        "operations": ["list_commits", "create_issue", "list_issues"],
                    },
                    {"provider": "mailbox", "operations": ["send_email"]},
                ],
            },
        ).raise_for_status()
        unconfirmed = next_run()
        assert unconfirmed.conversation_id == run.conversation_id
        assert [
            t["execution_spec"]["operation"]
            for t in unconfirmed.tool_snapshots
            if t["kind"] == "integration"
        ] == ["send_email"]
        assert _drive(unconfirmed.id, model(done)) == "finished"
        asyncio.run(step())
        asyncio.run(step())
        consent(member, "github", 1)
        confirmed = next_run()
        assert {
            t["execution_spec"]["operation"]
            for t in confirmed.tool_snapshots
            if t["kind"] == "integration"
        } == {*names, "list_issues"}
        fake.login.assert_awaited_once()
        assert _drive(confirmed.id, model(done)) == "finished"
        asyncio.run(step())
        asyncio.run(step())

        # The next message must not reuse revoked or replaced connections.
        client.delete(root + "/integrations/github", headers=member).raise_for_status()
        client.post(
            root + "/integrations/mailbox/connect", headers=member, json=ACCOUNT
        ).raise_for_status()
        assert not any(t["kind"] == "integration" for t in next_run().tool_snapshots)

        # Even a private Agent must stop if Weixin disconnects during CLI staging.
        client.delete(url, headers=member).raise_for_status()
        client.patch(
            root + "/agents/" + agent_id,
            headers=admin,
            json={"published": True, "publication_scope": "private"},
        ).raise_for_status()
        consent(admin, "github", 1)
        bind(admin, 4)
        private = next_run(publisher)
        write = next(
            t["function_name"]
            for t in private.tool_snapshots
            if t["execution_spec"].get("operation") == "create_issue"
        )

        async def disconnect_before_write(*args, check_connection, **kwargs):
            async with get_session_factory()() as db:
                await disconnect(db, workspace, publisher)
            await check_connection()
            return {"created": True}

        stream = model(
            _call("activate_tools", {"names": [write]}),
            _call(write, {**repo, "title": "Cancelled"}),
            done,
        )
        with patch(
            "app.application.tools.runtime.adapters.integration.call_integration",
            side_effect=disconnect_before_write,
        ) as late:
            assert _drive(private.id, stream) == "finished"
            late.assert_awaited_once()
        (call,) = client.get(f"{chat}/{private.id}/tool-calls", headers=admin).json()
        assert call["status"] == "failed"


async def http_test():
    calls = []
    responses = iter(
        [
            {"qrcode": "l+1", "qrcode_img_content": "weixin://qr"},
            {"status": "scaned_but_redirect", "redirect_host": api.API_HOST},
            {"status": "confirmed_but_need_verifycode"},
            {
                "status": "confirmed",
                "ilink_bot_id": GRANT["bot"],
                "ilink_user_id": GRANT["owner"],
                "bot_token": GRANT["token"],
                "baseurl": "https://" + api.API_HOST + "/",
            },
            {"ret": 0, "msgs": []},
            {"ret": 0},
        ]
    )

    async def handler(request):
        calls.append(request)
        return httpx.Response(
            200, stream=httpx.ByteStream(json.dumps(next(responses)).encode())
        )

    client = adapter.ILinkClient()
    with patch.object(
        adapter, "shared_async_http_resource", return_value=httpx.MockTransport(handler)
    ):
        qr, content = await client.qr()
        assert content == "weixin://qr"
        assert calls[0].method == "POST" and "authorization" not in calls[0].headers
        assert calls[0].url.params["bot_type"] == "3"
        assert (await client.login(api.API_HOST, qr, None))["status"] == "scanned"
        assert (await client.login(api.API_HOST, qr, None))["status"] == "pin"
        grant = await client.login(api.API_HOST, qr, "0012")
        assert grant == GRANT
        assert calls[3].url.params["verify_code"] == "0012"
        assert calls[3].url.params["qrcode"] == qr
        assert "authorization" not in calls[3].headers
        await client.updates({**grant, "cursor": "next"})
        assert json.loads(calls[4].content)["get_updates_buf"] == "next"
        assert calls[4].headers["Authorization"] == "Bearer " + GRANT["token"]
        await client.send_text(grant, "reply-context", "response")
        sent = json.loads(calls[5].content)["msg"]
        assert (
            sent["to_user_id"] == GRANT["owner"]
            and sent["context_token"] == "reply-context"
        )

    async def idle(request):
        raise httpx.ReadTimeout("No changes", request=request)

    with patch.object(
        adapter, "shared_async_http_resource", return_value=httpx.MockTransport(idle)
    ):
        assert await client.login(api.API_HOST, qr, None) == {"status": "wait"}
        state = {**GRANT, "cursor": "keep"}
        receive(state, await client.updates(state))
        assert not state["inbox"] and state["cursor"] == "keep"
        try:
            await client.send_text(GRANT, "context", "reply")
        except api.ChannelError:
            pass
        else:
            raise AssertionError("Send timeout was reported as success")


async def recovery_test():
    """Recover a committed Run once and never send a superseded or deleted attachment."""
    db, client = AsyncMock(), AsyncMock()
    account = SimpleNamespace(workspace_id="workspace", user_id="owner")
    channel = SimpleNamespace(id="channel", agent_id="agent", connection_id="connection")
    current = SimpleNamespace(agent=SimpleNamespace(current_published_version_id="v2"))
    old = SimpleNamespace(
        id="run", status="running", agent_publication_version_id="v1",
        application_snapshot={"weixin_channel_id": channel.id},
    )
    entry = {"id": 1, "items": message()["item_list"], "context": "ctx"}
    state = {"inbox": [entry]}
    with (
        patch.object(runs, "get_agent_run_by_request", return_value=old),
        patch.object(receiver.agents, "create_external_agent_run") as create,
    ):
        await receiver._start(db, channel, state, settings(), client, account, current)
        assert entry["run"] == old.id and entry["version"] == "v1" and "items" not in entry
        create.assert_not_awaited()
        client.download.assert_not_awaited()
        with TestCase().assertRaises(StaleChannel):
            await receiver._start(db, SimpleNamespace(id="other", agent_id="agent"), state,
                                  settings(), client, account, current)
    with (
        patch.object(weixin, "current", return_value=True),
        patch.object(runs, "get_agent_run_by_id", return_value=old),
        patch.object(receiver.agents, "cancel_external_agent_run", side_effect=HTTPException(409)),
    ):
        await receiver._retire_superseded_run(db, channel, entry, account)
        assert "run" not in entry and entry["reply"] == [{"text": receiver._UPDATED}]

    entry.clear()
    entry.update(run=old.id, context="ctx", notified=True)
    with (
        patch.object(runs, "get_agent_run_poll_state", side_effect=[
            ("running",), None, ("cancelled",), ("succeeded",), ("succeeded",), ("succeeded",),
        ]),
        patch.object(receiver.agents, "get_external_agent_run", side_effect=[
            HTTPException(404), HTTPException(403), SimpleNamespace(application_snapshot={}),
        ]),
    ):
        await receiver._result(db, channel, state, settings(), account)
        assert "notified" not in entry and "reply" not in entry
        for _ in range(3):
            await receiver._result(db, channel, state, settings(), account)
            assert entry.pop("reply") == [{"text": receiver._FAILED}]
        with TestCase().assertRaises(HTTPException) as raised:
            await receiver._result(db, channel, state, settings(), account)
        assert raised.exception.status_code == 403
        with TestCase().assertRaises(StaleChannel):
            await receiver._result(db, channel, state, settings(), account)

    entry["reply"] = [{"file": "missing"}]
    with (
        patch.object(receiver, "get_generated_artifact", return_value=None),
        patch.object(weixin, "checkpoint", return_value=True),
    ):
        await receiver._deliver(db, channel, state, settings(), client, account)
    client.send_file.assert_not_awaited()
    client.send_text.assert_awaited_once()
    assert "missing" not in client.send_text.await_args.args[2] and not state["inbox"]

    # A publication change during submission must leave the input for a fresh
    # authorization check. A rejected or malformed message must not loop forever.
    previous = SimpleNamespace(agent=SimpleNamespace(current_published_version_id="v1"))
    with (
        patch.object(runs, "get_agent_run_by_request", return_value=None),
        patch.object(weixin, "current", return_value=True),
        patch.object(receiver, "_access", return_value=(account, current)),
        patch.object(receiver.agents, "create_external_agent_run", side_effect=[
            HTTPException(409), HTTPException(403), HTTPException(413), api.ChannelError(),
        ]),
    ):
        for context, expected in (
            (previous, None), (current, receiver._FAILED),
            (current, receiver._UNSUPPORTED), (current, receiver._UNSUPPORTED),
        ):
            entry = {"id": 2, "items": message(2)["item_list"]}
            state["inbox"] = [entry]
            await receiver._start(db, channel, state, settings(), client, account, context)
            if expected is None:
                assert "items" in entry and "reply" not in entry
            else:
                assert "items" not in entry and entry["reply"] == [{"text": expected}]


async def protocol_test():
    client = adapter.ILinkClient()
    records = []

    async def request(method, url, **kwargs):
        records.append((method, url, kwargs))
        if "getuploadurl" in url:
            return b'{"upload_param":"param"}', {}
        if "/c2c/upload" in url:
            assert "Authorization" not in kwargs["headers"]
            return b"", {"x-encrypted-param": "download"}
        if "/c2c/download" in url:
            return records[1][2]["body"], {}
        return b'{"ret":0}', {}

    with patch.object(adapter, "_request", side_effect=request):
        await client.send_file(GRANT, "context", "report.txt", b"hello")
        body = json.loads(records[2][2]["body"])
        assert body["msg"]["context_token"] == "context"
        item = body["msg"]["item_list"][0]
        assert await client.download(item, 5) == ("report.txt", b"hello")
        assert records[3][1].startswith("https://novac2c.cdn.weixin.qq.com/")
        assert "token" not in records[3][1]
        assert json.loads(records[0][2]["body"])["media_type"] == 3
        records.clear()
        image = b"\x89PNG\r\n\x1a\nimage"
        await client.send_file(GRANT, "context", "plot.png", image)
        assert json.loads(records[0][2]["body"])["media_type"] == 1
        item = json.loads(records[2][2]["body"])["msg"]["item_list"][0]
        assert item["type"] == 2 and item["image_item"]["mid_size"] == 16
        name, restored = await client.download(item, len(image))
        assert name.endswith(".png") and restored == image
    with patch.object(adapter, "_request", return_value=(b'{"errcode":-14}', {})):
        try:
            await client.updates(GRANT)
        except api.LoginExpired:
            pass
        else:
            raise AssertionError("Expired grant accepted")
    for host in (
        "http://127.0.0.1",
        "ilinkai.weixin.qq.com.bad.test",
        "ilinkai.weixin.qq.com@bad.test",
    ):
        try:
            adapter._host(host)
        except api.ChannelError:
            pass
        else:
            raise AssertionError("Untrusted destination")
    state = {**GRANT, "since": 0}
    receive(state, {"msgs": [message()]})
    receive(state, {"msgs": [message()]})
    assert not state["inbox"]
    assert message_content([{"type": 2}])[1]
    for value in ([], [{"type": 3, "voice_item": {}}], [{"type": 5}]):
        try:
            message_content(value)
        except ValueError:
            pass
        else:
            raise AssertionError("Missing text accepted")


if __name__ == "__main__":
    asyncio.run(http_test())
    asyncio.run(protocol_test())
    asyncio.run(recovery_test())
    channel_test()
    publication_test()
    personal_integrations_test()
    print("Weixin iLink checks passed.")
