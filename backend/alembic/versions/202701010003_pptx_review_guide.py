"""Refresh the PPT guide for existing workspaces and editable bindings."""

from alembic import op

revision = "202701010003"
down_revision = "202701010002"
branch_labels = None
depends_on = None


def upgrade():
    guides = op.get_context().script.get_revision("202612300001")
    guides.module.refresh_guides(op.get_bind(), ("pptx",))


def downgrade():
    """Keep immutable tool versions and publication history."""
