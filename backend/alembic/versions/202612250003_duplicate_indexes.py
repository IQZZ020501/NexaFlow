"""Remove ordinary indexes only where an equivalent unique key is usable."""

from contextlib import nullcontext

import sqlalchemy as sa

from alembic import op

revision = "202612250003"
down_revision = "202612250002"
branch_labels = None
depends_on = None

INVITATIONS = "workspace_invitations"
TOKEN_INDEX = "ix_workspace_invitations_token_hash"
TOKEN_KEY = "workspace_invitations_token_hash_key"
INDEXES = (
    (
        "project_file_versions",
        "ix_project_file_versions_path",
        ["project_id", "path", "revision"],
    ),
    ("agent_api_credentials", "ix_agent_api_credentials_token_hash", ["token_hash"]),
    ("knowledge_documents", "ix_knowledge_documents_attachment_id", ["attachment_id"]),
    ("workflow_definitions", "ix_workflow_definitions_agent_id", ["agent_id"]),
    ("workflow_run_details", "ix_workflow_run_details_run_id", ["run_id"]),
    (INVITATIONS, TOKEN_INDEX, ["token_hash"]),
)

# Restrict both sides to ordinary, unfiltered B-trees on the exact ordered
# columns with default ordering, operator classes and column collations.
POSTGRES_INDEXES = sa.text("""
    SELECT idx.relname, i.indisunique, i.indisvalid AND i.indisready AND i.indislive
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid = idx.relam
    WHERE i.indrelid = to_regclass(:table) AND am.amname = 'btree'
      AND i.indpred IS NULL AND i.indexprs IS NULL
      AND NOT i.indisclustered AND NOT i.indisreplident AND NOT i.indisexclusion
      AND i.indnatts = i.indnkeyatts AND i.indnatts = :count
      AND ARRAY(
          SELECT a.attname::text
          FROM generate_series(0, i.indnatts - 1) AS keys(n)
          JOIN pg_catalog.pg_attribute a
            ON a.attrelid = i.indrelid AND a.attnum = i.indkey[n]
          JOIN pg_catalog.pg_opclass c ON c.oid = i.indclass[n]
          WHERE c.opcdefault AND i.indoption[n] = 0
            AND i.indcollation[n] = a.attcollation
          ORDER BY n
      ) = CAST(:columns AS text[])
""")


def _matching_indexes(db, table, columns):
    if db.dialect.name == "postgresql":
        yield from db.execute(
            POSTGRES_INDEXES,
            {"table": table, "columns": columns, "count": len(columns)},
        )
        return
    # SQLite includes implicit UNIQUE constraints in index_list.
    for name, unique in db.execute(
        sa.text(
            'SELECT name, "unique" FROM pragma_index_list(:table) WHERE partial = 0'
        ),
        {"table": table},
    ):
        keys = db.execute(
            sa.text(
                'SELECT name, "desc", coll FROM pragma_index_xinfo(:name) WHERE "key" ORDER BY seqno'
            ),
            {"name": name},
        ).all()
        if keys == [(column, 0, "BINARY") for column in columns]:
            yield name, unique, True


def _invitation_key(db, *, restore: bool) -> None:
    # Reuse the fresh install's unique index in place. PostgreSQL renames
    # it to match the constraint that older installations already have.
    keys = {
        name
        for name, unique, valid in _matching_indexes(db, INVITATIONS, ["token_hash"])
        if unique and valid
    }
    if TOKEN_INDEX not in keys:
        if TOKEN_KEY not in keys or restore:
            raise RuntimeError("Expected a valid unique invitation token index.")
        return
    op.execute("SET LOCAL lock_timeout = '5s'")
    if restore:
        # The standalone unique index must be valid before releasing the constraint.
        op.drop_constraint(TOKEN_KEY, INVITATIONS, type_="unique", if_exists=True)
    elif TOKEN_KEY not in keys:
        op.execute(
            f"ALTER TABLE {INVITATIONS} ADD CONSTRAINT {TOKEN_KEY} UNIQUE USING INDEX {TOKEN_INDEX}"
        )


def _migrate(*, restore: bool) -> None:
    db = op.get_bind()
    postgres = db.dialect.name == "postgresql"
    with op.get_context().autocommit_block() if postgres else nullcontext():
        for table, name, columns in INDEXES:
            indexes = list(_matching_indexes(db, table, columns))
            if not any(
                unique and valid and key != name for key, unique, valid in indexes
            ):
                continue
            restore_unique = postgres and table == INVITATIONS
            matching = {
                key: valid
                for key, unique, valid in indexes
                if unique == (restore and restore_unique)
            }
            # A failed concurrent build may have left an invalid index. Remove
            # that remnant before retrying a downgrade.
            if name in matching:
                if restore and matching[name]:
                    continue
                op.drop_index(name, table_name=table, postgresql_concurrently=postgres)
            if restore:
                op.create_index(
                    name,
                    table,
                    columns,
                    unique=restore_unique,
                    if_not_exists=True,
                    postgresql_concurrently=postgres,
                )
    if postgres:
        _invitation_key(db, restore=restore)


def upgrade() -> None:
    _migrate(restore=False)


def downgrade() -> None:
    _migrate(restore=True)
