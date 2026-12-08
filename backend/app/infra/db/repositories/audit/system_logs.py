from datetime import datetime

from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.entities.audit.system_logs import SystemLog as SystemLogEntity
from app.infra.db.mapping import to_entity
from app.infra.observability.system_log import SystemLog


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _system_log_filter_clauses(
    *,
    level: str | None = None,
    event: str | None = None,
    status_code: int | None = None,
    user_id: str | None = None,
    search: str | None = None,
    from_date: datetime | None = None,
    to_date: datetime | None = None,
) -> list:
    clauses = []
    if level:
        clauses.append(SystemLog.level == level)
    if event:
        clauses.append(SystemLog.event == event)
    if status_code is not None:
        clauses.append(SystemLog.status_code == status_code)
    if user_id:
        clauses.append(SystemLog.user_id == user_id)
    if search:
        pattern = f"%{_escape_like(search)}%"
        clauses.append(
            or_(
                SystemLog.event.ilike(pattern, escape="\\"),
                SystemLog.message.ilike(pattern, escape="\\"),
                SystemLog.path.ilike(pattern, escape="\\"),
                SystemLog.username.ilike(pattern, escape="\\"),
            )
        )
    if from_date:
        clauses.append(SystemLog.created_at >= from_date)
    if to_date:
        clauses.append(SystemLog.created_at < to_date)
    return clauses


async def list_system_logs(
    db: AsyncSession,
    limit: int,
    offset: int = 0,
    *,
    level: str | None = None,
    event: str | None = None,
    status_code: int | None = None,
    user_id: str | None = None,
    search: str | None = None,
    from_date: datetime | None = None,
    to_date: datetime | None = None,
) -> list[SystemLogEntity]:
    """
    Retrieve system logs with pagination and optional filtering criteria.
    
    Parameters:
        limit (int): Maximum number of logs to return.
        offset (int): Number of logs to skip before collecting results.
        level (str | None): Log level to filter by.
        event (str | None): Event name to filter by.
        status_code (int | None): HTTP status code to filter by.
        user_id (str | None): User identifier to filter by.
        search (str | None): Case-insensitive text to search for in event, message, path, or username.
        from_date (datetime | None): Inclusive lower bound for the log creation date.
        to_date (datetime | None): Exclusive upper bound for the log creation date.
    
    Returns:
        list[SystemLogEntity]: Matching logs ordered from newest to oldest.
    """
    statement = select(SystemLog).where(
        *_system_log_filter_clauses(
            level=level,
            event=event,
            status_code=status_code,
            user_id=user_id,
            search=search,
            from_date=from_date,
            to_date=to_date,
        )
    )

    result = await db.scalars(
        statement
        .order_by(SystemLog.created_at.desc(), SystemLog.id.desc())
        .limit(limit)
        .offset(offset)
    )
    return [to_entity(SystemLogEntity, row) for row in result.all()]


async def count_system_logs(
    db: AsyncSession,
    *,
    level: str | None = None,
    event: str | None = None,
    status_code: int | None = None,
    user_id: str | None = None,
    search: str | None = None,
    from_date: datetime | None = None,
    to_date: datetime | None = None,
) -> int:
    statement = select(func.count()).select_from(SystemLog).where(
        *_system_log_filter_clauses(
            level=level,
            event=event,
            status_code=status_code,
            user_id=user_id,
            search=search,
            from_date=from_date,
            to_date=to_date,
        )
    )
    return int(await db.scalar(statement) or 0)


async def delete_system_logs_before(
    db: AsyncSession,
    cutoff: datetime,
    *,
    batch_size: int = 1000,
) -> int:
    """Delete up to ``batch_size`` system logs strictly older than ``cutoff``."""
    ids = list(
        (
            await db.scalars(
                select(SystemLog.id)
                .where(SystemLog.created_at < cutoff)
                .order_by(SystemLog.created_at.asc(), SystemLog.id.asc())
                .limit(batch_size)
            )
        ).all()
    )
    if not ids:
        return 0
    result = await db.execute(delete(SystemLog).where(SystemLog.id.in_(ids)))
    return int(result.rowcount or len(ids))
