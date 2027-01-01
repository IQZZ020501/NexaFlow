# ruff: noqa: F401
import hashlib
import json
from dataclasses import fields, replace
from datetime import date, datetime
from typing import Any, Literal

from sqlalchemy import (
    Date,
    and_,
    case,
    delete,
    distinct,
    exists,
    func,
    literal,
    or_,
    select,
    true,
    tuple_,
    union_all,
    update,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.domain.agents.history import is_interactive_chat
from app.domain.agents.models import (
    AGENT_RUN_ACTIVE_STATUSES,
    AGENT_RUN_AWAITING_APPROVAL_STATUS,
    AGENT_RUN_AWAITING_APPROVAL_STATUSES,
    AGENT_RUN_AWAITING_CHILD_STATUS,
    AGENT_RUN_AWAITING_CHILD_STATUSES,
    AGENT_RUN_AWAITING_INPUT_STATUS,
    AGENT_RUN_AWAITING_INPUT_STATUSES,
    AGENT_RUN_CANCELLED_STATUS,
    AGENT_RUN_FAILED_STATUS,
    AGENT_RUN_LEGACY_CLAIMABLE_STATUSES,
    AGENT_RUN_QUEUED_STATUS,
    AGENT_RUN_RUNNING_STATUS,
    AGENT_RUN_RUNNING_STATUSES,
    AGENT_RUN_SUCCEEDED_STATUS,
    AGENT_RUN_UNIFIED_AWAITING_APPROVAL_STATUS,
    AGENT_RUN_UNIFIED_AWAITING_CHILD_STATUS,
    AGENT_RUN_UNIFIED_AWAITING_INPUT_STATUS,
    AGENT_RUN_UNIFIED_CLAIMABLE_STATUSES,
    AGENT_RUN_UNIFIED_QUEUED_STATUS,
    AGENT_RUN_UNIFIED_RUNNING_STATUS,
    Agent,
    AgentApiCredential,
    AgentKnowledgeBase,
    AgentPublicationVersion,
    AgentRun,
    AgentRunEvent,
    AgentRunSnapshot,
    AgentRunState,
    agent_run_storage_statuses,
)
from app.domain.artifacts.models import GeneratedArtifact
from app.domain.platform.models import ResourcePermission as ResourcePermissionORM
from app.domain.tools.models import ToolInvocation
from app.domain.workflows.models import WorkflowNodeExecution
from app.entities.agents import Agent as AgentEntity
from app.entities.agents import AgentApiCredential as AgentApiCredentialEntity
from app.entities.agents import (
    AgentConsumerConversation,
    AgentConsumerStats,
    AgentMonitoringTotals,
)
from app.entities.agents import (
    AgentPublicationVersion as AgentPublicationVersionEntity,
)
from app.entities.agents import AgentToolCall as AgentToolCallEntity
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun as AgentRunEntity
from app.entities.runs import AgentRunEvent as AgentRunEventEntity
from app.entities.tools import ToolEffect
from app.entities.tools import ToolInvocation as ToolInvocationEntity
from app.infra.db.mapping import (
    apply_to_orm,
    refresh_entity,
    save,
    to_entity,
    to_orm,
)
from app.infra.db.repositories.analytics.expressions import local_timestamp, usage_count

_INTERNAL_TOOL_LEDGER = "agent_internal_v1"








from app.infra.db.repositories.runs.events import (
    append_agent_run_event,
    append_owned_agent_run_event,
    list_agent_run_events,
)
from app.infra.db.repositories.runs.expressions import projectable_json
from app.infra.db.repositories.runs.leases import (
    cancel_agent_run_tree,
    claim_agent_run,
    fail_agent_run_waiting_for_child,
    fail_exhausted_agent_run_ids,
    fail_exhausted_agent_runs,
    list_recoverable_agent_run_ids,
    mark_agent_runs_redispatched,
    queue_agent_run,
    queue_agent_run_from_child,
    queue_agent_run_from_input,
    renew_agent_run_lease,
    requeue_owned_agent_run,
    save_agent_run_checkpoint,
)
from app.infra.db.repositories.runs.privacy import private_conversation
from app.infra.db.repositories.runs.runs import (
    _entity_values,
    _load_run_rows,
    _project_process_events,
    _run_event_projections,
    _to_agent_run_entity,
    _with_answer_ready_timestamp,
    _worker_generation,
    create_agent_run,
    finalize_agent_run,
    get_active_agent_run,
    get_agent_run_by_id,
    get_agent_run_by_request,
    get_agent_run_poll_state,
    get_agent_runs_by_ids,
    list_agent_run_sources_by_ids,
    pause_agent_run,
    pause_agent_run_for_child,
    pause_agent_run_for_input,
    refresh_agent_run,
    save_agent_run,
)


def _memory_run_query(db: AsyncSession):
    checkpoint = projectable_json(db, AgentRunState.checkpoint)
    return select(
        AgentRun.id,
        AgentRun.workspace_id,
        AgentRun.agent_id,
        AgentRun.access_source,
        AgentRun.consumer_id,
        AgentRun.execution_user_id,
        AgentRun.conversation_id,
        AgentRun.goal,
        AgentRun.attachment_context,
        AgentRun.created_at,
        AgentRunState.status,
        AgentRunState.result,
        AgentRunState.context_summary,
        checkpoint["harness"]["inputs"].label("input_history"),
        checkpoint["harness"]["questions"].label("question_history"),
    ).join(AgentRunState, AgentRunState.run_id == AgentRun.id)


def _to_memory_run_entity(row: Any) -> AgentRunEntity:
    values = dict(row)
    inputs = values.pop("input_history", None) or []
    questions = values.pop("question_history", None)
    harness = {"inputs": inputs}
    if questions:
        harness["questions"] = questions
    return AgentRunEntity(**values, checkpoint={"harness": harness})
















async def list_agents(
    db: AsyncSession,
    workspace_id: str,
    actor_id: str,
    resource_type: str,
    include_all: bool,
    limit: int | None = None,
    offset: int = 0,
) -> list[AgentEntity]:
    grant = ResourcePermissionORM
    statement = (
        select(Agent)
        .outerjoin(
            grant,
            (
                (grant.workspace_id == Agent.workspace_id)
                & (grant.resource_type == resource_type)
                & (grant.resource_id == Agent.id)
                & (grant.user_id == actor_id)
            ),
        )
        .where(Agent.workspace_id == workspace_id)
    )
    if not include_all:
        statement = statement.where(
            or_(
                Agent.created_by_user_id == actor_id,
                grant.id.is_not(None),
            )
        )
    result = await db.scalars(
        statement
        .order_by(Agent.created_at.desc(), Agent.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return [to_entity(AgentEntity, row) for row in result.all()]


async def get_agent_by_id(db: AsyncSession, agent_id: str) -> AgentEntity | None:
    row = await db.get(Agent, agent_id)
    return to_entity(AgentEntity, row) if row is not None else None


async def agent_name_exists(db: AsyncSession, workspace_id: str, name: str) -> bool:
    match = exists().where(Agent.workspace_id == workspace_id, Agent.name == name)
    return bool(await db.scalar(select(match)))


async def list_agent_names_by_ids(
    db: AsyncSession, agent_ids: list[str]
) -> dict[str, str]:
    unique_ids = list(dict.fromkeys(agent_ids))
    if not unique_ids:
        return {}
    rows = await db.execute(
        select(Agent.id, Agent.name).where(Agent.id.in_(unique_ids))
    )
    return {agent_id: name for agent_id, name in rows.all()}


async def lock_agent(db: AsyncSession, agent_id: str) -> AgentEntity | None:
    row = await db.scalar(
        select(Agent).where(Agent.id == agent_id).with_for_update()
    )
    return to_entity(AgentEntity, row) if row is not None else None


async def agent_avatar_refs(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str | None = None,
    *,
    published_only: bool = False,
) -> set[tuple[str, str, str]]:
    """Select just owner, Agent and avatar IDs, including historical private versions."""
    version = AgentPublicationVersion
    draft_key = Agent.interaction_config["appearance"]["avatar_key"].as_string()
    published_key = version.configuration_snapshot["interaction_config"]["appearance"][
        "avatar_key"
    ].as_string()
    conditions = [Agent.workspace_id == workspace_id, Agent.app_type == "agent"]
    if agent_id is not None:
        conditions.append(Agent.id == agent_id)
    published = (
        select(Agent.created_by_user_id, Agent.id, published_key)
        .join(version, version.agent_id == Agent.id)
        .where(
            *conditions,
            version.workspace_id == workspace_id,
            published_key.is_not(None),
        )
    )
    if published_only:
        query = published
    else:
        drafts = select(Agent.created_by_user_id, Agent.id, draft_key).where(
            *conditions, draft_key.is_not(None)
        )
        query = published.union(drafts)
    return {(owner, agent, key) for owner, agent, key in await db.execute(query)}


async def create_agent(db: AsyncSession, entity: AgentEntity) -> AgentEntity:
    orm = to_orm(Agent, replace(entity, embed_settings=None))
    db.add(orm)
    await db.flush()
    return to_entity(AgentEntity, orm)


async def save_agent(db: AsyncSession, entity: AgentEntity) -> AgentEntity:
    # A stale draft or publication must never restore a revoked embed policy.
    orm = await db.get(Agent, entity.id)
    if orm is None:
        return await create_agent(db, entity)
    apply_to_orm(orm, replace(entity, embed_settings=orm.embed_settings))
    await db.flush()
    return to_entity(AgentEntity, orm)


async def update_agent_embed_settings(
    db: AsyncSession, workspace_id: str, agent_id: str, settings: dict[str, Any]
) -> bool:
    result = await db.scalar(
        update(Agent)
        .where(Agent.workspace_id == workspace_id, Agent.id == agent_id)
        .values(embed_settings=settings)
        .returning(Agent.id)
    )
    return result is not None


async def refresh_agent(db: AsyncSession, entity: AgentEntity) -> AgentEntity:
    return await refresh_entity(db, Agent, AgentEntity, entity)


async def create_agent_publication_version(
    db: AsyncSession,
    entity: AgentPublicationVersionEntity,
) -> AgentPublicationVersionEntity:
    if await db.get(AgentPublicationVersion, entity.id) is not None:
        raise ValueError("Agent publication versions are immutable.")
    row = to_orm(AgentPublicationVersion, entity)
    db.add(row)
    await db.flush()
    return to_entity(AgentPublicationVersionEntity, row)


async def next_agent_publication_version_number(
    db: AsyncSession,
    agent_id: str,
) -> int:
    value = await db.scalar(
        select(func.max(AgentPublicationVersion.version_number)).where(
            AgentPublicationVersion.agent_id == agent_id
        )
    )
    return int(value or 0) + 1


async def get_agent_publication_version(
    db: AsyncSession,
    workspace_id: str,
    version_id: str,
    *,
    include_personal_mailbox: bool = False,
    include_private: bool = False,
) -> AgentPublicationVersionEntity | None:
    statement = select(AgentPublicationVersion).where(
        AgentPublicationVersion.workspace_id == workspace_id,
        AgentPublicationVersion.id == version_id,
    )
    # Only the existing, owner-checked automation may load its private snapshot.
    if not include_personal_mailbox:
        statement = statement.where(_published_version())
    if not include_private:
        statement = statement.where(_workspace_version())
    row = await db.scalar(statement)
    return (
        to_entity(AgentPublicationVersionEntity, row) if row is not None else None
    )


def _published_version():
    return AgentPublicationVersion.resource_snapshot["personal_mailbox"].as_boolean().is_not(True)


def _workspace_version():
    # Historical workspace versions have no scope marker.
    return AgentPublicationVersion.resource_snapshot["publication_scope"].as_string().is_(None)


async def list_agent_publication_versions(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    *,
    private: bool = False,
) -> list[AgentPublicationVersionEntity]:
    rows = await db.scalars(
        select(AgentPublicationVersion)
        .where(
            AgentPublicationVersion.workspace_id == workspace_id,
            AgentPublicationVersion.agent_id == agent_id,
            _published_version(),
            AgentPublicationVersion.resource_snapshot["publication_scope"].as_string() == "private"
            if private else _workspace_version(),
        )
        .order_by(AgentPublicationVersion.version_number.desc())
    )
    return [to_entity(AgentPublicationVersionEntity, row) for row in rows.all()]


async def list_agent_version_scopes(
    db: AsyncSession, workspace_id: str, version_ids: list[str]
) -> dict[str, tuple[Literal["workspace", "private"] | None, str]]:
    """Read pinned and live scopes together without loading the tool catalogs."""
    if not version_ids:
        return {}
    version = AgentPublicationVersion
    rows = await db.execute(
        select(
            version.id,
            version.resource_snapshot["personal_mailbox"].as_boolean(),
            version.resource_snapshot["publication_scope"].as_string(),
            Agent.publication_scope,
        )
        .join(Agent, Agent.id == version.agent_id)
        .where(
            version.workspace_id == workspace_id,
            Agent.workspace_id == workspace_id,
            version.id.in_(version_ids),
        )
    )
    return {
        version_id: (
            None if mailbox else "private" if scope == "private" else "workspace",
            current,
        )
        for version_id, mailbox, scope, current in rows
    }


async def list_agent_publication_version_map(
    db: AsyncSession,
    workspace_id: str,
    version_ids: list[str],
) -> dict[str, AgentPublicationVersionEntity]:
    if not version_ids:
        return {}
    rows = await db.scalars(
        select(AgentPublicationVersion).where(
            AgentPublicationVersion.workspace_id == workspace_id,
            AgentPublicationVersion.id.in_(version_ids),
            _published_version(),
        )
    )
    versions = [to_entity(AgentPublicationVersionEntity, row) for row in rows.all()]
    return {version.id: version for version in versions}


async def list_agent_api_credentials(
    db: AsyncSession,
    agent_id: str,
) -> list[AgentApiCredentialEntity]:
    rows = await db.scalars(
        select(AgentApiCredential)
        .where(AgentApiCredential.agent_id == agent_id)
        .order_by(AgentApiCredential.created_at.desc(), AgentApiCredential.id.desc())
    )
    return [to_entity(AgentApiCredentialEntity, row) for row in rows.all()]


async def get_agent_api_credential_by_id(
    db: AsyncSession,
    credential_id: str,
) -> AgentApiCredentialEntity | None:
    row = await db.get(AgentApiCredential, credential_id)
    return to_entity(AgentApiCredentialEntity, row) if row is not None else None


async def list_agent_api_credentials_by_ids(
    db: AsyncSession,
    credential_ids: list[str],
) -> list[AgentApiCredentialEntity]:
    if not credential_ids:
        return []
    rows = await db.scalars(
        select(AgentApiCredential).where(AgentApiCredential.id.in_(credential_ids))
    )
    return [to_entity(AgentApiCredentialEntity, row) for row in rows.all()]


async def get_agent_api_credential_by_hash(
    db: AsyncSession,
    token_hash: str,
) -> AgentApiCredentialEntity | None:
    row = await db.scalar(
        select(AgentApiCredential).where(
            AgentApiCredential.token_hash == token_hash,
            AgentApiCredential.revoked_at.is_(None),
        )
    )
    return to_entity(AgentApiCredentialEntity, row) if row is not None else None


async def create_agent_api_credential(
    db: AsyncSession,
    entity: AgentApiCredentialEntity,
) -> AgentApiCredentialEntity:
    orm = await save(db, AgentApiCredential, entity)
    return to_entity(AgentApiCredentialEntity, orm)


async def mark_agent_api_credential_used(
    db: AsyncSession,
    credential_id: str,
    used_at: datetime,
) -> bool:
    result = await db.execute(
        update(AgentApiCredential)
        .where(
            AgentApiCredential.id == credential_id,
            AgentApiCredential.revoked_at.is_(None),
        )
        .values(last_used_at=used_at)
    )
    return bool(result.rowcount)


async def revoke_agent_api_credential(
    db: AsyncSession,
    credential_id: str,
    revoked_at: datetime,
) -> bool:
    result = await db.scalar(
        update(AgentApiCredential)
        .where(
            AgentApiCredential.id == credential_id,
            AgentApiCredential.revoked_at.is_(None),
        )
        .values(revoked_at=revoked_at)
        .returning(AgentApiCredential.id)
    )
    if result is not None:
        from app.infra.db.repositories.memories import delete_api_profiles

        await delete_api_profiles(db, credential_id)
    return result is not None


async def rotate_agent_api_credential(
    db: AsyncSession,
    credential_id: str,
    current_token_hash: str,
    token_hash: str,
    hint: str,
) -> bool:
    result = await db.execute(
        update(AgentApiCredential)
        .where(
            AgentApiCredential.id == credential_id,
            AgentApiCredential.token_hash == current_token_hash,
            AgentApiCredential.revoked_at.is_(None),
        )
        .values(token_hash=token_hash, hint=hint)
    )
    return bool(result.rowcount)


async def list_binding_map(
    db: AsyncSession,
    agent_ids: list[str],
) -> dict[str, list[str]]:
    bindings = {agent_id: [] for agent_id in agent_ids}
    if not agent_ids:
        return bindings
    rows = await db.execute(
        select(AgentKnowledgeBase.agent_id, AgentKnowledgeBase.knowledge_base_id)
        .where(AgentKnowledgeBase.agent_id.in_(agent_ids))
        .order_by(AgentKnowledgeBase.created_at)
    )
    for agent_id, knowledge_base_id in rows.all():
        bindings[agent_id].append(knowledge_base_id)
    return bindings


async def replace_bindings(
    db: AsyncSession,
    agent: AgentEntity,
    knowledge_base_ids: list[str],
) -> None:
    await db.execute(
        delete(AgentKnowledgeBase).where(AgentKnowledgeBase.agent_id == agent.id)
    )
    db.add_all(
        [
            AgentKnowledgeBase(
                workspace_id=agent.workspace_id,
                agent_id=agent.id,
                knowledge_base_id=knowledge_base_id,
            )
            for knowledge_base_id in knowledge_base_ids
        ]
    )


async def list_agent_runs(
    db: AsyncSession,
    agent_id: str,
    access_source: str,
    consumer_id: str,
    limit: int | None = None,
    offset: int = 0,
    *,
    status: str | None = None,
    conversation_id: str | None = None,
    latest_versions_only: bool = False,
    through: AgentRunEntity | None = None,
) -> list[AgentRunEntity]:
    """
    List runs for an agent and consumer, optionally filtered by status or conversation.
    
    Parameters:
    	access_source (str): The source through which the runs were accessed.
    	consumer_id (str): The identifier of the consumer associated with the runs.
        latest_versions_only (bool): Whether to exclude failed or cancelled regenerated runs and runs with a non-failed, non-cancelled successor.
    
    Returns:
    	list[AgentRunEntity]: Runs matching the specified filters, ordered from newest to oldest.
    """
    statement = (
        _run_query()
        .where(
            AgentRun.agent_id == agent_id,
            AgentRun.parent_run_id.is_(None),
            AgentRun.access_source == access_source,
            AgentRun.consumer_id == consumer_id,
        )
        .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .limit(limit)
        .offset(offset)
    )
    if status is not None:
        statement = statement.where(
            AgentRunState.status.in_(agent_run_storage_statuses(status))
        )
    if conversation_id is not None:
        statement = statement.where(AgentRun.conversation_id == conversation_id)
    if through is not None:
        statement = statement.where(
            AgentRun.workspace_id == through.workspace_id,
            AgentRun.execution_user_id == through.execution_user_id,
            AgentRun.conversation_id == through.conversation_id,
            AgentRunSnapshot.model_id == through.model_id,
            or_(
                AgentRun.created_at < through.created_at,
                and_(AgentRun.created_at == through.created_at, AgentRun.id <= through.id),
            ),
        )
    if latest_versions_only:
        successor = aliased(AgentRun)
        successor_state = aliased(AgentRunState)
        statement = statement.where(
            (
                AgentRun.regenerated_from_run_id.is_(None)
                | AgentRunState.status.notin_(
                    (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
                )
            ),
            ~exists(
                select(successor.id)
                .join(successor_state, successor_state.run_id == successor.id)
                .where(
                    successor.regenerated_from_run_id == AgentRun.id,
                    successor_state.status.notin_(
                        (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
                    ),
                )
            )
        )
    result = await db.execute(statement)
    return await _to_agent_run_entities(db, [tuple(row) for row in result.all()])


async def count_agent_runs(
    db: AsyncSession,
    agent_id: str,
    *,
    access_source: str | None = None,
    consumer_id: str | None = None,
    conversation_id: str | None = None,
    latest_versions_only: bool = False,
) -> int:
    """
    Count runs belonging to an agent, with optional access, consumer, conversation, and version filters.
    
    Parameters:
        latest_versions_only (bool): Whether to count only runs without a non-failed, non-cancelled regenerated successor.
    
    Returns:
        int: The number of matching runs.
    """
    statement = (
        select(func.count())
        .select_from(AgentRun)
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(AgentRun.agent_id == agent_id, AgentRun.parent_run_id.is_(None))
    )
    if access_source is not None:
        statement = statement.where(AgentRun.access_source == access_source)
    if consumer_id is not None:
        statement = statement.where(AgentRun.consumer_id == consumer_id)
    if conversation_id is not None:
        statement = statement.where(AgentRun.conversation_id == conversation_id)
    if latest_versions_only:
        successor = aliased(AgentRun)
        successor_state = aliased(AgentRunState)
        statement = statement.where(
            (
                AgentRun.regenerated_from_run_id.is_(None)
                | AgentRunState.status.notin_(
                    (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
                )
            ),
            ~exists(
                select(successor.id)
                .join(successor_state, successor_state.run_id == successor.id)
                .where(
                    successor.regenerated_from_run_id == AgentRun.id,
                    successor_state.status.notin_(
                        (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
                    ),
                )
            )
        )
    return int(await db.scalar(statement) or 0)


async def list_agent_runs_for_management(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    limit: int,
    offset: int,
) -> list[AgentRunEntity]:
    rows = await db.execute(
        _run_query()
        .where(
            AgentRun.workspace_id == workspace_id,
            AgentRun.agent_id == agent_id,
            AgentRun.parent_run_id.is_(None),
        )
        .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return await _to_agent_run_entities(db, [tuple(row) for row in rows.all()])


async def private_conversation_run_ids(db: AsyncSession, run_ids: list[str]) -> set[str]:
    if not run_ids:
        return set()
    return set(await db.scalars(
        select(AgentRun.id).where(AgentRun.id.in_(run_ids), private_conversation())
    ))


async def list_agent_consumer_stats(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    limit: int,
    offset: int,
) -> tuple[list[AgentConsumerStats], int]:
    grouped = (
        select(
            AgentRun.access_source.label("access_source"),
            AgentRun.consumer_id.label("consumer_id"),
            func.min(AgentRun.created_at).label("first_seen_at"),
            func.max(AgentRun.created_at).label("last_seen_at"),
            func.count(func.distinct(AgentRun.conversation_id)).label(
                "conversation_count"
            ),
            func.count().label("run_count"),
        )
        .where(
            AgentRun.workspace_id == workspace_id,
            AgentRun.agent_id == agent_id,
            AgentRun.parent_run_id.is_(None),
        )
        .group_by(AgentRun.access_source, AgentRun.consumer_id)
        .subquery()
    )
    total = int(
        await db.scalar(select(func.count()).select_from(grouped)) or 0
    )
    result = await db.execute(
        select(grouped)
        .order_by(grouped.c.last_seen_at.desc(), grouped.c.consumer_id)
        .limit(limit)
        .offset(offset)
    )
    return [to_entity(AgentConsumerStats, row) for row in result.all()], total


async def get_agent_monitoring_totals(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    since: datetime,
    until: datetime,
) -> tuple[AgentMonitoringTotals, dict[date, AgentMonitoringTotals]]:
    runs = (
        select(
            AgentRun.created_at,
            AgentRun.access_source,
            AgentRun.consumer_id,
            AgentRun.conversation_id,
            AgentRunState.status,
            usage_count(db, AgentRunState.model_usage, "total_tokens", monitoring=True).label(
                "tokens"
            ),
        )
        .select_from(AgentRun)
        .join(
            AgentRunState,
            and_(
                AgentRunState.workspace_id == AgentRun.workspace_id,
                AgentRunState.run_id == AgentRun.id,
            ),
        )
        .where(
            AgentRun.workspace_id == workspace_id,
            AgentRun.agent_id == agent_id,
            AgentRun.parent_run_id.is_(None),
            AgentRun.created_at >= since,
        )
        .cte("monitoring_runs")
    )
    run = runs.c
    identity_tuple = func.json_array if db.get_bind().dialect.name == "sqlite" else tuple_
    user = identity_tuple(run.access_source, run.consumer_id)
    conversation = identity_tuple(run.access_source, run.consumer_id, run.conversation_id)
    day = func.date(local_timestamp(db, run.created_at), type_=Date)
    within_days = run.created_at < until

    def counters(included):
        return (
            func.count(distinct(user)).filter(included).label("active_users"),
            func.count(distinct(conversation)).filter(included).label("conversations"),
            func.count().label("runs"),
            func.count().filter(included, run.status == AGENT_RUN_SUCCEEDED_STATUS).label("succeeded"),
            func.count().filter(included, run.status == AGENT_RUN_FAILED_STATUS).label("failed"),
            func.coalesce(func.sum(run.tokens).filter(included), 0).label("total_tokens"),
        )

    rows = await db.execute(
        union_all(
            # The overall run count has always included every run since the
            # start boundary. Other counters use the displayed calendar days.
            select(literal(None, type_=Date).label("day"), *counters(within_days)).select_from(runs),
            select(day.label("day"), *counters(true()))
            .select_from(runs)
            .where(within_days)
            .group_by(day),
        )
    )
    summary = AgentMonitoringTotals()
    daily: dict[date, AgentMonitoringTotals] = {}
    for row in rows:
        totals = AgentMonitoringTotals(
            active_users=row.active_users,
            conversations=row.conversations,
            runs=row.runs,
            succeeded=row.succeeded,
            failed=row.failed,
            total_tokens=int(row.total_tokens),
        )
        if row.day is None:
            summary = totals
        else:
            daily[row.day] = totals
    return summary, daily


async def list_consumer_conversations(
    db: AsyncSession,
    agent_id: str,
    access_source: str,
    consumer_id: str,
    conversation_ids: list[str] | None = None,
) -> list[AgentConsumerConversation]:
    """
    List conversations for a consumer, including their latest visible run and activity totals.
    
    Parameters:
        agent_id (str): Identifier of the agent.
        access_source (str): Source through which the consumer accesses the agent.
        consumer_id (str): Identifier of the consumer.
        conversation_ids: Restrict the history to the requested conversations.
    
    Returns:
        list[tuple]: Rows containing the latest run ID, conversation ID, goal, status,
        result, run count, creation time, and last update time for each conversation.
    """
    scope = (
        AgentRun.agent_id == agent_id,
        AgentRun.parent_run_id.is_(None),
        AgentRun.access_source == access_source,
        AgentRun.consumer_id == consumer_id,
    )
    if conversation_ids is not None:
        scope += (AgentRun.conversation_id.in_(conversation_ids),)
    successor = aliased(AgentRun)
    successor_state = aliased(AgentRunState)
    visible = (
        (
            AgentRun.regenerated_from_run_id.is_(None)
            | AgentRunState.status.notin_(
                (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
            )
        )
        & ~exists(
            select(successor.id)
            .join(successor_state, successor_state.run_id == successor.id)
            .where(
                successor.regenerated_from_run_id == AgentRun.id,
                successor_state.status.notin_(
                    (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
                ),
            )
        )
    )
    aggregates = (
        select(
            AgentRun.conversation_id.label("conversation_id"),
            func.count().label("run_count"),
            func.min(AgentRun.created_at).label("created_at"),
            func.max(AgentRunState.updated_at).label("updated_at"),
        )
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(*scope, visible)
        .group_by(AgentRun.conversation_id)
        .subquery()
    )
    ranked = (
        select(
            AgentRun.id.label("run_id"),
            AgentRun.conversation_id.label("conversation_id"),
            AgentRun.goal.label("goal"),
            AgentRunState.status.label("status"),
            AgentRunState.result.label("result"),
            func.row_number()
            .over(
                partition_by=AgentRun.conversation_id,
                order_by=(AgentRun.created_at.desc(), AgentRun.id.desc()),
            )
            .label("rank"),
        )
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(*scope, visible)
        .subquery()
    )
    result = await db.execute(
        select(
            ranked.c.run_id,
            aggregates.c.conversation_id,
            ranked.c.goal,
            ranked.c.status,
            ranked.c.result,
            aggregates.c.run_count,
            aggregates.c.created_at,
            aggregates.c.updated_at,
        )
        .join(
            ranked,
            and_(
                ranked.c.conversation_id == aggregates.c.conversation_id,
                ranked.c.rank == 1,
            ),
        )
        .order_by(aggregates.c.updated_at.desc(), aggregates.c.conversation_id)
    )
    return [to_entity(AgentConsumerConversation, row) for row in result.all()]


async def delete_consumer_conversation(
    db: AsyncSession,
    agent_id: str,
    access_source: str,
    consumer_id: str,
    conversation_id: str,
) -> tuple[bool, bool]:
    """Delete one consumer conversation and its persisted run graph.

    Returns ``(deleted, active)``. Active runs are left intact so a worker
    cannot continue writing into a conversation while it is being removed.
    """
    if await lock_agent(db, agent_id) is None:
        return False, False
    scope = (
        AgentRun.agent_id == agent_id,
        AgentRun.parent_run_id.is_(None),
        AgentRun.access_source == access_source,
        AgentRun.consumer_id == consumer_id,
        AgentRun.conversation_id == conversation_id,
    )
    exists = await db.scalar(select(AgentRun.id).where(*scope).limit(1))
    if exists is None:
        return False, False
    active = await db.scalar(
        select(AgentRun.id)
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(*scope, AgentRunState.status.in_(AGENT_RUN_ACTIVE_STATUSES))
        .limit(1)
    )
    if active is not None:
        return False, True
    from app.infra.db.repositories.projects import repository as file_trees

    await file_trees.delete_conversation_files(db, select(AgentRun.id).where(*scope))
    await db.execute(
        delete(GeneratedArtifact).where(
            GeneratedArtifact.run_id.in_(select(AgentRun.id).where(*scope))
        )
    )
    await db.execute(
        update(AgentRun)
        .where(AgentRun.regenerated_from_run_id.in_(select(AgentRun.id).where(*scope)))
        .values(regenerated_from_run_id=None)
    )
    result = await db.execute(delete(AgentRun).where(*scope))
    return bool(result.rowcount), False


async def latest_agent_conversation_id(
    db: AsyncSession,
    agent_id: str,
    access_source: str,
    consumer_id: str,
) -> str | None:
    return await db.scalar(
        select(AgentRun.conversation_id)
        .where(
            AgentRun.agent_id == agent_id,
            AgentRun.parent_run_id.is_(None),
            AgentRun.access_source == access_source,
            AgentRun.consumer_id == consumer_id,
        )
        .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .limit(1)
    )




def _history_turn_condition(run: AgentRunEntity):
    succeeded = AgentRunState.status == AGENT_RUN_SUCCEEDED_STATUS
    if not is_interactive_chat(run):
        return succeeded
    # A failed regeneration must not displace or duplicate its original.
    return or_(
        succeeded,
        and_(
            AgentRunState.status == AGENT_RUN_FAILED_STATUS,
            AgentRun.depth == 0,
            AgentRun.regenerated_from_run_id.is_(None),
        ),
    )


def _visible_chat_turns(run: AgentRunEntity):
    successor = aliased(AgentRun)
    successor_state = aliased(AgentRunState)
    return (
        AgentRun.workspace_id == run.workspace_id,
        AgentRun.agent_id == run.agent_id,
        AgentRun.access_source == run.access_source,
        AgentRun.consumer_id == run.consumer_id,
        AgentRun.execution_user_id == run.execution_user_id,
        AgentRun.parent_run_id.is_(None),
        AgentRun.depth == 0,
        ~exists(
            select(successor.id)
            .join(successor_state, successor_state.run_id == successor.id)
            .where(
                successor.regenerated_from_run_id == AgentRun.id,
                successor_state.status.notin_(
                    (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
                ),
            )
        ),
    )


async def chat_reference_candidates(
    db: AsyncSession, run: AgentRunEntity, conversation_ids: list[str] | None = None,
):
    # Rank before limiting so one long conversation cannot crowd out the rest.
    turns = (
        select(
            AgentRun.id,
            AgentRun.conversation_id,
            AgentRun.created_at,
            func.substr(AgentRun.goal, 1, 120).label("title"),
            func.row_number().over(
                partition_by=AgentRun.conversation_id,
                order_by=(AgentRun.created_at.desc(), AgentRun.id.desc()),
            ).label("rank"),
        )
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(*_visible_chat_turns(run), AgentRunState.status == AGENT_RUN_SUCCEEDED_STATUS)
    )
    if conversation_ids is not None:
        turns = turns.where(AgentRun.conversation_id.in_(conversation_ids))
    ranked = turns.subquery()
    query = select(ranked).where(ranked.c.rank <= (20 if conversation_ids else 1))
    if conversation_ids is None:
        query = query.limit(100)
    return (await db.execute(
        query.order_by(ranked.c.created_at.desc(), ranked.c.id.desc())
    )).mappings().all()


async def chat_source_turns(
    db: AsyncSession, run: AgentRunEntity, *, offset: int, limit: int,
    reference: dict | None = None,
):
    """Project only message text. Never load tool output, files or full checkpoints."""
    checkpoint = projectable_json(db, AgentRunState.checkpoint)
    query = (
        select(
            AgentRun.id, AgentRunState.status, AgentRun.goal, AgentRunState.result,
            checkpoint["harness"]["inputs"].label("inputs"),
        )
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(*_visible_chat_turns(run))
    )
    if reference is None:
        query = query.where(
            AgentRun.conversation_id == run.conversation_id,
            _history_turn_condition(run),
            or_(
                AgentRun.created_at < run.created_at,
                and_(AgentRun.created_at == run.created_at, AgentRun.id < run.id),
            ),
        )
    else:
        query = query.where(
            AgentRun.conversation_id == reference["conversation_id"],
            AgentRun.id.in_(reference["run_ids"]),
            AgentRunState.status == AGENT_RUN_SUCCEEDED_STATUS,
        )
    return (await db.execute(
        query.order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .offset(offset).limit(limit)
    )).mappings().all()


async def list_conversation_source_runs(db, run, *, offset: int, limit: int):
    rows = (
        (
            await db.execute(
                select(
                    AgentRun.id,
                    func.substr(AgentRun.goal, 1, 160).label("goal"),
                    AgentRunState.status,
                )
                .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
                .where(
                    AgentRun.workspace_id == run.workspace_id,
                    AgentRun.agent_id == run.agent_id,
                    AgentRun.access_source == run.access_source,
                    AgentRun.consumer_id == run.consumer_id,
                    AgentRun.execution_user_id == run.execution_user_id,
                    AgentRun.conversation_id == run.conversation_id,
                    _history_turn_condition(run),
                )
                .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
                .offset(offset)
                .limit(limit)
            )
        )
        .mappings()
        .all()
    )
    return [dict(row) for row in rows]


async def list_conversation_memory_runs(
    db: AsyncSession,
    run: AgentRunEntity,
    *,
    limit: int,
) -> tuple[AgentRunEntity | None, list[AgentRunEntity]]:
    """
    Find prior completed turns, including interrupted interactive chat.
    
    Parameters:
        run (AgentRunEntity): Run whose workspace, agent, consumer, access source, and conversation define the search scope.
        limit (int): Maximum number of memory runs to return.
    
    Returns:
        tuple[AgentRunEntity | None, list[AgentRunEntity]]: The latest qualifying run with a context summary and the subsequent qualifying runs in chronological order.
    """
    scope = (
        AgentRun.workspace_id == run.workspace_id,
        AgentRun.agent_id == run.agent_id,
        AgentRun.access_source == run.access_source,
        AgentRun.consumer_id == run.consumer_id,
        AgentRun.execution_user_id == run.execution_user_id,
        AgentRun.conversation_id == run.conversation_id,
        _history_turn_condition(run),
    )
    successor = aliased(AgentRun)
    successor_state = aliased(AgentRunState)
    before_current = or_(
        AgentRun.created_at < run.created_at,
        and_(AgentRun.created_at == run.created_at, AgentRun.id < run.id),
    )
    anchor_row = (
        await db.execute(
        _memory_run_query(db)
        .where(
            *scope,
            AgentRunState.context_summary != "",
            before_current,
            ~exists(
                select(successor.id)
                .join(successor_state, successor_state.run_id == successor.id)
                .where(
                    successor.regenerated_from_run_id == AgentRun.id,
                    successor_state.status.notin_(
                        (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS)
                    ),
                )
            ),
        )
        .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .limit(1)
        )
    ).mappings().first()
    after_anchor = None
    if anchor_row is not None:
        anchor_run = _to_memory_run_entity(anchor_row)
        after_anchor = or_(
            AgentRun.created_at > anchor_run.created_at,
            and_(
                AgentRun.created_at == anchor_run.created_at,
                AgentRun.id > anchor_run.id,
            ),
        )
    statement = (
        _memory_run_query(db)
        .where(
            *scope,
            before_current,
            ~exists(
                select(successor.id)
                .join(successor_state, successor_state.run_id == successor.id)
                .where(
                    successor.regenerated_from_run_id == AgentRun.id,
                    successor_state.status.notin_(
                        (AGENT_RUN_FAILED_STATUS, AGENT_RUN_CANCELLED_STATUS),
                    ),
                )
            ),
        )
        .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .limit(limit)
    )
    if after_anchor is not None:
        statement = statement.where(after_anchor)
    rows = (await db.execute(statement)).mappings().all()
    return (
        _to_memory_run_entity(anchor_row)
        if anchor_row is not None
        else None,
        [_to_memory_run_entity(row) for row in reversed(rows)],
    )


async def save_conversation_summary(
    db: AsyncSession,
    anchor_run: AgentRunEntity,
    summary: str,
) -> bool:
    updated = await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.run_id == anchor_run.id,
            AgentRunState.workspace_id == anchor_run.workspace_id,
            AgentRunState.agent_id == anchor_run.agent_id,
            AgentRunState.access_source == anchor_run.access_source,
            AgentRunState.consumer_id == anchor_run.consumer_id,
            AgentRunState.conversation_id == anchor_run.conversation_id,
            AgentRunState.status.in_((AGENT_RUN_SUCCEEDED_STATUS, AGENT_RUN_FAILED_STATUS)),
        )
        .values(
            context_summary=summary,
            state_version=AgentRunState.state_version + 1,
            updated_at=func.now(),
        )
    )
    if not updated.rowcount:
        return False
    await db.execute(
        update(AgentRunState)
        .where(
            AgentRunState.workspace_id == anchor_run.workspace_id,
            AgentRunState.agent_id == anchor_run.agent_id,
            AgentRunState.access_source == anchor_run.access_source,
            AgentRunState.consumer_id == anchor_run.consumer_id,
            AgentRunState.conversation_id == anchor_run.conversation_id,
            AgentRunState.run_id != anchor_run.id,
            AgentRunState.context_summary != "",
        )
        .values(
            context_summary="",
            state_version=AgentRunState.state_version + 1,
            updated_at=func.now(),
        )
    )
    return True






async def get_agent_child_run(
    db: AsyncSession,
    workspace_id: str,
    parent_run_id: str,
    parent_node_id: str,
) -> AgentRunEntity | None:
    row = (
        await db.execute(
        _run_query().where(
            AgentRun.workspace_id == workspace_id,
            AgentRun.parent_run_id == parent_run_id,
            AgentRun.parent_node_id == parent_node_id,
        )
        )
    ).first()
    if row is None:
        return None
    return (await _to_agent_run_entities(db, [tuple(row)]))[0]


async def list_agent_child_runs(
    db: AsyncSession,
    workspace_id: str,
    parent_run_id: str,
) -> list[AgentRunEntity]:
    rows = await db.execute(
        _run_query()
        .where(
            AgentRun.workspace_id == workspace_id,
            AgentRun.parent_run_id == parent_run_id,
        )
        .order_by(AgentRun.created_at, AgentRun.id)
    )
    return await _to_agent_run_entities(db, [tuple(row) for row in rows.all()])


async def has_active_child(db: AsyncSession, parent_id: str, targets: list[str]) -> bool:
    return bool(await db.scalar(
        select(AgentRun.id)
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(
            AgentRun.parent_run_id == parent_id,
            AgentRun.id.in_(targets),
            AgentRunState.status.in_(AGENT_RUN_ACTIVE_STATUSES),
        )
        .limit(1)
    ))


async def child_model_usage(db: AsyncSession, parent_id: str) -> list[dict]:
    return list(await db.scalars(
        select(AgentRunState.model_usage)
        .join(AgentRun, AgentRun.id == AgentRunState.run_id)
        .where(AgentRun.parent_run_id == parent_id)
    ))


async def subagent_parents_to_reconcile(db: AsyncSession) -> list[str]:
    """Recover missed completions and collect children of failed chat Runs."""
    parent = aliased(AgentRunState)
    rows = await db.scalars(
        select(parent.run_id)
        .join(AgentRun, AgentRun.parent_run_id == parent.run_id)
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .join(AgentRunSnapshot, AgentRunSnapshot.run_id == AgentRun.id)
        .where(
            AgentRunSnapshot.application_snapshot["subagent"]["call_id"].as_string().is_not(None),
            or_(
                parent.status.in_(AGENT_RUN_AWAITING_CHILD_STATUSES),
                and_(
                    parent.status.notin_(AGENT_RUN_ACTIVE_STATUSES),
                    AgentRunState.status.in_(AGENT_RUN_ACTIVE_STATUSES),
                ),
            ),
        )
        .distinct()
        .order_by(parent.run_id)
    )
    return list(rows)


async def list_terminal_children_for_waiting_parents(
    db: AsyncSession,
    limit: int = 200,
) -> list[AgentRunEntity]:
    parent = aliased(AgentRun)
    parent_state = aliased(AgentRunState)
    rows = await db.execute(
        _run_query()
        .join(
            parent,
            and_(
                parent.workspace_id == AgentRun.workspace_id,
                parent.id == AgentRun.parent_run_id,
            ),
        )
        .join(parent_state, parent_state.run_id == parent.id)
        .where(
            AgentRunState.status.in_(
                (
                    AGENT_RUN_SUCCEEDED_STATUS,
                    AGENT_RUN_FAILED_STATUS,
                    AGENT_RUN_CANCELLED_STATUS,
                )
            ),
            parent_state.status.in_(AGENT_RUN_AWAITING_CHILD_STATUSES),
            AgentRunSnapshot.application_snapshot["subagent"]["call_id"].as_string().is_(None),
        )
        .order_by(AgentRunState.finished_at, AgentRun.id)
        .limit(limit)
    )
    return await _to_agent_run_entities(db, [tuple(row[:3]) for row in rows.all()])












































def _internal_tool_metadata(invocation: ToolInvocation) -> dict[str, Any]:
    metadata = invocation.policy_snapshot.get("internal_tool", {})
    return metadata if isinstance(metadata, dict) else {}


def _is_internal_tool_invocation(invocation: ToolInvocation) -> bool:
    return invocation.policy_snapshot.get("ledger_kind") == _INTERNAL_TOOL_LEDGER


def _tool_invocation_status(status: str) -> str:
    return "queued" if status == "pending" else status


def _agent_tool_call_status(status: str) -> str:
    return "pending" if status == "queued" else status


def _normalized_arguments_hash(
    arguments: dict[str, Any],
    value: str,
) -> str:
    if len(value) == 64:
        return value
    return hashlib.sha256(
        json.dumps(
            arguments,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
    ).hexdigest()


def _internal_tool_idempotency_key(entity: AgentToolCallEntity) -> str:
    if entity.idempotency_key:
        return entity.idempotency_key
    return hashlib.sha256(
        f"agent-internal:{entity.run_id}:{entity.turn}:{entity.call_id}".encode()
    ).hexdigest()


def _to_agent_tool_call_entity(invocation: ToolInvocation) -> AgentToolCallEntity:
    metadata = _internal_tool_metadata(invocation)
    result = invocation.result_data if isinstance(invocation.result_data, dict) else {}
    return AgentToolCallEntity(
        id=invocation.id,
        workspace_id=invocation.workspace_id,
        run_id=invocation.run_id or "",
        turn=int(metadata.get("turn", 0)),
        call_id=str(metadata.get("call_id", invocation.invocation_id)),
        tool_name=str(metadata.get("tool_name", "")),
        tool_kind=str(metadata.get("tool_kind", "unknown")),
        server_name=str(metadata.get("server_name", "")),
        arguments=invocation.arguments,
        arguments_hash=invocation.arguments_hash,
        definition_hash=str(metadata.get("definition_hash", "")),
        policy_mode=str(metadata.get("policy_mode", "")),
        idempotency_key=invocation.idempotency_key,
        status=_agent_tool_call_status(invocation.status),
        approval_required=bool(metadata.get("approval_required", False)),
        approved_by_user_id=invocation.approved_by_user_id,
        approved_at=invocation.approved_at,
        worker_task_id=invocation.worker_task_id,
        lease_expires_at=invocation.lease_expires_at,
        result_content=str(result.get("content", "")),
        result_summary=invocation.result_summary,
        result_output=result.get("output"),
        result_is_error=bool(result.get("is_error", False)),
        result_evidence_ids=list(result.get("evidence_ids", [])),
        last_error=invocation.error_message,
        started_at=invocation.started_at,
        finished_at=invocation.finished_at,
        created_at=invocation.created_at,
        updated_at=invocation.updated_at,
    )


async def get_agent_tool_call(
    db: AsyncSession,
    run_id: str,
    turn: int,
    call_id: str,
) -> AgentToolCallEntity | None:
    row = await db.scalar(
        select(ToolInvocation).where(
            ToolInvocation.run_id == run_id,
            ToolInvocation.invocation_id == f"{turn}:{call_id}",
        )
    )
    if row is None or not _is_internal_tool_invocation(row):
        return None
    return _to_agent_tool_call_entity(row)


async def get_agent_tool_call_by_call_id(
    db: AsyncSession,
    run_id: str,
    call_id: str,
) -> AgentToolCallEntity | None:
    rows = await db.scalars(
        select(ToolInvocation)
        .where(ToolInvocation.run_id == run_id)
        .order_by(ToolInvocation.created_at.desc(), ToolInvocation.id.desc())
    )
    for row in rows.all():
        if (
            _is_internal_tool_invocation(row)
            and _internal_tool_metadata(row).get("call_id") == call_id
        ):
            return _to_agent_tool_call_entity(row)
    return None


async def list_agent_tool_calls(
    db: AsyncSession,
    run_id: str,
) -> list[AgentToolCallEntity]:
    rows = await db.scalars(
        select(ToolInvocation)
        .where(ToolInvocation.run_id == run_id)
        .order_by(ToolInvocation.created_at, ToolInvocation.id)
    )
    calls = [
        _to_agent_tool_call_entity(row)
        for row in rows.all()
        if _is_internal_tool_invocation(row)
    ]
    return sorted(calls, key=lambda call: (call.turn, call.created_at, call.id))


async def create_agent_tool_call(
    db: AsyncSession,
    entity: AgentToolCallEntity,
    *,
    effect: ToolEffect | None = None,
) -> AgentToolCallEntity:
    run = await db.get(AgentRun, entity.run_id)
    if run is None:
        raise RuntimeError("Agent run no longer exists.")
    from app.infra.db.repositories.tools import repository as tool_repository

    effect = effect or (
        "pure"
        if entity.tool_kind == "knowledge"
        else "external_write"
        if entity.approval_required
        else "external_read"
    )
    await tool_repository.create_or_get_tool_invocation(
        db,
        ToolInvocationEntity(
            id=entity.id,
            workspace_id=entity.workspace_id,
            origin="agent",
            root_run_id=run.root_run_id,
            run_id=entity.run_id,
            invocation_id=f"{entity.turn}:{entity.call_id}",
            execution_user_id=run.execution_user_id,
            access_source=run.access_source,
            tool_id=None,
            tool_version_id=None,
            policy_snapshot={
                "ledger_kind": _INTERNAL_TOOL_LEDGER,
                "internal_tool": {
                    "turn": entity.turn,
                    "call_id": entity.call_id,
                    "tool_name": entity.tool_name,
                    "tool_kind": entity.tool_kind,
                    "server_name": entity.server_name,
                    "definition_hash": entity.definition_hash,
                    "policy_mode": entity.policy_mode,
                    "approval_required": entity.approval_required,
                    "effect": effect,
                },
            },
            arguments=entity.arguments,
            arguments_hash=_normalized_arguments_hash(
                entity.arguments, entity.arguments_hash
            ),
            idempotency_key=_internal_tool_idempotency_key(entity),
            status=_tool_invocation_status(entity.status),
            approved_by_user_id=entity.approved_by_user_id,
            approved_at=entity.approved_at,
            worker_task_id=entity.worker_task_id,
            lease_expires_at=(
                entity.lease_expires_at if entity.worker_task_id else None
            ),
            result_data={
                "content": entity.result_content,
                "output": entity.result_output,
                "is_error": entity.result_is_error,
                "evidence_ids": entity.result_evidence_ids,
            },
            result_summary=entity.result_summary,
            outcome=(
                "uncertain"
                if entity.status == "uncertain"
                else "confirmed"
                if entity.status in {"succeeded", "failed", "rejected"}
                else None
            ),
            error_message=entity.last_error,
            started_at=entity.started_at,
            finished_at=entity.finished_at,
            created_at=entity.created_at,
            updated_at=entity.updated_at,
        ),
    )
    current = await get_agent_tool_call(db, entity.run_id, entity.turn, entity.call_id)
    if current is None:
        raise RuntimeError("Stored tool invocation is missing.")
    return current


async def answer_agent_question(
    db: AsyncSession,
    run_id: str,
    question_id: str,
    answer: str,
    now: datetime,
    *,
    tool_name: str = "ask_user",
) -> bool:
    output = {"answer": answer}
    updated = await db.execute(
        update(ToolInvocation)
        .where(
            ToolInvocation.run_id == run_id,
            ToolInvocation.id == question_id,
            ToolInvocation.origin == "agent",
            ToolInvocation.tool_id.is_(None),
            ToolInvocation.status == "queued",
            ToolInvocation.policy_snapshot["internal_tool"]["tool_name"].as_string()
            == tool_name,
        )
        .values(
            status="succeeded",
            result_data={"content": json.dumps(output, ensure_ascii=False), "output": output},
            result_summary="User answered.",
            outcome="confirmed",
            finished_at=now,
            updated_at=now,
        )
    )
    return bool(updated.rowcount)


async def claim_agent_tool_call(
    db: AsyncSession,
    tool_call_id: str,
    worker_task_id: str,
    started_at: datetime,
    lease_expires_at: datetime,
) -> bool:
    updated = await db.execute(
        update(ToolInvocation)
        .where(
            ToolInvocation.id == tool_call_id,
            ToolInvocation.status.in_(("queued", "approved")),
            ToolInvocation.attempts < ToolInvocation.max_attempts,
        )
        .values(
            status="running",
            attempts=ToolInvocation.attempts + 1,
            worker_task_id=worker_task_id,
            lease_expires_at=lease_expires_at,
            started_at=func.coalesce(ToolInvocation.started_at, started_at),
            updated_at=started_at,
        )
    )
    return bool(updated.rowcount)


async def save_agent_tool_call_result(
    db: AsyncSession,
    tool_call_id: str,
    worker_task_id: str,
    result: AgentToolCallEntity,
    *,
    full_result: str | None = None,
) -> bool:
    updated = await db.execute(
        update(ToolInvocation)
        .where(
            ToolInvocation.id == tool_call_id,
            ToolInvocation.status == "running",
            ToolInvocation.worker_task_id == worker_task_id,
        )
        .values(
            status=result.status,
            full_result=full_result,
            result_data={
                "content": result.result_content,
                "output": result.result_output,
                "is_error": result.result_is_error,
                "evidence_ids": result.result_evidence_ids,
            },
            result_summary=result.result_summary,
            outcome="uncertain" if result.status == "uncertain" else "confirmed",
            error_code="agent_tool_error" if result.last_error else None,
            error_message=result.last_error,
            worker_task_id=None,
            lease_expires_at=None,
            finished_at=result.finished_at,
            updated_at=result.updated_at,
        )
    )
    return bool(updated.rowcount)


async def mark_expired_agent_tool_calls(
    db: AsyncSession,
    run_id: str,
    now: datetime,
) -> None:
    rows = await db.scalars(
        select(ToolInvocation)
        .where(
            ToolInvocation.run_id == run_id,
            ToolInvocation.status == "running",
            or_(
                ToolInvocation.lease_expires_at.is_(None),
                ToolInvocation.lease_expires_at <= now,
            ),
        )
        .with_for_update()
    )
    for row in rows.all():
        if not _is_internal_tool_invocation(row):
            continue
        approval_required = bool(
            _internal_tool_metadata(row).get("approval_required", False)
        )
        row.status = "uncertain" if approval_required else "approved"
        row.error_message = (
            "Tool execution was interrupted after dispatch; confirm the external state "
            "before retrying."
            if approval_required
            else None
        )
        row.worker_task_id = None
        row.lease_expires_at = None
        row.updated_at = now
    await db.flush()


async def approve_agent_tool_call(
    db: AsyncSession,
    tool_call_id: str,
    actor_id: str,
    approved_at: datetime,
) -> bool:
    updated = await db.execute(
        update(ToolInvocation)
        .where(
            ToolInvocation.id == tool_call_id,
            ToolInvocation.status == "awaiting_approval",
        )
        .values(
            status="approved",
            approved_by_user_id=actor_id,
            approved_at=approved_at,
            error_code=None,
            error_message=None,
            updated_at=approved_at,
        )
    )
    return bool(updated.rowcount)


async def reject_agent_tool_call(
    db: AsyncSession,
    tool_call_id: str,
    actor_id: str,
    rejected_at: datetime,
) -> bool:
    updated = await db.execute(
        update(ToolInvocation)
        .where(
            ToolInvocation.id == tool_call_id,
            ToolInvocation.status.in_(("awaiting_approval", "uncertain")),
        )
        .values(
            status="rejected",
            approved_by_user_id=actor_id,
            approved_at=rejected_at,
            result_summary="Tool call rejected by user.",
            outcome="confirmed",
            error_code="tool_call_rejected",
            error_message="Tool call rejected by user.",
            finished_at=rejected_at,
            updated_at=rejected_at,
        )
    )
    return bool(updated.rowcount)


async def block_agent_tool_call(
    db: AsyncSession,
    tool_call_id: str,
    reason: str,
    blocked_at: datetime,
    result_summary: str,
) -> bool:
    updated = await db.execute(
        update(ToolInvocation)
        .where(
            ToolInvocation.id == tool_call_id,
            ToolInvocation.status.in_(
                ("queued", "awaiting_approval", "approved")
            ),
        )
        .values(
            status="rejected",
            result_data={
                "content": reason,
                "output": None,
                "is_error": True,
                "evidence_ids": [],
            },
            result_summary=result_summary,
            outcome="confirmed",
            error_code="tool_call_blocked",
            error_message=reason,
            finished_at=blocked_at,
            updated_at=blocked_at,
        )
    )
    return bool(updated.rowcount)


async def require_agent_tool_call_approval(
    db: AsyncSession,
    tool_call_id: str,
    policy_mode: str,
    updated_at: datetime,
) -> bool:
    row = await db.scalar(
        select(ToolInvocation)
        .where(
            ToolInvocation.id == tool_call_id,
            ToolInvocation.status.in_(("queued", "approved")),
            ToolInvocation.approved_by_user_id.is_(None),
        )
        .with_for_update()
    )
    if row is None or not _is_internal_tool_invocation(row):
        return False
    metadata = _internal_tool_metadata(row)
    row.policy_snapshot = {
        **row.policy_snapshot,
        "internal_tool": {
            **metadata,
            "approval_required": True,
            "policy_mode": policy_mode,
            "effect": "external_write",
        },
    }
    row.status = "awaiting_approval"
    row.updated_at = updated_at
    await db.flush()
    return True


async def delete_agent_graph(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    resource_type: str,
) -> None:
    from app.infra.db.repositories.memories import delete_application_data
    from app.infra.db.repositories.projects import repository as file_trees

    await delete_application_data(db, agent_id)

    await file_trees.delete_conversation_files(
        db, select(AgentRun.id).where(AgentRun.agent_id == agent_id)
    )
    await db.execute(
        update(AgentRun)
        .where(
            AgentRun.regenerated_from_run_id.in_(
                select(AgentRun.id).where(AgentRun.agent_id == agent_id)
            )
        )
        .values(regenerated_from_run_id=None)
    )
    await db.execute(
        delete(GeneratedArtifact).where(
            GeneratedArtifact.workspace_id == workspace_id,
            GeneratedArtifact.run_id.in_(
                select(AgentRun.id).where(AgentRun.agent_id == agent_id)
            ),
        )
    )
    from app.infra.db.repositories.automations import delete_automations_for_agent

    await delete_automations_for_agent(db, agent_id)
    await db.execute(delete(AgentRun).where(AgentRun.agent_id == agent_id))
    from app.infra.db.repositories.projects.chat import delete_application_projects

    await delete_application_projects(db, agent_id)
    await db.execute(
        delete(AgentApiCredential).where(AgentApiCredential.agent_id == agent_id)
    )
    await db.execute(
        delete(AgentKnowledgeBase).where(AgentKnowledgeBase.agent_id == agent_id)
    )
    await db.execute(
        delete(ResourcePermissionORM).where(
            ResourcePermissionORM.workspace_id == workspace_id,
            ResourcePermissionORM.resource_type == resource_type,
            ResourcePermissionORM.resource_id == agent_id,
        )
    )
    await db.execute(
        update(Agent)
        .where(Agent.id == agent_id)
        .values(current_published_version_id=None)
    )
    await db.execute(delete(Agent).where(Agent.id == agent_id))


async def has_unsettled_agent_execution(
    db: AsyncSession,
    agent_id: str,
) -> bool:
    active_run = await db.scalar(
        select(AgentRun.id)
        .join(AgentRunState, AgentRunState.run_id == AgentRun.id)
        .where(
            AgentRun.agent_id == agent_id,
            AgentRunState.status.in_(AGENT_RUN_ACTIVE_STATUSES),
        )
        .limit(1)
    )
    if active_run is not None:
        return True
    unsettled_call = await db.scalar(
        select(ToolInvocation.id)
        .join(AgentRun, AgentRun.id == ToolInvocation.run_id)
        .where(
            AgentRun.agent_id == agent_id,
            ToolInvocation.status.in_(
                ("queued", "approved", "running", "awaiting_approval")
            ),
        )
        .limit(1)
    )
    return unsettled_call is not None


async def list_agent_run_ids(db: AsyncSession, agent_id: str) -> list[str]:
    rows = await db.scalars(select(AgentRun.id).where(AgentRun.agent_id == agent_id))
    return list(rows.all())


async def delete_workspace_agent_graph(db: AsyncSession, workspace_id: str) -> None:
    from app.infra.db.repositories.automations import (
        delete_automations_for_workspace,
    )

    await delete_automations_for_workspace(db, workspace_id)
    await db.execute(
        delete(GeneratedArtifact).where(GeneratedArtifact.workspace_id == workspace_id)
    )
    await db.execute(delete(AgentRun).where(AgentRun.workspace_id == workspace_id))
    await db.execute(
        delete(AgentApiCredential).where(
            AgentApiCredential.workspace_id == workspace_id
        )
    )
    await db.execute(
        delete(AgentKnowledgeBase).where(
            AgentKnowledgeBase.workspace_id == workspace_id
        )
    )
    await db.execute(
        update(Agent)
        .where(Agent.workspace_id == workspace_id)
        .values(current_published_version_id=None)
    )
    await db.execute(delete(Agent).where(Agent.workspace_id == workspace_id))

from app.infra.db.repositories.runs.runs import (
    _run_query,
    _to_agent_run_entities,
)
