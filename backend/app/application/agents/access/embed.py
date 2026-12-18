"""Independent, opt-in embedding policy for Agents and Workflows."""

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents.access.service import _require_agent_credential_manager
from app.domain.agents.service import get_agent
from app.domain.audit.services import record_audit_log
from app.entities.agents import Agent
from app.entities.defaults import new_id
from app.entities.identity.user import User
from app.infra.db.repositories.agents import repository as agent_repository
from app.schemas.agents.embed import EmbedSettings


def get_embed_policy(agent: Agent) -> tuple[EmbedSettings, str | None]:
    """Missing or invalid policies never grant embedding or a session revision."""
    if isinstance(agent.embed_settings, dict):
        data = agent.embed_settings.copy()
        revision = data.pop("revision", None)
        if isinstance(revision, str) and revision:
            try:
                return EmbedSettings.model_validate(data), revision
            except ValidationError:
                pass
    return EmbedSettings(), None


async def get_agent_embed_settings(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    workspace_role: str | None,
) -> EmbedSettings:
    agent = await get_agent(db, workspace_id, agent_id)
    _require_agent_credential_manager(agent, actor, workspace_role)
    return get_embed_policy(agent)[0]


async def update_agent_embed_settings(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    payload: EmbedSettings,
    actor: User,
    workspace_role: str | None,
) -> EmbedSettings:
    agent = await get_agent(db, workspace_id, agent_id)
    _require_agent_credential_manager(agent, actor, workspace_role)
    if payload == get_embed_policy(agent)[0]:
        return payload
    data = payload.model_dump()
    updated = await agent_repository.update_agent_embed_settings(
        db, workspace_id, agent_id, {**data, "revision": new_id()}
    )
    if not updated:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent not found.")
    record_audit_log(
        db,
        actor,
        "agent.embed_settings.update",
        "agent",
        agent.id,
        agent.name,
        data,
        workspace_id=workspace_id,
    )
    await db.commit()
    return payload
