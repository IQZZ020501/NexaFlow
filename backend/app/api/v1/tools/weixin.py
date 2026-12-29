from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import ValidationError, WrapValidator

from app.api.deps import (
    AppSettingsDep,
    DbSessionDep,
    WorkspaceContext,
    get_workspace_context_from_path,
)
from app.application import weixin
from app.schemas.tools.weixin import (
    WeixinAttempt,
    WeixinBind,
    WeixinPoll,
    WeixinQR,
    WeixinResult,
    WeixinSettings,
)

router = APIRouter(
    prefix="/workspaces/{workspace_id}/integrations/weixin", tags=["integrations"]
)
Context = Annotated[WorkspaceContext, Depends(get_workspace_context_from_path)]


@router.get("", response_model=WeixinSettings)
async def channel(context: Context, db: DbSessionDep):
    return await weixin.info(db, context.workspace.id, context.user.id)


@router.post("/qr", response_model=WeixinQR)
async def bind(
    payload: WeixinBind, context: Context, db: DbSessionDep, settings: AppSettingsDep
):
    return await weixin.start(
        db, context.workspace.id, context.user.id, payload.agent_id, settings
    )


def _validate_poll(value, handler):
    # Missing fields in a default FastAPI error can echo the complete PIN request.
    try:
        return handler(value)
    except ValidationError:
        raise HTTPException(422, "Invalid Weixin PIN.") from None


@router.post("/poll", response_model=WeixinResult)
async def poll(
    payload: Annotated[WeixinPoll, WrapValidator(_validate_poll)],
    context: Context,
    db: DbSessionDep,
    settings: AppSettingsDep,
):
    pin = payload.pin.get_secret_value() if payload.pin is not None else None
    if pin is not None and not (
        pin.isascii() and pin.isdigit() and 1 <= len(pin) <= 12
    ):
        raise HTTPException(422, "Invalid Weixin PIN.")
    return await weixin.poll(
        db, context.workspace.id, context.user.id, payload.state, pin, settings
    )


@router.post("/cancel", status_code=204)
async def cancel(payload: WeixinAttempt, context: Context, db: DbSessionDep) -> None:
    await weixin.cancel(db, context.workspace.id, context.user.id, payload.state)


@router.delete("", status_code=204)
async def disconnect(context: Context, db: DbSessionDep) -> None:
    await weixin.disconnect(db, context.workspace.id, context.user.id)
