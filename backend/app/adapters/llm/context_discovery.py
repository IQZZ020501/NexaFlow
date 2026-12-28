"""Read an optional deployed model limit from the configured provider only."""

import asyncio
import json

import httpx

from app.adapters.llm.network import public_async_client
from app.adapters.llm.response_limits import MAX_PROBE_BYTES
from app.adapters.llm.runtime import openai_compatible_base
from app.infra.models.output import CONTEXT_WINDOW_KEYS, MAX_CONTEXT_WINDOW_TOKENS
from app.ports.llm import PUBLIC_ENDPOINT_CREDENTIAL, ModelProviderError

_TIMEOUT = 1.5


def _read_window(data: bytearray, model_name: str, ollama: bool) -> int | None:
    payload = json.loads(data)
    if not isinstance(payload, dict) or payload.get("error"):
        return None
    rows = payload.get("models" if ollama else "data")
    if not isinstance(rows, list):
        return None

    names = [model_name]
    if ollama and ":" not in model_name.rsplit("/", 1)[-1]:
        names.append(f"{model_name}:latest")
    for name in names:
        limit = None
        for row in rows:
            if not isinstance(row, dict):
                continue
            identifier = (
                (row.get("model") or row.get("name")) if ollama else row.get("id")
            )
            if identifier != name:
                continue
            values = [row.get("context_length")]
            if not ollama:
                values.extend(
                    row.get(key) for key in ("max_model_len", *CONTEXT_WINDOW_KEYS)
                )
                top_provider = row.get("top_provider")
                if isinstance(top_provider, dict):
                    values.append(top_provider.get("context_length"))
            # A deployment may expose a smaller limit than its model catalog.
            for value in values:
                if type(value) is int and value > 0:
                    limit = min(limit or MAX_CONTEXT_WINDOW_TOKENS, value)
        if limit is not None:
            return limit
    return None


async def discover_context_window(
    provider_type: str, credentials: dict[str, str], model_name: str
) -> int | None:
    """Best-effort follow-up to a successful connection test, without generation."""
    if (
        provider_type not in {"openai_compatible", "deepseek", "ollama"}
        or not model_name
    ):
        return None
    ollama = provider_type == "ollama"
    api_base = credentials.get("api_base", "")
    try:
        base = httpx.URL(api_base if ollama else openai_compatible_base(api_base))
        if (
            base.scheme not in {"http", "https"}
            or not base.host
            or base.userinfo
            or base.query
            or base.fragment
            or any(ord(char) < 33 or char == "\\" for char in api_base)
        ):
            return None
        suffix = b"/api/ps" if ollama else b"/models"
        url = base.copy_with(raw_path=base.raw_path.rstrip(b"/") + suffix)
        headers = {"Accept-Encoding": "identity"}
        if not ollama and (key := credentials.get("api_key")):
            headers["Authorization"] = f"Bearer {key}"

        client = (
            public_async_client(_TIMEOUT)
            if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true"
            else httpx.AsyncClient(
                timeout=_TIMEOUT, trust_env=False, follow_redirects=False
            )
        )
        async with (
            asyncio.timeout(_TIMEOUT),
            client,
            client.stream(
                "GET", url, headers=headers, follow_redirects=False
            ) as response,
        ):
            if (
                response.status_code != 200
                or response.headers.get("content-encoding", "identity").strip().lower()
                != "identity"
                or int(response.headers.get("content-length", "0")) > MAX_PROBE_BYTES
            ):
                return None
            body = bytearray()
            async for chunk in response.aiter_bytes():
                if len(body) + len(chunk) > MAX_PROBE_BYTES:
                    return None
                body.extend(chunk)
            return await asyncio.to_thread(_read_window, body, model_name, ollama)
    except (
        httpx.HTTPError,
        httpx.InvalidURL,
        ModelProviderError,
        OSError,
        ValueError,
        RecursionError,
    ):
        # A missing or unreadable catalog must not invalidate a working model.
        return None
