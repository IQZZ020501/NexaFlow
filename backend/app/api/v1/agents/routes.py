from enum import IntEnum
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Path,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import WorkspaceContext, get_settings, get_workspace_context_from_path
from app.api.v1.run_stream import RUN_STREAM_RESPONSES, run_stream_response
from app.application.agents import (
    cancel_agent_run,
    create_agent,
    create_agent_api_credential,
    create_agent_run,
    delete_agent,
    enqueue_prepared_agent_run,
    generate_agent_instructions,
    generate_conversation_skill,
    get_agent,
    get_agent_avatar,
    get_agent_embed_settings,
    get_agent_monitoring,
    get_agent_response,
    get_agent_run_entity,
    get_agent_run_response,
    list_agent_api_credentials,
    list_agent_conversation_users,
    list_agent_logs,
    list_agent_permissions,
    list_agent_publication_versions,
    list_agent_run_tool_calls,
    list_agent_runs,
    list_agents,
    list_chat_conversations,
    list_chat_knowledge_bases,
    prepare_agent_run,
    regenerate_agent_run,
    require_agent_edit,
    resolve_agent_tool_approval,
    resolve_workspace_agent_files,
    revoke_agent_api_credential,
    revoke_agent_permission,
    rotate_agent_api_credential,
    set_agent_run_feedback,
    stream_agent_run,
    update_agent,
    update_agent_embed_settings,
    upload_agent_avatar,
    upload_workspace_agent_files,
    upsert_agent_permission,
)
from app.application.agents.runs.session import (
    answer_question,
    send_agent_session_input,
)
from app.application.projects.service import read_pasted_attachment
from app.application.workflows.definitions.service import (
    clone_application,
    export_application,
    import_application,
    preview_application_import,
)
from app.infra.config.settings import Settings
from app.infra.db.session import get_db
from app.schemas.agents.contracts import (
    AgentApiCredentialCreateRequest,
    AgentApiCredentialCreateResponse,
    AgentApiCredentialListResponse,
    AgentAvatarResponse,
    AgentConversationUserListResponse,
    AgentCreateRequest,
    AgentInstructionsGenerateRequest,
    AgentInstructionsGenerateResponse,
    AgentLogListResponse,
    AgentMonitoringResponse,
    AgentPermissionResponse,
    AgentPermissionUpsertRequest,
    AgentPublicationVersionListResponse,
    AgentQuestion,
    AgentQuestionAnswer,
    AgentResponse,
    AgentRunCreateRequest,
    AgentRunRegenerateRequest,
    AgentRunResponse,
    AgentSessionInputRequest,
    AgentSessionInputResponse,
    AgentToolCallResponse,
    AgentUpdateRequest,
    AgentUploadResponse,
    ChatConversationReference,
    ChatKnowledgeBase,
    RunFeedbackRequest,
)
from app.schemas.agents.embed import EmbedSettings
from app.schemas.agents.skill_drafts import ConversationSkillDraft
from app.schemas.agents.transfer import (
    ApplicationCloneRequest,
    ApplicationImportPreview,
)

router = APIRouter(
    prefix="/workspaces/{workspace_id}/agents",
    tags=["agents"],
)


@router.post("/{agent_id}/runs/{run_id}/skill-draft")
async def preview_workspace_conversation_skill(
    agent_id: str,
    run_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> ConversationSkillDraft:
    run = await get_agent_run_entity(
        db, context.workspace.id, agent_id, run_id, context.user, context.membership_role
    )
    return await generate_conversation_skill(db, run, context.user, settings)


@router.post("/{agent_id}/runs/{run_id}/answers", response_model=AgentQuestion)
async def answer_workspace_agent_question(
    agent_id: str,
    run_id: str,
    payload: AgentQuestionAnswer,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AgentQuestion:
    run = await get_agent_run_entity(
        db, context.workspace.id, agent_id, run_id, context.user, context.membership_role
    )
    return await answer_question(db, run, payload, settings, actor_id=context.user.id)


@router.post(
    "/{agent_id}/runs/{run_id}/inputs",
    response_model=AgentSessionInputResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def send_workspace_agent_session_input(
    agent_id: str,
    run_id: str,
    payload: AgentSessionInputRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentSessionInputResponse:
    return await send_agent_session_input(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        payload,
        context.user,
        context.membership_role,
    )


@router.get("/{agent_id}/embed-settings")
async def get_workspace_agent_embed_settings(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> EmbedSettings:
    return await get_agent_embed_settings(
        db, context.workspace.id, agent_id, context.user, context.membership_role
    )


@router.put("/{agent_id}/embed-settings")
async def update_workspace_agent_embed_settings(
    agent_id: str,
    payload: EmbedSettings,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> EmbedSettings:
    return await update_agent_embed_settings(
        db, context.workspace.id, agent_id, payload, context.user, context.membership_role
    )


@router.get(
    "/{agent_id}/api-credentials",
    response_model=AgentApiCredentialListResponse,
)
async def list_workspace_agent_api_credentials(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentApiCredentialListResponse:
    return await list_agent_api_credentials(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
    )


@router.post(
    "/{agent_id}/api-credentials",
    response_model=AgentApiCredentialCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_workspace_agent_api_credential(
    agent_id: str,
    payload: AgentApiCredentialCreateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentApiCredentialCreateResponse:
    return await create_agent_api_credential(
        db,
        context.workspace.id,
        agent_id,
        payload.name,
        context.user,
        context.membership_role,
    )


@router.delete(
    "/{agent_id}/api-credentials/{credential_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_workspace_agent_api_credential(
    agent_id: str,
    credential_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    await revoke_agent_api_credential(
        db,
        context.workspace.id,
        agent_id,
        credential_id,
        context.user,
        context.membership_role,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{agent_id}/api-credentials/{credential_id}/rotate",
    response_model=AgentApiCredentialCreateResponse,
    status_code=status.HTTP_201_CREATED,
)
async def rotate_workspace_agent_api_credential(
    agent_id: str,
    credential_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentApiCredentialCreateResponse:
    return await rotate_agent_api_credential(
        db,
        context.workspace.id,
        agent_id,
        credential_id,
        context.user,
        context.membership_role,
    )


@router.get("/{agent_id}/logs", response_model=AgentLogListResponse)
async def list_workspace_agent_logs(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AgentLogListResponse:
    return await list_agent_logs(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
        limit,
        offset,
    )


@router.get(
    "/{agent_id}/conversation-users",
    response_model=AgentConversationUserListResponse,
)
async def list_workspace_agent_conversation_users(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> AgentConversationUserListResponse:
    return await list_agent_conversation_users(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
        limit,
        offset,
    )


class AgentMonitoringDays(IntEnum):
    WEEK = 7
    MONTH = 30
    QUARTER = 90


@router.get("/{agent_id}/monitoring", response_model=AgentMonitoringResponse)
async def get_workspace_agent_monitoring(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    days: AgentMonitoringDays = AgentMonitoringDays.WEEK,
) -> AgentMonitoringResponse:
    return await get_agent_monitoring(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
        days.value,
    )


@router.get(
    "/{agent_id}/versions",
    response_model=AgentPublicationVersionListResponse,
)
async def list_workspace_agent_publication_versions(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentPublicationVersionListResponse:
    return await list_agent_publication_versions(
        db,
        context.workspace.id,
        agent_id,
        context.user,
    )


@router.get("", response_model=list[AgentResponse])
async def list_workspace_agents(
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[AgentResponse]:
    return await list_agents(
        db,
        context.workspace.id,
        context.user,
        limit,
        offset,
    )


@router.post("/import/preview")
async def preview_workspace_application_import(
    file: Annotated[UploadFile, File()],
    response: Response,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> ApplicationImportPreview:
    response.headers["Cache-Control"] = "no-store"
    return await preview_application_import(db, file)


@router.post("/import", status_code=status.HTTP_201_CREATED)
async def import_workspace_application(
    request: Request,
    file: Annotated[UploadFile, File()],
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    name: Annotated[str | None, Form(min_length=1, max_length=120)] = None,
    model_id: Annotated[str | None, Form(min_length=1, max_length=36)] = None,
    image_model_id: Annotated[str | None, Form(max_length=36)] = None,
    resource_mappings: Annotated[str | None, Form()] = None,
) -> AgentResponse:
    # FastAPI normalizes an empty form field to None. Omission preserves the
    # saved binding, whereas an explicitly empty value clears it.
    if image_model_id is None and "image_model_id" in await request.form():
        image_model_id = ""
    return await import_application(
        db,
        context.workspace.id,
        file,
        context.user,
        context.membership_role,
        name=name,
        model_id=model_id,
        image_model_id=image_model_id,
        resource_mappings=resource_mappings,
    )


@router.get(
    "/{agent_id}/export",
    response_class=Response,
    responses={200: {"content": {"application/octet-stream": {}}}},
)
async def export_workspace_application(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    data = await export_application(
        db, context.workspace.id, agent_id, context.user, context.membership_role
    )
    return Response(
        content=data,
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": 'attachment; filename="application.nf"',
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/{agent_id}/clone", status_code=status.HTTP_201_CREATED)
async def clone_workspace_application(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    payload: ApplicationCloneRequest | None = None,
) -> AgentResponse:
    return await clone_application(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
        payload.name if payload else None,
    )


@router.post("", response_model=AgentResponse, status_code=status.HTTP_201_CREATED)
async def create_workspace_agent(
    payload: AgentCreateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentResponse:
    return await create_agent(
        db,
        context.workspace.id,
        payload,
        context.user,
        context.membership_role,
    )


@router.get("/{agent_id}", response_model=AgentResponse)
async def get_workspace_agent(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentResponse:
    agent = await get_agent(db, context.workspace.id, agent_id)
    return await get_agent_response(
        db,
        agent,
        context.user,
    )


@router.get("/{agent_id}/avatar")
async def get_workspace_agent_avatar(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AgentAvatarResponse:
    return await get_agent_avatar(db, context.workspace.id, agent_id, context.user, settings)


@router.post("/{agent_id}/avatar", status_code=status.HTTP_201_CREATED)
async def upload_workspace_agent_avatar(
    agent_id: str,
    file: Annotated[UploadFile, File()],
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AgentAvatarResponse:
    return await upload_agent_avatar(
        db, context.workspace.id, agent_id, context.user, settings, file
    )


@router.post(
    "/{agent_id}/generate-instructions",
    response_model=AgentInstructionsGenerateResponse,
)
async def generate_workspace_agent_instructions(
    agent_id: str,
    payload: AgentInstructionsGenerateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AgentInstructionsGenerateResponse:
    agent = await get_agent(db, context.workspace.id, agent_id)
    require_agent_edit(agent, context.user)
    return await generate_agent_instructions(
        db,
        context.workspace.id,
        payload,
        settings,
        user_id=context.user.id,
    )


@router.get(
    "/{agent_id}/permissions",
    response_model=list[AgentPermissionResponse],
)
async def list_workspace_agent_permissions(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> list[AgentPermissionResponse]:
    agent = await get_agent(db, context.workspace.id, agent_id)
    require_agent_edit(agent, context.user)
    return await list_agent_permissions(db, agent, limit, offset)


@router.put(
    "/{agent_id}/permissions/{user_id}",
    response_model=AgentPermissionResponse,
)
async def grant_workspace_agent_permission(
    agent_id: str,
    user_id: str,
    payload: AgentPermissionUpsertRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentPermissionResponse:
    agent = await get_agent(db, context.workspace.id, agent_id)
    require_agent_edit(agent, context.user)
    return await upsert_agent_permission(
        db,
        agent,
        user_id,
        payload.permission,
        context.user,
    )


@router.delete(
    "/{agent_id}/permissions/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def revoke_workspace_agent_permission(
    agent_id: str,
    user_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    agent = await get_agent(db, context.workspace.id, agent_id)
    require_agent_edit(agent, context.user)
    await revoke_agent_permission(db, agent, user_id, context.user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{agent_id}", response_model=AgentResponse)
async def patch_workspace_agent(
    agent_id: str,
    payload: AgentUpdateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentResponse:
    agent = await get_agent(db, context.workspace.id, agent_id)
    return await update_agent(
        db,
        agent,
        payload,
        context.user,
        context.membership_role,
    )


@router.delete("/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_workspace_agent(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    agent = await get_agent(db, context.workspace.id, agent_id)
    await delete_agent(db, agent, context.user, context.membership_role)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{agent_id}/runs", response_model=list[AgentRunResponse])
async def list_workspace_agent_runs(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    conversation_id: Annotated[str | None, Query(min_length=1, max_length=36)] = None,
) -> list[AgentRunResponse]:
    return await list_agent_runs(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
        limit,
        offset,
        conversation_id,
    )


@router.post(
    "/{agent_id}/uploads",
    response_model=list[AgentUploadResponse],
    status_code=status.HTTP_201_CREATED,
)
async def upload_workspace_agent_attachments(
    agent_id: str,
    files: Annotated[list[UploadFile], File()],
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[AgentUploadResponse]:
    return await upload_workspace_agent_files(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
        files,
        settings,
    )


@router.get("/{agent_id}/chat-knowledge-bases")
async def workspace_chat_knowledge_bases(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[ChatKnowledgeBase]:
    return await list_chat_knowledge_bases(db, context.workspace.id, agent_id, context.user)


@router.get("/{agent_id}/chat-conversations")
async def workspace_chat_conversations(
    agent_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[ChatConversationReference]:
    return await list_chat_conversations(db, context.workspace.id, agent_id, context.user)


@router.post(
    "/{agent_id}/runs",
    response_model=AgentRunResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_workspace_agent_run(
    agent_id: str,
    payload: AgentRunCreateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRunResponse:
    return await create_agent_run(
        db,
        context.workspace.id,
        agent_id,
        payload.goal,
        context.user,
        context.membership_role,
        settings,
        conversation_id=payload.conversation_id,
        file_ids=payload.file_ids,
        approval_mode=payload.approval_mode,
        request_id=payload.request_id,
        use_memory=payload.use_memory,
        integration=payload.integration,
        selected_knowledge_ids=payload.knowledge_base_ids,
        reference_ids=payload.conversation_references,
    )


@router.get("/{agent_id}/runs/{run_id}", response_model=AgentRunResponse)
async def get_workspace_agent_run(
    agent_id: str,
    run_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRunResponse:
    return await get_agent_run_response(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        context.user,
        context.membership_role,
    )


@router.get("/{agent_id}/runs/{run_id}/attachments/{index}/text")
async def workspace_agent_attachment_text(
    agent_id: str,
    run_id: str,
    index: Annotated[int, Path(ge=0)],
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    response: Response,
) -> dict[str, str]:
    run = await get_agent_run_entity(
        db, context.workspace.id, agent_id, run_id, context.user, context.membership_role
    )
    response.headers["Cache-Control"] = "private, no-store"
    return {"text": await read_pasted_attachment(db, run, index)}


@router.post("/{agent_id}/runs/{run_id}/cancel", response_model=AgentRunResponse)
async def cancel_workspace_agent_run(
    agent_id: str,
    run_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRunResponse:
    """
    Cancel an agent run within a workspace.
    
    Parameters:
    	agent_id (str): Identifier of the agent that owns the run.
    	run_id (str): Identifier of the run to cancel.
    
    Returns:
    	AgentRunResponse: The updated agent run.
    """
    return await cancel_agent_run(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        context.user,
        context.membership_role,
    )


@router.post("/{agent_id}/runs/{run_id}/regenerate", response_model=AgentRunResponse)
async def regenerate_workspace_agent_run(
    agent_id: str,
    run_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    payload: AgentRunRegenerateRequest | None = None,
) -> AgentRunResponse:
    """
    Regenerate a workspace-scoped agent run.
    
    Parameters:
        agent_id (str): Identifier of the agent that owns the run.
        run_id (str): Identifier of the run to regenerate.
    
    Returns:
        AgentRunResponse: The regenerated agent run.
    """
    return await regenerate_agent_run(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        context.user,
        context.membership_role,
        settings,
        payload.goal if payload else None,
        request_id=payload.request_id if payload else None,
    )


@router.post("/{agent_id}/runs/{run_id}/feedback", response_model=AgentRunResponse)
async def set_workspace_agent_run_feedback(
    agent_id: str,
    run_id: str,
    payload: RunFeedbackRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRunResponse:
    """Submit feedback for an agent run.
    
    Parameters:
        payload (RunFeedbackRequest): Feedback value to apply to the run.
    
    Returns:
        AgentRunResponse: The updated agent run.
    """
    return await set_agent_run_feedback(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        context.user,
        context.membership_role,
        payload.value,
    )


@router.get(
    "/{agent_id}/runs/{run_id}/tool-calls",
    response_model=list[AgentToolCallResponse],
)
async def list_workspace_agent_run_tool_calls(
    agent_id: str,
    run_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[AgentToolCallResponse]:
    return await list_agent_run_tool_calls(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        context.user,
        context.membership_role,
    )


@router.post(
    "/{agent_id}/runs/stream",
    response_class=StreamingResponse,
    responses=RUN_STREAM_RESPONSES,
)
async def stream_workspace_agent_run(
    agent_id: str,
    payload: AgentRunCreateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> StreamingResponse:
    attachment_context, attachments, input_files = await resolve_workspace_agent_files(
        db,
        context.workspace.id,
        agent_id,
        context.user,
        context.membership_role,
        payload.file_ids,
        settings,
    )
    run, model = await prepare_agent_run(
        db,
        context.workspace.id,
        agent_id,
        payload.goal,
        context.user,
        context.membership_role,
        persist=True,
        conversation_id=payload.conversation_id,
        attachment_context=attachment_context,
        attachments=attachments,
        input_files=input_files,
        settings=settings,
        approval_mode=payload.approval_mode,
        use_memory=payload.use_memory,
        integration=payload.integration,
        selected_knowledge_ids=payload.knowledge_base_ids,
        reference_ids=payload.conversation_references,
    )
    await enqueue_prepared_agent_run(
        run.id,
        settings,
        unified=run.configuration_source in {"draft", "published"},
    )
    await db.rollback()

    return run_stream_response(
        stream_agent_run(
            db,
            run,
            model,
            context.user,
            context.membership_role,
            settings,
            persist=True,
        )
    )


@router.get(
    "/{agent_id}/runs/{run_id}/stream",
    response_class=StreamingResponse,
    responses=RUN_STREAM_RESPONSES,
)
async def reconnect_workspace_agent_run(
    agent_id: str,
    run_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
    after: Annotated[int, Query(ge=0)] = 0,
    live_after: Annotated[str, Query(pattern=r"^[0-9]+-[0-9]+$")] = "0-0",
) -> StreamingResponse:
    run = await get_agent_run_entity(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        context.user,
        context.membership_role,
    )
    await db.rollback()

    return run_stream_response(
        stream_agent_run(
            db,
            run,
            None,
            context.user,
            context.membership_role,
            settings,
            after=after,
            live_after=live_after,
        )
    )


@router.post(
    "/{agent_id}/runs/{run_id}/tool-calls/{call_id}/approve",
    response_model=AgentRunResponse,
)
async def approve_workspace_agent_tool_call(
    agent_id: str,
    run_id: str,
    call_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRunResponse:
    return await resolve_agent_tool_approval(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        call_id,
        context.user,
        context.membership_role,
        settings,
        approve=True,
    )


@router.post(
    "/{agent_id}/runs/{run_id}/tool-calls/{call_id}/reject",
    response_model=AgentRunResponse,
)
async def reject_workspace_agent_tool_call(
    agent_id: str,
    run_id: str,
    call_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> AgentRunResponse:
    return await resolve_agent_tool_approval(
        db,
        context.workspace.id,
        agent_id,
        run_id,
        call_id,
        context.user,
        context.membership_role,
        settings,
        approve=False,
    )
