"""Allowlisted model errors for runs and connection tests."""

import re

PROVIDER_STATUS_ERROR_PREFIX = "Provider returned status "

_STATUS_REASONS = {
    401: "invalid credentials",
    402: "insufficient quota",
    403: "access denied",
    404: "model not found",
    405: "invalid response",
    408: "request timed out",
    429: "rate limit",
    504: "request timed out",
}


def provider_error_reason(detail: str, *, status_code: int | None = None) -> str:
    """Prefer a recognized provider code to HTTP alone, without echoing the body."""
    hint = re.sub(r"[ _.-]+", "", detail[:4096].lower())
    if any(
        term in hint
        for term in (
            "insufficientquota",
            "insufficientbalance",
            "arrearage",
            "quotaexceeded",
            "余额不足",
        )
    ):
        return "insufficient quota"
    if any(
        term in hint
        for term in (
            "invalidapikey",
            "incorrectapikey",
            "invalidkey",
            "invalidcredentials",
            "unauthorized",
            "authfailure",
        )
    ):
        return "invalid credentials"
    if any(
        term in hint
        for term in (
            "modelnotfound",
            "modeldoesnotexist",
            "deploymentnotfound",
            "invalidmodel",
        )
    ):
        return "model not found"
    if any(term in hint for term in ("accessdenied", "permissiondenied", "forbidden")):
        return "access denied"
    if "contextlengthexceeded" in hint or "maximumcontextlength" in hint:
        return "context length exceeded"
    if "ratelimit" in hint or "throttl" in hint:
        return "rate limit"
    if status_code is None:
        return ""
    return _STATUS_REASONS.get(
        status_code,
        "service unavailable"
        if status_code >= 500
        else "provider rejected the request",
    )


def safe_provider_status_error(error: str) -> str | None:
    """Normalize current and historical failures without exposing provider bodies."""
    if not error.startswith(PROVIDER_STATUS_ERROR_PREFIX):
        return None
    status, _, detail = error.removeprefix(PROVIDER_STATUS_ERROR_PREFIX).partition(":")
    if not re.fullmatch(r"[45][0-9]{2}", status):
        return None
    reason = provider_error_reason(detail, status_code=int(status))
    return f"{PROVIDER_STATUS_ERROR_PREFIX}{status}: {reason}."
