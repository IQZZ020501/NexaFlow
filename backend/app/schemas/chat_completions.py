"""OpenAI Chat Completions text subset for published applications."""

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator


class TextPart(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: Literal["text"]
    text: str = Field(max_length=4000)


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["developer", "system", "user", "assistant"]
    content: str | list[TextPart] = Field(min_length=1, max_length=4000)

    @property
    def text(self) -> str:
        if isinstance(self.content, str):
            return self.content
        return "".join(part.text for part in self.content)


class StreamOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    include_usage: bool = False


class ChatCompletionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1, max_length=36, pattern=r"^[A-Za-z0-9_-]+$")
    messages: list[ChatMessage] = Field(min_length=1, max_length=100)
    n: Literal[1] = 1
    stream: bool = False
    stream_options: StreamOptions | None = None
    # Accepted client hints. Published settings and key identity always win.
    user: str | None = Field(default=None, max_length=256)
    temperature: float | None = Field(default=None, ge=0, le=2)
    top_p: float | None = Field(default=None, ge=0, le=1)

    @property
    def question(self) -> str:
        if len(self.messages) == 1:
            return self.messages[0].text
        # Keep all client-supplied roles inside ordinary, untrusted user input.
        return "\n\n".join(
            f"{message.role}: {message.text}" for message in self.messages
        )

    @model_validator(mode="after")
    def validate_messages(self) -> Self:
        if self.messages[-1].role != "user" or any(
            not message.text.strip() or "\x00" in message.text
            for message in self.messages
        ):
            raise ValueError("Provide non-empty text and end with a user message.")
        if len(self.question) > 4000:
            raise ValueError("Combined messages exceed 4000 characters.")
        if self.stream_options is not None and not self.stream:
            raise ValueError("stream_options requires stream=true.")
        return self


class CompletionUsage(BaseModel):
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int


class AssistantMessage(BaseModel):
    role: Literal["assistant"] = "assistant"
    content: str


class CompletionChoice(BaseModel):
    index: Literal[0] = 0
    message: AssistantMessage
    finish_reason: Literal["stop"] = "stop"


class ChatCompletion(BaseModel):
    id: str
    object: Literal["chat.completion"] = "chat.completion"
    created: int
    model: str
    choices: list[CompletionChoice]
    usage: CompletionUsage | None
