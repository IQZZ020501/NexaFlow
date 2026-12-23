"""Model-facing arguments for one-level delegation."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, StringConstraints


class SpawnAgent(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)

    role: str = Field(min_length=1, max_length=80)
    task: str = Field(min_length=1, max_length=4000)
    expected_output: str = Field(default="", max_length=500)


class SendMessage(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)

    agent_id: str = Field(min_length=1, max_length=36)
    message: str = Field(min_length=1, max_length=4000)


class FollowupTask(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, strict=True)

    agent_id: str = Field(min_length=1, max_length=36)
    task: str = Field(min_length=1, max_length=4000)


class WaitAgent(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    agent_ids: list[Annotated[str, StringConstraints(min_length=1, max_length=36)]] = (
        Field(default_factory=list, max_length=4)
    )
