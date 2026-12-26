"""Store per-member display names and pins for published chats."""

import sqlalchemy as sa

from alembic import op

revision = "202612260001"
down_revision = "202612250007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("chat_conversations", sa.Column("title", sa.String(100)))
    op.add_column(
        "chat_conversations",
        sa.Column("pinned", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("chat_conversations", "pinned")
    op.drop_column("chat_conversations", "title")
