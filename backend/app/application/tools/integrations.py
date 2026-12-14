"""Public use cases for personal integration installations."""

from fastapi import HTTPException

from app.domain.tools.integrations import service
from app.domain.tools.integrations.catalog import PROVIDERS
from app.ports import integrations as provider_api


async def list_integrations(db, workspace_id, actor, settings):
    return [
        {
            **await service.status(db, workspace_id, actor.id, provider),
            "configured": settings.execution_enabled,
        }
        for provider in PROVIDERS
    ]


async def authorize(
    db, workspace_id, actor, provider, settings, *, browser_origin=None
):
    return await service.begin(
        db, workspace_id, actor, provider, settings, browser_origin=browser_origin
    )


async def reauthorize_feishu(db, workspace_id, actor, settings):
    if not settings.execution_enabled:
        raise HTTPException(503, provider_api.CLI_REQUIRED)
    return await service.reauthorize_feishu(db, workspace_id, actor, settings)


async def callback(db, workspace_id, actor, provider, payload, settings):
    service.provider_definition(provider)
    if not settings.execution_enabled:
        raise HTTPException(503, provider_api.CLI_REQUIRED)
    return await service.complete(db, workspace_id, actor, provider, payload, settings)


async def cancel(db, workspace_id, actor, provider, state):
    await service.cancel(db, workspace_id, actor, provider, state)


async def uninstall(db, workspace_id, actor, provider, settings):
    result = await service.uninstall(db, workspace_id, actor, provider)
    return {**result, "configured": settings.execution_enabled}


async def sync_tools(db, workspace_id, actor, provider, settings):
    if not settings.execution_enabled:
        raise HTTPException(503, provider_api.CLI_REQUIRED)
    state = await service.status(db, workspace_id, actor.id, provider)
    if state["status"] != "connected":
        raise HTTPException(
            409, "Integration is not installed for this user. Please install again."
        )
    await db.commit()
    try:
        await provider_api.install_cli(provider, workspace_id, settings)
    except provider_api.IntegrationProviderError as exc:
        raise HTTPException(503, str(exc)) from exc
    return await service.sync_tools(db, workspace_id, actor, provider)


__all__ = [
    "authorize",
    "callback",
    "cancel",
    "list_integrations",
    "reauthorize_feishu",
    "sync_tools",
    "uninstall",
]
