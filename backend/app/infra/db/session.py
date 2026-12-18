from collections.abc import AsyncGenerator
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool, StaticPool

from app.entities.defaults import utc_now
from app.infra.config.settings import Settings

_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None
WORKER_DB_POOL_SIZE = 4
WORKER_DB_MAX_OVERFLOW = 8


def worker_db_pool_limits(settings: Settings) -> tuple[int, int]:
    return (
        min(WORKER_DB_POOL_SIZE, settings.db_pool_size),
        min(WORKER_DB_MAX_OVERFLOW, settings.db_max_overflow),
    )


def configure_database(settings: Settings, *, worker_process: bool = False) -> None:
    global _engine, _session_factory

    kwargs = {}
    if settings.database_url == "sqlite+aiosqlite:///:memory:":
        if worker_process:
            raise ValueError(
                "Celery workers cannot use in-memory SQLite; use a file-backed database URL."
            )
        kwargs = {
            "connect_args": {"check_same_thread": False},
            "poolclass": StaticPool,
        }
    elif settings.database_url.startswith("postgresql+psycopg://"):
        kwargs["connect_args"] = {
            "application_name": "nexaflow-worker" if worker_process else "nexaflow-api",
            # Persistence and immutable snapshot fingerprints stay canonical;
            # public schemas render these instants in China Standard Time.
            "options": "-c timezone=UTC",
        }
        kwargs["pool_pre_ping"] = True
        kwargs["pool_recycle"] = settings.db_pool_recycle
        if worker_process:
            kwargs["pool_size"], kwargs["max_overflow"] = worker_db_pool_limits(settings)
        else:
            kwargs["pool_size"] = settings.db_pool_size
            kwargs["max_overflow"] = settings.db_max_overflow
    elif worker_process:
        # Autoscaled worker processes should not retain idle connections.
        kwargs["poolclass"] = NullPool

    _engine = create_async_engine(settings.database_url, **kwargs)
    _session_factory = async_sessionmaker(
        bind=_engine, autoflush=False, expire_on_commit=False,
        info={"web_search_enabled": bool(settings.searxng_url)},
    )


def get_engine() -> AsyncEngine:
    if _engine is None:
        configure_database(Settings.from_env())
    if _engine is None:
        raise RuntimeError("Database engine is unavailable.")
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    if _session_factory is None:
        configure_database(Settings.from_env())
    if _session_factory is None:
        raise RuntimeError("Database session factory is unavailable.")
    return _session_factory


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with get_session_factory()() as session:
        yield session


async def database_now(db: AsyncSession) -> datetime:
    """Use the same authoritative clock across workers on different hosts."""
    if isinstance(db, AsyncSession) and db.get_bind().dialect.name == "postgresql":
        now = await db.scalar(select(func.statement_timestamp()))
        if isinstance(now, datetime):
            return now
        raise RuntimeError("PostgreSQL did not return its current time.")
    return utc_now()
