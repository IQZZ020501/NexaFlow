"""Accept verified Feishu messages as restricted, signed-in published chats."""

import hashlib
from datetime import timedelta

from fastapi import HTTPException

from app.application.agents.access.service import _enforce_rate_limit
from app.application.agents.runs.requests import replay_run_request
from app.application.agents.runs.service import (
    enqueue_prepared_agent_run,
    prepare_agent_run,
)
from app.application.publications.service import get_workspace_published_agent_context
from app.application.runs.admission import persist_queued_run
from app.domain.agents.models import AGENT_RUN_SUCCEEDED_STATUS
from app.domain.tools.integrations.service import unseal, utc
from app.entities.defaults import utc_now
from app.entities.tools.integrations import FeishuReply
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.governance import network
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.tools import feishu_chat as chats
from app.infra.db.repositories.tools import integrations
from app.infra.db.session import get_session_factory
from app.infra.execution.network import egress_decision
from app.ports.feishu_chat import Message


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


async def _context(db, binding):
    account = await integrations.connection_by_id(db, binding.connection_id)
    if (
        not account
        or account.generation != binding.generation
        or account.status != "connected"
    ):
        raise HTTPException(403, "Agent access denied.")
    actor = await users.get_user_by_id(db, account.user_id)
    if not actor or not actor.is_active or actor.must_change_password:
        raise HTTPException(403, "Agent access denied.")
    context = await get_workspace_published_agent_context(db, binding.agent_id, actor)
    if (
        context.agent.workspace_id != account.workspace_id
        or not context.publication_version
    ):
        raise HTTPException(403, "Agent access denied.")
    return account, context


async def credentials(db, binding, settings):
    account, _ = await _context(db, binding)
    grant = unseal(account.secrets_ciphertext, settings)
    brand = grant["brand"]
    if _digest(f"{brand}:{grant['client_id']}") != binding.app_digest:
        raise HTTPException(403, "Agent access denied.")
    host = {"feishu": "open.feishu.cn", "lark": "open.larksuite.com"}[brand]
    if egress_decision((await network.get(db)).rules, [host]) == "deny":
        raise HTTPException(403, "Agent access denied.")
    return brand, grant["client_id"], grant["client_secret"]


def accepts(binding, message: Message) -> bool:
    return bool(
        message.sender
        and _digest(message.sender) == binding.owner_digest
        and message.message_id
        and len(message.message_id) <= 256
        and message.chat_id
        and len(message.chat_id) <= 256
        and message.created_ms >= int(utc(binding.created_at).timestamp() * 1000)
        and message.text.strip()
        and (
            message.chat_type == "p2p"
            or (
                binding.allow_groups
                and message.chat_type == "group"
                and message.mentioned
            )
        )
    )


async def receive(binding_id, lease_id, message: Message, settings):
    async with get_session_factory()() as db:
        binding = await chats.current(db, binding_id, lease_id=lease_id)
        if not binding or not accepts(binding, message):
            return None
        account, context = await _context(db, binding)
        goal = message.text.strip()
        if len(goal) > 4000:
            raise HTTPException(422, "Message too long.")
        # A newly bound bot and each new publication start with fresh context.
        scope = f"{binding.id}:{context.publication_version.id}:{message.chat_type}:{message.chat_id}"
        conversation = "fs:" + _digest(scope)[:32]
        request_id = _digest(f"feishu:{binding.app_digest}:{message.message_id}")
        previous, fingerprint = await replay_run_request(
            db,
            account.workspace_id,
            binding.agent_id,
            context.publisher,
            "public",
            account.user_id,
            request_id,
            {"message": message.message_id, "goal": goal, "chat": message.chat_id},
        )
        if previous:
            return None
        await _enforce_rate_limit(settings, binding.agent_id, "public", account.user_id)
        run, _ = await prepare_agent_run(
            db,
            account.workspace_id,
            binding.agent_id,
            goal,
            context.publisher,
            context.workspace.membership_role,
            persist=False,
            conversation_id=conversation,
            access_source="public",
            consumer_id=account.user_id,
            publication=context.publication,
            publication_version=context.publication_version,
            settings=settings,
            request_id=request_id,
            request_hash=fingerprint,
            use_memory=False,
            feishu_chat_id=binding.id,
        )
        if not await chats.current(db, binding.id, lease_id=lease_id, lock=True):
            return None
        run = await persist_queued_run(db, run, settings)
        await chats.add_reply(
            db, FeishuReply(run.id, binding.id, message.chat_id, message.message_id)
        )
        await db.commit()
    await enqueue_prepared_agent_run(run.id, settings)
    return run.id


async def deliver(run_id, lease_id, bots):
    """Use Feishu's five-minute deduplication window for ambiguous sends."""
    async with get_session_factory()() as db:
        reply = await chats.begin_reply(db, run_id)
        if not reply:
            return
        binding = await chats.current(db, reply.binding_id, lease_id=lease_id)
        bot = bots.get(reply.binding_id)
        if not binding or not bot or not bot.online:
            return
        account, context = await _context(db, binding)
        run = await agents.get_agent_run_by_id(db, run_id)
        if (
            not run
            or run.agent_id != binding.agent_id
            or run.consumer_id != account.user_id
            or run.workspace_id != account.workspace_id
            or run.agent_publication_version_id != context.publication_version.id
            or run.application_snapshot.get("feishu_chat_id") != binding.id
            or utc_now() - utc(reply.first_attempt_at) > timedelta(minutes=4)
        ):
            await chats.finish_reply(db, run_id)
            await db.commit()
            return
        text = run.result.strip() if run.status == AGENT_RUN_SUCCEEDED_STATUS else ""
        await db.commit()
    if await bot.reply(
        reply.chat_id, reply.message_id, text or "本次对话未能完成，请稍后重试。"
    ):
        async with get_session_factory()() as db:
            await chats.finish_reply(db, run_id)
            await db.commit()
