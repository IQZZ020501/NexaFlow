"""Persist exact object and vector cleanup after document changes."""

import sqlalchemy as sa

from alembic import op

revision = "202611300002"
down_revision = "202611300001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "knowledge_document_cleanups",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), nullable=False),
        sa.Column("knowledge_base_id", sa.String(36), nullable=False),
        sa.Column("object_keys", sa.JSON(), nullable=False),
        sa.Column("vector_ids", sa.JSON(), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("last_error", sa.Text()),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "ix_knowledge_document_cleanups_next_attempt_at",
        "knowledge_document_cleanups",
        ["next_attempt_at"],
    )


def downgrade() -> None:
    op.drop_table("knowledge_document_cleanups")
