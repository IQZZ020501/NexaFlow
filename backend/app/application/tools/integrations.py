"""Public use cases for personal integration installations."""

from fastapi import HTTPException

from app.domain.tools.integrations import mailbox, service
from app.domain.tools.integrations.catalog import OPERATIONS, PROVIDERS
from app.ports import integrations as provider_api


def integration_catalog():
    """Show supported operations even before a member connects an account."""
    return [
        {"provider": provider, "operations": operations}
        for provider, operations in OPERATIONS.items()
    ]


async def list_integrations(db, workspace_id, actor, settings):
    return [
        {
            **await service.status(db, workspace_id, actor.id, provider, settings=settings),
            "configured": provider == "mailbox" or settings.execution_enabled,
        }
        for provider in PROVIDERS
    ]


async def connect_mailbox(db, workspace_id, actor, payload, settings):
    return await mailbox.connect(db, workspace_id, actor, payload, settings)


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
    return {**result, "configured": provider == "mailbox" or settings.execution_enabled}


async def sync_tools(db, workspace_id, actor, provider, settings):
    if provider == "mailbox":
        return await service.sync_tools(db, workspace_id, actor, provider, settings=settings)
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
    "connect_mailbox",
    "integration_catalog",
    "list_integrations",
    "reauthorize_feishu",
    "sync_tools",
    "uninstall",
]
