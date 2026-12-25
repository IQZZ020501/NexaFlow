"""Keep application-key subjects separate from workspace members."""

from contextlib import contextmanager

import sqlalchemy as sa

from alembic import op

revision = "202612250005"
down_revision = "202612250004"
branch_labels = None
depends_on = None

TABLE = "user_memory_preferences"


@contextmanager
def _profiles():
    db = op.get_bind()
    # SQLite recreates the parent table. Its DROP cascades even while constraints
    # are deferred, and PRAGMA foreign_keys cannot change inside a transaction.
    children = []
    if db.dialect.name == "sqlite" and db.scalar(sa.text("PRAGMA foreign_keys")):
        children = ["user_memories", "user_memory_jobs", "user_interests"]
        for table in children:
            db.exec_driver_sql(
                f"CREATE TEMP TABLE keep_{table} AS SELECT * FROM {table}"
            )
    with op.batch_alter_table(TABLE) as batch:
        yield batch
    for table in children:
        db.exec_driver_sql(f"INSERT INTO {table} SELECT * FROM keep_{table}")
        db.exec_driver_sql(f"DROP TABLE keep_{table}")


def upgrade() -> None:
    with _profiles() as batch:
        batch.alter_column("user_id", existing_type=sa.String(36), nullable=True)
        batch.add_column(sa.Column("credential_id", sa.String(36)))
        batch.add_column(sa.Column("subject_hash", sa.String(64)))
        batch.create_foreign_key(
            "fk_memory_credential",
            "agent_api_credentials",
            ["credential_id"],
            ["id"],
            ondelete="CASCADE",
        )
        batch.create_check_constraint(
            "ck_memory_profile_owner",
            "(user_id IS NOT NULL AND credential_id IS NULL AND subject_hash IS NULL) OR "
            "(user_id IS NULL AND credential_id IS NOT NULL AND subject_hash IS NOT NULL "
            "AND length(subject_hash) = 64 AND NOT automatic)",
        )


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text(
            "SELECT 1 FROM user_memory_preferences WHERE credential_id IS NOT NULL LIMIT 1"
        )
    ):
        raise RuntimeError(
            "Clear API memory profiles before removing API memory support."
        )
    with _profiles() as batch:
        batch.drop_constraint("ck_memory_profile_owner", type_="check")
        batch.drop_constraint("fk_memory_credential", type_="foreignkey")
        batch.drop_column("subject_hash")
        batch.drop_column("credential_id")
        batch.alter_column("user_id", existing_type=sa.String(36), nullable=False)
