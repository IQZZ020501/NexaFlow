"""Retire MCP stdio transport and clear stored stdio credentials

Revision ID: 202612080001
Revises: 202611300005
Create Date: 2026-12-08
"""

from collections.abc import Sequence

from alembic import op

revision: str = "202612080001"
down_revision: str | None = "202611300005"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONFIGURATION_CHECK = "ck_mcp_servers_transport_configuration"


def upgrade() -> None:
    op.execute(
        "UPDATE mcp_servers "
        "SET status = 'disabled', "
        "stdio_command = NULL, "
        "stdio_config_ciphertext = NULL, "
        "last_error = 'MCP stdio transport has been removed.' "
        "WHERE transport = 'stdio'"
    )
    op.execute(
        "UPDATE tool_sources "
        "SET status = 'disabled' "
        "WHERE kind = 'mcp' "
        "AND mcp_server_id IN (SELECT id FROM mcp_servers WHERE transport = 'stdio')"
    )
    op.execute(
        "UPDATE tools "
        "SET status = 'disabled', "
        "availability = 'unavailable' "
        "WHERE source_id IN ("
        "SELECT id FROM tool_sources "
        "WHERE kind = 'mcp' "
        "AND mcp_server_id IN (SELECT id FROM mcp_servers WHERE transport = 'stdio')"
        ")"
    )
    op.execute(
        "UPDATE execution_sessions "
        "SET state = 'closing' "
        "WHERE purpose = 'mcp' AND state != 'closed'"
    )

    with op.batch_alter_table("mcp_servers") as batch:
        batch.drop_constraint(CONFIGURATION_CHECK, type_="check")
        batch.create_check_constraint(
            CONFIGURATION_CHECK,
            "(transport IN ('streamable_http', 'sse') AND url IS NOT NULL "
            "AND stdio_command IS NULL AND stdio_config_ciphertext IS NULL) OR "
            "(transport = 'stdio' AND status = 'disabled' AND url IS NULL "
            "AND bearer_token_ciphertext IS NULL AND bearer_token_hint IS NULL "
            "AND stdio_command IS NULL AND stdio_config_ciphertext IS NULL)",
        )


def downgrade() -> None:
    with op.batch_alter_table("mcp_servers") as batch:
        batch.drop_constraint(CONFIGURATION_CHECK, type_="check")
        batch.create_check_constraint(
            CONFIGURATION_CHECK,
            "(transport IN ('streamable_http', 'sse') AND url IS NOT NULL "
            "AND stdio_command IS NULL AND stdio_config_ciphertext IS NULL) OR "
            "(transport = 'stdio' AND url IS NULL "
            "AND bearer_token_ciphertext IS NULL AND bearer_token_hint IS NULL AND "
            "((stdio_command IS NOT NULL AND stdio_config_ciphertext IS NOT NULL) OR "
            "(status = 'disabled' AND stdio_command IS NULL "
            "AND stdio_config_ciphertext IS NULL)))",
        )
