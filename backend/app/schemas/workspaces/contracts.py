from typing import Annotated, Literal

from pydantic import BaseModel, Field

from app.schemas.identity.contracts import UserResponse


class WorkspaceResponse(BaseModel):
    id: str
    name: str
    description: str
    status: str
    is_default: bool


class WorkspaceCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    admin_user_id: str = Field(min_length=1, max_length=36)


class WorkspaceCreateResponse(BaseModel):
    workspace: WorkspaceResponse
    admin_user: UserResponse


class WorkspaceUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    status: str | None = Field(default=None, max_length=20)


class WorkspaceMemberResponse(BaseModel):
    user: UserResponse
    role: str


class WorkspaceMemberPermissionQuery(BaseModel):
    resource_type: Literal["agent", "knowledge_base"]
    resource_ids: list[Annotated[str, Field(min_length=1, max_length=36)]] = Field(
        min_length=1, max_length=200
    )


class WorkspaceMemberCreateRequest(BaseModel):
    user_id: str = Field(min_length=1, max_length=36)
    role: str = Field(default="member", min_length=1, max_length=20)


class WorkspaceUserCreateRequest(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    email: str = Field(min_length=3, max_length=255)
    name: str = Field(min_length=1, max_length=120)


class WorkspaceMemberUpdateRequest(BaseModel):
    role: str = Field(min_length=1, max_length=20)
