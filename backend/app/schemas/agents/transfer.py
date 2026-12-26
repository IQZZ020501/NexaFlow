"""Portable drafts contain user configuration and references, never live bindings."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.schemas.agents.contracts import (
    AgentCreateRequest,
    AgentInteractionConfig,
    AgentMcpToolRef,
    AppType,
)
from app.schemas.workflows.contracts import WorkflowGraph

ResourceKind = Literal["knowledge_base", "tool", "skill", "agent", "llm", "reranker", "stt"]
ResourceId = Annotated[str, Field(min_length=1, max_length=36)]


class ApplicationResource(BaseModel):
    kind: ResourceKind
    id: ResourceId
    version_id: ResourceId | None = None
    label: str | None = None


class ResourceMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: ResourceKind
    source_id: ResourceId
    source_version_id: ResourceId | None = None
    target_id: ResourceId
    target_version_id: ResourceId | None = None

    @model_validator(mode="after")
    def check_versions(self) -> "ResourceMapping":
        versioned = self.kind in {"tool", "skill", "agent"}
        if any(
            (version is not None) != versioned
            for version in (self.source_version_id, self.target_version_id)
        ):
            raise ValueError("Invalid resource version.")
        return self


class ApplicationDraft(AgentCreateRequest):
    model_config = ConfigDict(extra="forbid")

    # The v1 format uses only versioned Tool references.
    mcp_tools: list[AgentMcpToolRef] = Field(
        default_factory=list, max_length=0, exclude=True
    )

    @field_validator("interaction_config", mode="before")
    @classmethod
    def restore_interaction_config(cls, value: object) -> AgentInteractionConfig:
        return AgentInteractionConfig.from_saved(value)

    @model_validator(mode="before")
    @classmethod
    def ignore_retired_uploads(cls, value: object) -> object:
        # Import older .nf drafts without loading the bundled Agent files.
        if isinstance(value, dict) and "reference_uploads" in value:
            return {key: item for key, item in value.items() if key != "reference_uploads"}
        return value


class ApplicationDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    format: Literal["nexaflow.application"]
    version: int = Field(strict=True, ge=1, le=1)
    application: ApplicationDraft
    graph: WorkflowGraph | None = None
    # Display hints only. Import derives the actual references from the draft.
    resource_labels: dict[str, Annotated[str, Field(max_length=512)]] = Field(
        default_factory=dict, exclude_if=lambda labels: not labels
    )

    @model_validator(mode="after")
    def validate_graph_kind(self) -> "ApplicationDocument":
        workflow = self.application.app_type == "workflow"
        if workflow != (self.graph is not None):
            raise ValueError("Only workflow applications must include a graph.")
        if workflow and (self.application.tools or self.application.skills):
            raise ValueError("Workflow Tools and Skills must be declared in the graph.")
        return self


class ApplicationImportPreview(BaseModel):
    name: str
    app_type: AppType
    model_id: str
    image_model_id: str | None
    resources: list[ApplicationResource] = Field(
        default_factory=list, exclude_if=lambda refs: not refs
    )


class ApplicationCloneRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
