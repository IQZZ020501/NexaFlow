from typing import Literal

from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.domain.agents.models import Agent as AgentORM
from app.domain.knowledge.models import KnowledgeBase as KnowledgeBaseORM
from app.domain.platform.models import ResourcePermission as ResourcePermissionORM
from app.domain.platform.models import User as UserORM
from app.domain.platform.models import WorkspaceMembership as WorkspaceMembershipORM
from app.entities.identity.user import User
from app.entities.workspaces.resource_permissions import ResourcePermission
from app.infra.db.mapping import save, to_entity, to_orm


def _grant_predicate(
    workspace_id: str,
    resource_type: str,
    resource_id: str | list[str],
    user_id: str,
) -> tuple[ColumnElement[bool], ...]:
    return (
        ResourcePermissionORM.workspace_id == workspace_id,
        ResourcePermissionORM.resource_type == resource_type,
        (
            ResourcePermissionORM.resource_id == resource_id
            if isinstance(resource_id, str)
            else ResourcePermissionORM.resource_id.in_(resource_id)
        ),
        ResourcePermissionORM.user_id == user_id,
    )


async def get_user_grant(
    db: AsyncSession,
    workspace_id: str,
    resource_type: str,
    resource_id: str,
    user_id: str,
) -> ResourcePermission | None:
    row = await db.scalar(
        select(ResourcePermissionORM).where(
            *_grant_predicate(
                workspace_id,
                resource_type,
                resource_id,
                user_id,
            ),
        )
    )
    return to_entity(ResourcePermission, row) if row else None


async def list_user_grants(
    db: AsyncSession,
    workspace_id: str,
    resource_type: str,
    resource_ids: list[str],
    user_id: str,
) -> dict[str, str]:
    rows = await db.execute(
        select(ResourcePermissionORM.resource_id, ResourcePermissionORM.permission)
        .where(*_grant_predicate(workspace_id, resource_type, resource_ids, user_id))
    )
    return {resource_id: permission for resource_id, permission in rows}


async def list_owned_resource_grants(
    db: AsyncSession,
    workspace_id: str,
    actor_id: str,
    user_id: str,
    resource_type: Literal["agent", "knowledge_base"],
    resource_ids: list[str],
) -> dict[str, str | None]:
    """Check ownership and read grants together, omitting deleted or transferred resources."""
    resource = AgentORM if resource_type == "agent" else KnowledgeBaseORM
    grant = ResourcePermissionORM
    rows = await db.execute(
        select(resource.id, grant.permission)
        .outerjoin(
            grant,
            (grant.workspace_id == resource.workspace_id)
            & (grant.resource_type == resource_type)
            & (grant.resource_id == resource.id)
            & (grant.user_id == user_id),
        )
        .where(
            resource.workspace_id == workspace_id,
            resource.created_by_user_id == actor_id,
            resource.id.in_(resource_ids),
        )
    )
    return {resource_id: permission for resource_id, permission in rows}


async def set_locked_resource_grants(
    db: AsyncSession,
    workspace_id: str,
    resource_type: str,
    resource_ids: list[str],
    user_id: str,
    permission: str | None,
    actor_id: str,
    previous: dict[str, str],
) -> None:
    """Apply changes after the caller locks the resources and reads their grants."""
    existing = [key for key in resource_ids if key in previous]
    if existing:
        predicate = _grant_predicate(workspace_id, resource_type, existing, user_id)
        if permission is None:
            await db.execute(delete(ResourcePermissionORM).where(*predicate))
        else:
            await db.execute(
                update(ResourcePermissionORM).where(*predicate).values(permission=permission)
            )
    if permission is not None:
        db.add_all(
            ResourcePermissionORM(
                workspace_id=workspace_id,
                resource_type=resource_type,
                resource_id=key,
                user_id=user_id,
                permission=permission,
                created_by_user_id=actor_id,
            )
            for key in resource_ids
            if key not in previous
        )


async def create_resource_permission(
    db: AsyncSession,
    entity: ResourcePermission,
) -> ResourcePermission:
    row = await save(db, ResourcePermissionORM, entity)
    return to_entity(ResourcePermission, row)


async def save_resource_permission(
    db: AsyncSession,
    entity: ResourcePermission,
) -> None:
    await save(db, ResourcePermissionORM, entity)


async def upsert_resource_permission(
    db: AsyncSession,
    entity: ResourcePermission,
) -> ResourcePermission:
    row = await db.scalar(
        select(ResourcePermissionORM).where(
            *_grant_predicate(
                entity.workspace_id,
                entity.resource_type,
                entity.resource_id,
                entity.user_id,
            ),
        )
    )
    if row is None:
        try:
            async with db.begin_nested():
                row = to_orm(ResourcePermissionORM, entity)
                db.add(row)
                await db.flush()
        except IntegrityError:
            row = await db.scalar(
                select(ResourcePermissionORM).where(
                    *_grant_predicate(
                        entity.workspace_id,
                        entity.resource_type,
                        entity.resource_id,
                        entity.user_id,
                    ),
                )
            )
            if row is None:
                raise
    if row.permission != entity.permission:
        row.permission = entity.permission
        await db.flush()
    return to_entity(ResourcePermission, row)


async def list_resource_permission_rows(
    db: AsyncSession,
    workspace_id: str,
    resource_type: str,
    resource_id: str,
    limit: int | None = None,
    offset: int = 0,
) -> list[tuple[ResourcePermission, User]]:
    result = await db.execute(
        select(ResourcePermissionORM, UserORM)
        .join(UserORM, UserORM.id == ResourcePermissionORM.user_id)
        .where(
            ResourcePermissionORM.workspace_id == workspace_id,
            ResourcePermissionORM.resource_type == resource_type,
            ResourcePermissionORM.resource_id == resource_id,
        )
        .order_by(UserORM.name, UserORM.id)
        .limit(limit)
        .offset(offset)
    )
    return [
        (
            to_entity(ResourcePermission, permission),
            to_entity(User, user),
        )
        for permission, user in result.all()
    ]


async def get_active_workspace_member(
    db: AsyncSession,
    workspace_id: str,
    user_id: str,
) -> User | None:
    row = await db.scalar(
        select(UserORM)
        .join(
            WorkspaceMembershipORM,
            WorkspaceMembershipORM.user_id == UserORM.id,
        )
        .where(
            WorkspaceMembershipORM.workspace_id == workspace_id,
            WorkspaceMembershipORM.user_id == user_id,
            UserORM.is_active.is_(True),
        )
    )
    return to_entity(User, row) if row else None


async def delete_resource_permission(
    db: AsyncSession,
    workspace_id: str,
    resource_type: str,
    resource_id: str,
    user_id: str,
) -> int:
    result = await db.execute(
        delete(ResourcePermissionORM).where(
            ResourcePermissionORM.workspace_id == workspace_id,
            ResourcePermissionORM.resource_type == resource_type,
            ResourcePermissionORM.resource_id == resource_id,
            ResourcePermissionORM.user_id == user_id,
        )
    )
    return result.rowcount


async def delete_resource_permissions(
    db: AsyncSession,
    workspace_id: str,
    resource_type: str,
    resource_id: str,
) -> None:
    await db.execute(
        delete(ResourcePermissionORM).where(
            ResourcePermissionORM.workspace_id == workspace_id,
            ResourcePermissionORM.resource_type == resource_type,
            ResourcePermissionORM.resource_id == resource_id,
        )
    )
