#!/opt/nexaflow/.venv/bin/python -I
"""Save a file snapshot or restore it into a new workspace directory."""

import argparse
import hashlib
import json
import os
import re
import stat
import tempfile
from pathlib import Path

ROOT = Path("/workspace")
MAX_SIZE = 64 * 1024 * 1024
MAX_FILES = 1024


def directory(path):
    relative = Path(path)
    if relative.is_absolute():
        relative = relative.relative_to(ROOT)
    if not relative.parts or ".." in relative.parts or relative.parts[0] == ".snapshots":
        raise ValueError("Select a workspace subdirectory.")
    target = ROOT / relative
    if target.resolve() != target:
        raise ValueError("Snapshot paths cannot traverse links.")
    return target


def _copy(source, target):
    if source.is_symlink() or not source.is_dir():
        raise ValueError("Source directory is unavailable.")
    hashes = {}
    size = 0
    target.mkdir()

    def failed(error):
        raise error

    for parent, folders, files in os.walk(source, onerror=failed):
        for name in sorted(folders + files):
            path = Path(parent, name)
            info = path.lstat()
            relative = path.relative_to(source)
            output = target / relative
            if len(hashes) >= MAX_FILES:
                raise ValueError("Snapshot exceeds 1024 entries.")
            if stat.S_ISDIR(info.st_mode):
                output.mkdir()
                hashes[str(relative)] = None
                continue
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or size + info.st_size > MAX_SIZE:
                raise ValueError("Snapshots accept only regular files up to 64 MiB total.")
            digest = hashlib.sha256()
            with path.open("rb") as reader, output.open("xb") as writer:
                while block := reader.read(65536):
                    size += len(block)
                    if size > MAX_SIZE:
                        raise ValueError("Snapshot exceeds 64 MiB.")
                    digest.update(block)
                    writer.write(block)
            output.chmod(info.st_mode & 0o777)
            hashes[str(relative)] = [digest.hexdigest(), info.st_mode & 0o777]
    return hashes


def snapshot(action, name, path):
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,48}", name):
        raise ValueError("Invalid snapshot name.")
    storage = ROOT / ".snapshots"
    if storage.is_symlink():
        raise ValueError("Invalid snapshot storage.")
    storage.mkdir(mode=0o700, exist_ok=True)
    saved = storage / name
    if saved.is_symlink():
        raise ValueError("Invalid snapshot directory.")
    work = directory(path)
    destination = saved if action == "save" else work
    if destination.exists():
        raise ValueError("Destination already exists. Choose a new name.")
    with tempfile.TemporaryDirectory(dir=storage) as temp:
        staging = Path(temp, "staging")
        if action == "save":
            staging.mkdir()
            manifest = _copy(work, staging / "files")
            (staging / "manifest.json").write_text(json.dumps(manifest, sort_keys=True))
        else:
            manifest = _copy(saved / "files", staging)
            metadata = saved / "manifest.json"
            info = metadata.lstat()
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 2 * 1024 * 1024:
                raise ValueError("Invalid snapshot manifest.")
            if manifest != json.loads(metadata.read_text()):
                raise ValueError("Snapshot contents have changed.")
        staging.rename(destination)
    return len(manifest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("save", "restore"))
    parser.add_argument("name")
    parser.add_argument("directory")
    args = parser.parse_args()
    print(snapshot(args.action, args.name, args.directory), "entries")


if __name__ == "__main__":
    main()
