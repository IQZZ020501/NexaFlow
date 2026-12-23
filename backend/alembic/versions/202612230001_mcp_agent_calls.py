"""Keep owner-approved Agent call settings separate from remote MCP discovery."""

import sqlalchemy as sa

from alembic import op

revision = "202612230001"
down_revision = "202612200005"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mcp_servers",
        sa.Column("agent_call_settings", sa.JSON(), nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_column("mcp_servers", "agent_call_settings")
