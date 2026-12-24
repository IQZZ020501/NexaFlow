from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.schemas.time import AppDateTime

MemoryCategory = Literal[
    "preference", "background", "goal", "project", "progress", "experience", "episode"
]


class MemoryPreferencesRequest(BaseModel):
    enabled: bool
    automatic: bool


class MemoryWriteRequest(BaseModel):
    category: MemoryCategory = "preference"
    key: str = Field(min_length=1, max_length=80)
    content: str = Field(min_length=1, max_length=600)
    project_id: str = Field(default="", max_length=36)
    expires_at: AppDateTime | None = None

    @field_validator("key", "content")
    @classmethod
    def nonblank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Memory must not be blank.")
        return value.strip()

    @model_validator(mode="after")
    def validate_scope(self):
        if self.category in {"project", "progress"} and not self.project_id:
            raise ValueError("Project memory requires a project.")
        if self.expires_at is not None and self.expires_at.tzinfo is None:
            raise ValueError("Memory expiry must include a time zone.")
        return self


class MemoryResponse(MemoryWriteRequest):
    id: str
    agent_id: str = ""
    agent_name: str = ""
    access_source: Literal["", "console", "public"] = ""
    origin: Literal["manual", "explicit", "automatic"]
    source_run_id: str | None
    source_quote: str
    source_conversation_id: str | None = None
    source_agent_id: str | None = None
    updated_at: AppDateTime


InterestStatus = Literal["pending", "confirmed", "dismissed"]
InterestDecision = Literal["confirmed", "dismissed"]
Topic = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
Keyword = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)
]
Keywords = Annotated[list[Keyword], Field(max_length=6)]


class InterestCreateRequest(BaseModel):
    topic: Topic
    keywords: Keywords = Field(default_factory=list)


class InterestUpdateRequest(BaseModel):
    topic: Topic | None = None
    keywords: Keywords | None = None
    status: InterestDecision | None = None
    expected_updated_at: AppDateTime | None = None

    @model_validator(mode="after")
    def require_changes(self):
        if self.topic is None and self.keywords is None and self.status is None:
            raise ValueError("Invalid interest topic or keywords.")
        if self.expected_updated_at is not None and (
            self.expected_updated_at.tzinfo is None
            or self.topic is not None
            or self.keywords is not None
            or self.status not in {"confirmed", "dismissed"}
        ):
            raise ValueError("Invalid interest suggestion decision.")
        return self


class InterestDecisionRequest(BaseModel, extra="forbid"):
    status: InterestDecision
    expected_updated_at: AppDateTime

    @field_validator("expected_updated_at")
    @classmethod
    def require_timezone(cls, value):
        if value.tzinfo is None:
            raise ValueError("Invalid interest suggestion decision.")
        return value


class InterestSuggestion(BaseModel):
    id: str
    topic: str
    conversation_count: int
    updated_at: AppDateTime


class InterestSuggestionsResponse(BaseModel):
    items: list[InterestSuggestion]
    processing: bool


class InterestResponse(InterestCreateRequest):
    id: str
    status: InterestStatus
    source_run_id: str | None
    source_quote: str
    conversation_count: int
    updated_at: AppDateTime


class MemoryProfileResponse(MemoryPreferencesRequest):
    items: list[MemoryResponse]
    interests: list[InterestResponse]


class MemoryProjectResponse(BaseModel):
    id: str
    name: str
    archived: bool
    agent_id: str


class MemoryProjectListResponse(BaseModel):
    items: list[MemoryProjectResponse]
