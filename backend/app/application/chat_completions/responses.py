"""Responses are views of authorized Runs, with one turn per interaction."""

import re
from collections.abc import AsyncIterator
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.application import agents
from app.application.chat_completions.interactions import pending_call, resume
from app.application.chat_completions.live import TextDelta
from app.application.chat_completions.published import (
    ChatRun,
    completed_result,
    start_application,
    subject_hash,
    wait_for_run,
)
from app.application.runs.lifecycle import (
    cancel_run_tree,
    close_cancelled_execution_sessions,
)
from app.domain.agents.approval import is_responses_run
from app.domain.agents.models import agent_run_display_status
from app.domain.applications.admission import aware
from app.entities.runs import AgentRun
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.runs.leases import expire_agent_chat_waits
from app.infra.db.repositories.runs.responses import continuation, owns_response_run
from app.infra.db.session import database_now
from app.schemas.openai_files import APIFilePart
from app.schemas.responses import (
    ApplicationModel,
    ApplicationResponse,
    OutputMessage,
    OutputText,
    ResponseCreate,
    ResponseUsage,
)

_INTERACTIVE_STATES = {"awaiting_input", "awaiting_approval"}


def _run_id(response_id: str) -> str:
    match = re.fullmatch(r"resp_([0-9a-f]{32})(?:_[0-9a-f]{32})?", response_id)
    if not match:
        raise HTTPException(404, "Response not found.")
    return str(UUID(hex=match[1]))


async def published_model(
    db: AsyncSession, token: str, model_id: str | None = None
) -> ApplicationModel:
    context, _ = await agents.authenticate_agent_api_credential(
        db, None, token, application_type=None
    )
    app = context.agent
    if model_id is not None and model_id != app.id:
        raise HTTPException(404, "Model not found.")
    return ApplicationModel(
        id=app.id,
        name=context.publication.name if context.publication else app.name,
        application_type="workflow" if app.app_type == "workflow" else "agent",
        created=int(aware(app.created_at).timestamp()),
    )


async def _load(
    db: AsyncSession,
    token: str,
    response_id: str,
    *,
    lock: bool = False,
    model: str | None = None,
    chat: bool = False,
    user: str | None = None,
) -> tuple[AgentRun, ApplicationResponse]:
    context, key = await agents.authenticate_agent_api_credential(
        db, model, token, application_type=None
    )
    run_id = _run_id(response_id)
    if not await owns_response_run(
        db, context.agent.workspace_id, context.agent.id, key.id, run_id, lock=lock
    ):
        raise HTTPException(404, "Response not found.")
    run = await runs.get_agent_run_by_id(db, run_id)
    if not lock and run and agent_run_display_status(run.status) in _INTERACTIVE_STATES:
        # Keep the turn ID and the pending call consistent with a concurrent
        # submission. Ordinary queued/running polls do not lock the worker.
        run = await runs.get_agent_run_by_id(db, run_id, for_update=True)
    if run is None or not is_responses_run(run):
        raise HTTPException(404, "Response not found.")
    metadata = run.application_snapshot["responses"]
    if bool(metadata.get("chat")) != chat:
        raise HTTPException(404, "Response not found.")
    owner = run.application_snapshot.get("api_memory")
    if owner and (not user or owner["subject_hash"] != subject_hash(key.id, user)):
        raise HTTPException(404, "Response not found.")
    current = f"resp_{UUID(run.id).hex}"
    previous = metadata.get("previous_response_id")
    created = run.created_at
    latest = await continuation(db, run_id)
    if latest:
        metadata = latest.event
        current = metadata["response_id"]
        previous = metadata["previous"]["id"]
        created = latest.created_at
    if current != response_id:
        old = await continuation(db, run_id, previous_id=response_id)
        if not old:
            raise HTTPException(404, "Response not found.")
        if lock:
            raise HTTPException(409, "Response was already continued.")
        return run, ApplicationResponse.model_validate(old.event["previous"])

    state = agent_run_display_status(run.status)
    response = ApplicationResponse(
        id=current,
        model=run.agent_id,
        created_at=int(aware(created).timestamp()),
        previous_response_id=previous,
        background=metadata["background"],
        status="queued" if state == "queued" else "in_progress",
    )
    if state in _INTERACTIVE_STATES:
        # A parallel approval may open another turn without updating RunState.
        response.completed_at = max(
            response.created_at, int(aware(run.updated_at).timestamp())
        )
    return run, response


async def _conversation(db: AsyncSession, run: AgentRun) -> str:
    if run.status != "succeeded":
        raise HTTPException(409, "Previous response has not finished.")
    # Our conversation memory is linear. Do not silently include later turns
    # when a caller tries to branch at an older response.
    latest = await runs.list_agent_runs(
        db,
        run.agent_id,
        "api",
        run.consumer_id,
        conversation_id=run.conversation_id,
        limit=1,
        status="succeeded",
    )
    if not latest or latest[0].id != run.id:
        raise HTTPException(409, "Use the latest response in the conversation.")
    return run.conversation_id


async def start_response(
    db: AsyncSession,
    settings: Settings,
    token: str,
    payload: ResponseCreate,
    *,
    chat: bool = False,
    files: list[APIFilePart] | None = None,
    memory_text: str | None = None,
) -> ApplicationResponse:
    conversation_id = None
    if payload.previous_response_id is not None:
        run, previous = await _load(
            db,
            token,
            payload.previous_response_id,
            model=payload.model,
            lock=True,
            chat=chat,
            user=payload.user,
        )
        if payload.result is not None:
            response_id = await resume(
                db, settings, run, previous, payload.result, payload.background
            )
            return await retrieve_response(
                db, token, response_id, chat=chat, user=payload.user
            )
        # Do not carry a personalized history into an unscoped conversation or vice versa.
        if bool(run.application_snapshot.get("api_memory")) != payload.use_memory:
            raise HTTPException(
                409, "Use the same memory policy or start a new conversation."
            )
        conversation_id = await _conversation(db, run)
    started = await start_application(
        db,
        settings,
        token,
        payload.model,
        payload.question,
        conversation_id=conversation_id,
        user=payload.user,
        use_memory=payload.use_memory,
        memory_text=memory_text if chat else payload.memory_text,
        files=files if chat else payload.files,
        responses={
            **({"chat": True} if chat else {}),
            "background": payload.background,
            "previous_response_id": payload.previous_response_id,
        },
    )
    return await retrieve_response(
        db, token, f"resp_{UUID(started.run_id).hex}", chat=chat, user=payload.user
    )


def _usage(usage: dict) -> ResponseUsage | None:
    if (
        "model_calls" not in usage
        or usage.get("reported_model_calls") != usage["model_calls"]
    ):
        return None
    return ResponseUsage(
        input_tokens=usage.get("input_tokens", 0),
        output_tokens=usage.get("output_tokens", 0),
        total_tokens=usage.get("total_tokens", 0),
        input_tokens_details={
            "cached_tokens": usage.get("cache_read_input_tokens", 0),
            "cache_write_tokens": usage.get("cache_creation_input_tokens", 0),
        },
        output_tokens_details={
            "reasoning_tokens": usage.get("output_token_details", {}).get(
                "reasoning", 0
            )
        },
    )


async def retrieve_response(
    db: AsyncSession,
    token: str,
    response_id: str,
    *,
    chat: bool = False,
    user: str | None = None,
) -> ApplicationResponse:
    run, response = await _load(db, token, response_id, chat=chat, user=user)
    state = agent_run_display_status(run.status)
    if response.output:
        # A previous turn stays immutable after the original Run resumes.
        await db.rollback()
        return response
    if state in _INTERACTIVE_STATES and await expire_agent_chat_waits(
        db, await database_now(db), run_id=run.id
    ):
        # Report the same terminal state even before the next worker sweep.
        await db.commit()
        response.completed_at = None
        state = "failed"
    if state == "succeeded":
        completed = ChatRun(
            run.id,
            run.agent_id,
            run.consumer_id,
            run.application_snapshot.get("application_type") == "workflow",
            response.created_at,
        )
        run, text = await completed_result(db, completed, responses=True)
        response.status = "completed"
        response.completed_at = int(
            aware(run.finished_at or run.updated_at).timestamp()
        )
        response.output = [
            OutputMessage(id=response.message_id, content=[OutputText(text=text)])
        ]
        response.usage = _usage(run.model_usage)
    elif state in _INTERACTIVE_STATES:
        call, _ = await pending_call(db, run, response.id)
        response.status = "completed"
        response.output = [call]
    elif state == "failed":
        response.status = "failed"
        response.error = {"code": "server_error", "message": "Application run failed."}
    elif state == "cancelled":
        response.status = "cancelled"
    await db.rollback()
    return response


async def cancel_response(
    db: AsyncSession,
    token: str,
    response_id: str,
    *,
    chat: bool = False,
    user: str | None = None,
) -> ApplicationResponse:
    run, response = await _load(db, token, response_id, lock=True, chat=chat, user=user)
    if not response.background:
        raise HTTPException(400, "Only background responses can be cancelled.")
    if await cancel_run_tree(db, run.id):
        await db.commit()
        await close_cancelled_execution_sessions(db)
    else:
        await db.rollback()
    return await retrieve_response(db, token, response_id, chat=chat, user=user)


async def observe_response(
    db: AsyncSession,
    settings: Settings,
    token: str,
    initial: ApplicationResponse,
    *,
    stream: bool = False,
    chat: bool = False,
    user: str | None = None,
) -> AsyncIterator[ApplicationResponse | TextDelta | None]:
    """Release the connection between polls, including while sending heartbeats."""
    if initial.status not in {"queued", "in_progress"} or initial.background:
        yield initial
        return
    async for status in wait_for_run(
        db,
        settings,
        _run_id(initial.id),
        stream_token=token if stream else None,
        response_id=initial.id,
    ):
        if not isinstance(status, str):
            yield status
        else:
            yield await retrieve_response(db, token, initial.id, chat=chat, user=user)
