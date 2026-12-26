"""Enforce one memory profile per application credential and external subject."""

from contextlib import nullcontext

import sqlalchemy as sa

from alembic import op

revision = "202612250006"
down_revision = "202612250005"
branch_labels = None
depends_on = None

TABLE = "user_memory_preferences"
INDEX = "uq_api_memory_owner"


def _migrate(*, create: bool) -> None:
    postgres = op.get_bind().dialect.name == "postgresql"
    with op.get_context().autocommit_block() if postgres else nullcontext():
        # A failed concurrent build can leave an invalid index behind.
        op.drop_index(
            INDEX, table_name=TABLE, if_exists=True, postgresql_concurrently=postgres
        )
        if create:
            op.create_index(
                INDEX,
                TABLE,
                ["credential_id", "subject_hash"],
                unique=True,
                postgresql_concurrently=postgres,
            )


def upgrade() -> None:
    _migrate(create=True)


def downgrade() -> None:
    # Check before the concurrent drop commits, while uniqueness still holds.
    if op.get_bind().scalar(
        sa.text(
            "SELECT 1 FROM user_memory_preferences WHERE credential_id IS NOT NULL LIMIT 1"
        )
    ):
        raise RuntimeError(
            "Clear API memory profiles before removing API memory support."
        )
    _migrate(create=False)
