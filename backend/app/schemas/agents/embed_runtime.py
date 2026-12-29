"""Public contract for an authorized, application-scoped chat frame."""

from pydantic import BaseModel, ConfigDict, Field, SecretStr

from app.schemas.agents.contracts import (
    AgentUploadResponse,
    AppType,
    ExternalAgentRunResponse,
    PublicAgentProfileResponse,
)
from app.schemas.workflows.contracts import ExternalWorkflowRunResponse


class EmbedLauncher(BaseModel):
    primary_color: str | None = None
    avatar_data: str | None = None


class EmbedSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    origin: str = Field(min_length=1, max_length=260)
    previous_token: SecretStr | None = Field(default=None, max_length=2048)


class EmbedSessionResponse(BaseModel):
    token: str
    app_type: AppType
    profile: PublicAgentProfileResponse


class EmbedUploads(BaseModel):
    items: list[AgentUploadResponse]


EmbedRun = ExternalAgentRunResponse | ExternalWorkflowRunResponse


class EmbedRuns(BaseModel):
    items: list[EmbedRun]
