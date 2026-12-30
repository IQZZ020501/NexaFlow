"""Image generation through registered, workspace-owned credentials."""

from __future__ import annotations

import asyncio
import logging
from time import monotonic
from typing import TYPE_CHECKING
from uuid import uuid4

from openai import APIStatusError, APITimeoutError, AsyncOpenAI, OpenAIError

from app.adapters.llm.image_content import (
    MAX_ENCODED_IMAGE_CHARS,
    PNG_SIGNATURE,
    decode_image,
)
from app.adapters.llm.image_native import generate_native_image
from app.adapters.llm.image_options import validate_configuration
from app.adapters.llm.image_response import ImageResponseReader
from app.adapters.llm.network import PUBLIC_ENDPOINT_CREDENTIAL, public_async_client
from app.adapters.llm.providers.images import OPENAI_IMAGES, supports_image_model
from app.adapters.llm.runtime import (
    _openai_api_key,
    _registered_model_credentials,
    openai_compatible_base,
)
from app.infra.observability.logger import get_logger, log_event
from app.ports.llm import (
    MODEL_REQUEST_PARAMS_META_KEY,
    ImageOptions,
    ModelProviderError,
    ModelProviderStatusError,
    ModelProviderTimeoutError,
)

if TYPE_CHECKING:
    from app.entities.models import RegisteredModel
    from app.infra.config.settings import Settings

MIN_IMAGE_REQUEST_TIMEOUT_SECONDS = 300
IMAGE_CLOSE_TIMEOUT_SECONDS = 1
_image_cleanup_tasks: set[asyncio.Task] = set()
logger = get_logger(__name__)


async def generate_registered_image(
    model: RegisteredModel,
    settings: Settings,
    prompt: str,
    options: ImageOptions,
) -> bytes:
    model_name = model.model_name.strip()
    if not model_name:
        raise ModelProviderError("Image model name is missing.")
    if not supports_image_model(model.provider, model_name):
        raise ModelProviderError("Unsupported image provider or model.")
    credentials = _registered_model_credentials(model, settings, "IMAGE")
    # GPT Image models always return Base64 and reject the legacy
    # ``response_format`` parameter. DALL·E-compatible endpoints still use
    # that parameter, so keep the request shape compatible with both families.
    model_family = model_name.lower().rsplit("/", 1)[-1]
    model_meta = getattr(model, "meta", {})
    request_params = (
        model_meta.get(MODEL_REQUEST_PARAMS_META_KEY, {})
        if isinstance(model_meta, dict)
        else {}
    )
    request = dict(request_params) if isinstance(request_params, dict) else {}
    validate_configuration(model.provider, model_name, request, credentials)
    timeout = max(
        settings.model_request_timeout_seconds, MIN_IMAGE_REQUEST_TIMEOUT_SECONDS
    )
    if model.provider not in OPENAI_IMAGES:
        return await generate_native_image(
            model.provider, model_name, credentials, prompt, options, request, timeout
        )
    api_base = credentials.get("api_base")
    if not api_base:
        raise ModelProviderError("Image model credentials are incomplete.")
    request.update(model=model_name, prompt=prompt, size=options.size, n=1)
    if options.quality is not None:
        request["quality"] = options.quality
    if model_family.startswith(("gpt-image", "chatgpt-image-latest")):
        request.pop("response_format", None)
        request["output_format"] = "png"
    else:
        request.pop("output_format", None)
        request["response_format"] = "b64_json"
    _apply_image_extensions(request, options)
    started = monotonic()
    diagnostics = {
        "image_request_id": str(uuid4()),
        "model_id": getattr(model, "id", None),
    }
    progress = {"phase": "request", "received_bytes": 0}
    client = None
    response = None
    log_event(logger, logging.INFO, "Image request started.", **diagnostics)
    try:
        base = api_base.rstrip("/")
        client = AsyncOpenAI(
            api_key=_openai_api_key(credentials),
            base_url=(
                base.removesuffix("/images/generations")
                if base.endswith("/images/generations")
                else openai_compatible_base(base)
            ),
            timeout=timeout,
            max_retries=0,
            **(
                {"http_client": public_async_client(timeout)}
                if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true"
                else {}
            ),
        )
        # Stream the HTTP body without requesting model-side image streaming.
        # Some compatible services send a complete JSON result but leave the
        # chunked response open. Stop once the JSON object is complete.
        response = await client.images.with_streaming_response.generate(
            **request
        ).__aenter__()
        progress["phase"] = "response_body"
        log_event(
            logger,
            logging.INFO,
            "Image response headers received.",
            **diagnostics,
            status_code=response.status_code,
            elapsed_ms=round((monotonic() - started) * 1000),
        )
        reader = ImageResponseReader(MAX_ENCODED_IMAGE_CHARS)
        encoded = await reader.read(response, progress)
        progress["phase"] = "decode"
        content = await asyncio.to_thread(_decode_image_payload, encoded)
        log_event(
            logger,
            logging.INFO,
            "Image response received.",
            **diagnostics,
            received_bytes=progress["received_bytes"],
            image_bytes=len(content),
            elapsed_ms=round((monotonic() - started) * 1000),
        )
        return content
    # SDK errors can include the prompt, a signed URL, or a full image.
    except APIStatusError as exc:
        raise ModelProviderStatusError(exc.status_code) from None
    except APITimeoutError:
        raise ModelProviderTimeoutError("Model request timed out.") from None
    except OpenAIError:
        raise ModelProviderError("Model request failed.") from None
    except asyncio.CancelledError:
        log_event(
            logger,
            logging.WARNING,
            "Image request interrupted.",
            **diagnostics,
            **progress,
            elapsed_ms=round((monotonic() - started) * 1000),
        )
        raise
    finally:
        if client is not None:
            # Business completion must not wait for a broken connection close.
            # Retain the task until both resources receive bounded cleanup.
            cleanup = asyncio.create_task(
                _close_image_resources(response, client, diagnostics)
            )
            _image_cleanup_tasks.add(cleanup)
            cleanup.add_done_callback(_image_cleanup_tasks.discard)


def _decode_image_payload(encoded: str | None) -> bytes:
    content = decode_image(encoded)
    if not content.startswith(PNG_SIGNATURE):
        raise ModelProviderError("Image model returned an unexpected image format.")
    return content


async def _close_image_resources(response, client, diagnostics: dict) -> None:
    async def close_resource(name, resource):
        if resource is None:
            return
        try:
            async with asyncio.timeout(IMAGE_CLOSE_TIMEOUT_SECONDS):
                await resource.close()
        except Exception as exc:
            log_event(
                logger,
                logging.WARNING,
                "Image connection cleanup did not complete.",
                **diagnostics,
                resource=name,
                error_type=type(exc).__name__,
            )

    try:
        await close_resource("response", response)
    finally:
        await close_resource("client", client)


def _apply_image_extensions(request: dict[str, object], options: ImageOptions) -> None:
    """Only send configured extensions. The SDK merges extra_body last."""
    extra_body = request.get("extra_body")
    if not isinstance(extra_body, dict):
        return
    updated = dict(extra_body)
    for key in (
        "model",
        "prompt",
        "size",
        "n",
        "output_format",
        "response_format",
        "stream",
        "partial_images",
        "output_compression",
        "frame_count",
        "frame_duration_ms",
        "num_images",
        "batch_size",
        "num_images_per_prompt",
    ):
        updated.pop(key, None)
    if options.quality is not None:
        updated.pop("quality", None)
    for key, value in (
        ("image_size", options.resolution),
        ("resolution", options.resolution),
        ("aspect_ratio", options.aspect_ratio),
    ):
        if key in updated:
            updated[key] = value
    request["extra_body"] = updated
