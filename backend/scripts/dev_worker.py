"""Reload the local Celery worker and its embedded Beat after Python edits."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import time
from importlib.util import cache_from_source
from pathlib import Path

WORKER = "scripts/worker.py"
POLL_SECONDS = 0.4
# Allow an edit to fix a failed import without hiding a later worker crash.
RELOAD_STARTUP_SECONDS = 10


def source_versions() -> dict[str, tuple[int, int, int]]:
    paths = [WORKER]
    for directory, folders, files in os.walk("app"):
        if "__pycache__" in folders:
            folders.remove("__pycache__")
        paths.extend(
            os.path.join(directory, name) for name in files if name.endswith(".py")
        )

    versions = {}
    for path in paths:
        try:
            stat = os.stat(path)
        except FileNotFoundError:  # An editor may replace a file during the scan.
            continue
        versions[path] = stat.st_mtime_ns, stat.st_size, stat.st_ino
    return versions


def main() -> int:
    stopping = False

    def stop(_signum: int, _frame: object) -> None:
        nonlocal stopping
        stopping = True

    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, stop)

    command = [sys.executable, WORKER]
    versions = source_versions()
    worker = subprocess.Popen(command)
    reloading = False
    startup_deadline = 0.0
    try:
        while not stopping:
            time.sleep(POLL_SECONDS)
            current = source_versions()
            if stopping:
                break
            if current != versions:
                # Timestamp-based bytecode can survive same-size edits within one second.
                for path, version in current.items():
                    if versions.get(path) != version:
                        Path(cache_from_source(path)).unlink(missing_ok=True)
                versions = current
                if not reloading and worker is not None:
                    print(
                        "WARNING: Python source changed. Waiting for Celery tasks to finish.",
                        flush=True,
                    )
                    # worker.py execs Celery. TERM only its main PID so pool jobs can drain.
                    worker.terminate()
                reloading = True
                continue

            # Require a quiet poll and a fully exited worker before starting another Beat.
            if worker is not None and worker.poll() is None:
                continue
            if reloading:
                worker = subprocess.Popen(command)
                startup_deadline = time.monotonic() + RELOAD_STARTUP_SECONDS
                reloading = False
            elif worker is not None:
                if worker.returncode <= 0 or time.monotonic() >= startup_deadline:
                    return worker.returncode
                print(
                    "ERROR: Celery reload failed. Waiting for the next source change.",
                    flush=True,
                )
                worker = None
    finally:
        if worker is not None:
            if not reloading:
                worker.terminate()
            worker.wait()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
