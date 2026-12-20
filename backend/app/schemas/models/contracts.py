from datetime import date
from typing import Any, Literal

from pydantic import BaseModel, Field, StrictBool

from app.schemas.time import AppDateTime


class ModelTypeOptionResponse(BaseModel):
    key: str
    value: str


class ModelProviderIntegrationResponse(BaseModel):
    adapter: str
    runtime_sdk: str
    provider_sdk: str | None
    api_protocol: str
    model_catalog: Literal[
        "static_recommendations",
        "account_or_region",
        "deployment_defined",
        "runtime_discovered",
        "user_defined",
    ]
    docs_url: str
    models_url: str
    verified_at: date


class ModelProviderCatalogResponse(BaseModel):
    provider: str
    name: str
    provider_type: str
    icon: str = ""
    model_types: list[str]
    default_api_base: str
    integration: ModelProviderIntegrationResponse


class BaseModelOptionResponse(BaseModel):
    name: str
    desc: str = ""
    model_type: str


class ModelCredentialFieldResponse(BaseModel):
    field: str
    label: str
    input_type: str
    required: bool = True
    default_value: Any = None


class ModelRateLimits(BaseModel):
    rpm: int | None = Field(default=None, strict=True, ge=1, le=1_000_000)
    tpm: int | None = Field(default=None, strict=True, ge=1, le=1_000_000_000_000)


class RegisteredModelResponse(BaseModel):
    id: str
    workspace_id: str
    visibility: Literal["personal", "workspace"]
    can_manage: bool
    folder_id: str | None
    name: str
    provider: str
    provider_type: str
    model_type: str
    model_name: str
    status: str
    credential: dict[str, Any]
    api_base: str
    has_api_key: bool
    api_key_hint: str | None
    meta: dict[str, Any]
    request_params: dict[str, Any]
    rate_limits: ModelRateLimits = Field(default_factory=ModelRateLimits)
    image_inputs: bool | None = None
    created_by_user_id: str
    created_at: AppDateTime
    updated_at: AppDateTime


class RegisteredModelCreateRequest(BaseModel):
    visibility: Literal["personal", "workspace"] | None = None
    name: str = Field(min_length=1, max_length=120)
    provider: str = Field(min_length=1, max_length=80)
    provider_type: str = Field(default="openai_compatible", min_length=1, max_length=40)
    model_type: str = Field(default="LLM", min_length=1, max_length=20)
    model_name: str = Field(min_length=1, max_length=160)
    credential: dict[str, Any] = Field(default_factory=dict)
    meta: dict[str, Any] = Field(default_factory=dict)
    request_params: dict[str, Any] = Field(default_factory=dict)
    rate_limits: ModelRateLimits | None = None
    image_inputs: StrictBool | None = None


class RegisteredModelUpdateRequest(BaseModel):
    visibility: Literal["personal", "workspace"] | None = None
    name: str | None = Field(default=None, min_length=1, max_length=120)
    provider: str | None = Field(default=None, min_length=1, max_length=80)
    provider_type: str | None = Field(default=None, min_length=1, max_length=40)
    model_type: str | None = Field(default=None, min_length=1, max_length=20)
    model_name: str | None = Field(default=None, min_length=1, max_length=160)
    credential: dict[str, Any] | None = None
    meta: dict[str, Any] | None = None
    request_params: dict[str, Any] | None = None
    rate_limits: ModelRateLimits | None = None
    image_inputs: StrictBool | None = None
    status: str | None = Field(default=None, min_length=1, max_length=20)
