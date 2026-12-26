"""Keep immutable Agent reference material out of publication and Run JSON."""

import sqlalchemy as sa

from alembic import op

revision = "202612240002"
down_revision = "202612240001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "agent_reference_blobs",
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


def downgrade() -> None:
    op.drop_table("agent_reference_blobs")
