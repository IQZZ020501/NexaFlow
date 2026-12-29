"""Personal QR authorization, independent of the Agent's callable integration catalog."""

import hashlib
import secrets
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from app.application.publications.service import get_workspace_published_agent_context
from app.domain.tools.integrations.service import seal, unseal, utc
from app.entities.defaults import utc_now
from app.entities.tools.integrations import (
    IntegrationAuthorization,
    IntegrationConnection,
)
from app.entities.tools.weixin import WeixinChannel
from app.infra.db.repositories.governance import network
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.tools import integrations, weixin
from app.infra.db.repositories.workspaces import repository as workspaces
from app.infra.execution.network import egress_decision
from app.infra.security.agent_rate_limit import (
    AuthRateLimitExceeded,
    AuthRateLimitUnavailable,
    enforce_auth_ip_rate_limit,
)
from app.ports import weixin as api


def _digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


async def check_hosts(db, host=api.API_HOST):
    policy = await network.get(db)
    if egress_decision(policy.rules, [api.API_HOST, host, api.CDN_HOST]) == "deny":
        raise HTTPException(403, "Weixin connection blocked.")


async def published(db, connection, agent_id):
    actor = await users.get_user_by_id(db, connection.user_id)
    if not actor or not actor.is_active or actor.must_change_password:
        raise HTTPException(403, "Agent access denied.")
    context = await get_workspace_published_agent_context(db, agent_id, actor)
    if (
        context.agent.workspace_id != connection.workspace_id
        or not context.publication_version
    ):
        raise HTTPException(404, "Published agent not found.")
    return context, context.publication_version.id


async def info(db, workspace_id, user_id):
    account = await integrations.connection(db, workspace_id, user_id, "weixin")
    channel = await weixin.for_connection(db, account.id) if account else None
    return {
        "agents": await weixin.choices(db, workspace_id, user_id),
        "status": account.status
        if account and (channel or account.status == "reauthorization_required")
        else "disconnected",
        "agent_id": channel.agent_id if channel else None,
        "last_error": channel.last_error if channel else None,
    }


async def start(db, workspace_id, user_id, agent_id, settings):
    try:
        await enforce_auth_ip_rate_limit(settings, "weixin-bind", user_id, 5)
    except AuthRateLimitExceeded as exc:
        raise HTTPException(
            429, "Too many requests.", headers={"Retry-After": str(exc.retry_after)}
        ) from exc
    except AuthRateLimitUnavailable as exc:
        raise HTTPException(503, "Rate limiter is unavailable.") from exc

    await workspaces.lock_workspace(db, workspace_id)
    account = await integrations.connection(
        db, workspace_id, user_id, "weixin", lock=True
    )
    if not account:
        account = IntegrationConnection(
            workspace_id=workspace_id, user_id=user_id, provider="weixin"
        )
        await integrations.save_connection(db, account)
    if await weixin.for_connection(db, account.id):
        raise HTTPException(409, "Weixin already connected.")
    await check_hosts(db)
    _, version_id = await published(db, account, agent_id)
    await integrations.clear_authorizations(db, account.id)
    state = secrets.token_urlsafe(32)
    attempt = IntegrationAuthorization(
        connection_id=account.id,
        state_hash=_digest(state),
        generation=account.generation,
        expires_at=utc_now() + timedelta(minutes=5),
    )
    await integrations.save_authorization(db, attempt)
    await db.commit()
    try:
        qr, content = await api.client().qr()
    except api.ChannelError:
        raise HTTPException(502, "Weixin service unavailable.") from None
    _, pending = await _pending(db, workspace_id, user_id, state)
    if not pending:
        raise HTTPException(409, "Weixin authorization expired.")
    pending.secrets_ciphertext = seal(
        {
            "qr": qr,
            "host": api.API_HOST,
            "agent_id": agent_id,
            "version": version_id,
        },
        settings,
    )
    await integrations.save_authorization(db, pending)
    await db.commit()
    return {"state": state, "content": content}


async def _pending(db, workspace_id, user_id, state):
    account = await integrations.connection(
        db, workspace_id, user_id, "weixin", lock=True
    )
    if account:
        attempt = await integrations.authorization(db, _digest(state), lock=True)
        if (
            attempt
            and attempt.connection_id == account.id
            and attempt.generation == account.generation
            and attempt.status == "pending"
            and utc(attempt.expires_at) > utc_now()
        ):
            return account, attempt
    return account, None


async def cancel(db, workspace_id, user_id, state):
    account, attempt = await _pending(db, workspace_id, user_id, state)
    if account and attempt:
        await integrations.clear_authorizations(db, account.id)
        await db.commit()


async def disconnect(db, workspace_id, user_id, *, channel=None):
    account = await integrations.connection(
        db, workspace_id, user_id, "weixin", lock=True
    )
    if not account or (channel and not await weixin.current(db, channel, lock=True)):
        return
    await integrations.clear_authorizations(db, account.id)
    await weixin.remove(db, account.id)
    account.status = "reauthorization_required" if channel else "disconnected"
    account.generation += 1
    account.updated_at = utc_now()
    await integrations.save_connection(db, account)
    await db.commit()


async def poll(db, workspace_id, user_id, state, pin, settings):
    _, pending = await _pending(db, workspace_id, user_id, state)
    if not pending or not pending.secrets_ciphertext:
        return {"status": "expired"}
    if utc(pending.next_poll_at) > utc_now():
        return {"status": "wait"}
    grant = unseal(pending.secrets_ciphertext, settings)
    await check_hosts(db, grant["host"])
    pending.next_poll_at = utc_now() + timedelta(seconds=42)
    await integrations.save_authorization(db, pending)
    await db.commit()
    try:
        result = await api.client().login(grant["host"], grant["qr"], pin)
    except api.LoginExpired:
        result = {"status": "expired"}
    except api.ChannelError:
        result = {"status": "unavailable"}

    # Cancellation, another tab starting a new login and disconnect all win over a late poll.
    account, attempt = await _pending(db, workspace_id, user_id, state)
    if not account or not attempt:
        return {"status": "expired"}
    status = result["status"]
    if status == "expired":
        await integrations.clear_authorizations(db, account.id)
    elif status != "connected":
        if result.get("host"):
            await check_hosts(db, result["host"])
            grant["host"] = result["host"]
            attempt.secrets_ciphertext = seal(grant, settings)
        attempt.next_poll_at = utc_now() + timedelta(
            seconds=0 if status == "pin" else 1
        )
        await integrations.save_authorization(db, attempt)
    else:
        await check_hosts(db, result["host"])
        _, version_id = await published(db, account, grant["agent_id"])
        if version_id != grant["version"]:
            raise HTTPException(409, "Weixin authorization expired.")
        channel = WeixinChannel(
            connection_id=account.id,
            agent_id=grant["agent_id"],
            bot_digest=_digest(result["bot"]),
            state_ciphertext=seal(
                {
                    **result,
                    "version": grant["version"],
                    "since": int(utc_now().timestamp() * 1000),
                },
                settings,
            ),
        )
        try:
            await weixin.add(db, channel)
        except IntegrityError:
            await db.rollback()
            raise HTTPException(409, "Weixin already connected.") from None
        account.generation += 1
        account.status = "connected"
        account.updated_at = utc_now()
        await integrations.save_connection(db, account)
        await integrations.clear_authorizations(db, account.id)
    await db.commit()
    if status == "unavailable":
        raise HTTPException(502, "Weixin service unavailable.")
    return {"status": status}
