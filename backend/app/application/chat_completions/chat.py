"""Adapt opt-in Chat Completions turns to the durable Responses lifecycle."""

from collections.abc import AsyncIterator

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.chat_completions.live import TextDelta
from app.application.chat_completions.responses import (
    cancel_response,
    observe_response,
    retrieve_response,
    start_response,
)
from app.infra.config.settings import Settings
from app.schemas.chat_completions import (
    AssistantMessage,
    ChatCompletionRequest,
    ChatFunction,
    ChatToolCall,
    CompletionChoice,
    CompletionUsage,
    ManagedChatCompletion,
    ToolResult,
)
from app.schemas.responses import (
    ApplicationResponse,
    FunctionCall,
    FunctionResult,
    ResponseCreate,
)


def _response_id(completion_id: str) -> str:
    # Keep the complete turn suffix. Responses also checks the frozen protocol,
    # application, caller and key before loading or mutating the Run.
    if not completion_id.startswith("chatcmpl-"):
        raise HTTPException(404, "Completion not found.")
    return "resp_" + completion_id.removeprefix("chatcmpl-")


def _completion(response: ApplicationResponse) -> ManagedChatCompletion:
    choices = []
    for item in response.output:
        if isinstance(item, FunctionCall):
            call = ChatToolCall(
                id=item.call_id,
                function=ChatFunction(name=item.name, arguments=item.arguments),
            )
            choices.append(
                CompletionChoice(
                    message=AssistantMessage(content=None, tool_calls=[call]),
                    finish_reason="tool_calls",
                )
            )
        else:
            text = "".join(part.text for part in item.content)
            choices.append(CompletionChoice(message=AssistantMessage(content=text)))
    usage = response.usage
    return ManagedChatCompletion(
        id=response.id.replace("resp_", "chatcmpl-", 1),
        previous_completion_id=(
            response.previous_response_id.replace("resp_", "chatcmpl-", 1)
            if response.previous_response_id
            else None
        ),
        created=response.created_at,
        model=response.model,
        background=response.background,
        status=response.status,
        choices=choices,
        error=response.error,
        usage=CompletionUsage(
            prompt_tokens=usage.input_tokens,
            completion_tokens=usage.output_tokens,
            total_tokens=usage.total_tokens,
        )
        if usage
        else None,
    )


async def start_managed_chat(
    db: AsyncSession, settings: Settings, token: str, payload: ChatCompletionRequest
) -> tuple[
    ManagedChatCompletion, AsyncIterator[ManagedChatCompletion | TextDelta | None]
]:
    last = payload.messages[-1]
    previous = payload.previous_completion_id
    try:
        turn = ResponseCreate(
            model=payload.model,
            previous_response_id=_response_id(previous) if previous else None,
            input=[
                FunctionResult(
                    type="function_call_output",
                    call_id=last.tool_call_id,
                    output=last.content,
                )
            ]
            if isinstance(last, ToolResult)
            else payload.question,
            background=payload.background,
            stream=payload.stream,
            user=payload.user,
            use_memory=payload.use_memory,
        )
    except ValidationError as exc:
        raise HTTPException(400, "Invalid completion.") from exc
    initial = await start_response(
        db,
        settings,
        token,
        turn,
        chat=True,
        files=payload.files,
        memory_text=payload.memory_text,
    )

    async def events() -> AsyncIterator[ManagedChatCompletion | TextDelta | None]:
        async for event in observe_response(
            db,
            settings,
            token,
            initial,
            stream=payload.stream,
            chat=True,
            user=payload.user,
        ):
            yield (
                _completion(event) if isinstance(event, ApplicationResponse) else event
            )

    return _completion(initial), events()


async def retrieve_chat_completion(
    db: AsyncSession, token: str, completion_id: str, user: str | None
) -> ManagedChatCompletion:
    return _completion(
        await retrieve_response(
            db, token, _response_id(completion_id), chat=True, user=user
        )
    )


async def cancel_chat_completion(
    db: AsyncSession, token: str, completion_id: str, user: str | None
) -> ManagedChatCompletion:
    return _completion(
        await cancel_response(
            db, token, _response_id(completion_id), chat=True, user=user
        )
    )
