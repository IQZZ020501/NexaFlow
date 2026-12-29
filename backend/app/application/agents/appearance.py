"""Manage avatar uploads separately from saving and publishing a draft."""

from fastapi import HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agents.access.permissions import require_agent_edit, require_agent_view
from app.domain.agents.appearance import MAX_AVATAR_BYTES, avatar_data, stage_avatar
from app.domain.agents.service import get_agent
from app.entities.identity.user import User
from app.infra.config.settings import Settings
from app.schemas.agents.contracts import AgentAvatarResponse


async def upload_agent_avatar(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    user: User,
    settings: Settings,
    file: UploadFile,
) -> AgentAvatarResponse:
    agent = await get_agent(db, workspace_id, agent_id)
    require_agent_edit(agent, user)
    if agent.app_type != "agent":
        raise HTTPException(422, "Advanced settings require an Agent.")
    key, data = await stage_avatar(
        db, agent, user.id, settings, await file.read(MAX_AVATAR_BYTES + 1)
    )
    return AgentAvatarResponse(avatar_key=key, avatar_data=data)


async def get_agent_avatar(
    db: AsyncSession, workspace_id: str, agent_id: str, user: User, settings: Settings
) -> AgentAvatarResponse:
    agent = await get_agent(db, workspace_id, agent_id)
    await require_agent_view(db, agent, user)
    data = await avatar_data(agent, agent.interaction_config, settings)
    if not data:
        raise HTTPException(404, "Agent avatar not found.")
    return AgentAvatarResponse(
        avatar_key=agent.interaction_config["appearance"]["avatar_key"],
        avatar_data=data,
    )
