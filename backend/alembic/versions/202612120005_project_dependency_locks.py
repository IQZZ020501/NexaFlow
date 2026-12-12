"""Retain approved dependency plans on private project file trees."""

import sqlalchemy as sa

from alembic import op

revision = "202612120005"
down_revision = "202612120004"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "agent_projects",
        sa.Column("dependency_locks", sa.JSON(), nullable=False, server_default="{}"),
    )


def downgrade():
    op.drop_column("agent_projects", "dependency_locks")
