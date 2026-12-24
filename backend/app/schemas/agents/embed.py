"""Management contract for per-application website embedding."""

import re
from ipaddress import IPv4Address
from typing import Literal, Self

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

_ORIGIN = re.compile(r"(https?)://([a-z0-9.-]+)(?::([0-9]{1,5}))?/?")
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def normalize_embed_origin(value: str) -> str:
    """Accept exact browser origins only, suitable for a CSP frame-ancestors list."""
    match = _ORIGIN.fullmatch(value.lower())
    if not match or len(value) > 260 or not value.isascii():
        raise ValueError("Invalid embed origin.")
    scheme, host, port_text = match.groups()
    if scheme == "http" and host not in {"127.0.0.1", "localhost"}:
        raise ValueError("Embed origins must use HTTPS outside loopback.")
    labels = host.split(".")
    if len(host) > 253 or not all(_LABEL.fullmatch(label) for label in labels):
        raise ValueError("Invalid embed hostname.")
    if re.fullmatch(r"[0-9]+|0x[0-9a-f]*", labels[-1]):
        # Browsers interpret numeric hostnames as IPv4. Require dotted decimal.
        IPv4Address(host)
    default_port = 443 if scheme == "https" else 80
    port = int(port_text) if port_text else default_port
    if not 1 <= port <= 65535:
        raise ValueError("Invalid embed port.")
    return f"{scheme}://{host}" + (f":{port}" if port != default_port else "")


class EmbedSettings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    enabled: bool = False
    access_mode: Literal["anonymous", "login"] = "login"
    allowed_origins: list[str] = Field(default_factory=list, max_length=20)
    show_history: bool = False
    allow_uploads: bool = False

    @field_validator("allowed_origins")
    @classmethod
    def normalize_origins(cls, origins: list[str]) -> list[str]:
        return list(dict.fromkeys(normalize_embed_origin(origin) for origin in origins))

    @model_validator(mode="after")
    def require_origins(self) -> Self:
        if self.enabled and not self.allowed_origins:
            raise ValueError("At least one embed origin is required.")
        return self
