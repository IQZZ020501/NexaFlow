"""OpenAI Responses and model discovery for published applications."""

import json
from collections.abc import AsyncIterator, Iterator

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
    cancel_response,
    clear_application_memories,
    observe_response,
    published_model,
    retrieve_response,
    start_response,
)
from app.schemas.responses import (
    ApplicationModel,
    ApplicationResponse,
    ModelList,
    OutputMessage,
    OutputText,
    ResponseCreate,
)

router = APIRouter(prefix="/v1", tags=["responses"], route_class=OpenAIRoute)


def _start_text(item_id: str) -> Iterator[dict]:
    message = OutputMessage(id=item_id, content=[]).model_dump(mode="json")
    yield {
        "type": "response.output_item.added",
        "output_index": 0,
        "item": {**message, "status": "in_progress"},
    }
    yield {
        "type": "response.content_part.added",
        "output_index": 0,
        "item_id": item_id,
        "content_index": 0,
        "part": OutputText(text="").model_dump(mode="json"),
    }


def _text_delta(item_id: str, delta: str) -> dict:
    return {
        "type": "response.output_text.delta",
        "output_index": 0,
        "item_id": item_id,
        "content_index": 0,
        "delta": delta,
        "logprobs": [],
    }


def _output_events(item: dict, prefix: str) -> Iterator[dict]:
    indices = {"output_index": 0, "item_id": item["id"]}
    if item["type"] == "function_call":
        if prefix:
            raise HTTPException(502, "Answer changed during streaming.")
        yield {
            "type": "response.output_item.added",
            "output_index": 0,
            "item": {**item, "status": "in_progress", "arguments": ""},
        }
        arguments = item["arguments"]
        for offset in range(0, len(arguments), 1024):
            yield {
                "type": "response.function_call_arguments.delta",
                **indices,
                "delta": arguments[offset : offset + 1024],
            }
        yield {
            "type": "response.function_call_arguments.done",
            **indices,
            "name": item["name"],
            "arguments": arguments,
        }
    else:
        indices["content_index"] = 0
        part = item["content"][0]
        text = part["text"]
        if not text.startswith(prefix):
            raise HTTPException(502, "Answer changed during streaming.")
        if not prefix:
            yield from _start_text(item["id"])
        for offset in range(len(prefix), len(text), 1024):
            yield _text_delta(item["id"], text[offset : offset + 1024])
        yield {
            "type": "response.output_text.done",
            **indices,
            "text": text,
            "logprobs": [],
        }
        yield {"type": "response.content_part.done", **indices, "part": part}
    yield {"type": "response.output_item.done", "output_index": 0, "item": item}


async def _stream(
    initial: ApplicationResponse,
    events: AsyncIterator[ApplicationResponse | TextDelta | None],
) -> AsyncIterator[bytes]:
    sequence = 0
    sent: list[str] = []

    def frame(event: dict) -> bytes:
        nonlocal sequence
        data = json.dumps({**event, "sequence_number": sequence})
        sequence += 1
        return format_sse_event(event=event["type"], data_str=data)

    started = initial.model_dump(mode="json")
    started.update(
        status="in_progress", output=[], error=None, usage=None, completed_at=None
    )
    yield frame({"type": "response.created", "response": started})
    yield frame({"type": "response.in_progress", "response": started})
    try:
        async for response in events:
            if response is None:
                yield format_sse_event(comment="keep-alive")
                continue
            if isinstance(response, TextDelta):
                if not sent:
                    for event in _start_text(initial.message_id):
                        yield frame(event)
                sent.append(response.text)
                yield frame(_text_delta(initial.message_id, response.text))
                continue
            final = response.model_dump(mode="json")
            for item in final["output"]:
                for event in _output_events(item, "".join(sent)):
                    yield frame(event)
            if response.status == "cancelled":
                yield frame(
                    {
                        "type": "error",
                        "code": "cancelled",
                        "message": "Response cancelled.",
                    }
                )
            else:
                yield frame({"type": f"response.{response.status}", "response": final})
            return
    except HTTPException as exc:
        error = _error(exc.status_code)["error"]
        yield frame(
            {"type": "error", "code": error["code"], "message": error["message"]}
        )


@router.post(
    "/responses",
    response_model=ApplicationResponse,
    responses={200: {"content": {"text/event-stream": {}}}},
)
async def create_response(
    payload: ResponseCreate,
    db: DbSessionDep,
    settings: AppSettingsDep,
    token: ApplicationKey,
) -> ApplicationResponse | EventSourceResponse:
    initial = await start_response(db, settings, token, payload)
    events = observe_response(
        db, settings, token, initial, stream=payload.stream, user=payload.user
    )
    if payload.stream:
        return EventSourceResponse(
            _stream(initial, events), headers={"X-Accel-Buffering": "no"}
        )
    async for response in events:
        if isinstance(response, ApplicationResponse):
            return response
    raise HTTPException(502, "Application result unavailable.")


@router.get("/responses/{response_id}")
async def get_response(
    response_id: str,
    db: DbSessionDep,
    token: ApplicationKey,
    user: ApplicationUser = None,
) -> ApplicationResponse:
    return await retrieve_response(db, token, response_id, user=user)


@router.post("/responses/{response_id}/cancel")
async def cancel_background_response(
    response_id: str,
    db: DbSessionDep,
    token: ApplicationKey,
    user: ApplicationUser = None,
) -> ApplicationResponse:
    return await cancel_response(db, token, response_id, user=user)


@router.delete("/memories", status_code=204)
async def clear_user_memories(
    db: DbSessionDep, token: ApplicationKey, user: ApplicationUser
) -> None:
    """Forget the external user's long-term profile for this application key."""
    await clear_application_memories(db, token, user)


@router.get("/models")
async def list_models(db: DbSessionDep, token: ApplicationKey) -> ModelList:
    return ModelList(data=[await published_model(db, token)])


@router.get("/models/{model_id}")
async def get_model(
    model_id: str, db: DbSessionDep, token: ApplicationKey
) -> ApplicationModel:
    return await published_model(db, token, model_id)
