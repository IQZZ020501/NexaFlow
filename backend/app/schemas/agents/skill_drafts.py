"""Instruction-only skill previews derived from a conversation."""

from pydantic import BaseModel, ConfigDict, Field


class SkillDraftText(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=120)
    description: str = Field(min_length=1, max_length=500)
    instructions: str = Field(min_length=1, max_length=12_000)


class ConversationSkillDraft(SkillDraftText):
    workspace_id: str
