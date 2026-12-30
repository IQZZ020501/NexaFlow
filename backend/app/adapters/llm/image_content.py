"""Bounded transport and PNG normalization for native image responses."""

import base64
import io
from contextlib import aclosing
from typing import cast
from urllib.parse import urlsplit

import httpx
from PIL import Image, PngImagePlugin

from app.adapters.llm.network import shared_public_transport
from app.ports.llm import ModelProviderError, ModelProviderStatusError

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_ENCODED_IMAGE_CHARS = 7 * 1024 * 1024
MAX_NATIVE_RESPONSE_BYTES = MAX_ENCODED_IMAGE_CHARS + 1024 * 1024
INVALID_IMAGE = "Image model returned invalid image data."


def decode_image(encoded: str | None) -> bytes:
    if (
        not isinstance(encoded, str)
        or not encoded
        or len(encoded) > MAX_ENCODED_IMAGE_CHARS
    ):
        raise ModelProviderError("Image model returned no usable PNG image.")
    try:
        content = base64.b64decode(encoded, validate=True)
    except ValueError:
        raise ModelProviderError(INVALID_IMAGE) from None
    if len(content) > MAX_IMAGE_BYTES:
        raise ModelProviderError("Generated image exceeds the 5 MiB file limit.")
    return content


def native_png(content: bytes) -> bytes:
    """Keep PNG bytes intact. Some servers always return JPEG or WebP."""
    try:
        with Image.open(io.BytesIO(content), formats=("PNG", "JPEG", "WEBP")) as img:
            if img.width * img.height > 16_777_216 or getattr(
                img, "is_animated", False
            ):
                raise ModelProviderError(INVALID_IMAGE)
            if img.format == "PNG":
                img.verify()
                return content
            metadata = PngImagePlugin.PngInfo()
            if xmp := img.info.get("xmp"):
                metadata.add_itxt("XML:com.adobe.xmp", xmp.decode("utf-8"))
            with io.BytesIO() as output:
                img.convert("RGBA" if img.has_transparency_data else "RGB").save(
                    output,
                    format="PNG",
                    pnginfo=metadata,
                    exif=img.info.get("exif", b""),
                )
                if output.tell() > MAX_IMAGE_BYTES:
                    raise ModelProviderError(
                        "Generated image exceeds the 5 MiB file limit."
                    )
                return output.getvalue()
    except (ValueError, SyntaxError, OSError, Image.DecompressionBombError):
        raise ModelProviderError(INVALID_IMAGE) from None


async def read_response(request: httpx.Request, *, public: bool, limit: int) -> bytes:
    # Use the transport directly: no cookies, redirect following, or client INFO
    # logging of signed URLs. The caller supplies the wall-clock timeout.
    request.headers["Accept-Encoding"] = "identity"
    transport = (
        cast(httpx.AsyncBaseTransport, shared_public_transport(asynchronous=True))
        if public
        else httpx.AsyncHTTPTransport(trust_env=False)
    )
    async with transport:
        response = await transport.handle_async_request(request)
        async with aclosing(response):
            if not response.is_success:
                if request.method == "POST":
                    raise ModelProviderStatusError(response.status_code)
                # A failed download does not mean the generation was rejected.
                raise ModelProviderError(INVALID_IMAGE)
            if (
                response.headers.get("content-encoding", "identity").lower()
                != "identity"
            ):
                raise ModelProviderError(INVALID_IMAGE)
            data = bytearray()
            async for chunk in response.aiter_bytes():
                if len(data) + len(chunk) > limit:
                    raise ModelProviderError("Model response exceeds the size limit.")
                data.extend(chunk)
            return bytes(data)


async def download_image(url: str) -> bytes:
    if (
        not isinstance(url, str)
        or len(url) > 16384
        or any(c <= " " or c == "\\" for c in url)
    ):
        raise ModelProviderError(INVALID_IMAGE)
    parsed = urlsplit(url)
    # Qianfan also documents HTTP BOS links. Never send a signature over HTTP.
    if parsed.scheme == "http" and (parsed.hostname or "").endswith(".bcebos.com"):
        parsed = parsed._replace(scheme="https")
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
    ):
        raise ModelProviderError(INVALID_IMAGE)
    return await read_response(
        httpx.Request("GET", parsed.geturl()), public=True, limit=MAX_IMAGE_BYTES
    )
