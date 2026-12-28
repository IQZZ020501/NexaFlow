"""Manage a user's verified mailbox independently from the system SMTP sender."""

import re

from fastapi import HTTPException

from app.domain.tools.integrations import service
from app.entities.defaults import utc_now
from app.entities.tools.integrations import IntegrationConnection
from app.infra.db.repositories.governance import network
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.tools import integrations
from app.infra.db.repositories.workspaces import repository as workspaces
from app.infra.execution.network import egress_decision, exact_domain
from app.infra.security.agent_rate_limit import (
    AuthRateLimitExceeded,
    AuthRateLimitUnavailable,
    enforce_auth_ip_rate_limit,
)
from app.ports import integrations as provider_api
from app.schemas.tools.integrations import MailboxConnectRequest

_VERIFICATION_ERRORS = {
    "imap_authentication": "Mailbox IMAP authentication failed.",
    "smtp_authentication": "Mailbox SMTP authentication failed.",
    "connection": "Mailbox connection failed.",
    "timeout": "Mailbox verification timed out.",
    "tls_verification": "Mailbox TLS verification failed.",
}


def _account(payload: MailboxConnectRequest) -> dict:
    email = payload.email.strip()
    password = payload.password.get_secret_value()
    if (
        not re.fullmatch(
            r"[A-Za-z0-9_!#$%&'*+/=?^`{|}~-]+(?:\.[A-Za-z0-9_!#$%&'*+/=?^`{|}~-]+)*@[a-zA-Z0-9.-]+",
            email,
        )
        or not password.strip()
        or not password.isascii()
        or not password.isprintable()
    ):
        raise HTTPException(422, "Invalid mailbox settings.")
    try:
        exact_domain(email.split("@")[1].lower())
        imap_host = exact_domain(payload.imap_host.strip().lower())
        smtp_host = exact_domain(payload.smtp_host.strip().lower())
    except ValueError:
        raise HTTPException(422, "Invalid mailbox settings.") from None
    return {
        "email": email,
        "password": password,
        "imap_host": imap_host,
        "smtp_host": smtp_host,
        "smtp_port": payload.smtp_port,
    }


async def allowed(db, account: dict) -> bool:
    policy = await network.get(db)
    hosts = [account["imap_host"], account["smtp_host"]]
    return egress_decision(policy.rules, hosts) != "deny"


async def connect(db, workspace_id, actor, payload, settings):
    account = _account(payload)
    try:
        await enforce_auth_ip_rate_limit(settings, "mailbox-connect", actor.id, 5)
    except AuthRateLimitExceeded as exc:
        raise HTTPException(
            429, "Too many requests.", headers={"Retry-After": str(exc.retry_after)}
        ) from exc
    except AuthRateLimitUnavailable as exc:
        raise HTTPException(503, "Rate limiter is unavailable.") from exc
    previous = await integrations.connection(db, workspace_id, actor.id, "mailbox")
    if not await allowed(db, account):
        raise HTTPException(403, "Mailbox server is not allowed.")
    # No DB locks or open transactions while the remote servers authenticate.
    await db.commit()
    try:
        await provider_api.verify_mailbox(account)
    except provider_api.IntegrationProviderError as exc:
        if exc.reason == "server_denied":
            raise HTTPException(403, "Mailbox server is not allowed.") from None
        fallback = (
            "Mailbox authentication failed."
            if exc.unauthorized
            else "Mailbox verification failed."
        )
        detail = _VERIFICATION_ERRORS.get(exc.reason or "", fallback)
        raise HTTPException(422, detail) from None

    workspace = await workspaces.lock_workspace(db, workspace_id)
    user = await users.get_user_by_id(db, actor.id)
    if (
        not workspace
        or workspace.status != "active"
        or not user
        or not user.is_active
        or not (
            user.is_global_admin
            or await workspaces.get_workspace_membership(db, workspace_id, actor.id)
        )
    ):
        raise HTTPException(403, "Mailbox access requires the account owner.")
    if not await allowed(db, account):
        raise HTTPException(403, "Mailbox server is not allowed.")
    current = await integrations.connection(
        db, workspace_id, actor.id, "mailbox", lock=True
    )
    # A concurrent uninstall or successful replacement invalidates this attempt.
    if (current and (current.id, current.generation)) != (
        previous and (previous.id, previous.generation)
    ):
        raise HTTPException(409, "Mailbox connection has changed.")
    connection = current or IntegrationConnection(
        workspace_id=workspace_id, user_id=actor.id, provider="mailbox"
    )
    connection.generation += 1
    connection.secrets_ciphertext = service.seal(account, settings)
    connection.status = "connected"
    connection.updated_at = utc_now()
    await service.install_tools(db, connection)
    await db.commit()
    return await service.status(
        db, workspace_id, actor.id, "mailbox", settings=settings
    )
