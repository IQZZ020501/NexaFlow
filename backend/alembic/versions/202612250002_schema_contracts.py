"""Align PostgreSQL timestamps, snapshot defaults and scoped references."""

import sqlalchemy as sa

from alembic import op

revision = "202612250002"
down_revision = "202612250001"
branch_labels = None
depends_on = None

# These were nullable even on fresh installs. SET NOT NULL checks the existing
# values in place and aborts the revision instead of inventing historical dates.
TIMESTAMPS = (
    "users",
    "workspaces",
    "workspace_memberships",
    "teams",
    "team_memberships",
    "resource_permissions",
    "model",
    "knowledge",
    "knowledge_attachments",
    "knowledge_documents",
    "knowledge_assets",
    "knowledge_document_parent_chunks",
    "knowledge_document_chunks",
    "knowledge_tasks",
    "knowledge_chunk_assets",
    "audit_logs",
)
SKILL_TIMESTAMPS = ("agent_skills", "agent_skill_versions", "agent_skill_bindings")
CREATED_ONLY = {
    "audit_logs",
    "knowledge_chunk_assets",
    "agent_skill_versions",
    "agent_skill_bindings",
}
KNOWLEDGE_TABLES = (
    "knowledge_attachments",
    "knowledge_assets",
    "knowledge_chunk_assets",
)
PUBLICATION = "fk_agents_current_publication_workspace"
REGENERATION = "fk_agent_runs_regenerated_from"


def _timestamps(table: str, action: str) -> None:
    columns = ["created_at"] if table in CREATED_ONLY else ["created_at", "updated_at"]
    changes = ", ".join(
        f"ALTER COLUMN {column} {action} NOT NULL" for column in columns
    )
    op.execute(f"ALTER TABLE {table} {changes}")


def _regeneration(ondelete: str) -> None:
    op.drop_constraint(REGENERATION, "agent_runs", type_="foreignkey", if_exists=True)
    op.create_foreign_key(
        REGENERATION,
        "agent_runs",
        "agent_runs",
        ["workspace_id", "regenerated_from_run_id"],
        ["workspace_id", "id"],
        ondelete=ondelete,
    )


def upgrade() -> None:
    db = op.get_bind()
    if db.dialect.name != "postgresql":
        return
    op.execute("SET LOCAL lock_timeout = '5s'")
    for table in (*TIMESTAMPS, *SKILL_TIMESTAMPS):
        _timestamps(table, "SET")
    op.alter_column("agent_run_snapshots", "skill_snapshots", server_default=None)

    inspector = sa.inspect(db)
    for table in KNOWLEDGE_TABLES:
        if not any(
            fk["constrained_columns"] == ["workspace_id"]
            and fk["referred_table"] == "workspaces"
            for fk in inspector.get_foreign_keys(table)
        ):
            op.create_foreign_key(
                f"fk_{table}_workspace", table, "workspaces", ["workspace_id"], ["id"]
            )

    team_keys = {
        fk["name"]: fk for fk in inspector.get_foreign_keys("team_memberships")
    }
    if "team_memberships_team_id_fkey" in team_keys:
        scoped = team_keys.get("fk_team_membership_workspace_team")
        if (
            not scoped
            or scoped["referred_table"] != "teams"
            or scoped["constrained_columns"] != ["workspace_id", "team_id"]
            or scoped["referred_columns"] != ["workspace_id", "id"]
        ):
            raise RuntimeError("Unexpected scoped team membership constraint.")
        op.drop_constraint(
            "team_memberships_team_id_fkey", "team_memberships", type_="foreignkey"
        )

    op.drop_constraint(PUBLICATION, "agents", type_="foreignkey", if_exists=True)
    op.create_foreign_key(
        PUBLICATION,
        "agents",
        "agent_publication_versions",
        ["workspace_id", "id", "current_published_version_id"],
        ["workspace_id", "agent_id", "id"],
    )
    # Never null out the tenant key when deleting a regeneration source.
    _regeneration("SET NULL (regenerated_from_run_id)")


def downgrade() -> None:
    if op.get_bind().dialect.name != "postgresql":
        return
    op.execute("SET LOCAL lock_timeout = '5s'")
    # Restore the previous published schema, not an individual installation's drift.
    _regeneration("SET NULL")
    op.drop_constraint(PUBLICATION, "agents", type_="foreignkey")
    op.create_foreign_key(
        "team_memberships_team_id_fkey",
        "team_memberships",
        "teams",
        ["team_id"],
        ["id"],
    )
    for table in KNOWLEDGE_TABLES:
        op.drop_constraint(
            f"fk_{table}_workspace", table, type_="foreignkey", if_exists=True
        )
    for table in TIMESTAMPS:
        _timestamps(table, "DROP")
