from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.time import AppDateTime
from app.schemas.tools.oauth import McpOAuthConfiguration


class McpToolResponse(BaseModel):
    name: str
    description: str
    input_schema: dict[str, Any]
    annotations: dict[str, Any] | None = None
    definition_hash: str = ""
    policy_mode: Literal["approval_required", "read_only", "disabled"] = (
        "approval_required"
    )


class McpServerResponse(BaseModel):
    id: str
    workspace_id: str
    name: str
    transport: Literal["streamable_http", "sse", "stdio"]
    auth_mode: Literal["bearer", "oauth"] = "bearer"
    url: str | None
    tools: list[McpToolResponse]
    status: str
    has_bearer_token: bool
    bearer_token_hint: str | None
    last_error: str | None
    created_by_user_id: str
    created_at: AppDateTime
    updated_at: AppDateTime


class McpServerCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    transport: Literal["streamable_http", "sse"] = "streamable_http"
    url: str | None = Field(default=None, max_length=2000)
    bearer_token: str | None = Field(default=None, max_length=8000)
    oauth: McpOAuthConfiguration | None = None

    @model_validator(mode="after")
    def validate_transport_fields(self) -> "McpServerCreateRequest":
        if self.oauth is not None and self.bearer_token is not None:
            raise ValueError("OAuth requires an HTTP transport without a bearer token.")
        if not self.url:
            raise ValueError("HTTP MCP transports require a URL.")
        return self


class McpToolPolicyRequest(BaseModel):
    mode: Literal["approval_required", "read_only", "disabled"]


class McpToolPolicyResponse(BaseModel):
    workspace_id: str
    mcp_server_id: str
    tool_name: str
    definition_hash: str
    mode: Literal["approval_required", "read_only", "disabled"]
    reviewed_by_user_id: str | None
    reviewed_at: AppDateTime | None
