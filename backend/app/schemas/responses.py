"""Supported Responses inputs and the wire representation of published Runs."""

from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from app.schemas.openai_files import (
    APIFilePart,
    ResponseFile,
    ResponseImage,
    validate_files,
)


class InputText(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["input_text", "output_text"]
    text: str = Field(max_length=4000)


class Message(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["message"] = "message"
    role: Literal["developer", "system", "user", "assistant"]
    content: str | list[InputText | ResponseFile | ResponseImage] = Field(
        min_length=1, max_length=4000
    )

    @property
    def text(self) -> str:
        if isinstance(self.content, str):
            return self.content
        return "".join(
            part.text for part in self.content if isinstance(part, InputText)
        )

    @property
    def files(self) -> list[APIFilePart]:
        if isinstance(self.content, str):
            return []
        return [
            part
            for part in self.content
            if isinstance(part, (ResponseFile, ResponseImage))
        ]


class FunctionResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["function_call_output"]
    call_id: str = Field(min_length=1, max_length=128)
    output: str = Field(min_length=1, max_length=256_000)


class ResponseCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str = Field(min_length=1, max_length=36, pattern=r"^[A-Za-z0-9_-]+$")
    input: str | list[Message | FunctionResult] = Field(min_length=1, max_length=4000)
    previous_response_id: str | None = Field(default=None, max_length=80)
    stream: StrictBool = False
    background: StrictBool = False
    store: Literal[True] = True
    instructions: str | None = Field(default=None, max_length=4000)
    user: str | None = Field(default=None, max_length=256)
    use_memory: StrictBool = False

    @property
    def files(self) -> list[APIFilePart]:
        if isinstance(self.input, str) or not isinstance(self.input[-1], Message):
            return []
        return self.input[-1].files

    @property
    def memory_text(self) -> str | None:
        if isinstance(self.input, str):
            return self.input
        last = self.input[-1]
        return last.text if isinstance(last, Message) else None

    @property
    def result(self) -> FunctionResult | None:
        if isinstance(self.input, list) and isinstance(self.input[0], FunctionResult):
            return self.input[0]
        return None

    @property
    def question(self) -> str:
        if isinstance(self.input, str):
            text = self.input
        else:
            messages = [item for item in self.input if isinstance(item, Message)]
            text = (
                messages[0].text
                if len(messages) == 1
                else "\n\n".join(f"{item.role}: {item.text}" for item in messages)
            )
        # Client instructions never replace the publisher's system instructions.
        return f"{self.instructions}\n\n{text}" if self.instructions else text

    @model_validator(mode="after")
    def validate_request(self) -> Self:
        if self.background and self.stream:
            raise ValueError("Choose background or streaming.")
        if self.use_memory and not (self.user and self.user.strip()):
            raise ValueError("Memory requires an external user.")
        if self.result is not None:
            if (
                not self.previous_response_id
                or len(self.input) != 1
                or self.instructions
            ):
                raise ValueError("Submit a single result for a previous response.")
            return self
        if isinstance(self.input, list):
            last = self.input[-1]
            if (
                len(self.input) > 100
                or not isinstance(last, Message)
                or last.role != "user"
                or any(
                    not isinstance(item, Message)
                    or not item.text.strip()
                    or (i < len(self.input) - 1 and item.files)
                    for i, item in enumerate(self.input)
                )
            ):
                raise ValueError("Attach files only to the final user message.")
            validate_files(self.files)
            if (
                self.use_memory
                and isinstance(last.content, list)
                and any(
                    isinstance(part, InputText) and part.type == "output_text"
                    for part in last.content
                )
            ):
                raise ValueError("Use input_text for a user's memory request.")
        elif not self.input.strip():
            raise ValueError("Provide non-empty input.")
        text = self.question
        if len(text) > 4000 or "\x00" in text:
            raise ValueError("Invalid text length or content.")
        return self


class OutputText(BaseModel):
    type: Literal["output_text"] = "output_text"
    text: str
    annotations: list = Field(default_factory=list)
    logprobs: list = Field(default_factory=list)


class OutputMessage(BaseModel):
    type: Literal["message"] = "message"
    id: str
    role: Literal["assistant"] = "assistant"
    status: Literal["completed"] = "completed"
    content: list[OutputText]


class FunctionCall(BaseModel):
    type: Literal["function_call"] = "function_call"
    id: str
    call_id: str
    name: Literal["submit_form", "approve_tool"]
    arguments: str
    status: Literal["completed"] = "completed"


class ResponseUsage(BaseModel):
    input_tokens: int
    output_tokens: int
    total_tokens: int
    input_tokens_details: dict[str, int]
    output_tokens_details: dict[str, int]


class ApplicationResponse(BaseModel):
    object: Literal["response"] = "response"
    id: str
    model: str
    created_at: int
    completed_at: int | None = None
    background: bool
    previous_response_id: str | None
    status: Literal["queued", "in_progress", "completed", "failed", "cancelled"]
    output: list[OutputMessage | FunctionCall] = Field(default_factory=list)
    usage: ResponseUsage | None = None
    error: dict[str, str] | None = None
    incomplete_details: None = None
    parallel_tool_calls: bool = False
    tool_choice: Literal["auto"] = "auto"
    tools: list = Field(default_factory=list)
    store: bool = True

    @property
    def message_id(self) -> str:
        # All continuations share one final answer on the underlying Run.
        return f"msg_{self.id.split('_')[1]}"


class ApplicationModel(BaseModel):
    id: str
    name: str
    application_type: Literal["agent", "workflow"]
    created: int
    object: Literal["model"] = "model"
    owned_by: str = "nexaflow"


class ModelList(BaseModel):
    object: Literal["list"] = "list"
    data: list[ApplicationModel]
