from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import ValidationError, WrapValidator

from app.api.deps import (
    AppSettingsDep,
    DbSessionDep,
    WorkspaceContext,
    get_workspace_context_from_path,
)
from app.api.v1.run_stream import RUN_STREAM_RESPONSES, run_stream_response
from app.application.tools import integrations
from app.schemas.tools.integrations import (
    CliIntegrationProvider,
    FeishuChatRequest,
    FeishuChatResponse,
    IntegrationAuthorizeResponse,
    IntegrationCallbackRequest,
    IntegrationCancelRequest,
    IntegrationCatalogEntry,
    IntegrationProvider,
    IntegrationResponse,
    MailboxConnectRequest,
)

router = APIRouter(
    prefix="/workspaces/{workspace_id}/integrations", tags=["integrations"]
)
Context = Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)]


@router.get("", response_model=list[IntegrationResponse])
async def list_integrations(
    context: Context, db: DbSessionDep, settings: AppSettingsDep
):
    return await integrations.list_integrations(
        db, context.workspace.id, context.user, settings
    )


@router.get("/catalog", response_model=list[IntegrationCatalogEntry])
async def integration_catalog(context: Context):
    return integrations.integration_catalog()


def _validate_mailbox(value, handler):
    # Missing fields in default validation errors can echo the complete request.
    try:
        return handler(value)
    except ValidationError:
        raise HTTPException(422, "Invalid mailbox settings.") from None


@router.post("/mailbox/connect", response_model=IntegrationResponse)
async def connect_mailbox(
    payload: Annotated[MailboxConnectRequest, WrapValidator(_validate_mailbox)],
    context: Context,
    db: DbSessionDep,
    settings: AppSettingsDep,
):
    return await integrations.connect_mailbox(
        db, context.workspace.id, context.user, payload, settings
    )


@router.post(
    "/{provider}/authorize",
    response_model=IntegrationAuthorizeResponse,
    responses=RUN_STREAM_RESPONSES,
)
async def authorize_integration(
    provider: CliIntegrationProvider,
    context: Context,
    db: DbSessionDep,
    settings: AppSettingsDep,
    origin: Annotated[str | None, Header(max_length=2048)] = None,
    accept: Annotated[str | None, Header()] = None,
):
    if accept == "text/event-stream":
        stream = run_stream_response(
            integrations.authorization_events(
                db,
                context.workspace.id,
                context.user,
                provider,
                settings,
                browser_origin=origin,
            )
        )
        stream.headers["Cache-Control"] = "no-store, no-transform"
        return stream
    return await integrations.authorize(
        db,
        context.workspace.id,
        context.user,
        provider,
        settings,
        browser_origin=origin,
    )


@router.get("/feishu/chat")
async def feishu_chat_settings(
    context: Context, db: DbSessionDep
) -> FeishuChatResponse:
    return await integrations.feishu_chat_settings(
        db, context.workspace.id, context.user
    )


@router.post("/feishu/chat/authorize", response_model=IntegrationAuthorizeResponse)
async def authorize_feishu_chat(
    payload: FeishuChatRequest,
    context: Context,
    db: DbSessionDep,
    settings: AppSettingsDep,
):
    return await integrations.authorize_feishu_chat(
        db, context.workspace.id, context.user, settings, payload
    )


@router.delete("/feishu/chat", status_code=204)
async def disable_feishu_chat(context: Context, db: DbSessionDep) -> None:
    await integrations.disable_feishu_chat(db, context.workspace.id, context.user)


@router.post("/feishu/reauthorize", response_model=IntegrationAuthorizeResponse)
async def reauthorize_feishu(
    context: Context, db: DbSessionDep, settings: AppSettingsDep
):
    return await integrations.reauthorize_feishu(
        db, context.workspace.id, context.user, settings
    )


@router.post("/{provider}/callback", response_model=IntegrationResponse)
async def complete_integration(
    provider: CliIntegrationProvider,
    payload: IntegrationCallbackRequest,
    context: Context,
    db: DbSessionDep,
    settings: AppSettingsDep,
):
    return await integrations.callback(
        db, context.workspace.id, context.user, provider, payload, settings
    )


@router.post("/{provider}/cancel", status_code=204)
async def cancel_integration(
    provider: CliIntegrationProvider,
    payload: IntegrationCancelRequest,
    context: Context,
    db: DbSessionDep,
):
    await integrations.cancel(
        db, context.workspace.id, context.user, provider, payload.state
    )


@router.delete("/{provider}", response_model=IntegrationResponse)
async def uninstall_integration(
    provider: IntegrationProvider,
    context: Context,
    db: DbSessionDep,
    settings: AppSettingsDep,
):
    return await integrations.uninstall(
        db, context.workspace.id, context.user, provider, settings
    )


@router.post("/{provider}/sync", response_model=IntegrationResponse)
async def sync_integration_tools(
    provider: IntegrationProvider,
    context: Context,
    db: DbSessionDep,
    settings: AppSettingsDep,
):
    return await integrations.sync_tools(
        db, context.workspace.id, context.user, provider, settings
    )
