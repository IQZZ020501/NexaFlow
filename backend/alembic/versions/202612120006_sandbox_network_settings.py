"""Store administrator rules for exact sandbox egress domains."""

import sqlalchemy as sa

from alembic import op

revision = "202612120006"
down_revision = "202612120005"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "sandbox_network_settings",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("rules", sa.JSON(), nullable=False),
        sa.Column("updated_by_user_id", sa.String(36), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "id = 'default'", name="ck_sandbox_network_settings_singleton"
        ),
    )


def downgrade():
    op.drop_table("sandbox_network_settings")
