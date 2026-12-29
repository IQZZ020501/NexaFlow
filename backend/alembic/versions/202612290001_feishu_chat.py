"""Personal Feishu bot bindings and pending replies."""

import sqlalchemy as sa

from alembic import op

revision = "202612290001"
down_revision = "202612270001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "feishu_chats",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "connection_id",
            sa.String(36),
            sa.ForeignKey("integration_connections.id", ondelete="CASCADE"),
            unique=True,
            nullable=False,
        ),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column(
            "agent_id",
            sa.String(36),
            sa.ForeignKey("agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("app_digest", sa.String(64), nullable=False, unique=True),
        sa.Column("owner_digest", sa.String(64), nullable=False),
        sa.Column("allow_groups", sa.Boolean(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("lease_id", sa.String(36)),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("online", sa.Boolean(), nullable=False),
    )
    op.create_index("ix_feishu_chats_agent_id", "feishu_chats", ["agent_id"])
    op.create_table(
        "feishu_replies",
        sa.Column(
            "run_id",
            sa.String(36),
            sa.ForeignKey("agent_runs.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "binding_id",
            sa.String(36),
            sa.ForeignKey("feishu_chats.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("chat_id", sa.String(256), nullable=False),
        sa.Column("message_id", sa.String(256), nullable=False),
        sa.Column("first_attempt_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_feishu_replies_binding_id", "feishu_replies", ["binding_id"])


def downgrade() -> None:
    op.drop_table("feishu_replies")
    op.drop_table("feishu_chats")
