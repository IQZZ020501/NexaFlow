"""Fetch one bounded UTF-8 page over pinned public HTTPS."""

import asyncio
from contextlib import aclosing

import httpx2

from app.adapters.mcp.client import public_http_transport
from app.infra.execution.network import http_destination

_MAX_BYTES = 2 * 1024 * 1024


async def fetch_page(url: str) -> tuple[str, str]:
    host = http_destination(url)
    if not url.startswith("https://"):
        raise ValueError("HTTPS required.")
    try:
        request = httpx2.Request(
            "GET",
            url,
            headers={
                "Accept": "text/html, text/plain, text/markdown",
                "Accept-Encoding": "identity",
            },
        )
        async with asyncio.timeout(12), public_http_transport() as transport:
            async with aclosing(
                await transport.handle_async_request(request)
            ) as response:
                media = (
                    response.headers.get("content-type", "")
                    .split(";")[0]
                    .lower()
                    .strip()
                )
                if (
                    response.status_code != 200
                    or media not in {"text/html", "text/plain", "text/markdown"}
                    or response.headers.get("content-encoding", "identity").lower()
                    != "identity"
                ):
                    raise ValueError("Unsupported source response.")
                data = bytearray()
                async for chunk in response.aiter_raw():
                    if len(data) + len(chunk) > _MAX_BYTES:
                        raise ValueError("Source is too large.")
                    data.extend(chunk)
    except (TimeoutError, httpx2.HTTPError, httpx2.InvalidURL) as exc:
        raise ValueError("Source is unavailable.") from exc

    content = data.decode("utf-8-sig").strip()
    if not content or "\x00" in content:
        raise ValueError("Invalid source content.")
    if media == "text/html":
        content = await asyncio.to_thread(_extract_page, content)
    if not content or len(content.encode()) > _MAX_BYTES:
        raise ValueError("Invalid source content.")
    return host, content


def _extract_page(html: str) -> str:
    from markitdown.converters._html_converter import HtmlConverter

    try:
        return HtmlConverter().convert_string(html).text_content.strip()
    except Exception as exc:
        raise ValueError("Cannot convert source.") from exc
