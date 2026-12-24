"""Keep existing publications workspace-wide and allow owner-only Agent chat."""

import sqlalchemy as sa

from alembic import op

revision = "202612240001"
down_revision = "202612230002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "agents",
        sa.Column(
            "publication_scope",
            sa.String(16),
            sa.CheckConstraint(
                "publication_scope IN ('workspace', 'private')",
                name="ck_agents_publication_scope",
            ),
            nullable=False,
            server_default="workspace",
        ),
    )


def downgrade() -> None:
    # Older releases cannot enforce owner-only chat. Keep the immutable
    # versions, but never convert an active private link to workspace access.
    op.execute(
        "UPDATE agents SET published = false, current_published_version_id = NULL, "
        "published_by_user_id = NULL, published_at = NULL "
        "WHERE publication_scope = 'private'"
    )
    op.drop_column("agents", "publication_scope")
