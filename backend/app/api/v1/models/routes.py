from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    WorkspaceContext,
    get_settings,
    get_workspace_context_from_path,
    require_password_changed,
)
from app.application.models.service import (
    create_registered_model,
    delete_registered_model,
    get_model_credential_form,
    get_registered_model,
    list_base_models,
    list_model_types,
    list_provider_catalog,
    list_registered_models,
    model_to_response,
    update_registered_model,
)
from app.entities.identity.user import User
from app.infra.config.settings import Settings
from app.infra.db.session import get_db
from app.schemas.models.contracts import (
    BaseModelOptionResponse,
    ModelCredentialFieldResponse,
    ModelProviderCatalogResponse,
    ModelTypeOptionResponse,
    RegisteredModelCreateRequest,
    RegisteredModelResponse,
    RegisteredModelUpdateRequest,
)

router = APIRouter(tags=["llm"])


@router.get("/model-providers", response_model=list[ModelProviderCatalogResponse])
async def list_model_provider_catalog(
    user: Annotated[User, Depends(require_password_changed)],
    model_type: str | None = None,
) -> list[ModelProviderCatalogResponse]:
    _ = user
    return list_provider_catalog(model_type)


@router.get("/model-providers/model-types", response_model=list[ModelTypeOptionResponse])
async def list_model_provider_model_types(
    user: Annotated[User, Depends(require_password_changed)],
    provider: str,
) -> list[ModelTypeOptionResponse]:
    _ = user
    return list_model_types(provider)


@router.get("/model-providers/base-models", response_model=list[BaseModelOptionResponse])
async def list_model_provider_base_models(
    user: Annotated[User, Depends(require_password_changed)],
    provider: str,
    model_type: str,
) -> list[BaseModelOptionResponse]:
    _ = user
    return list_base_models(provider, model_type)


@router.get("/model-providers/credential-form", response_model=list[ModelCredentialFieldResponse])
async def get_model_provider_credential_form(
    user: Annotated[User, Depends(require_password_changed)],
    provider: str,
    model_type: str | None = None,
) -> list[ModelCredentialFieldResponse]:
    _ = user
    return get_model_credential_form(provider, model_type)


@router.get("/workspaces/{workspace_id}/models", response_model=list[RegisteredModelResponse])
async def list_workspace_models(
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
    folder_id: Annotated[str | None, Query(max_length=36)] = None,
    visibility: Literal["personal", "workspace"] | None = None,
    sort: Annotated[
        Literal["updated_at", "created_at", "name"],
        Query(),
    ] = "created_at",
) -> list[RegisteredModelResponse]:
    return await list_registered_models(
        db,
        context.workspace.id,
        limit,
        offset,
        folder_id,
        sort,
        actor=context.user,
        workspace_role=context.membership_role,
        visibility=visibility,
    )


@router.post(
    "/workspaces/{workspace_id}/models",
    response_model=RegisteredModelResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_workspace_model(
    payload: RegisteredModelCreateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RegisteredModelResponse:
    return await create_registered_model(
        db,
        context.workspace.id,
        payload,
        context.user,
        settings,
        context.membership_role,
    )


@router.get("/workspaces/{workspace_id}/models/{model_id}", response_model=RegisteredModelResponse)
async def get_workspace_model(
    model_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RegisteredModelResponse:
    model = await get_registered_model(db, context.workspace.id, model_id, context.user)
    return model_to_response(model, context.user, context.membership_role)


@router.patch("/workspaces/{workspace_id}/models/{model_id}", response_model=RegisteredModelResponse)
async def patch_workspace_model(
    model_id: str,
    payload: RegisteredModelUpdateRequest,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    settings: Annotated[Settings, Depends(get_settings)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> RegisteredModelResponse:
    model = await get_registered_model(db, context.workspace.id, model_id, context.user)
    return await update_registered_model(
        db, model, payload, context.user, settings, context.membership_role
    )


@router.delete("/workspaces/{workspace_id}/models/{model_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_workspace_model(
    model_id: str,
    context: Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> Response:
    model = await get_registered_model(db, context.workspace.id, model_id, context.user)
    await delete_registered_model(db, model, context.user, context.membership_role)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
