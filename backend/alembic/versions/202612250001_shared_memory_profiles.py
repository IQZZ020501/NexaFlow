"""Repair installations that still key personal memory profiles by Agent."""

import sqlalchemy as sa

from alembic import op

revision = "202612250001"
down_revision = "202612240004"
branch_labels = None
depends_on = None

TABLE = "user_memory_preferences"
OWNER = "uq_user_memory_owner"
STAGING = "uq_user_memory_owner_next"
COLUMNS = ["workspace_id", "user_id"]


def upgrade() -> None:
    db = op.get_bind()
    inspector = sa.inspect(db)
    keys = {
        c["name"]: c["column_names"] for c in inspector.get_unique_constraints(TABLE)
    }
    if "agent_id" not in {c["name"] for c in inspector.get_columns(TABLE)}:
        if keys.get(OWNER) != COLUMNS:
            raise RuntimeError("Missing shared memory owner constraint.")
        return  # The published migration chain already creates shared profiles.
    if keys.get(OWNER) != ["workspace_id", "agent_id", "user_id"]:
        raise RuntimeError(
            "Unexpected legacy memory owner constraint. Check the schema."
        )
    if db.scalar(
        sa.text("""
        SELECT 1 FROM user_memory_preferences
        GROUP BY workspace_id, user_id HAVING count(*) > 1 LIMIT 1
    """)
    ):
        # Choosing a winner would discard consent, job epochs or dependent records.
        raise RuntimeError(
            "Multiple memory profiles for one workspace user. Reconcile preferences, "
            "memories, interests and jobs before retrying."
        )

    if db.dialect.name == "postgresql":
        with op.get_context().autocommit_block():
            # An interrupted concurrent build can leave an invalid index.
            op.drop_index(
                STAGING, table_name=TABLE, if_exists=True, postgresql_concurrently=True
            )
            op.create_index(
                STAGING, TABLE, COLUMNS, unique=True, postgresql_concurrently=True
            )
        # Keep profile primary keys and all referencing rows. PostgreSQL drops
        # the local Agent FK and its index together with the obsolete column.
        op.execute("SET LOCAL lock_timeout = '5s'")
        op.drop_constraint(OWNER, TABLE, type_="unique")
        op.execute(
            f"ALTER TABLE {TABLE} ADD CONSTRAINT {OWNER} UNIQUE USING INDEX {STAGING}"
        )
        op.drop_column(TABLE, "agent_id")
    else:
        # SQLite batch rebuilds drop the old parent table and can cascade to children.
        if db.scalar(sa.text("PRAGMA foreign_keys")):
            raise RuntimeError(
                "Legacy SQLite profile rebuild requires foreign_keys=OFF."
            )
        with op.batch_alter_table(TABLE) as batch:
            if any(
                i["name"] == "ix_user_memory_preferences_agent_id"
                for i in inspector.get_indexes(TABLE)
            ):
                batch.drop_index("ix_user_memory_preferences_agent_id")
            batch.drop_constraint(OWNER, type_="unique")
            batch.drop_column("agent_id")
            batch.create_unique_constraint(OWNER, COLUMNS)


def downgrade() -> None:
    # 202612240004 also expects shared profiles. Never invent an Agent owner.
    pass
