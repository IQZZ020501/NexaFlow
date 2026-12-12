"""Short, authenticated readiness probes for a production execution host catalog."""

import asyncio
import json

import httpx

from app.infra.config.execution_hosts import SandboxHost
from app.infra.config.settings import Settings
from app.infra.http_clients import stateless_cookie_jar

_PROBE_TIMEOUT_SECONDS = 3.0
_MAX_RESPONSE_BYTES = 64 * 1024


async def _probe(client: httpx.AsyncClient, host: SandboxHost) -> bool:
    try:
        async with client.stream(
            "GET",
            f"{host.url.rstrip('/')}/v1/sandboxes",
            params={"pageSize": 1},
            headers={
                "OPEN-SANDBOX-API-KEY": host.api_key,
                "Accept-Encoding": "identity",
            },
        ) as response:
            if response.status_code != 200:
                return False
            body = bytearray()
            async for chunk in response.aiter_raw():
                if len(body) + len(chunk) > _MAX_RESPONSE_BYTES:
                    return False
                body.extend(chunk)
            # A reverse proxy's HTML login page can also return HTTP 200.
            page = json.loads(body)
            return (
                isinstance(page, dict)
                and isinstance(page.get("items"), list)
                and isinstance(page.get("pagination"), dict)
            )
    except (httpx.HTTPError, httpx.InvalidURL, OSError, ValueError, RecursionError):
        # Transport errors can echo a malformed header value. Never log them.
        return False


async def verify_execution_hosts(settings: Settings) -> None:
    """Require at least one authenticated host without exposing credentials."""
    try:
        async with (
            asyncio.timeout(_PROBE_TIMEOUT_SECONDS),
            httpx.AsyncClient(
                timeout=_PROBE_TIMEOUT_SECONDS,
                follow_redirects=False,
                trust_env=False,
                cookies=stateless_cookie_jar(),
            ) as client,
            asyncio.TaskGroup() as group,
        ):
            tasks = [
                group.create_task(_probe(client, host))
                for host in settings.opensandbox_hosts
            ]
            for completed in asyncio.as_completed(tasks):
                if await completed:
                    for task in tasks:
                        task.cancel()
                    return
    except TimeoutError:
        pass
    raise RuntimeError(
        "No OpenSandbox host passed the startup check. "
        "Check OPENSANDBOX_HOSTS, connectivity and API keys."
    )
