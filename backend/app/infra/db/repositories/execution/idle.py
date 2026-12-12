"""Compare a paused Run's recoverable file tree without loading file blobs."""

import hashlib
import json
from datetime import timedelta

from sqlalchemy import or_, select

from app.domain.agents.models import (
    AGENT_RUN_AWAITING_APPROVAL_STATUSES,
    AGENT_RUN_AWAITING_CHILD_STATUSES,
    AGENT_RUN_AWAITING_INPUT_STATUSES,
    AGENT_RUN_QUEUED_STATUS,
    AGENT_RUN_UNIFIED_QUEUED_STATUS,
    AgentRun,
    AgentRunState,
)
from app.domain.artifacts.models import GeneratedArtifact
from app.domain.execution.models import ExecutionSession as Row
from app.entities.execution import ExecutionSession
from app.infra.db.mapping import to_entity
from app.infra.db.repositories.artifacts.repository import list_conversation_files
from app.infra.db.repositories.projects.repository import (
    get_run_state,
    version_metadata,
)

IDLE_AFTER = timedelta(minutes=2)


def paused(cutoff=None):
    waiting = AgentRunState.status.in_(
        (
            *AGENT_RUN_AWAITING_APPROVAL_STATUSES,
            *AGENT_RUN_AWAITING_INPUT_STATUSES,
            *AGENT_RUN_AWAITING_CHILD_STATUSES,
        )
    )
    model = AgentRunState.status.in_(
        (AGENT_RUN_QUEUED_STATUS, AGENT_RUN_UNIFIED_QUEUED_STATUS)
    ) & AgentRunState.wait_reason.in_(("model_capacity", "model_rate_limit"))
    if cutoff is not None:
        waiting &= AgentRunState.updated_at <= cutoff
        # Retries touch updated_at but keep the start of the model wait.
        model &= AgentRunState.queued_at <= cutoff
    return or_(waiting, model)


def _eligible(now, host_id):
    cutoff = now - IDLE_AFTER
    return (
        select(Row, AgentRunState.state_version)
        .join(AgentRunState, AgentRunState.run_id == Row.run_id)
        .where(
            Row.host_id == host_id,
            Row.workspace_id == AgentRunState.workspace_id,
            Row.purpose == "run",
            Row.state == "ready",
            Row.sandbox_id.is_not(None),
            Row.creation_pending.is_(False),
            Row.pause_requested.is_(False),
            Row.holder.is_(None),
            Row.last_used_at <= cutoff,
            Row.expires_at > now,
            AgentRunState.execution_deadline_at > now,
            AgentRunState.worker_task_id.is_(None),
            paused(cutoff),
        )
    )


async def candidates(db, now, host_id, *, include_installed=False):
    rows = await db.execute(
        _eligible(now, host_id).order_by(Row.last_used_at).limit(200)
    )
    return [
        (to_entity(ExecutionSession, row), version)
        for row, version in rows
        if include_installed or not row.environments
    ]


async def saved_digest(db, session):
    run = await db.get(AgentRun, session.run_id)
    if not run or run.workspace_id != session.workspace_id:
        return None
    state = await get_run_state(db, run.id)
    hashes = {}
    if state:
        versions = await version_metadata(
            db, state.project_id, list(state.file_heads.values())
        )
        for path, identity in state.file_heads.items():
            file = versions.get(identity)
            if not file or file.path != path:
                return None
            if not file.deleted and file.role == "work":
                hashes[f"project/{path}"] = file.content_hash
    outputs = await list_conversation_files(db, run)
    if len(hashes) + len(outputs) > 128:
        return None
    if outputs:
        digests = dict(
            (
                await db.execute(
                    select(GeneratedArtifact.id, GeneratedArtifact.content_hash).where(
                        GeneratedArtifact.workspace_id == session.workspace_id,
                        GeneratedArtifact.id.in_(
                            [identity for identity, _, _ in outputs]
                        ),
                    )
                )
            ).all()
        )
        for identity, path, _ in outputs:
            if not digests.get(identity):
                return None
            hashes[f"outputs/{path}"] = digests[identity]
    return hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()


async def _lock_idle(db, now, session, version):
    # Never hold these locks while talking to the guest. A resume, new holder
    # or changed file cursor during the read-only check invalidates the result.
    return await db.scalar(
        _eligible(now, session.host_id)
        .where(
            Row.id == session.id,
            Row.sandbox_id == session.sandbox_id,
            Row.updated_at == session.updated_at,
            AgentRunState.state_version == version,
        )
        .with_for_update(skip_locked=True)
    )


async def reserve_pause(db, now, session, version, holder):
    row = await _lock_idle(db, now, session, version)
    if row is None:
        return False
    # A lost reply is ambiguous. The next holder checks actual state by ID.
    row.pause_requested = True
    row.holder = holder
    row.holder_expires_at = now + timedelta(seconds=30)
    return True


async def mark_closing(db, now, session, version, digest):
    row = await _lock_idle(db, now, session, version)
    if row is None or row.environments or await saved_digest(db, session) != digest:
        return False
    row.state = "closing"
    return True
