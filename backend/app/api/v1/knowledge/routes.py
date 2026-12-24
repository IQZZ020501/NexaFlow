from typing import Annotated

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Query,
    Response,
    UploadFile,
    status,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    WorkspaceContext,
    get_settings,
    get_workspace_context_from_path,
)
from app.api.v1.knowledge.pagination import router as pagination_router
from app.application.knowledge.documents.service import (
    create_knowledge_base,
    create_knowledge_documents_from_attachments,
    delete_knowledge_attachment,
    delete_knowledge_base_permanently,
    delete_knowledge_task,
    delete_knowledge_tasks,
    dispatch_knowledge_task,
    dispatch_knowledge_tasks,
    enqueue_index_knowledge_document,
    enqueue_index_knowledge_documents,
    enqueue_parse_knowledge_document,
    enqueue_rebuild_knowledge_index,
    get_knowledge_base,
    get_knowledge_document,
    list_knowledge_bases,
    list_knowledge_document_chunks,
    list_knowledge_documents_with_counts,
    list_knowledge_tasks,
    list_resource_permissions,
    quick_import_knowledge_documents,
    require_can_manage_permissions,
    require_knowledge_base_permission,
    retry_knowledge_task,
    revoke_resource_permission,
    stop_knowledge_task,
    test_knowledge_base_models,
    transfer_knowledge_base_owner,
    update_knowledge_base,
    upload_knowledge_attachment,
    upsert_resource_permission,
)
from app.infra.config.settings import Settings
from app.infra.db.session import get_db
from app.infra.observability.logger import get_logger
from app.schemas.knowledge import (
    KnowledgeAttachmentResponse,
    KnowledgeBaseCreateRequest,
    KnowledgeBaseListItemResponse,
    KnowledgeBaseOwnerTransferRequest,
    KnowledgeBaseResponse,
    KnowledgeBaseUpdateRequest,
    KnowledgeDocumentChunkResponse,
    KnowledgeDocumentCreateRequest,
    KnowledgeDocumentIndexBatchRequest,
    KnowledgeDocumentIndexBatchResponse,
    KnowledgeDocumentParseRequest,
    KnowledgeDocumentResponse,
    KnowledgeModelTestRequest,
    KnowledgeModelTestResponse,
    KnowledgeTaskBulkDeleteRequest,
    KnowledgeTaskBulkDeleteResponse,
    KnowledgeTaskResponse,
    ResourcePermissionResponse,
    ResourcePermissionUpsertRequest,
)

logger = get_logger(__name__)

router = APIRouter(prefix="/workspaces/{workspace_id}/knowledge-bases", tags=["knowledge"])
router.include_router(pagination_router)


@router.get("", response_model=list[KnowledgeBaseListItemResponse])
async def list_workspace_knowledge_bases(
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[KnowledgeBaseListItemResponse]:
    return await list_knowledge_bases(
        db,
        context.workspace.id,
        context.user,
        limit,
        offset,
    )


@router.post("", response_model=KnowledgeBaseResponse, status_code=status.HTTP_201_CREATED)
async def create_workspace_knowledge_base(
    payload: KnowledgeBaseCreateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeBaseResponse:
    return await create_knowledge_base(db, context.workspace.id, payload, context.user)


@router.get("/{knowledge_base_id}", response_model=KnowledgeBaseResponse)
async def get_workspace_knowledge_base(
    knowledge_base_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeBaseResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    permission = await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"view", "edit"},
    )
    return KnowledgeBaseResponse(
        id=knowledge_base.id,
        workspace_id=knowledge_base.workspace_id,
        name=knowledge_base.name,
        description=knowledge_base.description,
        status=knowledge_base.status,
        embedding_model_id=knowledge_base.embedding_model_id,
        reranker_model_id=knowledge_base.reranker_model_id,
        created_by_user_id=knowledge_base.created_by_user_id,
        created_at=knowledge_base.created_at,
        updated_at=knowledge_base.updated_at,
        permission=permission,
    )


@router.patch("/{knowledge_base_id}", response_model=KnowledgeBaseResponse)
async def patch_workspace_knowledge_base(
    knowledge_base_id: str,
    payload: KnowledgeBaseUpdateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeBaseResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    return await update_knowledge_base(
        db,
        knowledge_base,
        payload,
        context.user,
        context.membership_role,
    )


@router.delete("/{knowledge_base_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_workspace_knowledge_base(
    knowledge_base_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await delete_knowledge_base_permanently(
        db,
        knowledge_base,
        context.user,
        context.membership_role,
        settings,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{knowledge_base_id}/documents", response_model=list[KnowledgeDocumentResponse])
async def list_workspace_knowledge_base_documents(
    knowledge_base_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    include_staged: Annotated[bool, Query()] = False,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[KnowledgeDocumentResponse]:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"} if include_staged else {"view", "edit"},
    )
    return await list_knowledge_documents_with_counts(
        db,
        knowledge_base,
        include_staged=include_staged,
        limit=limit,
        offset=offset,
    )


@router.post(
    "/{knowledge_base_id}/attachments",
    response_model=KnowledgeAttachmentResponse,
    status_code=status.HTTP_201_CREATED,
)
async def upload_workspace_knowledge_attachment(
    knowledge_base_id: str,
    file: Annotated[UploadFile, File()],
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeAttachmentResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    return await upload_knowledge_attachment(
        db,
        knowledge_base,
        file,
        context.user,
        settings,
    )


@router.delete(
    "/{knowledge_base_id}/attachments/{attachment_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_workspace_knowledge_attachment(
    knowledge_base_id: str,
    attachment_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    await delete_knowledge_attachment(
        db,
        knowledge_base,
        attachment_id,
        context.user,
        settings,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{knowledge_base_id}/documents",
    response_model=list[KnowledgeDocumentResponse],
    status_code=status.HTTP_201_CREATED,
)
async def create_workspace_knowledge_base_documents(
    knowledge_base_id: str,
    payload: KnowledgeDocumentCreateRequest,
    background_tasks: BackgroundTasks,
    settings: Annotated[Settings, Depends(get_settings)],
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[KnowledgeDocumentResponse]:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    if payload.quick_import:
        documents, task_ids = await quick_import_knowledge_documents(
            db, knowledge_base, payload, context.user
        )
        background_tasks.add_task(dispatch_knowledge_tasks, task_ids, settings)
        return documents
    return await create_knowledge_documents_from_attachments(
        db,
        knowledge_base,
        payload,
        context.user,
    )


@router.get(
    "/{knowledge_base_id}/documents/{document_id}/chunks",
    response_model=list[KnowledgeDocumentChunkResponse],
)
async def list_workspace_knowledge_document_chunks(
    knowledge_base_id: str,
    document_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[KnowledgeDocumentChunkResponse]:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    permission = await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"view", "edit"},
    )
    document = await get_knowledge_document(
        db,
        knowledge_base,
        document_id,
        include_staged=permission == "edit",
    )
    return await list_knowledge_document_chunks(db, knowledge_base, document, limit, offset)


@router.get(
    "/{knowledge_base_id}/documents/{document_id}/tasks",
    response_model=list[KnowledgeTaskResponse],
)
async def list_workspace_knowledge_document_tasks(
    knowledge_base_id: str,
    document_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[KnowledgeTaskResponse]:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    permission = await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"view", "edit"},
    )
    document = await get_knowledge_document(
        db,
        knowledge_base,
        document_id,
        include_staged=permission == "edit",
    )
    return await list_knowledge_tasks(db, knowledge_base, document, limit, offset)




@router.post(
    "/{knowledge_base_id}/documents/{document_id}/parse",
    response_model=KnowledgeTaskResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def parse_workspace_knowledge_base_document(
    knowledge_base_id: str,
    document_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    payload: Annotated[KnowledgeDocumentParseRequest | None, Body()] = None,
) -> KnowledgeTaskResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    document = await get_knowledge_document(
        db, knowledge_base, document_id, include_staged=True
    )
    task = await enqueue_parse_knowledge_document(db, knowledge_base, document, context.user, payload)
    await dispatch_knowledge_task(task.id, settings)
    return task


@router.post(
    "/{knowledge_base_id}/documents/index",
    response_model=KnowledgeDocumentIndexBatchResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def index_workspace_knowledge_base_documents(
    knowledge_base_id: str,
    payload: KnowledgeDocumentIndexBatchRequest,
    background_tasks: BackgroundTasks,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeDocumentIndexBatchResponse:
    knowledge_base = await get_knowledge_base(
        db, context.workspace.id, knowledge_base_id
    )
    await require_knowledge_base_permission(db, knowledge_base, context.user, {"edit"})
    task_ids = await enqueue_index_knowledge_documents(
        db, knowledge_base, context.user, payload.scope
    )
    if task_ids:
        background_tasks.add_task(dispatch_knowledge_tasks, task_ids, settings)
    return KnowledgeDocumentIndexBatchResponse(queued_count=len(task_ids))


@router.post(
    "/{knowledge_base_id}/documents/{document_id}/index",
    response_model=KnowledgeTaskResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def index_workspace_knowledge_base_document(
    knowledge_base_id: str,
    document_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeTaskResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    document = await get_knowledge_document(
        db, knowledge_base, document_id, include_staged=True
    )
    task = await enqueue_index_knowledge_document(db, knowledge_base, document, context.user)
    await dispatch_knowledge_task(task.id, settings)
    return task


@router.post(
    "/{knowledge_base_id}/model-test",
    response_model=KnowledgeModelTestResponse,
)
async def test_workspace_knowledge_base_models(
    knowledge_base_id: str,
    payload: KnowledgeModelTestRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeModelTestResponse:
    knowledge_base = await get_knowledge_base(
        db,
        context.workspace.id,
        knowledge_base_id,
    )
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    return await test_knowledge_base_models(
        db, knowledge_base, payload, settings, user_id=context.user.id
    )


@router.get("/{knowledge_base_id}/tasks", response_model=list[KnowledgeTaskResponse])
async def list_workspace_knowledge_base_tasks(
    knowledge_base_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[KnowledgeTaskResponse]:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    permission = await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"view", "edit"},
    )
    return await list_knowledge_tasks(
        db,
        knowledge_base,
        limit=limit,
        offset=offset,
        exclude_staged_documents=permission != "edit",
    )


@router.post(
    "/{knowledge_base_id}/tasks/{task_id}/retry",
    response_model=KnowledgeTaskResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def retry_workspace_knowledge_task(
    knowledge_base_id: str,
    task_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeTaskResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    task = await retry_knowledge_task(
        db,
        knowledge_base,
        task_id,
        context.user,
    )
    await dispatch_knowledge_task(task.id, settings)
    return task


@router.post(
    "/{knowledge_base_id}/tasks/{task_id}/stop",
    response_model=KnowledgeTaskResponse,
)
async def stop_workspace_knowledge_task(
    knowledge_base_id: str,
    task_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeTaskResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    return await stop_knowledge_task(db, knowledge_base, task_id, context.user)


@router.post(
    "/{knowledge_base_id}/tasks/bulk-delete",
    response_model=KnowledgeTaskBulkDeleteResponse,
)
async def bulk_delete_workspace_knowledge_tasks(
    knowledge_base_id: str,
    payload: KnowledgeTaskBulkDeleteRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeTaskBulkDeleteResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    deleted_task_ids = await delete_knowledge_tasks(
        db,
        knowledge_base,
        payload.task_ids,
        context.user,
    )
    return KnowledgeTaskBulkDeleteResponse(deleted_task_ids=deleted_task_ids)


@router.delete(
    "/{knowledge_base_id}/tasks/{task_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_workspace_knowledge_task(
    knowledge_base_id: str,
    task_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> None:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    await delete_knowledge_task(db, knowledge_base, task_id, context.user)


@router.post(
    "/{knowledge_base_id}/rebuild-index",
    response_model=KnowledgeTaskResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def rebuild_workspace_knowledge_base_index(
    knowledge_base_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeTaskResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"edit"},
    )
    task = await enqueue_rebuild_knowledge_index(db, knowledge_base, context.user)
    await dispatch_knowledge_task(task.id, settings)
    return task


@router.put("/{knowledge_base_id}/owner", response_model=KnowledgeBaseResponse)
async def transfer_workspace_knowledge_base_owner(
    knowledge_base_id: str,
    payload: KnowledgeBaseOwnerTransferRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeBaseResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    return await transfer_knowledge_base_owner(
        db,
        knowledge_base,
        payload.user_id,
        context.user,
        context.membership_role,
    )


@router.get("/{knowledge_base_id}/permissions", response_model=list[ResourcePermissionResponse])
async def list_workspace_knowledge_base_permissions(
    knowledge_base_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[ResourcePermissionResponse]:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    require_can_manage_permissions(knowledge_base, context.user)
    return await list_resource_permissions(db, knowledge_base, limit, offset)


@router.put("/{knowledge_base_id}/permissions/{user_id}", response_model=ResourcePermissionResponse)
async def grant_workspace_knowledge_base_permission(
    knowledge_base_id: str,
    user_id: str,
    payload: ResourcePermissionUpsertRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ResourcePermissionResponse:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    require_can_manage_permissions(knowledge_base, context.user)
    return await upsert_resource_permission(
        db,
        knowledge_base,
        user_id,
        payload.permission,
        context.user,
    )


@router.delete("/{knowledge_base_id}/permissions/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_workspace_knowledge_base_permission(
    knowledge_base_id: str,
    user_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    knowledge_base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    require_can_manage_permissions(knowledge_base, context.user)
    await revoke_resource_permission(db, knowledge_base, user_id, context.user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
