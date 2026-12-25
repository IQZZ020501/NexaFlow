"""Widen the shared Agent and Workflow event cursor and its owned sequence."""

import sqlalchemy as sa

from alembic import op

revision = "202612250004"
down_revision = "202612250003"
branch_labels = None
depends_on = None


def _resize(*, narrow: bool) -> None:
    db = op.get_bind()
    # SQLite INTEGER PRIMARY KEY already allocates 64-bit rowids.
    if db.dialect.name != "postgresql":
        return

    op.execute("SET LOCAL lock_timeout = '5s'")
    op.execute("LOCK TABLE agent_run_events IN ACCESS EXCLUSIVE MODE")
    # PostgreSQL returns a schema-qualified, quoted identifier even for renamed sequences.
    sequence = db.scalar(
        sa.text("SELECT pg_get_serial_sequence('agent_run_events', 'id')")
    )
    if not sequence:
        raise RuntimeError("agent_run_events.id has no owned sequence.")
    last_value, called = db.exec_driver_sql(
        f"SELECT last_value, is_called FROM {sequence}"
    ).one()
    lowest, highest = db.exec_driver_sql(
        "SELECT min(id), max(id) FROM agent_run_events"
    ).one()
    next_id = last_value + int(called)
    if narrow and (
        (lowest is not None and lowest < -(2**31))
        or max(next_id, (highest or 0) + 1) > 2**31 - 1
    ):
        raise RuntimeError("Existing or next agent run event ID exceeds INTEGER range.")

    target = "INTEGER" if narrow else "BIGINT"
    op.execute(f"ALTER TABLE agent_run_events ALTER COLUMN id TYPE {target}")
    # Explicitly imported IDs may lead the sequence. Never rewind it after deletes.
    restart = ""
    if highest is not None and highest >= next_id:
        restart = f" RESTART WITH {highest + 1}"
    db.exec_driver_sql(f"ALTER SEQUENCE {sequence} AS {target} NO MAXVALUE{restart}")


def upgrade() -> None:
    _resize(narrow=False)


def downgrade() -> None:
    _resize(narrow=True)
