"""Atomically admit registered model requests against minute budgets."""

from dataclasses import asdict

from sqlalchemy import and_, delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.governance.models import ModelMinuteUsage
from app.domain.models.registered import RegisteredModel
from app.entities.governance.models import ModelMinuteUsage as MinuteUsage
from app.infra.db.session import database_now
from app.ports.llm import ModelProviderStatusError

MODEL_RATE_LIMITS_KEY = "nexaflow_rate_limits"


async def reserve_model_minute(
    db: AsyncSession, workspace_id: str, model_id: str, token_count: int
) -> bool:
    limits = await db.scalar(select(RegisteredModel.meta[MODEL_RATE_LIMITS_KEY]).where(
        RegisteredModel.id == model_id, RegisteredModel.workspace_id == workspace_id
    ))
    if not isinstance(limits, dict):
        return False
    rpm, tpm = limits.get("rpm"), limits.get("tpm")
    if not rpm and not tpm:
        return False
    now = await database_now(db)
    minute = int(now.timestamp()) // 60

    def limited() -> ModelProviderStatusError:
        return ModelProviderStatusError(
            429, "Model request rate limit exceeded.",
            retry_after=60 - int(now.timestamp()) % 60,
        )

    if tpm and token_count > tpm:
        raise limited()
    counts = ModelMinuteUsage
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    statement = insert(counts).values(**asdict(MinuteUsage(model_id, minute, 1, token_count)))
    conditions = []
    if rpm:
        conditions.append(counts.requests + 1 <= rpm)
    if tpm:
        conditions.append(counts.tokens + token_count <= tpm)
    admitted = await db.execute(statement.on_conflict_do_update(
        index_elements=[counts.model_id, counts.minute],
        set_={"requests": counts.requests + 1, "tokens": counts.tokens + token_count},
        where=and_(*conditions),
    ).returning(counts.model_id))
    if admitted.scalar_one_or_none() is None:
        raise limited()
    return bool(tpm)


async def prune_model_minute_usage(db: AsyncSession) -> None:
    minute = int((await database_now(db)).timestamp()) // 60
    await db.execute(delete(ModelMinuteUsage).where(ModelMinuteUsage.minute < minute - 2))
