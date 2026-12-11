from pydantic import BaseModel, Field, field_validator

from app.entities.identity.user import User
from app.schemas.time import AppDateTime


class LoginRequest(BaseModel):
    username: str = Field(
        min_length=1, max_length=255, description="Username or email address."
    )
    password: str = Field(min_length=1, max_length=255)


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    must_change_password: bool


class RefreshSessionResponse(BaseModel):
    id: str
    created_at: AppDateTime
    last_used_at: AppDateTime
    expires_at: AppDateTime
    user_agent: str | None
    ip_address: str | None
    is_current: bool = False


class ChangePasswordRequest(BaseModel):
    new_password: str = Field(min_length=6, max_length=255)
    current_password: str | None = Field(default=None, min_length=1, max_length=255)

    @field_validator("new_password")
    @classmethod
    def require_uppercase(cls, value: str) -> str:
        if not any(character.isupper() for character in value):
            raise ValueError("Password must contain at least one uppercase letter.")
        return value


class PasswordResetRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)


class PasswordResetConfirmRequest(BaseModel):
    token: str = Field(min_length=20, max_length=255)
    new_password: str = Field(min_length=6, max_length=255)

    @field_validator("new_password")
    @classmethod
    def require_uppercase(cls, value: str) -> str:
        if not any(character.isupper() for character in value):
            raise ValueError("Password must contain at least one uppercase letter.")
        return value


class UserWorkspaceResponse(BaseModel):
    id: str
    name: str
    is_default: bool
    role: str


class UserTeamResponse(BaseModel):
    id: str
    workspace_id: str
    name: str
    is_default: bool
    role: str


class UserResponse(BaseModel):
    id: str
    username: str
    email: str
    name: str
    is_global_admin: bool
    must_change_password: bool
    is_active: bool
    created_at: AppDateTime
    workspaces: list[UserWorkspaceResponse] = Field(default_factory=list)
    teams: list[UserTeamResponse] = Field(default_factory=list)


class UserUpdateRequest(BaseModel):
    username: str | None = Field(default=None, min_length=1, max_length=80)
    email: str | None = Field(default=None, min_length=3, max_length=255)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_global_admin: bool | None = None
    is_active: bool | None = None


class UserCreateRequest(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    email: str = Field(min_length=3, max_length=255)
    name: str = Field(min_length=1, max_length=120)
    is_global_admin: bool = False
    workspace_id: str | None = None
    team_ids: list[str] = Field(default_factory=list)


class UserPasswordResetResponse(BaseModel):
    user: UserResponse
    initial_password: str


class MembershipResponse(BaseModel):
    workspace_id: str
    role: str


class MeResponse(BaseModel):
    user: UserResponse
    memberships: list[MembershipResponse]


def user_to_response(
    user: User,
    workspaces: list[UserWorkspaceResponse] | None = None,
    teams: list[UserTeamResponse] | None = None,
) -> UserResponse:
    return UserResponse(
        id=user.id,
        username=user.username,
        email=user.email,
        name=user.name,
        is_global_admin=user.is_global_admin,
        must_change_password=user.must_change_password,
        is_active=user.is_active,
        created_at=user.created_at,
        workspaces=workspaces or [],
        teams=teams or [],
    )
