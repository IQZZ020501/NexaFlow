"""Upgrade the previous bundled PostgreSQL extensions in existing databases."""

import sqlalchemy as sa

from alembic import op

revision = "202612230002"
down_revision = "202612230001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    connection = op.get_bind()
    if connection.dialect.name != "postgresql":
        return

    # Replacing the image only installs the new binaries. Leave independently
    # managed extension versions alone and never downgrade a newer installation.
    installed = dict(
        connection.execute(
            sa.text(
                "SELECT extname, extversion FROM pg_extension "
                "WHERE extname IN ('vector', 'pg_search')"
            )
        ).all()
    )
    if installed.get("vector") == "0.8.6":
        op.execute("ALTER EXTENSION vector UPDATE TO '1.0.0'")
    if installed.get("pg_search") == "0.25.2":
        op.execute("ALTER EXTENSION pg_search UPDATE TO '0.28.3'")


def downgrade() -> None:
    # Upstream provides no reverse SQL upgrade path. Restore the pre-upgrade
    # backup together with the corresponding PostgreSQL image for a rollback.
    pass
