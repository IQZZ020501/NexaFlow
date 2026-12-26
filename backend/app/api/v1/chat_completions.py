"""OpenAI-compatible JSON and data-only SSE on the same endpoint."""

import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, HTTPException
from fastapi.sse import EventSourceResponse, format_sse_event

from app.api.deps import AppSettingsDep, DbSessionDep
from app.api.v1.openai_compat import (
    ApplicationKey,
    ApplicationUser,
    OpenAIRoute,
    _error,
)
from app.application.chat_completions import (
    TextDelta,
    cancel_chat_completion,
    retrieve_chat_completion,
    start_chat_run,
)
from app.schemas.chat_completions import (
    ChatCompletion,
    ChatCompletionRequest,
    ManagedChatCompletion,
)

router = APIRouter(prefix="/v1", tags=["chat-completions"], route_class=OpenAIRoute)


def _frame(payload: dict) -> bytes:
    # Escape Unicode line separators so the SSE formatter won't split strings.
    return format_sse_event(data_str=json.dumps(payload))


async def _stream(
    chat: ChatCompletion,
    events: AsyncIterator[ChatCompletion | TextDelta | None],
    include_usage: bool,
) -> AsyncIterator[bytes]:
    base = {
        "id": chat.id,
        "object": "chat.completion.chunk",
        "created": chat.created,
        "model": chat.model,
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
            if not result.choices:
                raise HTTPException(502, "Application run did not succeed.")
            choice = result.choices[0]
            message = choice.message
            prefix = "".join(sent)
            if message.tool_calls and not prefix:
                yield chunk(
                    {
                        "tool_calls": [
                            {"index": i, **call.model_dump()}
                            for i, call in enumerate(message.tool_calls)
                        ]
                    }
                )
            elif message.content is not None and message.content.startswith(prefix):
                for offset in range(len(prefix), len(message.content), 1024):
                    yield chunk({"content": message.content[offset : offset + 1024]})
            else:
                raise HTTPException(502, "Answer changed during streaming.")
            yield chunk({}, choice.finish_reason)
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
    response_model=ManagedChatCompletion | ChatCompletion,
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
    chat, events = await start_chat_run(db, settings, token, payload)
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


@router.get("/chat/completions/{completion_id}")
async def get_completion(
    completion_id: str,
    db: DbSessionDep,
    token: ApplicationKey,
    user: ApplicationUser = None,
) -> ManagedChatCompletion:
    return await retrieve_chat_completion(db, token, completion_id, user)


@router.post("/chat/completions/{completion_id}/cancel")
async def cancel_completion(
    completion_id: str,
    db: DbSessionDep,
    token: ApplicationKey,
    user: ApplicationUser = None,
) -> ManagedChatCompletion:
    return await cancel_chat_completion(db, token, completion_id, user)
