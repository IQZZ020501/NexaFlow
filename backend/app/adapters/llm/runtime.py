from __future__ import annotations

import base64
import json
import math
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from functools import cached_property
from typing import TYPE_CHECKING, Any, Protocol
from urllib.parse import urlparse

import anthropic
import httpx
import httpx2
from anthropic import AnthropicError
from botocore.config import Config as BotocoreConfig
from botocore.exceptions import BotoCoreError, ClientError
from google.genai import Client as GoogleClient
from google.genai.errors import APIError as GoogleAPIError
from google.genai.types import HttpOptions
from langchain_anthropic import ChatAnthropic
from langchain_aws import BedrockEmbeddings, BedrockRerank, ChatBedrockConverse
from langchain_core.embeddings import Embeddings
from langchain_core.language_models import LanguageModelInput
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.language_models.model_profile import ModelProfile
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessageChunk,
    HumanMessage,
)
from langchain_core.outputs import ChatGenerationChunk, ChatResult
from langchain_deepseek import ChatDeepSeek
from langchain_google_genai import (
    ChatGoogleGenerativeAI,
    GoogleGenerativeAIEmbeddings,
)
from langchain_ollama import ChatOllama, OllamaEmbeddings
from langchain_openai import (
    AzureChatOpenAI,
    AzureOpenAIEmbeddings,
    ChatOpenAI,
    OpenAIEmbeddings,
)
from ollama import RequestError as OllamaRequestError
from ollama import ResponseError as OllamaResponseError
from openai import APIStatusError, OpenAIError
from pydantic import SecretStr

from app.adapters.llm.credentials import (
    decrypt_credential_secrets,
    legacy_credential_config,
)
from app.adapters.llm.network import (
    PUBLIC_ENDPOINT_CREDENTIAL,
    public_async_client,
    public_client,
    public_client_options,
    public_transport,
    shared_public_transport,
)
from app.adapters.llm.providers import PROVIDER_CATALOG
from app.adapters.llm.response_limits import (
    MAX_PROBE_EVENTS,
    MAX_RERANK_BYTES,
    ResponseBudget,
    active_probe,
    model_probe,
)

if TYPE_CHECKING:
    from app.entities.models import RegisteredModel
from app.infra.config.settings import Settings
from app.infra.models.output import (
    normalize_output_parameters,
    profile_context_window_tokens,
)
from app.infra.models.output import output_limit as model_output_limit
from app.infra.observability.errors import log_error
from app.infra.observability.logger import get_logger
from app.infra.security.keyring import application_secret_key
from app.ports.llm import (
    DEFAULT_MODEL_REQUEST_PARAMS,
    MODEL_REQUEST_PARAMS_META_KEY,
    MODEL_TRUNCATED_META_KEY,
    PUBLIC_ENDPOINT_POLICY,
    SUPPORTED_PROVIDER_TYPES,
    ModelProviderError,
    ModelProviderStatusError,
    ModelProviderTimeoutError,
    image_input_override,
    normalize_finish_reason,
)
from app.ports.llm import (
    ModelCompletion as ModelCompletion,
)
from app.ports.llm import (
    ModelToolCall as ModelToolCall,
)

logger = get_logger(__name__)

MODEL_REQUEST_TIMEOUT_SECONDS = 60
STREAM_USAGE_SUPPORTED_META_KEY = "stream_usage_supported"
BAILIAN_PROVIDER = "aliyun_bai_lian_model_provider"
# DeepSeek publishes MMDD releases of these families. Match only a complete ID.
# https://api-docs.deepseek.com/updates/
DEEPSEEK_1M_MODELS = {
    "deepseek-flash",
    "deepseek-v4-flash",
    "deepseek-v4-flash-vision-exp",
    "deepseek-v4.1-flash",
    "deepseek-v4-pro",
}
CATALOG_CONTEXT_WINDOWS = {
    (provider["provider"], item["name"].casefold()): item["context_window_tokens"]
    for provider in PROVIDER_CATALOG
    for item in provider["models"].get("LLM", [])
    if "context_window_tokens" in item
}
CATALOG_BATCH_LIMITS = {
    (provider["provider"], kind, item["name"].casefold()): item["max_batch_size"]
    for provider in PROVIDER_CATALOG
    for kind, models in provider["models"].items()
    for item in models
    if "max_batch_size" in item
}
RUNTIME_PROVIDERS = {
    provider["provider"]
    for provider in PROVIDER_CATALOG
    if provider["integration"]["model_catalog"] == "runtime_discovered"
}
CATALOG_VISION_MODELS = {
    (provider["provider"], item["name"])
    for provider in PROVIDER_CATALOG
    for item in provider["models"].get("VISION", [])
}
VISION_EXTRACTION_PROMPT = (
    "Extract all visible text from this image into Markdown. Preserve reading "
    "order, headings, lists, and tables. Return only the extracted content. "
    "Return an empty response when the image contains no visible text."
)
VISION_TEST_IMAGE = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
PROVIDER_EXCEPTIONS = (
    AnthropicError,
    BotoCoreError,
    ClientError,
    GoogleAPIError,
    OllamaRequestError,
    OllamaResponseError,
    OpenAIError,
)


class Reranker(Protocol):
    def rerank(self, query: str, documents: list[str]) -> list[dict[str, Any]]: ...


def _api_error_detail(exc: APIStatusError) -> str:
    body = exc.body if isinstance(exc.body, str) else json.dumps(exc.body) if exc.body else ""
    return body or exc.message or ""


def _provider_status_code(exc: Exception) -> int | None:
    status_code = getattr(exc, "status_code", None) or getattr(exc, "code", None)
    if isinstance(status_code, int):
        return status_code
    if isinstance(exc, ClientError):
        value = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        return value if isinstance(value, int) else None
    return None


def _provider_retry_after(exc: Exception) -> float | None:
    response = getattr(exc, "response", None)
    headers = getattr(response, "headers", None)
    if isinstance(exc, ClientError):
        headers = exc.response.get("ResponseMetadata", {}).get("HTTPHeaders")
    if not headers:
        return None
    for header, scale in (("retry-after-ms", 0.001), ("retry-after", 1)):
        value = headers.get(header)
        if value is None:
            continue
        try:
            seconds = float(value) * scale
        except (ValueError, TypeError):
            if header != "retry-after":
                continue
            try:
                retry_at = parsedate_to_datetime(value)
                if retry_at.tzinfo is None:
                    retry_at = retry_at.replace(tzinfo=UTC)
                seconds = (retry_at - datetime.now(UTC)).total_seconds()
            except (ValueError, TypeError, OverflowError):
                continue
        if math.isfinite(seconds) and seconds >= 0:
            return seconds
    return None


def _model_provider_error(exc: Exception) -> ModelProviderError:
    # A registration test may receive credentials echoed in an SDK exception.
    if active_probe.get() is None:
        log_error(logger, "LLM provider request failed.", exc)
    current: BaseException | None = exc
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        if isinstance(current, (TimeoutError, ModelProviderTimeoutError)) or type(current).__name__ in {
            "APITimeoutError",
            "ConnectTimeout",
            "ReadTimeout",
            "TimeoutException",
        }:
            return ModelProviderTimeoutError("Model request timed out.")
        current = current.__cause__ or current.__context__
    if isinstance(exc, APIStatusError):
        return ModelProviderStatusError(
            exc.status_code,
            _api_error_detail(exc),
            retry_after=_provider_retry_after(exc),
        )
    status_code = _provider_status_code(exc)
    if status_code is not None:
        return ModelProviderStatusError(
            status_code, retry_after=_provider_retry_after(exc)
        )
    return ModelProviderError("Model request failed.")


def openai_compatible_base(api_base: str) -> str:
    base = api_base.rstrip("/")
    return f"{base}/v1" if urlparse(base).path in {"", "/"} else base


def _bailian_retrieval_root(provider: str, api_base: str) -> str | None:
    if provider != BAILIAN_PROVIDER:
        return None
    # Preserve workspace origins and proxy prefixes. A custom gateway with
    # its own API path keeps the usual OpenAI-compatible routes.
    parsed = urlparse(api_base.rstrip("/"))
    for suffix in (
        "/compatible-mode/v1",
        "/compatible-mode/v1/embeddings",
        "/compatible-api/v1",
        "/compatible-api/v1/reranks",
    ):
        if parsed.path.endswith(suffix):
            return parsed._replace(path=parsed.path.removesuffix(suffix)).geturl()
    if parsed.path in {"", "/v1"} and (parsed.hostname or "").endswith(".aliyuncs.com"):
        return parsed._replace(path="").geturl()
    return None


def _reasoning_content(value: Any) -> str:
    if not isinstance(value, dict):
        return ""
    reasoning = value.get("reasoning_content") or value.get("reasoning")
    return reasoning if isinstance(reasoning, str) else ""


class _ProviderErrorChatMixin(BaseChatModel):
    def _generate(self, *args: Any, **kwargs: Any) -> ChatResult:
        try:
            return _normalized_chat_result(super()._generate(*args, **kwargs))
        except PROVIDER_EXCEPTIONS as exc:
            raise _model_provider_error(exc) from exc

    async def _agenerate(self, *args: Any, **kwargs: Any) -> ChatResult:
        try:
            return _normalized_chat_result(await super()._agenerate(*args, **kwargs))
        except PROVIDER_EXCEPTIONS as exc:
            raise _model_provider_error(exc) from exc

    def _stream(self, *args: Any, **kwargs: Any) -> Iterator[ChatGenerationChunk]:
        try:
            for chunk in super()._stream(*args, **kwargs):
                yield _normalized_generation(chunk)
        except PROVIDER_EXCEPTIONS as exc:
            raise _model_provider_error(exc) from exc

    async def _astream(
        self,
        *args: Any,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        try:
            async for chunk in super()._astream(*args, **kwargs):
                yield _normalized_generation(chunk)
        except PROVIDER_EXCEPTIONS as exc:
            raise _model_provider_error(exc) from exc


class AnthropicChatModel(_ProviderErrorChatMixin, ChatAnthropic):
    public_endpoint_only: bool = False

    @cached_property
    def _client(self):
        if self.public_endpoint_only:
            return anthropic.Client(
                **self._client_params,
                http_client=public_client(self.default_request_timeout or 60, http=httpx2),
            )
        return super()._client

    @cached_property
    def _async_client(self):
        if self.public_endpoint_only:
            return anthropic.AsyncClient(
                **self._client_params,
                http_client=public_async_client(self.default_request_timeout or 60, http=httpx2),
            )
        return super()._async_client


class BedrockChatModel(_ProviderErrorChatMixin, ChatBedrockConverse):
    def _converse_params(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        params = super()._converse_params(*args, **kwargs)
        output_tokens = kwargs.get("maxTokens", self.max_tokens)
        if output_tokens is not None:
            fields = params.get("additionalModelRequestFields") or {}
            reasoning = fields.get("reasoningConfig") or {}
            if reasoning.get("type") == "enabled" and reasoning.get("maxReasoningEffort") == "high":
                # The SDK deliberately drops maxTokens for this mode. Do not
                # silently send an unbounded request after reserving a budget.
                raise ModelProviderError(
                    "The selected Bedrock reasoning mode does not support an output token limit."
                )
            params["inferenceConfig"] = {
                **params.get("inferenceConfig", {}), "maxTokens": output_tokens,
            }
        return params


class AzureChatModel(_ProviderErrorChatMixin, AzureChatOpenAI):
    pass


class _ReasoningContentChatMixin:
    def _get_request_payload(
        self,
        input_: LanguageModelInput,
        *,
        stop: list[str] | None = None,
        **kwargs: Any,
    ) -> dict[str, Any]:
        payload = super()._get_request_payload(input_, stop=stop, **kwargs)
        # Chat Completions extensions are omitted by LangChain's OpenAI
        # serializer. Keep provider-returned reasoning in tool-loop history;
        # Responses API inputs retain their own native representation.
        for message, serialized in zip(
            self._convert_input(input_).to_messages(),
            payload.get("messages", []),
            strict=False,
        ):
            if isinstance(message, AIMessage):
                reasoning = message.additional_kwargs.get("reasoning_content")
                if isinstance(reasoning, str):
                    serialized["reasoning_content"] = reasoning
        return payload


class DeepSeekChatModel(_ReasoningContentChatMixin, _ProviderErrorChatMixin, ChatDeepSeek):
    pass


class GoogleChatModel(_ProviderErrorChatMixin, ChatGoogleGenerativeAI):
    pass


class OllamaChatModel(_ProviderErrorChatMixin, ChatOllama):
    def _chat_params(self, messages, stop=None, **kwargs):
        output_tokens = kwargs.pop("num_predict", None)
        params = super()._chat_params(messages, stop=stop, **kwargs)
        if output_tokens is not None:
            params["options"] = {**params["options"], "num_predict": output_tokens}
        return params


def _normalized_generation(
    generation: Any, provider_metadata: dict[str, Any] | None = None
) -> Any:
    # Do not add a default to unfinished chunks: LangChain concatenates string
    # metadata during aggregation, so only a terminal chunk carries a reason.
    metadata = {
        **(provider_metadata or {}),
        **(generation.generation_info or {}),
        **generation.message.response_metadata,
    }
    reason = normalize_finish_reason(metadata, default=None)
    if reason is not None:
        generation.generation_info = {
            **(generation.generation_info or {}), "finish_reason": reason
        }
        generation.message.response_metadata["finish_reason"] = reason
        if reason == "length":
            # LangChain concatenates repeated string metadata, but this flag
            # survives duplicate terminal/usage chunks without ambiguity.
            generation.message.response_metadata[MODEL_TRUNCATED_META_KEY] = True
    return generation


def _normalized_chat_result(result: ChatResult) -> ChatResult:
    for generation in result.generations:
        _normalized_generation(generation, result.llm_output)
    return result


class OpenAICompatibleChatModel(
    _ReasoningContentChatMixin, _ProviderErrorChatMixin, ChatOpenAI
):
    def _create_chat_result(
        self,
        response: dict[str, Any] | Any,
        generation_info: dict[str, Any] | None = None,
    ) -> ChatResult:
        result = super()._create_chat_result(response, generation_info)
        payload = (
            response
            if isinstance(response, dict)
            else response.model_dump(
                exclude={"choices": {"__all__": {"message": {"parsed"}}}},
                warnings=False,
            )
        )
        for choice, generation in zip(
            payload.get("choices") or [],
            result.generations,
            strict=False,
        ):
            reasoning = _reasoning_content(choice.get("message"))
            if reasoning and isinstance(generation.message, AIMessage):
                generation.message.additional_kwargs["reasoning_content"] = reasoning
        return result

    def _convert_chunk_to_generation_chunk(
        self,
        chunk: dict[str, Any],
        default_chunk_class: type[BaseMessageChunk],
        base_generation_info: dict[str, Any] | None,
    ) -> ChatGenerationChunk | None:
        generation = super()._convert_chunk_to_generation_chunk(
            chunk,
            default_chunk_class,
            base_generation_info,
        )
        choices = chunk.get("choices") or (chunk.get("chunk") or {}).get("choices") or []
        reasoning = _reasoning_content(choices[0].get("delta")) if choices else ""
        if (
            generation is not None
            and reasoning
            and isinstance(generation.message, AIMessageChunk)
        ):
            generation.message.additional_kwargs["reasoning_content"] = reasoning
        return generation

class CheckedEmbeddings(Embeddings):
    def __init__(self, delegate: Embeddings) -> None:
        self._delegate = delegate

    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        try:
            embeddings = self._delegate.embed_documents(texts)
        except PROVIDER_EXCEPTIONS as exc:
            raise _model_provider_error(exc) from exc
        if len(embeddings) != len(texts):
            raise ModelProviderError(
                "Embedding response count did not match input count."
            )
        return embeddings

    def embed_query(self, text: str) -> list[float]:
        try:
            embedding = self._delegate.embed_query(text)
        except PROVIDER_EXCEPTIONS as exc:
            raise _model_provider_error(exc) from exc
        if not embedding:
            raise ModelProviderError("Embedding provider returned no query embedding.")
        return embedding


class OpenAICompatibleEmbeddings(CheckedEmbeddings):
    def __init__(
        self,
        api_base: str,
        api_key: str,
        model_name: str,
        timeout: float = MODEL_REQUEST_TIMEOUT_SECONDS,
        *,
        client_options: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(
            OpenAIEmbeddings(
                **(client_options or {}),
                model=model_name,
                api_key=api_key,
                base_url=openai_compatible_base(api_base),
                timeout=timeout,
                max_retries=0,
                check_embedding_ctx_length=False,
            )
        )


class OpenAICompatibleReranker:
    def __init__(
        self,
        api_base: str,
        api_key: str,
        model_name: str,
        timeout: float = MODEL_REQUEST_TIMEOUT_SECONDS,
        *,
        provider: str = "",
    ) -> None:
        root = _bailian_retrieval_root(provider, api_base)
        if root:
            self.api_base = f"{root}/compatible-api/v1"
            self.url = f"{self.api_base}/reranks"
        else:
            self.api_base = openai_compatible_base(api_base)
            self.url = f"{self.api_base}/rerank"
        self.max_documents = CATALOG_BATCH_LIMITS.get(
            (provider, "RERANKER", model_name.casefold())
        )
        self.api_key = api_key
        self.model_name = model_name
        self.timeout = timeout
        self.public_endpoint_only = False

    def rerank(self, query: str, documents: list[str]) -> list[dict[str, Any]]:
        # A single ranking must compare the entire candidate set.
        if self.max_documents is not None and len(documents) > self.max_documents:
            raise ModelProviderError(
                f"Reranker accepts at most {self.max_documents} documents per request."
            )
        payload = {"model": self.model_name, "query": query, "documents": documents}
        budget = active_probe.get() or ResponseBudget(MAX_RERANK_BYTES, self.timeout)
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "Accept-Encoding": "identity",
        }
        try:
            client_factory = (
                (lambda: public_client(self.timeout, budget=budget))
                if self.public_endpoint_only
                else (
                    lambda: httpx.Client(
                        event_hooks=budget.hooks(),
                        trust_env=False,
                        follow_redirects=False,
                        timeout=self.timeout,
                    )
                )
            )
            with client_factory() as client, client.stream(
                "POST", self.url, json=payload, headers=headers
            ) as response:
                if not 200 <= response.status_code < 300:
                    detail = response.read()[:4096].decode("utf-8", "replace") if active_probe.get() else ""
                    raise ModelProviderStatusError(response.status_code, detail)
                body = response.read()
        except (OSError, TimeoutError, httpx.HTTPError) as exc:
            raise _model_provider_error(exc) from exc
        try:
            data = json.loads(body)
        except ValueError as exc:
            raise ModelProviderError("Model response was invalid.") from exc
        if not isinstance(data, dict) or not isinstance(data.get("results", []), list):
            raise ModelProviderError("Model response was invalid.")
        return data.get("results", [])


class BedrockModelReranker:
    def __init__(self, delegate: BedrockRerank) -> None:
        self._delegate = delegate

    def rerank(self, query: str, documents: list[str]) -> list[dict[str, Any]]:
        if not documents:
            return []
        try:
            return self._delegate.rerank(documents, query, top_n=len(documents))
        except PROVIDER_EXCEPTIONS as exc:
            raise _model_provider_error(exc) from exc


def _required(credentials: dict[str, str], field: str) -> str:
    value = credentials.get(field, "").strip()
    if not value:
        raise ModelProviderError(f"Model credential {field} is missing.")
    return value


def _optional(credentials: dict[str, str], field: str) -> str | None:
    value = credentials.get(field, "").strip()
    return value or None


def _secret(value: str | None) -> SecretStr | None:
    return SecretStr(value) if value else None


def _openai_api_key(credentials: dict[str, str]) -> str:
    return _optional(credentials, "api_key") or "not-required"


def _bedrock_config(timeout: float) -> BotocoreConfig:
    return BotocoreConfig(
        connect_timeout=timeout,
        read_timeout=timeout,
        retries={"max_attempts": 0},
    )


def _bedrock_credentials(
    credentials: dict[str, str],
    timeout: float = MODEL_REQUEST_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    access_key = _optional(credentials, "aws_access_key_id")
    secret_key = _optional(credentials, "aws_secret_access_key")
    if bool(access_key) != bool(secret_key):
        raise ModelProviderError(
            "AWS access key ID and secret access key must be provided together."
        )
    return {
        "region_name": _required(credentials, "region_name"),
        "aws_access_key_id": _secret(access_key),
        "aws_secret_access_key": _secret(secret_key),
        "aws_session_token": _secret(_optional(credentials, "aws_session_token")),
        "config": _bedrock_config(timeout).merge(
            BotocoreConfig(ignore_configured_endpoint_urls=True)
        )
        if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true"
        else _bedrock_config(timeout),
    }


def _bedrock_model_arn(model_name: str, region_name: str) -> str:
    if model_name.startswith("arn:"):
        return model_name
    partition = (
        "aws-cn"
        if region_name.startswith("cn-")
        else "aws-us-gov"
        if region_name.startswith("us-gov-")
        else "aws"
    )
    return f"arn:{partition}:bedrock:{region_name}::foundation-model/{model_name}"


def _public_google_client(credentials, timeout):
    if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) != "true":
        return None
    return GoogleClient(
        vertexai=False,
        api_key=_required(credentials, "api_key"),
        http_options=HttpOptions(
            base_url=_optional(credentials, "api_base"),
            api_version=_optional(credentials, "api_version"),
            timeout=int(timeout * 1000),
            httpx_client=public_client(timeout),
            httpx_async_client=public_async_client(timeout),
        ),
    )


def _ollama_public_options(credentials):
    if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) != "true":
        return {}
    probe = active_probe.get()
    transport = public_transport() if probe else shared_public_transport()
    if probe:
        probe.resources.callback(transport.close)
    return {
        "sync_client_kwargs": {
            "event_hooks": probe.hooks() if probe else None,
            "transport": transport,
            "trust_env": False,
            "follow_redirects": False,
        },
        "async_client_kwargs": {
            "transport": shared_public_transport(asynchronous=True),
            "trust_env": False,
            "follow_redirects": False,
        },
    }


def build_chat_model(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    *,
    stream_usage: bool = False,
    timeout: float = MODEL_REQUEST_TIMEOUT_SECONDS,
    request_params: dict[str, Any] | None = None,
) -> BaseChatModel:
    try:
        request_params = normalize_output_parameters(
            provider_type, request_params or {}
        )
    except ValueError as exc:
        raise ModelProviderError(str(exc)) from exc
    if provider_type == "openai_compatible":
        return OpenAICompatibleChatModel(
            **public_client_options(credentials, timeout),
            model=model_name,
            api_key=_openai_api_key(credentials),
            base_url=openai_compatible_base(_required(credentials, "api_base")),
            stream_usage=stream_usage,
            timeout=timeout,
            max_retries=0,
            **request_params,
        )
    if provider_type == "anthropic":
        return AnthropicChatModel(
            public_endpoint_only=credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true",
            model_name=model_name,
            api_key=_required(credentials, "api_key"),
            base_url=_optional(credentials, "api_base"),
            timeout=timeout,
            max_retries=0,
            **request_params,
        )
    if provider_type == "bedrock":
        return BedrockChatModel(
            model=model_name,
            base_url=_optional(credentials, "endpoint_url"),
            timeout=timeout,
            max_retries=0,
            **_bedrock_credentials(credentials, timeout),
            **request_params,
        )
    if provider_type == "azure_openai":
        return AzureChatModel(
            **public_client_options(credentials, timeout),
            model=model_name,
            azure_deployment=model_name,
            azure_endpoint=_required(credentials, "azure_endpoint"),
            api_version=_required(credentials, "api_version"),
            api_key=_required(credentials, "api_key"),
            timeout=timeout,
            max_retries=0,
            **request_params,
        )
    if provider_type == "deepseek":
        return DeepSeekChatModel(
            **public_client_options(credentials, timeout),
            model=model_name,
            api_key=_required(credentials, "api_key"),
            base_url=openai_compatible_base(_required(credentials, "api_base")),
            timeout=timeout,
            max_retries=0,
            **request_params,
        )
    if provider_type == "google_genai":
        chat_model = GoogleChatModel(
            vertexai=False,
            model=model_name,
            api_key=_required(credentials, "api_key"),
            base_url=_optional(credentials, "api_base"),
            api_version=_optional(credentials, "api_version"),
            request_timeout=timeout,
            retries=0,
            **request_params,
        )
        if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true":
            chat_model.client.close()
            chat_model.client = _public_google_client(credentials, timeout)
        return chat_model
    if provider_type == "ollama":
        return OllamaChatModel(
            model=model_name,
            base_url=_required(credentials, "api_base"),
            client_kwargs={"timeout": timeout},
            **_ollama_public_options(credentials),
            **request_params,
        )
    raise ModelProviderError("Model provider type is not supported.")


def build_embeddings(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    *,
    timeout: float = MODEL_REQUEST_TIMEOUT_SECONDS,
    provider: str = "",
) -> Embeddings:
    if provider_type == "openai_compatible":
        base = _required(credentials, "api_base")
        root = _bailian_retrieval_root(provider, base)
        if root:
            base = f"{root}/compatible-mode/v1"
        options = public_client_options(credentials, timeout)
        batch_size = CATALOG_BATCH_LIMITS.get(
            (provider, "EMBEDDING", model_name.casefold())
        )
        if batch_size is not None:
            options["chunk_size"] = batch_size
        return OpenAICompatibleEmbeddings(
            base,
            _openai_api_key(credentials),
            model_name,
            timeout,
            client_options=options,
        )
    if provider_type == "bedrock":
        return CheckedEmbeddings(
            BedrockEmbeddings(
                model_id=model_name,
                endpoint_url=_optional(credentials, "endpoint_url"),
                **_bedrock_credentials(credentials, timeout),
            )
        )
    if provider_type == "azure_openai":
        return CheckedEmbeddings(
            AzureOpenAIEmbeddings(
                **public_client_options(credentials, timeout),
                model=model_name,
                azure_deployment=model_name,
                azure_endpoint=_required(credentials, "azure_endpoint"),
                api_version=_required(credentials, "api_version"),
                api_key=_required(credentials, "api_key"),
                timeout=timeout,
                max_retries=0,
                check_embedding_ctx_length=False,
            )
        )
    if provider_type == "google_genai":
        embedding = CheckedEmbeddings(
            GoogleGenerativeAIEmbeddings(
                vertexai=False,
                model=model_name,
                api_key=_required(credentials, "api_key"),
                base_url=_optional(credentials, "api_base"),
                api_version=_optional(credentials, "api_version"),
                request_options={"timeout": timeout},
            )
        )
        if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true":
            embedding._delegate.client.close()
            embedding._delegate.client = _public_google_client(credentials, timeout)
        return embedding
    if provider_type == "ollama":
        return CheckedEmbeddings(
            OllamaEmbeddings(
                model=model_name,
                base_url=_required(credentials, "api_base"),
                client_kwargs={"timeout": timeout},
                **_ollama_public_options(credentials),
            )
        )
    raise ModelProviderError("Embedding provider type is not supported.")


def build_reranker(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    *,
    timeout: float = MODEL_REQUEST_TIMEOUT_SECONDS,
    provider: str = "",
) -> Reranker:
    if provider_type == "openai_compatible":
        reranker = OpenAICompatibleReranker(
            _required(credentials, "api_base"),
            _openai_api_key(credentials),
            model_name,
            timeout,
            provider=provider,
        )
        reranker.public_endpoint_only = (
            credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true"
        )
        return reranker
    if provider_type == "bedrock":
        bedrock_credentials = _bedrock_credentials(credentials, timeout)
        region_name = bedrock_credentials["region_name"]
        return BedrockModelReranker(
            BedrockRerank(
                model_arn=_bedrock_model_arn(model_name, region_name),
                base_url=_optional(credentials, "endpoint_url"),
                **bedrock_credentials,
            )
        )
    raise ModelProviderError("Reranker provider type is not supported.")


def _registered_model_credentials(
    model: RegisteredModel,
    settings: Settings,
    expected_model_type: str,
) -> dict[str, str]:
    if model.status != "active":
        raise ModelProviderError("Model is disabled.")
    if model.provider_type not in SUPPORTED_PROVIDER_TYPES:
        raise ModelProviderError("Model provider type is not supported.")
    if model.model_type != expected_model_type:
        raise ModelProviderError("Model capability does not match its registered type.")
    config = {
        key: value
        for key, value in (model.credential_config or {}).items()
        if isinstance(key, str) and isinstance(value, str)
    }
    if not config:
        config = legacy_credential_config(model.provider_type, model.api_base)
    try:
        secrets = decrypt_credential_secrets(
            model.api_key_ciphertext,
            application_secret_key(settings),
        )
    except (ValueError, json.JSONDecodeError) as exc:
        raise ModelProviderError("Stored model credentials are invalid.") from exc
    credentials = {**config, **secrets}
    if (model.meta or {}).get(PUBLIC_ENDPOINT_POLICY) is True:
        credentials[PUBLIC_ENDPOINT_CREDENTIAL] = "true"
    return credentials


def _build_registered_chat_model(
    model: RegisteredModel,
    settings: Settings,
    expected_model_type: str,
    *,
    timeout: float | None = None,
) -> BaseChatModel:
    request_params = (model.meta or {}).get(
        MODEL_REQUEST_PARAMS_META_KEY,
        DEFAULT_MODEL_REQUEST_PARAMS,
    )
    return build_chat_model(
        model.provider_type,
        _registered_model_credentials(model, settings, expected_model_type),
        model.model_name,
        stream_usage=(model.meta or {}).get(STREAM_USAGE_SUPPORTED_META_KEY) is True,
        timeout=(
            settings.model_request_timeout_seconds if timeout is None else timeout
        ),
        request_params=request_params if isinstance(request_params, dict) else {},
    )


def _provider_context_window(model: RegisteredModel, chat: BaseChatModel) -> int | None:
    if model.provider_type == "ollama":
        num_ctx = getattr(chat, "num_ctx", None)
        return num_ctx if type(num_ctx) is int and num_ctx > 0 else None
    # Local runtimes can serve the same model with different context limits.
    if model.provider in RUNTIME_PROVIDERS:
        return None
    name = model.model_name.casefold()
    catalog_limit = CATALOG_CONTEXT_WINDOWS.get((model.provider, name))
    if catalog_limit is not None or model.provider_type not in {
        "deepseek", "openai_compatible"
    }:
        return catalog_limit
    prefix, _, suffix = name.partition("/")
    if prefix in {"deepseek", "deepseek-ai"}:
        name = suffix
    if name in DEEPSEEK_1M_MODELS:
        return 1_048_576
    family, _, release = name.rpartition("-")
    if (
        family in DEEPSEEK_1M_MODELS
        and len(release) == 4
        and release.isascii()
        and release.isdigit()
    ):
        try:
            # A leap year also accepts a February 29 release.
            datetime(2000, int(release[:2]), int(release[2:]))
        except ValueError:
            return None
        return 1_048_576
    return None


def build_registered_chat_model(
    model: RegisteredModel,
    settings: Settings,
    *,
    timeout: float | None = None,
) -> BaseChatModel:
    from app.infra.config.admission import admission_limits
    from app.infra.models.metering import MeteredChatModel

    chat = _build_registered_chat_model(model, settings, "LLM", timeout=timeout)
    # LangChain times parsed chunks separately from the HTTP read timeout.
    if (
        timeout is not None
        and isinstance(
            chat, (OpenAICompatibleChatModel, DeepSeekChatModel, AzureChatModel)
        )
        and chat.stream_chunk_timeout is not None
        and chat.stream_chunk_timeout < timeout
    ):
        chat.stream_chunk_timeout = timeout
    profile: ModelProfile = chat.profile.copy() if chat.profile else {}
    image_inputs = image_input_override(model)
    if (
        image_inputs is None
        and profile.get("image_inputs") is None
        and (model.provider, model.model_name) in CATALOG_VISION_MODELS
    ):
        image_inputs = True
    if image_inputs is not None:
        profile["image_inputs"] = image_inputs
    if profile_context_window_tokens(profile) is None:
        window = _provider_context_window(model, chat)
        if window is not None:
            profile["max_input_tokens"] = window
    if profile:
        chat.profile = profile
    return MeteredChatModel(chat, model, admission=admission_limits(settings))


def build_registered_vision_model(
    model: RegisteredModel,
    settings: Settings,
) -> BaseChatModel:
    return _build_registered_chat_model(model, settings, "VISION")


def vision_message(prompt: str, media_type: str, image_bytes: bytes) -> HumanMessage:
    encoded = base64.b64encode(image_bytes).decode("ascii")
    return HumanMessage(
        content=[
            {"type": "text", "text": prompt},
            {
                "type": "image_url",
                "image_url": {"url": f"data:{media_type};base64,{encoded}"},
            },
        ]
    )


def extract_registered_image_text(
    model: RegisteredModel,
    settings: Settings,
    media_type: str,
    image_bytes: bytes,
) -> str:
    response = build_registered_vision_model(model, settings).invoke(
        [vision_message(VISION_EXTRACTION_PROMPT, media_type, image_bytes)]
    )
    text = response.text.strip()
    if not text:
        raise ModelProviderError("Vision model returned no extractable text.")
    return text


def build_registered_embeddings(
    model: RegisteredModel,
    settings: Settings,
) -> Embeddings:
    return build_embeddings(
        model.provider_type,
        _registered_model_credentials(model, settings, "EMBEDDING"),
        model.model_name,
        timeout=settings.model_request_timeout_seconds,
        provider=model.provider,
    )


def build_registered_reranker(
    model: RegisteredModel,
    settings: Settings,
) -> Reranker:
    return build_reranker(
        model.provider_type,
        _registered_model_credentials(model, settings, "RERANKER"),
        model.model_name,
        timeout=settings.model_request_timeout_seconds,
        provider=model.provider,
    )


def test_model_connection(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    model_type: str,
    request_params: dict[str, Any] | None = None,
    *,
    timeout: float = MODEL_REQUEST_TIMEOUT_SECONDS,
    provider: str = "",
) -> dict[str, bool]:
    with model_probe(timeout) as budget:
        return _test_model_connection(
            provider_type,
            credentials,
            model_name,
            model_type,
            request_params,
            budget,
            provider=provider,
        )


def _test_model_connection(
    provider_type: str,
    credentials: dict[str, str],
    model_name: str,
    model_type: str,
    request_params: dict[str, Any] | None,
    budget: ResponseBudget,
    *,
    provider: str,
) -> dict[str, bool]:
    if model_type in {"LLM", "VISION"}:
        output_limit = model_output_limit(provider_type, {}, default=1)

        def chat(*, stream_usage: bool = False) -> Any:
            return build_chat_model(
                provider_type,
                credentials,
                model_name,
                stream_usage=stream_usage,
                timeout=budget.remaining_time(),
                request_params=request_params,
            )

        if model_type == "VISION":
            chat().invoke(
                [vision_message("Return OK.", "image/png", VISION_TEST_IMAGE)],
                **output_limit,
            )
            return {STREAM_USAGE_SUPPORTED_META_KEY: False}

        if provider_type == "openai_compatible":
            def probe_stream(with_usage: bool) -> bool:
                stream = chat(stream_usage=with_usage).stream(
                    [("human", "Hello")], **output_limit
                )
                has_usage = False
                received = False
                try:
                    for index, chunk in enumerate(stream):
                        budget.remaining_time()
                        if index >= MAX_PROBE_EVENTS:
                            raise ModelProviderError("Model probe returned too many events.")
                        received = True
                        has_usage |= chunk.usage_metadata is not None
                finally:
                    close = getattr(stream, "close", None)
                    if close:
                        close()
                if not received:
                    raise ModelProviderError("Model response was invalid.")
                return has_usage

            try:
                supported = probe_stream(True)
            except ModelProviderStatusError as exc:
                if exc.status_code not in {400, 422}:
                    raise
                probe_stream(False)
                supported = False
            return {STREAM_USAGE_SUPPORTED_META_KEY: supported}
        chat().invoke(
            [("human", "Hello")],
            **output_limit,
        )
    elif model_type == "EMBEDDING":
        build_embeddings(
            provider_type,
            credentials,
            model_name,
            timeout=budget.remaining_time(),
            provider=provider,
        ).embed_query("Hello")
    elif model_type == "RERANKER":
        results = build_reranker(
            provider_type,
            credentials,
            model_name,
            timeout=budget.remaining_time(),
            provider=provider,
        ).rerank("Hello", ["Hello"])
        if not results or not isinstance(results[0], dict) or results[0].get("index") != 0:
            raise ModelProviderError("Model response was invalid.")
    else:
        raise ModelProviderError("Model type is not supported.")
    return {STREAM_USAGE_SUPPORTED_META_KEY: False}
