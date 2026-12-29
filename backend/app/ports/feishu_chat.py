"""Authenticated bot transport, separate from personal CLI tools."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True, slots=True)
class Message:
    message_id: str
    chat_id: str
    chat_type: str
    sender: str
    mentioned: bool
    text: str
    created_ms: int


class Bot(Protocol):
    @property
    def host(self) -> str: ...

    @property
    def online(self) -> bool: ...

    @property
    def alive(self) -> bool: ...

    async def reply(self, chat_id: str, message_id: str, text: str) -> bool: ...

    async def stop(self) -> None: ...


def connect(
    brand: str,
    client_id: str,
    client_secret: str,
    allow_groups: bool,
    receive: Callable[[Message], Awaitable[None]],
) -> Bot:
    from app.adapters.integrations.feishu_chat import Channel

    return Channel(brand, client_id, client_secret, allow_groups, receive)
