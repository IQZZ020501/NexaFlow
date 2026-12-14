"""Bounded inputs for the signed-in Agent chat automation tools."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class _Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)


class _List(_Arguments):
    offset: int = Field(default=0, ge=0, le=2_147_483_647)


class _Target(_Arguments):
    automation_id: str = Field(min_length=1, max_length=36)


class _Schedule(_Arguments):
    run_at: str | None = Field(
        default=None,
        max_length=64,
        description="ISO date and time, default Asia/Shanghai.",
    )
    delay_minutes: int | None = Field(
        default=None,
        ge=1,
        le=525600,
        description="For relative one-time requests, e.g. 3 for in three minutes.",
    )
    hour: int | None = Field(default=None, ge=0, le=23)
    minute: int | None = Field(default=None, ge=0, le=59)
    weekdays: list[int] | None = Field(
        default=None,
        min_length=1,
        max_length=7,
        description="Monday=1 through Sunday=7.",
    )


class _Create(_Schedule):
    name: str = Field(min_length=1, max_length=120)
    prompt: str = Field(
        min_length=1,
        max_length=4000,
        description="The task to perform at execution time, without scheduling instructions.",
    )
    trigger_type: Literal["once", "daily", "weekly"]


class _Update(_Target, _Schedule):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    prompt: str | None = Field(default=None, min_length=1, max_length=4000)
    trigger_type: Literal["once", "daily", "weekly"] | None = None


AUTOMATION_TOOL_INPUTS = {
    "list_automations": _List,
    "create_automation": _Create,
    "update_automation": _Update,
    "pause_automation": _Target,
    "resume_automation": _Target,
    "delete_automation": _Target,
}
