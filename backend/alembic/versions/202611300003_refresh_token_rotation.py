"""Keep hashes of superseded refresh tokens until their sessions expire."""

import sqlalchemy as sa

from alembic import op

revision = "202611300003"
down_revision = "202611300002"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "rotated_refresh_tokens",
        sa.Column("token_hash", sa.String(64), primary_key=True),
        sa.Column(
            "session_id",
            sa.String(36),
            sa.ForeignKey("refresh_sessions.id", ondelete="CASCADE"),
            nullable=False,
        ),
    )
    op.create_index(
        "ix_rotated_refresh_tokens_session_id", "rotated_refresh_tokens", ["session_id"]
    )


def downgrade() -> None:
    op.drop_table("rotated_refresh_tokens")
