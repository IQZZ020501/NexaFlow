"""Store knowledge folder paths and the checksum of each new upload."""

import sqlalchemy as sa

from alembic import op

revision = "202612200001"
down_revision = "202612180002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "knowledge",
        sa.Column("document_folders", sa.JSON(), nullable=False, server_default="[]"),
    )
    op.add_column("knowledge_attachments", sa.Column("content_hash", sa.String(64)))


def downgrade() -> None:
    op.drop_column("knowledge_attachments", "content_hash")
    op.drop_column("knowledge", "document_folders")
