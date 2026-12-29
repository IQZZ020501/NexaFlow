from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from app.schemas.time import AppDateTime

CliIntegrationProvider = Literal[
    "dida", "feishu", "tencent_meeting", "github", "notion"
]
IntegrationProvider = CliIntegrationProvider | Literal["mailbox"]


class IntegrationOperation(BaseModel):
    name: str
    description: str
    write: bool


class IntegrationCatalogEntry(BaseModel):
    provider: IntegrationProvider
    operations: list[IntegrationOperation]


class MailboxConnectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    email: str = Field(min_length=3, max_length=254)
    password: SecretStr = Field(min_length=1, max_length=512)
    imap_host: str = Field(min_length=1, max_length=253)
    smtp_host: str = Field(min_length=1, max_length=253)
    smtp_port: Literal[465, 587] = 465


class FeishuChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    agent_id: str = Field(min_length=1, max_length=36)
    allow_groups: bool = False


class FeishuChatAgent(BaseModel):
    id: str
    name: str


class FeishuChatResponse(BaseModel):
    agents: list[FeishuChatAgent]
    agent_id: str | None
    allow_groups: bool
    online: bool


class IntegrationAuthorizeResponse(BaseModel):
    authorization_url: str
    state: str
    mode: Literal["redirect", "device"]
    poll_seconds: int = 5
    phase: Literal["application", "login", "chat"] | None = None
    user_code: (
        Annotated[
            str,
            StringConstraints(
                pattern=r"^([A-Z0-9]{4}-[A-Z0-9]{4}|[A-Z0-9]{3}-[A-Z0-9]{3})$"
            ),
        ]
        | None
    ) = None
    expires_in: int = 300


class IntegrationResponse(BaseModel):
    provider: IntegrationProvider
    status: Literal["disconnected", "connected", "reauthorization_required"]
    configured: bool
    generation: int | None = Field(default=None, exclude_if=lambda value: value is None)
    mailbox_email: str | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    expires_at: AppDateTime | None
    source_id: str | None
    authorization: IntegrationAuthorizeResponse | None = None
    authorization_pending: bool = False


class IntegrationCancelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: Annotated[str, StringConstraints(min_length=1, max_length=512)]


class IntegrationCallbackRequest(IntegrationCancelRequest):
    code: Annotated[str, StringConstraints(min_length=1, max_length=4096)] | None = None
