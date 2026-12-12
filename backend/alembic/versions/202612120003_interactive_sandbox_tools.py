"""Register approval-only sandbox tools for existing workspaces."""

from dataclasses import asdict, replace

import sqlalchemy as sa

from alembic import op

revision = "202612120003"
down_revision = "202612120002"
branch_labels = None
depends_on = None


def upgrade():
    from app.domain.tools.catalog.sandbox import (
        build_dependency_installer_tool,
        build_network_shell_tool,
    )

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
        for build in (build_dependency_installer_tool, build_network_shell_tool):
            tool, version, policy = build(workspace_id)
            if bind.scalar(sa.select(tools.c.id).where(tools.c.id == tool.id)):
                continue
            bind.execute(tools.insert().values(**asdict(replace(tool, current_version_id=None))))
            bind.execute(versions.insert().values(**asdict(version)))
            bind.execute(policies.insert().values(**asdict(policy)))
            bind.execute(tools.update().where(tools.c.id == tool.id).values(current_version_id=version.id))


def downgrade():
    """Retain immutable Tool versions referenced by historical invocations."""
