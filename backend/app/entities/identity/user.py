from dataclasses import dataclass, field
from datetime import datetime

from app.entities.defaults import new_id, utc_now


@dataclass(slots=True)
class User:
    id: str = field(default_factory=new_id)
    username: str = ""
    email: str = ""
    name: str = ""
    password_hash: str = ""
    is_global_admin: bool = False
    must_change_password: bool = True
    is_active: bool = True
    created_at: datetime = field(default_factory=utc_now)
    updated_at: datetime = field(default_factory=utc_now)
    initial_password_expires_at: datetime | None = None


@dataclass(slots=True)
class RefreshSession:
    id: str = field(default_factory=new_id)
    user_id: str = ""
    token_hash: str = ""
    expires_at: datetime = field(default_factory=utc_now)
    created_at: datetime = field(default_factory=utc_now)
    user_agent: str | None = None
    ip_address: str | None = None
    last_used_at: datetime = field(default_factory=utc_now)
    revoked_at: datetime | None = None
    enterprise_identity_id: str | None = None


@dataclass(frozen=True, slots=True)
class RotatedRefreshToken:
    token_hash: str
    session_id: str
