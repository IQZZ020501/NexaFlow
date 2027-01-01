from dataclasses import dataclass, field
from datetime import datetime

from app.entities.defaults import new_id, utc_now


@dataclass(slots=True)
class IntegrationConnection:
    id: str = field(default_factory=new_id)
    workspace_id: str = ""
    user_id: str = ""
    provider: str = ""
    source_id: str | None = None
    status: str = "disconnected"
    generation: int = 0
    application_revision: int = 0
    secrets_ciphertext: str = ""
    access_expires_at: datetime | None = None
    refreshable: bool = False
    refresh_owner: str | None = None
    refresh_expires_at: datetime | None = None
    created_at: datetime = field(default_factory=utc_now)
    updated_at: datetime = field(default_factory=utc_now)


@dataclass(slots=True)
class AgentIntegrationConsent:
    connection_id: str
    agent_id: str
    scope_hash: str
    operations: list[str] | None = None
    configuration_hash: str | None = None


@dataclass(slots=True)
class IntegrationAuthorization:
    id: str = field(default_factory=new_id)
    connection_id: str = ""
    state_hash: str = ""
    generation: int = 0
    status: str = "pending"
    secrets_ciphertext: str = ""
    redirect_uri: str = ""
    expires_at: datetime = field(default_factory=utc_now)
    next_poll_at: datetime = field(default_factory=utc_now)


@dataclass(slots=True)
class FeishuChat:
    connection_id: str
    generation: int
    agent_id: str
    app_digest: str
    owner_digest: str
    allow_groups: bool
    id: str = field(default_factory=new_id)
    created_at: datetime = field(default_factory=utc_now)
    lease_id: str | None = None
    lease_until: datetime | None = None
    online: bool = False


@dataclass(slots=True)
class FeishuReply:
    run_id: str
    binding_id: str
    chat_id: str
    message_id: str
    first_attempt_at: datetime | None = None
