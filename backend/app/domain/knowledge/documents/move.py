"""Move one document, including its parse artifacts, between editable bases."""

import asyncio
from dataclasses import replace

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.domain.knowledge.bases.permissions import require_knowledge_base_permission
from app.domain.knowledge.bases.service import get_knowledge_base
from app.domain.knowledge.documents.lifecycle import retire_document
from app.domain.knowledge.documents.service import (
    document_to_response,
    ensure_folders,
    knowledge_object_storage,
)
from app.domain.knowledge.storage.cleanup import create_document_cleanup
from app.domain.knowledge.tasks.orchestration import (
    get_conflicting_open_task,
    get_knowledge_document,
)
from app.entities.defaults import new_id, utc_now
from app.entities.identity.user import User
from app.entities.knowledge import (
    CHUNK_INDEXED_STATUS,
    CHUNK_PREVIEW_STATUS,
    DOCUMENT_INDEX_FAILED_STATUS,
    DOCUMENT_INDEXED_STATUS,
    DOCUMENT_PARSE_FAILED_STATUS,
    DOCUMENT_PARSED_STATUS,
    TASK_EVALUATE,
    TASK_INDEX,
    TASK_REBUILD_INDEX,
    KnowledgeAsset,
    KnowledgeAttachment,
    KnowledgeBase,
    KnowledgeDocument,
    KnowledgeDocumentChunk,
)
from app.infra.config.settings import Settings
from app.infra.db.repositories.knowledge import repository as repo
from app.infra.storage.object_storage import ObjectStorage
from app.ports.vector_store import VectorChunk, build_vector_store
from app.schemas.knowledge import (
    KnowledgeDocumentMoveRequest,
    KnowledgeDocumentResponse,
)


async def _copy_object(
    storage: ObjectStorage, source: str, target: str, expected_size: int | None
) -> None:
    size = (await asyncio.to_thread(storage.stat, source)).size_bytes
    if expected_size is not None and size != expected_size:
        raise OSError("Unexpected source object size.")

    async def blocks():
        reader = storage.read_chunks(source)
        while block := await asyncio.to_thread(next, reader, None):
            yield block

    if await storage.put_chunks(target, blocks(), size) != size:
        raise OSError("Incomplete knowledge document copy.")


async def _check_move(
    db: AsyncSession,
    source: KnowledgeBase,
    target: KnowledgeBase,
    document_id: str,
    actor: User,
) -> KnowledgeDocument:
    for base in (source, target):
        await require_knowledge_base_permission(db, base, actor, {"edit"})
    document = await get_knowledge_document(db, source, document_id)
    if document.meta.get("replaces_document_id"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Replacement is not indexed yet.")
    if document.status not in {
        "uploaded",
        DOCUMENT_PARSE_FAILED_STATUS,
        DOCUMENT_PARSED_STATUS,
        DOCUMENT_INDEXED_STATUS,
        DOCUMENT_INDEX_FAILED_STATUS,
    } or await get_conflicting_open_task(db, source, TASK_INDEX, document.id):
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Knowledge task is already running."
        )
    for task_type in (TASK_REBUILD_INDEX, TASK_EVALUATE):
        if await repo.get_open_knowledge_task(db, target, task_type, None):
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Knowledge task is already running."
            )
    if await repo.document_name_exists(db, target, document.filename, document.meta.get("folder", "")):
        raise HTTPException(status.HTTP_409_CONFLICT, "Target document already exists.")
    return document


async def move_knowledge_document(
    db: AsyncSession,
    workspace_id: str,
    source_id: str,
    document_id: str,
    payload: KnowledgeDocumentMoveRequest,
    actor: User,
    settings: Settings,
) -> tuple[KnowledgeDocumentResponse, str | None]:
    target_id = payload.target_knowledge_base_id
    if source_id == target_id:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, "Choose another knowledge base."
        )
    source = await get_knowledge_base(db, workspace_id, source_id)
    target = await get_knowledge_base(db, workspace_id, target_id)
    original = await _check_move(db, source, target, document_id, actor)
    indexed = original.status == DOCUMENT_INDEXED_STATUS
    copy_vectors = (
        indexed
        and bool(source.embedding_model_id)
        and (source.embedding_model_id == target.embedding_model_id)
        and original.meta.get("indexed_model_id", source.embedding_model_id) == target.embedding_model_id
    )
    if indexed and not copy_vectors and not payload.allow_vector_reset:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Knowledge embedding models differ."
        )

    chunks = await repo.list_document_chunks(db, source, document_id)
    assets = await repo.list_document_assets(db, source, document_id)
    if indexed and (
        not chunks
        or (
            copy_vectors
            and any(
                chunk.status != CHUNK_INDEXED_STATUS or not chunk.vector_id
                for chunk in chunks
            )
        )
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "Source vectors are incomplete.")

    new_document_id = new_id()
    attachment_id = new_id()
    prefix = f"{workspace_id}/{target_id}"
    file_key = f"{prefix}/attachments/{attachment_id}/{original.filename}"
    objects: dict[str, tuple[str, int | None]] = {
        file_key: (original.storage_path, original.size_bytes)
    }
    meta = dict(original.meta)
    meta.pop("version_group", None)
    if normalized := meta.get("normalized_artifact_key"):
        key = f"{prefix}/normalized/{new_document_id}/{new_id()}.md"
        objects[key] = (normalized, None)
        meta["normalized_artifact_key"] = key
    new_assets = {}
    for asset in assets:
        asset_id = new_id()
        key = f"{prefix}/assets/{new_document_id}/{asset_id}/{asset.filename}"
        objects[key] = (asset.object_key, asset.size_bytes)
        new_assets[asset.id] = replace(
            asset,
            id=asset_id,
            document_id=new_document_id,
            knowledge_base_id=target_id,
            object_key=key,
        )

    chunk_ids = {chunk.id: new_id() for chunk in chunks}
    # A crash or rollback must leave a durable cleanup for every provisional key.
    provisional = await create_document_cleanup(
        db, target, list(objects), list(chunk_ids.values()) if copy_vectors else []
    )
    await db.commit()
    if not provisional or not await repo.lock_knowledge_storage_cleanup(
        db, provisional, document=True
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "Document changed during move.")

    storage = knowledge_object_storage(settings)
    for key, (old_key, size) in objects.items():
        await _copy_object(storage, old_key, key, size)

    # Lock in a stable order even for simultaneous A -> B and B -> A requests.
    locked_bases = {}
    for base in sorted((source, target), key=lambda item: item.id):
        locked = await repo.lock_knowledge_base(db, base)
        if locked is None or locked.workspace_id != workspace_id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge base not found.")
        if (
            locked.embedding_model_id != base.embedding_model_id
            or locked.status != base.status
        ):
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Document changed during move."
            )
        locked_bases[base.id] = locked
    current = await _check_move(
        db, locked_bases[source_id], locked_bases[target_id], document_id, actor
    )
    if current != original:
        raise HTTPException(status.HTTP_409_CONFLICT, "Document changed during move.")

    await ensure_folders(db, locked_bases[target_id], {meta.get("folder", "")})
    attachment = KnowledgeAttachment(
        id=attachment_id,
        workspace_id=workspace_id,
        knowledge_base_id=target_id,
        filename=original.filename,
        content_type=original.content_type,
        size_bytes=original.size_bytes,
        object_key=file_key,
        content_hash=meta.get("content_hash"),
        status="consumed",
        created_by_user_id=actor.id,
    )
    await repo.create_knowledge_attachment(db, attachment)
    new_status = original.status
    if (
        not copy_vectors
        and chunks
        and (indexed or original.status == DOCUMENT_INDEX_FAILED_STATUS)
    ):
        new_status = DOCUMENT_PARSED_STATUS
    moved = replace(
        original,
        id=new_document_id,
        attachment_id=attachment_id,
        knowledge_base_id=target_id,
        storage_path=file_key,
        meta=meta,
        status=new_status,
        updated_at=utc_now(),
        last_error=None
        if new_status == DOCUMENT_PARSED_STATUS
        else original.last_error,
    )
    await repo.create_knowledge_document(db, moved)
    await _copy_segments(
        db, settings, source, target, original, moved, chunks, chunk_ids, new_assets
    )

    cleanup_id = await retire_document(db, source, original)
    await repo.delete_knowledge_storage_cleanup(db, provisional, document=True)
    record_audit_log(
        db,
        actor,
        "knowledge_document.move",
        "knowledge_document",
        document_id,
        original.filename,
        {
            "knowledge_base_id": source_id,
            "target_knowledge_base_id": target_id,
            "target_document_id": moved.id,
            "vectors_copied": copy_vectors,
        },
        workspace_id=workspace_id,
    )
    await db.commit()
    return document_to_response(moved, len(chunks)), cleanup_id


async def _copy_segments(
    db: AsyncSession,
    settings: Settings,
    source: KnowledgeBase,
    target: KnowledgeBase,
    original: KnowledgeDocument,
    moved: KnowledgeDocument,
    chunks: list[KnowledgeDocumentChunk],
    chunk_ids: dict[str, str],
    new_assets: dict[str, KnowledgeAsset],
) -> None:
    copy_vectors = moved.status == DOCUMENT_INDEXED_STATUS
    target_id = target.id
    parents = await repo.list_parent_chunks_by_ids(
        db, source, {chunk.parent_id for chunk in chunks if chunk.parent_id}
    )
    parent_ids = {parent.id: new_id() for parent in parents}
    new_parents = [
        replace(
            parent,
            id=parent_ids[parent.id],
            document_id=moved.id,
            knowledge_base_id=target_id,
        )
        for parent in parents
    ]
    new_chunks = [
        replace(
            chunk,
            id=chunk_ids[chunk.id],
            document_id=moved.id,
            knowledge_base_id=target_id,
            parent_id=parent_ids[chunk.parent_id] if chunk.parent_id else None,
            vector_id=chunk_ids[chunk.id] if copy_vectors else None,
            status=CHUNK_INDEXED_STATUS if copy_vectors else CHUNK_PREVIEW_STATUS,
        )
        for chunk in chunks
    ]
    links = (
        await repo.list_chunk_assets(db, source, set(chunk_ids)) if new_assets else []
    )
    await repo.replace_document_chunks(
        db,
        target,
        moved.id,
        new_parents,
        new_chunks,
        list(new_assets.values()),
        [
            (chunk_ids[link.chunk_id], new_assets[asset.id].id, link.asset_index)
            for link, asset in links
        ],
    )
    if copy_vectors:
        vectors = {
            old.vector_id: VectorChunk(
                id=new.id,
                document_id=moved.id,
                document_filename=moved.filename,
                chunk_index=new.chunk_index,
                content=new.search_text or new.content,
                document_metadata={**moved.meta, "content_type": moved.content_type},
            )
            for old, new in zip(chunks, new_chunks, strict=True)
            if old.vector_id
        }
        if len(vectors) != len(chunks):
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Source vectors are incomplete."
            )
        await asyncio.to_thread(
            build_vector_store(settings).copy_vectors,
            moved.workspace_id,
            source.id,
            original.id,
            target.id,
            vectors,
        )
