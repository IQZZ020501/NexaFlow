from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.domain.knowledge.bases.permissions import require_knowledge_base_active
from app.domain.knowledge.documents.organization import activate_version
from app.domain.knowledge.storage.cleanup import create_document_cleanup
from app.entities.identity.user import User
from app.entities.knowledge import (
    DOCUMENT_DELETED_STATUS,
    KnowledgeBase,
    KnowledgeDocument,
)
from app.infra.db.repositories.knowledge import repository as knowledge_base_repository


async def delete_knowledge_document(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document: KnowledgeDocument,
    actor: User,
    *, trash_only: bool = False,
) -> str | None:
    knowledge_base = await knowledge_base_repository.lock_knowledge_base(
        db,
        knowledge_base,
    )
    if knowledge_base is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge base not found.")
    require_knowledge_base_active(knowledge_base)
    document = await knowledge_base_repository.get_knowledge_document_by_id(
        db, document.id
    )
    if (
        document is None
        or document.workspace_id != knowledge_base.workspace_id
        or document.knowledge_base_id != knowledge_base.id
        or document.status == DOCUMENT_DELETED_STATUS
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge document not found.")
    if trash_only and document.status != "trashed":
        raise HTTPException(409, "Document changed during move.")
    await knowledge_base_repository.fail_open_document_tasks(
        db,
        knowledge_base,
        document.id,
        "Document deleted before task completed.",
    )

    cleanup_id = await retire_document(db, knowledge_base, document)
    record_audit_log(
        db,
        actor,
        "knowledge_document.delete",
        "knowledge_document",
        document.id,
        document.filename,
        {"knowledge_base_id": knowledge_base.id},
        workspace_id=knowledge_base.workspace_id,
    )
    await db.commit()
    return cleanup_id


async def retire_document(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document: KnowledgeDocument,
) -> str | None:
    """Retire a locked, idle document in the caller's transaction."""
    chunks = await knowledge_base_repository.list_document_chunks(
        db,
        knowledge_base,
        document.id,
    )
    vector_ids = [chunk.vector_id for chunk in chunks if chunk.vector_id]
    asset_object_keys = await knowledge_base_repository.delete_document_assets(
        db,
        document.id,
    )
    normalized_object_key = str(
        (document.meta or {}).get("normalized_artifact_key") or ""
    )
    await knowledge_base_repository.delete_document_chunks(db, document.id)
    document.status = DOCUMENT_DELETED_STATUS
    document.last_error = None
    if document.attachment_id:
        attachment = await knowledge_base_repository.get_knowledge_attachment_by_id(
            db,
            document.attachment_id,
        )
        if attachment is not None:
            attachment.status = "deleted"
            await knowledge_base_repository.save_knowledge_attachment(db, attachment)
    await knowledge_base_repository.save_knowledge_document(db, document)
    return await create_document_cleanup(
        db,
        knowledge_base,
        [document.storage_path, normalized_object_key, *asset_object_keys],
        vector_ids,
    )


async def set_knowledge_document_active(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document: KnowledgeDocument,
    actor: User,
    is_active: bool,
) -> KnowledgeDocument:
    knowledge_base = await knowledge_base_repository.lock_knowledge_base(
        db,
        knowledge_base,
    )
    if knowledge_base is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge base not found.")
    require_knowledge_base_active(knowledge_base)
    document = await knowledge_base_repository.get_knowledge_document_by_id(
        db,
        document.id,
    )
    if (
        document is None
        or document.workspace_id != knowledge_base.workspace_id
        or document.knowledge_base_id != knowledge_base.id
        or document.status == DOCUMENT_DELETED_STATUS
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge document not found.")
    if document.status == "trashed":
        raise HTTPException(404, "Knowledge document not found.")
    if is_active and (document.meta or {}).get("replaces_document_id"):
        raise HTTPException(status.HTTP_409_CONFLICT, "Replacement is not indexed yet.")
    if document.is_active == is_active:
        return document

    if is_active:
        await activate_version(db, knowledge_base, document)
    document.is_active = is_active
    await knowledge_base_repository.save_knowledge_document(db, document)
    record_audit_log(
        db,
        actor,
        "knowledge_document.activate" if is_active else "knowledge_document.deactivate",
        "knowledge_document",
        document.id,
        document.filename,
        {"knowledge_base_id": knowledge_base.id},
        workspace_id=knowledge_base.workspace_id,
    )
    await db.commit()
    return document
