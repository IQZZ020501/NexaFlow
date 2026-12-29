"""Reconcile long-lived Feishu subscriptions with short database leases."""

import asyncio
from contextlib import asynccontextmanager
from functools import partial

from fastapi import HTTPException

from app.application.agents import feishu_chat
from app.entities.defaults import new_id
from app.infra.db.repositories.governance import network
from app.infra.db.repositories.tools import feishu_chat as chats
from app.infra.db.session import get_session_factory
from app.infra.observability.logger import get_logger
from app.ports import feishu_chat as transport

logger = get_logger(__name__)


class Listeners:
    def __init__(self, settings):
        self.settings = settings
        self.owner = new_id()
        self.bots: dict[str, transport.Bot] = {}
        self.deliveries = {}

    async def on_message(self, binding_id, message):
        try:
            await feishu_chat.receive(binding_id, self.owner, message, self.settings)
        except HTTPException as exc:
            if exc.status_code not in {409, 422, 429, 503}:
                return
            bot = self.bots.get(binding_id)
            async with get_session_factory()() as db:
                binding = await chats.current(db, binding_id, lease_id=self.owner)
            if bot and binding and feishu_chat.accepts(binding, message):
                text = (
                    "消息过长，请缩短到 4000 字以内。"
                    if exc.status_code == 422
                    else "当前无法接收新消息，请稍后重试。"
                )
                await bot.reply(message.chat_id, message.message_id, text)
        except Exception:
            logger.warning("Feishu message processing failed")
            raise

    async def _stop(self, key):
        bot = self.bots.pop(key)
        await bot.stop()

    async def _deliver(self, run_id):
        try:
            async with asyncio.timeout(30):
                await feishu_chat.deliver(run_id, self.owner, self.bots)
        except Exception:
            logger.warning("Feishu reply delivery failed")
        finally:
            self.deliveries.pop(run_id, None)

    async def reconcile(self):
        online = {key for key, bot in self.bots.items() if bot.online}
        async with get_session_factory()() as db:
            rules = (await network.get(db)).rules if self.bots else {}
            online = {key for key in online if rules.get(self.bots[key].host) != "deny"}
            subscriptions = await chats.claim(db, self.owner, online)
            await db.commit()
        keep = {binding.id for binding in subscriptions}
        for key, bot in list(self.bots.items()):
            if key not in keep or not bot.alive or rules.get(bot.host) == "deny":
                await self._stop(key)
        for binding in subscriptions:
            if binding.id in self.bots:
                continue
            try:
                async with get_session_factory()() as db:
                    credentials = await feishu_chat.credentials(
                        db, binding, self.settings
                    )
                self.bots[binding.id] = transport.connect(
                    *credentials,
                    binding.allow_groups,
                    partial(self.on_message, binding.id),
                )
            except Exception:
                logger.warning("Feishu bot unavailable")
        if online:
            async with get_session_factory()() as db:
                ready = await chats.ready_replies(db, online.intersection(self.bots))
            for run_id in ready:
                if run_id not in self.deliveries:
                    self.deliveries[run_id] = asyncio.create_task(self._deliver(run_id))

    async def run(self):
        while True:
            try:
                await self.reconcile()
            except Exception:
                logger.warning("Feishu listener synchronization failed")
            await asyncio.sleep(3)

    async def close(self):
        for task in self.deliveries.values():
            task.cancel()
        await asyncio.gather(*self.deliveries.values(), return_exceptions=True)
        await asyncio.gather(
            *(self._stop(key) for key in list(self.bots)), return_exceptions=True
        )
        async with get_session_factory()() as db:
            await chats.release(db, self.owner)
            await db.commit()


@asynccontextmanager
async def listen(settings):
    if settings.environment == "test" or not settings.execution_enabled:
        yield
        return
    listeners = Listeners(settings)
    task = asyncio.create_task(listeners.run())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await listeners.close()
