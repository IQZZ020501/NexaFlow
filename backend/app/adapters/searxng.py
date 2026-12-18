"""Stateless form requests to the operator's SearXNG instance."""

import asyncio
import json
from urllib.parse import urlsplit

import httpx

from app.infra.http_clients import shared_async_http_resource, stateless_cookie_jar
from app.ports.web_search import (
    MAX_RESULTS,
    MAX_SNIPPET,
    MAX_TITLE,
    MAX_URL,
    WebSearchError,
)

_RESPONSE_LIMIT = 512 * 1024


def _client() -> httpx.AsyncClient:
    return shared_async_http_resource(
        "searxng",
        lambda: httpx.AsyncClient(
            cookies=stateless_cookie_jar(),
            trust_env=False,
            follow_redirects=False,
            headers={"Accept": "application/json", "Accept-Encoding": "identity"},
            timeout=10,
        ),
    )


def _text(value: object, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    return "".join(c if c.isprintable() else " " for c in value[:limit]).strip()


def _results(raw: bytearray) -> list[dict[str, str]]:
    payload = json.loads(raw.decode("utf-8"))
    if not isinstance(payload, dict) or not isinstance(payload.get("results"), list):
        raise ValueError
    results = []
    seen: set[str] = set()
    for item in payload["results"]:
        if not isinstance(item, dict):
            continue
        url = item.get("url")
        if not isinstance(url, str) or len(url) > MAX_URL or url in seen:
            continue
        try:
            parts = urlsplit(url)
            if (
                parts.scheme not in {"http", "https"}
                or not parts.hostname
                or parts.username is not None
                or parts.port == 0
                or not url.isprintable()
                or any(c in url for c in ' \\"<>')
                or len(url.encode()) > MAX_URL
            ):
                continue
        except ValueError:
            continue
        seen.add(url)
        results.append(
            {
                "title": _text(item.get("title"), MAX_TITLE),
                "url": url,
                "snippet": _text(item.get("content"), MAX_SNIPPET),
            }
        )
        if len(results) == MAX_RESULTS:
            break
    if not results and (payload["results"] or payload.get("unresponsive_engines")):
        raise ValueError
    return results


async def search(base_url: str, query: str) -> list[dict[str, str]]:
    try:
        async with (
            asyncio.timeout(12),
            _client().stream(
                "POST",
                f"{base_url.rstrip('/')}/search",
                data={"q": query, "format": "json"},
            ) as response,
        ):
            response.raise_for_status()
            if (
                response.headers.get("content-encoding", "identity").lower()
                != "identity"
            ):
                raise ValueError
            raw = bytearray()
            async for chunk in response.aiter_raw():
                if len(raw) + len(chunk) > _RESPONSE_LIMIT:
                    raise ValueError
                raw.extend(chunk)
        return await asyncio.to_thread(_results, raw)
    except (TimeoutError, httpx.TimeoutException):
        raise WebSearchError("Web search timed out.") from None
    except (httpx.HTTPError, httpx.InvalidURL, ValueError, RecursionError):
        raise WebSearchError("Web search is unavailable.") from None
