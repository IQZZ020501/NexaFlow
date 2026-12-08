"""Drop retired mcp_tool_policies and agent_mcp_tools tables."""

import sqlalchemy as sa

from alembic import op

revision = "202611300001"
down_revision = "202611260003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_table("mcp_tool_policies")
    op.drop_table("agent_mcp_tools")


def downgrade() -> None:
    op.create_table(
        "agent_mcp_tools",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("workspace_id", sa.String(length=36), nullable=False),
        sa.Column("agent_id", sa.String(length=36), nullable=False),
        sa.Column("mcp_server_id", sa.String(length=36), nullable=False),
        sa.Column("tool_name", sa.String(length=255), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "agent_id"],
            ["agents.workspace_id", "agents.id"],
            name="fk_agent_mcp_tools_agent_workspace",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id", "mcp_server_id"],
            ["mcp_servers.workspace_id", "mcp_servers.id"],
            name="fk_agent_mcp_tools_server_workspace",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(["workspace_id"], ["workspaces.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "agent_id",
            "mcp_server_id",
            "tool_name",
            name="uq_agent_mcp_tools_binding",
        ),
    )
    op.create_index(
        op.f("ix_agent_mcp_tools_agent_id"),
        "agent_mcp_tools",
        ["agent_id"],
    )
    op.create_index(
        op.f("ix_agent_mcp_tools_mcp_server_id"),
        "agent_mcp_tools",
        ["mcp_server_id"],
    )
    op.create_index(
        op.f("ix_agent_mcp_tools_workspace_id"),
        "agent_mcp_tools",
        ["workspace_id"],
    )

    op.create_table(
        "mcp_tool_policies",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("workspace_id", sa.String(length=36), nullable=False),
        sa.Column("mcp_server_id", sa.String(length=36), nullable=False),
        sa.Column("tool_name", sa.String(length=255), nullable=False),
        sa.Column("definition_hash", sa.String(length=64), nullable=False),
        sa.Column("mode", sa.String(length=30), nullable=False),
        sa.Column("reviewed_by_user_id", sa.String(length=36), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "mcp_server_id"],
            ["mcp_servers.workspace_id", "mcp_servers.id"],
            name="fk_mcp_tool_policies_server_workspace",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "workspace_id",
            "mcp_server_id",
            "tool_name",
            name="uq_mcp_tool_policies_tool",
        ),
        sa.CheckConstraint(
            "mode IN ('approval_required', 'read_only', 'disabled')",
            name="ck_mcp_tool_policies_mode",
        ),
    )
    op.create_index(
        "ix_mcp_tool_policies_workspace_id",
        "mcp_tool_policies",
        ["workspace_id"],
    )
    op.create_index(
        "ix_mcp_tool_policies_mcp_server_id",
        "mcp_tool_policies",
        ["mcp_server_id"],
    )
