"""Inline attachment parts accepted by the two OpenAI-compatible APIs."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_TOTAL_BYTES = 20 * 1024 * 1024
MAX_FILES = 10
MAX_HEADER = 128
EncodedData = Annotated[
    str,
    Field(
        min_length=1,
        max_length=4 * ((MAX_FILE_BYTES + 2) // 3) + MAX_HEADER,
        repr=False,
    ),
]
Detail = Literal["auto", "low", "high"]


class FileData(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(
        min_length=1, max_length=255, pattern=r"^[^/\\\x00-\x1f\x7f]+$"
    )
    file_data: EncodedData


class ResponseFile(FileData):
    type: Literal["input_file"]


class ResponseImage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["input_image"]
    image_url: EncodedData
    detail: Detail = "auto"


class ChatFile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["file"]
    file: FileData


class ImageURL(BaseModel):
    model_config = ConfigDict(extra="forbid")
    url: EncodedData
    detail: Detail = "auto"


class ChatImage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["image_url"]
    image_url: ImageURL


APIFilePart = ResponseFile | ResponseImage | ChatFile | ChatImage


def encoded_data(part: APIFilePart) -> str:
    if isinstance(part, ChatFile):
        return part.file.file_data
    if isinstance(part, ResponseFile):
        return part.file_data
    if isinstance(part, ChatImage):
        return part.image_url.url
    return part.image_url


def validate_files(files: list[APIFilePart]) -> None:
    """Bound decoded sizes before allocating buffers or copying the encoded strings."""
    if len(files) > MAX_FILES:
        raise ValueError("Too many attachments.")
    total = 0
    for part in files:
        data = encoded_data(part)
        start = 0
        if data.startswith("data:"):
            start = data.find(",", 0, MAX_HEADER) + 1
            if not start or not data[:start].endswith(";base64,"):
                raise ValueError("Expected a Base64 data URL.")
        elif isinstance(part, (ChatImage, ResponseImage)):
            raise ValueError("Only inline images are supported.")
        length = len(data) - start
        if not length or length % 4:
            raise ValueError("Invalid Base64 length.")
        size = length // 4 * 3 - int(data.endswith("=")) - int(data.endswith("=="))
        total += size
        if size > MAX_FILE_BYTES or total > MAX_TOTAL_BYTES:
            raise ValueError("Inline attachments are too large.")
