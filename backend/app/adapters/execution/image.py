"""A fixed, unprivileged image preview job using the existing guest protocol."""

from pathlib import PurePosixPath

from app.ports.execution import ExecutionNotStarted


def image_request(path: str) -> dict:
    if (
        not isinstance(path, str)
        or not path.startswith("/workspace/")
        or len(path) > 1024
        or "\x00" in path
        or ".." in PurePosixPath(path).parts
    ):
        raise ExecutionNotStarted("Invalid workspace image path.")
    return {
        "execution_session": "agent_run",
        "code": _PREVIEW,
        "stdin": path,
        "limits": {"timeout_ms": 10_000},
        "artifact": {"filename": "preview.jpg", "format": "jpg"},
    }


# Runs only in the isolated job interpreter as UID 65532. No shell interpolation,
# arbitrary exporter path, inherited project packages, or host image decoder.
_PREVIEW = """
import os, stat, sys
from pathlib import PurePosixPath
from PIL import Image, ImageOps

path = PurePosixPath(sys.stdin.read())
if path.parts[:2] != ("/", "workspace") or ".." in path.parts or len(path.parts) < 3:
    raise ValueError("Invalid path")
flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
directory = os.open("/workspace", flags | os.O_DIRECTORY)
for part in path.parts[2:-1]:
    child = os.open(part, flags | os.O_DIRECTORY, dir_fd=directory)
    os.close(directory)
    directory = child
with os.fdopen(os.open(path.name, flags, dir_fd=directory), "rb") as source:
    os.close(directory)
    info = os.fstat(source.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or not 0 < info.st_size <= 5242880:
        raise ValueError("Invalid file")
    with Image.open(source, formats=["PNG", "JPEG", "WEBP"]) as image:
        if image.width * image.height > 16000000 or getattr(image, "is_animated", False):
            raise ValueError("Invalid dimensions or animated image")
        image.thumbnail((1600, 1600))
        rgba = ImageOps.exif_transpose(image).convert("RGBA")
        preview = Image.new("RGB", rgba.size, "white")
        preview.paste(rgba, mask=rgba.getchannel("A"))
        preview.save(os.environ["NEXAFLOW_OUTPUT_PATH"], "JPEG", quality=88)
"""
