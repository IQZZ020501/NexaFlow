"""Refresh PPT, Word and PDF guidance for workspaces already on the design kits."""

from alembic import op

revision = "202612300002"
down_revision = "202612300001"
branch_labels = None
depends_on = None


def upgrade():
    # Fresh installations already have the new hashes. Only older guides change.
    previous = op.get_context().script.get_revision(down_revision)
    previous.module.refresh_guides(op.get_bind(), ("documents", "pdf", "pptx"))


def downgrade():
    """Keep immutable tool versions and publication history."""
