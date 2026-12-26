"""Shared publication, admission and result handling for both OpenAI endpoints."""

import asyncio
import hashlib
import json
import re
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.application import agents
from app.application.chat_completions.files import decode_files
from app.application.chat_completions.live import LiveAnswer, TextDelta
from app.application.workflows.definitions import service as workflows
from app.domain.agents.models import agent_run_display_status
from app.domain.applications.admission import aware
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.runs.responses import live_answer_epoch
from app.schemas.openai_files import APIFilePart
from app.schemas.workflows.contracts import ExternalWorkflowRunCreateRequest


@dataclass(frozen=True)
class ChatRun:
    run_id: str
    application_id: str
    consumer_id: str
    workflow: bool
    created: int


def subject_hash(credential_id: str, user: str | None) -> str:
    # Only opaque IDs that also round-trip in a request header are supported.
    if not user or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,256}", user):
        raise HTTPException(400, "An opaque external user ID is required.")
    return hashlib.sha256(f"{credential_id}:{user}".encode()).hexdigest()


async def clear_application_memories(
    db: AsyncSession, token: str, user: str | None
) -> None:
    from app.application.memories import clear_api_memories

    context, key = await agents.authenticate_agent_api_credential(db, None, token)
    await clear_api_memories(
        db,
        context.agent.workspace_id,
        context.agent.id,
        key.id,
        subject_hash(key.id, user),
    )


async def start_application(
    db: AsyncSession,
    settings: Settings,
    token: str,
    model: str,
    question: str,
    *,
    conversation_id: str | None = None,
    responses: dict | None = None,
    user: str | None = None,
    use_memory: bool = False,
    memory_text: str | None = None,
    files: list[APIFilePart] | None = None,
) -> ChatRun:
    context, key = await agents.authenticate_agent_api_credential(
        db, model, token, application_type=None
    )
    workflow = context.agent.app_type == "workflow"
    api_memory = None
    if use_memory:
        if workflow or not memory_text:
            raise HTTPException(400, "Only Agent messages support long-term memory.")
        api_memory = {"subject_hash": subject_hash(key.id, user), "text": memory_text}
    created = int(time.time())
    uploads = await decode_files(files or [])
    try:
        if workflow:
            run = await workflows.create_external_workflow_run(
                db,
                context,
                "api",
                key.id,
                ExternalWorkflowRunCreateRequest(
                    question=question, conversation_id=conversation_id
                ),
                context.publisher,
                settings,
                responses=responses,
                api_files=uploads,
            )
        else:
            run = await agents.create_external_agent_run(
                db,
                context,
                "api",
                key.id,
                question,
                settings,
                conversation_id=conversation_id,
                use_memory=use_memory,
                api_memory=api_memory,
                responses=responses,
                api_files=uploads,
            )
    finally:
        for upload in uploads:
            await upload.close()
    await db.rollback()
    return ChatRun(run.id, model, key.id, workflow, created)


async def completed_result(
    db: AsyncSession, chat: ChatRun, *, responses: bool = False
) -> tuple[AgentRun, str]:
    if chat.workflow:
        response = await workflows.get_external_workflow_run(
            db,
            chat.application_id,
            chat.run_id,
            "api",
            chat.consumer_id,
            responses=responses,
        )
        outputs = response.outputs
        result = outputs.get("result")
        text = (
            result
            if isinstance(result, str)
            else json.dumps(outputs, ensure_ascii=False, separators=(",", ":"))
        )
        run = await runs.get_agent_run_by_id(db, chat.run_id)
        if run is None:
            raise HTTPException(404, "Run unavailable.")
    else:
        run = await agents.get_external_agent_run(
            db,
            chat.application_id,
            chat.run_id,
            "api",
            chat.consumer_id,
            responses=responses,
        )
        text = agents.external_run_to_response(run).result
    return run, text


async def wait_for_run(
    db: AsyncSession,
    settings: Settings,
    run_id: str,
    *,
    stream_token: str | None = None,
    response_id: str | None = None,
) -> AsyncIterator[str | TextDelta | None]:
    """Poll durable status and read live text between polls without holding SQL."""
    now = time.monotonic()
    next_heartbeat = now + 15
    deadline = (
        now
        + settings.run_queue_wait_seconds
        + max(
            settings.agent_run_timeout_seconds, settings.agent_shell_run_timeout_seconds
        )
    )
    live = LiveAnswer(settings, run_id) if stream_token else None
    token_hash = agents.hash_agent_access_token(stream_token) if stream_token else ""
    try:
        while True:
            state = await runs.get_agent_run_poll_state(db, run_id)
            if state is None:
                raise HTTPException(404, "Run unavailable.")
            status = agent_run_display_status(state[0])
            epoch = None
            if live and status == "running" and state[1] and not live.stopped:
                epoch = await live_answer_epoch(db, run_id, token_hash, response_id)
            await db.rollback()
            if status in {
                "succeeded",
                "failed",
                "cancelled",
                "awaiting_input",
                "awaiting_approval",
            }:
                yield status
                return
            now = time.monotonic()
            if now >= deadline:
                raise HTTPException(504, "Timed out waiting for application.")
            if now >= next_heartbeat:
                yield None
                next_heartbeat = now + 15
            interval = settings.agent_event_poll_seconds
            if (
                live
                and epoch
                and state[1]
                and (left := (aware(state[1]) - utc_now()).total_seconds()) > 0
            ):
                async for delta in live.read_until(epoch, now + min(interval, left)):
                    yield delta
            else:
                await asyncio.sleep(interval)
    finally:
        if live:
            await live.reader.close()
