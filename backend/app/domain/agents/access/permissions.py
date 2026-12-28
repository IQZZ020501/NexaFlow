"""Agent access permission rules."""

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agents.access.publications import PRIVATE_PUBLICATION_SCHEMA_VERSION
from app.domain.audit.services import record_audit_log
from app.domain.tools.runtime import is_mailbox_tool
from app.entities.agents import Agent, AgentPublicationVersion
from app.entities.identity.user import User
from app.entities.runs import AgentRun
from app.entities.tools import ToolSnapshot
from app.entities.workspaces.resource_permissions import ResourcePermission
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.workspaces import (
    resource_permissions as permission_repository,
)
from app.schemas.agents.contracts import AgentPermissionResponse
from app.schemas.identity.contracts import user_to_response

AGENT_RESOURCE_TYPE = "agent"
AGENT_VIEW_PERMISSION = "view"


def validate_agent_permission(permission: str) -> None:
    if permission != AGENT_VIEW_PERMISSION:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Invalid Agent permission.",
        )


def effective_agent_permission(
    agent: Agent,
    actor: User,
    grant: ResourcePermission | None = None,
) -> str:
    """Owner or explicit grant only; workspace roles no longer widen access."""
    if agent.created_by_user_id == actor.id:
        return "edit"
    if grant is not None and grant.permission == AGENT_VIEW_PERMISSION:
        return AGENT_VIEW_PERMISSION
    return "none"


def can_edit_agent(agent: Agent, actor: User) -> bool:
    return effective_agent_permission(agent, actor) == "edit"


def require_agent_edit(agent: Agent, actor: User) -> None:
    if can_edit_agent(agent, actor):
        return
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Agent owner required.")


def can_run_private_publication(
    agent: Agent,
    version: AgentPublicationVersion,
    *,
    access_source: str,
    execution_user_id: str,
    consumer_id: str | None,
) -> bool:
    """Only an owner's schedule may pin an older private version."""
    return (
        agent.publication_scope == "private"
        and agent.published
        and bool(agent.current_published_version_id)
        and agent.status == "active"
        and agent.app_type == "agent"
        and version.agent_id == agent.id
        and version.workspace_id == agent.workspace_id
        and version.schema_version == PRIVATE_PUBLICATION_SCHEMA_VERSION
        and version.resource_snapshot.get("publication_scope") == "private"
        and bool(consumer_id)
        and consumer_id == execution_user_id == agent.created_by_user_id
        and consumer_id == agent.published_by_user_id == version.published_by_user_id
        and (
            access_source == "automation"
            or (access_source == "public" and version.id == agent.current_published_version_id)
        )
    )


async def private_run_allowed(db: AsyncSession, run: AgentRun) -> bool:
    """Check the frozen version and live owner before resuming or using mail."""
    if (
        run.depth
        or run.parent_run_id
        or run.root_run_id != run.id
        or run.configuration_source != "published"
        or not run.agent_publication_version_id
        or run.application_snapshot.get("resources", {}).get("publication_scope") != "private"
        or run.requested_by_user_id
        != (run.consumer_id if run.access_source == "automation" else None)
    ):
        return False
    agent = await agent_repository.get_agent_by_id(db, run.agent_id)
    if agent is None or agent.workspace_id != run.workspace_id:
        return False
    version = await agent_repository.get_agent_publication_version(
        db, run.workspace_id, run.agent_publication_version_id, include_private=True
    )
    return (
        version is not None
        and version.configuration_hash == run.application_snapshot_hash
        and version.resource_snapshot == run.application_snapshot["resources"]
        and can_run_private_publication(
            agent,
            version,
            access_source=run.access_source,
            execution_user_id=run.execution_user_id,
            consumer_id=run.consumer_id,
        )
    )


def require_mailbox_access(
    tools: list[ToolSnapshot],
    *,
    access_source: str,
    execution_user_id: str,
    consumer_id: str | None,
    authorized_by_parent: bool = False,
    private_publication: bool = False,
) -> None:
    """Only a caller's own inbox may be attached to a top-level Agent Run."""
    for tool in tools:
        if is_mailbox_tool(tool) and (
            authorized_by_parent
            or access_source not in {"console", "public", "automation"}
            or not consumer_id
            or consumer_id != tool.bound_by_user_id
            or (
                (access_source == "console" or private_publication)
                and consumer_id != execution_user_id
            )
        ):
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, "Mailbox access requires the account owner."
            )


def require_agent_ops(
    agent: Agent,
    actor: User,
    workspace_role: str | None,
) -> None:
    """Run telemetry stays available to the owner and workspace operators."""
    if (
        agent.created_by_user_id == actor.id
        or actor.is_global_admin
        or workspace_role == "admin"
    ):
        return
    raise HTTPException(
        status.HTTP_403_FORBIDDEN,
        "Agent owner or workspace admin required.",
    )


async def get_agent_grant(
    db: AsyncSession,
    agent: Agent,
    user_id: str,
) -> ResourcePermission | None:
    return await permission_repository.get_user_grant(
        db,
        agent.workspace_id,
        AGENT_RESOURCE_TYPE,
        agent.id,
        user_id,
    )


async def require_agent_view(
    db: AsyncSession,
    agent: Agent,
    actor: User,
) -> str:
    if can_edit_agent(agent, actor):
        return "edit"
    permission = effective_agent_permission(
        agent,
        actor,
        await get_agent_grant(db, agent, actor.id),
    )
    if permission == AGENT_VIEW_PERMISSION:
        return permission
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Agent access denied.")


async def list_agent_permissions(
    db: AsyncSession,
    agent: Agent,
    limit: int | None = None,
    offset: int = 0,
) -> list[AgentPermissionResponse]:
    rows = await permission_repository.list_resource_permission_rows(
        db,
        agent.workspace_id,
        AGENT_RESOURCE_TYPE,
        agent.id,
        limit,
        offset,
    )
    return [
        AgentPermissionResponse(
            user=user_to_response(user, [], []),
            permission=AGENT_VIEW_PERMISSION,
        )
        for _permission, user in rows
    ]


async def upsert_agent_permission(
    db: AsyncSession,
    agent: Agent,
    target_user_id: str,
    permission: str,
    actor: User,
) -> AgentPermissionResponse:
    validate_agent_permission(permission)
    target = await permission_repository.get_active_workspace_member(
        db,
        agent.workspace_id,
        target_user_id,
    )
    if target is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace member not found.")

    resource_permission = await get_agent_grant(db, agent, target_user_id)
    if resource_permission is None:
        resource_permission = ResourcePermission(
            workspace_id=agent.workspace_id,
            resource_type=AGENT_RESOURCE_TYPE,
            resource_id=agent.id,
            user_id=target_user_id,
            permission=AGENT_VIEW_PERMISSION,
            created_by_user_id=actor.id,
        )
        await permission_repository.create_resource_permission(db, resource_permission)
    else:
        resource_permission.permission = AGENT_VIEW_PERMISSION
        await permission_repository.save_resource_permission(db, resource_permission)

    record_audit_log(
        db,
        actor,
        "resource_permission.grant",
        AGENT_RESOURCE_TYPE,
        agent.id,
        agent.name,
        {"user_id": target_user_id, "permission": AGENT_VIEW_PERMISSION},
        workspace_id=agent.workspace_id,
    )
    await db.commit()
    return AgentPermissionResponse(
        user=user_to_response(target, [], []),
        permission=AGENT_VIEW_PERMISSION,
    )


async def revoke_agent_permission(
    db: AsyncSession,
    agent: Agent,
    target_user_id: str,
    actor: User,
) -> None:
    deleted_count = await permission_repository.delete_resource_permission(
        db,
        agent.workspace_id,
        AGENT_RESOURCE_TYPE,
        agent.id,
        target_user_id,
    )
    if deleted_count == 0:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Resource permission not found.")

    record_audit_log(
        db,
        actor,
        "resource_permission.revoke",
        AGENT_RESOURCE_TYPE,
        agent.id,
        agent.name,
        {"user_id": target_user_id},
        workspace_id=agent.workspace_id,
    )
    await db.commit()
