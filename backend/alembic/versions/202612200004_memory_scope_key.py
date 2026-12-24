"""Keep memory keys unique within each personal or Agent task scope."""

import sqlalchemy as sa

from alembic import op

revision = "202612200004"
down_revision = "202612200003"
branch_labels = None
depends_on = None

PERSONAL = "category IN ('preference', 'background', 'goal', 'project')"
SCOPED = (
    f"({PERSONAL} AND agent_id = '' AND access_source = '') OR "
    "(category IN ('progress', 'experience', 'episode') "
    "AND agent_id <> '' AND access_source IN ('console', 'public') "
    "AND (category <> 'progress' OR project_id <> ''))"
)


def _replace_constraints(columns: list[str], category_check: str) -> None:
    postgres = op.get_bind().dialect.name == "postgresql"
    if postgres:
        with op.get_context().autocommit_block():
            # Recover a staging index left by an interrupted concurrent build.
            op.drop_index(
                "uq_user_memory_key_next",
                table_name="user_memories",
                postgresql_concurrently=True,
                if_exists=True,
            )
            op.create_index(
                "uq_user_memory_key_next",
                "user_memories",
                columns,
                unique=True,
                postgresql_concurrently=True,
            )
    with op.batch_alter_table("user_memories") as batch:
        batch.drop_constraint("uq_user_memory_key", type_="unique")
        if not postgres:
            batch.create_unique_constraint("uq_user_memory_key", columns)
        batch.drop_constraint("ck_user_memory_category", type_="check")
        batch.create_check_constraint("ck_user_memory_category", category_check)
    if postgres:
        # PostgreSQL renames the staged index when attaching it to the constraint.
        op.execute(
            "ALTER TABLE user_memories ADD CONSTRAINT uq_user_memory_key "
            "UNIQUE USING INDEX uq_user_memory_key_next"
        )


def upgrade() -> None:
    _replace_constraints(
        ["profile_id", "project_id", "agent_id", "access_source", "key"], SCOPED
    )


def downgrade() -> None:
    memories = sa.table("user_memories", sa.column("category"))
    op.execute(
        memories.delete().where(
            memories.c.category.in_(("progress", "experience", "episode"))
        )
    )
    _replace_constraints(["profile_id", "project_id", "key"], PERSONAL)
