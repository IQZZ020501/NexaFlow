"""Resolve the caller's authorized speech model without creating a chat Run."""

from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents.access.service import _enforce_rate_limit
from app.application.publications.service import get_workspace_published_agent_context
from app.application.workspaces.service import build_workspace_context
from app.domain.agents.access.permissions import require_agent_view
from app.domain.agents.model_settings import get_agent_stt_model
from app.domain.agents.service import get_agent
from app.entities.identity.user import User
from app.entities.models import RegisteredModel
from app.infra.config.settings import Settings
from app.ports import speech
from app.ports.llm import ModelProviderError


@dataclass(frozen=True, repr=False)
class AgentSpeech:
    model: RegisteredModel
    settings: Settings

    async def transcribe(self, pcm: bytes) -> str:
        try:
            return await speech.transcribe_recording(self.model, self.settings, pcm)
        except ModelProviderError:
            raise HTTPException(502, "Speech transcription failed.") from None

    def live(self):
        return speech.live_transcription(self.model, self.settings)


async def prepare_agent_speech(
    db: AsyncSession,
    settings: Settings,
    user: User,
    agent_id: str,
    workspace_id: str | None,
    *,
    realtime: bool,
) -> AgentSpeech:
    owner = user.id
    if workspace_id is not None:
        await build_workspace_context(db, user, workspace_id)
        agent = await get_agent(db, workspace_id, agent_id)
        await require_agent_view(db, agent, user)
        if agent.status != "active" or agent.app_type != "agent":
            raise HTTPException(404, "Agent not found.")
        config = agent.interaction_config
    else:
        context = await get_workspace_published_agent_context(db, agent_id, user)
        if context.publication is None:
            raise HTTPException(404, "Published agent not found.")
        agent = context.agent
        config = context.publication.interaction_config
        if agent.publication_scope != "private":
            owner = None
    if config.get("stt_type") != ("REALTIME" if realtime else "RECORDING"):
        raise HTTPException(422, "Speech recognition model unavailable.")
    model = await get_agent_stt_model(db, agent.workspace_id, config, user_id=owner)
    # Release the database connection before waiting for audio or a remote service.
    await db.rollback()
    await _enforce_rate_limit(settings, f"speech:{agent_id}", "public", user.id)
    return AgentSpeech(model, settings)
