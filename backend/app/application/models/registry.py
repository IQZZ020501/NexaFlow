import asyncio
import json
import re
from typing import Any
from urllib.parse import urlparse

from fastapi import HTTPException, status

from app.adapters.llm.credentials import (
    decrypt_credential_secrets,
    encrypt_credential_secrets,
    legacy_credential_config,
)
from app.adapters.llm.providers import PROVIDER_CATALOG
from app.entities.defaults import utc_now
from app.entities.models import RegisteredModel
from app.infra.config.settings import Settings
from app.infra.models.output import configured_output_tokens
from app.infra.security.keyring import application_secret_key
from app.infra.security.secrets import secret_hint
from app.ports.llm import (
    PUBLIC_ENDPOINT_CREDENTIAL,
    SUPPORTED_PROVIDER_TYPES,
    ModelProviderError,
    ModelProviderStatusError,
    ModelProviderTimeoutError,
    test_model_connection,
    validate_member_model_connection,
)
from app.ports.speech import SpeechRejected, test_speech_connection

ACTIVE_STATUS = "active"
DISABLED_STATUS = "disabled"
STATUSES = {ACTIVE_STATUS, DISABLED_STATUS}
PROVIDER_TYPES = SUPPORTED_PROVIDER_TYPES
SPEECH_TYPES = {"STT", "STT_REALTIME"}
MODEL_TYPES = {"LLM", "VISION", "EMBEDDING", "RERANKER", "IMAGE", *SPEECH_TYPES}
RESERVED_MODEL_REQUEST_PARAMS = {
    "anthropic_api_key",
    "anthropic_api_url",
    "anthropic_proxy",
    "api_base",
    "api_key",
    "api_version",
    "async_client",
    "async_client_kwargs",
    "aws_access_key_id",
    "aws_secret_access_key",
    "aws_session_token",
    "azure_deployment",
    "azure_endpoint",
    "base_model_id",
    "base_url",
    "bedrock_api_key",
    "bedrock_client",
    "cache",
    "callbacks",
    "client",
    "client_args",
    "client_kwargs",
    "config",
    "credentials_profile_name",
    "endpoint_url",
    "http_async_client",
    "http_client",
    "http_options",
    "http_socket_options",
    "location",
    "max_retries",
    "messages",
    "metadata",
    "model",
    "model_id",
    "model_name",
    "openai_api_base",
    "openai_api_key",
    "openai_organization",
    "openai_proxy",
    "profile",
    "project",
    "region_name",
    "request_timeout",
    "retries",
    "root_async_client",
    "root_client",
    "stream",
    "stream_options",
    "stream_usage",
    "sync_client_kwargs",
    "tags",
    "timeout",
    "tool_choice",
    "tools",
    "transport",
    "validate_model_on_init",
    "vertexai",
}
MAX_MODEL_REQUEST_PARAM_KEYS = 32
MAX_MODEL_REQUEST_PARAMS_BYTES = 16_384
URL_CREDENTIAL_FIELDS = {"api_base", "azure_endpoint", "endpoint_url"}
DEFAULT_CREDENTIAL_FIELDS = [
    {
        "field": "api_base",
        "label": "API URL",
        "input_type": "TextInput",
        "required": True,
        "default_value": "",
    },
    {
        "field": "api_key",
        "label": "API Key",
        "input_type": "PasswordInput",
        "required": True,
        "default_value": "",
    },
]
MODEL_TYPE_ALIASES = {
    "chat": "LLM",
    "llm": "LLM",
    "vision": "VISION",
    "vlm": "VISION",
    "embedding": "EMBEDDING",
    "embeddings": "EMBEDDING",
    "rerank": "RERANKER",
    "reranker": "RERANKER",
    "image": "IMAGE",
}


async def member_connection_credentials(provider_type, credentials, request_params):
    try:
        async with asyncio.timeout(10):
            await asyncio.to_thread(
                validate_member_model_connection,
                provider_type,
                credentials,
                request_params,
            )
    except TimeoutError as exc:
        raise HTTPException(
            status.HTTP_504_GATEWAY_TIMEOUT, "Model connection test timed out."
        ) from exc
    except ModelProviderError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, str(exc)) from exc
    return {**credentials, PUBLIC_ENDPOINT_CREDENTIAL: "true"}


def provider_catalog_entry(provider: str) -> dict[str, Any]:
    for entry in PROVIDER_CATALOG:
        if entry["provider"] == provider:
            return entry
    raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid model provider.")


def normalize_model_type(model_type: str) -> str:
    value = model_type.strip()
    normalized = MODEL_TYPE_ALIASES.get(value.lower(), value.upper())
    if normalized not in MODEL_TYPES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid model type.")
    return normalized


def validate_provider_type(provider_type: str) -> str:
    if provider_type not in PROVIDER_TYPES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid model provider type.")
    return provider_type


def validate_status(value: str) -> str:
    if value not in STATUSES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid status.")
    return value


def normalize_model_request_params(
    value: dict[str, Any] | None,
    model_type: str,
) -> dict[str, Any]:
    params = dict(value or {})
    if not params:
        return {}
    if model_type not in {"LLM", "VISION", "IMAGE"}:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Extra request parameters are only supported for chat and image models.",
        )
    if len(params) > MAX_MODEL_REQUEST_PARAM_KEYS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Too many model request parameters.",
        )
    invalid = sorted(
        key
        for key in params
        if not key or len(key) > 80 or key in RESERVED_MODEL_REQUEST_PARAMS
    )
    if invalid:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Unsupported model request parameter: {invalid[0]}.",
        )
    try:
        encoded = json.dumps(
            params,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Model request parameters must be valid JSON.",
        ) from exc
    if len(encoded) > MAX_MODEL_REQUEST_PARAMS_BYTES:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Model request parameters are too large.",
        )
    try:
        configured_output_tokens(params)
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            str(exc),
        ) from exc
    return params


def normalize_url_credential(value: str, field: str) -> str:
    api_base = value.rstrip("/")
    if not api_base:
        return ""
    parsed = urlparse(api_base)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.netloc
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or any(ord(character) < 33 or character == "\\" for character in api_base)
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Invalid URL for model credential {field}.",
        )
    return api_base


def normalize_credential_value(value: object, field: str) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Model credential {field} must be a string.",
        )
    normalized = value.strip()
    return (
        normalize_url_credential(normalized, field)
        if field in URL_CREDENTIAL_FIELDS
        else normalized
    )


def is_masked_secret(value: str, hint: str | None) -> bool:
    if not hint:
        return False
    return value == hint or (value.startswith("****") and value.endswith(hint[-4:]))


def provider_model_types(entry: dict[str, Any]) -> list[str]:
    return list(entry["model_types"])


def validate_provider_support(entry: dict[str, Any], model_type: str) -> None:
    if model_type not in provider_model_types(entry):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Model type is not supported by this provider.")


def model_credential_entry(entry: dict[str, Any], model_type: str | None) -> dict[str, Any]:
    if model_type not in SPEECH_TYPES:
        return entry
    validate_provider_support(entry, model_type)
    provider = entry["provider"]
    if provider in {"model_xf_provider", "model_tencent_cloud_provider"}:
        tencent = provider == "model_tencent_cloud_provider"
        return {**entry, "credential_fields": [
            {"field": "app_id", "label": "AppID", "input_type": "TextInput"},
            {"field": "api_key", "label": "SecretId" if tencent else "API Key", "input_type": "PasswordInput"},
            {"field": "api_secret", "label": "SecretKey" if tencent else "API Secret", "input_type": "PasswordInput"},
        ]}
    if provider == "model_volcanic_engine_provider":
        return {**entry, "default_api_base": "https://openspeech.bytedance.com"}
    if provider == "model_wenxin_provider":
        return {**entry, "default_api_base": "https://vop.baidu.com"}
    return entry


def credential_fields(entry: dict[str, Any]) -> list[dict[str, Any]]:
    fields = entry.get("credential_fields")
    if isinstance(fields, list):
        return fields
    return [
        {
            **field,
            "default_value": (
                entry["default_api_base"]
                if field["field"] == "api_base"
                else field["default_value"]
            ),
            "required": (
                entry.get("api_key_required", True)
                if field["field"] == "api_key"
                else field["required"]
            ),
        }
        for field in DEFAULT_CREDENTIAL_FIELDS
    ]


def stored_model_credentials(
    model: RegisteredModel,
    settings: Settings,
) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    config = {
        key: value
        for key, value in (model.credential_config or {}).items()
        if isinstance(key, str) and isinstance(value, str)
    }
    if not config:
        config = legacy_credential_config(model.provider_type, model.api_base)
    secrets = decrypt_credential_secrets(
        model.api_key_ciphertext,
        application_secret_key(settings),
    )
    hints = {
        key: value
        for key, value in (model.credential_secret_hints or {}).items()
        if isinstance(key, str) and isinstance(value, str)
    }
    if not hints and model.api_key_hint:
        hints = {"api_key": model.api_key_hint}
    return config, secrets, hints


def normalize_provider_credentials(
    entry: dict[str, Any],
    submitted: dict[str, Any],
    *,
    current_config: dict[str, str] | None = None,
    current_secrets: dict[str, str] | None = None,
    current_hints: dict[str, str] | None = None,
) -> tuple[dict[str, str], dict[str, str], dict[str, str], set[str]]:
    values = dict(submitted)
    if "base_url" in values and "api_base" not in values:
        values["api_base"] = values.pop("base_url")
    fields = credential_fields(entry)
    allowed_fields = {field["field"] for field in fields}
    unknown_fields = set(values) - allowed_fields
    if unknown_fields:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Unsupported model credential: {min(unknown_fields)}.",
        )

    config = dict(current_config or {})
    secrets = dict(current_secrets or {})
    hints = dict(current_hints or {})
    changed_secrets: set[str] = set()
    for field in fields:
        name = field["field"]
        is_secret = field["input_type"] == "PasswordInput"
        if is_secret:
            if name in values and values[name] is None:
                secrets.pop(name, None)
                hints.pop(name, None)
                changed_secrets.add(name)
            elif name in values:
                value = normalize_credential_value(values[name], name)
                if value and not is_masked_secret(value, hints.get(name)):
                    secrets[name] = value
                    hints[name] = secret_hint(value)
                    changed_secrets.add(name)
            if field.get("required", True) and not secrets.get(name):
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    f"Model credential {name} is required.",
                )
            continue

        if name in values:
            value = normalize_credential_value(values[name], name)
        elif name in config:
            value = config[name]
        else:
            value = normalize_credential_value(field.get("default_value"), name)
        if field.get("required", True) and not value:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                f"Model credential {name} is required.",
            )
        if value:
            config[name] = value
        else:
            config.pop(name, None)

    access_key = secrets.get("aws_access_key_id")
    secret_key = secrets.get("aws_secret_access_key")
    if bool(access_key) != bool(secret_key):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "AWS access key ID and secret access key must be provided together.",
        )
    if secrets.get("aws_session_token") and not access_key:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "AWS session token requires access key credentials.",
        )
    return config, secrets, hints, changed_secrets


def legacy_connection_value(config: dict[str, str]) -> str:
    return next(
        (
            config[field]
            for field in ("api_base", "azure_endpoint", "endpoint_url", "region_name")
            if config.get(field)
        ),
        "",
    )


def primary_secret_hint(hints: dict[str, str]) -> str | None:
    for field in ("api_key", "aws_access_key_id", "aws_secret_access_key"):
        if hints.get(field):
            return hints[field]
    return next(iter(hints.values()), None)


def apply_model_credentials(
    model: RegisteredModel,
    config: dict[str, str],
    secrets: dict[str, str],
    hints: dict[str, str],
    settings: Settings,
    *,
    rewrite_secrets: bool,
) -> None:
    model.credential_config = config
    model.credential_secret_hints = hints
    model.api_base = legacy_connection_value(config)
    model.api_key_hint = primary_secret_hint(hints)
    if rewrite_secrets:
        model.api_key_ciphertext = encrypt_credential_secrets(
            secrets,
            application_secret_key(settings),
        )
        model.api_key_updated_at = utc_now()


def _model_test_error(exc: Exception) -> HTTPException:
    if isinstance(exc, (TimeoutError, ModelProviderTimeoutError)):
        return HTTPException(
            status.HTTP_504_GATEWAY_TIMEOUT, "Model connection test timed out."
        )

    # Never echo a provider body, SDK exception, signed URL or credential. Only
    # send known diagnostics and bounded numeric codes to the caller.
    prefix = "Model test request failed"
    reason = ""
    if isinstance(exc, (ModelProviderStatusError, SpeechRejected)):
        if isinstance(exc, ModelProviderStatusError):
            prefix = f"Model test failed with provider status {exc.status_code}"
            hint = exc.message
        else:
            if re.fullmatch(r"[1-9][0-9]{0,8}", exc.code):
                return HTTPException(
                    status.HTTP_400_BAD_REQUEST,
                    f"Speech provider rejected the request (code {exc.code}).",
                )
            hint = f"{exc.code} {exc.message}"
            reason = "provider rejected the request"
        hint = re.sub(r"[ _.-]+", "", hint[:4096].lower())
        if any(term in hint for term in ("insufficientquota", "insufficientbalance", "arrearage", "quotaexceeded", "余额不足")):
            reason = "insufficient quota"
        elif any(term in hint for term in ("invalidapikey", "incorrectapikey", "invalidkey", "unauthorized", "authfailure")):
            reason = "invalid credentials"
        elif any(term in hint for term in ("modelnotfound", "modeldoesnotexist", "deploymentnotfound", "invalidmodel")):
            reason = "model not found"
        elif any(term in hint for term in ("accessdenied", "permissiondenied", "forbidden", "modelaccessdenied")):
            reason = "access denied"
        elif "ratelimit" in hint or "throttl" in hint:
            reason = "rate limit"
    elif isinstance(exc, ModelProviderError):
        reason = {
            "Unsupported speech model.": "unsupported speech model",
            "Unsupported realtime speech model.": "unsupported speech model",
            "Invalid realtime ASR configuration.": "invalid speech configuration",
            "Model request failed.": "connection failed",
            "Speech service unavailable.": "connection failed",
            "Model response was invalid.": "invalid response",
            "Embedding provider returned no query embedding.": "invalid response",
            "Model response exceeds the size limit.": "response exceeds size limit",
            "Model probe returned too many events.": "response exceeds size limit",
            "Model response uses an unsupported content encoding.": "invalid response",
        }.get(str(exc), "")
    detail = f"{prefix}: {reason}." if reason else f"{prefix}."
    return HTTPException(status.HTTP_400_BAD_REQUEST, detail)


def run_model_test(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    model_type: str,
    request_params: dict[str, Any] | None = None,
    *,
    timeout_seconds: float = 60,
) -> dict[str, bool]:
    # Do not automatically incur a paid image generation on registration.
    if model_type == "IMAGE":
        return {}
    try:
        return test_model_connection(
            provider_type,
            credentials,
            model_name,
            model_type,
            request_params,
            timeout=timeout_seconds,
        )
    except Exception as exc:
        raise _model_test_error(exc) from None


async def test_registered_model(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    model_type: str,
    request_params: dict[str, Any] | None = None,
    *,
    timeout_seconds: float,
    provider: str = "",
) -> dict[str, bool]:
    try:
        async with asyncio.timeout(timeout_seconds):
            if model_type in SPEECH_TYPES:
                await test_speech_connection(
                    provider, model_name, model_type, credentials, timeout=min(timeout_seconds, 60)
                )
                return {}
            return await asyncio.to_thread(
                run_model_test,
                provider_type,
                credentials,
                model_name,
                model_type,
                request_params,
                timeout_seconds=timeout_seconds,
            )
    except (TimeoutError, ModelProviderError) as exc:
        raise _model_test_error(exc) from None
