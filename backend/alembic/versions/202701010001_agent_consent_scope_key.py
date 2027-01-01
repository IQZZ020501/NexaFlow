"""Repair databases where Agent integration consent was keyed without its scope."""

import sqlalchemy as sa

from alembic import op

revision = "202701010001"
down_revision = "202612310001"
branch_labels = None
depends_on = None

_TABLE = "agent_integration_consents"
_KEY = ["connection_id", "agent_id", "scope_hash"]


def upgrade() -> None:
    primary = sa.inspect(op.get_bind()).get_pk_constraint(_TABLE)
    if primary["constrained_columns"] == _KEY:
        return
    if primary["constrained_columns"] != _KEY[:2]:
        raise RuntimeError("Unexpected Agent integration consent primary key.")

    # SQLite can reflect an unnamed primary key. Give it a name for batch DDL.
    name = primary["name"] or "agent_integration_consents_pkey"
    with op.batch_alter_table(_TABLE, naming_convention={"pk": name}) as batch:
        batch.drop_constraint(name, type_="primary")
        batch.create_primary_key(name, _KEY)


def downgrade() -> None:
    # 202612270001 already defines the scoped key. Keep all pinned grants.
    pass
