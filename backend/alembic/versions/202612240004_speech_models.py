"""Allow streaming and recorded speech recognition in the model catalog."""

import sqlalchemy as sa

from alembic import op

revision = "202612240004"
down_revision = "202612240003"
branch_labels = None
depends_on = None

CONSTRAINT = "ck_model_registry_models_type"
TYPES = "'LLM', 'VISION', 'EMBEDDING', 'RERANKER', 'IMAGE'"


def _replace_constraint(types: str) -> None:
    with op.batch_alter_table("model") as batch:
        batch.drop_constraint(CONSTRAINT, type_="check")
        batch.create_check_constraint(CONSTRAINT, f"model_type IN ({types})")


def upgrade() -> None:
    _replace_constraint(TYPES + ", 'STT', 'STT_REALTIME'")


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text(
            "SELECT 1 FROM model WHERE model_type IN ('STT', 'STT_REALTIME') LIMIT 1"
        )
    ):
        raise RuntimeError("Remove registered speech models before downgrading.")
    _replace_constraint(TYPES)
