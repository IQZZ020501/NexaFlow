"""Weixin iLink personal chat channel. Never expose the grant as an Agent tool."""

from typing import Protocol

API_HOST = "ilinkai.weixin.qq.com"
CDN_HOST = "novac2c.cdn.weixin.qq.com"


class ChannelError(Exception):
    """Transport failure with no provider-controlled detail."""


class LoginExpired(ChannelError):
    pass


class WeixinClient(Protocol):
    async def qr(self) -> tuple[str, str]: ...
    async def login(self, host: str, qr: str, pin: str | None) -> dict: ...
    async def updates(self, account: dict) -> dict: ...
    async def download(self, item: dict, limit: int) -> tuple[str, bytes]: ...
    async def send_text(self, account: dict, context: str, text: str) -> None: ...
    async def send_file(
        self, account: dict, context: str, filename: str, content: bytes
    ) -> None: ...


def client() -> WeixinClient:
    from app.adapters.integrations.weixin import ILinkClient

    return ILinkClient()
