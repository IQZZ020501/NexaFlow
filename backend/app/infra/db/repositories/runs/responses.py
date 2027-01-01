"""A response turn belongs to one credential and one top-level API Run."""

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agents.models import (
    AGENT_RUN_RUNNING_STATUSES,
    Agent,
    AgentApiCredential,
    AgentRun,
    AgentRunEvent,
    AgentRunSnapshot,
    AgentRunState,
)
from app.entities.runs import AgentRunEvent as Event
from app.infra.db.mapping import to_entity
from app.infra.db.repositories.runs.expressions import projectable_json


async def live_answer_epoch(
    db: AsyncSession, run_id: str, token_hash: str, response_id: str | None
) -> str | None:
    """Only forward the current API caller's active worker, never a resumed turn."""
    query = (
        select(AgentRunState.worker_task_id)
        .join(AgentApiCredential, AgentApiCredential.id == AgentRunState.consumer_id)
        .join(Agent, Agent.id == AgentRunState.agent_id)
        .where(
            AgentRunState.run_id == run_id,
            AgentRunState.access_source == "api",
            AgentRunState.status.in_(AGENT_RUN_RUNNING_STATUSES),
            AgentApiCredential.agent_id == AgentRunState.agent_id,
            AgentApiCredential.workspace_id == AgentRunState.workspace_id,
            AgentApiCredential.token_hash == token_hash,
            AgentApiCredential.revoked_at.is_(None),
            Agent.published.is_(True),
            Agent.publication_scope == "workspace",
            Agent.status == "active",
        )
    )
    if response_id:
        event = projectable_json(db, AgentRunEvent.event)
        query = query.where(
            ~exists().where(
                AgentRunEvent.run_id == run_id,
                event["type"].as_string() == "response_continuation",
                event["previous"]["id"].as_string() == response_id,
            )
        )
    return await db.scalar(query)


def response_snapshot_exists():
    """Correlate the API mode to the RunState without loading a graph snapshot."""
    return exists().where(
        AgentRunSnapshot.run_id == AgentRunState.run_id,
        AgentRunSnapshot.application_snapshot["responses"]["background"]
        .as_boolean()
        .is_not(None),
    )


async def owns_response_run(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    consumer_id: str,
    run_id: str,
    *,
    lock: bool,
) -> bool:
    query = (
        select(AgentRunState.run_id)
        .join(AgentRun, AgentRun.id == AgentRunState.run_id)
        .where(
            AgentRunState.workspace_id == workspace_id,
            AgentRunState.agent_id == agent_id,
            AgentRunState.access_source == "api",
            AgentRunState.consumer_id == consumer_id,
            AgentRunState.run_id == run_id,
            AgentRun.parent_run_id.is_(None),
            response_snapshot_exists(),
        )
    )
    if lock:
        query = query.with_for_update(of=AgentRunState)
    return await db.scalar(query) is not None


async def continuation(
    db: AsyncSession, run_id: str, *, previous_id: str | None = None
) -> Event | None:
    """Find the latest transition or the frozen output of an earlier turn."""
    event = projectable_json(db, AgentRunEvent.event)
    query = select(AgentRunEvent).where(
        AgentRunEvent.run_id == run_id,
        event["type"].as_string() == "response_continuation",
    )
    if previous_id is not None:
        query = query.where(event["previous"]["id"].as_string() == previous_id)
    row = await db.scalar(query.order_by(AgentRunEvent.id.desc()).limit(1))
    return to_entity(Event, row) if row else None
