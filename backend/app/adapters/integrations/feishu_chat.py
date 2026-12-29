"""One async Feishu WebSocket per binding. No personal user tokens."""

import asyncio
import hashlib
import json
import logging
from urllib.parse import parse_qs, urlsplit

import lark_channel as sdk
from lark_channel.channel.normalize.pipeline import PipelineConfig, PipelineDeps
from lark_channel.ws.client import Frame, FrameType, _new_ping_frame
from websockets.asyncio.client import connect

from app.ports.feishu_chat import Message

# websockets debug logs include the signed handshake URL and payloads.
_socket_log = logging.Logger("feishu.websocket", level=logging.CRITICAL)


class Channel:
    def __init__(self, brand, client_id, client_secret, allow_groups, receive):
        self.app_id = client_id
        self.groups = allow_groups
        self.receive = receive
        domain = {"feishu": sdk.FEISHU_DOMAIN, "lark": sdk.LARK_DOMAIN}[brand]
        self.host = urlsplit(domain).netloc
        security = sdk.SecurityConfig(
            mode="strict",
            allow_local_insecure_ws=False,
            max_ws_fragment_parts=32,
            max_ws_fragment_bytes=2**20,
        )
        self.channel = sdk.FeishuChannel(
            app_id=client_id,
            app_secret=client_secret,
            domain=domain,
            log_level=sdk.LogLevel.CRITICAL,
            security=security,
            transport=sdk.TransportConfig(http_timeout_seconds=10),
        )
        self.pipeline = sdk.InboundPipeline(
            PipelineConfig(security=security), PipelineDeps()
        )
        # SDK 1.4.0 Client.start() drives a module-global loop with
        # run_until_complete. Use its endpoint, protobuf, fragment and heartbeat
        # support on independent async connections instead. ACK after admission.
        self.ws = sdk.ws.Client(
            client_id,
            client_secret,
            domain=domain,
            log_level=sdk.LogLevel.CRITICAL,
            security=security,
        )
        self.online = False
        self.task = asyncio.create_task(self._listen())

    @property
    def alive(self):
        return not self.task.done()

    async def stop(self):
        self.online = False
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)

    async def _listen(self):
        delay = 2
        while True:
            try:
                identity = await self.channel.resolve_bot_identity()
                if not identity or not identity.open_id:
                    raise ValueError("Missing Feishu bot identity")
                self.pipeline.set_bot_open_id(identity.open_id)
                url = await asyncio.to_thread(self.ws._get_conn_url, timeout=10)
                parsed = urlsplit(url)
                if (
                    parsed.scheme != "wss"
                    or not parsed.hostname
                    or not parsed.hostname.endswith(
                        (".feishu.cn", ".larksuite.com", ".larkoffice.com")
                    )
                    or parsed.username
                    or parsed.password
                    or parsed.port not in (443, None)
                ):
                    raise ValueError("Invalid Feishu endpoint")
                service = int(parse_qs(parsed.query)["service_id"][0])
                async with connect(
                    url,
                    proxy=None,
                    open_timeout=10,
                    close_timeout=2,
                    logger=_socket_log,
                ) as socket:
                    self.online = True
                    delay = 2
                    async with asyncio.TaskGroup() as tasks:
                        heartbeat = tasks.create_task(self._ping(socket, service))
                        async for data in socket:
                            await self._frame(socket, data)
                        heartbeat.cancel()
            except Exception:
                # The SDK and socket exceptions may carry a signed URL.
                # Surface connectivity via the binding's status, never raw errors.
                pass
            finally:
                self.online = False
            await asyncio.sleep(delay)
            delay = min(60, delay * 2)

    async def _ping(self, socket, service):
        while True:
            await socket.send(_new_ping_frame(service).SerializeToString())
            await asyncio.sleep(self.ws._ping_interval)

    async def _frame(self, socket, data):
        frame = Frame()
        frame.ParseFromString(data)
        if frame.method == FrameType.CONTROL.value:
            await self.ws._handle_control_frame(frame)
            return
        headers = {h.key: h.value for h in frame.headers}
        if frame.method != FrameType.DATA.value or headers.get("type") != "event":
            return
        payload = self.ws._combine(
            headers["message_id"],
            int(headers["sum"]),
            int(headers["seq"]),
            frame.payload,
        )
        if payload is None:
            return
        try:
            await self._event(json.loads(payload))
            frame.payload = b'{"code":200}'
        except Exception:
            frame.payload = b'{"code":500}'
        await socket.send(frame.SerializeToString())

    async def _event(self, payload):
        header = payload.get("header", {})
        if (
            header.get("app_id") != self.app_id
            or header.get("event_type") != "im.message.receive_v1"
        ):
            return
        event = payload["event"]
        sender, raw = event["sender"], event["message"]
        if (
            sender.get("sender_type") != "user"
            or raw.get("message_type") != "text"
            or raw.get("chat_type")
            not in (("p2p", "group") if self.groups else ("p2p",))
        ):
            return
        msg = await self.pipeline.normalize(message_event=raw, sender=sender)
        if msg and isinstance(msg.content, sdk.TextContent):
            await self.receive(
                Message(
                    msg.id,
                    msg.conversation.chat_id,
                    msg.conversation.chat_type,
                    msg.sender.open_id,
                    msg.mentioned_bot,
                    msg.body_text,
                    msg.create_time,
                )
            )

    async def reply(self, chat_id, message_id, text):
        # Supply a stable UUID per part, including after process restarts.
        for start in range(0, len(text), 3000):
            if not self.online:
                return False
            key = hashlib.sha256(f"{message_id}:{start}".encode()).hexdigest()[:32]
            result = await self.channel.send(
                chat_id,
                {"text": text[start : start + 3000]},
                sdk.SendOpts(reply_to=message_id, uuid=key, reply_target_gone="fail"),
            )
            if not result.success:
                return False
        return True
