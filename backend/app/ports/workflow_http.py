"""Contract for bounded, deployment-authorized workflow HTTP calls."""

from typing import Any


class WorkflowHttpError(RuntimeError):
    def __init__(
        self, message: str, *, status: int | None = None, transient: bool = False
    ):
        super().__init__(message)
        self.status = status
        self.transient = transient


async def request_http(
    method: str,
    url: str,
    *,
    allowed_domains: tuple[str, ...],
    params: dict[str, Any],
    body: Any,
    timeout: int,
) -> tuple[int, Any]:
    from app.adapters.workflow_http import request

    return await request(
        method,
        url,
        allowed_domains=allowed_domains,
        params=params,
        body=body,
        timeout=timeout,
    )
