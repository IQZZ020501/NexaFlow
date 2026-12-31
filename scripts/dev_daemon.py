"""Background mode for the local development supervisor (Unix and WSL)."""

from __future__ import annotations

import fcntl
import os
import stat
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / "deploy/data/dev"
LOG = STATE / "supervisor.log"
CONTROL = STATE / "supervisor.control"


def _acquire(fd: int) -> bool:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def _private_file(path: Path, *, create: bool):
    if STATE.resolve() != STATE:
        raise PermissionError("The development directory cannot point outside this checkout.")
    flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(path, flags | (os.O_CREAT if create else 0), 0o600)
    stream = os.fdopen(fd, "r+b", buffering=0)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1:
        stream.close()
        raise PermissionError("Expected a private development file.")
    if create:
        os.fchmod(fd, 0o600)
    return stream


# The inherited lock lives exactly as long as the supervisor. Two independent
# bytes allow a stop requested during startup to survive the readiness signal.
def stopping(fd: int) -> bool:
    return os.pread(fd, 1, 0) == b"S"


def ready(fd: int) -> None:
    os.pwrite(fd, b"Y", 1)


def validate(fd: int) -> None:
    if fd < 3 or not os.path.samestat(os.fstat(fd), CONTROL.lstat()):
        raise ValueError("Invalid development supervisor control file.")
    os.set_inheritable(fd, False)


def start(options: list[str]) -> int:
    STATE.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = STATE.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError("deploy/data/dev must be a private directory (0700).")
    with _private_file(CONTROL, create=True) as control:
        fd = control.fileno()
        if not _acquire(fd):
            print("This checkout already has a development daemon. Use make stop first.")
            return 1
        os.ftruncate(fd, 0)
        os.pwrite(fd, b"--", 0)
        with _private_file(LOG, create=True) as output:
            output.truncate()
            child = subprocess.Popen(
                [sys.executable, str(ROOT / "scripts/dev.py"), "--supervisor-fd", str(fd), *options],
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                pass_fds=(fd,),
                start_new_session=True,
            )
        print(f"Starting NexaFlow. Private log: {LOG}", flush=True)
        try:
            while child.poll() is None:
                if os.pread(fd, 1, 1) == b"Y" and not stopping(fd):
                    print("NexaFlow is ready. Run make stop in this checkout to stop it.")
                    return 0
                time.sleep(0.1)
        except KeyboardInterrupt:
            os.pwrite(fd, b"S", 0)
            raise
        if stopping(fd):
            print("Development startup interrupted.")
            return 130
        print("Development startup failed. Review the private log above.")
        return 1


def stop() -> int:
    try:
        control = _private_file(CONTROL, create=False)
    except FileNotFoundError:
        print("No background development supervisor in this checkout.")
        return 0
    with control:
        fd = control.fileno()
        if _acquire(fd):
            print("No background development supervisor in this checkout.")
            return 0
        os.pwrite(fd, b"S", 0)
        deadline = time.monotonic() + 60
        while not _acquire(fd):
            if time.monotonic() >= deadline:
                print("Stop requested. Still waiting for shutdown. Check the private log.")
                return 1
            time.sleep(0.1)
    print("Development supervisor stopped. Docker infrastructure was left running.")
    return 0
