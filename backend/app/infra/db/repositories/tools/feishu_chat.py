"""Owner-bound bot subscriptions and the reply outbox. No message bodies."""

from datetime import timedelta

from sqlalchemy import and_, delete, or_, select, update
from sqlalchemy.orm import aliased

from app.domain.agents.models import (
    AGENT_RUN_ACTIVE_STATUSES,
    Agent,
    AgentPublicationVersion,
    AgentRunState,
)
from app.domain.platform.models import User, Workspace, WorkspaceMembership
from app.domain.tools.integrations.models import (
    FeishuChat,
    FeishuReply,
    IntegrationConnection,
)
from app.entities.defaults import utc_now
from app.entities.tools import integrations as entities
from app.infra.db import mapping
from app.infra.db.session import database_now


def _member(user):
    return or_(
        user.is_global_admin.is_(True),
        select(WorkspaceMembership.id)
        .where(
            WorkspaceMembership.workspace_id == Agent.workspace_id,
            WorkspaceMembership.user_id == user.id,
        )
        .exists(),
    )


def _published(user_id):
    return and_(
        Agent.app_type == "agent",
        Agent.published.is_(True),
        Agent.status == "active",
        Agent.current_published_version_id.is_not(None),
        or_(
            Agent.publication_scope == "workspace",
            and_(
                Agent.publication_scope == "private",
                Agent.created_by_user_id == user_id,
                Agent.published_by_user_id == user_id,
            ),
        ),
    )


async def choices(db, workspace_id, user_id):
    version = AgentPublicationVersion
    name = version.configuration_snapshot["name"].as_string()
    rows = await db.execute(
        select(Agent.id, name)
        .select_from(Agent)
        .join(
            version,
            and_(
                version.id == Agent.current_published_version_id,
                version.agent_id == Agent.id,
                version.workspace_id == workspace_id,
            ),
        )
        .join(User, User.id == version.published_by_user_id)
        .where(
            Agent.workspace_id == workspace_id,
            _published(user_id),
            User.is_active.is_(True),
            _member(User),
        )
        .order_by(name, Agent.id)
    )
    return [{"id": key, "name": label} for key, label in rows if label]


async def for_connection(db, connection_id):
    row = await db.scalar(
        select(FeishuChat).where(FeishuChat.connection_id == connection_id)
    )
    return mapping.to_entity(entities.FeishuChat, row) if row else None


async def remove(db, connection_id):
    await db.execute(
        delete(FeishuChat).where(FeishuChat.connection_id == connection_id)
    )


async def replace(db, binding):
    await remove(db, binding.connection_id)
    db.add(mapping.to_orm(FeishuChat, binding))
    await db.flush()


def _active():
    account = IntegrationConnection
    publisher = aliased(User)
    return (
        select(FeishuChat)
        .join(account, account.id == FeishuChat.connection_id)
        .join(Agent, Agent.id == FeishuChat.agent_id)
        .join(User, User.id == account.user_id)
        .join(Workspace, Workspace.id == account.workspace_id)
        .join(publisher, publisher.id == Agent.published_by_user_id)
        .where(
            Workspace.status == "active",
            publisher.is_active.is_(True),
            _member(publisher),
            account.provider == "feishu",
            account.status == "connected",
            account.application_revision == 0,
            account.generation == FeishuChat.generation,
            or_(
                account.refreshable.is_(True),
                account.access_expires_at.is_(None),
                account.access_expires_at > utc_now(),
            ),
            Agent.workspace_id == account.workspace_id,
            _published(account.user_id),
            User.is_active.is_(True),
            User.must_change_password.is_(False),
            _member(User),
        )
    )


async def claim(db, lease_id, online):
    """One API process per app, including during rolling restarts."""
    now = await database_now(db)
    rows = await db.scalars(
        _active()
        .where(
            or_(
                FeishuChat.lease_id == lease_id,
                FeishuChat.lease_until.is_(None),
                FeishuChat.lease_until <= now,
            )
        )
        .order_by(FeishuChat.id)
        .with_for_update(of=FeishuChat)
    )
    result = []
    for row in rows:
        row.lease_id = lease_id
        row.lease_until = now + timedelta(seconds=30)
        row.online = row.id in online
        result.append(mapping.to_entity(entities.FeishuChat, row))
    await db.flush()
    return result


async def release(db, lease_id):
    await db.execute(
        update(FeishuChat)
        .where(FeishuChat.lease_id == lease_id)
        .values(lease_id=None, lease_until=None, online=False)
    )


async def current(db, binding_id, *, lease_id=None, lock=False):
    query = _active().where(FeishuChat.id == binding_id)
    if lease_id is not None:
        query = query.where(
            FeishuChat.lease_id == lease_id,
            FeishuChat.lease_until > await database_now(db),
        )
    if lock:
        query = query.with_for_update(of=FeishuChat)
    row = await db.scalar(query.execution_options(populate_existing=True))
    return mapping.to_entity(entities.FeishuChat, row) if row else None


async def can_run(db, binding_id, run):
    return bool(
        await db.scalar(
            _active()
            .with_only_columns(FeishuChat.id)
            .where(
                FeishuChat.id == binding_id,
                FeishuChat.agent_id == run.agent_id,
                Agent.current_published_version_id == run.agent_publication_version_id,
                IntegrationConnection.user_id == run.consumer_id,
                IntegrationConnection.workspace_id == run.workspace_id,
            )
        )
    )


async def add_reply(db, reply):
    db.add(mapping.to_orm(FeishuReply, reply))
    await db.flush()


async def ready_replies(db, bindings):
    return list(
        await db.scalars(
            select(FeishuReply.run_id)
            .join(AgentRunState, AgentRunState.run_id == FeishuReply.run_id)
            .where(
                FeishuReply.binding_id.in_(bindings),
                AgentRunState.status.notin_(AGENT_RUN_ACTIVE_STATUSES),
            )
            .order_by(
                FeishuReply.first_attempt_at.asc().nulls_first(), FeishuReply.run_id
            )
            .limit(64)
        )
    )


async def begin_reply(db, run_id):
    row = await db.get(FeishuReply, run_id, with_for_update=True)
    if not row:
        return None
    if row.first_attempt_at is None:
        row.first_attempt_at = utc_now()
        await db.flush()
    return mapping.to_entity(entities.FeishuReply, row)


async def finish_reply(db, run_id):
    await db.execute(delete(FeishuReply).where(FeishuReply.run_id == run_id))
