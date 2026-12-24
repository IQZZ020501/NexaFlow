"""Stateless workflow requests over the pinned public-address transport."""

import asyncio
import json
from contextlib import aclosing
from typing import Any

import httpx2

from app.adapters.mcp.client import public_http_transport
from app.infra.execution.network import http_destination
from app.ports.workflow_http import WorkflowHttpError

_LIMIT = 128 * 1024


def _response_body(raw: bytes, content_type: str) -> Any:
    try:
        text = raw.decode("utf-8")
        if raw and "json" in content_type.lower():
            value = json.loads(text)
            # Enforce a JSON value suitable for the PostgreSQL checkpoint.
            text = json.dumps(value, ensure_ascii=False, allow_nan=False)
            text.encode("utf-8")
            if "\\u0000" in text:
                raise ValueError
            return value
        if "\x00" not in text:
            return text
    except (ValueError, RecursionError):
        pass
    raise WorkflowHttpError("Workflow HTTP response is invalid.")


async def request(
    method: str,
    url: str,
    *,
    allowed_domains: tuple[str, ...],
    params: dict[str, Any],
    body: Any,
    timeout: int,
) -> tuple[int, Any]:
    if http_destination(url) not in allowed_domains:
        raise ValueError("Workflow HTTP domain is not allowed.")
    if any(not isinstance(value, (str, int, float, bool)) for value in params.values()):
        raise ValueError("Workflow HTTP query parameters must be scalar.")
    payload = (
        json.dumps(body, ensure_ascii=False, allow_nan=False).encode()
        if body is not None
        else None
    )
    if len(payload or b"") > _LIMIT or len(str(httpx2.QueryParams(params))) > 8192:
        raise ValueError("Workflow HTTP request exceeds its limit.")
    headers = {"Accept-Encoding": "identity"}
    if payload is not None:
        headers["Content-Type"] = "application/json"
    try:
        # Direct transport sends one request, without cookies, redirects or
        # the client's INFO log of dynamic query parameters.
        outgoing = httpx2.Request(
            method, url, params=params, content=payload, headers=headers
        )
        async with asyncio.timeout(timeout), public_http_transport() as transport:
            async with aclosing(
                await transport.handle_async_request(outgoing)
            ) as response:
                status = response.status_code
                if not 200 <= status < 300:
                    raise WorkflowHttpError(
                        "Workflow HTTP request failed.",
                        status=status,
                        transient=status in (408, 429) or status >= 500,
                    )
                if (
                    response.headers.get("content-encoding", "identity").lower()
                    != "identity"
                ):
                    raise WorkflowHttpError("Workflow HTTP response is invalid.")
                data = bytearray()
                async for chunk in response.aiter_raw():
                    if len(data) + len(chunk) > _LIMIT:
                        raise WorkflowHttpError(
                            "Workflow HTTP response exceeds 128 KiB."
                        )
                    data.extend(chunk)
                return status, _response_body(
                    bytes(data), response.headers.get("content-type", "")
                )
    except (TimeoutError, httpx2.HTTPError) as exc:
        if method != "GET":
            raise RuntimeError("Workflow HTTP write outcome is unknown.") from exc
        raise WorkflowHttpError(
            "Workflow HTTP request failed.", transient=True
        ) from exc
