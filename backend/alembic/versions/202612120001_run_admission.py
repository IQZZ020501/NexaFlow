"""Persist bounded Run waits and model request occupancy."""

import sqlalchemy as sa

from alembic import op

revision = "202612120001"
down_revision = "202612080001"
branch_labels = None
depends_on = None


def upgrade():
    for name in ("queued_at", "queue_deadline_at", "next_attempt_at", "admitted_at"):
        op.add_column(
            "agent_run_states",
            sa.Column(name, sa.DateTime(timezone=True), nullable=True),
        )
    op.add_column(
        "agent_run_states", sa.Column("wait_reason", sa.String(24), nullable=True)
    )
    op.add_column(
        "model_usage_reservations",
        sa.Column("request_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "model_usage_reservations", sa.Column("run_id", sa.String(36), nullable=True)
    )


def downgrade():
    bind = op.get_bind()
    if bind.execute(
        sa.text(
            "SELECT 1 FROM agent_run_states WHERE wait_reason IS NOT NULL AND status IN ('queued', 'queued_v2', 'running', 'running_v2') LIMIT 1"
        )
    ).first():
        raise RuntimeError("Drain queued and running admissions before downgrading.")
    if bind.execute(
        sa.text(
            "SELECT 1 FROM model_usage_reservations WHERE request_expires_at > CURRENT_TIMESTAMP LIMIT 1"
        )
    ).first():
        raise RuntimeError("Drain model requests before downgrading.")
    op.drop_column("model_usage_reservations", "run_id")
    op.drop_column("model_usage_reservations", "request_expires_at")
    for name in (
        "wait_reason",
        "admitted_at",
        "next_attempt_at",
        "queue_deadline_at",
        "queued_at",
    ):
        op.drop_column("agent_run_states", name)
