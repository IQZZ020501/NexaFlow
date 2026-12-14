"""Headless login and public API settings for the pinned Notion CLI."""

import json
import re
import stat

USER_CODE = re.compile(
    rb"(?:^|\n)\s*https://app\.notion\.com/workers/cli-login\?verificationCode="
    rb"([A-Z0-9]{3}-[A-Z0-9]{3})\s+"
    rb"Confirm that this verification code matches what you see in the browser:"
    rb"\s+\1(?=\s)"
)


def configure(env, home):
    # Pin the API version so ntn never needs to download an OpenAPI spec.
    env.update(
        NOTION_HOME=str(home), NOTION_KEYRING="0", NOTION_API_VERSION="2025-09-03"
    )


def login_result(home):
    # A fresh ntn login saves one workspace token. Keep no workspace metadata.
    path = home / "auth.json"
    info = path.lstat()
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or not 0 < info.st_size <= 65536
    ):
        raise ValueError
    grants = json.loads(path.read_bytes())
    if not isinstance(grants, dict) or len(grants) != 1:
        raise ValueError
    (token,) = grants.values()
    if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,8000}", token):
        raise ValueError
    return {"ok": True, "access_token": token}


def http_error(stderr):
    # ntn 0.23.38 omits the numeric status for a 401 and prints a fixed hint.
    if stderr.startswith(
        b"error: Public API request failed:"
    ) and stderr.rstrip().endswith(
        b"hint: Set NOTION_API_TOKEN, or run `ntn login` to reuse a saved workspace token."
    ):
        return {"unauthorized": True, "provider_code": 401}
    match = re.match(rb"error: Public API request failed \(([45][0-9]{2}) ", stderr)
    if not match:
        return {}
    code = int(match[1])
    failure = {400: "parameters", 403: "permission", 429: "rate_limit"}.get(
        code, "provider"
    )
    return {"failure": failure, "provider_code": code}
