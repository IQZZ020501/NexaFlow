import asyncio
import importlib
import json
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import replace
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread
from typing import ClassVar
from unittest.mock import patch

import httpx2 as httpx
from langchain_core.embeddings import Embeddings
from langchain_core.language_models.chat_models import BaseChatModel
from sqlalchemy import text
from tests.support import (
    activate_admin,
    activate_user,
    auth_headers,
    settings,
    test_client,
)

from app.adapters.llm.credentials import (
    decrypt_credential_secrets,
    encrypt_credential_secrets,
)
from app.adapters.llm.providers import PROVIDER_CATALOG
from app.adapters.llm.providers.integrations import PROVIDER_INTEGRATIONS
from app.adapters.llm.runtime import (
    build_chat_model,
    build_embeddings,
    build_registered_chat_model,
    build_registered_embeddings,
    build_registered_reranker,
    build_reranker,
    extract_registered_image_text,
)
from app.domain.agents.runtime import AgentToolResult, create_agent_tool, run_agent
from app.domain.knowledge.models import KnowledgeBase
from app.domain.models.registered import RegisteredModel
from app.domain.models.runtime import build_model_runtime_snapshot
from app.infra.db.session import get_session_factory
from app.ports.llm import ModelProviderError, generate_image, resolve_image_options

MEMBER_PASSWORD = "Member@12345."


def test_registered_chat_model_uses_configured_timeout() -> None:
    runtime_settings = replace(settings(), model_request_timeout_seconds=77)
    model = RegisteredModel(
        workspace_id="workspace-1",
        name="DeepSeek",
        provider="model_deepseek_provider",
        provider_type="deepseek",
        api_base="https://api.deepseek.com",
        api_key_ciphertext=encrypt_credential_secrets(
            {"api_key": "test"}, runtime_settings.model_secret_key
        ),
        credential_config={"api_base": "https://api.deepseek.com"},
        credential_secret_hints={},
        model_type="LLM",
        model_name="deepseek-chat",
        status="active",
        meta={},
        created_by_user_id="user-1",
    )

    chat_model = build_registered_chat_model(model, runtime_settings)

    assert chat_model.request_timeout == 77
    assert chat_model.max_tokens is None
    with patch.dict("os.environ", LANGCHAIN_OPENAI_STREAM_CHUNK_TIMEOUT_S="120"):
        agent_chat = build_registered_chat_model(model, runtime_settings, timeout=180)
    assert agent_chat.request_timeout == 180
    assert agent_chat.root_async_client.timeout == 180
    assert agent_chat.stream_chunk_timeout == 180


class ModelTestHandler(BaseHTTPRequestHandler):
    calls: ClassVar[list[dict]] = []
    model_list_requests: ClassVar[list[str]] = []
    model_list: ClassVar[list[dict]] = []
    fail_next: ClassVar[bool] = False
    reject_stream_usage: ClassVar[bool] = False
    recording = b"\x01\x00" * 1600

    def do_GET(self) -> None:
        ModelTestHandler.model_list_requests.append(self.path)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"data": ModelTestHandler.model_list}).encode())

    def do_POST(self) -> None:
        length = int(self.headers.get("content-length", "0"))
        raw = self.rfile.read(length)
        if self.path == "/v1/audio/transcriptions":
            assert self.headers.get_content_type() == "multipart/form-data"
            assert b'filename="speech.wav"' in raw and b"RIFF" in raw
            body = {"multipart_bytes": len(raw)}
        else:
            body = json.loads(raw)
        ModelTestHandler.calls.append(
            {
                "path": self.path,
                "authorization": self.headers.get("authorization"),
                "body": body,
            }
        )
        if ModelTestHandler.fail_next:
            ModelTestHandler.fail_next = False
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"error":"invalid key"}')
            return

        if self.path == "/v1/chat/completions" and body.get("stream"):
            if ModelTestHandler.reject_stream_usage and (
                body.get("stream_options") or {}
            ).get("include_usage"):
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"error":"stream usage is not supported"}')
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            chunks = [
                {
                    "id": "test",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": "test",
                    "choices": [
                        {
                            "index": 0,
                            "delta": {
                                "role": "assistant",
                                "reasoning_content": "Inspect ",
                            },
                            "finish_reason": None,
                        }
                    ],
                },
                {
                    "id": "test",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": "test",
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"content": "ok"},
                            "finish_reason": None,
                        }
                    ],
                },
                {
                    "id": "test",
                    "object": "chat.completion.chunk",
                    "created": 0,
                    "model": "test",
                    "choices": [
                        {
                            "index": 0,
                            "delta": {},
                            "finish_reason": "stop",
                        }
                    ],
                },
            ]
            if (body.get("stream_options") or {}).get("include_usage"):
                chunks.append(
                    {
                        "id": "test",
                        "object": "chat.completion.chunk",
                        "created": 0,
                        "model": "test",
                        "choices": [],
                        "usage": {
                            "prompt_tokens": 2,
                            "completion_tokens": 1,
                            "total_tokens": 3,
                        },
                    }
                )
            for chunk in chunks:
                self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            self.wfile.write(b"data: [DONE]\n\n")
            return

        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        if self.path == "/v1/audio/transcriptions":
            text = "recorded text" if self.recording in raw else ""
            self.wfile.write(json.dumps({"text": text}).encode())
        elif self.path == "/compatible-mode/v1/images/generations":
            self.wfile.write(
                b'{"data":[{"b64_json":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwC'
                b'AAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}]}'
            )
        elif self.path in {"/v1/embeddings", "/compatible-mode/v1/embeddings"}:
            inputs = body.get("input", [])
            input_count = len(inputs) if isinstance(inputs, list) else 1
            self.wfile.write(
                json.dumps(
                    {
                        "object": "list",
                        "data": [
                            {"object": "embedding", "embedding": [0.0], "index": index}
                            for index in range(input_count)
                        ],
                        "model": "test",
                        "usage": {"prompt_tokens": input_count, "total_tokens": input_count},
                    }
                ).encode()
            )
        elif self.path in {"/v1/rerank", "/compatible-api/v1/reranks"}:
            self.wfile.write(b'{"results":[{"index":0,"relevance_score":1.0}]}')
        else:
            self.wfile.write(
                b'{"id":"test","object":"chat.completion","created":0,"model":"test",'
                b'"choices":[{"index":0,"message":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}'
            )

    def log_message(self, format: str, *args) -> None:
        return


@contextmanager
def model_test_server() -> Iterator[str]:
    ModelTestHandler.calls = []
    ModelTestHandler.model_list_requests = []
    ModelTestHandler.model_list = []
    ModelTestHandler.fail_next = False
    ModelTestHandler.reject_stream_usage = False
    server = HTTPServer(("127.0.0.1", 0), ModelTestHandler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        thread.join()


def models_url(workspace_id: str, suffix: str = "") -> str:
    return f"/api/v1/workspaces/{workspace_id}/models{suffix}"


def create_workspace_user(client, token: str, workspace_id: str, username: str) -> str:
    response = client.post(
        f"/api/v1/workspaces/{workspace_id}/members/users",
        headers=auth_headers(token),
        json={
            "username": username,
            "email": f"{username}@example.com",
            "name": username.replace("-", " ").title(),
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["initial_password"]


async def assert_model_deleted(model_id: str) -> None:
    async with get_session_factory()() as db:
        model = await db.get(RegisteredModel, model_id)
        assert model is None


async def assert_model_api_key(model_id: str, expected_api_key: str) -> None:
    async with get_session_factory()() as db:
        model = await db.get(RegisteredModel, model_id)
        assert model is not None
        assert model.api_key_ciphertext != expected_api_key
        assert model.api_key_hint == f"****{expected_api_key[-4:]}"
        assert decrypt_credential_secrets(
            model.api_key_ciphertext,
            settings().model_secret_key,
        ) == {"api_key": expected_api_key}
        assert model.credential_config == {"api_base": model.api_base}
        assert model.credential_secret_hints == {
            "api_key": f"****{expected_api_key[-4:]}"
        }


async def check_image_credentials(model_id: str, secrets: dict[str, str]) -> None:
    async with get_session_factory()() as db:
        model = await db.get(RegisteredModel, model_id)
        assert model is not None
        snapshot = json.dumps(build_model_runtime_snapshot(model))
        assert not any(value in snapshot for value in secrets.values())
        assert decrypt_credential_secrets(model.api_key_ciphertext, settings().model_secret_key) == secrets
        if model.provider == "aliyun_bai_lian_model_provider":
            options = resolve_image_options(model.model_name, "16:9", "2K", provider=model.provider)
            content = await generate_image(settings(), model, "a mountain", options)
            assert content.startswith(b"\x89PNG")


def check_image_registration(client, workspace_id, headers, base):
    root = models_url(workspace_id)
    calls = len(ModelTestHandler.calls)
    payload = {
        "name": "Image integration",
        "provider_type": "openai_compatible",
        "provider": "model_openai_provider",
        "model_type": "IMAGE",
        "model_name": "gpt-image-1",
        "credential": {"api_key": "test-image-key"},
    }
    retired = client.post(root, headers=headers, json=payload)
    assert retired.status_code == 422 and "retired" in retired.text
    # Simulate a model registered before its shutdown. Deactivation stays local.
    with patch("app.application.models.registry.validate_image_configuration"):
        legacy = client.post(root, headers=headers, json=payload)
    assert legacy.status_code == 201, legacy.text
    legacy_url = f"{root}/{legacy.json()['id']}"
    disabled = client.patch(legacy_url, headers=headers, json={"status": "disabled"})
    assert disabled.status_code == 200 and disabled.json()["status"] == "disabled", disabled.text
    assert client.patch(legacy_url, headers=headers, json={"status": "active"}).status_code == 422
    assert client.delete(legacy_url, headers=headers).status_code == 204
    for provider, name, secrets in (
        ("model_tencent_provider", "TextToImageLite", {"secret_id": "test-id-1111", "secret_key": "test-secret-2222"}),
        ("model_xf_provider", "general", {"app_id": "test-app-1111", "api_key": "test-key-2222", "api_secret": "test-secret-3333"}),
    ):
        created = client.post(
            root, headers=headers,
            json={**payload, "provider": provider, "model_name": name, "credential": secrets},
        )
        assert created.status_code == 201, created.text
        assert created.json()["credential"] == {key: f"****{value[-4:]}" for key, value in secrets.items()}
        model_id = created.json()["id"]
        url = f"{root}/{model_id}"
        updated = client.patch(url, headers=headers, json={"credential": created.json()["credential"]})
        assert updated.status_code == 200, updated.text
        asyncio.run(check_image_credentials(model_id, secrets))
        # A switch to chat must not reuse the image service's API key.
        changed = client.patch(url, headers=headers, json={"model_type": "LLM", "model_name": "chat"})
        assert changed.status_code == 422, changed.text
        assert client.delete(url, headers=headers).status_code == 204
    created = client.post(root, headers=headers, json={
        **payload, "provider": "aliyun_bai_lian_model_provider", "model_name": "qwen-image-3.5",
        "credential": {"api_base": f"{base}/compatible-mode/v1", **payload["credential"]},
    })
    assert created.status_code == 201, created.text
    assert len(ModelTestHandler.calls) == calls
    model_id = created.json()["id"]
    asyncio.run(check_image_credentials(model_id, payload["credential"]))
    assert ModelTestHandler.calls[calls:] == [{
        "path": "/compatible-mode/v1/images/generations",
        "authorization": "Bearer test-image-key",
        "body": {"model": "qwen-image-3.5", "prompt": "a mountain", "size": "2048x1152", "n": 1, "response_format": "b64_json"},
    }]
    assert client.delete(f"{root}/{model_id}", headers=headers).status_code == 204


async def assert_registered_model_runtime_call(
    model_id: str,
    model_type: str,
    expected_stream_usage: bool | None = None,
) -> None:
    async with get_session_factory()() as db:
        model = await db.get(RegisteredModel, model_id)
        assert model is not None
        if model_type == "LLM":
            chat_model = build_registered_chat_model(model, settings())
            assert isinstance(chat_model, BaseChatModel)
            response = await chat_model.ainvoke(
                [("human", "Hello")],
                max_tokens=1,
            )
            assert response.text == "ok"
            chunks = [
                chunk
                async for chunk in chat_model.astream([("human", "Hello")])
            ]
            assert "".join(chunk.text for chunk in chunks) == "ok"
            assert "".join(
                str(chunk.additional_kwargs.get("reasoning_content", ""))
                for chunk in chunks
            ) == "Inspect "
            if expected_stream_usage is not None:
                assert (
                    any(chunk.usage_metadata is not None for chunk in chunks)
                    is expected_stream_usage
                )
        elif model_type == "EMBEDDING":
            embeddings = build_registered_embeddings(model, settings())
            assert isinstance(embeddings, Embeddings)
            assert embeddings.embed_documents(["Hello"]) == [[0.0]]
        elif model_type == "RERANKER":
            assert build_registered_reranker(model, settings()).rerank(
                "Hello",
                ["Hello"],
            ) == [{"index": 0, "relevance_score": 1.0}]
        elif model_type == "VISION":
            assert extract_registered_image_text(
                model,
                settings(),
                "image/png",
                b"image",
            ) == "ok"
        else:
            raise AssertionError(f"Unexpected model type: {model_type}")


async def assert_openai_compatible_runtime(api_base: str) -> None:
    chat_model = build_chat_model(
        "openai_compatible",
        {"api_base": api_base, "api_key": "test"},
        "test",
        stream_usage=True,
    )
    response = await chat_model.ainvoke([("human", "Hello")], max_tokens=1)
    assert response.text == "ok"
    chunks = [
        chunk async for chunk in chat_model.astream([("human", "Hello")])
    ]
    assert "".join(chunk.text for chunk in chunks) == "ok"
    assert "".join(
        str(chunk.additional_kwargs.get("reasoning_content", ""))
        for chunk in chunks
    ) == "Inspect "
    assert ModelTestHandler.calls[-1]["body"]["stream_options"] == {
        "include_usage": True
    }
    assert any(
        chunk.usage_metadata is not None
        and chunk.usage_metadata["total_tokens"] == 3
        for chunk in chunks
    )


async def assert_model_count(expected: int) -> None:
    async with get_session_factory()() as db:
        result = await db.execute(text("select count(*) from model"))
        assert result.scalar_one() == expected


def model_payload(api_base: str, api_key: str = "sk-deepseek-test-1234") -> dict:
    return {
        "name": "DeepSeek Chat",
        "provider": "model_deepseek_provider",
        "provider_type": "deepseek",
        "model_type": "LLM",
        "model_name": "deepseek-chat",
        "credential": {"api_base": f"{api_base}/", "api_key": api_key},
        "meta": {"source": "test"},
    }


def assert_provider_factories() -> None:
    chat_cases = [
        (
            "openai_compatible",
            {"api_base": "http://localhost:8000/v1"},
            "local-model",
            "OpenAICompatibleChatModel",
        ),
        (
            "anthropic",
            {"api_base": "https://api.anthropic.com", "api_key": "test"},
            "claude-sonnet-5",
            "AnthropicChatModel",
        ),
        (
            "bedrock",
            {
                "region_name": "us-east-1",
                "aws_access_key_id": "test",
                "aws_secret_access_key": "secret",
            },
            "amazon.nova-2-lite-v1:0",
            "BedrockChatModel",
        ),
        (
            "azure_openai",
            {
                "azure_endpoint": "https://example.openai.azure.com",
                "api_version": "2024-10-21",
                "api_key": "test",
            },
            "deployment",
            "AzureChatModel",
        ),
        (
            "deepseek",
            {"api_base": "https://api.deepseek.com", "api_key": "test"},
            "deepseek-flash",
            "DeepSeekChatModel",
        ),
        (
            "google_genai",
            {"api_key": "test"},
            "gemini-3.7-flash",
            "GoogleChatModel",
        ),
        (
            "ollama",
            {"api_base": "http://localhost:11434"},
            "qwen3.5:9b",
            "OllamaChatModel",
        ),
    ]
    for provider_type, credential, model_name, expected_type in chat_cases:
        assert (
            type(build_chat_model(provider_type, credential, model_name)).__name__
            == expected_type
        )

    embedding_cases = [
        (
            "bedrock",
            {
                "region_name": "us-east-1",
                "aws_access_key_id": "test",
                "aws_secret_access_key": "secret",
            },
            "amazon.titan-embed-text-v2:0",
        ),
        (
            "azure_openai",
            {
                "azure_endpoint": "https://example.openai.azure.com",
                "api_version": "2024-10-21",
                "api_key": "test",
            },
            "embedding-deployment",
        ),
        ("google_genai", {"api_key": "test"}, "models/gemini-embedding-001"),
        ("ollama", {"api_base": "http://localhost:11434"}, "qwen3-embedding:8b"),
    ]
    for provider_type, credential, model_name in embedding_cases:
        assert isinstance(
            build_embeddings(provider_type, credential, model_name),
            Embeddings,
        )

    assert (
        type(
            build_reranker(
                "bedrock",
                {
                    "region_name": "us-east-1",
                    "aws_access_key_id": "test",
                    "aws_secret_access_key": "secret",
                },
                "cohere.rerank-v3-5:0",
            )
        ).__name__
        == "BedrockModelReranker"
    )


def assert_provider_catalog_contract() -> None:
    providers = {entry["provider"] for entry in PROVIDER_CATALOG}
    assert len(providers) == len(PROVIDER_CATALOG) == 22
    assert providers == set(PROVIDER_INTEGRATIONS)

    runtime_imports = {
        "anthropic": "anthropic",
        "boto3": "boto3",
        "google-genai": "google.genai",
        "ollama": "ollama",
        "openai": "openai",
    }
    for module_name in runtime_imports.values():
        assert importlib.import_module(module_name)

    for entry in PROVIDER_CATALOG:
        model_types = entry["model_types"]
        assert len(model_types) == len(set(model_types))
        assert set(entry["models"]) == set(model_types)
        assert entry["integration"]["runtime_sdk"] in runtime_imports
        assert entry["integration"]["verified_at"] == "2026-09-10"
        assert entry["integration"]["docs_url"].startswith("https://")
        assert entry["integration"]["models_url"].startswith("https://")
        for model_type, models in entry["models"].items():
            names = [model["name"] for model in models]
            assert len(names) == len(set(names))
            assert all(model["model_type"] == model_type for model in models)
            assert not any("xxxxxxxx" in name for name in names)

    models_by_provider = {
        entry["provider"]: {
            model_type: {model["name"] for model in models}
            for model_type, models in entry["models"].items()
        }
        for entry in PROVIDER_CATALOG
    }
    assert {
        kind for models in models_by_provider.values() for kind in models if kind.startswith("STT")
    } == {"STT"}
    assert "whisper-1" in models_by_provider["model_openai_provider"]["STT"]
    images = {
        provider: models["IMAGE"]
        for provider, models in models_by_provider.items()
        if "IMAGE" in models
    }
    assert "gpt-image-1" not in images["model_openai_provider"]
    assert {"gpt-image-2.6-flare", "gpt-image-2.6-sunburst"} <= images["model_openai_provider"]
    assert "qwen-image-3.5" in images["aliyun_bai_lian_model_provider"]
    assert "wan2.7-image-pro" in images["aliyun_bai_lian_model_provider"]
    assert "glm-image" in images["model_zhipu_provider"]
    assert "hy-image-v3.5-preview" in images["model_tencent_cloud_provider"]
    assert set(models_by_provider) - images.keys() == {
        "model_anthropic_provider", "model_deepseek_provider",
        "model_kimi_provider", "model_ollama_provider",
    }
    assert "STT" not in models_by_provider["model_tencent_cloud_provider"]
    assert "STT" not in models_by_provider["model_xf_provider"]
    assert "gpt-6-astra" in models_by_provider["model_openai_provider"]["LLM"]
    assert "claude-fable-5-1" in models_by_provider["model_anthropic_provider"]["LLM"]
    assert "gemini-3.7-flash" in models_by_provider["model_gemini_provider"]["LLM"]
    assert "deepseek-flash" in models_by_provider["model_deepseek_provider"]["LLM"]
    assert "kimi-k3" in models_by_provider["model_kimi_provider"]["LLM"]
    bailian = models_by_provider["aliyun_bai_lian_model_provider"]
    assert "qwen3.8-max" in bailian["LLM"]
    assert {"qwen3-rerank", "qwen3.7-text-rerank"} <= bailian["RERANKER"]
    assert {
        "qwen3.7-text-embedding", "qwen3.7-text-embedding-flash", "text-embedding-v4"
    } <= bailian["EMBEDDING"]
    assert "glm-5.3" in models_by_provider["model_zhipu_provider"]["LLM"]


async def assert_active_knowledge_model_preserved(
    knowledge_base_id: str, model_id: str
) -> None:
    async with get_session_factory()() as db:
        knowledge_base = await db.get(KnowledgeBase, knowledge_base_id)
        assert knowledge_base is not None
        assert knowledge_base.embedding_model_id == model_id
        assert await db.get(RegisteredModel, model_id) is not None


def test_bailian_retrieval_models() -> None:
    async def saved_model(model_id: str) -> RegisteredModel:
        async with get_session_factory()() as db:
            model = await db.get(RegisteredModel, model_id)
            assert model is not None
            return model

    with test_client() as client, model_test_server() as host:
        admin, workspace_id = activate_admin(client)
        headers = auth_headers(admin)
        provider = "aliyun_bai_lian_model_provider"

        def register(kind: str, name: str, base: str) -> RegisteredModel:
            response = client.post(
                models_url(workspace_id),
                headers=headers,
                json={
                    **model_payload(host + base, "test-key"),
                    "name": name,
                    "provider": provider,
                    "provider_type": "openai_compatible",
                    "model_type": kind,
                    "model_name": name,
                },
            )
            assert response.status_code == 201, response.text
            return asyncio.run(saved_model(response.json()["id"]))

        for name, base in (
            ("qwen3-rerank", "/compatible-mode/v1"),
            ("qwen3.7-text-rerank", "/compatible-api/v1/reranks"),
        ):
            model = register("RERANKER", name, base)
            reranker = build_registered_reranker(model, settings())
            assert reranker.rerank("question", ["first", "second"]) == [
                {"index": 0, "relevance_score": 1.0}
            ]
            probe, runtime = ModelTestHandler.calls[-2:]
            assert probe["path"] == runtime["path"] == "/compatible-api/v1/reranks"
            assert probe["authorization"] == runtime["authorization"] == "Bearer test-key"
            assert runtime["body"] == {
                "model": name,
                "query": "question",
                "documents": ["first", "second"],
            }

            count = len(ModelTestHandler.calls)
            reranker.rerank("question", ["candidate"] * 500)
            try:
                reranker.rerank("question", ["candidate"] * 501)
            except ModelProviderError as exc:
                assert "500 documents" in str(exc)
            else:
                raise AssertionError("Oversized rerank request was accepted")
            assert len(ModelTestHandler.calls) == count + 1

        texts = [f"chunk {index}" for index in range(26)]
        for name, base, sizes in (
            ("qwen3.7-text-embedding", "/compatible-mode/v1", [20, 6]),
            ("qwen3.7-text-embedding-flash", "/compatible-api/v1", [20, 6]),
            ("text-embedding-v4", "/compatible-mode/v1/embeddings", [10, 10, 6]),
            ("text-embedding-v3", "/compatible-mode/v1", [10, 10, 6]),
            ("text-embedding-v2", "/compatible-mode/v1", [25, 1]),
            ("text-embedding-v1", "/compatible-mode/v1", [25, 1]),
        ):
            model = register("EMBEDDING", name, base)
            assert ModelTestHandler.calls[-1]["path"] == "/compatible-mode/v1/embeddings"
            embeddings = build_registered_embeddings(model, settings())
            ModelTestHandler.calls.clear()
            assert embeddings.embed_documents(texts) == [[0.0]] * len(texts)
            batches = [call["body"]["input"] for call in ModelTestHandler.calls]
            assert [len(batch) for batch in batches] == sizes
            assert [text for batch in batches for text in batch] == texts

        # A gateway serving the same model IDs has its own routes and limits.
        credentials = {"api_base": host, "api_key": "test-key"}
        ModelTestHandler.calls.clear()
        build_embeddings(
            "openai_compatible",
            credentials,
            "text-embedding-v4",
            provider="model_custom_provider",
        ).embed_documents(texts)
        build_reranker(
            "openai_compatible",
            credentials,
            "qwen3-rerank",
            provider="model_custom_provider",
        ).rerank("question", ["candidate"])
        assert [call["path"] for call in ModelTestHandler.calls] == [
            "/v1/embeddings",
            "/v1/rerank",
        ]
        gateway = register("RERANKER", "gateway-reranker", "/v1")
        build_registered_reranker(gateway, settings()).rerank("question", ["candidate"])
        assert [call["path"] for call in ModelTestHandler.calls[-2:]] == [
            "/v1/rerank",
            "/v1/rerank",
        ]


def test_auto_context_window() -> None:
    from app.application.agents.runs.memory import _configured_context_window

    async def runtime_window(model_id):
        async with get_session_factory()() as db:
            model = await db.get(RegisteredModel, model_id)
            chat = build_registered_chat_model(model, settings())
            return _configured_context_window(model, chat), build_model_runtime_snapshot(model)

    with test_client() as client, model_test_server() as base:
        admin, workspace_id = activate_admin(client)
        headers = auth_headers(admin)
        models = models_url(workspace_id)
        key = "detected_context_window_tokens"
        ModelTestHandler.model_list = [
            {"id": "another-model", "context_length": 1_048_576},
            {"id": "deepseek-flash", "max_model_len": 8192},
        ]
        payload = {
            **model_payload(base),
            "model_name": "deepseek-flash",
            "meta": {key: 999999},
        }
        created = client.post(models, headers=headers, json=payload)
        assert created.status_code == 201, created.text
        model = created.json()
        model_id = model["id"]
        target = f"{models}/{model_id}"
        assert model["context_window_tokens"] is None
        assert model["meta"][key] == 8192
        assert key not in model["request_params"]
        window, initial = asyncio.run(runtime_window(model_id))
        assert window == 8192
        assert initial["context_window_tokens"] == window
        for changes, expected in [
            ({"name": "Renamed"}, 8192),
            ({"context_window_tokens": 16384}, 16384),
            ({"context_window_tokens": None}, 8192),
        ]:
            updated = client.patch(target, headers=headers, json=changes)
            assert updated.status_code == 200, updated.text
            assert asyncio.run(runtime_window(model_id))[0] == expected
        assert len(ModelTestHandler.calls) == 1
        assert ModelTestHandler.model_list_requests == ["/v1/models"]

        ModelTestHandler.model_list = [{"id": "new-model", "context_length": 131072}]
        changed = client.patch(target, headers=headers, json={"model_name": "new-model"})
        assert changed.json()["meta"][key] == 131072
        assert asyncio.run(runtime_window(model_id))[0] == 131072
        ModelTestHandler.model_list = []
        changed = client.patch(
            target,
            headers=headers,
            json={"model_name": "another-deployment", "meta": {key: 999999}},
        )
        assert changed.status_code == 200, changed.text
        assert key not in changed.json()["meta"]
        assert asyncio.run(runtime_window(model_id))[0] == 65_536
        ModelTestHandler.fail_next = True
        failed = client.patch(target, headers=headers, json={"model_name": "invalid"})
        assert failed.status_code == 400, failed.text
        assert ModelTestHandler.model_list_requests == ["/v1/models"] * 3


def test_context_window_settings() -> None:
    async def snapshot(model_id: str) -> dict:
        async with get_session_factory()() as db:
            model = await db.get(RegisteredModel, model_id)
            assert model is not None
            return build_model_runtime_snapshot(model)

    async def seed_legacy_window(model_id: str, key: str) -> None:
        async with get_session_factory()() as db:
            model = await db.get(RegisteredModel, model_id)
            assert model is not None
            model.meta = {**model.meta, key: "32768"}
            await db.commit()

    with test_client() as client, model_test_server() as base_url:
        admin, workspace_id = activate_admin(client)
        headers = auth_headers(admin)
        models = models_url(workspace_id)
        payload = {
            **model_payload(base_url),
            "context_window_tokens": 65_536,
            "image_inputs": True,
            "request_params": {"max_tokens": 1024},
            "rate_limits": {"rpm": 20},
        }
        for value in (True, "8192", 8192.0, 4095, 2_000_001):
            rejected = client.post(
                models, headers=headers, json={**payload, "context_window_tokens": value}
            )
            assert rejected.status_code == 422, rejected.text
        vision = client.post(
            models,
            headers=headers,
            json={**payload, "model_type": "VISION", "rate_limits": None},
        )
        assert vision.status_code == 422, vision.text
        assert not ModelTestHandler.calls

        created = client.post(models, headers=headers, json=payload)
        assert created.status_code == 201, created.text
        registered = created.json()
        model_id = registered["id"]
        url = f"{models}/{model_id}"
        assert registered["context_window_tokens"] == 65_536
        assert registered["meta"]["context_window_tokens"] == 65_536
        frozen = asyncio.run(snapshot(model_id))
        assert frozen["context_window_tokens"] == 65_536
        asyncio.run(assert_registered_model_runtime_call(model_id, "LLM"))
        assert all(
            "context_window_tokens" not in call["body"] for call in ModelTestHandler.calls
        )

        calls = len(ModelTestHandler.calls)
        invalid = client.patch(url, headers=headers, json={"context_window_tokens": 4095})
        assert invalid.status_code == 422, invalid.text
        form = {
            **{key: value for key, value in payload.items() if key != "meta"},
            "credential": {"api_base": base_url},
            "context_window_tokens": 2_000_000,
        }
        for changes in (form, {"name": "New name", "context_window_tokens": 4096}):
            updated = client.patch(url, headers=headers, json=changes)
            assert updated.status_code == 200, updated.text
            assert updated.json()["context_window_tokens"] == changes["context_window_tokens"]
            assert updated.json()["meta"] == {
                **registered["meta"],
                "context_window_tokens": changes["context_window_tokens"],
            }
            assert asyncio.run(snapshot(model_id))["fingerprint"] != frozen["fingerprint"]
        cleared = client.patch(url, headers=headers, json={"context_window_tokens": None})
        assert cleared.status_code == 200, cleared.text
        assert cleared.json()["context_window_tokens"] is None
        assert "context_window_tokens" not in cleared.json()["meta"]
        automatic = asyncio.run(snapshot(model_id))
        assert "context_window_tokens" not in automatic

        for key in ("context_window", "max_input_tokens"):
            asyncio.run(seed_legacy_window(model_id, key))
            legacy = client.get(models, headers=headers)
            assert legacy.json()[0]["context_window_tokens"] == 32768
            assert asyncio.run(snapshot(model_id))["context_window_tokens"] == 32768
            cleared = client.patch(url, headers=headers, json={"context_window_tokens": None})
            assert cleared.status_code == 200, cleared.text
            assert cleared.json()["context_window_tokens"] is None
            assert key not in cleared.json()["meta"]
            assert cleared.json()["meta"]["source"] == "test"
            assert asyncio.run(snapshot(model_id)) == automatic
        assert len(ModelTestHandler.calls) == calls

        legacy_input = client.patch(
            url, headers=headers, json={"meta": {"context_window": 32768}}
        )
        assert legacy_input.json()["meta"]["context_window_tokens"] == 32768
        assert legacy_input.json()["meta"]["source"] == "test"
        assert len(ModelTestHandler.calls) == calls
        unrelated = client.patch(url, headers=headers, json={"meta": {"source": "new"}})
        assert unrelated.json()["context_window_tokens"] == 32768
        replaced = client.patch(url, headers=headers, json={"model_name": "deepseek-flash"})
        assert replaced.json()["context_window_tokens"] is None


def test_edit_models_bound_to_agent() -> None:
    with test_client() as client, model_test_server() as base_url:
        admin, workspace_id = activate_admin(client)
        headers = auth_headers(admin)
        models = models_url(workspace_id)
        main = client.post(models, headers=headers, json=model_payload(base_url))
        main.raise_for_status()
        main_id = main.json()["id"]
        recording_model = {
            **model_payload(f"{base_url}/v1"),
            "name": "Speech",
            "provider": "model_custom_provider",
            "provider_type": "openai_compatible",
            "model_type": "STT",
            "model_name": "recording",
        }
        unsupported = client.post(
            models, headers=headers, json={**recording_model, "provider": "model_xf_provider"}
        )
        assert unsupported.status_code == 422, unsupported.text
        assert unsupported.json()["detail"] == "Model type is not supported by this provider."
        speech = client.post(models, headers=headers, json=recording_model)
        speech.raise_for_status()
        assert ModelTestHandler.calls[-1]["path"] == "/v1/audio/transcriptions"
        assert ModelTestHandler.calls[-1]["body"]["multipart_bytes"] > 32000
        speech_id = speech.json()["id"]
        agents = f"/api/v1/workspaces/{workspace_id}/agents"
        agent = client.post(
            agents,
            headers=headers,
            json={
                "name": "Bound models",
                "model_id": main_id,
                "interaction_config": {
                    "stt_type": "RECORDING",
                    "stt_model_id": speech_id,
                },
            },
        )
        agent.raise_for_status()
        agent_url = f"{agents}/{agent.json()['id']}"
        published = client.patch(agent_url, headers=headers, json={"published": True})
        published.raise_for_status()

        main_url = f"{models}/{main_id}"
        rotated = client.patch(
            main_url,
            headers=headers,
            json={"credential": {"api_key": "updated-key-5678"}},
        )
        assert rotated.status_code == 200, rotated.text
        assert rotated.json()["credential"]["api_key"] == "****5678"
        changed = client.patch(
            main_url, headers=headers, json={"model_name": "deepseek-flash"}
        )
        assert changed.status_code == 200, changed.text
        assert changed.json()["id"] == main_id
        ModelTestHandler.fail_next = True
        rejected = client.patch(
            main_url, headers=headers, json={"credential": {"api_key": "invalid"}}
        )
        assert rejected.status_code == 400, rejected.text
        asyncio.run(assert_registered_model_runtime_call(main_id, "LLM"))
        assert ModelTestHandler.calls[-1]["body"]["model"] == "deepseek-flash"
        assert ModelTestHandler.calls[-1]["authorization"] == "Bearer updated-key-5678"

        speech_url = f"{models}/{speech_id}"
        calls = len(ModelTestHandler.calls)
        duplicate = client.patch(speech_url, headers=headers, json={"name": main.json()["name"]})
        assert duplicate.status_code == 409, duplicate.text
        renamed = client.patch(speech_url, headers=headers, json={"name": "Dictation"})
        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["name"] == "Dictation"
        assert renamed.json()["credential"] == speech.json()["credential"]
        assert renamed.json()["meta"] == speech.json()["meta"]
        assert len(ModelTestHandler.calls) == calls

        # A full edit form also resubmits the unchanged URL without the key.
        form = {
            "visibility": "workspace",
            "name": "Meeting notes",
            "provider": "model_custom_provider",
            "provider_type": "openai_compatible",
            "model_type": "STT",
            "model_name": "recording",
            "credential": {"api_base": f"{base_url}/v1"},
            "status": "active",
            "request_params": {},
        }
        renamed = client.patch(speech_url, headers=headers, json=form)
        assert renamed.status_code == 200, renamed.text
        assert renamed.json()["name"] == "Meeting notes"
        assert len(ModelTestHandler.calls) == calls

        replaced = client.patch(
            speech_url,
            headers=headers,
            json={
                "provider": "model_openai_provider",
                "model_type": "STT",
                "model_name": "whisper-1",
                "credential": {"api_base": f"{base_url}/v1", "api_key": "speech-key-1234"},
            },
        )
        assert replaced.status_code == 200, replaced.text
        assert replaced.json()["id"] == speech_id
        assert replaced.json()["model_type"] == "STT"
        assert replaced.json()["model_name"] == "whisper-1"
        assert replaced.json()["credential"]["api_key"] == "****1234"
        assert ModelTestHandler.calls[-1]["authorization"] == "Bearer speech-key-1234"
        ModelTestHandler.fail_next = True
        failed = client.patch(
            speech_url,
            headers=headers,
            json={"name": "New name", "credential": {"api_key": "wrong-key-9999"}},
        )
        assert failed.status_code == 400, failed.text
        assert failed.json()["detail"] == "Model test failed with provider status 401: invalid credentials."
        assert ModelTestHandler.calls[-1]["authorization"] == "Bearer wrong-key-9999"
        unchanged = next(m for m in client.get(models, headers=headers).json() if m["id"] == speech_id)
        assert unchanged["name"] == "Meeting notes"
        assert unchanged["credential"]["api_key"] == "****1234"
        for url in (agent_url, f"/api/v1/public/agents/{agent.json()['id']}"):
            count = len(ModelTestHandler.calls)
            transcribed = client.post(
                f"{url}/speech",
                headers={**headers, "Content-Type": "application/octet-stream"},
                content=ModelTestHandler.recording,
            )
            assert transcribed.status_code == 200, transcribed.text
            assert transcribed.json() == {"text": "recorded text"}
            assert len(ModelTestHandler.calls) == count + 1
            assert ModelTestHandler.calls[-1]["authorization"] == "Bearer speech-key-1234"
        conflict = client.patch(
            speech_url, headers=headers, json={"model_type": "LLM"}
        )
        assert conflict.status_code == 409, conflict.text
        assert conflict.json()["detail"] == "Cannot change the type of a model in use."
        for url in (main_url, speech_url):
            deleted = client.delete(url, headers=headers)
            assert deleted.status_code == 409, deleted.text
            assert deleted.json()["detail"] == "Model is in use."
        saved = client.get(agent_url, headers=headers).json()
        assert saved["model_id"] == main_id
        assert saved["interaction_config"]["stt_model_id"] == speech_id
        assert saved["published"] and not saved["has_unpublished_changes"]


def test_delete_model_with_active_knowledge_reference() -> None:
    with test_client() as client, model_test_server() as model_base_url:
        admin_token, workspace_id = activate_admin(client)
        headers = auth_headers(admin_token)
        model = client.post(
            models_url(workspace_id),
            headers=headers,
            json={
                **model_payload(model_base_url),
                "name": "Active Embedding",
                "provider": "model_openai_provider",
                "provider_type": "openai_compatible",
                "model_type": "EMBEDDING",
                "model_name": "text-embedding-3-small",
            },
        )
        assert model.status_code == 201, model.text
        model_id = model.json()["id"]
        knowledge_base = client.post(
            f"/api/v1/workspaces/{workspace_id}/knowledge-bases",
            headers=headers,
            json={"name": "Active Knowledge", "embedding_model_id": model_id},
        )
        assert knowledge_base.status_code == 201, knowledge_base.text

        deleted = client.delete(
            models_url(workspace_id, f"/{model_id}"), headers=headers
        )
        assert deleted.status_code == 409, deleted.text
        assert deleted.json()["detail"] == "Model is in use."
        asyncio.run(
            assert_active_knowledge_model_preserved(knowledge_base.json()["id"], model_id)
        )


async def assert_reasoning_tool_round_trip() -> None:
    """Exercise the real SDK and serializers without a paid provider request."""
    for provider in ("openai_compatible", "deepseek"):
        for streaming in (False, True):
            requests = []

            async def handle(request):
                body = json.loads(request.content)
                requests.append(body)
                assistants = [m for m in body["messages"] if m["role"] == "assistant"]
                if assistants:
                    previous = assistants[-1]
                    assert previous.get("reasoning_content") == "Inspect the weather."
                    tool_result = next(
                        m for m in body["messages"] if m["role"] == "tool"
                    )
                    assert (
                        tool_result["tool_call_id"] == previous["tool_calls"][0]["id"]
                    )
                    message = {"role": "assistant", "content": "Sunny"}
                    finish_reason = "stop"
                else:
                    message = {
                        "role": "assistant",
                        "content": "",
                        "reasoning_content": "Inspect the weather.",
                        "tool_calls": [
                            {
                                "id": "call-1",
                                "type": "function",
                                "function": {"name": "weather", "arguments": "{}"},
                            }
                        ],
                    }
                    finish_reason = "tool_calls"
                response = {
                    "id": "reasoning-test",
                    "created": 0,
                    "model": "reasoning-model",
                    "object": "chat.completion",
                    "choices": [
                        {"index": 0, "message": message, "finish_reason": finish_reason}
                    ],
                }
                if not streaming:
                    return httpx.Response(200, json=response)
                if message.get("tool_calls"):
                    message["tool_calls"][0]["index"] = 0
                response["object"] = "chat.completion.chunk"
                response["choices"][0] = {
                    "index": 0,
                    "delta": message,
                    "finish_reason": finish_reason,
                }
                return httpx.Response(
                    200,
                    headers={"content-type": "text/event-stream"},
                    content=f"data: {json.dumps(response)}\n\ndata: [DONE]\n\n",
                )

            async with httpx.AsyncClient(
                transport=httpx.MockTransport(handle)
            ) as client:
                model = build_chat_model(
                    provider,
                    {"api_base": "https://example.invalid/v1", "api_key": "test"},
                    "reasoning-model",
                    request_params={"http_async_client": client},
                )
                executed = []
                events = []

                async def weather(arguments):
                    executed.append(arguments)
                    return AgentToolResult(content="Sunny", summary="Weather read")

                async def emit(event):
                    events.append(event)

                tool = create_agent_tool(
                    name="weather",
                    description="Read test weather",
                    parameters={"type": "object", "properties": {}},
                    execute=weather,
                )
                answer = await run_agent(
                    model,
                    [{"role": "user", "content": "Weather?"}],
                    [tool],
                    on_event=emit if streaming else None,
                )
                assert answer.content == "Sunny"
                assert executed == ["{}"]
                assert len(requests) == 2
                if streaming:
                    assert (
                        "".join(
                            event["delta"]
                            for event in events
                            if event["type"] == "reasoning_delta"
                        )
                        == "Inspect the weather."
                    )


def main() -> None:
    test_registered_chat_model_uses_configured_timeout()
    asyncio.run(assert_reasoning_tool_round_trip())
    assert_provider_factories()
    assert_provider_catalog_contract()
    with test_client() as client, model_test_server() as model_base_url:
        admin_token, workspace_id = activate_admin(client)
        asyncio.run(assert_openai_compatible_runtime(model_base_url))
        member_password = create_workspace_user(client, admin_token, workspace_id, "model-user")
        member_token = activate_user(client, "model-user", member_password, MEMBER_PASSWORD)

        provider_catalog = client.get("/api/v1/model-providers", headers=auth_headers(admin_token))
        assert provider_catalog.status_code == 200, provider_catalog.text
        catalog_by_provider = {
            item["provider"]: item for item in provider_catalog.json()
        }
        assert catalog_by_provider["model_deepseek_provider"]["provider_type"] == "deepseek"
        assert catalog_by_provider["model_anthropic_provider"]["provider_type"] == "anthropic"
        assert catalog_by_provider["model_aws_bedrock_provider"]["provider_type"] == "bedrock"
        assert catalog_by_provider["model_azure_provider"]["provider_type"] == "azure_openai"
        assert catalog_by_provider["model_gemini_provider"]["provider_type"] == "google_genai"
        assert catalog_by_provider["model_ollama_provider"]["provider_type"] == "ollama"
        assert "VISION" in catalog_by_provider["model_deepseek_provider"]["model_types"]
        assert catalog_by_provider["model_openai_provider"]["integration"] == {
            "adapter": "langchain-openai",
            "runtime_sdk": "openai",
            "provider_sdk": "openai",
            "api_protocol": "openai_chat_completions",
            "model_catalog": "static_recommendations",
            "docs_url": "https://developers.openai.com/api/docs/libraries",
            "models_url": "https://developers.openai.com/api/docs/models",
            "verified_at": "2026-09-10",
        }

        provider_model_types = client.get(
            "/api/v1/model-providers/model-types",
            headers=auth_headers(admin_token),
            params={"provider": "model_deepseek_provider"},
        )
        assert provider_model_types.status_code == 200, provider_model_types.text
        assert provider_model_types.json() == [
            {"key": "LLM", "value": "LLM"},
            {"key": "Vision", "value": "VISION"},
        ]

        provider_form = client.get(
            "/api/v1/model-providers/credential-form",
            headers=auth_headers(admin_token),
            params={"provider": "model_deepseek_provider"},
        )
        assert provider_form.status_code == 200, provider_form.text
        assert [item["field"] for item in provider_form.json()] == ["api_base", "api_key"]

        image_catalog = client.get(
            "/api/v1/model-providers",
            headers=auth_headers(admin_token),
            params={"model_type": "IMAGE"},
        )
        assert image_catalog.status_code == 200, image_catalog.text
        bases = {item["provider"]: item["default_api_base"] for item in image_catalog.json()}
        assert len(bases) == 18
        assert bases["model_docker_ai_provider"].endswith("/engines/diffusers/v1")
        assert bases["model_tencent_provider"] == bases["model_xf_provider"] == ""
        assert catalog_by_provider["model_docker_ai_provider"]["default_api_base"].endswith("/engines/v1")
        for provider, field, expected in (
            ("model_azure_provider", "api_version", "preview"),
            ("model_aws_bedrock_provider", "region_name", "us-west-2"),
        ):
            form = client.get(
                "/api/v1/model-providers/credential-form",
                headers=auth_headers(admin_token),
                params={"provider": provider, "model_type": "IMAGE"},
            )
            assert form.status_code == 200, form.text
            assert next(f["default_value"] for f in form.json() if f["field"] == field) == expected

        for provider, fields in (
            ("model_xf_provider", {"app_id", "api_key", "api_secret"}),
            ("model_tencent_provider", {"secret_id", "secret_key"}),
        ):
            form = client.get(
                "/api/v1/model-providers/credential-form",
                headers=auth_headers(admin_token),
                params={"provider": provider, "model_type": "IMAGE"},
            )
            assert form.status_code == 200, form.text
            assert {item["field"] for item in form.json()} == fields
            assert all(item["input_type"] == "PasswordInput" for item in form.json())

        custom_provider_form = client.get(
            "/api/v1/model-providers/credential-form",
            headers=auth_headers(admin_token),
            params={"provider": "model_custom_provider"},
        )
        assert custom_provider_form.status_code == 200, custom_provider_form.text
        assert custom_provider_form.json()[1]["field"] == "api_key"
        assert custom_provider_form.json()[1]["required"] is False

        bedrock_form = client.get(
            "/api/v1/model-providers/credential-form",
            headers=auth_headers(admin_token),
            params={"provider": "model_aws_bedrock_provider"},
        )
        assert bedrock_form.status_code == 200, bedrock_form.text
        assert [item["field"] for item in bedrock_form.json()] == [
            "region_name",
            "endpoint_url",
            "aws_access_key_id",
            "aws_secret_access_key",
            "aws_session_token",
        ]

        partial_aws_credentials = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={
                "name": "Invalid Bedrock",
                "provider": "model_aws_bedrock_provider",
                "provider_type": "bedrock",
                "model_type": "LLM",
                "model_name": "amazon.nova-test-v1:0",
                "credential": {
                    "region_name": "us-east-1",
                    "aws_access_key_id": "test",
                },
            },
        )
        assert partial_aws_credentials.status_code == 422, partial_aws_credentials.text

        empty = client.get(models_url(workspace_id), headers=auth_headers(admin_token))
        assert empty.status_code == 200, empty.text
        assert empty.json() == []

        vision_model = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={
                **model_payload(model_base_url),
                "name": "Vision Model",
                "model_type": "VISION",
                "model_name": "vision-test",
            },
        )
        assert vision_model.status_code == 201, vision_model.text
        vision_model_id = vision_model.json()["id"]
        vision_content = ModelTestHandler.calls[-1]["body"]["messages"][0]["content"]
        assert vision_content[0]["type"] == "text"
        assert vision_content[1]["image_url"]["url"].startswith(
            "data:image/png;base64,"
        )
        asyncio.run(assert_registered_model_runtime_call(vision_model_id, "VISION"))
        deleted_vision_model = client.delete(
            models_url(workspace_id, f"/{vision_model_id}"),
            headers=auth_headers(admin_token),
        )
        assert deleted_vision_model.status_code == 204

        check_image_registration(client, workspace_id, auth_headers(admin_token), model_base_url)
        calls_before_image_registration = len(ModelTestHandler.calls)
        image_model = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={
                "name": "Image Model",
                "provider": "model_openai_provider",
                "provider_type": "openai_compatible",
                "model_type": "IMAGE",
                "model_name": "gpt-image-1",
                "credential": {
                    "api_base": model_base_url,
                    "api_key": "sk-image-test",
                },
            },
        )
        assert image_model.status_code == 201, image_model.text
        assert len(ModelTestHandler.calls) == calls_before_image_registration
        assert image_model.json()["model_type"] == "IMAGE"
        assert client.delete(
            models_url(workspace_id, f"/{image_model.json()['id']}"),
            headers=auth_headers(admin_token),
        ).status_code == 204

        unsupported_image = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={**model_payload(model_base_url), "name": "DeepSeek Image", "model_type": "IMAGE"},
        )
        assert unsupported_image.status_code == 422

        invalid_url = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={**model_payload("not-a-url"), "name": "Bad Model"},
        )
        assert invalid_url.status_code == 422, invalid_url.text

        member_create_denied = client.post(
            models_url(workspace_id),
            headers=auth_headers(member_token),
            json={**model_payload(model_base_url), "visibility": "workspace"},
        )
        assert member_create_denied.status_code == 403, member_create_denied.text

        for stream_usage_supported in (False, True):
            ModelTestHandler.reject_stream_usage = not stream_usage_supported
            custom_model = client.post(
                models_url(workspace_id),
                headers=auth_headers(admin_token),
                json={
                    **model_payload(model_base_url),
                    "name": f"Custom Chat Usage {stream_usage_supported}",
                    "provider": "model_custom_provider",
                    "provider_type": "openai_compatible",
                    "model_name": "custom-chat",
                    "image_inputs": True,
                },
            )
            assert custom_model.status_code == 201, custom_model.text
            assert (
                custom_model.json()["meta"]["stream_usage_supported"]
                is stream_usage_supported
            )
            custom_model_id = custom_model.json()["id"]
            assert custom_model.json()["image_inputs"] is True
            asyncio.run(
                assert_registered_model_runtime_call(
                    custom_model_id,
                    "LLM",
                    expected_stream_usage=stream_usage_supported,
                )
            )
            assert ModelTestHandler.calls[-1]["body"].get("stream_options") == (
                {"include_usage": True} if stream_usage_supported else None
            )
            assert "image_inputs" not in ModelTestHandler.calls[-1]["body"]
            for changes, expected in (
                ({"image_inputs": False}, False),
                ({"status": "active"}, False),
                ({"image_inputs": None}, None),
            ):
                updated = client.patch(
                    models_url(workspace_id, f"/{custom_model_id}"),
                    headers=auth_headers(admin_token),
                    json=changes,
                )
                assert updated.status_code == 200, updated.text
                assert updated.json()["image_inputs"] is expected
                assert updated.json()["meta"]["source"] == "test"
            deleted_custom_model = client.delete(
                models_url(workspace_id, f"/{custom_model_id}"),
                headers=auth_headers(admin_token),
            )
            assert deleted_custom_model.status_code == 204
        asyncio.run(assert_model_count(0))

        ModelTestHandler.fail_next = True
        failed_test = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={**model_payload(model_base_url, "sk-bad-key-0000"), "name": "Bad Key Model"},
        )
        assert failed_test.status_code == 400, failed_test.text
        assert "401" in failed_test.json()["detail"]
        asyncio.run(assert_model_count(0))

        model = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={
                **model_payload(model_base_url),
                "request_params": {
                    "max_tokens": 4096,
                    "extra_body": {"enable_thinking": False},
                },
            },
        )
        assert model.status_code == 201, model.text
        model_payload_response = model.json()
        model_id = model_payload_response["id"]
        assert model_payload_response["api_base"] == model_base_url
        assert model_payload_response["credential"] == {
            "api_base": model_base_url,
            "api_key": "****1234",
        }
        assert model_payload_response["model_type"] == "LLM"
        assert model_payload_response["request_params"] == {
            "max_tokens": 4096,
            "extra_body": {"enable_thinking": False},
        }
        assert "currency" not in model_payload_response
        assert "supports_tool_calling" not in model_payload_response
        assert "model_params_form" not in model_payload_response
        assert "api_key" not in model_payload_response or model_payload_response["api_key"] != "sk-deepseek-test-1234"
        assert "api_key_ciphertext" not in model_payload_response
        assert ModelTestHandler.calls[-1]["path"] == "/v1/chat/completions"
        assert ModelTestHandler.calls[-1]["authorization"] == "Bearer sk-deepseek-test-1234"
        assert ModelTestHandler.calls[-1]["body"]["model"] == "deepseek-chat"
        assert ModelTestHandler.calls[-1]["body"]["messages"][0]["content"] == "Hello"
        asyncio.run(assert_model_api_key(model_id, "sk-deepseek-test-1234"))
        asyncio.run(assert_registered_model_runtime_call(model_id, "LLM"))
        assert ModelTestHandler.calls[-1]["path"] == "/v1/chat/completions"
        assert ModelTestHandler.calls[-1]["body"]["max_tokens"] == 4096
        assert ModelTestHandler.calls[-1]["body"]["enable_thinking"] is False

        # JSON numbers and booleans are different provider parameters.
        changed_params = {
            **model_payload_response["request_params"],
            "extra_body": {"enable_thinking": 0},
        }
        ModelTestHandler.fail_next = True
        rejected = client.patch(
            models_url(workspace_id, f"/{model_id}"),
            headers=auth_headers(admin_token),
            json={"name": "Renamed", "request_params": changed_params},
        )
        assert rejected.status_code == 400, rejected.text
        assert ModelTestHandler.calls[-1]["body"]["enable_thinking"] is not False

        duplicate_model = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json=model_payload(model_base_url),
        )
        assert duplicate_model.status_code == 409, duplicate_model.text

        same_base_model = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={**model_payload(model_base_url), "name": "DeepSeek Chat Backup"},
        )
        assert same_base_model.status_code == 201, same_base_model.text
        same_base_model_id = same_base_model.json()["id"]
        asyncio.run(assert_registered_model_runtime_call(same_base_model_id, "LLM"))
        assert ModelTestHandler.calls[-1]["body"]["max_tokens"] == 16384

        deleted_same_base_model = client.delete(
            models_url(workspace_id, f"/{same_base_model_id}"),
            headers=auth_headers(admin_token),
        )
        assert deleted_same_base_model.status_code == 204, deleted_same_base_model.text
        asyncio.run(assert_model_deleted(same_base_model_id))

        embedding_model = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={
                **model_payload(model_base_url),
                "name": "Embedding Model",
                "provider": "model_openai_provider",
                "provider_type": "openai_compatible",
                "model_type": "EMBEDDING",
                "model_name": "text-embedding-3-small",
            },
        )
        assert embedding_model.status_code == 201, embedding_model.text
        assert ModelTestHandler.calls[-1]["path"] == "/v1/embeddings"
        embedding_model_id = embedding_model.json()["id"]
        asyncio.run(assert_registered_model_runtime_call(embedding_model_id, "EMBEDDING"))
        assert ModelTestHandler.calls[-1]["path"] == "/v1/embeddings"
        deleted_embedding_model = client.delete(
            models_url(workspace_id, f"/{embedding_model_id}"),
            headers=auth_headers(admin_token),
        )
        assert deleted_embedding_model.status_code == 204, deleted_embedding_model.text
        asyncio.run(assert_model_deleted(embedding_model_id))

        reranker_model = client.post(
            models_url(workspace_id),
            headers=auth_headers(admin_token),
            json={
                **model_payload(model_base_url),
                "name": "Reranker Model",
                "provider": "model_custom_provider",
                "provider_type": "openai_compatible",
                "model_type": "RERANKER",
                "model_name": "custom-reranker",
            },
        )
        assert reranker_model.status_code == 201, reranker_model.text
        assert ModelTestHandler.calls[-1]["path"] == "/v1/rerank"
        reranker_model_id = reranker_model.json()["id"]
        asyncio.run(assert_registered_model_runtime_call(reranker_model_id, "RERANKER"))
        assert ModelTestHandler.calls[-1]["path"] == "/v1/rerank"
        deleted_reranker_model = client.delete(
            models_url(workspace_id, f"/{reranker_model_id}"),
            headers=auth_headers(admin_token),
        )
        assert deleted_reranker_model.status_code == 204, deleted_reranker_model.text
        asyncio.run(assert_model_deleted(reranker_model_id))

        member_list = client.get(models_url(workspace_id), headers=auth_headers(member_token))
        assert member_list.status_code == 200, member_list.text
        assert [item["name"] for item in member_list.json()] == ["DeepSeek Chat"]
        assert member_list.json()[0]["credential"]["api_key"] == "****1234"

        member_update_denied = client.patch(
            models_url(workspace_id, f"/{model_id}"),
            headers=auth_headers(member_token),
            json={"status": "disabled"},
        )
        assert member_update_denied.status_code == 403, member_update_denied.text

        updated_model = client.patch(
            models_url(workspace_id, f"/{model_id}"),
            headers=auth_headers(admin_token),
            json={"status": "disabled"},
        )
        assert updated_model.status_code == 200, updated_model.text
        assert updated_model.json()["status"] == "disabled"
        assert ModelTestHandler.calls[-1]["authorization"] == "Bearer sk-deepseek-test-1234"

        rotated_model_key = client.patch(
            models_url(workspace_id, f"/{model_id}"),
            headers=auth_headers(admin_token),
            json={"credential": {"api_key": "sk-deepseek-rotated-5678"}},
        )
        assert rotated_model_key.status_code == 200, rotated_model_key.text
        assert rotated_model_key.json()["credential"]["api_key"] == "****5678"
        assert ModelTestHandler.calls[-1]["authorization"] == "Bearer sk-deepseek-rotated-5678"
        asyncio.run(assert_model_api_key(model_id, "sk-deepseek-rotated-5678"))

        deleted = client.delete(
            models_url(workspace_id, f"/{model_id}"),
            headers=auth_headers(admin_token),
        )
        assert deleted.status_code == 204, deleted.text

        asyncio.run(assert_model_deleted(model_id))

        audit_logs = client.get("/api/v1/admin/audit-logs", headers=auth_headers(admin_token))
        assert audit_logs.status_code == 200, audit_logs.text
        actions = [item["action"] for item in audit_logs.json()]
        assert "model.create" in actions
        assert "model.update" in actions
        assert "model.delete" in actions

    test_auto_context_window()
    test_bailian_retrieval_models()
    test_context_window_settings()
    test_edit_models_bound_to_agent()
    test_delete_model_with_active_knowledge_reference()


if __name__ == "__main__":
    main()
