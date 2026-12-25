"""Persistence and fencing for user memories and durable extraction jobs."""

import re
from datetime import timedelta

from sqlalchemy import and_, case, delete, func, or_, select, update
from sqlalchemy.exc import IntegrityError

from app.domain.agents.models import (
    Agent,
    AgentApiCredential,
    AgentPublicationVersion,
    AgentRun,
)
from app.domain.memories import models as rows
from app.domain.platform.models import User, WorkspaceMembership
from app.domain.projects.models import ChatProject as ChatProjectRow
from app.domain.tools.models import ToolInvocation
from app.entities.defaults import new_id, utc_now
from app.entities.memories import MemoryJob, MemoryPreferences, UserInterest, UserMemory
from app.entities.projects import ChatProject
from app.infra.db import mapping


async def get_preferences(db, workspace_id, user_id, *, lock=False):
    if user_id is None:
        return None
    statement = select(rows.MemoryPreferences).where(
        rows.MemoryPreferences.workspace_id == workspace_id,
        rows.MemoryPreferences.user_id == user_id,
    )
    if lock:
        statement = statement.with_for_update()
    row = await db.scalar(statement.execution_options(populate_existing=True))
    return mapping.to_entity(MemoryPreferences, row) if row else None


async def save_preferences(db, value):
    await mapping.save(db, rows.MemoryPreferences, value)
    return value


async def get_or_create_preferences(db, workspace_id, user_id, *, lock=False):
    profile = await get_preferences(db, workspace_id, user_id, lock=lock)
    if profile is not None:
        return profile
    profile = MemoryPreferences(workspace_id=workspace_id, user_id=user_id)
    try:
        async with db.begin_nested():
            await save_preferences(db, profile)
            await db.flush()
    except IntegrityError:
        pass
    return await get_preferences(db, workspace_id, user_id, lock=lock)


async def get_api_preferences(
    db, workspace_id, agent_id, credential_id, subject_hash, *, lock=False, create=False
):
    # Lock the credential first, like revocation. Serialize profile creation for
    # the same key and prevent an in-flight write from outliving a revoked key.
    key = select(AgentApiCredential.id).where(
        AgentApiCredential.workspace_id == workspace_id,
        AgentApiCredential.agent_id == agent_id,
        AgentApiCredential.id == credential_id,
        AgentApiCredential.revoked_at.is_(None),
    )
    if lock or create:
        key = key.with_for_update(read=not create)
    if await db.scalar(key) is None:
        return None
    statement = select(rows.MemoryPreferences).where(
        rows.MemoryPreferences.workspace_id == workspace_id,
        rows.MemoryPreferences.credential_id == credential_id,
        rows.MemoryPreferences.subject_hash == subject_hash,
        rows.MemoryPreferences.user_id.is_(None),
    )
    if lock or create:
        statement = statement.with_for_update()
    row = await db.scalar(statement.execution_options(populate_existing=True))
    if row is not None:
        return mapping.to_entity(MemoryPreferences, row)
    if create:
        return await save_preferences(
            db,
            MemoryPreferences(
                workspace_id=workspace_id,
                credential_id=credential_id,
                subject_hash=subject_hash,
                automatic=False,
            ),
        )
    return None


async def delete_api_profiles(db, credential_id, *, profile_id=None):
    statement = delete(rows.MemoryPreferences).where(
        rows.MemoryPreferences.credential_id == credential_id,
        rows.MemoryPreferences.user_id.is_(None),
    )
    if profile_id is not None:
        statement = statement.where(rows.MemoryPreferences.id == profile_id)
    # Dependent memories and leased extraction jobs are ON DELETE CASCADE.
    await db.execute(statement)


async def list_memories(db, profile_id):
    result = await db.scalars(
        select(rows.UserMemory)
        .where(rows.UserMemory.profile_id == profile_id)
        .order_by(rows.UserMemory.updated_at.desc(), rows.UserMemory.id)
    )
    return [mapping.to_entity(UserMemory, row) for row in result]


async def memory_agent_names(db, workspace_id, agent_ids, user_id) -> dict[str, str]:
    """A reader may see only the current publication, never a private draft."""
    if not agent_ids:
        return {}
    version = AgentPublicationVersion
    published = and_(
        Agent.status == "active",
        Agent.published.is_(True),
        Agent.publication_scope == "workspace",
        User.is_active.is_(True),
        or_(User.is_global_admin.is_(True), WorkspaceMembership.id.is_not(None)),
    )
    name = case(
        (Agent.created_by_user_id == user_id, Agent.name),
        (published, version.configuration_snapshot["name"].as_string()),
    )
    result = await db.execute(
        select(Agent.id, name)
        .select_from(Agent)
        .outerjoin(
            version,
            and_(
                version.id == Agent.current_published_version_id,
                version.agent_id == Agent.id,
                version.workspace_id == Agent.workspace_id,
            ),
        )
        .outerjoin(User, User.id == version.published_by_user_id)
        .outerjoin(
            WorkspaceMembership,
            and_(
                WorkspaceMembership.workspace_id == Agent.workspace_id,
                WorkspaceMembership.user_id == User.id,
            ),
        )
        .where(
            Agent.workspace_id == workspace_id,
            Agent.app_type == "agent",
            Agent.id.in_(agent_ids),
        )
    )
    return {agent_id: label for agent_id, label in result if label}


async def list_memory_tool_outcomes(db, workspace_id, run_id) -> list[dict]:
    """Read only recent tool kinds and outcomes, never arguments or output."""
    policy = ToolInvocation.policy_snapshot
    kind = func.coalesce(
        policy["internal_tool"]["tool_kind"].as_string(),
        policy["tool_snapshot"]["kind"].as_string(),
    )
    # A successful shell invocation can still have a nonzero command exit.
    pattern = r"^Command exited with status (-?[0-9]{1,3})\.$"
    summary = ToolInvocation.result_summary
    result = await db.execute(
        select(
            kind,
            ToolInvocation.status,
            case((summary.regexp_match(pattern), summary)),
        )
        .where(
            ToolInvocation.workspace_id == workspace_id,
            ToolInvocation.run_id == run_id,
            ToolInvocation.origin == "agent",
            ToolInvocation.status.in_(("succeeded", "failed")),
        )
        .order_by(ToolInvocation.created_at.desc(), ToolInvocation.id.desc())
        .limit(12)
    )
    outcomes = []
    for tool_kind, status, command_summary in reversed(result.all()):
        if tool_kind not in {
            "knowledge",
            "builtin",
            "mcp",
            "integration",
            "python",
            "bash",
        }:
            tool_kind = "unknown"
        outcome = {"kind": tool_kind, "status": status}
        if tool_kind in {"builtin", "bash"} and command_summary:
            if match := re.fullmatch(pattern, command_summary):
                outcome.update(kind="bash", exit_code=int(match[1]))
        outcomes.append(outcome)
    return outcomes


async def list_projects(db, workspace_id, owner_id):
    result = await db.scalars(
        select(ChatProjectRow)
        .where(
            ChatProjectRow.workspace_id == workspace_id,
            ChatProjectRow.owner_user_id == owner_id,
            ChatProjectRow.dissolved_at.is_(None),
        )
        .order_by(ChatProjectRow.updated_at.desc(), ChatProjectRow.id)
    )
    return [mapping.to_entity(ChatProject, row) for row in result]


async def save_memory(db, value):
    await mapping.save(db, rows.UserMemory, value)
    return value


async def delete_memory(db, profile_id, memory_id=None):
    statement = delete(rows.UserMemory).where(rows.UserMemory.profile_id == profile_id)
    if memory_id is not None:
        statement = statement.where(rows.UserMemory.id == memory_id)
    return (await db.execute(statement)).rowcount


async def get_interest_job(db, profile, run_id, *, public_agent_id=None):
    job = rows.MemoryJob
    statement = (
        select(job)
        .join(AgentRun, AgentRun.id == job.run_id)
        .where(
            job.profile_id == profile.id,
            job.run_id == run_id,
            AgentRun.workspace_id == profile.workspace_id,
            AgentRun.consumer_id == profile.user_id,
            AgentRun.access_source.in_(("console", "public")),
        )
    )
    if public_agent_id is not None:
        statement = statement.where(
            AgentRun.agent_id == public_agent_id, AgentRun.access_source == "public"
        )
    result = await db.scalar(statement)
    return mapping.to_entity(MemoryJob, result) if result else None


async def list_interests(
    db, profile_id, *, include_observations=False, pending_run=None
):
    row = rows.UserInterest
    statement = select(row).where(row.profile_id == profile_id)
    if pending_run is not None:
        statement = statement.where(
            row.status == "pending", row.source_run_id == pending_run
        )
    elif not include_observations:
        statement = statement.where(row.status != "observed")
    result = await db.scalars(statement.order_by(row.updated_at.desc(), row.id))
    return [mapping.to_entity(UserInterest, item) for item in result]


async def save_interest(db, value):
    await mapping.save(db, rows.UserInterest, value)


async def delete_interest(db, profile_id, interest_id=None):
    row = rows.UserInterest
    statement = delete(row).where(row.profile_id == profile_id)
    if interest_id is not None:
        statement = statement.where(row.id == interest_id, row.status != "observed")
    return (await db.execute(statement)).rowcount


async def delete_observations(db, profile_id, *, older_than=None, topic_key=None):
    row = rows.UserInterest
    statement = delete(row).where(
        row.profile_id == profile_id, row.status == "observed"
    )
    if older_than is not None:
        statement = statement.where(row.updated_at < older_than)
    if topic_key is not None:
        statement = statement.where(row.topic_key == topic_key)
    await db.execute(statement)


async def delete_user_data(db, user_id):
    profiles = select(rows.MemoryPreferences.id).where(
        rows.MemoryPreferences.user_id == user_id
    )
    await db.execute(
        delete(rows.MemoryJob).where(rows.MemoryJob.profile_id.in_(profiles))
    )
    await db.execute(
        delete(rows.UserMemory).where(rows.UserMemory.profile_id.in_(profiles))
    )
    await db.execute(
        delete(rows.UserInterest).where(rows.UserInterest.profile_id.in_(profiles))
    )
    await db.execute(
        delete(rows.MemoryPreferences).where(rows.MemoryPreferences.user_id == user_id)
    )


async def delete_application_data(db, agent_id):
    run_ids = select(AgentRun.id).where(AgentRun.agent_id == agent_id)
    project_ids = select(ChatProjectRow.id).where(ChatProjectRow.agent_id == agent_id)
    scope = or_(
        rows.UserMemory.agent_id == agent_id,
        rows.UserMemory.project_id.in_(project_ids),
    )
    affected_profiles = select(rows.UserMemory.profile_id).where(scope)
    await db.execute(delete(rows.MemoryJob).where(rows.MemoryJob.run_id.in_(run_ids)))
    await db.execute(
        update(rows.MemoryPreferences)
        .where(rows.MemoryPreferences.id.in_(affected_profiles))
        .values(epoch=rows.MemoryPreferences.epoch + 1)
    )
    await db.execute(delete(rows.UserMemory).where(scope))


async def queue_job(db, profile_id, run_id, epoch):
    if await db.scalar(
        select(rows.MemoryJob.id).where(rows.MemoryJob.run_id == run_id)
    ):
        return
    await mapping.save(
        db, rows.MemoryJob, MemoryJob(profile_id=profile_id, run_id=run_id, epoch=epoch)
    )


async def due_jobs(db):
    return list(
        await db.scalars(
            select(rows.MemoryJob.id)
            .where(
                rows.MemoryJob.status != "done",
                rows.MemoryJob.available_at <= utc_now(),
                rows.MemoryJob.attempts < 3,
            )
            .limit(50)
        )
    )


async def claim_job(db, job_id):
    token = new_id()
    result = await db.execute(
        update(rows.MemoryJob)
        .where(
            rows.MemoryJob.id == job_id,
            rows.MemoryJob.status != "done",
            rows.MemoryJob.available_at <= utc_now(),
            rows.MemoryJob.attempts < 3,
        )
        .values(
            status="running",
            lease_token=token,
            attempts=rows.MemoryJob.attempts + 1,
            available_at=utc_now() + timedelta(seconds=120),
        )
    )
    if not result.rowcount:
        return None
    row = await db.get(rows.MemoryJob, job_id, populate_existing=True)
    return mapping.to_entity(MemoryJob, row)


async def finish_job(db, job, *, retry=False):
    await db.execute(
        update(rows.MemoryJob)
        .where(
            rows.MemoryJob.id == job.id, rows.MemoryJob.lease_token == job.lease_token
        )
        .values(
            status="pending" if retry and job.attempts < 3 else "done",
            lease_token=None,
            available_at=utc_now() + timedelta(seconds=60),
        )
    )


async def owns_job(db, job):
    return (
        await db.scalar(
            select(rows.MemoryJob.id)
            .where(
                rows.MemoryJob.id == job.id,
                rows.MemoryJob.lease_token == job.lease_token,
                rows.MemoryJob.status == "running",
                rows.MemoryJob.available_at > utc_now(),
            )
            .with_for_update()
        )
        is not None
    )
