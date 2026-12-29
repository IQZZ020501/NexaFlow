import logging
from dataclasses import dataclass

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.infra.config.settings import Settings
from app.infra.observability.logger import get_logger, log_event

logger = get_logger(__name__)

from app.application.identity.service import create_user
from app.application.knowledge.documents.service import (
    enqueue_knowledge_storage_cleanup,
)
from app.domain.agents.appearance import retire_agent_avatars
from app.domain.audit.services import record_audit_log
from app.domain.knowledge.service import delete_workspace_knowledge_bases
from app.domain.teams.services import ensure_member_is_not_last_team_admin
from app.domain.tools.catalog.service import (
    ensure_workspace_system_catalog,
    tombstone_workspace_mcp_catalog,
)
from app.domain.tools.mcp.oauth import queue_disconnect
from app.domain.uploads.service import (
    queue_upload_cleanups,
    run_upload_storage_cleanup,
)
from app.entities.defaults import new_id
from app.entities.identity.user import User
from app.entities.workspaces.models import (
    WORKSPACE_MEMBER_ROLES,
    Workspace,
    WorkspaceMembership,
)
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.models import registry as model_registry
from app.infra.db.repositories.tools import mcp as mcp_repository
from app.infra.db.repositories.workspaces import repository as workspace_repository
from app.infra.db.repositories.workspaces import (
    resource_permissions as permission_repository,
)
from app.infra.observability.errors import log_error
from app.infra.runtime.validation import normalize_name
from app.schemas.identity.contracts import (
    UserCreateRequest,
    UserPasswordResetResponse,
    UserTeamResponse,
    user_to_response,
)
from app.schemas.workspaces.contracts import (
    WorkspaceCreateRequest,
    WorkspaceCreateResponse,
    WorkspaceMemberPermissionQuery,
    WorkspaceMemberResponse,
    WorkspaceResponse,
    WorkspaceUpdateRequest,
    WorkspaceUserCreateRequest,
)

ACTIVE_STATUS = "active"
ARCHIVED_STATUS = "archived"
WORKSPACE_STATUSES = {ACTIVE_STATUS, ARCHIVED_STATUS}


@dataclass(frozen=True)
class WorkspaceContext:
    workspace: Workspace
    user: User
    membership_role: str | None


async def build_workspace_context(
    db: AsyncSession,
    user: User,
    workspace_id: str,
) -> WorkspaceContext:
    workspace = await workspace_repository.get_workspace_by_id(db, workspace_id)
    if workspace is None:
        log_event(
            logger,
            logging.WARNING,
            "Workspace context failed.",
            reason="not_found",
            user_id=user.id,
            workspace_id=workspace_id,
        )
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found.")
    if workspace.status != ACTIVE_STATUS:
        log_event(
            logger,
            logging.WARNING,
            "Workspace context failed.",
            reason="inactive",
            user_id=user.id,
            workspace_id=workspace_id,
        )
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Workspace is not active.")

    membership = await workspace_repository.get_workspace_membership(db, workspace_id, user.id)
    if membership is None:
        if user.is_global_admin:
            return WorkspaceContext(
                workspace=workspace,
                user=user,
                membership_role="admin",
            )
        log_event(
            logger,
            logging.WARNING,
            "Workspace access denied.",
            user_id=user.id,
            workspace_id=workspace_id,
        )
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found.")

    return WorkspaceContext(
        workspace=workspace,
        user=user,
        # Platform administrators keep workspace-admin authority even when they
        # also hold a plain member row; otherwise a workspace admin could demote
        # them by adding a member membership and lock them out of the workspace.
        membership_role="admin" if user.is_global_admin else membership.role,
    )


def workspace_to_response(workspace: Workspace) -> WorkspaceResponse:
    return WorkspaceResponse(
        id=workspace.id,
        name=workspace.name,
        description=workspace.description,
        status=workspace.status,
        is_default=workspace.is_default,
    )


def workspace_member_to_response(
    membership: WorkspaceMembership,
    user: User,
    teams: list[UserTeamResponse] | None = None,
) -> WorkspaceMemberResponse:
    return WorkspaceMemberResponse(
        user=user_to_response(user, teams=teams),
        role=membership.role,
    )


def validate_workspace_member_role(role: str) -> None:
    if role not in WORKSPACE_MEMBER_ROLES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid workspace role.")


def require_global_admin_for_workspace_admin(actor: User) -> None:
    if not actor.is_global_admin:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Global admin required to manage workspace admins.",
        )


async def count_workspace_admins(db: AsyncSession, workspace_id: str) -> int:
    return await workspace_repository.count_workspace_admins(db, workspace_id)


async def ensure_not_last_workspace_admin(
    db: AsyncSession,
    membership: WorkspaceMembership,
    *,
    user_is_active: bool = True,
) -> None:
    if membership.role != "admin" or not user_is_active:
        return
    if await count_workspace_admins(db, membership.workspace_id) <= 1:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Workspace must keep at least one admin.",
        )


async def list_workspaces(
    db: AsyncSession,
    user: User,
    limit: int | None = None,
    offset: int = 0,
) -> list[WorkspaceResponse]:
    if user.is_global_admin:
        workspaces = await workspace_repository.list_all_workspaces(db, limit, offset)
    else:
        workspaces = await workspace_repository.list_workspaces_for_user(
            db,
            user.id,
            limit,
            offset,
        )
    return [workspace_to_response(item) for item in workspaces]


async def get_workspace_for_user(db: AsyncSession, workspace_id: str, user: User) -> Workspace:
    workspace = await workspace_repository.get_workspace_by_id(db, workspace_id)
    if workspace is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found.")
    if user.is_global_admin:
        return workspace

    membership = await workspace_repository.get_workspace_membership(db, workspace_id, user.id)
    if membership is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found.")
    return workspace


async def create_workspace(
    db: AsyncSession,
    payload: WorkspaceCreateRequest,
    actor: User,
) -> WorkspaceCreateResponse:
    admin = await user_repository.get_user_by_id(db, payload.admin_user_id)
    if admin is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found.")
    if not admin.is_active:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Workspace admin must be active.",
        )

    workspace_name = normalize_name(payload.name)
    workspace_description = payload.description.strip()
    workspace_slug = new_id()

    workspace = Workspace(
        name=workspace_name,
        description=workspace_description,
        slug=workspace_slug,
        status=ACTIVE_STATUS,
    )

    try:
        workspace = await workspace_repository.create_workspace(db, workspace)
        await workspace_repository.create_workspace_membership(
            db,
            WorkspaceMembership(
                workspace_id=workspace.id,
                user_id=admin.id,
                role="admin",
            ),
        )
        await ensure_workspace_system_catalog(db, workspace.id)
        record_audit_log(
            db,
            actor,
            "workspace.create",
            "workspace",
            workspace.id,
            workspace.name,
            {
                "description": workspace.description,
                "admin_user_id": admin.id,
            },
            workspace_id=workspace.id,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Workspace already exists.") from exc

    workspace = await workspace_repository.refresh_workspace(db, workspace)
    return WorkspaceCreateResponse(
        workspace=workspace_to_response(workspace),
        admin_user=user_to_response(admin),
    )


async def update_workspace(
    db: AsyncSession,
    workspace: Workspace,
    payload: WorkspaceUpdateRequest,
    actor: User,
) -> WorkspaceResponse:
    workspace = await workspace_repository.lock_workspace(db, workspace.id)
    if workspace is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found.")
    details = payload.model_dump(exclude_none=True)
    if payload.name is not None:
        workspace.name = normalize_name(payload.name)
    if payload.description is not None:
        workspace.description = payload.description.strip()
    if payload.status is not None:
        if payload.status not in WORKSPACE_STATUSES:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid workspace status.")
        workspace.status = payload.status

    action = "workspace.update"
    if set(details) == {"status"} and payload.status == ARCHIVED_STATUS:
        action = "workspace.archive"
    elif set(details) == {"status"} and payload.status == ACTIVE_STATUS:
        action = "workspace.restore"
    record_audit_log(
        db,
        actor,
        action,
        "workspace",
        workspace.id,
        workspace.name,
        details,
        workspace_id=workspace.id,
    )

    try:
        workspace = await workspace_repository.save_workspace(db, workspace)
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Workspace already exists.") from exc

    workspace = await workspace_repository.refresh_workspace(db, workspace)
    return workspace_to_response(workspace)


async def list_member_resource_permissions(
    db: AsyncSession,
    workspace_id: str,
    actor_id: str,
    user_id: str,
    query: WorkspaceMemberPermissionQuery,
) -> dict[str, str | None]:
    if await permission_repository.get_active_workspace_member(db, workspace_id, user_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace member not found.")
    return await permission_repository.list_owned_resource_grants(
        db, workspace_id, actor_id, user_id, query.resource_type, query.resource_ids
    )


async def list_workspace_members(
    db: AsyncSession,
    workspace: Workspace,
    limit: int | None = None,
    offset: int = 0,
) -> list[WorkspaceMemberResponse]:
    rows = await workspace_repository.list_workspace_member_rows(
        db,
        workspace.id,
        limit,
        offset,
    )
    user_ids = [user.id for _, user in rows]
    teams_by_user: dict[str, list[UserTeamResponse]] = {}
    if user_ids:
        for team_membership, team in await user_repository.list_team_scope_rows(db, user_ids):
            if team.workspace_id != workspace.id:
                continue
            teams_by_user.setdefault(team_membership.user_id, []).append(
                UserTeamResponse(
                    id=team.id,
                    workspace_id=team.workspace_id,
                    name=team.name,
                    is_default=team.is_default,
                    role=team_membership.role,
                )
            )
    return [
        workspace_member_to_response(membership, user, teams_by_user.get(user.id, []))
        for membership, user in rows
    ]


async def get_workspace_member(
    db: AsyncSession,
    workspace: Workspace,
    user_id: str,
) -> tuple[WorkspaceMembership, User]:
    row = await workspace_repository.get_workspace_member_row(db, workspace.id, user_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace member not found.")
    membership, user = row
    return membership, user


async def add_workspace_member(
    db: AsyncSession,
    workspace: Workspace,
    user_id: str,
    role: str,
    actor: User,
) -> WorkspaceMemberResponse:
    validate_workspace_member_role(role)
    if role == "admin":
        require_global_admin_for_workspace_admin(actor)
    user = await user_repository.get_user_by_id(db, user_id)
    if user is None or not user.is_active:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found.")

    membership = WorkspaceMembership(
        workspace_id=workspace.id,
        user_id=user.id,
        role=role,
    )
    record_audit_log(
        db,
        actor,
        "workspace.member.add",
        "workspace_member",
        user.id,
        user.name,
        {"role": role},
        workspace_id=workspace.id,
    )
    try:
        membership = await workspace_repository.create_workspace_membership(
            db,
            membership,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Workspace member already exists.",
        ) from exc

    return workspace_member_to_response(membership, user)


async def create_workspace_user(
    db: AsyncSession,
    workspace: Workspace,
    payload: WorkspaceUserCreateRequest,
    actor: User,
) -> UserPasswordResetResponse:
    return await create_user(
        db,
        UserCreateRequest(
            username=payload.username,
            email=payload.email,
            name=payload.name,
            is_global_admin=False,
            workspace_id=workspace.id,
            team_ids=[],
        ),
        actor,
    )


async def update_workspace_member_role(
    db: AsyncSession,
    workspace: Workspace,
    user_id: str,
    role: str,
    actor: User,
) -> WorkspaceMemberResponse:
    validate_workspace_member_role(role)
    await workspace_repository.lock_workspace(db, workspace.id)
    membership, user = await get_workspace_member(db, workspace, user_id)
    if role == "admin" or membership.role == "admin":
        require_global_admin_for_workspace_admin(actor)
    if role != "admin":
        await ensure_not_last_workspace_admin(
            db, membership, user_is_active=user.is_active
        )
    previous_role = membership.role
    membership.role = role
    membership = await workspace_repository.save_workspace_membership(db, membership)
    record_audit_log(
        db,
        actor,
        "workspace.member.update",
        "workspace_member",
        user.id,
        user.name,
        {"previous_role": previous_role, "role": role},
        workspace_id=workspace.id,
    )
    await db.commit()
    membership = await workspace_repository.refresh_workspace_membership(db, membership)
    return workspace_member_to_response(membership, user)


async def remove_workspace_member(
    db: AsyncSession,
    workspace: Workspace,
    user_id: str,
    actor: User,
) -> None:
    await workspace_repository.lock_workspace(db, workspace.id)
    membership, user = await get_workspace_member(db, workspace, user_id)
    if membership.role == "admin":
        require_global_admin_for_workspace_admin(actor)
    await ensure_not_last_workspace_admin(db, membership, user_is_active=user.is_active)
    await ensure_member_is_not_last_team_admin(
        db, workspace.id, user.id, user_is_active=user.is_active
    )
    record_audit_log(
        db,
        actor,
        "workspace.member.remove",
        "workspace_member",
        user.id,
        user.name,
        {"role": membership.role},
        workspace_id=workspace.id,
    )
    await workspace_repository.delete_workspace_member_graph(db, workspace.id, user.id)
    await db.commit()


async def delete_workspace_permanently(
    db: AsyncSession,
    workspace: Workspace,
    actor: User,
    settings: Settings,
) -> None:
    workspace = await workspace_repository.lock_workspace(db, workspace.id)
    if workspace is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found.")

    cleanup_ids = await delete_workspace_knowledge_bases(
        db,
        workspace.id,
    )
    upload_cleanup_ids = await queue_upload_cleanups(
        db,
        workspace_id=workspace.id,
    )
    record_audit_log(
        db,
        actor,
        "workspace.delete",
        "workspace",
        workspace.id,
        workspace.name,
        {
            "description": workspace.description,
            "knowledge_base_count": len(cleanup_ids),
        },
        workspace_id=workspace.id,
    )
    await retire_agent_avatars(db, workspace.id)
    await agent_repository.delete_workspace_agent_graph(db, workspace.id)
    await tombstone_workspace_mcp_catalog(db, workspace.id)
    for server in await mcp_repository.list_mcp_servers(db, workspace.id):
        await queue_disconnect(db, server.id)
    await mcp_repository.delete_workspace_mcp_servers(db, workspace.id)
    await model_registry.delete_registered_models_in_workspace(db, workspace.id)
    await workspace_repository.delete_workspace_graph(db, workspace.id)
    await db.commit()
    for cleanup_id in cleanup_ids:
        await enqueue_knowledge_storage_cleanup(cleanup_id, settings)
    await enqueue_upload_storage_cleanups(upload_cleanup_ids, settings)


async def enqueue_upload_storage_cleanups(
    cleanup_ids: list[str],
    settings: Settings,
) -> None:
    """Publish upload storage cleanups by stable name; eager runs them inline."""
    eager = settings.celery_task_always_eager
    for cleanup_id in cleanup_ids:
        if eager:
            try:
                await run_upload_storage_cleanup(cleanup_id, settings)
            except Exception as exc:
                log_error(
                    logger,
                    "Upload storage cleanup deferred after eager failure.",
                    exc,
                    cleanup_id=cleanup_id,
                )
            continue
        from app.infra.queue.celery import publish_task

        try:
            await publish_task(
                "app.storage.cleanup",
                ("upload", cleanup_id),
                settings=settings,
            )
        except Exception as exc:
            log_error(
                logger,
                "Upload storage cleanup dispatch deferred.",
                exc,
                cleanup_id=cleanup_id,
            )


__all__ = [
    "WorkspaceContext",
    "add_workspace_member",
    "build_workspace_context",
    "create_workspace",
    "create_workspace_user",
    "delete_workspace_permanently",
    "get_workspace_for_user",
    "list_member_resource_permissions",
    "list_workspace_members",
    "list_workspaces",
    "remove_workspace_member",
    "update_workspace",
    "update_workspace_member_role",
    "workspace_to_response",
]
