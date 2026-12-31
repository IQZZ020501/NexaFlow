"""Canonical Tool binding and frozen snapshot rules for applications."""

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.tools.access.permissions import (
    evaluate_tool_authorization,
    require_tool_use,
)
from app.domain.tools.catalog.service import get_tool_catalog_detail
from app.domain.tools.runtime import build_tool_snapshot
from app.entities.defaults import new_id, utc_now
from app.entities.identity.user import User
from app.entities.tools import (
    ApplicationToolBinding,
    Tool,
    ToolPolicy,
    ToolRef,
    ToolSnapshot,
    ToolSource,
    ToolVersion,
)
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.tools import mcp as mcp_repository
from app.infra.db.repositories.tools import repository
from app.infra.db.repositories.workspaces import repository as workspace_repository


def _is_active_http_mcp_server(server, workspace_id: str) -> bool:
    return (
        server is not None
        and server.workspace_id == workspace_id
        and server.status == "active"
        and server.transport in {"streamable_http", "sse"}
    )


def build_bindable_tool_snapshot(
    tool: Tool,
    source: ToolSource,
    version: ToolVersion,
    policy: ToolPolicy,
    bound_by_user_id: str,
) -> ToolSnapshot:
    if (
        tool.kind == "python"
        or tool.function_name == "inline_python"
        or tool.status != "active"
        or tool.availability != "available"
        or source.status != "active"
        or tool.source_id != source.id
        or tool.current_version_id != version.id
        or version.tool_id != tool.id
        or policy.tool_id != tool.id
        or policy.tool_version_id != version.id
        or policy.definition_hash != version.definition_hash
        or policy.approval == "disabled"
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Tool is not available for binding.",
        )
    return build_tool_snapshot(tool, source, version, policy, bound_by_user_id)


async def resolve_tool_refs_for_actor(
    db: AsyncSession,
    workspace_id: str,
    references: list[ToolRef],
    actor: User,
    workspace_role: str | None,
) -> list[ToolSnapshot]:
    if len({reference.tool_id for reference in references}) != len(references):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Agent Tools must be unique.",
        )
    snapshots: list[ToolSnapshot] = []
    for reference in references:
        detail = await get_tool_catalog_detail(
            db,
            workspace_id,
            reference.tool_id,
            actor,
            workspace_role,
        )
        require_tool_use(detail.authorization)
        if (
            detail.version is None
            or detail.policy is None
            or detail.version.id != reference.version_id
        ):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "Tool version is not available for binding.",
            )
        if detail.tool.kind == "mcp":
            server = (
                await mcp_repository.get_mcp_server_by_id(
                    db, detail.source.mcp_server_id
                )
                if detail.source.mcp_server_id is not None
                else None
            )
            if not _is_active_http_mcp_server(server, workspace_id):
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    "Tool is not available for binding.",
                )
        snapshots.append(
            build_bindable_tool_snapshot(
                detail.tool,
                detail.source,
                detail.version,
                detail.policy,
                actor.id,
            )
        )
    return sorted(snapshots, key=lambda item: (item.tool_id, item.version_id))


async def resolve_application_tool_snapshots(
    db: AsyncSession,
    workspace_id: str,
    application_id: str,
    *,
    exclude_tool_ids: tuple[str, ...] = (),
    reconnect_user_id: str | None = None,
    deferred_integrations: dict[str, set[str]] | None = None,
) -> list[ToolSnapshot]:
    bindings = await repository.list_application_tool_bindings(
        db,
        workspace_id,
        application_id,
    )
    snapshots: list[ToolSnapshot] = []
    for binding in bindings:
        # Legacy manual pins for runtime defaults must not block a new Run.
        if binding.tool_id in exclude_tool_ids:
            continue
        binder = await user_repository.get_user_by_id(db, binding.bound_by_user_id)
        if binder is None or not binder.is_active:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Tool binding permission is no longer valid.",
            )
        membership = await workspace_repository.get_workspace_membership(
            db,
            workspace_id,
            binder.id,
        )
        if membership is None and not binder.is_global_admin:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Tool binding permission is no longer valid.",
            )
        # A fresh personal login archives the old generation. Keep the original
        # operation restriction and require a new, explicit in-task grant.
        if binder.id == reconnect_user_id and deferred_integrations is not None:
            tool = await repository.get_tool(db, workspace_id, binding.tool_id)
            if (
                tool and tool.kind == "integration" and tool.created_by_user_id == binder.id
                and (tool.status == "archived" or tool.current_version_id != binding.tool_version_id)
            ):
                version = await repository.get_tool_version(db, workspace_id, binding.tool_version_id)
                if version and version.tool_id == tool.id:
                    spec = version.execution_spec
                    if spec["provider"] == "mailbox":
                        raise HTTPException(409, "Tool binding changed; save the application again.")
                    deferred_integrations.setdefault(spec["provider"], set()).add(spec["operation"])
                    continue
        detail = await get_tool_catalog_detail(
            db,
            workspace_id,
            binding.tool_id,
            binder,
            membership.role if membership is not None else None,
        )
        require_tool_use(detail.authorization)
        if (
            detail.version is None
            or detail.policy is None
            or detail.version.id != binding.tool_version_id
        ):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Tool binding changed; save the application again.",
            )
        if detail.tool.kind == "mcp":
            server = (
                await mcp_repository.get_mcp_server_by_id(
                    db, detail.source.mcp_server_id
                )
                if detail.source.mcp_server_id is not None
                else None
            )
            if not _is_active_http_mcp_server(server, workspace_id):
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    "Tool is not available for binding.",
                )
        snapshots.append(
            build_bindable_tool_snapshot(
                detail.tool,
                detail.source,
                detail.version,
                detail.policy,
                binding.bound_by_user_id,
            )
        )
    return sorted(snapshots, key=lambda item: (item.tool_id, item.version_id))


async def resolve_application_tool_snapshot_map(
    db: AsyncSession,
    workspace_id: str,
    application_ids: list[str],
    *,
    exclude_tool_ids: tuple[str, ...] = (),
) -> dict[str, list[ToolSnapshot] | None]:
    snapshots: dict[str, list[ToolSnapshot] | None] = {
        application_id: [] for application_id in application_ids
    }
    rows = await repository.list_application_tool_snapshot_rows(
        db,
        workspace_id,
        application_ids,
    )
    mcp_server_ids = sorted(
        {
            source.mcp_server_id
            for (
                _application_id,
                _binding,
                tool,
                source,
                _version,
                _policy,
                _binder,
                _role,
                _grant,
            ) in rows
            if tool is not None
            and tool.kind == "mcp"
            and source is not None
            and source.mcp_server_id is not None
        }
    )
    mcp_servers = (
        {
            server.id: server
            for server in await mcp_repository.list_mcp_servers_by_ids(
                db, workspace_id, mcp_server_ids
            )
        }
        if mcp_server_ids
        else {}
    )
    for (
        application_id,
        binding,
        tool,
        source,
        version,
        policy,
        binder,
        role,
        grant,
    ) in rows:
        items = snapshots[application_id]
        if items is None or binding.tool_id in exclude_tool_ids:
            continue
        if (
            tool is None
            or source is None
            or version is None
            or policy is None
            or binder is None
            or not binder.is_active
            or (role is None and not binder.is_global_admin)
        ):
            snapshots[application_id] = None
            continue
        if tool.kind == "mcp" and not _is_active_http_mcp_server(
            mcp_servers.get(source.mcp_server_id)
            if source.mcp_server_id is not None
            else None,
            workspace_id,
        ):
            snapshots[application_id] = None
            continue
        try:
            require_tool_use(evaluate_tool_authorization(tool, binder, role, grant))
            snapshot = build_bindable_tool_snapshot(
                tool,
                source,
                version,
                policy,
                binding.bound_by_user_id,
            )
        except (HTTPException, ValueError):
            snapshots[application_id] = None
            continue
        items.append(snapshot)
    for application_id, items in snapshots.items():
        if items is not None:
            snapshots[application_id] = sorted(
                items,
                key=lambda item: (item.tool_id, item.version_id),
            )
    return snapshots


async def sync_application_tool_bindings(
    db: AsyncSession,
    workspace_id: str,
    application_id: str,
    snapshots: list[ToolSnapshot],
    actor_id: str,
) -> list[ApplicationToolBinding]:
    current = await repository.list_application_tool_bindings(
        db,
        workspace_id,
        application_id,
    )
    current_by_tool = {binding.tool_id: binding for binding in current}
    desired: list[ApplicationToolBinding] = []
    for snapshot in snapshots:
        existing = current_by_tool.get(snapshot.tool_id)
        if existing is not None and existing.tool_version_id == snapshot.version_id:
            desired.append(existing)
            continue
        desired.append(
            ApplicationToolBinding(
                id=existing.id if existing is not None else new_id(),
                workspace_id=workspace_id,
                application_id=application_id,
                tool_id=snapshot.tool_id,
                tool_version_id=snapshot.version_id,
                bound_by_user_id=actor_id,
                created_at=utc_now(),
            )
        )
    await repository.sync_application_tool_bindings(
        db,
        workspace_id,
        application_id,
        desired,
    )
    return desired


__all__ = [
    "build_bindable_tool_snapshot",
    "resolve_application_tool_snapshot_map",
    "resolve_application_tool_snapshots",
    "resolve_tool_refs_for_actor",
    "sync_application_tool_bindings",
]
