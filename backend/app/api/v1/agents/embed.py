"""Isolated embed surface. No management credentials are sent to the host page."""

from typing import Annotated

from fastapi import APIRouter, Depends, File, Query, Request, Response, UploadFile
from fastapi.security import HTTPAuthorizationCredentials

from app.api.deps import AppSettingsDep, DbSessionDep, bearer_scheme
from app.application.embeds.service import (
    EmbedSession,
    cancel_embed_run,
    create_embed_run,
    embed_context,
    embed_launcher,
    get_embed_run,
    list_embed_runs,
    open_embed_session,
    submit_embed_form,
    upload_embed_files,
    verify_embed_session,
)
from app.schemas.agents.embed import EmbedSettings
from app.schemas.agents.embed_runtime import (
    EmbedLauncher,
    EmbedRun,
    EmbedRuns,
    EmbedSessionRequest,
    EmbedSessionResponse,
    EmbedUploads,
)
from app.schemas.workflows.contracts import (
    ExternalWorkflowRunCreateRequest,
    WorkflowFormSubmitRequest,
)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "private, no-store"


router = APIRouter(
    prefix="/embed/{application_id}", tags=["embed"], dependencies=[Depends(_no_store)]
)
Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)]


async def _session(
    application_id: str,
    db: DbSessionDep,
    settings: AppSettingsDep,
    credentials: Credentials,
) -> EmbedSession:
    return await verify_embed_session(
        db, settings, application_id, credentials.credentials if credentials else ""
    )


SessionDep = Annotated[EmbedSession, Depends(_session)]


@router.get("/policy")
async def policy(
    application_id: str,
    origin: Annotated[str, Query(min_length=1, max_length=260)],
    db: DbSessionDep,
) -> EmbedSettings:
    return (await embed_context(db, application_id, origin)).policy


@router.get("/launcher")
async def launcher(
    application_id: str,
    request: Request,
    response: Response,
    db: DbSessionDep,
    settings: AppSettingsDep,
) -> EmbedLauncher:
    # Same-origin browser GETs omit Origin. The widget sends only the origin as referrer.
    origin = request.headers.get("origin") or request.headers.get(
        "referer", ""
    ).removesuffix("/")
    result = await embed_launcher(
        db, settings, application_id, origin, request.client.host if request.client else None
    )
    response.headers["Access-Control-Allow-Origin"] = origin
    response.headers["Vary"] = "Origin"
    return result


@router.post("/session")
async def open_session(
    application_id: str,
    payload: EmbedSessionRequest,
    request: Request,
    db: DbSessionDep,
    settings: AppSettingsDep,
    credentials: Credentials,
) -> EmbedSessionResponse:
    return await open_embed_session(
        db,
        settings,
        application_id,
        payload,
        credentials.credentials if credentials else "",
        request.client.host if request.client else None,
    )


@router.post("/uploads", status_code=201)
async def upload_files(
    files: Annotated[list[UploadFile], File()],
    request: Request,
    session: SessionDep,
    db: DbSessionDep,
    settings: AppSettingsDep,
) -> EmbedUploads:
    return await upload_embed_files(
        db, settings, session, files, request.client.host if request.client else None
    )


@router.post("/runs", status_code=201)
async def create_run(
    payload: ExternalWorkflowRunCreateRequest,
    request: Request,
    session: SessionDep,
    db: DbSessionDep,
    settings: AppSettingsDep,
) -> EmbedRun:
    return await create_embed_run(
        db, settings, session, payload, request.client.host if request.client else None
    )


@router.get("/runs")
async def list_runs(
    session: SessionDep,
    db: DbSessionDep,
    conversation_id: Annotated[str | None, Query(min_length=1, max_length=36)] = None,
) -> EmbedRuns:
    return await list_embed_runs(db, session, conversation_id)


@router.get("/runs/{run_id}")
async def get_run(run_id: str, session: SessionDep, db: DbSessionDep) -> EmbedRun:
    return await get_embed_run(db, session, run_id)


@router.post("/runs/{run_id}/cancel")
async def cancel_run(run_id: str, session: SessionDep, db: DbSessionDep) -> EmbedRun:
    return await cancel_embed_run(db, session, run_id)


@router.post("/runs/{run_id}/form")
async def submit_form(
    run_id: str,
    payload: WorkflowFormSubmitRequest,
    session: SessionDep,
    db: DbSessionDep,
    settings: AppSettingsDep,
) -> EmbedRun:
    return await submit_embed_form(db, settings, session, run_id, payload)
