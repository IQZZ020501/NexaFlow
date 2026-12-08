# ruff: noqa: F401
from datetime import datetime
from pathlib import Path

from sqlalchemy import and_, delete, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.knowledge.models import (
    KnowledgeAsset as KnowledgeAssetORM,
)
from app.domain.knowledge.models import (
    KnowledgeAttachment as KnowledgeAttachmentORM,
)
from app.domain.knowledge.models import (
    KnowledgeBase as KnowledgeBaseORM,
)
from app.domain.knowledge.models import (
    KnowledgeChunkAsset as KnowledgeChunkAssetORM,
)
from app.domain.knowledge.models import (
    KnowledgeDocument as KnowledgeDocumentORM,
)
from app.domain.knowledge.models import (
    KnowledgeDocumentChunk as KnowledgeDocumentChunkORM,
)
from app.domain.knowledge.models import (
    KnowledgeDocumentCleanup as KnowledgeDocumentCleanupORM,
)
from app.domain.knowledge.models import (
    KnowledgeDocumentParentChunk as KnowledgeDocumentParentChunkORM,
)
from app.domain.knowledge.models import (
    KnowledgeEvaluationCase as KnowledgeEvaluationCaseORM,
)
from app.domain.knowledge.models import (
    KnowledgeStorageCleanup as KnowledgeStorageCleanupORM,
)
from app.domain.knowledge.models import (
    KnowledgeTask as KnowledgeTaskORM,
)
from app.domain.platform.models import ResourcePermission as ResourcePermissionORM
from app.entities.defaults import new_id, utc_now
from app.entities.knowledge import (
    CHUNK_INDEXED_STATUS,
    DOCUMENT_DELETED_STATUS,
    DOCUMENT_INDEXED_STATUS,
    DOCUMENT_STAGED_META_KEY,
    TASK_CANCELLING_STATUS,
    TASK_FAILED_STATUS,
    TASK_QUEUED_STATUS,
    TASK_RUNNING_STATUS,
    VISIBLE_DOCUMENT_STATUSES,
    KnowledgeAsset,
    KnowledgeAttachment,
    KnowledgeBase,
    KnowledgeChunkAsset,
    KnowledgeDocument,
    KnowledgeDocumentChunk,
    KnowledgeDocumentCleanup,
    KnowledgeDocumentParentChunk,
    KnowledgeStorageCleanup,
    KnowledgeTask,
)
from app.entities.workspaces.resource_permissions import ResourcePermission
from app.infra.db.mapping import (
    refresh_entity,
    save,
    to_entity,
    to_orm,
)

_QUERY_KEYWORD_CHUNK_IDS = text(
    (
        Path(__file__).parent.parent.parent
        / "sql"
        / "knowledge"
        / "query_keyword_chunk_ids.sql"
    ).read_text(encoding="utf-8")
)



async def create_knowledge_storage_cleanup(
    db: AsyncSession,
    entity: KnowledgeStorageCleanup,
) -> KnowledgeStorageCleanup:
    model = (
        KnowledgeDocumentCleanupORM if isinstance(entity, KnowledgeDocumentCleanup)
        else KnowledgeStorageCleanupORM
    )
    row = await save(db, model, entity)
    return to_entity(type(entity), row)

async def lock_knowledge_storage_cleanup(
    db: AsyncSession,
    cleanup_id: str,
    *,
    document: bool = False,
) -> KnowledgeStorageCleanup | None:
    model = KnowledgeDocumentCleanupORM if document else KnowledgeStorageCleanupORM
    row = await db.scalar(
        select(model)
        .where(model.id == cleanup_id)
        .with_for_update()
    )
    entity_type = KnowledgeDocumentCleanup if document else KnowledgeStorageCleanup
    return to_entity(entity_type, row) if row else None

async def list_due_knowledge_storage_cleanup_ids(
    db: AsyncSession,
    due_at: datetime,
    limit: int = 100,
    *,
    document: bool = False,
) -> list[str]:
    model = KnowledgeDocumentCleanupORM if document else KnowledgeStorageCleanupORM
    result = await db.scalars(
        select(model.id)
        .where(model.next_attempt_at <= due_at)
        .order_by(model.next_attempt_at, model.id)
        .limit(limit)
    )
    return list(result.all())

async def save_knowledge_storage_cleanup(
    db: AsyncSession,
    entity: KnowledgeStorageCleanup,
) -> None:
    model = (
        KnowledgeDocumentCleanupORM if isinstance(entity, KnowledgeDocumentCleanup)
        else KnowledgeStorageCleanupORM
    )
    await save(db, model, entity)

async def delete_knowledge_storage_cleanup(
    db: AsyncSession,
    cleanup_id: str,
    *,
    document: bool = False,
) -> None:
    model = KnowledgeDocumentCleanupORM if document else KnowledgeStorageCleanupORM
    await db.execute(delete(model).where(model.id == cleanup_id))
