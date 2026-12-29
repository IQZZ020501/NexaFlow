"""Owner-bound Weixin iLink channels with encrypted polling checkpoints."""

import sqlalchemy as sa

from alembic import op

revision = "202612290002"
down_revision = "202612290001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "weixin_channels",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "connection_id",
            sa.String(36),
            sa.ForeignKey("integration_connections.id", ondelete="CASCADE"),
            unique=True,
            nullable=False,
        ),
        sa.Column(
            "agent_id",
            sa.String(36),
            sa.ForeignKey("agents.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("bot_digest", sa.String(64), unique=True, nullable=False),
        sa.Column("state_ciphertext", sa.Text(), nullable=False),
        sa.Column("lease_id", sa.String(36)),
        sa.Column("lease_until", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_error", sa.String(24)),
    )
    op.create_index("ix_weixin_channels_agent_id", "weixin_channels", ["agent_id"])
    op.create_index(
        "ix_weixin_channels_lease_until", "weixin_channels", ["lease_until"]
    )


def downgrade() -> None:
    op.drop_table("weixin_channels")
