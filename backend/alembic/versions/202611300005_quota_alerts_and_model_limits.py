"""Track workspace quota alerts and per-model minute budgets."""

import sqlalchemy as sa

from alembic import op

revision = "202611300005"
down_revision = "202611300004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workspace_quota_alert_periods",
        sa.Column("workspace_id", sa.String(36), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("metric", sa.String(20), primary_key=True),
        sa.Column("period", sa.String(10), nullable=False),
    )
    op.create_table(
        "model_minute_usage",
        sa.Column("model_id", sa.String(36), sa.ForeignKey("model.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("minute", sa.BigInteger(), primary_key=True),
        sa.Column("requests", sa.BigInteger(), nullable=False),
        sa.Column("tokens", sa.BigInteger(), nullable=False),
    )
    op.create_index("ix_model_minute_usage_minute", "model_minute_usage", ["minute"])


def downgrade() -> None:
    op.drop_table("model_minute_usage")
    op.drop_table("workspace_quota_alert_periods")
