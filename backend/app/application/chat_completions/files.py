"""Decode bounded inline data after application-key authentication."""

import asyncio
import base64
from io import BytesIO
from mimetypes import guess_type
from pathlib import Path

from fastapi import HTTPException, UploadFile
from starlette.datastructures import Headers

from app.domain.knowledge.documents.parsing import IMAGE_CONTENT_TYPES
from app.schemas.openai_files import (
    APIFilePart,
    ChatFile,
    ResponseFile,
    encoded_data,
    validate_files,
)

_IMAGE_SUFFIXES = {mime: ext for ext, mime in IMAGE_CONTENT_TYPES.items()}


def _decode(part: APIFilePart, number: int) -> UploadFile:
    data = encoded_data(part)
    media_type = ""
    if data.startswith("data:"):
        header, _, data = data.partition(",")
        media_type = header[5:].split(";", 1)[0].lower()
    if isinstance(part, (ChatFile, ResponseFile)):
        filename = part.file.filename if isinstance(part, ChatFile) else part.filename
    else:
        suffix = _IMAGE_SUFFIXES.get(media_type)
        if not suffix:
            raise ValueError("Unsupported image type.")
        filename = f"image-{number}{suffix}"

    content = base64.b64decode(data, validate=True)
    image_type = IMAGE_CONTENT_TYPES.get(Path(filename).suffix.lower())
    if image_type or media_type.startswith("image/"):
        # Reject mismatched image envelopes without running a host image decoder.
        if not image_type or (media_type and media_type != image_type):
            raise ValueError("Invalid image type.")
        if not (
            (image_type == "image/png" and content.startswith(b"\x89PNG\r\n\x1a\n"))
            or (image_type == "image/jpeg" and content.startswith(b"\xff\xd8\xff"))
            or (
                image_type == "image/webp"
                and content[:4] == b"RIFF"
                and content[8:12] == b"WEBP"
            )
        ):
            raise ValueError("Invalid image content.")

    return UploadFile(
        BytesIO(content),
        size=len(content),
        filename=filename,
        headers=Headers(
            {
                "content-type": image_type
                or guess_type(filename)[0]
                or "application/octet-stream"
            }
        ),
    )


def _decode_all(files: list[APIFilePart]) -> list[UploadFile]:
    decoded: list[UploadFile] = []
    try:
        validate_files(files)
        for number, part in enumerate(files, 1):
            decoded.append(_decode(part, number))
    except ValueError as exc:
        for upload in decoded:
            upload.file.close()
        raise HTTPException(400, "Invalid inline attachment.") from exc
    return decoded


async def decode_files(files: list[APIFilePart]) -> list[UploadFile]:
    return await asyncio.to_thread(_decode_all, files) if files else []
