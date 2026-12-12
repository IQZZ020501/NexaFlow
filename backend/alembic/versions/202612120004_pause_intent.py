"""Persist idle pause intent until the next lease holder confirms recovery."""

import sqlalchemy as sa

from alembic import op

revision = "202612120004"
down_revision = "202612120003"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "execution_sessions",
        sa.Column("pause_requested", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade():
    op.drop_column("execution_sessions", "pause_requested")
