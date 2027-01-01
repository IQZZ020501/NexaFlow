"""Read-only, bounded website and API availability checks."""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        fp.close()
        raise OSError("Unexpected redirect")


def origin(value):
    parsed = urlsplit(value)
    if (
        not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
        or not (
            parsed.scheme == "https"
            or (parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1"))
        )
    ):
        raise ValueError("Use an HTTPS site origin without credentials or a path.")
    return value.rstrip("/")


def probe(url, *, timeout=10):
    start = time.monotonic()
    url = origin(url)
    opener = build_opener(NoRedirect())
    for path in ("/health", "/login"):
        with opener.open(url + path, timeout=timeout) as response:
            if response.status != 200:
                raise ValueError("Unexpected response status")
            if path == "/health":
                if json.loads(response.read(4096)).get("status") != "ok":
                    raise ValueError("API not ready")
            else:
                body = response.read(65536).lower()
                if (
                    response.headers.get_content_type() != "text/html"
                    or b"<html" not in body
                    or b'type="password"' not in body
                ):
                    raise ValueError("Login page not ready")
    return round(time.monotonic() - start, 3)


def monitor(url, seconds, interval, output, max_seconds, stopped=None):
    url = origin(url)
    started = time.monotonic()
    attempts = failed = consecutive = 0
    peak = 0.0
    while True:
        if time.monotonic() - started > (attempts + 1) * interval:
            raise SystemExit("Readiness sampling interrupted")
        attempts += 1
        try:
            duration = probe(url)
            peak = max(peak, duration)
            ok = duration <= max_seconds
        except HTTPError as exc:
            exc.close()
            ok = False
        except (OSError, ValueError, AttributeError):
            ok = False
        failed += int(not ok)
        consecutive = 0 if ok else consecutive + 1
        elapsed = time.monotonic() - started
        report = {
            "checks": attempts,
            "failures": failed,
            "peak_seconds": peak,
            "elapsed_seconds": int(elapsed),
            "availability": round(1 - failed / attempts, 6),
        }
        output.write_text(json.dumps(report))
        if consecutive >= 3 or elapsed >= seconds:
            print(json.dumps(report))
            if (
                consecutive
                or failed / attempts > 0.001
                or attempts < int(seconds / interval * 0.95)
            ):
                raise SystemExit("Readiness gate failed")
            return
        delay = max(0, min(seconds, attempts * interval) - elapsed)
        if stopped is None:
            time.sleep(delay)
        elif stopped.wait(delay):
            return


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--seconds", type=int, default=120)
    parser.add_argument("--interval", type=int, default=30)
    parser.add_argument("--max-seconds", type=float, default=10)
    parser.add_argument("--output", type=Path, required=True)
    options = parser.parse_args()
    if not (
        0 <= options.seconds <= 86400
        and 5 <= options.interval <= 300
        and 0 < options.max_seconds <= 60
    ):
        parser.error("Invalid monitoring limits")
    monitor(
        os.environ["QA_SITE_URL"],
        options.seconds,
        options.interval,
        options.output,
        options.max_seconds,
    )
