"""Bearer authentication and SDK-compatible errors for the /v1 surface."""

from typing import Annotated

from fastapi import Depends, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.schemas.chat_completions import ChatCompletionRequest
from app.schemas.responses import ResponseCreate


async def application_key(
    credentials: Annotated[
        HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))
    ],
) -> str:
    if credentials is None:
        raise HTTPException(
            401, "API key required.", headers={"WWW-Authenticate": "Bearer"}
        )
    return credentials.credentials


ApplicationKey = Annotated[str, Depends(application_key)]
ApplicationUser = Annotated[str | None, Header(alias="X-NexaFlow-User", max_length=256)]


def _error(status: int, param: str | None = None) -> dict:
    # Keep internal exception messages, request data and resource IDs private.
    kind = "invalid_request_error"
    if status == 401:
        kind = "authentication_error"
    elif status == 429:
        kind = "rate_limit_error"
    elif status >= 500:
        kind = "server_error"
    code, message = {
        400: ("invalid_request", "Invalid or unsupported chat request."),
        401: ("invalid_api_key", "Provide the API key for this published application."),
        403: ("access_denied", "Application access denied."),
        404: ("model_not_found", "Published application unavailable."),
        406: (
            "interaction_required",
            "Use /v1/responses or set interactive=true for Chat Completions.",
        ),
        409: (
            "conflict",
            "Response is expired, already continued or not ready for this operation.",
        ),
        429: ("rate_limit_exceeded", "Request limit exceeded."),
        502: ("run_failed", "Application run did not succeed."),
        503: ("service_unavailable", "Application service temporarily unavailable."),
        504: ("timeout", "Timed out waiting for the application."),
    }.get(status, ("application_error", "Application request failed."))
    return {"error": {"message": message, "type": kind, "param": param, "code": code}}


class OpenAIRoute(APIRoute):
    """Preserve the native API's validation contract outside this router."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def handle(request: Request) -> Response:
            try:
                response = await handler(request)
                response.headers["Cache-Control"] = "no-store"
                return response
            except RequestValidationError as exc:
                location = exc.errors()[0]["loc"]
                param = location[1] if len(location) > 1 else None
                if (
                    param not in ChatCompletionRequest.model_fields
                    and param not in ResponseCreate.model_fields
                ):
                    param = None
                return JSONResponse(_error(400, param), status_code=400)
            except HTTPException as exc:
                status = 400 if exc.status_code == 422 else exc.status_code
                headers = dict(exc.headers or {})
                if status >= 500 or status == 409:
                    # SDK retries could duplicate a Run with external side effects.
                    headers["x-should-retry"] = "false"
                error = _error(status)
                if status == 404 and (
                    "/responses" in request.url.path
                    or "/chat/completions/" in request.url.path
                ):
                    error["error"].update(
                        code="not_found", message="Response or application unavailable."
                    )
                return JSONResponse(error, status_code=status, headers=headers)

        return handle
