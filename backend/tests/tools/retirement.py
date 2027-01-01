"""Regression checks for retiring Python Tools and Workflow code nodes."""

import asyncio
from dataclasses import asdict, replace
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from types import SimpleNamespace

import sqlalchemy as sa
from fastapi import HTTPException
from tests.support import activate_admin, auth_headers, test_client
from tests.tools.fixtures import (
    build_inline_python_tool,
    build_workspace_system_catalog,
)

from app.application.tools.runtime.service import _validate_live_state
from app.domain.platform.models import User as UserOrm
from app.domain.tools.access.bindings import (
    build_bindable_tool_snapshot,
    resolve_application_tool_snapshot_map,
    resolve_application_tool_snapshots,
    resolve_tool_refs_for_actor,
)
from app.domain.tools.access.permissions import evaluate_tool_authorization
from app.domain.tools.catalog.service import ensure_workspace_system_catalog
from app.domain.tools.runtime import build_tool_snapshot
from app.entities.identity.user import User
from app.entities.tools import (
    McpServer,
    Tool,
    ToolInvocation,
    ToolPolicy,
    ToolRef,
    ToolSource,
    ToolVersion,
)
from app.infra.db.repositories.tools import mcp as mcp_repository
from app.infra.db.repositories.tools import repository
from app.infra.db.session import get_session_factory


def test_retired_capabilities_cannot_be_authorized_bound_or_executed():
    catalog = build_workspace_system_catalog("workspace")
    actor = User(id="owner", is_global_admin=True)
    for tool, version, policy in (
        (catalog.tool, catalog.version, catalog.policy),
        build_inline_python_tool("workspace"),
    ):
        source = next(item for item in catalog.sources if item.id == tool.source_id)
        if tool.kind == "python":
            for candidate in (tool, replace(tool, created_by_user_id=actor.id)):
                authorization = evaluate_tool_authorization(
                    candidate, actor, "admin", None
                )
                assert not authorization.access.can_view
                assert not authorization.access.can_use
                assert not authorization.access.can_manage
        try:
            build_bindable_tool_snapshot(tool, source, version, policy, actor.id)
        except HTTPException as exc:
            assert exc.status_code == 422
        else:
            raise AssertionError("Retired capabilities must not be bindable")
        snapshot = build_tool_snapshot(tool, source, version, policy, actor.id)
        failure, server = asyncio.run(_validate_live_state(None, None, snapshot))
        assert failure is not None and failure.error_code == "tool_disabled"
        assert server is None


def test_catalog_and_http_exclude_python_before_migration():
    with test_client() as client:
        token, workspace_id = activate_admin(client)
        catalog = build_workspace_system_catalog(workspace_id)

        async def seed_legacy_rows():
            async with get_session_factory()() as db:
                await ensure_workspace_system_catalog(db, workspace_id)
                sources = await repository.list_tool_sources(db, workspace_id)
                assert all(source.kind != "python" for source in sources)
                tools = await repository.list_tools(db, workspace_id)
                assert all(tool.kind != "python" for tool in tools)
                assert all(tool.function_name != "inline_python" for tool in tools)
                await repository.save_tool_source(db, catalog.sources[1])
                await repository.save_tool(
                    db, replace(catalog.tool, current_version_id=None)
                )
                await repository.save_tool_version(db, catalog.version)
                await repository.save_tool_policy(db, catalog.policy)
                await repository.save_tool(db, catalog.tool)
                await db.commit()

        asyncio.run(seed_legacy_rows())
        headers = auth_headers(token)
        for offset in range(6):
            response = client.get(
                f"/api/v1/workspaces/{workspace_id}/tools?limit=1&offset={offset}",
                headers=headers,
            )
            assert response.status_code == 200, response.text
            assert len(response.json()) == 1, response.text
            assert response.json()[0]["kind"] != "python"
        response = client.get(
            f"/api/v1/workspaces/{workspace_id}/tools/{catalog.tool.id}",
            headers=headers,
        )
        assert response.status_code == 404, response.text
        for method, suffix in (
            ("POST", "/python"),
            ("PUT", f"/{catalog.tool.id}/draft"),
            ("POST", f"/{catalog.tool.id}/tests"),
            ("GET", f"/{catalog.tool.id}/tests/invocation"),
            ("POST", f"/{catalog.tool.id}/publish"),
            ("POST", f"/{catalog.tool.id}/enable"),
            ("POST", f"/{catalog.tool.id}/disable"),
            ("DELETE", f"/{catalog.tool.id}"),
        ):
            response = client.request(
                method,
                f"/api/v1/workspaces/{workspace_id}/tools{suffix}",
                headers=headers,
                json={},
            )
            assert response.status_code in {404, 405}, (method, suffix, response.text)


def test_retirement_migration_preserves_history_and_other_tools():
    spec = spec_from_file_location(
        "retire_python_tools",
        Path(__file__).resolve().parents[2]
        / "alembic/versions/202611170004_retire_python_tools.py",
    )
    assert spec is not None and spec.loader is not None
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)
    metadata = sa.MetaData()
    sources = sa.Table(
        "tool_sources",
        metadata,
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("kind", sa.String),
        sa.Column("status", sa.String),
        sa.Column("updated_at", sa.DateTime),
    )
    tools = sa.Table(
        "tools",
        metadata,
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("kind", sa.String),
        sa.Column("function_name", sa.String),
        sa.Column("status", sa.String),
        sa.Column("availability", sa.String),
        sa.Column("updated_at", sa.DateTime),
    )
    bindings = sa.Table(
        "application_tool_bindings",
        metadata,
        sa.Column("tool_id", sa.String, primary_key=True),
    )
    sa.Table("tool_drafts", metadata, sa.Column("id", sa.String, primary_key=True))
    history = sa.Table(
        "tool_versions",
        metadata,
        sa.Column("id", sa.String, primary_key=True),
        sa.Column("snapshot", sa.JSON),
    )
    engine = sa.create_engine("sqlite:///:memory:")
    metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(
            sources.insert(),
            [
                {"id": kind, "kind": kind, "status": "active"}
                for kind in ("python", "builtin", "mcp")
            ],
        )
        connection.execute(
            tools.insert(),
            [
                {
                    "id": name,
                    "kind": kind,
                    "function_name": name,
                    "status": "active",
                    "availability": "available",
                }
                for name, kind in (
                    ("custom", "python"),
                    ("inline_python", "builtin"),
                    ("bash", "builtin"),
                    ("remote", "mcp"),
                )
            ],
        )
        connection.execute(
            bindings.insert(),
            [
                {"tool_id": name}
                for name in ("custom", "inline_python", "bash", "remote")
            ],
        )
        payload = asdict(build_workspace_system_catalog("workspace").version)
        payload["created_at"] = payload["created_at"].isoformat()
        connection.execute(history.insert().values(id="historical", snapshot=payload))
        migration.op = SimpleNamespace(get_bind=lambda: connection)
        migration.upgrade()
        assert "tool_drafts" not in sa.inspect(connection).get_table_names()
        assert set(connection.scalars(sa.select(bindings.c.tool_id))) == {
            "bash",
            "remote",
        }
        rows = {row.id: row for row in connection.execute(sa.select(tools))}
        for name in ("custom", "inline_python"):
            assert rows[name].status == "archived"
            assert rows[name].availability == "unavailable"
        assert rows["bash"].status == rows["remote"].status == "active"
        assert connection.scalar(sa.select(history.c.snapshot)) == payload
        migration.downgrade()
        assert (
            connection.scalar(sa.select(tools.c.status).where(tools.c.id == "custom"))
            == "archived"
        )
    engine.dispose()


def test_python_nodes_are_rejected_by_the_workflow_schema():
    from app.schemas.workflows.contracts import WorkflowGraph

    try:
        WorkflowGraph.model_validate(
            {
                "nodes": [
                    {
                        "id": "removed",
                        "type": "workflow",
                        "position": {"x": 0, "y": 0},
                        "data": {"type": "code", "title": "Old code", "config": {}},
                    }
                ],
                "edges": [],
            }
        )
    except ValueError:
        pass
    else:
        raise AssertionError("A removed Python code node entered the runtime graph")


def test_retire_mcp_stdio_migration():
    from unittest.mock import patch

    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    spec = spec_from_file_location(
        "retire_mcp_stdio",
        Path(__file__).resolve().parents[2]
        / "alembic/versions/202612080001_retire_mcp_stdio.py",
    )
    assert spec is not None and spec.loader is not None
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)

    metadata = sa.MetaData()
    mcp_servers = sa.Table(
        "mcp_servers",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("transport", sa.String(30), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("url", sa.Text, nullable=True),
        sa.Column("bearer_token_ciphertext", sa.Text, nullable=True),
        sa.Column("bearer_token_hint", sa.String(32), nullable=True),
        sa.Column("stdio_command", sa.Text, nullable=True),
        sa.Column("stdio_config_ciphertext", sa.Text, nullable=True),
        sa.Column("last_error", sa.Text, nullable=True),
        sa.CheckConstraint(
            "(transport IN ('streamable_http', 'sse') AND url IS NOT NULL "
            "AND stdio_command IS NULL AND stdio_config_ciphertext IS NULL) OR "
            "(transport = 'stdio' AND url IS NULL "
            "AND bearer_token_ciphertext IS NULL AND bearer_token_hint IS NULL AND "
            "((stdio_command IS NOT NULL AND stdio_config_ciphertext IS NOT NULL) OR "
            "(status = 'disabled' AND stdio_command IS NULL "
            "AND stdio_config_ciphertext IS NULL)))",
            name="ck_mcp_servers_transport_configuration",
        ),
    )
    tool_sources = sa.Table(
        "tool_sources",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("mcp_server_id", sa.String(36), nullable=True),
        sa.Column("status", sa.String(20), nullable=False),
    )
    tools = sa.Table(
        "tools",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("source_id", sa.String(36), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("availability", sa.String(20), nullable=False),
    )
    execution_sessions = sa.Table(
        "execution_sessions",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("purpose", sa.String(20), nullable=False),
        sa.Column("state", sa.String(20), nullable=False),
    )

    engine = sa.create_engine("sqlite:///:memory:")
    metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(
            mcp_servers.insert(),
            [
                {
                    "id": "srv-stdio",
                    "transport": "stdio",
                    "status": "active",
                    "url": None,
                    "bearer_token_ciphertext": None,
                    "bearer_token_hint": None,
                    "stdio_command": "/usr/bin/python3",
                    "stdio_config_ciphertext": "encrypted-config",
                    "last_error": None,
                },
                {
                    "id": "srv-http",
                    "transport": "streamable_http",
                    "status": "active",
                    "url": "https://mcp.example.com/mcp",
                    "bearer_token_ciphertext": "encrypted-bearer",
                    "bearer_token_hint": "****1234",
                    "stdio_command": None,
                    "stdio_config_ciphertext": None,
                    "last_error": None,
                },
            ],
        )
        connection.execute(
            tool_sources.insert(),
            [
                {
                    "id": "src-stdio",
                    "kind": "mcp",
                    "mcp_server_id": "srv-stdio",
                    "status": "active",
                },
                {
                    "id": "src-http",
                    "kind": "mcp",
                    "mcp_server_id": "srv-http",
                    "status": "active",
                },
            ],
        )
        connection.execute(
            tools.insert(),
            [
                {
                    "id": "tool-stdio",
                    "source_id": "src-stdio",
                    "status": "active",
                    "availability": "available",
                },
                {
                    "id": "tool-http",
                    "source_id": "src-http",
                    "status": "active",
                    "availability": "available",
                },
            ],
        )
        connection.execute(
            execution_sessions.insert(),
            [
                {"id": "sess-mcp-live", "purpose": "mcp", "state": "ready"},
                {"id": "sess-mcp-closed", "purpose": "mcp", "state": "closed"},
                {"id": "sess-run-live", "purpose": "run", "state": "ready"},
            ],
        )

        op = Operations(MigrationContext.configure(connection))
        with patch.object(migration, "op", op):
            migration.upgrade()

        servers_after = {
            row.id: row for row in connection.execute(sa.select(mcp_servers))
        }
        assert servers_after["srv-stdio"].status == "disabled"
        assert servers_after["srv-stdio"].stdio_command is None
        assert servers_after["srv-stdio"].stdio_config_ciphertext is None
        assert (
            servers_after["srv-stdio"].last_error
            == "MCP stdio transport has been removed."
        )
        assert servers_after["srv-http"].status == "active"

        sources_after = {
            row.id: row for row in connection.execute(sa.select(tool_sources))
        }
        assert sources_after["src-stdio"].status == "disabled"
        assert sources_after["src-http"].status == "active"

        tools_after = {row.id: row for row in connection.execute(sa.select(tools))}
        assert tools_after["tool-stdio"].status == "disabled"
        assert tools_after["tool-stdio"].availability == "unavailable"
        assert tools_after["tool-http"].status == "active"
        assert tools_after["tool-http"].availability == "available"

        sessions_after = {
            row.id: row for row in connection.execute(sa.select(execution_sessions))
        }
        assert sessions_after["sess-mcp-live"].state == "closing"
        assert sessions_after["sess-mcp-closed"].state == "closed"
        assert sessions_after["sess-run-live"].state == "ready"

        for bad_row in (
            {
                "id": "srv-bad-active",
                "transport": "stdio",
                "status": "active",
                "url": None,
                "bearer_token_ciphertext": None,
                "bearer_token_hint": None,
                "stdio_command": None,
                "stdio_config_ciphertext": None,
                "last_error": None,
            },
            {
                "id": "srv-bad-cmd",
                "transport": "stdio",
                "status": "disabled",
                "url": None,
                "bearer_token_ciphertext": None,
                "bearer_token_hint": None,
                "stdio_command": "/bin/sh",
                "stdio_config_ciphertext": None,
                "last_error": None,
            },
        ):
            try:
                with connection.begin_nested():
                    connection.execute(mcp_servers.insert(), bad_row)
            except sa.exc.IntegrityError:
                pass
            else:
                raise AssertionError(f"Post-migration constraint accepted {bad_row}")

        with patch.object(migration, "op", op):
            migration.downgrade()
            migration.upgrade()
    engine.dispose()


def test_retired_stdio_mcp_fails_closed_across_http_binding_and_runtime():
    from unittest.mock import AsyncMock, patch

    with test_client() as client:
        token, workspace_id = activate_admin(client)
        headers = auth_headers(token)
        stdio_server_id = "srv-retired-stdio"
        http_server_id = "srv-remote-http"
        hash_stdio = "a" * 64
        hash_http = "b" * 64

        async def seed_rows():
            async with get_session_factory()() as db:
                creator_id = await db.scalar(sa.select(UserOrm.id))
                assert creator_id is not None
                stdio_server = McpServer(
                    id=stdio_server_id,
                    workspace_id=workspace_id,
                    name="Retired stdio",
                    transport="stdio",
                    status="disabled",
                    last_error="MCP stdio transport has been removed.",
                    tools=[],
                    created_by_user_id=creator_id,
                )
                http_server = McpServer(
                    id=http_server_id,
                    workspace_id=workspace_id,
                    name="Remote HTTP",
                    transport="streamable_http",
                    url="https://mcp.example.com/mcp",
                    status="active",
                    tools=[],
                    created_by_user_id=creator_id,
                )
                await mcp_repository.create_mcp_server(db, stdio_server)
                await mcp_repository.create_mcp_server(db, http_server)

                stdio_source = ToolSource(
                    id="src-retired-stdio",
                    workspace_id=workspace_id,
                    mcp_server_id=stdio_server_id,
                    kind="mcp",
                    name="Retired stdio",
                    status="disabled",
                    created_by_user_id=creator_id,
                )
                http_source = ToolSource(
                    id="src-remote-http",
                    workspace_id=workspace_id,
                    mcp_server_id=http_server_id,
                    kind="mcp",
                    name="Remote HTTP",
                    status="active",
                    created_by_user_id=creator_id,
                )
                await repository.save_tool_source(db, stdio_source)
                await repository.save_tool_source(db, http_source)

                stdio_tool = Tool(
                    id="tool-retired-stdio",
                    workspace_id=workspace_id,
                    source_id=stdio_source.id,
                    kind="mcp",
                    stable_key="legacy_echo",
                    function_name="mcp_legacy_echo_retired",
                    status="disabled",
                    availability="unavailable",
                    created_by_user_id=creator_id,
                )
                http_tool = Tool(
                    id="tool-remote-http",
                    workspace_id=workspace_id,
                    source_id=http_source.id,
                    kind="mcp",
                    stable_key="remote_echo",
                    function_name="mcp_remote_echo_ok",
                    status="active",
                    availability="available",
                    created_by_user_id=creator_id,
                )
                await repository.save_tool(db, stdio_tool)
                await repository.save_tool(db, http_tool)

                stdio_ver = ToolVersion(
                    id="ver-retired-stdio",
                    workspace_id=workspace_id,
                    tool_id=stdio_tool.id,
                    revision=1,
                    display_name="legacy_echo",
                    description="Retired",
                    input_schema={"type": "object"},
                    execution_spec={
                        "server_id": stdio_server_id,
                        "tool_name": "legacy_echo",
                        "effect": "unknown",
                    },
                    definition_hash=hash_stdio,
                    created_by_user_id=creator_id,
                )
                http_ver = ToolVersion(
                    id="ver-remote-http",
                    workspace_id=workspace_id,
                    tool_id=http_tool.id,
                    revision=1,
                    display_name="remote_echo",
                    description="Remote",
                    input_schema={"type": "object"},
                    execution_spec={
                        "server_id": http_server_id,
                        "tool_name": "remote_echo",
                        "effect": "external_read",
                    },
                    definition_hash=hash_http,
                    created_by_user_id=creator_id,
                )
                await repository.save_tool_version(db, stdio_ver)
                await repository.save_tool_version(db, http_ver)

                stdio_pol = ToolPolicy(
                    id="pol-retired-stdio",
                    workspace_id=workspace_id,
                    tool_id=stdio_tool.id,
                    tool_version_id=stdio_ver.id,
                    definition_hash=hash_stdio,
                    revision=1,
                    approval="disabled",
                    effect="unknown",
                    allowed_access_sources=[],
                    workflow_callable=False,
                    parallel_safe=False,
                    created_at=stdio_tool.created_at,
                )
                http_pol = ToolPolicy(
                    id="pol-remote-http",
                    workspace_id=workspace_id,
                    tool_id=http_tool.id,
                    tool_version_id=http_ver.id,
                    definition_hash=hash_http,
                    revision=1,
                    approval="auto",
                    effect="external_read",
                    allowed_access_sources=["console"],
                    workflow_callable=True,
                    parallel_safe=True,
                    created_at=http_tool.created_at,
                )
                await repository.save_tool_policy(db, stdio_pol)
                await repository.save_tool_policy(db, http_pol)

                await repository.save_tool(
                    db, replace(stdio_tool, current_version_id=stdio_ver.id)
                )
                await repository.save_tool(
                    db, replace(http_tool, current_version_id=http_ver.id)
                )
                await db.commit()
                return creator_id

        creator_id = asyncio.run(seed_rows())

        servers_resp = client.get(
            f"/api/v1/workspaces/{workspace_id}/mcp-servers",
            headers=headers,
        )
        assert servers_resp.status_code == 200, servers_resp.text
        by_id = {item["id"]: item for item in servers_resp.json()}
        assert by_id[stdio_server_id]["transport"] == "stdio"
        assert by_id[stdio_server_id]["status"] == "disabled"
        assert "stdio_command" not in by_id[stdio_server_id]
        assert by_id[http_server_id]["transport"] == "streamable_http"

        sources_resp = client.get(
            f"/api/v1/workspaces/{workspace_id}/tool-sources",
            headers=headers,
        )
        assert sources_resp.status_code == 200, sources_resp.text
        source_by_id = {item["id"]: item for item in sources_resp.json()}
        assert source_by_id["src-retired-stdio"]["transport"] == "stdio"
        assert source_by_id["src-retired-stdio"]["status"] == "disabled"
        assert "stdio_command" not in source_by_id["src-retired-stdio"]

        refresh_resp = client.post(
            f"/api/v1/workspaces/{workspace_id}/mcp-servers/{stdio_server_id}/refresh",
            headers=headers,
        )
        assert refresh_resp.status_code == 400, refresh_resp.text

        for method, path, payload in (
            ("POST", f"mcp-servers/{stdio_server_id}/enable", None),
            (
                "PUT",
                f"mcp-servers/{stdio_server_id}/tools/legacy_echo/policy",
                {"mode": "read_only"},
            ),
            (
                "PUT",
                f"mcp-servers/{stdio_server_id}/oauth",
                {
                    "authorization_endpoint": "https://idp.example/auth",
                    "token_endpoint": "https://idp.example/token",
                    "revocation_endpoint": "https://idp.example/revoke",
                    "client_id": "client-1",
                },
            ),
            ("PUT", f"mcp-servers/{stdio_server_id}/long-tasks", {"contracts": {}}),
        ):
            resp = client.request(
                method,
                f"/api/v1/workspaces/{workspace_id}/{path}",
                headers=headers,
                json=payload,
            )
            assert resp.status_code == 422, (method, path, resp.text)

        async def assert_binding_and_runtime_fail_closed():
            actor = User(id=creator_id, is_global_admin=True, is_active=True)
            async with get_session_factory()() as db:
                try:
                    await resolve_tool_refs_for_actor(
                        db,
                        workspace_id,
                        [
                            ToolRef(
                                tool_id="tool-retired-stdio",
                                version_id="ver-retired-stdio",
                            )
                        ],
                        actor,
                        "admin",
                    )
                except HTTPException as exc:
                    assert exc.status_code == 422
                else:
                    raise AssertionError("Retired stdio tool could be bound")

                # Even against a pre-migration active stdio server row, binding and runtime fail closed.
                active_stdio_server = McpServer(
                    id=stdio_server_id,
                    workspace_id=workspace_id,
                    name="Pre-migration stdio",
                    transport="stdio",
                    status="active",
                    created_by_user_id=creator_id,
                )
                active_source = ToolSource(
                    id="src-retired-stdio",
                    workspace_id=workspace_id,
                    mcp_server_id=stdio_server_id,
                    kind="mcp",
                    name="Pre-migration stdio",
                    status="active",
                    created_by_user_id=creator_id,
                )
                active_tool = Tool(
                    id="tool-retired-stdio",
                    workspace_id=workspace_id,
                    source_id=active_source.id,
                    kind="mcp",
                    stable_key="legacy_echo",
                    function_name="mcp_legacy_echo_retired",
                    current_version_id="ver-retired-stdio",
                    status="active",
                    availability="available",
                    created_by_user_id=creator_id,
                )
                active_ver = ToolVersion(
                    id="ver-retired-stdio",
                    workspace_id=workspace_id,
                    tool_id=active_tool.id,
                    revision=1,
                    display_name="legacy_echo",
                    description="Pre-migration",
                    input_schema={"type": "object"},
                    execution_spec={
                        "server_id": stdio_server_id,
                        "tool_name": "legacy_echo",
                        "effect": "unknown",
                    },
                    definition_hash=hash_stdio,
                    created_by_user_id=creator_id,
                )
                active_pol = ToolPolicy(
                    id="pol-retired-stdio",
                    workspace_id=workspace_id,
                    tool_id=active_tool.id,
                    tool_version_id=active_ver.id,
                    definition_hash=hash_stdio,
                    revision=1,
                    approval="auto",
                    effect="external_read",
                    allowed_access_sources=["console"],
                    workflow_callable=True,
                    parallel_safe=True,
                )
                snapshot = build_tool_snapshot(
                    active_tool, active_source, active_ver, active_pol, creator_id
                )
                invocation = ToolInvocation(
                    workspace_id=workspace_id,
                    execution_user_id=creator_id,
                    access_source="console",
                    tool_id=active_tool.id,
                    tool_version_id=active_ver.id,
                    arguments={},
                )
                with (
                    patch(
                        "app.application.tools.runtime.service.tool_repository.get_tool",
                        AsyncMock(return_value=active_tool),
                    ),
                    patch(
                        "app.application.tools.runtime.service.tool_repository.get_tool_source",
                        AsyncMock(return_value=active_source),
                    ),
                    patch(
                        "app.application.tools.runtime.service.tool_repository.get_tool_version",
                        AsyncMock(return_value=active_ver),
                    ),
                    patch(
                        "app.application.tools.runtime.service.tool_repository.get_tool_policy",
                        AsyncMock(return_value=active_pol),
                    ),
                    patch(
                        "app.application.tools.runtime.service.mcp_repository.get_mcp_server_by_id",
                        AsyncMock(return_value=active_stdio_server),
                    ),
                ):
                    failure, live_server = await _validate_live_state(
                        db, invocation, snapshot
                    )
                assert failure is not None and failure.error_code == "tool_unavailable"
                assert live_server is None

                with (
                    patch(
                        "app.domain.tools.access.bindings.get_tool_catalog_detail",
                        AsyncMock(
                            return_value=SimpleNamespace(
                                tool=active_tool,
                                source=active_source,
                                version=active_ver,
                                policy=active_pol,
                                authorization=evaluate_tool_authorization(
                                    active_tool, actor, "admin", None
                                ),
                            )
                        ),
                    ),
                    patch(
                        "app.domain.tools.access.bindings.mcp_repository.get_mcp_server_by_id",
                        AsyncMock(return_value=active_stdio_server),
                    ),
                ):
                    for fn in (
                        lambda: resolve_tool_refs_for_actor(
                            db,
                            workspace_id,
                            [
                                ToolRef(
                                    tool_id=active_tool.id,
                                    version_id=active_ver.id,
                                )
                            ],
                            actor,
                            "admin",
                        ),
                        lambda: resolve_application_tool_snapshots(
                            db, workspace_id, "app-1"
                        ),
                    ):
                        with patch(
                            "app.domain.tools.access.bindings.repository.list_application_tool_bindings",
                            AsyncMock(
                                return_value=[
                                    SimpleNamespace(
                                        tool_id=active_tool.id,
                                        tool_version_id=active_ver.id,
                                        bound_by_user_id=creator_id,
                                    )
                                ]
                            ),
                        ), patch(
                            "app.domain.tools.access.bindings.user_repository.get_user_by_id",
                            AsyncMock(return_value=actor),
                        ), patch(
                            "app.domain.tools.access.bindings.workspace_repository.get_workspace_membership",
                            AsyncMock(return_value=SimpleNamespace(role="admin")),
                        ):
                            try:
                                await fn()
                            except HTTPException as exc:
                                assert exc.status_code == 422
                            else:
                                raise AssertionError(
                                    "Pre-migration active stdio tool could be bound"
                                )

                with (
                    patch(
                        "app.domain.tools.access.bindings.repository.list_application_tool_snapshot_rows",
                        AsyncMock(
                            return_value=[
                                (
                                    "app-1",
                                    SimpleNamespace(tool_id=active_tool.id, bound_by_user_id=creator_id),
                                    active_tool,
                                    active_source,
                                    active_ver,
                                    active_pol,
                                    actor,
                                    "admin",
                                    None,
                                )
                            ]
                        ),
                    ),
                    patch(
                        "app.domain.tools.access.bindings.mcp_repository.list_mcp_servers_by_ids",
                        AsyncMock(return_value=[active_stdio_server]),
                    ),
                ):
                    resolved_map = await resolve_application_tool_snapshot_map(
                        db, workspace_id, ["app-1"]
                    )
                    assert resolved_map == {"app-1": None}

        asyncio.run(assert_binding_and_runtime_fail_closed())

        deleted = client.delete(
            f"/api/v1/workspaces/{workspace_id}/mcp-servers/{stdio_server_id}",
            headers=headers,
        )
        assert deleted.status_code == 204, deleted.text
        remaining = client.get(
            f"/api/v1/workspaces/{workspace_id}/mcp-servers",
            headers=headers,
        )
        assert remaining.status_code == 200, remaining.text
        assert [item["id"] for item in remaining.json()] == [http_server_id]


def main():
    test_retired_capabilities_cannot_be_authorized_bound_or_executed()
    test_catalog_and_http_exclude_python_before_migration()
    test_retirement_migration_preserves_history_and_other_tools()
    test_python_nodes_are_rejected_by_the_workflow_schema()
    test_retire_mcp_stdio_migration()
    test_retired_stdio_mcp_fails_closed_across_http_binding_and_runtime()
    print("Python Tool and stdio MCP retirement regressions passed")


if __name__ == "__main__":
    main()
