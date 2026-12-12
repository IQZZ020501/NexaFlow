#!/opt/nexaflow/.venv/bin/python -I
"""Run an HTTP service alongside checks, within one unprivileged bash invocation."""

import argparse
import http.client
import os
import signal
import subprocess
import time
from pathlib import Path

MAX_HTML = 5 * 1024 * 1024


def wait_for_page(server, port, path, timeout):
    deadline = time.monotonic() + timeout
    while server.poll() is None and time.monotonic() < deadline:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
        try:
            connection.request("GET", path, headers={"Accept-Encoding": "identity"})
            response = connection.getresponse()
            if response.status == 200:
                content = response.read(MAX_HTML + 1)
                if len(content) > MAX_HTML:
                    raise ValueError("Preview exceeds 5 MiB.")
                return response.headers.get_content_type(), content
            if response.status < 500:
                raise ValueError(f"Preview returned HTTP {response.status}.")
        except (OSError, http.client.HTTPException):
            pass
        finally:
            connection.close()
        time.sleep(0.1)
    raise RuntimeError("Service exited or was not ready before the deadline.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--path", default="/")
    parser.add_argument("--wait", type=int, default=15)
    parser.add_argument("--html", type=Path, help="Save a self-contained HTML response.")
    parser.add_argument("--check", help="Run bash with PREVIEW_URL and SERVICE_PID while the server is ready.")
    parser.add_argument("server", nargs=argparse.REMAINDER)
    options = parser.parse_args()
    server_args = options.server
    if server_args[:1] == ["--"]:
        server_args = server_args[1:]
    if not server_args or not 3000 <= options.port <= 9999 or not 1 <= options.wait <= 60:
        parser.error("Provide a server command, port 3000–9999 and wait time 1–60 seconds.")
    if not options.path.startswith("/") or options.path.startswith("//"):
        parser.error("Use a local HTTP path.")
    if options.html and options.html.suffix.lower() != ".html":
        parser.error("Use a .html output filename.")
    url = f"http://127.0.0.1:{options.port}{options.path}"
    server = subprocess.Popen(server_args, start_new_session=True)
    try:
        kind, page = wait_for_page(server, options.port, options.path, options.wait)
        print(f"Service ready: {url} (pid {server.pid})", flush=True)
        if options.html:
            if kind != "text/html" or not page.strip():
                raise ValueError("A non-empty HTML response is required.")
            options.html.write_bytes(page)
        if options.check:
            return subprocess.call(
                ["/bin/bash", "--noprofile", "--norc", "-c", options.check],
                env={**os.environ, "PREVIEW_URL": url, "SERVICE_PID": str(server.pid)},
            )
        return 0
    finally:
        try:
            os.killpg(server.pid, signal.SIGTERM)
            server.wait(timeout=1)
        except subprocess.TimeoutExpired:
            os.killpg(server.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        server.wait(timeout=2)


if __name__ == "__main__":
    raise SystemExit(main())
