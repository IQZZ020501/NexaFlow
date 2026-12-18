"""Serve a single, independently authorized published Run per chat request."""

from collections.abc import AsyncIterator

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.application import agents
from app.application.chat_completions.live import TextDelta
from app.application.chat_completions.published import (
    ChatRun,
    completed_result,
    start_application,
    wait_for_run,
)
from app.application.chat_completions.responses import (
    cancel_response,
    observe_response,
    published_model,
    retrieve_response,
    start_response,
)
from app.application.runs.lifecycle import (
    cancel_run_tree,
    close_cancelled_execution_sessions,
)
from app.infra.config.settings import Settings
from app.schemas.chat_completions import (
    AssistantMessage,
    ChatCompletion,
    ChatCompletionRequest,
    CompletionChoice,
    CompletionUsage,
)


async def start_chat_run(
    db: AsyncSession, settings: Settings, token: str, payload: ChatCompletionRequest
) -> ChatRun:
    return await start_application(db, settings, token, payload.model, payload.question)


async def _completed(db: AsyncSession, chat: ChatRun) -> ChatCompletion:
    run, text = await completed_result(db, chat)
    usage = run.model_usage
    # Missing or partially reported usage must not be advertised as zero cost.
    counts = None
    if (
        "model_calls" in usage
        and usage.get("reported_model_calls") == usage["model_calls"]
    ):
        counts = CompletionUsage(
            prompt_tokens=usage.get("input_tokens", 0),
            completion_tokens=usage.get("output_tokens", 0),
            total_tokens=usage.get("total_tokens", 0),
        )
    await db.rollback()
    return ChatCompletion(
        id=f"chatcmpl-{chat.run_id}",
        created=chat.created,
        model=chat.application_id,
        choices=[CompletionChoice(message=AssistantMessage(content=text))],
        usage=counts,
    )


async def observe_chat_run(
    db: AsyncSession,
    settings: Settings,
    chat: ChatRun,
    *,
    stream_token: str | None = None,
) -> AsyncIterator[ChatCompletion | TextDelta | None]:
    async for status in wait_for_run(
        db, settings, chat.run_id, stream_token=stream_token
    ):
        if not isinstance(status, str):
            yield status
            continue
        if status == "succeeded":
            if stream_token:
                # A key may have been rotated or revoked since the stream opened.
                await agents.authenticate_agent_api_credential(
                    db, chat.application_id, stream_token, application_type=None
                )
            yield await _completed(db, chat)
            return
        if status in {"failed", "cancelled"}:
            raise HTTPException(502, "Application run did not succeed.")
        if status in {"awaiting_input", "awaiting_approval"}:
            # This protocol cannot resume interactive Runs. Never auto-approve.
            await cancel_run_tree(db, chat.run_id)
            await db.commit()
            await close_cancelled_execution_sessions(db)
            raise HTTPException(406, "Application requires interaction.")


__all__ = [
    "ChatRun",
    "TextDelta",
    "start_chat_run",
    "observe_chat_run",
    "start_response",
    "retrieve_response",
    "cancel_response",
    "observe_response",
    "published_model",
]
