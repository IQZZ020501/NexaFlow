"""Retire Agent file storage without deleting any existing uploads."""

import sqlalchemy as sa

from alembic import op

revision = "202612240003"
down_revision = "202612240002"
branch_labels = None
depends_on = None

TABLE = "agent_reference_blobs"


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        # Prevent a concurrent upload between checking the table and dropping it.
        op.execute("LOCK TABLE agent_reference_blobs IN ACCESS EXCLUSIVE MODE")
    if bind.scalar(sa.select(1).select_from(sa.table(TABLE)).limit(1)) is None:
        op.drop_table(TABLE)


def downgrade() -> None:
    if sa.inspect(op.get_bind()).has_table(TABLE):
        return
    op.create_table(
        TABLE,
        sa.Column("agent_id", sa.String(36), primary_key=True),
        sa.Column("digest", sa.String(64), primary_key=True),
        sa.Column("workspace_id", sa.String(36), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.ForeignKeyConstraint(
            ["workspace_id", "agent_id"],
            ["agents.workspace_id", "agents.id"],
            ondelete="CASCADE",
        ),
    )
