"""Pure unit tests for the models feature (moved from the former tests/unit.py).

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.models.unit
"""
import tests.support  # noqa: F401  (sets required env before app imports)

"""Pure unit tests for business services.

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.unit
"""

import asyncio
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.application.models.registry import (
    is_masked_secret,
    normalize_model_type,
    normalize_provider_credentials,
    normalize_url_credential,
    provider_catalog_entry,
    validate_status,
)


def expect_http_error(callback, status_code: int) -> None:
    try:
        callback()
    except HTTPException as exc:
        assert exc.status_code == status_code, exc.status_code
        return
    raise AssertionError("expected HTTPException")

def payload_with(**fields):
    return SimpleNamespace(model_dump=lambda: fields)

def test_model_type_normalization() -> None:
    assert normalize_model_type("llm") == "LLM"
    assert normalize_model_type("vision") == "VISION"
    assert normalize_model_type("image") == "IMAGE"
    assert normalize_model_type(" embeddings ") == "EMBEDDING"
    assert normalize_model_type("rerank") == "RERANKER"
    expect_http_error(lambda: normalize_model_type("audio"), 422)


def test_siliconflow_embedding_catalog_includes_existing_bge_model() -> None:
    from app.application.models.service import list_base_models

    models = list_base_models("model_siliconflow_provider", "EMBEDDING")
    assert "BAAI/bge-m3" in {model.name for model in models}


def test_registered_model_connection_test_has_a_hard_deadline() -> None:
    from app.application.models.registry import test_registered_model

    def slow_model_test(*_args, **_kwargs):
        time.sleep(0.03)
        return {}

    with patch(
        "app.application.models.registry.run_model_test",
        side_effect=slow_model_test,
    ):
        try:
            asyncio.run(
                test_registered_model(
                    "openai_compatible",
                    {},
                    "slow-model",
                    "LLM",
                    timeout_seconds=0.001,
                )
            )
        except HTTPException as exc:
            assert exc.status_code == 504
            assert exc.detail == "Model connection test timed out."
        else:
            raise AssertionError("Slow model test did not time out.")


def test_image_model_registration_skips_paid_connection_tests() -> None:
    from app.application.models.registry import run_model_test

    assert run_model_test("openai_compatible", {}, "gpt-image-1", "IMAGE") == {}


def test_optional_window_lookup_respects_the_connection_deadline() -> None:
    from app.application.models import registry

    async def stalled(*args):
        await asyncio.sleep(10)

    result = {"stream_usage_supported": True}
    with (
        patch.object(registry, "run_model_test", return_value=result),
        patch.object(registry, "discover_context_window", side_effect=stalled) as lookup,
    ):
        assert asyncio.run(
            registry.test_registered_model(
                "openai_compatible", {}, "unknown", "LLM", timeout_seconds=0.1
            )
        ) == result
        assert asyncio.run(
            registry.test_registered_model(
                "ollama", {}, "local", "LLM", {"num_ctx": 8192}, timeout_seconds=1
            )
        ) == result
        lookup.assert_awaited_once_with("openai_compatible", {}, "unknown")


def test_model_probe_error_keeps_safe_provider_detail() -> None:
    from app.application.models.registry import run_model_test
    from app.ports.llm import ModelProviderStatusError

    for failure, expected in (
        (ModelProviderStatusError(401, "invalid api_key=secret-value"),
         "Model test failed with provider status 401: invalid credentials."),
        (ModelProviderStatusError(503, "https://internal/?signature=secret-value"),
         "Model test failed with provider status 503."),
        (RuntimeError("secret-value"), "Model test request failed."),
    ):
        with patch("app.application.models.registry.test_model_connection", side_effect=failure):
            try:
                run_model_test("openai_compatible", {}, "model", "LLM")
            except HTTPException as exc:
                assert exc.detail == expected, exc.detail
            else:
                raise AssertionError("Expected model probe failure")


def test_status_validation() -> None:
    assert validate_status("active") == "active"
    expect_http_error(lambda: validate_status("paused"), 422)

def test_url_credential_validation() -> None:
    assert (
        normalize_url_credential("https://api.example.com/", "api_base")
        == "https://api.example.com"
    )
    expect_http_error(
        lambda: normalize_url_credential("file:///tmp/x", "api_base"),
        422,
    )

def test_masked_secret_detection() -> None:
    assert is_masked_secret("****abcd", "abcd")
    assert not is_masked_secret("real-secret", "abcd")

def test_provider_credentials_aws_pairing_rule() -> None:
    entry = {
        "credential_fields": [
            {"field": "aws_access_key_id", "input_type": "PasswordInput", "required": False},
            {"field": "aws_secret_access_key", "input_type": "PasswordInput", "required": False},
            {"field": "aws_session_token", "input_type": "PasswordInput", "required": False},
        ]
    }
    expect_http_error(
        lambda: normalize_provider_credentials(
            entry,
            {"aws_access_key_id": "AKIA123"},
        ),
        422,
    )
    expect_http_error(
        lambda: normalize_provider_credentials(
            entry,
            {"aws_session_token": "token"},
        ),
        422,
    )
    _config, secrets, _hints, changed = normalize_provider_credentials(
        entry,
        {"aws_access_key_id": "AKIA123", "aws_secret_access_key": "secret"},
    )
    assert changed == {"aws_access_key_id", "aws_secret_access_key"}
    assert secrets["aws_access_key_id"] == "AKIA123"

def test_run_knowledge_model_test_uses_injected_providers() -> None:
    from app.domain.knowledge.service import run_knowledge_model_test
    from app.schemas.knowledge import KnowledgeModelTestRequest

    embedding_model = SimpleNamespace(id="emb-1")
    reranker_model = SimpleNamespace(id="rerank-1")
    calls = {"embed": 0, "rerank": 0}

    class FakeEmbeddings:
        def embed_query(self, text: str) -> list[float]:
            assert text == "query"
            calls["embed"] += 1
            return [1.0, 2.0, 3.0]

    class FakeReranker:
        def rerank(self, query: str, documents: list[str]) -> list[dict]:
            assert query == "query"
            assert documents == ["doc"]
            calls["rerank"] += 1
            return [{"index": 0, "relevance_score": 0.9}]

    from app.domain.knowledge.bases import service as knowledge_kb

    original_embeddings = knowledge_kb.build_embeddings
    original_reranker = knowledge_kb.build_reranker
    knowledge_kb.build_embeddings = lambda _settings, _model: FakeEmbeddings()
    knowledge_kb.build_reranker = lambda _settings, _model: FakeReranker()
    try:
        response = run_knowledge_model_test(
            embedding_model,
            reranker_model,
            KnowledgeModelTestRequest(query="query", documents=["doc"]),
            settings=object(),
        )
        assert response.embedding_dimensions == 3
        assert response.reranker_results == 1
        assert calls == {"embed": 1, "rerank": 1}

        # without a reranker the rerank port is never touched
        no_rerank = run_knowledge_model_test(
            embedding_model,
            None,
            KnowledgeModelTestRequest(query="query", documents=["doc"]),
            settings=object(),
        )
        assert no_rerank.reranker_model_id is None
        assert calls["rerank"] == 1
    finally:
        knowledge_kb.build_embeddings = original_embeddings
        knowledge_kb.build_reranker = original_reranker


def test_chat_adapters_normalize_sync_async_and_stream_finish_reasons() -> None:
    from enum import Enum

    from langchain_core.messages import AIMessage, AIMessageChunk
    from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult

    from app.adapters.llm import runtime
    from app.ports.llm import MODEL_TRUNCATED_META_KEY, normalize_finish_reason

    class GeminiReason(Enum):
        MAX_TOKENS = "MAX_TOKENS"

    assert normalize_finish_reason({"finish_reason": GeminiReason.MAX_TOKENS}) == "length"
    assert normalize_finish_reason({"finish_reason": "stop", "stop_reason": "max_tokens"}) == "length"
    for native in ("stop", "end_turn", "STOP", "stop_sequence"):
        assert normalize_finish_reason({"stop_reason": native}) == "stop"
    for native in ("tool_use", "function_call", "tool_calls"):
        assert normalize_finish_reason({"stop_reason": native}) == "tool_calls"
    assert normalize_finish_reason({}, default=None) is None

    providers = (
        (runtime.AnthropicChatModel, runtime.ChatAnthropic, {"stop_reason": "max_tokens"}),
        (runtime.BedrockChatModel, runtime.ChatBedrockConverse, {"stopReason": "max_tokens"}),
        (runtime.GoogleChatModel, runtime.ChatGoogleGenerativeAI, {"finish_reason": "MAX_TOKENS"}),
        (runtime.OllamaChatModel, runtime.ChatOllama, {"done_reason": "length"}),
        (runtime.OpenAICompatibleChatModel, runtime.ChatOpenAI, {"finish_reason": "length"}),
        (runtime.AzureChatModel, runtime.AzureChatOpenAI, {"finish_reason": "length"}),
        (runtime.DeepSeekChatModel, runtime.ChatDeepSeek, {"finish_reason": "length"}),
    )
    for adapter_type, parent, metadata in providers:
        model = adapter_type.model_construct(model="test")

        def result(*_args, **_kwargs):
            # Anthropic returns stop_reason in llm_output, Bedrock on the
            # message, and OpenAI/Gemini in generation_info.
            return ChatResult(
                generations=[ChatGeneration(
                    message=AIMessage(
                        content="Partial",
                        response_metadata=metadata.copy() if parent is runtime.ChatBedrockConverse else {},
                    ),
                    generation_info=None if parent in (runtime.ChatAnthropic, runtime.ChatBedrockConverse) else metadata.copy(),
                )],
                llm_output=metadata.copy() if parent is runtime.ChatAnthropic else None,
            )

        def stream(*_args, **_kwargs):
            yield ChatGenerationChunk(message=AIMessageChunk(content="Partial"))
            yield ChatGenerationChunk(
                message=AIMessageChunk(content="", response_metadata=metadata.copy())
            )
            yield ChatGenerationChunk(
                message=AIMessageChunk(content="", response_metadata=metadata.copy())
            )
            yield ChatGenerationChunk(message=AIMessageChunk(content=""))

        async def astream(*args, **kwargs):
            for chunk in stream(*args, **kwargs):
                yield chunk

        async def check_async():
            response = await model._agenerate([])
            assert response.generations[0].generation_info["finish_reason"] == "length"
            return [chunk async for chunk in model._astream([])]

        with (
            patch.object(parent, "_generate", side_effect=result),
            patch.object(parent, "_agenerate", AsyncMock(side_effect=result)),
            patch.object(parent, "_stream", stream),
            patch.object(parent, "_astream", astream),
        ):
            generated = model._generate([]).generations[0]
            assert generated.generation_info["finish_reason"] == "length"
            assert generated.message.response_metadata["finish_reason"] == "length"
            for chunks in (list(model._stream([])), asyncio.run(check_async())):
                assert "finish_reason" not in chunks[0].message.response_metadata
                assert chunks[1].message.response_metadata["finish_reason"] == "length"
                aggregate = chunks[0]
                for chunk in chunks[1:]:
                    aggregate += chunk
                assert aggregate.message.response_metadata[MODEL_TRUNCATED_META_KEY] is True
                assert normalize_finish_reason(aggregate.message.response_metadata) == "length"


def test_reasoning_content_round_trips_in_chat_history() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

    from app.adapters.llm.runtime import build_chat_model

    for provider in ("openai_compatible", "deepseek"):
        model = build_chat_model(
            provider,
            {"api_base": "https://example.invalid/v1", "api_key": "test"},
            "reasoning-model",
        )
        for reasoning in ("Inspect the tool result first.", ""):
            assistant = AIMessage(
                content="",
                additional_kwargs={"reasoning_content": reasoning},
                tool_calls=[{"name": "weather", "args": {}, "id": "call-1"}],
            )
            messages = [
                HumanMessage(content="Weather?"),
                assistant,
                ToolMessage(content="Sunny", tool_call_id="call-1"),
                AIMessage(
                    content="Sunny", additional_kwargs={"reasoning_content": "Done"}
                ),
                AIMessage(content="No reasoning field"),
            ]
            payload = model._get_request_payload(messages)
            assert payload["messages"][1]["reasoning_content"] == reasoning
            assert payload["messages"][2]["tool_call_id"] == "call-1"
            assert payload["messages"][3]["reasoning_content"] == "Done"
            assert "reasoning_content" not in payload["messages"][4]
            assert assistant.additional_kwargs == {"reasoning_content": reasoning}

    model = build_chat_model(
        "openai_compatible",
        {"api_base": "https://example.invalid/v1", "api_key": "test"},
        "reasoning-model",
        request_params={"use_responses_api": True},
    )
    payload = model._get_request_payload([AIMessage(content="Answer")])
    assert "messages" not in payload
    assert "input" in payload


def test_registered_image_inputs() -> None:
    from app.adapters.llm.runtime import build_registered_chat_model
    from app.ports.llm import accepts_image_inputs

    credentials = {"api_base": "https://example.invalid/v1", "api_key": "test"}
    settings = tests.support.settings()
    cases = [
        ("deepseek", "deepseek-flash", None, True),
        ("deepseek", "deepseek-v4-flash", None, True),
        ("deepseek", "deepseek-v4-flash-vision-exp", None, True),
        ("deepseek", "deepseek-v4-pro", None, False),
        ("deepseek", "deepseek-flash", False, False),
        ("kimi", "kimi-k3", None, True),
        ("custom", "kimi-k3", None, False),
        ("custom", "deployment-1", True, True),
        ("custom", "deployment-1", None, False),
    ]
    with patch(
        "app.adapters.llm.runtime._registered_model_credentials", return_value=credentials
    ):
        for provider, name, override, expected in cases:
            registered = SimpleNamespace(
                provider=f"model_{provider}_provider",
                provider_type=(
                    "deepseek" if provider == "deepseek" else "openai_compatible"
                ),
                model_name=name,
                meta={"image_inputs_override": override} if override is not None else {},
            )
            model = build_registered_chat_model(registered, settings)
            assert accepts_image_inputs(model) is expected, (provider, name, override)


def test_registered_context_windows() -> None:
    from langchain_core.messages import HumanMessage, SystemMessage

    from app.adapters.llm.runtime import build_registered_chat_model
    from app.application.agents.runs.memory import _configured_context_window
    from app.domain.agents.runtime.context import AgentContextManager

    settings = tests.support.settings()
    credentials = {
        "api_base": "https://example.invalid/v1",
        "api_key": "test",
        "region_name": "us-east-1",
        "aws_access_key_id": "test",
        "aws_secret_access_key": "test",
    }
    tool = {
        "name": "lookup",
        "description": "t" * 21_000,
        "parameters": {"type": "object", "properties": {}},
    }
    messages = [SystemMessage(content="s" * 8_000), HumanMessage(content="hello")]
    with patch(
        "app.adapters.llm.runtime._registered_model_credentials", return_value=credentials
    ):
        for provider, name, expected in [
            ("model_deepseek_provider", "deepseek-v4.1-flash-1214", 1_048_576),
            ("model_deepseek_provider", "deepseek-v4.1-flash-1017", 1_048_576),
            ("model_deepseek_provider", "DeepSeek-V4-Pro-0813", 1_048_576),
            ("model_deepseek_provider", "deepseek-v4.1-flash-0227", 1_048_576),
            ("model_custom_provider", "deepseek/deepseek-v4-pro-0725", 1_048_576),
            ("model_custom_provider", "deepseek-v4.1-flash", 1_048_576),
            ("model_tencent_cloud_provider", "deepseek/deepseek-flash", 1_048_576),
            ("model_siliconflow_provider", "deepseek-ai/DeepSeek-V4-Flash", 1_048_576),
            ("model_wenxin_provider", "deepseek-v4-pro", 1_048_576),
            ("model_custom_provider", "custom/deepseek-v4-pro", 65_536),
            ("model_deepseek_provider", "deepseek-v4.1-flash-1214-small", 65_536),
            ("model_deepseek_provider", "deepseek-v4.1-flash-0231", 65_536),
            ("model_deepseek_provider", "deepseek-v3", 65_536),
            ("model_vllm_provider", "deepseek-ai/DeepSeek-V4-Flash", 65_536),
            ("model_kimi_provider", "kimi-k3", 1_048_576),
            ("model_kimi_provider", "kimi-k2.7-code", 262_144),
            ("model_zhipu_provider", "glm-5.3-flash", 1_000_000),
            ("aliyun_bai_lian_model_provider", "qwen3.8-max", 1_000_000),
            ("model_custom_provider", "kimi-k3", 65_536),
            ("model_aws_bedrock_provider", "amazon.nova-premier-v1:0", 1_000_000),
        ]:
            registered = SimpleNamespace(
                provider_type=provider_catalog_entry(provider)["provider_type"],
                provider=provider,
                model_name=name,
                meta={},
            )
            chat = build_registered_chat_model(registered, settings)
            bound = chat.bind_tools([tool])
            window = _configured_context_window(registered, bound)
            assert window == expected, (name, window)
            if name in {"deepseek-v4.1-flash-1214", "deepseek-v3"}:
                assert chat.model.model_name == name
                context = AgentContextManager(chat, window)
                old_budget = AgentContextManager(chat, 32_768).budget
                assert context.tokens(messages, [tool]) > old_budget
                prepared, _ = asyncio.run(context.prepare(messages, [tool]))
                assert prepared == messages
                assert not (bound.profile or {}).get("image_inputs")
            registered.meta = {"context_window_tokens": 49_152}
            assert _configured_context_window(registered, bound) == 49_152

        for num_ctx in (2048, 8192, 65536):
            registered = SimpleNamespace(
                provider_type="ollama",
                provider="model_ollama_provider",
                model_name="local",
                meta={"request_params": {"num_ctx": num_ctx}},
            )
            chat = build_registered_chat_model(registered, settings)
            bound = chat.bind_tools([tool])
            assert _configured_context_window(registered, bound) == num_ctx


def test_context_window_priority_and_request_budget() -> None:
    from langchain_core.messages import HumanMessage
    from langchain_core.messages.utils import count_tokens_approximately

    from app.adapters.llm import runtime
    from app.application.agents.runs.memory import _configured_context_window
    from app.infra.models import metering

    registered = SimpleNamespace(
        id="model",
        workspace_id="workspace",
        provider="model_deepseek_provider",
        provider_type="deepseek",
        model_name="deepseek-v4.1-flash-1214",
        meta={},
    )
    settings = tests.support.settings()
    session = AsyncMock()
    session.__aenter__.return_value = session
    with (
        patch.object(runtime, "_build_registered_chat_model") as build,
        patch.object(metering, "get_session_factory", return_value=lambda: session),
        patch.object(metering.tokens, "reserve", AsyncMock()),
    ):
        for profile, detected, override, expected in [
            (None, None, None, 1_048_576),
            ({"max_input_tokens": 8192}, None, None, 8192),
            ({"max_input_tokens": 8192}, 2048, None, 2048),
            ({"max_input_tokens": 8192}, 16384, 4096, 4096),
        ]:
            registered.meta = {
                "context_window_tokens": override,
                "detected_context_window_tokens": detected,
            }
            build.return_value = SimpleNamespace(profile=profile)
            chat = runtime.build_registered_chat_model(registered, settings)
            assert _configured_context_window(registered, chat) == expected
            messages = [HumanMessage(content="test")]
            _, params = asyncio.run(chat._reserve(messages, {"max_tokens": 2_000_000}))
            assert params == {
                "max_tokens": expected
                - count_tokens_approximately(messages, chars_per_token=1.0)
            }


def test_metered_chat_preserves_context_window_through_binding() -> None:
    from langchain_deepseek import ChatDeepSeek

    from app.application.agents.runs.memory import _configured_context_window
    from app.infra.models.metering import MeteredChatModel

    profile = {"max_input_tokens": 1_000_000, "tool_calling": True}
    provider = ChatDeepSeek(
        model="unit-profile-model", api_key="test", profile=profile
    )
    registered = SimpleNamespace(meta={})
    metered = MeteredChatModel(provider, registered)
    tool = {
        "name": "echo",
        "description": "Return a value.",
        "parameters": {"type": "object", "properties": {}},
    }
    for model in (metered, metered.bind(max_tokens=8), metered.bind_tools([tool])):
        assert model.profile == provider.profile
        assert _configured_context_window(registered, model) == 1_000_000
        configured = SimpleNamespace(meta={"context_window_tokens": 65536})
        assert _configured_context_window(configured, model) == 65536

    provider.profile = None
    assert MeteredChatModel(provider, registered).profile is None


def test_output_budget_matches_request_with_and_without_quotas() -> None:
    import json

    from langchain_core.messages import AIMessage, AIMessageChunk, HumanMessage

    from app.infra.models import metering

    class Provider:
        profile = None
        parameters = {}

        async def ainvoke(self, messages, **kwargs):
            self.parameters = kwargs
            return AIMessage(content="ok")

        async def astream(self, messages, **kwargs):
            self.parameters = kwargs
            yield AIMessageChunk(content="ok")

        def bind_tools(self, tools, **kwargs):
            return self

    async def check():
        session = AsyncMock()
        session.__aenter__.return_value = session
        messages = [HumanMessage(content="hello")]
        input_bound = (
            len(
                json.dumps(
                    [[message.model_dump() for message in messages], []],
                    ensure_ascii=False,
                    default=str,
                ).encode()
            )
            + 4096
        )
        for enforced in (False, True):
            provider = Provider()
            registered = SimpleNamespace(
                id="model",
                workspace_id="workspace",
                provider_type="openai_compatible",
                meta={},
            )
            reserve = AsyncMock(return_value=enforced)
            with (
                patch.object(
                    metering, "get_session_factory", return_value=lambda: session
                ),
                patch.object(metering.tokens, "reserve", reserve),
                patch.object(metering.tokens, "settle", AsyncMock()),
            ):
                model = metering.MeteredChatModel(provider, registered)
                await model.ainvoke(messages)
                assert provider.parameters == {"max_completion_tokens": 16384}
                assert reserve.await_args.args[-1] == input_bound + 16384

                registered.meta = {"request_params": {"max_completion_tokens": 32768}}
                await model.bind_tools([]).ainvoke(messages)
                assert provider.parameters == {"max_completion_tokens": 32768}
                assert reserve.await_args.args[-1] == input_bound + 32768

                chunks = [
                    chunk
                    async for chunk in model.bind(max_tokens=512).astream(messages)
                ]
                assert chunks[0].content == "ok"
                assert provider.parameters == {"max_completion_tokens": 512}
                assert reserve.await_args.args[-1] == input_bound + 512

    asyncio.run(check())


def test_ollama_output_budget_reaches_native_options() -> None:
    from langchain_core.messages import HumanMessage

    from app.adapters.llm.runtime import build_chat_model

    model = build_chat_model(
        "ollama",
        {"api_base": "http://localhost:11434"},
        "unit-model",
        request_params={"num_predict": 32768, "temperature": 0.2},
    )
    payload = model._chat_params([HumanMessage(content="hello")], num_predict=512)
    assert payload["options"]["num_predict"] == 512
    assert payload["options"]["temperature"] == 0.2
    assert "num_predict" not in payload


def test_output_limits_validate_aliases_and_preserve_other_parameters() -> None:
    from copy import deepcopy

    from app.application.models.registry import normalize_model_request_params
    from app.infra.models.output import (
        OUTPUT_KEYS,
        normalize_output_parameters,
        output_limit,
    )

    parameters = {
        "max_tokens": 32768,
        "max_completion_tokens": 16384,
        "extra_body": {"max_tokens": 8192, "thinking": {"type": "enabled"}},
        "model_kwargs": {"max_completion_tokens": 4096},
        "temperature": 0.2,
    }
    original = deepcopy(parameters)
    for provider, key in (
        ("openai_compatible", "max_completion_tokens"),
        ("azure_openai", "max_completion_tokens"),
        ("deepseek", "max_tokens"),
        ("anthropic", "max_tokens"),
        ("bedrock", "max_tokens"),
        ("google_genai", "max_output_tokens"),
        ("ollama", "num_predict"),
    ):
        normalized = normalize_output_parameters(provider, parameters)
        assert {
            name: normalized[name] for name in OUTPUT_KEYS if name in normalized
        } == {key: 4096}
        assert normalized["extra_body"] == {"thinking": {"type": "enabled"}}
        assert normalized["model_kwargs"] == {}
        assert normalized["temperature"] == 0.2
        assert parameters == original
        assert output_limit(provider, {}, default=16384, ceiling=2048) == {key: 2048}
    for key in OUTPUT_KEYS:
        assert normalize_model_request_params({key: 32768}, "LLM") == {key: 32768}
        for value in (True, 0, -1, "4096", 1.5):
            expect_http_error(
                lambda: normalize_model_request_params({key: value}, "LLM"), 422
            )
    assert output_limit("ollama", {"options": {"num_predict": 512}}) == {
        "num_predict": 512
    }
    assert output_limit(
        "google_genai", {"generation_config": {"maxOutputTokens": 512}}
    ) == {"max_output_tokens": 512}


def test_output_budget_respects_model_and_context_limits() -> None:
    from langchain_core.messages import HumanMessage
    from langchain_core.messages.utils import count_tokens_approximately

    from app.infra.models import metering
    from app.ports.llm import ModelProviderError

    async def check():
        session = AsyncMock()
        session.__aenter__.return_value = session
        provider = SimpleNamespace(profile={"max_output_tokens": 8192})
        registered = SimpleNamespace(
            id="model",
            workspace_id="workspace",
            provider_type="deepseek",
            meta={"request_params": {"max_tokens": 32768}},
        )
        messages = [HumanMessage(content="hello")]
        with (
            patch.object(metering, "get_session_factory", return_value=lambda: session),
            patch.object(metering.tokens, "reserve", AsyncMock()) as reserve,
        ):
            model = metering.MeteredChatModel(provider, registered)
            _, parameters = await model._reserve(messages, {})
            assert parameters == {"max_tokens": 8192}
            _, parameters = await model._reserve(messages, {"max_output_tokens": 512})
            assert parameters == {"max_tokens": 512}
            registered.meta = {"request_params": {"max_completion_tokens": 256}}
            _, parameters = await model._reserve(messages, {"max_tokens": 65536})
            assert parameters == {"max_tokens": 256}

            registered.meta = {"context_window_tokens": 4096}
            messages = [HumanMessage(content="x" * 3000)]
            _, parameters = await model._reserve(messages, {})
            assert parameters == {
                "max_tokens": 4096
                - count_tokens_approximately(messages, chars_per_token=1.0)
            }

            calls = reserve.await_count
            try:
                await model._reserve([HumanMessage(content="x" * 5000)], {})
            except ModelProviderError as exc:
                assert "context window exceeded" in str(exc)
            else:
                raise AssertionError("Oversized input reached quota reservation")
            assert reserve.await_count == calls

    asyncio.run(check())


def test_output_budget_reaches_each_provider_payload() -> None:
    from langchain_core.messages import HumanMessage

    from app.adapters.llm.runtime import build_chat_model
    from app.infra.models.output import output_limit
    from app.ports.llm import ModelProviderError

    messages = [HumanMessage(content="hello")]
    credentials = {
        "api_base": "https://example.invalid/v1",
        "api_key": "test",
        "azure_endpoint": "https://example.invalid",
        "api_version": "2024-10-21",
        "region_name": "us-east-1",
        "aws_access_key_id": "test",
        "aws_secret_access_key": "test",
    }
    for provider in (
        "openai_compatible",
        "azure_openai",
        "deepseek",
        "anthropic",
        "google_genai",
        "ollama",
        "bedrock",
    ):
        model = build_chat_model(
            provider,
            credentials,
            "unit-model",
            request_params={"max_completion_tokens": 512},
        )
        options = output_limit(provider, {"max_output_tokens": 128})
        if provider in {"openai_compatible", "azure_openai", "deepseek", "anthropic"}:
            payload = model._get_request_payload(messages, **options)
            key = (
                "max_completion_tokens"
                if provider in {"openai_compatible", "azure_openai"}
                else "max_tokens"
            )
            assert {
                key: value
                for key, value in payload.items()
                if key in {"max_tokens", "max_completion_tokens"}
            } == {key: 128}
        elif provider == "google_genai":
            assert (
                model._prepare_request(messages, **options)["config"].max_output_tokens
                == 128
            )
        elif provider == "ollama":
            payload = model._chat_params(messages, **options)
            assert payload["options"]["num_predict"] == 128
            assert "num_predict" not in payload
        else:
            assert (
                model._converse_params(maxTokens=options["max_tokens"])[
                    "inferenceConfig"
                ]["maxTokens"]
                == 128
            )
            assert model._converse_params(
                maxTokens=128, inferenceConfig={"temperature": 0.2}
            )["inferenceConfig"] == {"temperature": 0.2, "maxTokens": 128}
            try:
                model._converse_params(
                    maxTokens=128,
                    additionalModelRequestFields={
                        "reasoningConfig": {"type": "enabled", "maxReasoningEffort": "high"}
                    },
                )
            except ModelProviderError:
                pass
            else:
                raise AssertionError("Bedrock silently discarded the output budget")

    for provider in ("openai_compatible", "azure_openai"):
        model = build_chat_model(
            provider,
            credentials,
            "unit-model",
            request_params={"max_tokens": 512, "use_responses_api": True},
        )
        payload = model._get_request_payload(
            messages, **output_limit(provider, {"max_tokens": 128})
        )
        assert payload["max_output_tokens"] == 128
        assert "max_tokens" not in payload and "max_completion_tokens" not in payload


def test_embedding_rate_limit_preserves_provider_retry_headers() -> None:
    from datetime import UTC, datetime, timedelta
    from email.utils import format_datetime
    from unittest.mock import Mock

    import httpx
    from botocore.exceptions import ClientError
    from openai import APIStatusError

    from app.adapters.llm import runtime
    from app.ports.llm import ModelProviderStatusError

    now = datetime(2026, 11, 23, tzinfo=UTC)

    class Clock(datetime):
        @classmethod
        def now(cls, _tz=None):
            return now

    cases = [
        ({"retry-after": "90"}, 90),
        ({"retry-after-ms": "1500", "retry-after": "90"}, 1.5),
        ({"retry-after-ms": "invalid", "retry-after": "90"}, 90),
        (
            {"retry-after": format_datetime(now + timedelta(seconds=120), usegmt=True)},
            120,
        ),
        *[({"retry-after": value}, None) for value in ("bad", "NaN", "inf", "-1")],
        (
            {"retry-after": format_datetime(now - timedelta(seconds=120), usegmt=True)},
            None,
        ),
        ({}, None),
    ]
    with patch.object(runtime, "datetime", Clock), patch.object(runtime, "log_error"):
        for headers, expected in cases:
            response = httpx.Response(
                429,
                headers=headers,
                request=httpx.Request("POST", "https://example.invalid/embeddings"),
            )
            provider_error = APIStatusError(
                "TPM limit reached",
                response=response,
                body={"message": "TPM limit reached."},
            )
            delegate = Mock(embed_documents=Mock(side_effect=provider_error))
            try:
                runtime.CheckedEmbeddings(delegate).embed_documents(
                    ["A legal provision."]
                )
            except ModelProviderStatusError as exc:
                assert exc.status_code == 429
                assert exc.retry_after == expected
                assert "TPM limit reached" in str(exc)
            else:
                raise AssertionError("provider limit must remain a typed status error")
        mapped = runtime._model_provider_error(
            ClientError(
                {
                    "Error": {"Code": "Throttling", "Message": "Limit reached"},
                    "ResponseMetadata": {
                        "HTTPStatusCode": 429,
                        "HTTPHeaders": {"retry-after": "75"},
                    },
                },
                "embed",
            )
        )
        assert mapped.retry_after == 75


def test_embedding_cooldown_shares_waits_and_falls_back_locally() -> None:
    from unittest.mock import Mock

    from redis.exceptions import RedisError

    from app.infra.models import embedding_cooldown as cooldown

    settings = SimpleNamespace(
        celery_task_always_eager=False, celery_broker_url="redis://unused"
    )
    client = Mock(pttl=Mock(return_value=2500))

    async def check():
        with patch.object(cooldown, "_client", return_value=client):
            assert await cooldown.embedding_cooldown_seconds(settings, "model-1") == 2.5
            await cooldown.extend_embedding_cooldown(settings, "model-1", 60.001)
            client.pttl.assert_called_once_with("nexaflow:embedding-cooldown:model-1")
            client.eval.assert_called_once_with(
                cooldown._EXTEND_COOLDOWN,
                1,
                "nexaflow:embedding-cooldown:model-1",
                60001,
            )
            client.pttl.side_effect = RedisError("offline")
            client.eval.side_effect = RedisError("offline")
            assert await cooldown.embedding_cooldown_seconds(settings, "model-1") == 0
            await cooldown.extend_embedding_cooldown(settings, "model-1", 60)
        settings.celery_task_always_eager = True
        with patch.object(
            cooldown, "_client", side_effect=AssertionError("unexpected Redis access")
        ):
            assert await cooldown.embedding_cooldown_seconds(settings, "model-1") == 0
            await cooldown.extend_embedding_cooldown(settings, "model-1", 60)

    asyncio.run(check())


def main() -> None:
    from tests.models.reliability import (
        assert_cancellation_during_model_backoff,
        assert_concurrent_model_requests,
        assert_model_request_reliability,
    )

    asyncio.run(assert_model_request_reliability())
    asyncio.run(assert_cancellation_during_model_backoff())
    asyncio.run(assert_concurrent_model_requests())
    test_output_budget_reaches_each_provider_payload()
    test_output_limits_validate_aliases_and_preserve_other_parameters()
    test_output_budget_respects_model_and_context_limits()
    test_output_budget_matches_request_with_and_without_quotas()
    test_ollama_output_budget_reaches_native_options()
    test_embedding_rate_limit_preserves_provider_retry_headers()
    test_embedding_cooldown_shares_waits_and_falls_back_locally()
    test_metered_chat_preserves_context_window_through_binding()
    test_registered_context_windows()
    test_context_window_priority_and_request_budget()
    test_registered_image_inputs()
    test_reasoning_content_round_trips_in_chat_history()
    test_chat_adapters_normalize_sync_async_and_stream_finish_reasons()
    test_model_type_normalization()
    test_siliconflow_embedding_catalog_includes_existing_bge_model()
    test_registered_model_connection_test_has_a_hard_deadline()
    test_optional_window_lookup_respects_the_connection_deadline()
    test_image_model_registration_skips_paid_connection_tests()
    test_model_probe_error_keeps_safe_provider_detail()
    test_status_validation()
    test_url_credential_validation()
    test_masked_secret_detection()
    test_provider_credentials_aws_pairing_rule()
    test_run_knowledge_model_test_uses_injected_providers()
    print("MODELS_UNIT_OK")


if __name__ == "__main__":
    main()
