"""Resolve bounded output once for provider requests and quota reservations."""

from collections.abc import Mapping
from typing import Any

DEFAULT_MODEL_OUTPUT_TOKENS = 16_384
CONTEXT_WINDOW_KEYS = ("context_window_tokens", "context_window", "max_input_tokens")
DETECTED_CONTEXT_WINDOW_KEY = "detected_context_window_tokens"
MIN_CONTEXT_WINDOW_TOKENS = 4096
MAX_CONTEXT_WINDOW_TOKENS = 2_000_000
OUTPUT_KEYS = (
    "max_tokens",
    "max_completion_tokens",
    "max_output_tokens",
    "num_predict",
)
_OUTPUT_CONTAINERS = {
    "model_kwargs": OUTPUT_KEYS,
    "extra_body": OUTPUT_KEYS,
    "options": ("num_predict",),
    "generation_config": ("max_output_tokens", "maxOutputTokens"),
    "inference_config": ("max_tokens", "maxTokens"),
    "inferenceConfig": ("maxTokens",),
}


def configured_output_tokens(
    parameters: Mapping[str, Any],
    *,
    default: int | None = None,
) -> int | None:
    groups = [(parameters, OUTPUT_KEYS)]
    groups.extend(
        (nested, keys)
        for name, keys in _OUTPUT_CONTAINERS.items()
        if isinstance(nested := parameters.get(name), Mapping)
    )
    values = []
    for group, keys in groups:
        for key in keys:
            value = group.get(key)
            if value is None:
                continue
            if type(value) is not int or value <= 0:
                raise ValueError(
                    f"Model request parameter {key} must be a positive integer."
                )
            values.append(value)
    return min(values) if values else default


def output_limit(
    provider_type: str,
    parameters: Mapping[str, Any],
    *,
    default: int | None = DEFAULT_MODEL_OUTPUT_TOKENS,
    ceiling: int | None = None,
) -> dict[str, int]:
    tokens = configured_output_tokens(parameters, default=default)
    if tokens is None:
        return {}
    if type(ceiling) is int and ceiling > 0:
        tokens = min(tokens, ceiling)
    key = {
        "openai_compatible": "max_completion_tokens",
        "azure_openai": "max_completion_tokens",
        "google_genai": "max_output_tokens",
        "ollama": "num_predict",
    }.get(provider_type, "max_tokens")
    # Both OpenAI SDK wrappers store their default as max_completion_tokens.
    # Reuse that key so it cannot overwrite a smaller per-call budget when
    # the SDK translates parameters for the Responses API.
    return {key: tokens}


def normalize_output_parameters(
    provider_type: str,
    parameters: Mapping[str, Any],
    *,
    default: int | None = None,
    ceiling: int | None = None,
) -> dict[str, Any]:
    limit = output_limit(provider_type, parameters, default=default, ceiling=ceiling)
    normalized = {
        key: value for key, value in parameters.items() if key not in OUTPUT_KEYS
    }
    for name, keys in _OUTPUT_CONTAINERS.items():
        nested = normalized.get(name)
        if isinstance(nested, Mapping):
            normalized[name] = {
                key: value for key, value in nested.items() if key not in keys
            }
    return {**normalized, **limit}


def _window_tokens(
    source: Mapping[str, Any], keys: tuple[str, ...], *, minimum: int
) -> int | None:
    for key in keys:
        candidate = source.get(key)
        if candidate is None or isinstance(candidate, bool):
            continue
        try:
            value = int(candidate)
        except (TypeError, ValueError, OverflowError):
            continue
        if value >= minimum:
            return min(value, MAX_CONTEXT_WINDOW_TOKENS)
    return None


def configured_context_window_tokens(metadata: Mapping[str, Any]) -> int | None:
    """Read the registered override, including legacy metadata keys."""
    return _window_tokens(
        metadata, CONTEXT_WINDOW_KEYS, minimum=MIN_CONTEXT_WINDOW_TOKENS
    )


def registered_context_window_tokens(metadata: Mapping[str, Any]) -> int | None:
    """The manual override takes precedence over the last connection test."""
    return configured_context_window_tokens(metadata) or _window_tokens(
        metadata, (DETECTED_CONTEXT_WINDOW_KEY,), minimum=1
    )


def profile_context_window_tokens(profile: Any) -> int | None:
    # A provider can have a smaller window than the manual registration minimum.
    if not isinstance(profile, Mapping):
        return None
    return _window_tokens(
        profile,
        ("max_input_tokens", "context_window", "context_window_tokens"),
        minimum=1,
    )


def context_window_tokens(metadata: Mapping[str, Any], profile: Any) -> int | None:
    return registered_context_window_tokens(metadata) or profile_context_window_tokens(
        profile
    )
