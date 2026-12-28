"""Separate Agent operations from each member's integration consent."""

import sqlalchemy as sa

from alembic import op

revision = "202612270001"
down_revision = "202612260001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "agents",
        sa.Column(
            "integration_operations", sa.JSON(), nullable=False, server_default="{}"
        ),
    )
    op.add_column(
        "automations",
        sa.Column("integration_grants", sa.JSON(), nullable=False, server_default="{}"),
    )
    op.create_table(
        "agent_integration_consents",
        sa.Column(
            "connection_id",
            sa.String(36),
            sa.ForeignKey("integration_connections.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column(
            "agent_id",
            sa.String(36),
            sa.ForeignKey("agents.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("scope_hash", sa.String(64), primary_key=True),
    )
    op.create_index(
        "ix_agent_integration_consents_agent_id",
        "agent_integration_consents",
        ["agent_id"],
    )


def downgrade() -> None:
    op.drop_table("agent_integration_consents")
    op.drop_column("automations", "integration_grants")
    op.drop_column("agents", "integration_operations")
