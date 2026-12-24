"""OpenAI-compatible JSON and data-only SSE on the same endpoint."""

import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, HTTPException
from fastapi.sse import EventSourceResponse, format_sse_event

from app.api.deps import AppSettingsDep, DbSessionDep
from app.api.v1.openai_compat import ApplicationKey, OpenAIRoute, _error
from app.application.chat_completions import (
    ChatRun,
    TextDelta,
    observe_chat_run,
    start_chat_run,
)
from app.schemas.chat_completions import ChatCompletion, ChatCompletionRequest

router = APIRouter(prefix="/v1", tags=["chat-completions"], route_class=OpenAIRoute)


def _frame(payload: dict) -> bytes:
    # Escape Unicode line separators so the SSE formatter won't split strings.
    return format_sse_event(data_str=json.dumps(payload))


async def _stream(
    chat: ChatRun,
    events: AsyncIterator[ChatCompletion | TextDelta | None],
    include_usage: bool,
) -> AsyncIterator[bytes]:
    base = {
        "id": f"chatcmpl-{chat.run_id}",
        "object": "chat.completion.chunk",
        "created": chat.created,
        "model": chat.application_id,
    }

    def chunk(delta: dict, finish_reason: str | None = None) -> bytes:
        choice = {"index": 0, "delta": delta, "finish_reason": finish_reason}
        return _frame(
            {**base, "choices": [choice], **({"usage": None} if include_usage else {})}
        )

    yield chunk({"role": "assistant", "content": ""})
    sent: list[str] = []
    try:
        async for result in events:
            if result is None:
                yield format_sse_event(comment="keep-alive")
                continue
            if isinstance(result, TextDelta):
                sent.append(result.text)
                yield chunk({"content": result.text})
                continue
            text = result.choices[0].message.content
            prefix = "".join(sent)
            if not text.startswith(prefix):
                raise HTTPException(502, "Answer changed during streaming.")
            for offset in range(len(prefix), len(text), 1024):
                yield chunk({"content": text[offset : offset + 1024]})
            yield chunk({}, "stop")
            if include_usage:
                usage = result.usage.model_dump() if result.usage is not None else None
                yield _frame({**base, "choices": [], "usage": usage})
            yield format_sse_event(data_str="[DONE]")
            return
    except HTTPException as exc:
        yield _frame(_error(exc.status_code))
        return
    yield _frame(_error(502))


@router.post(
    "/chat/completions",
    response_model=ChatCompletion,
    responses={
        200: {"content": {"text/event-stream": {}}},
        "4XX": {"description": "Invalid chat request, access denied or rate limited"},
        "5XX": {"description": "Application failed or timed out"},
    },
)
async def chat_completions(
    payload: ChatCompletionRequest,
    db: DbSessionDep,
    settings: AppSettingsDep,
    token: ApplicationKey,
) -> ChatCompletion | EventSourceResponse:
    chat = await start_chat_run(db, settings, token, payload)
    events = observe_chat_run(
        db, settings, chat, stream_token=token if payload.stream else None
    )
    if payload.stream:
        include_usage = bool(
            payload.stream_options and payload.stream_options.include_usage
        )
        return EventSourceResponse(
            _stream(chat, events, include_usage),
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )
    async for result in events:
        if isinstance(result, ChatCompletion):
            return result
    raise HTTPException(502, "Application result unavailable.")
