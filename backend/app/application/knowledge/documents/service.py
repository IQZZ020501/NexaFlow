"""Knowledge use cases.

Single facade consumed by the knowledge API endpoints: CRUD, document
lifecycle, task dispatch, retrieval orchestration, and object-file access.
Endpoints must not import ``app.domain``, ``app.adapters``, or
``app.infra`` directly; this module is the only entry point.
"""

import asyncio
from collections.abc import Iterator

from fastapi import HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.knowledge.documents.pagination import (
    get_knowledge_document_options,
    get_knowledge_document_page,
    get_knowledge_task_page,
)
from app.application.knowledge.documents.web import sync_web_page
from app.application.knowledge.evaluation.runner import (
    get_evaluation_summary,
    get_latest_evaluation_summary,
    run_evaluation_task,
)
from app.application.knowledge.retrieval.service import (
    query_knowledge_base,
    retrieve_knowledge_base,
)
from app.domain.knowledge.documents.chunk_edit import edit_chunks
from app.domain.knowledge.documents.lifecycle import (
    delete_knowledge_document as delete_knowledge_document_record,
)
from app.domain.knowledge.documents.lifecycle import (
    set_knowledge_document_active as set_knowledge_document_active_record,
)
from app.domain.knowledge.documents.move import (
    move_knowledge_document as move_document_record,
)
from app.domain.knowledge.documents.organization import organize_documents
from app.domain.knowledge.documents.service import prepare_knowledge_documents
from app.domain.knowledge.evaluation import (
    create_evaluation_case,
    delete_evaluation_case,
    delete_evaluation_run,
    enqueue_evaluation_run,
    get_evaluation_run,
    list_evaluation_cases,
    list_evaluation_runs,
)
from app.domain.knowledge.service import (
    create_knowledge_base,
    create_knowledge_documents_from_attachments,
    delete_knowledge_attachment,
    document_to_response,
    get_knowledge_base,
    knowledge_object_storage,
    list_knowledge_bases,
    list_knowledge_documents,
    list_resource_permissions,
    require_can_manage_permissions,
    require_knowledge_base_permission,
    revoke_resource_permission,
    test_knowledge_base_models,
    transfer_knowledge_base_owner,
    update_knowledge_base,
    upsert_resource_permission,
)
from app.domain.knowledge.service import (
    delete_knowledge_base_permanently as delete_knowledge_base_record,
)
from app.domain.knowledge.service import (
    upload_knowledge_attachment as upload_knowledge_attachment_record,
)
from app.domain.knowledge.tasks.batch import enqueue_index_knowledge_documents
from app.domain.knowledge.tasks.orchestration import (
    delete_knowledge_task,
    delete_knowledge_tasks,
    enqueue_index_knowledge_document,
    enqueue_parse_knowledge_document,
    enqueue_rebuild_knowledge_index,
    get_knowledge_document,
    list_knowledge_document_chunks,
    list_knowledge_tasks,
    parse_task_options,
    queue_knowledge_task,
    retry_knowledge_task,
    stop_knowledge_task,
)
from app.entities.identity.user import User
from app.entities.knowledge import (
    TASK_PARSE,
    KnowledgeAsset,
    KnowledgeBase,
    KnowledgeDocument,
)
from app.infra.config.settings import Settings
from app.infra.db.repositories.knowledge import repository as knowledge_base_repository
from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger
from app.schemas.knowledge import (
    KnowledgeAttachmentResponse,
    KnowledgeDocumentCreateRequest,
    KnowledgeDocumentMoveRequest,
    KnowledgeDocumentResponse,
)

logger = get_logger(__name__)

from app.domain.knowledge.storage.cleanup import run_knowledge_storage_cleanup
from app.domain.knowledge.tasks.runner import (
    mark_knowledge_task_failed,
    run_knowledge_task,
)
from app.infra.db.session import get_session_factory
from app.infra.observability.errors import classify_error


async def quick_import_knowledge_documents(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    payload: KnowledgeDocumentCreateRequest,
    actor: User,
) -> tuple[list[KnowledgeDocumentResponse], list[str]]:
    if payload.staged:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Quick import cannot be staged.")
    documents = await prepare_knowledge_documents(db, knowledge_base, payload, actor)
    task_ids = []
    for document in documents:
        task = await queue_knowledge_task(
            db, knowledge_base, document, TASK_PARSE, actor, parse_task_options()
        )
        task_ids.append(task.id)
    await db.commit()
    return [document_to_response(document) for document in documents], task_ids


async def upload_knowledge_attachment(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    upload: UploadFile,
    actor: User,
    settings: Settings,
) -> KnowledgeAttachmentResponse:
    return await upload_knowledge_attachment_record(
        db,
        knowledge_base,
        upload,
        actor,
        settings,
    )


async def delete_knowledge_base_permanently(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    actor: User,
    workspace_role: str | None,
    settings: Settings,
) -> None:
    cleanup_id = await delete_knowledge_base_record(
        db,
        knowledge_base,
        actor,
        workspace_role,
    )
    await enqueue_knowledge_storage_cleanup(cleanup_id, settings)


async def dispatch_knowledge_task(task_id: str, settings: Settings) -> None:
    try:
        await enqueue_knowledge_task(task_id, settings)
    except Exception as exc:
        log_error(logger, "Knowledge task dispatch failed.", exc, task_id=task_id)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Knowledge task queue is unavailable.",
        ) from exc


async def dispatch_knowledge_tasks(task_ids: list[str], settings: Settings) -> None:
    """Best-effort publish; committed queued tasks remain recoverable by Beat."""
    from app.infra.queue.celery import publish_task

    for task_id in task_ids:
        try:
            if settings.celery_task_always_eager:
                await enqueue_knowledge_task(task_id, settings)
            else:
                await publish_task(
                    "app.knowledge.run_task", (task_id,), settings=settings
                )
        except Exception as exc:
            log_error(
                logger,
                "Knowledge batch dispatch deferred to recovery.",
                exc,
                task_id=task_id,
            )
            return


async def move_knowledge_document(
    db: AsyncSession,
    workspace_id: str,
    source_id: str,
    document_id: str,
    payload: KnowledgeDocumentMoveRequest,
    actor: User,
    settings: Settings,
) -> KnowledgeDocumentResponse:
    document, cleanup_id = await move_document_record(
        db, workspace_id, source_id, document_id, payload, actor, settings
    )
    if cleanup_id:
        await enqueue_knowledge_storage_cleanup(cleanup_id, settings, document=True)
    return document


async def delete_knowledge_document(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document: KnowledgeDocument,
    actor: User,
    settings: Settings,
    *, trash_only: bool = False,
) -> None:
    cleanup_id = await delete_knowledge_document_record(
        db,
        knowledge_base,
        document,
        actor,
        trash_only=trash_only,
    )
    if cleanup_id:
        await enqueue_knowledge_storage_cleanup(cleanup_id, settings, document=True)


async def set_knowledge_document_active(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document: KnowledgeDocument,
    actor: User,
    is_active: bool,
    settings: Settings,
) -> KnowledgeDocument:
    document = await set_knowledge_document_active_record(
        db,
        knowledge_base,
        document,
        actor,
        is_active,
    )
    return document


async def list_knowledge_documents_with_counts(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    *,
    include_staged: bool = False,
    limit: int | None = None,
    offset: int = 0,
) -> list[KnowledgeDocumentResponse]:
    documents = await list_knowledge_documents(
        db,
        knowledge_base,
        include_staged=include_staged,
        limit=limit,
        offset=offset,
    )
    chunk_counts = await knowledge_base_repository.count_document_chunks(
        db,
        knowledge_base,
        [document.id for document in documents],
    )
    return [
        document_to_response(document, chunk_count=chunk_counts.get(document.id, 0))
        for document in documents
    ]


async def document_response_with_chunk_count(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document: KnowledgeDocument,
) -> KnowledgeDocumentResponse:
    chunk_counts = await knowledge_base_repository.count_document_chunks(
        db,
        knowledge_base,
        [document.id],
    )
    return document_to_response(
        document,
        chunk_count=chunk_counts.get(document.id, 0),
    )


async def get_knowledge_document_file(
    settings: Settings, key: str, missing="Document file is missing."
) -> Iterator[bytes]:
    storage = knowledge_object_storage(settings)
    try:
        await asyncio.to_thread(storage.stat, key)
    except FileNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, missing) from exc
    return storage.read_chunks(key)


async def get_knowledge_asset_file(
    db: AsyncSession,
    knowledge_base: KnowledgeBase,
    document_id: str,
    asset_id: str,
    settings: Settings,
) -> tuple[KnowledgeAsset, Iterator[bytes]]:
    """Resolve an authorized knowledge asset and its byte stream."""
    asset = await knowledge_base_repository.get_document_asset(
        db,
        knowledge_base,
        document_id,
        asset_id,
    )
    if asset is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Knowledge asset not found.")
    return asset, await get_knowledge_document_file(settings, asset.object_key, "Knowledge asset file is missing.")


async def get_knowledge_document_markdown_file(
    document: KnowledgeDocument,
    settings: Settings,
) -> Iterator[bytes]:
    """Resolve the canonical Markdown artifact for an authorized document."""
    object_key = (document.meta or {}).get("normalized_artifact_key")
    if not isinstance(object_key, str) or not object_key:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "Document Markdown is not available.",
        )
    return await get_knowledge_document_file(settings, object_key, "Document Markdown file is missing.")


__all__ = [
    "sync_web_page",
    "create_evaluation_case",
    "create_knowledge_base",
    "create_knowledge_documents_from_attachments",
    "quick_import_knowledge_documents",
    "delete_evaluation_case",
    "delete_evaluation_run",
    "delete_knowledge_attachment",
    "delete_knowledge_base_permanently",
    "delete_knowledge_document",
    "move_knowledge_document",
    "edit_chunks",
    "organize_documents",
    "delete_knowledge_task",
    "delete_knowledge_tasks",
    "dispatch_knowledge_task",
    "document_response_with_chunk_count",
    "document_to_response",
    "enqueue_evaluation_run",
    "enqueue_index_knowledge_document",
    "enqueue_index_knowledge_documents",
    "dispatch_knowledge_tasks",
    "enqueue_knowledge_storage_cleanup",
    "enqueue_parse_knowledge_document",
    "enqueue_rebuild_knowledge_index",
    "get_evaluation_run",
    "get_evaluation_summary",
    "get_knowledge_asset_file",
    "get_knowledge_base",
    "get_knowledge_document",
    "get_knowledge_document_page",
    "get_knowledge_document_options",
    "get_knowledge_task_page",
    "get_knowledge_document_markdown_file",
    "get_latest_evaluation_summary",
    "get_knowledge_document_file",
    "list_evaluation_cases",
    "list_evaluation_runs",
    "list_knowledge_bases",
    "list_knowledge_document_chunks",
    "list_knowledge_documents",
    "list_knowledge_documents_with_counts",
    "list_knowledge_tasks",
    "list_resource_permissions",
    "query_knowledge_base",
    "require_can_manage_permissions",
    "require_knowledge_base_permission",
    "retrieve_knowledge_base",
    "retry_knowledge_task",
    "revoke_resource_permission",
    "set_knowledge_document_active",
    "stop_knowledge_task",
    "test_knowledge_base_models",
    "transfer_knowledge_base_owner",
    "update_knowledge_base",
    "upload_knowledge_attachment",
    "upsert_resource_permission",
]


async def mark_task_dispatch_failed(task_id: str) -> None:
    async with get_session_factory()() as db:
        await mark_knowledge_task_failed(
            db,
            task_id,
            "Knowledge task queue is unavailable.",
            only_if_queued=True,
        )


async def enqueue_knowledge_task(task_id: str, settings: Settings) -> None:
    """Publish a knowledge task by stable name; eager mode runs it inline."""
    if settings.celery_task_always_eager:
        await run_knowledge_task(
            task_id,
            settings,
            enqueue_knowledge_task,
            evaluation_runner=run_evaluation_task,
        )
        return

    from app.infra.queue.celery import publish_task

    try:
        await publish_task(
            "app.knowledge.run_task",
            (task_id,),
            settings=settings,
        )
    except Exception as exc:
        log_error(
            logger,
            "Failed to dispatch knowledge task.",
            None,
            source=classify_error(exc),
            task_id=task_id,
            error_type=type(exc).__name__,
        )
        try:
            await mark_task_dispatch_failed(task_id)
        except Exception:
            pass
        raise


async def enqueue_knowledge_storage_cleanup(
    cleanup_id: str,
    settings: Settings,
    *,
    document: bool = False,
) -> None:
    """Publish knowledge storage cleanup by stable name; eager runs it inline."""
    if settings.celery_task_always_eager:
        try:
            await run_knowledge_storage_cleanup(cleanup_id, settings, document=document)
        except Exception as exc:
            log_error(
                logger,
                "Knowledge storage cleanup deferred after eager failure.",
                exc,
                cleanup_id=cleanup_id,
            )
        return

    from app.infra.queue.celery import publish_task

    try:
        await publish_task(
            "app.storage.cleanup",
            ("knowledge-document" if document else "knowledge", cleanup_id),
            settings=settings,
        )
    except Exception as exc:
        log_error(
            logger,
            "Knowledge storage cleanup dispatch deferred.",
            exc,
            cleanup_id=cleanup_id,
        )
