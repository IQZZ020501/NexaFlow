"""Read and atomically replace the platform's sandbox domain rules."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.governance.models import SandboxNetworkSettings as NetworkRow
from app.entities.governance.models import SandboxNetworkSettings
from app.infra.db import mapping


async def get(db: AsyncSession) -> SandboxNetworkSettings:
    row = await db.get(NetworkRow, "default", populate_existing=True)
    if row is None:
        return SandboxNetworkSettings()
    return mapping.to_entity(SandboxNetworkSettings, row)


async def save(db: AsyncSession, policy: SandboxNetworkSettings) -> bool:
    if policy.revision == 1:
        db.add(mapping.to_orm(NetworkRow, policy))
        await db.flush()
        return True
    saved = await db.scalar(
        update(NetworkRow)
        .where(NetworkRow.id == policy.id, NetworkRow.revision == policy.revision - 1)
        .values(
            revision=policy.revision,
            rules=policy.rules,
            updated_by_user_id=policy.updated_by_user_id,
            updated_at=policy.updated_at,
        )
        .returning(NetworkRow.id)
    )
    return saved is not None
