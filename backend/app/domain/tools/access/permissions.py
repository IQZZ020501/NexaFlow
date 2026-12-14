"""Unified Tool ownership and grant rules."""

from dataclasses import dataclass
from typing import Literal, cast

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.entities.identity.user import User
from app.entities.tools import Tool, ToolAccess, ToolGrant, effective_tool_access
from app.entities.workspaces.resource_permissions import ResourcePermission
from app.schemas.tools.contracts import (
    ToolSourcePermissionResponse,
    ToolSourcePermissionUpdateRequest,
)

ToolPermissionLabel = Literal["owner", "admin", "view", "use"]
TOOL_RESOURCE_TYPE = "tool"
TOOL_GRANT_PERMISSIONS: frozenset[str] = frozenset({"view", "use"})


@dataclass(frozen=True)
class ToolAuthorization:
    access: ToolAccess
    permission: ToolPermissionLabel | None


@dataclass(frozen=True)
class ToolPermissionEntry:
    grant: ResourcePermission
    user: User


def has_tool_workspace_access(actor: User, workspace_role: str | None) -> bool:
    return actor.is_active and (
        actor.is_global_admin or workspace_role in {"admin", "member"}
    )


def evaluate_tool_authorization(
    tool: Tool,
    actor: User,
    workspace_role: str | None,
    grant: ResourcePermission | None,
) -> ToolAuthorization:
    if tool.kind == "python" or not has_tool_workspace_access(actor, workspace_role):
        return ToolAuthorization(
            access=ToolAccess(can_view=False, can_use=False, can_manage=False),
            permission=None,
        )
    is_owner = tool.created_by_user_id == actor.id
    if tool.kind == "integration" and not is_owner:
        return ToolAuthorization(access=ToolAccess(can_view=False, can_use=False, can_manage=False), permission=None)
    grant_permission: ToolGrant | None = None
    if grant is not None and grant.permission in TOOL_GRANT_PERMISSIONS:
        grant_permission = cast(ToolGrant, grant.permission)
    is_system_tool = tool.created_by_user_id is None and tool.kind == "builtin"
    if is_system_tool:
        grant_permission = "use"

    # Operators govern builtins; user-created tools require ownership or a grant.
    is_admin = tool.kind == "builtin" and (
        actor.is_global_admin or workspace_role == "admin"
    )
    access = effective_tool_access(
        is_owner=is_owner,
        is_workspace_admin=is_admin,
        grant=grant_permission,
    )
    if is_owner:
        permission: ToolPermissionLabel | None = "owner"
    elif is_admin:
        permission = "admin"
    else:
        permission = grant_permission
    return ToolAuthorization(access=access, permission=permission)


def require_tool_view(authorization: ToolAuthorization) -> ToolAuthorization:
    if authorization.access.can_view:
        return authorization
    raise HTTPException(status.HTTP_404_NOT_FOUND, "Tool not found.")


def require_tool_use(authorization: ToolAuthorization) -> ToolAuthorization:
    require_tool_view(authorization)
    if authorization.access.can_use:
        return authorization
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Tool use permission required.")


def require_tool_manage(authorization: ToolAuthorization) -> ToolAuthorization:
    require_tool_view(authorization)
    if authorization.access.can_manage:
        return authorization
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Tool owner or admin required.")


def validate_tool_permission(permission: str) -> None:
    if permission not in TOOL_GRANT_PERMISSIONS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Invalid Tool permission.",
        )


async def require_managed_tool(
    db: AsyncSession,
    workspace_id: str,
    tool_id: str,
    actor: User,
    workspace_role: str | None,
    *,
    lock: bool,
) -> Tool:
    from app.infra.db.repositories.tools import repository as tool_repository
    from app.infra.db.repositories.workspaces import resource_permissions as repository

    getter = tool_repository.lock_tool if lock else tool_repository.get_tool
    tool = await getter(db, workspace_id, tool_id)
    if tool is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Tool not found.")
    grant = await repository.get_user_grant(
        db,
        workspace_id,
        TOOL_RESOURCE_TYPE,
        tool.id,
        actor.id,
    )
    require_tool_manage(
        evaluate_tool_authorization(tool, actor, workspace_role, grant)
    )
    return tool


async def list_tool_permissions(
    db: AsyncSession,
    workspace_id: str,
    tool_id: str,
    actor: User,
    workspace_role: str | None,
    limit: int | None = None,
    offset: int = 0,
) -> list[ToolPermissionEntry]:
    from app.infra.db.repositories.workspaces import resource_permissions as repository

    tool = await require_managed_tool(
        db,
        workspace_id,
        tool_id,
        actor,
        workspace_role,
        lock=False,
    )
    rows = await repository.list_resource_permission_rows(
        db,
        workspace_id,
        TOOL_RESOURCE_TYPE,
        tool.id,
        limit,
        offset,
    )
    return [ToolPermissionEntry(grant=grant, user=user) for grant, user in rows]


async def _require_member(
    db: AsyncSession, workspace_id: str, target_user_id: str
) -> User:
    from app.infra.db.repositories.workspaces import resource_permissions as repository

    target = await repository.get_active_workspace_member(db, workspace_id, target_user_id)
    if target is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace member not found.")
    return target


def _validate_grant_target(target: User, actor: User, owner_id: str | None) -> None:
    if target.id == actor.id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Tool permissions cannot be granted to yourself.",
        )
    if target.id == owner_id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Tool owners do not require explicit permissions.",
        )


def _audit_tool_permission(
    db: AsyncSession,
    tool: Tool,
    actor: User,
    target_user_id: str,
    permission: str | None,
    previous: str | None = None,
) -> None:
    details: dict[str, str | None] = {"user_id": target_user_id}
    if permission is not None:
        details.update(permission=permission, previous_permission=previous)
    record_audit_log(
        db,
        actor,
        "resource_permission.grant" if permission is not None else "resource_permission.revoke",
        TOOL_RESOURCE_TYPE,
        tool.id,
        tool.function_name,
        details,
        workspace_id=tool.workspace_id,
    )


async def upsert_tool_permission(
    db: AsyncSession,
    workspace_id: str,
    tool_id: str,
    target_user_id: str,
    permission: str,
    actor: User,
    workspace_role: str | None,
) -> ToolPermissionEntry:
    from app.infra.db.repositories.workspaces import resource_permissions as repository

    tool = await require_managed_tool(
        db,
        workspace_id,
        tool_id,
        actor,
        workspace_role,
        lock=True,
    )
    validate_tool_permission(permission)
    if tool.kind == "integration":
        raise HTTPException(422, "Personal integration connections cannot be shared.")
    target = await _require_member(db, workspace_id, target_user_id)
    _validate_grant_target(target, actor, tool.created_by_user_id)

    previous = await repository.get_user_grant(
        db,
        workspace_id,
        TOOL_RESOURCE_TYPE,
        tool.id,
        target.id,
    )
    grant = await repository.upsert_resource_permission(
        db,
        ResourcePermission(
            workspace_id=workspace_id,
            resource_type=TOOL_RESOURCE_TYPE,
            resource_id=tool.id,
            user_id=target.id,
            permission=permission,
            created_by_user_id=actor.id,
        ),
    )
    _audit_tool_permission(
        db, tool, actor, target.id, permission, previous.permission if previous else None
    )
    await db.commit()
    return ToolPermissionEntry(grant=grant, user=target)


async def revoke_tool_permission(
    db: AsyncSession,
    workspace_id: str,
    tool_id: str,
    target_user_id: str,
    actor: User,
    workspace_role: str | None,
) -> None:
    from app.infra.db.repositories.workspaces import resource_permissions as repository

    tool = await require_managed_tool(
        db,
        workspace_id,
        tool_id,
        actor,
        workspace_role,
        lock=True,
    )
    deleted_count = await repository.delete_resource_permission(
        db,
        workspace_id,
        TOOL_RESOURCE_TYPE,
        tool.id,
        target_user_id,
    )
    if deleted_count == 0:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "Tool permission not found.",
        )
    _audit_tool_permission(db, tool, actor, target_user_id, None)
    await db.commit()


async def _source_grants(
    db: AsyncSession,
    workspace_id: str,
    source_id: str,
    target_user_id: str,
    actor: User,
    workspace_role: str | None,
    *,
    for_update: bool,
) -> tuple[list[Tool], dict[str, str]]:
    from app.infra.db.repositories.tools import repository as tools
    from app.infra.db.repositories.workspaces import resource_permissions as repository

    # Discovery locks the source. Single-tool permission changes lock each tool.
    getter = tools.lock_tool_source if for_update else tools.get_tool_source
    source = await getter(db, workspace_id, source_id)
    if (
        source is None
        or source.kind != "mcp"
        or not source.mcp_server_id
        or source.created_by_user_id != actor.id
        or not has_tool_workspace_access(actor, workspace_role)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Tool source not found.")
    target = await _require_member(db, workspace_id, target_user_id)
    if for_update:
        _validate_grant_target(target, actor, source.created_by_user_id)

    rows = await tools.list_tools_by_source(db, workspace_id, source.id, lock=for_update)
    catalog = [tool for tool in rows if tool.status != "archived"]
    for tool in catalog:
        if tool.kind != "mcp":
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Tool not found.")
        require_tool_manage(evaluate_tool_authorization(tool, actor, workspace_role, None))
    grants = await repository.list_user_grants(
        db, workspace_id, TOOL_RESOURCE_TYPE, [tool.id for tool in catalog], target.id
    )
    return catalog, grants


async def get_source_permission(
    db: AsyncSession,
    workspace_id: str,
    source_id: str,
    target_user_id: str,
    actor: User,
    workspace_role: str | None,
) -> ToolSourcePermissionResponse:
    catalog, grants = await _source_grants(
        db, workspace_id, source_id, target_user_id, actor, workspace_role, for_update=False
    )
    permission: ToolGrant | Literal["mixed", "none"] = "none"
    if grants:
        if len(grants) != len(catalog) or len(set(grants.values())) > 1:
            permission = "mixed"
        else:
            permission = cast(ToolGrant, next(iter(grants.values())))
    return ToolSourcePermissionResponse(
        permission=permission,
        tool_ids=[tool.id for tool in catalog],
    )


async def set_source_permission(
    db: AsyncSession,
    workspace_id: str,
    source_id: str,
    target_user_id: str,
    payload: ToolSourcePermissionUpdateRequest,
    actor: User,
    workspace_role: str | None,
) -> None:
    from app.infra.db.repositories.workspaces import resource_permissions as repository

    catalog, grants = await _source_grants(
        db, workspace_id, source_id, target_user_id, actor, workspace_role, for_update=True
    )
    current_ids = {tool.id for tool in catalog}
    if len(current_ids) != len(payload.tool_ids) or current_ids != set(payload.tool_ids):
        raise HTTPException(status.HTTP_409_CONFLICT, "Tool source catalog changed.")
    permission = None if payload.permission == "none" else payload.permission
    changed = [tool for tool in catalog if grants.get(tool.id) != permission]
    await repository.set_locked_resource_grants(
        db,
        workspace_id,
        TOOL_RESOURCE_TYPE,
        [tool.id for tool in changed],
        target_user_id,
        permission,
        actor.id,
        grants,
    )
    for tool in changed:
        _audit_tool_permission(
            db, tool, actor, target_user_id, permission, grants.get(tool.id)
        )
    await db.commit()


__all__ = [
    "ToolAuthorization",
    "ToolPermissionEntry",
    "ToolPermissionLabel",
    "evaluate_tool_authorization",
    "get_source_permission",
    "has_tool_workspace_access",
    "list_tool_permissions",
    "require_managed_tool",
    "require_tool_manage",
    "require_tool_use",
    "require_tool_view",
    "revoke_tool_permission",
    "set_source_permission",
    "upsert_tool_permission",
    "validate_tool_permission",
]
