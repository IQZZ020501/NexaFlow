"""Public use cases for personal integration installations."""

from fastapi import HTTPException

from app.domain.tools.integrations import mailbox, service
from app.domain.tools.integrations.catalog import OPERATIONS, PROVIDERS
from app.infra.db.repositories.tools import feishu_chat
from app.infra.db.repositories.tools import integrations as repository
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


async def feishu_chat_settings(db, workspace_id, actor):
    connection = await repository.connection(db, workspace_id, actor.id, "feishu")
    binding = (
        await feishu_chat.for_connection(db, connection.id) if connection else None
    )
    online = bool(
        binding
        and binding.online
        and binding.lease_id
        and await feishu_chat.current(db, binding.id, lease_id=binding.lease_id)
    )
    return {
        "agents": await feishu_chat.choices(db, workspace_id, actor.id),
        "agent_id": binding.agent_id if binding else None,
        "allow_groups": binding.allow_groups if binding else False,
        "online": online,
    }


async def authorize_feishu_chat(db, workspace_id, actor, settings, payload):
    if not settings.execution_enabled:
        raise HTTPException(503, provider_api.CLI_REQUIRED)
    choices = await feishu_chat.choices(db, workspace_id, actor.id)
    if not any(item["id"] == payload.agent_id for item in choices):
        raise HTTPException(404, "Published agent not found.")
    return await service.reauthorize_feishu(
        db, workspace_id, actor, settings, chat=payload.model_dump()
    )


async def disable_feishu_chat(db, workspace_id, actor):
    connection = await repository.connection(
        db, workspace_id, actor.id, "feishu", lock=True
    )
    if connection:
        await feishu_chat.remove(db, connection.id)
        # A late approval in another window must not re-enable the listener.
        await repository.clear_authorizations(
            db,
            connection.id,
            statuses=("chat_registering", "chat_pending", "chat_processing"),
        )
        await db.commit()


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
    "authorize_feishu_chat",
    "disable_feishu_chat",
    "feishu_chat_settings",
    "callback",
    "cancel",
    "connect_mailbox",
    "integration_catalog",
    "list_integrations",
    "reauthorize_feishu",
    "sync_tools",
    "uninstall",
]
