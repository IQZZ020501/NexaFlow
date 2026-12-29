"""Exercise the real bot grant, queue, Agent loop and outbox without a live account."""

import asyncio
import base64
import gzip
import hashlib
import json
import unittest
from dataclasses import replace
from datetime import timedelta
from unittest.mock import AsyncMock, Mock, patch
from urllib.parse import parse_qs, urlsplit

from fastapi import HTTPException
from tests.agents.interactive import _current, _drive
from tests.agents.personal_integrations import model
from tests.automations.api import _seed_model
from tests.support import (
    activate_admin,
    auth_headers,
    create_active_user,
    settings,
    test_client,
)

from app.adapters.integrations import feishu
from app.adapters.integrations import feishu_chat as adapter
from app.application.agents import feishu_chat
from app.application.projects.chat import require_writable_conversation
from app.application.runs.lifecycle import require_agent_run_access
from app.bootstrap.feishu_chat import Listeners
from app.domain.tools.integrations import service
from app.entities.defaults import utc_now
from app.entities.tools.integrations import IntegrationConnection
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.tools import feishu_chat as chats
from app.infra.db.repositories.tools import integrations
from app.infra.db.session import get_session_factory
from app.ports.feishu_chat import Message
from app.ports.integrations import IntegrationProviderError
from app.ports.llm import ModelCompletion

GRANT = {
    "brand": "feishu",
    "client_id": "cli_app",
    "client_secret": "secret",
    "access_token": "personal",
}
OWNER = {"data": {"open_id": "ou_actor"}}
BEGIN = {
    "device_code": "protected",
    "verification_uri_complete": "https://open.feishu.cn/page/cli?user_code=test",
}
CONFIRMED = {
    "client_id": "cli_app",
    "client_secret": "secret",
    "user_info": OWNER["data"],
}


class GrantTests(unittest.IsolatedAsyncioTestCase):
    async def test_chat_update_validates_app_and_owner(self):
        request = AsyncMock(side_effect=[OWNER, BEGIN])
        step = await feishu.authorize(
            "chat", {**GRANT, "chat": {"allow_groups": False}}, request
        )
        self.assertNotIn("protected", str(step["authorization"]))
        query = parse_qs(urlsplit(step["authorization"]["authorization_url"]).query)
        self.assertEqual(query["clientID"], ["cli_app"])
        scopes = json.loads(
            gzip.decompress(base64.urlsafe_b64decode(query["addons"][0] + "==="))
        )
        self.assertEqual(scopes["events"]["items"]["tenant"], ["im.message.receive_v1"])
        self.assertNotIn("im:message.group_at_msg:readonly", scopes["scopes"]["tenant"])
        for bad in (
            {"client_id": "cli_other"},
            {"user_info": {}},
            {"user_info": {"open_id": "ou_other"}},
        ):
            with self.assertRaises(IntegrationProviderError):
                await feishu.authorize(
                    "poll",
                    step["credentials"],
                    AsyncMock(return_value={**CONFIRMED, **bad}),
                )

    async def test_registration_supports_short_code_and_optional_mentions(self):
        for response in (
            {"user_code": "code"},
            {
                "verification_uri": "https://open.feishu.cn/page/cli",
                "user_code": "code",
            },
        ):
            step = await feishu.authorize(
                "chat",
                {**GRANT, "chat": {"allow_groups": True}},
                AsyncMock(side_effect=[OWNER, {"device_code": "private", **response}]),
            )
            url = urlsplit(step["authorization"]["authorization_url"])
            self.assertEqual(url.hostname, "open.feishu.cn")
            query = parse_qs(url.query)
            self.assertEqual(query["user_code"], ["code"])
            addons = json.loads(
                gzip.decompress(base64.urlsafe_b64decode(query["addons"][0] + "==="))
            )
            self.assertIn(
                "im:message.group_at_msg:readonly", addons["scopes"]["tenant"]
            )
        with self.assertRaises(IntegrationProviderError):
            await feishu.authorize(
                "chat",
                {**GRANT, "chat": {"allow_groups": False}},
                AsyncMock(
                    side_effect=[
                        OWNER,
                        {**BEGIN, "verification_uri_complete": "https://example.com/"},
                    ]
                ),
            )

    async def test_sdk_dispatch_and_reply(self):
        receive = AsyncMock()
        sdk = adapter.sdk
        with patch.object(adapter.Channel, "_listen", new=AsyncMock()):
            bot = adapter.Channel("feishu", "cli_id", "secret", True, receive)
        bot.pipeline.set_bot_open_id("ou_bot")
        payload = {
            "header": {"app_id": "cli_id", "event_type": "im.message.receive_v1"},
            "event": {
                "message": {
                    "chat_id": "oc_1",
                    "chat_type": "group",
                    "message_id": "om_1",
                    "create_time": "1",
                    "mentions": [
                        {"key": "@_user_1", "id": {"open_id": "ou_bot"}, "name": "Bot"}
                    ],
                    "message_type": "text",
                    "content": json.dumps({"text": "@_user_1 hi"}),
                },
                "sender": {"sender_type": "user", "sender_id": {"open_id": "ou_owner"}},
            },
        }

        def frame():
            packet = adapter.Frame()
            packet.method, packet.service, packet.SeqID, packet.LogID = 1, 1, 0, 0
            for key, value in {
                "sum": "1",
                "seq": "0",
                "type": "event",
                "message_id": "packet",
            }.items():
                header = packet.headers.add()
                header.key, header.value = key, value
            packet.payload = json.dumps(payload).encode()
            return packet.SerializeToString()

        socket = AsyncMock()
        await bot._frame(socket, frame())
        msg = receive.await_args.args[0]
        self.assertEqual(
            replace(msg, text=msg.text.strip()),
            Message("om_1", "oc_1", "group", "ou_owner", True, "hi", 1),
        )
        reply = adapter.Frame()
        reply.ParseFromString(socket.send.await_args.args[0])
        self.assertEqual(json.loads(reply.payload)["code"], 200)
        payload["event"]["sender"]["sender_type"] = "app"
        await bot._frame(socket, frame())
        self.assertEqual(receive.await_count, 1)
        try:
            with patch.object(
                bot.channel,
                "send",
                new=AsyncMock(return_value=sdk.SendResult(success=True)),
            ) as send:
                bot.online = True
                self.assertTrue(await bot.reply("oc_1", "om_1", "a" * 3001))
                self.assertTrue(await bot.reply("oc_1", "om_1", "a" * 3001))
                opts = [call.args[2] for call in send.await_args_list]
                self.assertEqual(opts[0].uuid, opts[2].uuid)
                self.assertNotEqual(opts[0].uuid, opts[1].uuid)
                self.assertEqual(opts[0].reply_target_gone, "fail")
            # Exercise the actual SDK serializer without reaching the network.
            driver = AsyncMock()
            driver.reply_message.return_value = {
                "code": 0,
                "data": {"message_id": "om_sent"},
            }
            with patch.object(bot.channel._sender, "_driver", driver):
                self.assertTrue(await bot.reply("oc_1", "om_1", "回答"))
                sent = driver.reply_message.await_args.kwargs
                self.assertEqual(sent["message_id"], "om_1")
                self.assertEqual(sent["uuid"], opts[0].uuid)
                self.assertEqual(sent["msg_type"], "text")
                self.assertEqual(json.loads(sent["content"]), {"text": "回答"})
                driver.create_message.assert_not_called()
        finally:
            await bot.stop()
        self.assertFalse(await bot.reply("oc_1", "om_1", "offline"))

    async def test_independent_websockets_and_reconnect(self):
        class Socket:
            def __init__(self):
                self.ready = asyncio.Event()
                self.close = asyncio.Event()

            async def __aenter__(self):
                return self

            async def __aexit__(self, *_):
                self.close.set()

            def __aiter__(self):
                return self

            async def __anext__(self):
                await self.close.wait()
                raise StopAsyncIteration

            async def send(self, data):
                self.ready.set()

        sockets = [Socket() for _ in range(3)]
        sdk = adapter.sdk
        with (
            patch.object(
                sdk.FeishuChannel,
                "resolve_bot_identity",
                return_value=Mock(open_id="ou_bot"),
            ),
            patch.object(
                sdk.ws.Client,
                "_get_conn_url",
                return_value="wss://msg-frontier.feishu.cn/ws?service_id=1",
            ),
            patch.object(adapter, "connect", side_effect=sockets),
        ):
            channels = [
                adapter.Channel("feishu", f"cli_{i}", "secret", True, AsyncMock())
                for i in range(2)
            ]
            try:
                async with asyncio.timeout(6):
                    for socket in sockets[:2]:
                        await socket.ready.wait()
                    self.assertTrue(all(c.online for c in channels))
                    sockets[0].close.set()
                    await sockets[2].ready.wait()
                    self.assertFalse(sockets[1].close.is_set())
            finally:
                await asyncio.gather(*(bot.stop() for bot in channels))
            self.assertTrue(all(not bot.online and not bot.alive for bot in channels))


class BotTests(unittest.TestCase):
    def setUp(self):
        self.client = self.enterContext(test_client())
        self.enterContext(
            patch(
                "app.adapters.llm.network.public_addresses", return_value=("8.8.8.8",)
            )
        )
        self.enqueue = self.enterContext(
            patch.object(feishu_chat, "enqueue_prepared_agent_run", new=AsyncMock())
        )
        token, self.workspace = activate_admin(self.client)
        self.headers = auth_headers(token)
        self.user = self.client.get("/api/v1/auth/me", headers=self.headers).json()[
            "user"
        ]["id"]
        base = f"/api/v1/workspaces/{self.workspace}"
        self.root = base + "/integrations/feishu"
        self.chat = self.root + "/chat"
        self.model = _seed_model(self.client, token, self.workspace)
        response = self.client.post(
            base + "/agents",
            headers=self.headers,
            json={
                "name": "Assistant",
                "model_id": self.model,
                "integrations": [
                    {"provider": "mailbox", "operations": ["list_emails"]}
                ],
            },
        )
        response.raise_for_status()
        self.agent = response.json()["id"]
        self.url = base + "/agents/" + self.agent
        self.options = {"agent_id": self.agent, "allow_groups": True}
        self.assertEqual(self.start().status_code, 404)
        self.client.patch(
            self.url,
            headers=self.headers,
            json={"published": True, "publication_scope": "private"},
        ).raise_for_status()
        self.account = IntegrationConnection(
            workspace_id=self.workspace,
            user_id=self.user,
            provider="feishu",
            status="connected",
            generation=1,
            secrets_ciphertext=service.seal(GRANT, settings()),
        )

        async def setup():
            async with get_session_factory()() as db:
                await integrations.save_connection(db, self.account)
                await db.commit()

        asyncio.run(setup())
        self.member_id, member = create_active_user(self.client, token, "unrelated")
        self.member_headers = auth_headers(member)
        self.assertFalse(
            self.client.get(self.chat, headers=auth_headers(member)).is_success
        )
        self.assertEqual(
            self.info()["agents"], [{"name": "Assistant", "id": self.agent}]
        )
        self.request = self.enterContext(
            patch("app.adapters.integrations.client._request", new=AsyncMock())
        )
        self.request.side_effect = [
            OWNER,
            BEGIN,
            {"error": "authorization_pending"},
            CONFIRMED,
        ]
        step = self.start()
        step.raise_for_status()
        self.assertEqual(step.json()["phase"], "chat")
        self.assertNotIn("secret", step.text)
        self.state = step.json()["state"]
        self.assertTrue(self.poll().json()["authorization_pending"])
        self.assertFalse(self.info()["agent_id"])
        self.poll().raise_for_status()
        self.assertEqual(self.info()["agent_id"], self.agent)
        self.bot = Mock(
            online=True,
            host="open.feishu.cn",
            alive=True,
            reply=AsyncMock(return_value=True),
            stop=AsyncMock(),
        )
        self.connect = self.enterContext(
            patch("app.ports.feishu_chat.connect", return_value=self.bot)
        )

        async def listen():
            listeners = Listeners(settings())
            await listeners.reconcile()
            await listeners.reconcile()
            return listeners

        self.listeners = asyncio.run(listen())
        self.connect.assert_called_once()
        self.assertNotIn("personal", str(self.connect.call_args))
        self.binding = next(iter(self.listeners.bots))
        self.msg = Message(
            "om_1",
            "oc_1",
            "p2p",
            "ou_actor",
            False,
            "First turn",
            int(utc_now().timestamp() * 1000) + 1,
        )

    def info(self):
        result = self.client.get(self.chat, headers=self.headers)
        result.raise_for_status()
        return result.json()

    def start(self):
        return self.client.post(
            self.chat + "/authorize", headers=self.headers, json=self.options
        )

    def poll(self):
        async def allow():
            async with get_session_factory()() as db:
                row = await integrations.authorization(
                    db, hashlib.sha256(self.state.encode()).hexdigest()
                )
                row.next_poll_at = utc_now() - timedelta(seconds=1)
                await integrations.save_authorization(db, row)
                await db.commit()

        asyncio.run(allow())
        return self.client.post(
            self.root + "/callback", headers=self.headers, json={"state": self.state}
        )

    def receive(self, **updates):
        return asyncio.run(
            feishu_chat.receive(
                self.binding,
                self.listeners.owner,
                replace(self.msg, **updates),
                settings(),
            )
        )

    def finish(self, run_id, answer):
        provider = model(ModelCompletion(answer, (), "stop"))
        self.assertEqual(_drive(run_id, provider), "finished")
        run = asyncio.run(_current(run_id))
        self.assertEqual(run.status, "succeeded", run.last_error)
        return provider.requests

    def test_chat_isolation_recovery_and_followup(self):
        self.assertTrue(self.info()["online"])
        for invalid in (
            {"sender": "other"},
            {"chat_type": "group"},
            {"created_ms": 1},
            {"text": " "},
            {"chat_type": "unknown"},
        ):
            self.assertIsNone(self.receive(**invalid))
        ident = self.receive()
        self.assertIsNotNone(ident)
        self.assertIsNone(self.receive())
        self.enqueue.assert_awaited_once()
        run = asyncio.run(_current(ident))
        self.assertEqual(run.application_snapshot["approval_mode"], "full_access")
        self.assertNotIn("interactive_tools", run.application_snapshot)
        self.assertNotIn("user_memory", run.application_snapshot)
        self.assertFalse(run.tool_snapshots)
        with self.assertRaises(HTTPException):
            asyncio.run(require_writable_conversation(None, run))
        self.finish(ident, "Private answer")
        browser = self.client.post(
            f"/api/v1/public/agents/{self.agent}/runs",
            headers=self.headers,
            json={"conversation_id": run.conversation_id, "goal": "New browser turn"},
        )
        self.assertEqual(browser.status_code, 403)
        self.bot.reply.side_effect = [False, True]

        async def recover():
            async with get_session_factory()() as db:
                self.assertEqual(await chats.claim(db, "other", set()), [])
                self.assertEqual(
                    await agents.private_conversation_run_ids(db, [ident]), {ident}
                )
            for _ in range(3):
                await self.listeners.reconcile()
                await asyncio.gather(*self.listeners.deliveries.values())

        asyncio.run(recover())
        self.assertEqual(self.bot.reply.await_count, 2)
        self.bot.reply.assert_awaited_with("oc_1", "om_1", "Private answer")
        next_id = self.receive(message_id="om_2", text="Continue")
        self.assertIn("Private answer", str(self.finish(next_id, "Continued")))
        group = self.receive(
            message_id="om_3", chat_type="group", mentioned=True, text="Group question"
        )
        self.assertNotIn("Private answer", str(self.finish(group, "Group answer")))
        group_run = asyncio.run(_current(group))
        self.assertEqual(group_run.application_snapshot["approval_mode"], "full_access")
        self.assertNotEqual(run.conversation_id, group_run.conversation_id)
        asyncio.run(self.listeners.close())

    def test_cancel_disable_and_revoke(self):
        self.request.side_effect = [OWNER, BEGIN]
        self.state = self.start().json()["state"]
        self.client.post(
            self.root + "/cancel", headers=self.headers, json={"state": self.state}
        ).raise_for_status()
        self.assertEqual(self.info()["agent_id"], self.agent)
        ident = self.receive()
        self.client.delete(self.chat, headers=self.headers).raise_for_status()
        self.assertIsNone(self.info()["agent_id"])
        self.assertIsNone(self.receive(message_id="om_4"))

        async def check():
            async with get_session_factory()() as db:
                self.assertFalse(await chats.ready_replies(db, [self.binding]))
                with self.assertRaises(HTTPException):
                    await require_agent_run_access(
                        db, await agents.get_agent_run_by_id(db, ident)
                    )
                account = await integrations.connection_by_id(db, self.account.id)
                self.assertEqual(account.status, "connected")
                self.assertEqual(
                    service.unseal(account.secrets_ciphertext, settings()), GRANT
                )
            await self.listeners.reconcile()
            self.bot.stop.assert_called_once()

        asyncio.run(check())

    def test_member_cannot_see_or_change_another_owners_chat(self):
        self.client.post(
            f"/api/v1/workspaces/{self.workspace}/members",
            headers=self.headers,
            json={"user_id": self.member_id, "role": "member"},
        ).raise_for_status()
        info = self.client.get(self.chat, headers=self.member_headers).json()
        self.assertEqual(info["agents"], [])
        self.assertIsNone(info["agent_id"])
        self.assertEqual(
            self.client.post(
                self.chat + "/authorize", headers=self.member_headers, json=self.options
            ).status_code,
            404,
        )
        self.client.delete(self.chat, headers=self.member_headers).raise_for_status()
        self.assertTrue(self.info()["online"])

    def test_rebind_drops_pending_reply_and_turns_off_groups(self):
        ident = self.receive()
        self.finish(ident, "Old private answer")
        base = f"/api/v1/workspaces/{self.workspace}/agents"
        second = self.client.post(
            base, headers=self.headers, json={"name": "Another", "model_id": self.model}
        ).json()["id"]
        self.client.patch(
            base + "/" + second,
            headers=self.headers,
            json={"published": True, "publication_scope": "workspace"},
        ).raise_for_status()
        self.options = {"agent_id": second}
        self.request.side_effect = [OWNER, BEGIN, CONFIRMED]
        self.state = self.start().json()["state"]
        self.poll().raise_for_status()
        self.assertEqual(self.info()["agent_id"], second)
        self.assertFalse(self.info()["allow_groups"])
        self.assertIsNone(self.receive(message_id="stale"))
        asyncio.run(self.listeners.reconcile())
        self.bot.stop.assert_awaited_once()
        self.bot.reply.assert_not_called()
        self.assertNotIn(self.binding, self.listeners.bots)
        self.binding = next(iter(self.listeners.bots))
        self.msg = replace(self.msg, created_ms=int(utc_now().timestamp() * 1000) + 1)
        self.assertIsNone(
            self.receive(message_id="group", chat_type="group", mentioned=True)
        )
        new_run = self.receive(message_id="new")
        self.assertEqual(asyncio.run(_current(new_run)).agent_id, second)
        self.assertNotIn("Old private answer", str(self.finish(new_run, "New answer")))

    def test_unpublish_before_delivery_and_long_text(self):
        asyncio.run(
            self.listeners.on_message(self.binding, replace(self.msg, text="x" * 4001))
        )
        self.assertIn("4000", self.bot.reply.await_args.args[2])
        self.bot.reply.reset_mock()
        ident = self.receive()
        self.finish(ident, "Undelivered")
        self.client.patch(
            self.url, headers=self.headers, json={"published": False}
        ).raise_for_status()
        self.assertFalse(self.info()["online"])
        asyncio.run(
            feishu_chat.deliver(ident, self.listeners.owner, self.listeners.bots)
        )
        asyncio.run(self.listeners.reconcile())
        self.bot.reply.assert_not_called()
        self.bot.stop.assert_awaited_once()

    def test_disable_blocks_late_bot_grant_but_preserves_user_renewal(self):
        self.request.side_effect = [OWNER, BEGIN]
        state = self.start().json()["state"]
        self.client.delete(self.chat, headers=self.headers).raise_for_status()
        self.assertEqual(
            self.client.post(
                self.root + "/callback", headers=self.headers, json={"state": state}
            ).status_code,
            400,
        )
        self.request.side_effect = [OWNER, BEGIN, {"error": "authorization_pending"}]
        self.state = self.client.post(
            self.root + "/reauthorize", headers=self.headers
        ).json()["state"]
        self.client.delete(self.chat, headers=self.headers).raise_for_status()
        self.assertTrue(self.poll().json()["authorization_pending"])

    def test_uninstall_removes_binding(self):
        self.client.delete(self.root, headers=self.headers).raise_for_status()
        self.assertFalse(self.info()["agent_id"])
        self.assertIsNone(self.receive())


if __name__ == "__main__":
    unittest.main()
