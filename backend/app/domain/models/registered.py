from datetime import datetime
from typing import Any

from sqlalchemy import (
    JSON,
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    Text,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.domain.resource_folders.models import ResourceFolder  # noqa: F401
from app.entities.defaults import new_id, utc_now
from app.infra.db.base import Base


class RegisteredModel(Base):
    __tablename__ = "model"
    __table_args__ = (
        Index("ix_model_registry_models_workspace_id", "workspace_id"),
        Index("ix_model_registry_models_provider", "provider"),
        Index("ix_model_registry_models_created_by_user_id", "created_by_user_id"),
        ForeignKeyConstraint(
            ["workspace_id", "folder_id"],
            ["resource_folders.workspace_id", "resource_folders.id"],
            name="fk_model_folder_workspace",
        ),
        CheckConstraint(
            "visibility IN ('personal', 'workspace')",
            name="ck_model_visibility",
        ),
        Index(
            "uq_model_workspace_name",
            "workspace_id",
            "name",
            unique=True,
            postgresql_where=text("visibility = 'workspace'"),
            sqlite_where=text("visibility = 'workspace'"),
        ),
        Index(
            "uq_model_personal_owner_name",
            "workspace_id",
            "created_by_user_id",
            "name",
            unique=True,
            postgresql_where=text("visibility = 'personal'"),
            sqlite_where=text("visibility = 'personal'"),
        ),
        CheckConstraint(
            "provider_type IN ('openai_compatible', 'anthropic', 'bedrock', "
            "'azure_openai', 'deepseek', 'google_genai', 'ollama')",
            name="ck_model_registry_models_provider_type",
        ),
        CheckConstraint(
            "model_type IN ('LLM', 'VISION', 'EMBEDDING', 'RERANKER', 'IMAGE', 'STT', 'STT_REALTIME')",
            name="ck_model_registry_models_type",
        ),
        CheckConstraint(
            "status IN ('active', 'disabled')",
            name="ck_model_registry_models_status",
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id"), nullable=False)
    visibility: Mapped[str] = mapped_column(
        String(20), nullable=False, default="workspace", server_default="workspace"
    )
    folder_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    provider: Mapped[str] = mapped_column(String(80), nullable=False)
    provider_type: Mapped[str] = mapped_column(String(40), nullable=False, default="openai_compatible")
    api_base: Mapped[str] = mapped_column(Text, nullable=False)
    api_key_ciphertext: Mapped[str | None] = mapped_column(Text, nullable=True)
    api_key_hint: Mapped[str | None] = mapped_column(String(32), nullable=True)
    api_key_updated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    credential_config: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    credential_secret_hints: Mapped[dict[str, str]] = mapped_column(
        JSON,
        nullable=False,
        default=dict,
    )
    model_type: Mapped[str] = mapped_column(String(20), nullable=False)
    model_name: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="active")
    meta: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False, default=dict)
    created_by_user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)
