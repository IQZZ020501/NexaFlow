"""Refresh the PDF guide for existing workspaces and editable bindings."""

from alembic import op

revision = "202701010004"
down_revision = "202701010003"
branch_labels = None
depends_on = None


def upgrade():
    guides = op.get_context().script.get_revision("202612300001")
    guides.module.refresh_guides(op.get_bind(), ("pdf",))


def downgrade():
    """Keep immutable tool versions and publication history."""
