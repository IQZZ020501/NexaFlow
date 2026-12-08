"""Keep invitation acceptance and revocation timestamps independently."""

import sqlalchemy as sa

from alembic import op

revision = "202611300004"
down_revision = "202611300003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "workspace_invitations", sa.Column("revoked_at", sa.DateTime(timezone=True))
    )
    # Generic links were never consumed on signup. For personal invitations
    # only move the old overloaded value when revocation is recorded.
    op.execute(sa.text("""
        UPDATE workspace_invitations AS invitation
        SET revoked_at = accepted_at, accepted_at = NULL
        WHERE accepted_at IS NOT NULL AND (
            username IS NULL OR EXISTS (
                SELECT 1 FROM audit_logs
                WHERE action = 'workspace.invitation.revoke'
                  AND resource_type = 'workspace_invitation'
                  AND resource_id = invitation.id
                  AND workspace_id = invitation.workspace_id
            )
        )
    """))


def downgrade() -> None:
    op.execute(sa.text("""
        UPDATE workspace_invitations
        SET accepted_at = COALESCE(accepted_at, revoked_at)
        WHERE revoked_at IS NOT NULL
    """))
    op.drop_column("workspace_invitations", "revoked_at")
