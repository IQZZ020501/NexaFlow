"""Refresh editable Office and PDF guide bindings without rewriting frozen Runs."""

from dataclasses import asdict
from datetime import UTC, datetime

import sqlalchemy as sa

from alembic import op

revision = "202612300001"
down_revision = "202612290003"
branch_labels = None
depends_on = None


def upgrade():
    refresh_guides(op.get_bind(), ("documents", "pdf", "pptx", "spreadsheets"))


def refresh_guides(bind, names):
    from app.domain.tools.catalog.service import build_skill_artifact_tool

    metadata = sa.MetaData()
    tools, versions, policies, bindings = (
        sa.Table(name, metadata, autoload_with=bind)
        for name in (
            "tools",
            "tool_versions",
            "tool_policies",
            "application_tool_bindings",
        )
    )
    guides = {name + "_skill": name for name in names}
    now = datetime.now(UTC)
    rows = bind.execute(
        sa.select(tools.c.id, tools.c.workspace_id, tools.c.function_name).where(
            tools.c.kind == "builtin", tools.c.function_name.in_(list(guides))
        )
    ).all()
    for row in rows:
        tool, version, _ = build_skill_artifact_tool(
            row.workspace_id, guides[row.function_name], now
        )
        if row.id != tool.id:
            continue
        if not bind.scalar(sa.select(versions.c.id).where(versions.c.id == version.id)):
            version.revision = bind.scalar(
                sa.select(
                    sa.func.coalesce(sa.func.max(versions.c.revision), 0) + 1
                ).where(versions.c.tool_id == tool.id)
            )
            bind.execute(versions.insert().values(**asdict(version)))
        bind.execute(
            tools.update()
            .where(
                tools.c.id == tool.id,
                tools.c.current_version_id.is_distinct_from(version.id),
            )
            .values(current_version_id=version.id, updated_at=now)
        )
        # Never create a missing policy or reset an operator's access controls.
        bind.execute(
            policies.update()
            .where(
                policies.c.workspace_id == row.workspace_id,
                policies.c.tool_id == tool.id,
                sa.or_(
                    policies.c.tool_version_id.is_distinct_from(version.id),
                    policies.c.definition_hash.is_distinct_from(
                        version.definition_hash
                    ),
                ),
            )
            .values(
                tool_version_id=version.id,
                definition_hash=version.definition_hash,
                revision=policies.c.revision + 1,
                updated_at=now,
            )
        )
        bind.execute(
            bindings.update()
            .where(
                bindings.c.workspace_id == row.workspace_id,
                bindings.c.tool_id == tool.id,
                bindings.c.tool_version_id != version.id,
            )
            .values(tool_version_id=version.id)
        )


def downgrade():
    """Keep the immutable versions referenced by publications and Run history."""
