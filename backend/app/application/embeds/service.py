"""Run published applications with API tool restrictions and per-frame identities."""

from fastapi import HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.application import agents
from app.application.embeds.sessions import (
    EmbedSession,
    embed_context,
    embed_launcher,
    limit_embed_requests,
    open_embed_session,
    verify_embed_session,
)
from app.application.workflows.definitions import service as workflows
from app.infra.config.settings import Settings
from app.schemas.agents.contracts import AgentUploadResponse, ExternalAgentRunResponse
from app.schemas.agents.embed_runtime import EmbedRun, EmbedRuns, EmbedUploads
from app.schemas.workflows.contracts import (
    ExternalWorkflowRunCreateRequest,
    WorkflowFormSubmitRequest,
)


def _chat_response(run: EmbedRun) -> EmbedRun:
    # Do not forward tool details, reasoning, or extracted workflow inputs to frames.
    run.progress = []
    if isinstance(run, ExternalAgentRunResponse):
        run.questions = []
        run.session_inputs = []
    else:
        run.tool_calls = []
        files = run.inputs.get("files") or []
        run.inputs = {"question": run.inputs.get("question", "")}
        if files:
            run.inputs["files"] = [
                {
                    key: item[key]
                    for key in ("name", "size_bytes", "category")
                    if key in item
                }
                for item in files
                if isinstance(item, dict)
            ]
    return run


async def create_embed_run(
    db: AsyncSession,
    settings: Settings,
    session: EmbedSession,
    payload: ExternalWorkflowRunCreateRequest,
    ip: str | None,
) -> EmbedRun:
    context = session.context
    publication = context.publication
    if payload.file_ids and not context.policy.allow_uploads:
        raise HTTPException(403, "File upload is disabled.")
    # The IP bucket also covers visitors who reset their anonymous session.
    if context.policy.access_mode == "anonymous":
        await limit_embed_requests(
            settings,
            publication.agent.id,
            ip,
            "run",
            settings.agent_external_consumer_runs_per_minute,
        )
    if context.app_type == "agent":
        return _chat_response(
            await agents.create_external_agent_run(
                db,
                publication,
                "api",
                session.consumer_id,
                payload.question,
                settings,
                conversation_id=payload.conversation_id,
                file_ids=payload.file_ids,
                use_memory=False,
            )
        )
    return _chat_response(
        await workflows.create_external_workflow_run(
            db,
            publication,
            "api",
            session.consumer_id,
            payload,
            publication.publisher,
            settings,
        )
    )


async def upload_embed_files(
    db: AsyncSession,
    settings: Settings,
    session: EmbedSession,
    files: list[UploadFile],
    ip: str | None,
) -> EmbedUploads:
    context = session.context
    if not context.policy.allow_uploads:
        raise HTTPException(403, "File upload is disabled.")
    publication = context.publication
    await limit_embed_requests(
        settings,
        publication.agent.id,
        ip,
        "upload",
        settings.agent_external_consumer_runs_per_minute,
    )
    upload = (
        agents.upload_public_agent_files
        if context.app_type == "agent"
        else workflows.upload_public_workflow_files
    )
    items = await upload(
        db,
        publication,
        publication.publisher.id,
        files,
        settings,
        embed_consumer_id=session.consumer_id,
    )
    return EmbedUploads(
        items=[
            AgentUploadResponse.model_validate(item, from_attributes=True)
            for item in items
        ]
    )


async def list_embed_runs(
    db: AsyncSession, session: EmbedSession, conversation_id: str | None
) -> EmbedRuns:
    context = session.context
    if not context.policy.show_history:
        raise HTTPException(403, "Chat history is disabled.")
    fetch = (
        agents.list_external_agent_runs
        if context.app_type == "agent"
        else workflows.list_external_workflow_runs
    )
    runs = await fetch(
        db,
        context.publication.agent.id,
        "api",
        session.consumer_id,
        100,
        0,
        conversation_id,
    )
    return EmbedRuns(items=[_chat_response(run) for run in runs.items])


async def get_embed_run(
    db: AsyncSession, session: EmbedSession, run_id: str
) -> EmbedRun:
    application_id = session.context.publication.agent.id
    if session.context.app_type == "agent":
        run = await agents.get_external_agent_run(
            db, application_id, run_id, "api", session.consumer_id
        )
        return _chat_response(agents.external_run_to_response(run))
    return _chat_response(
        await workflows.get_external_workflow_run(
            db, application_id, run_id, "api", session.consumer_id
        )
    )


async def cancel_embed_run(
    db: AsyncSession, session: EmbedSession, run_id: str
) -> EmbedRun:
    context = session.context
    cancel = (
        agents.cancel_external_agent_run
        if context.app_type == "agent"
        else workflows.cancel_external_workflow_run
    )
    return _chat_response(
        await cancel(
            db, context.publication.agent.id, run_id, "api", session.consumer_id
        )
    )


async def submit_embed_form(
    db: AsyncSession,
    settings: Settings,
    session: EmbedSession,
    run_id: str,
    payload: WorkflowFormSubmitRequest,
) -> EmbedRun:
    if session.context.app_type != "workflow":
        raise HTTPException(404, "Workflow run not found.")
    return _chat_response(
        await workflows.submit_external_workflow_form(
            db,
            session.context.publication.agent.id,
            run_id,
            "api",
            session.consumer_id,
            payload,
            settings,
        )
    )


__all__ = [
    "EmbedSession",
    "embed_context",
    "embed_launcher",
    "open_embed_session",
    "verify_embed_session",
    "create_embed_run",
    "upload_embed_files",
    "list_embed_runs",
    "get_embed_run",
    "cancel_embed_run",
    "submit_embed_form",
]
