"""Retain registered speech models but require recordings for transcription."""

from alembic import op

revision = "202612250007"
down_revision = "202612250006"
branch_labels = None
depends_on = None

CONSTRAINT = "ck_model_registry_models_type"
TYPES = "'LLM', 'VISION', 'EMBEDDING', 'RERANKER', 'IMAGE', 'STT'"


def _replace_constraint(types: str) -> None:
    with op.batch_alter_table("model") as batch:
        batch.drop_constraint(CONSTRAINT, type_="check")
        batch.create_check_constraint(CONSTRAINT, f"model_type IN ({types})")


def upgrade() -> None:
    # Keep IDs and credentials intact. A provider's streaming model may not
    # accept recordings, so require a new connection test before enabling it.
    op.execute(
        "UPDATE model SET model_type = 'STT', status = 'disabled' "
        "WHERE model_type = 'STT_REALTIME'"
    )
    _replace_constraint(TYPES)
    # Only drafts are mutable. Published versions retain their original hashes.
    if op.get_bind().dialect.name == "postgresql":
        op.execute(
            "UPDATE agents SET interaction_config = "
            "(interaction_config::jsonb - 'stt_type' - 'stt_model_id')::json "
            "WHERE app_type = 'agent' AND interaction_config->>'stt_type' = 'REALTIME'"
        )
    else:
        op.execute(
            "UPDATE agents SET interaction_config = "
            "json_remove(interaction_config, '$.stt_type', '$.stt_model_id') "
            "WHERE app_type = 'agent' AND json_extract(interaction_config, '$.stt_type') = 'REALTIME'"
        )


def downgrade() -> None:
    # Never re-enable or rebind a model that may have since been edited.
    _replace_constraint(TYPES + ", 'STT_REALTIME'")
