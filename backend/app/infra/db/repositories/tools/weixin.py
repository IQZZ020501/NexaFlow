from datetime import timedelta

from sqlalchemy import delete, or_, select, update
from sqlalchemy.orm import aliased

from app.domain.agents.models import Agent, AgentPublicationVersion
from app.domain.platform.models import User, Workspace, WorkspaceMembership
from app.domain.tools.integrations.models import IntegrationConnection
from app.domain.tools.integrations.models import WeixinChannel as Row
from app.entities.defaults import new_id
from app.entities.tools.weixin import WeixinChannel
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


async def choices(db, workspace_id, user_id):
    version = AgentPublicationVersion
    name = version.configuration_snapshot["name"].as_string()
    result = await db.execute(
        select(Agent.id, name)
        .select_from(Agent)
        .join(version, version.id == Agent.current_published_version_id)
        .join(User, User.id == version.published_by_user_id)
        .where(
            Agent.workspace_id == workspace_id,
            Agent.app_type == "agent",
            Agent.published.is_(True),
            Agent.status == "active",
            version.agent_id == Agent.id,
            version.workspace_id == workspace_id,
            User.is_active.is_(True),
            _member(User),
            or_(
                Agent.publication_scope == "workspace",
                (Agent.publication_scope == "private")
                & (Agent.created_by_user_id == user_id)
                & (Agent.published_by_user_id == user_id),
            ),
        )
        .order_by(name, Agent.id)
    )
    return [{"id": key, "name": label} for key, label in result if label]


async def for_connection(db, connection_id):
    row = await db.scalar(select(Row).where(Row.connection_id == connection_id))
    return mapping.to_entity(WeixinChannel, row) if row else None


async def remove(db, connection_id):
    await db.execute(delete(Row).where(Row.connection_id == connection_id))


async def add(db, channel):
    db.add(mapping.to_orm(Row, channel))
    await db.flush()


async def claim(db, limit):
    now = await database_now(db)
    ids = (
        select(Row.id)
        .where(Row.lease_until <= now)
        .order_by(Row.lease_until, Row.id)
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    rows = await db.scalars(
        update(Row)
        .where(Row.id.in_(ids), Row.lease_until <= now)
        .values(lease_id=new_id(), lease_until=now + timedelta(seconds=120))
        .returning(Row)
    )
    return [mapping.to_entity(WeixinChannel, row) for row in rows]


async def current(db, channel, *, lock=False):
    query = select(Row.id).where(
        Row.id == channel.id,
        Row.lease_id == channel.lease_id,
        Row.lease_until > await database_now(db),
    )
    return bool(await db.scalar(query.with_for_update() if lock else query))


async def checkpoint(db, channel, *, delay=None):
    now = await database_now(db)
    values = {
        "state_ciphertext": channel.state_ciphertext,
        "last_error": channel.last_error,
    }
    if delay is not None:
        values.update(lease_id=None, lease_until=now + timedelta(seconds=delay))
    return await db.scalar(
        update(Row)
        .where(
            Row.id == channel.id,
            Row.lease_id == channel.lease_id,
            Row.lease_until > now,
        )
        .values(**values)
        .returning(Row.id)
    )


async def can_run(db, channel_id, run):
    connection = IntegrationConnection
    publisher = aliased(User)
    return bool(
        await db.scalar(
            select(Row.id)
            .join(connection, connection.id == Row.connection_id)
            .join(User, User.id == connection.user_id)
            .join(Workspace, Workspace.id == connection.workspace_id)
            .join(Agent, Agent.id == Row.agent_id)
            .join(publisher, publisher.id == Agent.published_by_user_id)
            .where(
                Row.id == channel_id,
                Row.agent_id == run.agent_id,
                connection.workspace_id == run.workspace_id,
                connection.user_id == run.consumer_id,
                connection.status == "connected",
                connection.provider == "weixin",
                Agent.workspace_id == run.workspace_id,
                Agent.published.is_(True),
                Agent.status == "active",
                Agent.current_published_version_id == run.agent_publication_version_id,
                User.is_active.is_(True),
                User.must_change_password.is_(False),
                Workspace.status == "active",
                _member(User),
                publisher.id == run.execution_user_id,
                publisher.is_active.is_(True),
                _member(publisher),
            )
        )
    )
