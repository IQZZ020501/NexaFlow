"""Exercise the personal iLink channel without contacting Weixin or a live model."""

import asyncio
import json
from dataclasses import replace
from datetime import timedelta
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

from app.adapters.integrations import weixin as adapter
from app.application.artifacts.service import create_generated_artifact
from app.application.runs.lifecycle import require_agent_run_access
from app.application.weixin.receiver import StaleChannel, process
from app.domain.tools.catalog.web_search import build_web_search_tool
from app.domain.tools.integrations.models import WeixinChannel
from app.domain.tools.integrations.service import unseal
from app.domain.tools.integrations.weixin import message_content, receive
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.tools import weixin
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
        tool, version, _ = build_web_search_tool(workspace)
        payload = {
            "name": "Weixin test",
            "model_id": _seed_model(client, token, workspace),
            "tools": [{"tool_id": tool.id, "version_id": version.id}],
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
        with patch(
            "app.application.tools.runtime.adapters.builtin.search_web", return_value=[]
        ) as search:
            assert _drive(run_id, model(search_call, reply)) == "finished"
            search.assert_awaited_once()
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
        fake.updates.return_value = {"msgs": [message(3)]}
        asyncio.run(step())
        state = asyncio.run(step())
        pending_run = asyncio.run(_current(state["inbox"][0]["run"]))
        assert pending_run.conversation_id != run.conversation_id
        assert pending_run.consumer_id == member_id != pending_run.execution_user_id
        asyncio.run(authorization(pending_run, True))
        client.patch(
            agent, headers=headers, json={"published": True, "integrations": []}
        ).raise_for_status()
        asyncio.run(authorization(pending_run, False))
        assert not asyncio.run(step())
        assert (
            client.get(url, headers=member).json()["status"]
            == "reauthorization_required"
        )
        assert fake.send_text.await_count == 3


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
    channel_test()
    print("Weixin iLink checks passed.")
