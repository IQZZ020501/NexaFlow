"""Issue and check short-lived chat identities, separate from console sessions."""

from dataclasses import dataclass
from datetime import timedelta
from hashlib import sha256
from typing import Literal

import jwt
from fastapi import HTTPException
from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents import get_embed_policy
from app.application.publications.service import (
    PublishedApplicationContext,
    get_published_application_context,
)
from app.application.uploads.service import published_interaction_config
from app.application.workspaces.service import build_workspace_context
from app.domain.agents.appearance import avatar_data
from app.entities.defaults import new_id, utc_now
from app.entities.identity.user import User
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.identity import users
from app.infra.security.agent_rate_limit import (
    AuthRateLimitExceeded,
    AuthRateLimitUnavailable,
    enforce_auth_ip_rate_limit,
)
from app.infra.security.auth import ALGORITHM, decode_access_session
from app.infra.security.keyring import jwt_signing_key
from app.schemas.agents.contracts import PublicAgentProfileResponse
from app.schemas.agents.embed import EmbedSettings
from app.schemas.agents.embed_runtime import (
    EmbedLauncher,
    EmbedSessionRequest,
    EmbedSessionResponse,
)


@dataclass(frozen=True)
class EmbedContext:
    publication: PublishedApplicationContext
    policy: EmbedSettings
    revision: str
    app_type: Literal["agent", "workflow"]


@dataclass(frozen=True)
class EmbedSession:
    context: EmbedContext
    consumer_id: str


class _Claims(BaseModel):
    aud: Literal["nexaflow:embed"] = "nexaflow:embed"
    application_id: str
    origin: str
    revision: str
    consumer: str
    login_session: str | None
    exp: int


async def embed_context(
    db: AsyncSession, application_id: str, origin: str
) -> EmbedContext:
    agent = await agents.get_agent_by_id(db, application_id)
    if not agent or agent.app_type not in ("agent", "workflow"):
        raise HTTPException(404, "Embedded application not found.")
    policy, revision = get_embed_policy(agent)
    if not policy.enabled or not revision or origin not in policy.allowed_origins:
        raise HTTPException(404, "Embedded application not found.")
    kind = "workflow" if agent.app_type == "workflow" else "agent"
    publication = await get_published_application_context(db, application_id, kind)
    # A frame gets only its matching origin, never a list of other customers.
    scoped = policy.model_copy(update={"allowed_origins": [origin]})
    return EmbedContext(publication, scoped, revision, kind)


def _decode(token: str, settings: Settings, application_id: str) -> _Claims | None:
    try:
        claims = _Claims.model_validate(
            jwt.decode(
                token,
                jwt_signing_key(settings),
                algorithms=[ALGORITHM],
                audience="nexaflow:embed",
                options={"require": ["aud", "exp"]},
            )
        )
    except (jwt.PyJWTError, ValidationError):
        return None
    return claims if claims.application_id == application_id else None


async def _require_member(db: AsyncSession, user: User, context: EmbedContext) -> None:
    if user.must_change_password:
        raise HTTPException(403, "Password change required.")
    await build_workspace_context(db, user, context.publication.agent.workspace_id)


async def limit_embed_requests(
    settings: Settings, application_id: str, ip: str | None, action: str, limit: int
) -> None:
    try:
        await enforce_auth_ip_rate_limit(
            settings, f"embed:{application_id}:{action}", ip, limit
        )
    except AuthRateLimitExceeded as exc:
        raise HTTPException(
            429, "Too many requests.", headers={"Retry-After": str(exc.retry_after)}
        ) from exc
    except AuthRateLimitUnavailable as exc:
        raise HTTPException(503, "Rate limiter is unavailable.") from exc


async def embed_launcher(
    db: AsyncSession, settings: Settings, application_id: str, origin: str, ip: str | None
) -> EmbedLauncher:
    await limit_embed_requests(settings, application_id, ip, "launcher", 60)
    context = await embed_context(db, application_id, origin)
    publication = context.publication
    if context.app_type != "agent" or publication.publication is None:
        raise HTTPException(404, "Embedded application not found.")
    config = publication.publication.interaction_config
    # A host never receives the welcome text, credentials or a member-only image.
    return EmbedLauncher(
        primary_color=config.get("appearance", {}).get("primary_color"),
        avatar_data=await avatar_data(publication.agent, config, settings)
        if context.policy.access_mode == "anonymous"
        else None,
    )


async def open_embed_session(
    db: AsyncSession,
    settings: Settings,
    application_id: str,
    payload: EmbedSessionRequest,
    access_token: str,
    ip: str | None,
) -> EmbedSessionResponse:
    context = await embed_context(db, application_id, payload.origin)
    await limit_embed_requests(settings, application_id, ip, "session", 60)
    publication = context.publication
    login_session = None
    consumer = new_id()
    if context.policy.access_mode == "login":
        access = decode_access_session(access_token, settings)
        pair = (
            await users.get_active_refresh_session_with_user(db, access[1], utc_now())
            if access
            else None
        )
        if not pair or not access or pair[1].id != access[0]:
            raise HTTPException(401, "Authentication required.")
        session, user = pair
        await _require_member(db, user, context)
        login_session = session.id
        if context.policy.show_history:
            # Separate conversations per parent site even for the same member.
            consumer = sha256(
                f"{application_id}:{payload.origin}:{user.id}".encode()
            ).hexdigest()[:32]
    elif payload.previous_token:
        previous = _decode(
            payload.previous_token.get_secret_value(), settings, application_id
        )
        if (
            previous
            and not previous.login_session
            and previous.origin == payload.origin
            and previous.revision == context.revision
        ):
            consumer = previous.consumer

    claims = _Claims(
        application_id=application_id,
        origin=payload.origin,
        revision=context.revision,
        consumer=consumer,
        login_session=login_session,
        exp=int((utc_now() + timedelta(hours=1 if login_session else 24)).timestamp()),
    )
    snapshot = publication.publication
    return EmbedSessionResponse(
        token=jwt.encode(
            claims.model_dump(), jwt_signing_key(settings), algorithm=ALGORITHM
        ),
        app_type=context.app_type,
        profile=PublicAgentProfileResponse(
            id=application_id,
            avatar_data=await avatar_data(publication.agent, snapshot.interaction_config, settings)
            if snapshot and context.app_type == "agent" else None,
            name=snapshot.name if snapshot else publication.agent.name,
            description=snapshot.description
            if snapshot
            else publication.agent.description,
            interaction_config=published_interaction_config(publication),
        ),
    )


async def verify_embed_session(
    db: AsyncSession, settings: Settings, application_id: str, token: str
) -> EmbedSession:
    claims = _decode(token, settings, application_id)
    if not claims:
        raise HTTPException(401, "Invalid embed session.")
    context = await embed_context(db, application_id, claims.origin)
    if context.revision != claims.revision:
        raise HTTPException(401, "Invalid embed session.")
    if context.policy.access_mode == "login":
        user = (
            await users.get_active_session_user(db, claims.login_session)
            if claims.login_session
            else None
        )
        if not user:
            raise HTTPException(401, "Invalid embed session.")
        await _require_member(db, user, context)
    return EmbedSession(context, f"embed:{claims.consumer}")
