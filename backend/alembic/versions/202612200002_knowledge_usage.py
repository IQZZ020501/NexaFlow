"""Track production retrieval per knowledge base."""

import sqlalchemy as sa

from alembic import op

revision = "202612200002"
down_revision = "202612200001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "knowledge_query_usage",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), nullable=False),
        sa.Column("knowledge_base_id", sa.String(36), nullable=False),
        sa.Column("duration_ms", sa.Float(), nullable=False),
        sa.Column("first_document_id", sa.String(36)),
        sa.Column("user_id", sa.String(36)),
        sa.Column("missed_query", sa.String(512)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "knowledge_base_id"],
            ["knowledge.workspace_id", "knowledge.id"],
            ondelete="CASCADE",
        ),
    )
    op.create_index(
        "ix_knowledge_usage_base_time",
        "knowledge_query_usage",
        ["knowledge_base_id", "created_at"],
    )


def downgrade() -> None:
    op.drop_table("knowledge_query_usage")
