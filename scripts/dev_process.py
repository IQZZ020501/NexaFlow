"""Keep one development service's process group tied to scripts/dev.py."""

from __future__ import annotations

import os
import signal
import subprocess
import sys
import time


def stop_group(process: subprocess.Popen[bytes], timeout: float = 10) -> None:
    # A launcher such as bun or uv may exit before its listening descendants.
    deadline = time.monotonic() + timeout
    try:
        os.killpg(process.pid, signal.SIGTERM)
        while time.monotonic() < deadline:
            process.poll()  # Reap the leader before checking the whole group.
            os.killpg(process.pid, 0)
            time.sleep(0.05)
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except PermissionError:
        # macOS can return EPERM for a group containing only zombies.
        if sys.platform != "darwin":
            raise
    process.wait(timeout=1)


def run(owner: int, command: list[str]) -> int:
    stopping = False

    def terminate(_signum: int, _frame: object) -> None:
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGHUP, terminate)
    # The owner passes its own PID so even a death during launch is visible.
    if os.getppid() != owner:
        return 1
    process = subprocess.Popen(command, process_group=0)
    try:
        while not stopping and os.getppid() == owner and process.poll() is None:
            time.sleep(0.2)
    finally:
        stop_group(process)
    return process.returncode


if __name__ == "__main__":
    raise SystemExit(run(int(sys.argv[1]), sys.argv[2:]))
