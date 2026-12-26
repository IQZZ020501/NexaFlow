from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    Path,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import Settings, User, get_db, get_settings, require_password_changed
from app.api.v1.run_stream import RUN_STREAM_RESPONSES, run_stream_response
from app.application.projects.chat import update_conversation_metadata
from app.application.publications.service import (
    get_workspace_published_workflow_context,
)
from app.application.workflows.definitions.service import (
    cancel_external_workflow_run,
    create_external_workflow_run,
    delete_public_workflow_conversation,
    get_external_workflow_run,
    get_public_workflow_profile,
    get_workflow_api_documentation,
    list_external_workflow_runs,
    list_public_workflow_conversations,
    regenerate_external_workflow_run,
    resolve_external_workflow_tool_approval,
    set_external_workflow_run_feedback,
    stream_external_workflow_run,
    submit_external_workflow_form,
    upload_public_workflow_files,
)
from app.schemas.agents.contracts import ConversationId, RunFeedbackRequest
from app.schemas.projects import ChatConversationMetadata, ChatConversationUpdate
from app.schemas.workflows.contracts import (
    ExternalWorkflowRunCreateRequest,
    ExternalWorkflowRunListResponse,
    ExternalWorkflowRunResponse,
    PublicWorkflowConversationListResponse,
    PublicWorkflowProfileResponse,
    WorkflowApiDocumentationResponse,
    WorkflowFormSubmitRequest,
    WorkflowToolApprovalRequest,
    WorkflowUploadResponse,
)

public_router = APIRouter(
    prefix="/public/workflows/{workflow_id}", tags=["public-workflows"]
)


@public_router.post("/runs/{run_id}/cancel", response_model=ExternalWorkflowRunResponse)
async def cancel_public_workflow_run(
    workflow_id: str,
    run_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ExternalWorkflowRunResponse:
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await cancel_external_workflow_run(db, workflow_id, run_id, "public", user.id)


@public_router.post("/runs/{run_id}/tool-calls/{call_id}/approval")
async def resolve_public_workflow_tool_approval(
    workflow_id: str,
    run_id: str,
    call_id: str,
    payload: WorkflowToolApprovalRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ExternalWorkflowRunResponse:
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await resolve_external_workflow_tool_approval(
        db,
        workflow_id,
        run_id,
        user,
        settings,
        call_id=call_id,
        approve=payload.approve,
    )


@public_router.get("/profile", response_model=PublicWorkflowProfileResponse)
async def public_workflow_profile(
    workflow_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> PublicWorkflowProfileResponse:
    return await get_public_workflow_profile(db, workflow_id, user)


@public_router.get(
    "/documentation",
    response_model=WorkflowApiDocumentationResponse,
)
async def get_authenticated_workflow_documentation(
    workflow_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> WorkflowApiDocumentationResponse:
    context = await get_workspace_published_workflow_context(db, workflow_id, user)
    return await get_workflow_api_documentation(db, context)


@public_router.get(
    "/conversations", response_model=PublicWorkflowConversationListResponse
)
async def public_workflow_conversations(
    workflow_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
    conversation_id: Annotated[list[ConversationId] | None, Query(max_length=100)] = None,
) -> PublicWorkflowConversationListResponse:
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await list_public_workflow_conversations(db, workflow_id, user.id, conversation_id)


@public_router.patch("/conversations/{conversation_id}")
async def update_public_workflow_conversation(
    workflow_id: str,
    conversation_id: ConversationId,
    payload: ChatConversationUpdate,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ChatConversationMetadata:
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await update_conversation_metadata(
        db, workflow_id, user.id, conversation_id, payload
    )


@public_router.delete(
    "/conversations/{conversation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_public_workflow_conversation_endpoint(
    workflow_id: str,
    conversation_id: Annotated[str, Path(min_length=1, max_length=36)],
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> None:
    await get_workspace_published_workflow_context(db, workflow_id, user)
    await delete_public_workflow_conversation(
        db, workflow_id, user.id, conversation_id
    )


@public_router.post(
    "/uploads",
    response_model=list[WorkflowUploadResponse],
    status_code=status.HTTP_201_CREATED,
)
async def upload_public_workflow_attachments(
    workflow_id: str,
    files: Annotated[list[UploadFile], File()],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> list[WorkflowUploadResponse]:
    context = await get_workspace_published_workflow_context(db, workflow_id, user)
    return await upload_public_workflow_files(db, context, user.id, files, settings)


@public_router.get("/runs", response_model=ExternalWorkflowRunListResponse)
async def list_public_workflow_runs(
    workflow_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    conversation_id: Annotated[
        str | None, Query(min_length=1, max_length=36)
    ] = None,
) -> ExternalWorkflowRunListResponse:
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await list_external_workflow_runs(
        db,
        workflow_id,
        "public",
        user.id,
        limit,
        offset,
        conversation_id,
    )


@public_router.post(
    "/runs",
    response_model=ExternalWorkflowRunResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_public_workflow_run(
    workflow_id: str,
    payload: ExternalWorkflowRunCreateRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ExternalWorkflowRunResponse:
    context = await get_workspace_published_workflow_context(db, workflow_id, user)
    return await create_external_workflow_run(
        db, context, "public", user.id, payload, context.publisher, settings
    )


@public_router.get("/runs/{run_id}", response_model=ExternalWorkflowRunResponse)
async def get_public_workflow_run(
    workflow_id: str,
    run_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ExternalWorkflowRunResponse:
    """
    Retrieve a workflow run from a published public workflow.
    
    Parameters:
    	workflow_id (str): Identifier of the workflow.
    	run_id (str): Identifier of the workflow run.
    
    Returns:
    	ExternalWorkflowRunResponse: The requested workflow run.
    """
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await get_external_workflow_run(
        db, workflow_id, run_id, "public", user.id
    )


@public_router.post(
    "/runs/{run_id}/regenerate",
    response_model=ExternalWorkflowRunResponse,
)
async def regenerate_public_workflow_run(
    workflow_id: str,
    run_id: str,
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ExternalWorkflowRunResponse:
    """
    Regenerate a public workflow run.
    
    Parameters:
        workflow_id (str): Identifier of the workflow.
        run_id (str): Identifier of the run to regenerate.
    
    Returns:
        ExternalWorkflowRunResponse: The regenerated workflow run.
    """
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await regenerate_external_workflow_run(
        db,
        workflow_id,
        run_id,
        "public",
        user.id,
        user,
        settings,
    )


@public_router.post(
    "/runs/{run_id}/feedback",
    response_model=ExternalWorkflowRunResponse,
)
async def set_public_workflow_run_feedback(
    workflow_id: str,
    run_id: str,
    payload: RunFeedbackRequest,
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ExternalWorkflowRunResponse:
    """
    Submit feedback for a public workflow run.
    
    Parameters:
        payload (RunFeedbackRequest): Feedback value to apply to the workflow run.
    
    Returns:
        ExternalWorkflowRunResponse: The workflow run with the submitted feedback.
    """
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await set_external_workflow_run_feedback(
        db,
        workflow_id,
        run_id,
        "public",
        user.id,
        payload.value,
    )


@public_router.post("/runs/{run_id}/form", response_model=ExternalWorkflowRunResponse)
async def submit_public_workflow_form(
    workflow_id: str,
    run_id: str,
    payload: WorkflowFormSubmitRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
) -> ExternalWorkflowRunResponse:
    """Submit a form for a public workflow run.
    
    Parameters:
        workflow_id (str): Identifier of the workflow.
        run_id (str): Identifier of the workflow run.
        payload (WorkflowFormSubmitRequest): Form data to submit.
    
    Returns:
        ExternalWorkflowRunResponse: The updated workflow run.
    """
    await get_workspace_published_workflow_context(db, workflow_id, user)
    return await submit_external_workflow_form(
        db, workflow_id, run_id, "public", user.id, payload, settings
    )


@public_router.get(
    "/runs/{run_id}/stream",
    response_class=StreamingResponse,
    responses=RUN_STREAM_RESPONSES,
)
async def stream_public_workflow_run(
    workflow_id: str,
    run_id: str,
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    user: Annotated[User, Depends(require_password_changed)],
    after: Annotated[int, Query(ge=0)] = 0,
    live_after: Annotated[str, Query(pattern=r"^[0-9]+-[0-9]+$")] = "0-0",
) -> StreamingResponse:
    await get_workspace_published_workflow_context(db, workflow_id, user)
    await get_external_workflow_run(db, workflow_id, run_id, "public", user.id)
    await db.rollback()
    return run_stream_response(
        stream_external_workflow_run(
            run_id,
            settings,
            after=after,
            live_after=live_after,
        )
    )
