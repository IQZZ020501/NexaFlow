from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr


class WeixinAgent(BaseModel):
    id: str
    name: str


class WeixinSettings(BaseModel):
    agents: list[WeixinAgent]
    agent_id: str | None
    status: Literal["connected", "disconnected", "reauthorization_required"]
    last_error: Literal["delivery", "network", "paused"] | None


class WeixinBind(BaseModel):
    model_config = ConfigDict(extra="forbid")
    agent_id: str = Field(min_length=1, max_length=36)


class WeixinQR(BaseModel):
    state: str
    content: str


class WeixinAttempt(BaseModel):
    model_config = ConfigDict(extra="forbid")
    state: str = Field(min_length=32, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")


class WeixinPoll(WeixinAttempt):
    pin: SecretStr | None = None


class WeixinResult(BaseModel):
    status: Literal["wait", "scanned", "pin", "connected", "expired"]
