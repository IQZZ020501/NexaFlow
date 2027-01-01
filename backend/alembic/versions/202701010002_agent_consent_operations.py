"""Recover only the operations proven by a stored personal integration grant."""

from itertools import groupby

import sqlalchemy as sa

from alembic import op

revision = "202701010002"
down_revision = "202701010001"
branch_labels = None
depends_on = None

_TABLE = "agent_integration_consents"


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column("operations", sa.JSON(), nullable=True))
    op.add_column(_TABLE, sa.Column("configuration_hash", sa.String(64), nullable=True))

    bind = op.get_bind()
    if not bind.scalar(sa.select(1).select_from(sa.table(_TABLE)).limit(1)):
        return

    from app.domain.agents.integrations import consent_hash

    metadata = sa.MetaData()
    grants, connections, versions, runs, snapshots = (
        sa.Table(name, metadata, autoload_with=bind, resolve_fks=False)
        for name in (
            _TABLE,
            "integration_connections",
            "agent_publication_versions",
            "agent_runs",
            "agent_run_snapshots",
        )
    )
    rows = bind.execute(
        sa.select(
            connections.c.id,
            connections.c.generation,
            connections.c.workspace_id,
            connections.c.provider,
            connections.c.user_id,
            grants.c.agent_id,
            grants.c.scope_hash,
        )
        .join(grants, grants.c.connection_id == connections.c.id)
        .order_by(grants.c.connection_id, grants.c.agent_id)
    )
    for _, group in groupby(rows, key=lambda row: (row.id, row.agent_id)):
        connection = next(group)
        pending = {connection.scope_hash, *(row.scope_hash for row in group)}
        # A published contract can be recovered after the original chat is deleted.
        published = sa.select(
            versions.c.configuration_hash,
            versions.c.resource_snapshot[("integrations", connection.provider)],
        ).where(
            versions.c.workspace_id == connection.workspace_id,
            versions.c.agent_id == connection.agent_id,
        )
        # For drafts and older publications use only the owner's top-level chats.
        history = (
            sa.select(
                snapshots.c.application_snapshot_hash,
                snapshots.c.application_snapshot[
                    ("interactive_tools", "integrations", connection.provider)
                ],
            )
            .join(runs, runs.c.id == snapshots.c.run_id)
            .where(
                runs.c.workspace_id == connection.workspace_id,
                runs.c.agent_id == connection.agent_id,
                runs.c.consumer_id == connection.user_id,
                runs.c.access_source.in_(("console", "public")),
                runs.c.depth == 0,
            )
        )
        for query in (published, history):
            if not pending:
                break
            for config, contract in bind.execute(query):
                if not isinstance(contract, dict) or not contract.get("operations"):
                    continue
                scope = consent_hash(connection, contract, config)
                if scope not in pending:
                    continue
                bind.execute(
                    grants.update()
                    .where(
                        grants.c.connection_id == connection.id,
                        grants.c.agent_id == connection.agent_id,
                        grants.c.scope_hash == scope,
                    )
                    .values(
                        operations=contract["operations"], configuration_hash=config
                    )
                )
                pending.remove(scope)
                if not pending:
                    break


def downgrade() -> None:
    op.drop_column(_TABLE, "configuration_hash")
    op.drop_column(_TABLE, "operations")
