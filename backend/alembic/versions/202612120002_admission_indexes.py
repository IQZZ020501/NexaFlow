"""Index admission queries without blocking existing execution tables."""

from alembic import op

revision = "202612120002"
down_revision = "202612120001"
branch_labels = None
depends_on = None

INDEXES = (
    (
        "ix_run_admission_wait",
        "agent_run_states",
        ["status", "next_attempt_at", "queued_at"],
    ),
    ("ix_run_admission_fairness", "agent_run_states", ["workspace_id", "admitted_at"]),
    (
        "ix_model_request_occupancy",
        "model_usage_reservations",
        ["request_expires_at", "model_id"],
    ),
)


def upgrade():
    if op.get_bind().dialect.name == "postgresql":
        with op.get_context().autocommit_block():
            for name, table, columns in INDEXES:
                op.create_index(name, table, columns, postgresql_concurrently=True)
    else:
        for name, table, columns in INDEXES:
            op.create_index(name, table, columns)


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        with op.get_context().autocommit_block():
            for name, table, _ in reversed(INDEXES):
                op.drop_index(name, table_name=table, postgresql_concurrently=True)
    else:
        for name, table, _ in reversed(INDEXES):
            op.drop_index(name, table_name=table)
