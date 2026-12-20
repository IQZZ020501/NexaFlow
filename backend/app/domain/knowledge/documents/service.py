"""Knowledge documents and attachments."""

import asyncio
import hashlib
from pathlib import Path

from fastapi import HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.domain.knowledge.bases.permissions import require_knowledge_base_active
from app.domain.knowledge.documents.parsing import SUPPORTED_DOCUMENT_EXTENSIONS
from app.entities.defaults import new_id
from app.entities.identity.user import User
from app.entities.knowledge import (
    DOCUMENT_DELETED_STATUS,
    DOCUMENT_STAGED_META_KEY,
    KnowledgeAttachment,
    KnowledgeBase,
    KnowledgeDocument,
)
from app.infra.config.settings import Settings
from app.infra.db.repositories.knowledge import repository as knowledge_base_repository
from app.infra.storage.object_storage import (
    EmptyObjectError,
    ObjectStorage,
    ObjectTooLargeError,
    create_object_storage,
)
from app.schemas.knowledge import (
    KnowledgeAttachmentResponse,
    KnowledgeDocumentCreateRequest,
    KnowledgeDocumentResponse,
)

DOCUMENT_UPLOADED_STATUS = "uploaded"
MAX_DOCUMENT_UPLOAD_BYTES = 100 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 1024 * 1024
DEFAULT_DOCUMENT_META = {
    "allow_download": True,
    "security_level": "PUBLIC",
    DOCUMENT_STAGED_META_KEY: False,
}


def attachment_to_response(attachment: KnowledgeAttachment) -> KnowledgeAttachmentResponse:
    return KnowledgeAttachmentResponse(
        id=attachment.id,
        workspace_id=attachment.workspace_id,
        knowledge_base_id=attachment.knowledge_base_id,
        filename=attachment.filename,
        content_type=attachment.content_type,
        size_bytes=attachment.size_bytes,
        status=attachment.status,
        created_by_user_id=attachment.created_by_user_id,
        created_at=attachment.created_at,
        updated_at=attachment.updated_at,
    )


def document_to_response(
    document: KnowledgeDocument,
    chunk_count: int = 0,
) -> KnowledgeDocumentResponse:
    return KnowledgeDocumentResponse(
        id=document.id,
        workspace_id=document.workspace_id,
        knowledge_base_id=document.knowledge_base_id,
        filename=document.filename,
        content_type=document.content_type,
        attachment_id=document.attachment_id,
        size_bytes=document.size_bytes,
        meta=document.meta,
        status=document.status,
        is_active=document.is_active,
        chunk_count=chunk_count,
        last_error=document.last_error,
        created_by_user_id=document.created_by_user_id,
        created_at=document.created_at,
        updated_at=document.updated_at,
    )


def clean_upload_filename(filename: str | None) -> str:
    name = Path(filename or "").name.strip()
    if not name or name in {".", ".."} or "\\" in name or "\x00" in name:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Document filename is invalid.",
        )
    return name[:255]


def knowledge_object_storage(settings: Settings) -> ObjectStorage:
    return create_object_storage(settings.knowledge_storage_dir, settings=settings)


async def list_knowledge_documents(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    *,
    include_staged: bool = False,
    limit: int | None = None,
    offset: int = 0,
) -> list[KnowledgeDocumentResponse]:
    return [
        document_to_response(document)
        for document in await knowledge_base_repository.list_knowledge_documents(
            db,
            knowledge_base,
            include_staged=include_staged,
            limit=limit,
            offset=offset,
        )
    ]


async def upload_knowledge_attachment(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    upload: UploadFile,
    actor: User,
    settings: Settings,
) -> KnowledgeAttachmentResponse:
    attachment_id = new_id()
    filename = clean_upload_filename(upload.filename)
    if Path(filename).suffix.lower() not in SUPPORTED_DOCUMENT_EXTENSIONS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Document format is not supported.",
        )
    object_key = (
        f"{knowledge_base.workspace_id}/{knowledge_base.id}/attachments/"
        f"{attachment_id}/{filename}"
    )
    storage = knowledge_object_storage(settings)

    digest = hashlib.sha256()

    async def chunks():
        while chunk := await upload.read(UPLOAD_CHUNK_BYTES):
            digest.update(chunk)
            yield chunk

    try:
        size = await storage.put_chunks(
            object_key,
            chunks(),
            MAX_DOCUMENT_UPLOAD_BYTES,
        )
    except ObjectTooLargeError as exc:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            "Document is too large.",
        ) from exc
    except EmptyObjectError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Document is empty.") from exc

    attachment = KnowledgeAttachment(
        id=attachment_id,
        workspace_id=knowledge_base.workspace_id,
        knowledge_base_id=knowledge_base.id,
        filename=filename,
        content_type=upload.content_type or "application/octet-stream",
        size_bytes=size,
        object_key=object_key,
        content_hash=digest.hexdigest(),
        status="available",
        created_by_user_id=actor.id,
    )
    attachment = await knowledge_base_repository.create_knowledge_attachment(
        db,
        attachment,
    )
    record_audit_log(
        db,
        actor,
        "knowledge_attachment.upload",
        "knowledge_attachment",
        attachment.id,
        attachment.filename,
        {
            "workspace_id": knowledge_base.workspace_id,
            "knowledge_base_id": knowledge_base.id,
            "size_bytes": size,
        },
        workspace_id=knowledge_base.workspace_id,
    )
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        await asyncio.to_thread(storage.delete, object_key)
        raise
    attachment = await knowledge_base_repository.refresh_knowledge_attachment(
        db,
        attachment,
    )
    return attachment_to_response(attachment)


async def delete_knowledge_attachment(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    attachment_id: str,
    actor: User,
    settings: Settings,
) -> None:
    attachment = await knowledge_base_repository.get_knowledge_attachment_by_id(
        db,
        attachment_id,
    )
    if (
        attachment is None
        or attachment.workspace_id != knowledge_base.workspace_id
        or attachment.knowledge_base_id != knowledge_base.id
        or attachment.created_by_user_id != actor.id
        or attachment.status != "available"
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge attachment not found.")
    object_key = attachment.object_key
    await knowledge_base_repository.delete_knowledge_attachment(db, attachment)
    await db.commit()
    await asyncio.to_thread(knowledge_object_storage(settings).delete, object_key)


async def replacement_target(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document_id: str,
    filename: str,
) -> KnowledgeDocument | None:
    document = await knowledge_base_repository.get_knowledge_document_by_id(db, document_id)
    if (
        document is None
        or document.workspace_id != knowledge_base.workspace_id
        or document.knowledge_base_id != knowledge_base.id
        or document.filename != filename
        or document.status == DOCUMENT_DELETED_STATUS
        or not document.is_active
        or (document.meta or {}).get(DOCUMENT_STAGED_META_KEY)
        or await knowledge_base_repository.get_open_document_task(db, knowledge_base, document_id)
    ):
        return None
    return document


def folder_paths(path: str) -> set[str]:
    if not path:
        return set()
    parts = path.split("/")
    if len(path) > 512 or len(parts) > 32 or any(
        not part.strip() or part in {".", ".."} or "\\" in part
        or any(ord(char) < 32 for char in part) for part in parts
    ):
        raise HTTPException(422, "Invalid folder path.")
    return {"/".join(parts[:end]) for end in range(1, len(parts) + 1)}


async def ensure_folders(db: AsyncSession, base: KnowledgeBase, paths: set[str]) -> None:
    folders = set(base.document_folders)
    for path in paths:
        folders.update(folder_paths(path))
    if len(folders) != len(base.document_folders):
        base.document_folders = sorted(folders)
        await knowledge_base_repository.save_knowledge_base(db, base)


async def prepare_knowledge_documents(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    payload: KnowledgeDocumentCreateRequest,
    actor: User,
) -> list[KnowledgeDocument]:
    if payload.replacements:
        targets = payload.replacements.values()
        if (
            not payload.replacements.keys() <= set(payload.attachment_ids)
            or len(set(targets)) != len(payload.replacements)
        ):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Invalid document replacements.")
    if not payload.folders.keys() <= set(payload.attachment_ids):
        raise HTTPException(422, "Invalid folder path.")
    if payload.quick_import or payload.replacements or payload.folders:
        # Acquire the base before locking attachments, also for quick imports
        # that will queue tasks in this transaction.
        locked = await knowledge_base_repository.lock_knowledge_base(db, knowledge_base)
        if locked is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge base not found.")
        require_knowledge_base_active(locked)
        await ensure_folders(db, locked, set(payload.folders.values()))
    attachment_ids = list(dict.fromkeys(payload.attachment_ids))
    if len(attachment_ids) != len(payload.attachment_ids):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Duplicate attachment id.",
        )
    attachments = await knowledge_base_repository.lock_knowledge_attachments(
        db,
        attachment_ids,
    )
    attachments_by_id = {attachment.id: attachment for attachment in attachments}
    if set(attachments_by_id) != set(attachment_ids):
        await db.rollback()
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge attachment not found.")

    documents: list[KnowledgeDocument] = []
    for attachment_id in attachment_ids:
        attachment = attachments_by_id[attachment_id]
        if (
            attachment.workspace_id != knowledge_base.workspace_id
            or attachment.knowledge_base_id != knowledge_base.id
            or attachment.created_by_user_id != actor.id
            or attachment.status != "available"
        ):
            await db.rollback()
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Knowledge attachment is unavailable.",
            )
        target_id = payload.replacements.get(attachment_id)
        if target_id is not None:
            target = await replacement_target(db, knowledge_base, target_id, attachment.filename)
            if not target or target.meta.get("folder", "") != payload.folders.get(attachment_id, ""):
                await db.rollback()
                raise HTTPException(status.HTTP_409_CONFLICT, "Replacement target is unavailable.")
        document = KnowledgeDocument(
            id=new_id(),
            is_active=target_id is None,
            workspace_id=knowledge_base.workspace_id,
            knowledge_base_id=knowledge_base.id,
            attachment_id=attachment.id,
            filename=attachment.filename,
            content_type=attachment.content_type,
            size_bytes=attachment.size_bytes,
            storage_path=attachment.object_key,
            meta={
                **DEFAULT_DOCUMENT_META,
                DOCUMENT_STAGED_META_KEY: payload.staged,
                "import_mode": payload.import_mode,
                **({"folder": payload.folders[attachment_id]} if attachment_id in payload.folders else {}),
                **({"content_hash": attachment.content_hash} if attachment.content_hash else {}),
                **({"replaces_document_id": target_id} if target_id else {}),
            },
            status=DOCUMENT_UPLOADED_STATUS,
            last_error=None,
            created_by_user_id=actor.id,
        )
        attachment.status = "consumed"
        documents.append(
            await knowledge_base_repository.create_knowledge_document(db, document)
        )
        await knowledge_base_repository.save_knowledge_attachment(db, attachment)

    record_audit_log(
        db,
        actor,
        "knowledge_document.create_from_attachments",
        "knowledge_base",
        knowledge_base.id,
        knowledge_base.name,
        {
            "knowledge_base_id": knowledge_base.id,
            "document_count": len(documents),
        },
        workspace_id=knowledge_base.workspace_id,
    )
    return documents


async def create_knowledge_documents_from_attachments(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    payload: KnowledgeDocumentCreateRequest,
    actor: User,
) -> list[KnowledgeDocumentResponse]:
    documents = await prepare_knowledge_documents(db, knowledge_base, payload, actor)
    await db.commit()
    refreshed = [
        await knowledge_base_repository.refresh_knowledge_document(db, document)
        for document in documents
    ]
    return [document_to_response(document) for document in refreshed]
