"""Public chat project contracts. Project identity never grants execution rights."""


from typing import Annotated

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StringConstraints,
    field_validator,
)

from app.schemas.time import AppDateTime


class ChatProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    instructions: str = Field(default="", max_length=12000)

    @field_validator("name")
    @classmethod
    def nonempty_name(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Name cannot be empty.")
        return value.strip()


class ChatProjectUpdate(ChatProjectCreate):
    archived: bool = False


class ChatProjectResponse(BaseModel):
    id: str
    name: str
    instructions: str
    archived: bool
    created_at: AppDateTime
    updated_at: AppDateTime


class ChatProjectListResponse(BaseModel):
    items: list[ChatProjectResponse]


class ChatProjectFileResponse(BaseModel):
    id: str
    path: str
    size_bytes: int
    content_hash: str


class ChatProjectFileListResponse(BaseModel):
    items: list[ChatProjectFileResponse]


class ChatConversationMove(BaseModel):
    project_id: str | None = Field(default=None, min_length=1, max_length=36)


class ChatConversationResponse(BaseModel):
    conversation_id: str
    project_id: str | None


class ChatConversationRename(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True,
            min_length=1,
            max_length=100,
            pattern=r"^[^\x00-\x1f\x7f-\x9f\u2028\u2029]+$",
        ),
    ]


class ChatConversationPin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pinned: StrictBool


ChatConversationUpdate = ChatConversationRename | ChatConversationPin


class ChatConversationMetadata(BaseModel):
    title: str | None = None
    pinned: bool = False


class ChatProjectArtifactRequest(BaseModel):
    artifact_id: str = Field(min_length=1, max_length=36)
