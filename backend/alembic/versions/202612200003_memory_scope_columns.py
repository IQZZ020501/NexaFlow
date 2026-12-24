"""Keep existing memories personal when adding task scope and recall terms."""

import sqlalchemy as sa

from alembic import op

revision = "202612200003"
down_revision = "202612200002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    for name, length in (
        ("agent_id", 36),
        ("access_source", 16),
        ("recall_terms", 240),
    ):
        op.add_column(
            "user_memories",
            sa.Column(name, sa.String(length), nullable=False, server_default=""),
        )


def downgrade() -> None:
    with op.batch_alter_table("user_memories") as batch:
        batch.drop_column("recall_terms")
        batch.drop_column("access_source")
        batch.drop_column("agent_id")
