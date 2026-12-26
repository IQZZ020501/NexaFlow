"""OpenAI Chat Completions for published applications."""

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from app.schemas.openai_files import APIFilePart, ChatFile, ChatImage, validate_files


class TextPart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["text"]
    text: str = Field(max_length=4000)


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["developer", "system", "user", "assistant"]
    content: str | list[TextPart | ChatFile | ChatImage] = Field(
        min_length=1, max_length=4000
    )

    @property
    def text(self) -> str:
        if isinstance(self.content, str):
            return self.content
        return "".join(part.text for part in self.content if isinstance(part, TextPart))

    @property
    def files(self) -> list[APIFilePart]:
        if isinstance(self.content, str):
            return []
        return [
            part for part in self.content if isinstance(part, (ChatFile, ChatImage))
        ]


class ToolResult(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["tool"]
    tool_call_id: str = Field(min_length=1, max_length=128)
    content: str = Field(min_length=1, max_length=256_000)


class StreamOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    include_usage: bool = False


class ChatCompletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, max_length=36, pattern=r"^[A-Za-z0-9_-]+$")
    messages: list[ChatMessage | ToolResult] = Field(min_length=1, max_length=100)
    n: Literal[1] = 1
    stream: bool = False
    stream_options: StreamOptions | None = None
    background: StrictBool = False
    interactive: StrictBool = False
    previous_completion_id: str | None = Field(
        default=None, min_length=1, max_length=80
    )
    use_memory: StrictBool = False
    # Accepted client hints. Published settings and key identity always win.
    user: str | None = Field(default=None, max_length=256)
    temperature: float | None = Field(default=None, ge=0, le=2)
    top_p: float | None = Field(default=None, ge=0, le=1)

    @property
    def files(self) -> list[APIFilePart]:
        last = self.messages[-1]
        return last.files if isinstance(last, ChatMessage) else []

    @property
    def memory_text(self) -> str | None:
        last = self.messages[-1]
        return last.text if isinstance(last, ChatMessage) else None

    @property
    def question(self) -> str:
        if len(self.messages) == 1:
            return self.memory_text or ""
        # Keep all client-supplied roles inside ordinary, untrusted user input.
        return "\n\n".join(
            f"{message.role}: {message.text}"
            for message in self.messages
            if isinstance(message, ChatMessage)
        )

    @model_validator(mode="after")
    def validate_messages(self) -> Self:
        if self.stream_options is not None and not self.stream:
            raise ValueError("stream_options requires stream=true.")
        if self.stream and self.background:
            raise ValueError("Choose background or streaming.")
        if self.use_memory and not (self.user and self.user.strip()):
            raise ValueError("Memory requires an external user.")
        if isinstance(self.messages[-1], ToolResult):
            if len(self.messages) != 1 or not self.previous_completion_id:
                raise ValueError(
                    "Submit a single tool result for a previous completion."
                )
            return self
        if self.messages[-1].role != "user" or any(
            not isinstance(message, ChatMessage)
            or not message.text.strip()
            or "\x00" in message.text
            or (i < len(self.messages) - 1 and message.files)
            for i, message in enumerate(self.messages)
        ):
            raise ValueError(
                "Provide text and attach files only to the final user message."
            )
        if len(self.question) > 4000:
            raise ValueError("Combined messages exceed 4000 characters.")
        validate_files(self.files)
        return self


class CompletionUsage(BaseModel):
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int


class ChatFunction(BaseModel):
    name: Literal["submit_form", "approve_tool"]
    arguments: str


class ChatToolCall(BaseModel):
    id: str
    type: Literal["function"] = "function"
    function: ChatFunction


class AssistantMessage(BaseModel):
    role: Literal["assistant"] = "assistant"
    content: str | None
    tool_calls: list[ChatToolCall] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )


class CompletionChoice(BaseModel):
    index: Literal[0] = 0
    message: AssistantMessage
    finish_reason: Literal["stop", "tool_calls"] = "stop"


class ChatCompletion(BaseModel):
    id: str
    object: Literal["chat.completion"] = "chat.completion"
    created: int
    model: str
    choices: list[CompletionChoice]
    usage: CompletionUsage | None


class ManagedChatCompletion(ChatCompletion):
    status: Literal["queued", "in_progress", "completed", "failed", "cancelled"]
    background: bool
    previous_completion_id: str | None
    error: dict[str, str] | None
