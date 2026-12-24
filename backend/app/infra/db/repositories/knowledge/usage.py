from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.knowledge.models import KnowledgeDocument as Document
from app.domain.knowledge.models import KnowledgeDocumentChunk as Chunk
from app.domain.knowledge.models import KnowledgeQueryUsage as Usage
from app.entities.knowledge import KnowledgeBase
from app.entities.knowledge.models import KnowledgeQueryUsage
from app.infra.db.mapping import to_orm


async def append_usage(
    db: AsyncSession, events: list[KnowledgeQueryUsage], since: datetime
) -> None:
    await db.execute(
        delete(Usage).where(
            Usage.workspace_id == events[0].workspace_id,
            Usage.knowledge_base_id.in_([event.knowledge_base_id for event in events]),
            Usage.created_at < since,
        )
    )
    db.add_all(to_orm(Usage, event) for event in events)


async def usage_summary(
    db: AsyncSession, base: KnowledgeBase, user_id: str, since: datetime
) -> dict:
    scope = (
        Usage.workspace_id == base.workspace_id,
        Usage.knowledge_base_id == base.id,
        Usage.created_at >= since,
    )
    documents = (
        Document.workspace_id == base.workspace_id,
        Document.knowledge_base_id == base.id,
        Document.status.not_in(["deleted", "trashed"]),
        Document.meta["staged"].as_boolean().is_not(True),
    )
    total, hits, average = (
        await db.execute(
            select(
                func.count(),
                func.count(Usage.first_document_id),
                func.avg(Usage.duration_ms),
            ).where(*scope)
        )
    ).one()
    top = await db.execute(
        select(Document.id, Document.filename, func.count().label("count"))
        .join(Usage, Usage.first_document_id == Document.id)
        .where(*scope, *documents)
        .group_by(Document.id, Document.filename)
        .order_by(func.count().desc(), Document.id)
        .limit(10)
    )
    missed = await db.execute(
        select(Usage.missed_query.label("question"), func.count().label("count"))
        .where(*scope, Usage.user_id == user_id, Usage.missed_query.is_not(None))
        .group_by(Usage.missed_query)
        .order_by(func.count().desc(), func.max(Usage.created_at).desc())
        .limit(20)
    )
    tokens = await db.scalar(
        select(func.sum(Chunk.token_count))
        .join(Document, Chunk.document_id == Document.id)
        .where(
            *documents,
            Document.is_active.is_(True),
            Document.status == "indexed",
            func.coalesce(Document.meta["indexed_model_id"].as_string(), base.embedding_model_id) == base.embedding_model_id,
            Chunk.status == "indexed",
            Chunk.meta["disabled"].as_boolean().is_not(True),
            Chunk.knowledge_base_id == base.id,
            Chunk.workspace_id == base.workspace_id,
        )
    )
    return {
        "queries": total,
        "hits": hits,
        "average_ms": round(average or 0, 1),
        "indexed_tokens": tokens or 0,
        "documents": top.mappings().all(),
        "misses": missed.mappings().all(),
    }
