"""Store personal topic observations and decisions separately from Agent memory."""

import sqlalchemy as sa

from alembic import op

revision = "202612200005"
down_revision = "202612200004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "user_interests",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "profile_id",
            sa.String(36),
            sa.ForeignKey("user_memory_preferences.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("topic_key", sa.String(240), nullable=False),
        sa.Column("topic", sa.String(80), nullable=False),
        sa.Column("keywords", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("conversations", sa.JSON(), nullable=False),
        sa.Column("source_run_id", sa.String(36)),
        sa.Column("source_quote", sa.String(240), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("profile_id", "topic_key", name="uq_user_interest_topic"),
        sa.CheckConstraint(
            "status IN ('observed', 'pending', 'confirmed', 'dismissed')",
            name="ck_user_interest_status",
        ),
    )


def downgrade() -> None:
    op.drop_table("user_interests")
