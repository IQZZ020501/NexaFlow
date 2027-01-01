"""Use one dedicated staging account for a bounded, redacted Agent evaluation."""

import json
import os
import subprocess
from contextlib import contextmanager
from http.cookiejar import CookieJar
from pathlib import Path
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

from scripts.qa_health import NoRedirect, origin
from scripts.release import ROOT


def api(site):
    base = origin(site)
    opener = build_opener(ProxyHandler({}), NoRedirect(), HTTPCookieProcessor(CookieJar()))

    def request(path, payload=None, token=None):
        headers = {"Content-Type": "application/json", "Origin": base}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        data = json.dumps(payload).encode() if payload is not None else None
        req = Request(base + "/api/v1/" + path, data=data, headers=headers)
        with opener.open(req, timeout=15) as response:
            return None if response.status == 204 else json.loads(response.read(65536))

    return request


@contextmanager
def evaluation_session(site, username, password):
    if not username or not password:
        raise ValueError("A dedicated QA account is required.")
    request = api(site)
    session = request("auth/login", {"username": username, "password": password})
    try:
        if session["must_change_password"] is not False or not session["access_token"]:
            raise RuntimeError("The test account has not been activated.")
        yield session["access_token"]
    finally:
        request("auth/logout", {})


def evaluate():
    env = os.environ.copy()
    site = origin(env["QA_SITE_URL"])
    limit = int(env["QA_MAX_REPORTED_TOKENS"])
    if limit <= 0:
        raise ValueError("A positive reported usage ceiling is required.")
    with evaluation_session(site, env.pop("QA_USERNAME"), env.pop("QA_PASSWORD")) as token:
        subprocess.run(
            [
                "uv",
                "run",
                "--locked",
                "python",
                "-m",
                "scripts.agent_eval",
                "--dataset",
                "../docs/AGENT_EVALUATION_CASES.json",
                "--timeout-seconds",
                "1200",
                "--max-runs",
                "10",
                "--max-reported-tokens",
                str(limit),
                "--metrics-only",
                "--output",
                str(Path(env["RUNNER_TEMP"]) / "metrics/live.json"),
            ],
            cwd=ROOT / "backend",
            check=True,
            timeout=7800,
            env={**env, "NEXAFLOW_EVAL_BASE_URL": site, "NEXAFLOW_EVAL_TOKEN": token},
        )


if __name__ == "__main__":
    evaluate()
