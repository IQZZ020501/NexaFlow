"""Edit retrieval chunks without mutating the original document or Markdown."""

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.domain.knowledge.bases.permissions import require_knowledge_base_permission
from app.domain.knowledge.documents.parsing import chunk_token_count
from app.domain.knowledge.storage.cleanup import create_document_cleanup
from app.domain.knowledge.tasks.orchestration import (
    chunk_search_text,
    get_conflicting_open_task,
    get_knowledge_document,
    queue_knowledge_task,
)
from app.entities.defaults import new_id, to_app_timezone, utc_now
from app.entities.identity.user import User
from app.entities.knowledge import TASK_INDEX, KnowledgeBase, KnowledgeDocumentChunk
from app.infra.db.repositories.knowledge import documents as files
from app.infra.db.repositories.knowledge import repository as repo
from app.schemas.knowledge.contracts import KnowledgeChunkEditRequest


async def edit_chunks(
    db: AsyncSession,
    base: KnowledgeBase,
    document_id: str,
    actor: User,
    request: KnowledgeChunkEditRequest,
) -> str | None:
    locked = await repo.lock_knowledge_base(db, base)
    if not locked or locked.workspace_id != base.workspace_id:
        raise HTTPException(404, "Knowledge base not found.")
    await require_knowledge_base_permission(db, locked, actor, {"edit"})
    doc = await get_knowledge_document(db, locked, document_id)
    if doc.status not in {"indexed", "parsed", "index_failed"} or (
        await get_conflicting_open_task(db, locked, TASK_INDEX, document_id)
    ):
        raise HTTPException(409, "Knowledge task is already running.")
    if to_app_timezone(doc.updated_at) != to_app_timezone(request.updated_at):
        raise HTTPException(409, "Document changed during edit.")
    chunks = await files.list_document_chunks(db, locked, doc.id)
    index = next(
        (i for i, chunk in enumerate(chunks) if chunk.id == request.chunk_id), None
    )
    if index is None:
        raise HTTPException(404, "Knowledge document not found.")
    selected = chunks[index]
    action = request.action
    changed: list[KnowledgeDocumentChunk] = []
    removed = None
    affected_parents = {selected.parent_id}
    if action == "delete":
        if len(chunks) == 1:
            raise HTTPException(409, "Keep at least one chunk.")
        removed = chunks.pop(index)
    elif action in {"enable", "disable"}:
        selected.meta = {**selected.meta, "disabled": action == "disable"}
        await files.save_knowledge_document_chunk(db, selected)
    else:
        if not request.content.strip():
            raise HTTPException(422, "Chunk content is required.")
        if action == "merge":
            if index + 1 >= len(chunks) or chunks[index + 1].id != request.next_id:
                raise HTTPException(409, "Document changed during edit.")
            removed = chunks.pop(index + 1)
            affected_parents.add(removed.parent_id)
            if (
                selected.kind == "qa"
                or removed.kind == "qa"
                or selected.meta.get("disabled")
                or removed.meta.get("disabled")
            ):
                raise HTTPException(409, "Cannot merge these chunks.")
        if action != "add":
            selected.content = request.content.strip()
            if selected.kind == "qa":
                if not request.question.strip():
                    raise HTTPException(422, "Chunk content is required.")
                selected.meta = {**selected.meta, "question": request.question.strip()}
            changed.append(selected)
        if action in {"add", "split"}:
            content = request.content if action == "add" else request.second
            if not content.strip() or (action == "split" and selected.kind == "qa"):
                raise HTTPException(422, "Chunk content is required.")
            if selected.kind == "qa" and not request.question.strip():
                raise HTTPException(422, "Chunk content is required.")
            extra = KnowledgeDocumentChunk(
                id=new_id(),
                workspace_id=locked.workspace_id,
                knowledge_base_id=locked.id,
                document_id=doc.id,
                chunk_index=index + 1,
                content=content.strip(),
                kind=selected.kind,
                meta={"question": request.question.strip()}
                if selected.kind == "qa"
                else {},
            )
            if action == "split" and selected.meta.get("disabled"):
                extra.meta["disabled"] = True
            chunks.insert(index + 1, extra)
            changed.append(extra)

    if removed:
        if await files.list_chunk_assets(db, locked, {removed.id}):
            raise HTTPException(409, "Chunk contains linked images.")
        await files.remove_chunk(db, removed)
        if removed.vector_id:
            await create_document_cleanup(db, locked, [], [removed.vector_id])

    # A parent window would still expose the original text of edited or muted children.
    # Detach all siblings of that section, keeping unrelated sections hierarchical.
    if action != "add":
        affected_parents.discard(None)
        for chunk in chunks:
            if chunk.parent_id in affected_parents:
                chunk.parent_id = chunk.start_offset = chunk.end_offset = None
                await files.save_knowledge_document_chunk(db, chunk)

    # Move in reverse on insertion to avoid transient duplicate document/index pairs.
    ordered = list(enumerate(chunks))
    if action in {"add", "split"}:
        ordered.reverse()
    for position, chunk in ordered:
        if chunk.chunk_index != position:
            chunk.chunk_index = position
            await files.save_knowledge_document_chunk(db, chunk)
    for chunk in changed:
        chunk.char_count = len(chunk.content)
        chunk.token_count = chunk_token_count(chunk.content)
        chunk.search_text = chunk_search_text(doc, None, chunk)
        chunk.status = "preview"
        await files.save_knowledge_document_chunk(db, chunk)
    doc.updated_at = utc_now()
    doc.meta = {**doc.meta, "edited_chunks": True}
    await files.save_knowledge_document(db, doc)
    task_id = None
    if changed and doc.status == "indexed":
        if (
            doc.meta.get("indexed_model_id", base.embedding_model_id)
            != locked.embedding_model_id
        ):
            raise HTTPException(409, "Knowledge embedding models differ.")
        task = await queue_knowledge_task(
            db,
            locked,
            doc,
            TASK_INDEX,
            actor,
            {"changed_chunk_ids": [chunk.id for chunk in changed]},
        )
        task_id = task.id
    record_audit_log(
        db,
        actor,
        "knowledge_document.edit_chunks",
        "knowledge_document",
        doc.id,
        doc.filename,
        {"action": action, "chunk_id": selected.id},
        workspace_id=locked.workspace_id,
    )
    await db.commit()
    return task_id
