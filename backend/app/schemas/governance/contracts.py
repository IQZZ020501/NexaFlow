from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.entities.defaults import APP_TIMEZONE_NAME
from app.infra.execution.network import exact_domain
from app.schemas.time import AppDateTime


class NetworkRule(BaseModel):
    model_config = ConfigDict(extra="forbid")
    domain: str
    action: Literal["deny", "ask", "allow"]

    @field_validator("domain")
    @classmethod
    def public_domain(cls, value: str) -> str:
        return exact_domain(value)


class NetworkPolicyUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0, strict=True)
    rules: list[NetworkRule] = Field(max_length=256)

    @field_validator("rules")
    @classmethod
    def unique_domains(cls, value: list[NetworkRule]) -> list[NetworkRule]:
        if len({rule.domain for rule in value}) != len(value):
            raise ValueError("Duplicate network domain.")
        return value


class NetworkPolicyResponse(NetworkPolicyUpdate):
    execution_enabled: bool
    command_network: Literal["offline", "allowlist", "public"]
    command_domains: list[str]
    package_domains: dict[str, list[str]]
    deployment_egress: list[str]
    integration_domains: dict[str, dict[str, list[str]]]


class WorkspaceGovernanceResponse(BaseModel):
    workspace_id: str
    daily_run_limit: int | None
    monthly_token_limit: int | None
    alert_threshold_percent: int
    retention_days: int | None
    timezone: Literal["Asia/Shanghai"]
    updated_at: AppDateTime


class WorkspaceGovernanceUpdateRequest(BaseModel):
    daily_run_limit: int | None = Field(default=None, ge=1, le=10_000_000)
    monthly_token_limit: int | None = Field(default=None, ge=1, le=10_000_000_000)
    alert_threshold_percent: int = Field(default=80, ge=1, le=100)
    retention_days: int | None = Field(default=None, ge=1, le=3650)
    timezone: Literal["Asia/Shanghai"] = APP_TIMEZONE_NAME


class WorkspaceInventoryResponse(BaseModel):
    workspace_id: str
    members_total: int
    members_active: int
    teams_total: int
    teams_active: int
    agents_total: int
    knowledge_bases_total: int
    models_total: int
    tools_total: int
    workflows_total: int
    active_runs: int
    failed_runs_24h: int
    failed_tasks_24h: int
    updated_at: AppDateTime


class HealthComponent(BaseModel):
    status: Literal["ok", "error", "not_configured"]
    detail: str | None = None


class AdminHealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    components: dict[str, HealthComponent]
    pending_tasks: int
    failed_logs_24h: int
    checked_at: AppDateTime
