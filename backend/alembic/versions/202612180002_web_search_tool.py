"""Register the optional web search Tool in existing workspace catalogs."""

from dataclasses import asdict, replace

import sqlalchemy as sa

from alembic import op

revision = "202612180002"
down_revision = "202612180001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    from app.domain.tools.catalog.web_search import build_web_search_tool

    bind = op.get_bind()
    metadata = sa.MetaData()
    sources, tools, versions, policies = (
        sa.Table(name, metadata, autoload_with=bind)
        for name in ("tool_sources", "tools", "tool_versions", "tool_policies")
    )
    workspaces = bind.scalars(
        sa.select(sources.c.workspace_id).where(sources.c.kind == "builtin").distinct()
    ).all()
    for workspace_id in workspaces:
        tool, version, policy = build_web_search_tool(workspace_id)
        if bind.scalar(sa.select(tools.c.id).where(tools.c.id == tool.id)):
            bind.execute(
                tools.update()
                .where(tools.c.id == tool.id)
                .values(availability="available")
            )
            continue
        bind.execute(
            tools.insert().values(**asdict(replace(tool, current_version_id=None)))
        )
        bind.execute(versions.insert().values(**asdict(version)))
        bind.execute(policies.insert().values(**asdict(policy)))
        bind.execute(
            tools.update()
            .where(tools.c.id == tool.id)
            .values(current_version_id=version.id)
        )


def downgrade() -> None:
    """Prevent old workers from dispatching search, preserving history and bindings."""
    tools = sa.table(
        "tools", sa.column("kind"), sa.column("stable_key"), sa.column("availability")
    )
    op.get_bind().execute(
        tools.update()
        .where(tools.c.kind == "builtin", tools.c.stable_key == "web_search")
        .values(availability="unavailable")
    )
