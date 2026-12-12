"""Read-only checkpoint verification for a paused Run. No file contents leave the guest."""

import hashlib
import json
import os
import stat
import sys
from pathlib import Path

MAX_FILES = 128
MAX_BYTES = 128 * 1024 * 1024


def workspace_digest(root: Path) -> str | None:
    if root.is_symlink() or not root.is_dir():
        return None
    hashes = {}
    total = 0

    def fail(error):
        raise error

    for parent, directories, names in os.walk(root, onerror=fail, followlinks=False):
        directory = Path(parent)
        if directory == root:
            if names or set(directories) - {"outputs", "project"}:
                return None
        elif not directories and not names and directory.parent != root:
            # Empty subdirectories are not part of a saved file tree.
            return None
        if any((directory / name).is_symlink() for name in directories):
            return None
        for name in names:
            path = directory / name
            info = path.lstat()
            total += info.st_size
            if (
                len(hashes) >= MAX_FILES or total > MAX_BYTES
                or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or info.st_mode & 0o111
            ):
                return None
            with path.open("rb") as stream:
                hashes[path.relative_to(root).as_posix()] = hashlib.file_digest(
                    stream, "sha256"
                ).hexdigest()
    return hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()


def matches(expected: str) -> bool:
    # Scratch data and dependency installs have no general-purpose restore path.
    for base in ("/tmp", "/var/tmp", "/dev/shm"):
        if any(item.lstat().st_uid == os.geteuid() for item in Path(base).iterdir()):
            return False
    return workspace_digest(Path("/workspace")) == expected


if __name__ == "__main__":
    sys.exit(0 if matches(sys.argv[1]) else 1)
