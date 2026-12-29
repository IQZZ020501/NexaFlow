"""Allow one OpenID Connect identity provider per workspace."""

import sqlalchemy as sa

from alembic import op

revision = "202612290003"
down_revision = "202612290002"
branch_labels = None
depends_on = None

_TABLE = "enterprise_identity_connections"
_CHECK = "ck_enterprise_connections_provider"


def _replace_check(condition: str) -> None:
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_constraint(_CHECK, type_="check")
        batch.create_check_constraint(_CHECK, condition)


def upgrade() -> None:
    _replace_check("provider IN ('feishu', 'dingtalk', 'wecom', 'oidc')")


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text(
            "SELECT 1 FROM enterprise_identity_connections WHERE provider = 'oidc' LIMIT 1"
        )
    ):
        raise RuntimeError("Cannot downgrade while OIDC connections exist.")
    _replace_check("provider IN ('feishu', 'dingtalk', 'wecom')")
