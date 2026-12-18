"""Persist application embedding policy and scope temporary guest uploads."""

import sqlalchemy as sa

from alembic import op

revision = "202612180001"
down_revision = "202612120006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("agents", sa.Column("embed_settings", sa.JSON(), nullable=True))
    op.add_column(
        "workflow_uploads",
        sa.Column("embed_consumer_id", sa.String(64), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("workflow_uploads", "embed_consumer_id")
    op.drop_column("agents", "embed_settings")
