"""LLM provider port.

Business code consumes providers through the structural protocols and
value/error types defined here; concrete provider construction lives in
``app.adapters.llm``. This module never imports adapters or infra at
import time - the delegate factories below resolve the current adapter
implementation lazily so composition happens at the call site while the
layer boundary stays import-free.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Protocol

from app.ports.errors import ExternalServiceError

if TYPE_CHECKING:
    from app.entities.models import RegisteredModel
    from app.infra.config.settings import Settings

VISION_MODEL_REQUIRED_MESSAGE = "Vision model is not configured for this workspace."

MODEL_REQUEST_PARAMS_META_KEY = "request_params"
MODEL_TRUNCATED_META_KEY = "nexaflow/response_truncated"
DEFAULT_MODEL_REQUEST_PARAMS: dict[str, object] = {}
SUPPORTED_PROVIDER_TYPES = {
    "openai_compatible",
    "anthropic",
    "bedrock",
    "azure_openai",
    "deepseek",
    "google_genai",
    "ollama",
}


class ModelProviderError(ExternalServiceError):
    pass


class ModelQuotaExceeded(ModelProviderError):
    def __init__(self):
        super().__init__("Workspace monthly token quota exceeded.")


class ModelProviderStatusError(ModelProviderError):
    def __init__(
        self,
        status_code: int,
        message: str = "",
        *,
        retry_after: float | None = None,
    ) -> None:
        self.status_code = status_code
        self.message = message
        self.retry_after = retry_after
        detail = f"Provider returned status {status_code}"
        if message:
            detail = f"{detail}: {message}"
        super().__init__(detail)


class ModelAdmissionBusy(ModelProviderError):
    """No provider request was dispatched; the durable caller may wait safely."""

    def __init__(self, reason="model_capacity", retry_after=2):
        self.reason = reason
        self.retry_after = retry_after
        super().__init__("Waiting for model capacity.")


class ModelProviderTimeoutError(ModelProviderError):
    pass


@dataclass(frozen=True)
class ModelToolCall:
    id: str
    name: str
    arguments: str


@dataclass(frozen=True)
class ModelCompletion:
    content: str
    tool_calls: tuple[ModelToolCall, ...]
    finish_reason: str


def normalize_finish_reason(
    metadata: dict[str, Any], *, default: str | None = "stop"
) -> str | None:
    """Canonical termination reasons shared by adapters and custom chat ports."""
    if metadata.get(MODEL_TRUNCATED_META_KEY) is True:
        return "length"
    reasons = []
    for key in ("finish_reason", "stop_reason", "stopReason", "done_reason"):
        value = metadata.get(key)
        if value:
            reasons.append(str(getattr(value, "name", value)).strip().lower())
    incomplete = metadata.get("incomplete_details")
    if isinstance(incomplete, dict) and incomplete.get("reason"):
        reasons.append(str(incomplete["reason"]).strip().lower())
    if any(
        reason and any(not reason.replace(limit, "") for limit in {
            "length", "max_tokens", "max_output_tokens", "max_completion_tokens",
            "model_context_window_exceeded",
        })
        for reason in reasons
    ):
        return "length"
    for reason in reasons:
        if reason in {"tool_calls", "tool_use", "function_call"}:
            return "tool_calls"
        if reason in {"stop", "end_turn", "stop_sequence", "completed"}:
            return "stop"
    return reasons[0] if reasons else default


class EmbeddingProvider(Protocol):
    def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    def embed_query(self, text: str) -> list[float]: ...


class RerankProvider(Protocol):
    def rerank(self, query: str, documents: list[str]) -> list[dict[str, Any]]: ...


class ChatProvider(Protocol):
    async def ainvoke(self, messages: list[Any], /, **kwargs: Any) -> Any: ...

    def astream(
        self,
        messages: list[Any],
        /,
        **kwargs: Any,
    ) -> AsyncIterator[Any]: ...


def build_embeddings(settings: Settings, model: RegisteredModel) -> EmbeddingProvider:
    from app.adapters.llm.runtime import build_registered_embeddings

    return build_registered_embeddings(model, settings)


def build_reranker(settings: Settings, model: RegisteredModel) -> RerankProvider:
    from app.adapters.llm.runtime import build_registered_reranker

    return build_registered_reranker(model, settings)


def build_chat_model(
    settings: Settings,
    model: RegisteredModel,
    *,
    timeout: float | None = None,
) -> ChatProvider:
    from app.adapters.llm.runtime import build_registered_chat_model

    return build_registered_chat_model(model, settings, timeout=timeout)


def image_input_override(model: RegisteredModel) -> bool | None:
    value = (model.meta or {}).get("image_inputs_override")
    return value if isinstance(value, bool) else None


def accepts_image_inputs(model: ChatProvider) -> bool:
    profile = getattr(model, "profile", None)
    return isinstance(profile, dict) and profile.get("image_inputs") is True


def build_vision_model(settings: Settings, model: RegisteredModel) -> ChatProvider:
    from app.adapters.llm.runtime import build_registered_vision_model

    return build_registered_vision_model(model, settings)


def extract_image_text(
    settings: Settings,
    model: RegisteredModel,
    media_type: str,
    image_bytes: bytes,
) -> str:
    from app.adapters.llm.runtime import extract_registered_image_text

    return extract_registered_image_text(model, settings, media_type, image_bytes)


IMAGE_SHAPES = (
    "auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3",
    "square", "landscape", "portrait",
)
IMAGE_RESOLUTIONS = ("auto", "1K", "2K", "4K")
IMAGE_QUALITIES = ("auto", "low", "medium", "high")


@dataclass(frozen=True)
class ImageOptions:
    size: str
    aspect_ratio: str
    resolution: str
    quality: str | None


def validate_image_configuration(
    provider: str, name: str, params: dict, credentials: dict[str, str]
) -> None:
    from app.adapters.llm.image_options import validate_configuration

    validate_configuration(provider, name, params, credentials)


def resolve_image_options(
    model_name: str,
    size: str | None = None,
    resolution: str | None = None,
    quality: str = "auto",
    *,
    provider: str = "model_custom_provider",
    prompt: str = "",
) -> ImageOptions:
    """Resolve provider constraints before recording a billable dispatch."""
    from app.adapters.llm.image_options import resolve_options

    if size is None:
        size = "auto" if resolution == "auto" else "square"
    if resolution is None:
        resolution = "auto" if size == "auto" else "1K"
    return resolve_options(model_name, size, resolution, quality, provider, prompt)


async def generate_image(
    settings: Settings,
    model: RegisteredModel,
    prompt: str,
    options: ImageOptions,
) -> bytes:
    from app.adapters.llm.image import generate_registered_image

    return await generate_registered_image(model, settings, prompt, options)


PUBLIC_ENDPOINT_POLICY = "public_endpoint_only"
PUBLIC_ENDPOINT_CREDENTIAL = "_nexaflow_public_endpoint_only"


def validate_member_model_connection(provider_type, credentials, request_params):
    from app.adapters.llm.network import validate_member_connection

    return validate_member_connection(provider_type, credentials, request_params)


async def discover_context_window(
    provider_type: str, credentials: dict[str, str], model_name: str
) -> int | None:
    from app.adapters.llm.context_discovery import discover_context_window as discover

    return await discover(provider_type, credentials, model_name)


def test_model_connection(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    model_type: str,
    request_params: dict[str, Any] | None = None,
    *,
    timeout: float = 60,
    provider: str = "",
) -> dict[str, bool]:
    from app.adapters.llm.runtime import test_model_connection as _test

    return _test(
        provider_type,
        credentials,
        model_name,
        model_type,
        request_params,
        timeout=timeout,
        provider=provider,
    )


__all__ = [
    "PUBLIC_ENDPOINT_POLICY",
    "PUBLIC_ENDPOINT_CREDENTIAL",
    "validate_member_model_connection",
    "DEFAULT_MODEL_REQUEST_PARAMS",
    "MODEL_REQUEST_PARAMS_META_KEY",
    "MODEL_TRUNCATED_META_KEY",
    "SUPPORTED_PROVIDER_TYPES",
    "VISION_MODEL_REQUIRED_MESSAGE",
    "ChatProvider",
    "EmbeddingProvider",
    "ExternalServiceError",
    "IMAGE_QUALITIES",
    "IMAGE_RESOLUTIONS",
    "IMAGE_SHAPES",
    "ImageOptions",
    "ModelCompletion",
    "ModelProviderError",
    "ModelAdmissionBusy",
    "ModelQuotaExceeded",
    "ModelProviderStatusError",
    "ModelProviderTimeoutError",
    "ModelToolCall",
    "RerankProvider",
    "accepts_image_inputs",
    "image_input_override",
    "build_chat_model",
    "build_vision_model",
    "build_embeddings",
    "build_reranker",
    "discover_context_window",
    "extract_image_text",
    "generate_image",
    "resolve_image_options",
    "validate_image_configuration",
    "normalize_finish_reason",
    "test_model_connection",
]
