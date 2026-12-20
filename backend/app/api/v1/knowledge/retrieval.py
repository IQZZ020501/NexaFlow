from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    WorkspaceContext,
    get_settings,
    get_workspace_context_from_path,
)
from app.application.knowledge.documents.service import (
    get_knowledge_base,
    require_knowledge_base_permission,
    retrieve_knowledge_base,
)
from app.application.knowledge.retrieval.service import (
    knowledge_usage,
    record_retrieval_usage,
)
from app.infra.config.settings import Settings
from app.infra.db.session import get_db
from app.schemas.knowledge import (
    KnowledgeQueryHitResponse,
    KnowledgeQueryInspectResponse,
    KnowledgeQueryRequest,
)
from app.schemas.knowledge.contracts import KnowledgeUsageResponse

router = APIRouter(
    prefix="/workspaces/{workspace_id}/knowledge-bases",
    tags=["knowledge"],
)


@router.post(
    "/{knowledge_base_id}/query",
    response_model=list[KnowledgeQueryHitResponse],
)
async def query_workspace_knowledge_base(
    knowledge_base_id: str,
    payload: KnowledgeQueryRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[KnowledgeQueryHitResponse]:
    knowledge_base = await get_knowledge_base(
        db,
        context.workspace.id,
        knowledge_base_id,
    )
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"view", "edit"},
    )
    result = await retrieve_knowledge_base(
        db, knowledge_base, payload, settings, user_id=context.user.id
    )
    await record_retrieval_usage(db, [(knowledge_base, result)], payload.query, context.user.id)
    return result.hits


@router.get("/{knowledge_base_id}/usage")
async def workspace_knowledge_usage(
    knowledge_base_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeUsageResponse:
    base = await get_knowledge_base(db, context.workspace.id, knowledge_base_id)
    await require_knowledge_base_permission(db, base, context.user, {"view", "edit"})
    return await knowledge_usage(db, base, context.user.id)


@router.post(
    "/{knowledge_base_id}/query/inspect",
    response_model=KnowledgeQueryInspectResponse,
)
async def inspect_workspace_knowledge_base(
    knowledge_base_id: str,
    payload: KnowledgeQueryRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> KnowledgeQueryInspectResponse:
    knowledge_base = await get_knowledge_base(
        db,
        context.workspace.id,
        knowledge_base_id,
    )
    await require_knowledge_base_permission(
        db,
        knowledge_base,
        context.user,
        {"view", "edit"},
    )
    return await retrieve_knowledge_base(
        db, knowledge_base, payload, settings, user_id=context.user.id
    )
