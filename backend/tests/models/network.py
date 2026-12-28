"""Member model connections cannot reach host/private networks or host credentials."""

import asyncio
import socket
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import httpx2
from fastapi import HTTPException

from app.adapters.llm.context_discovery import discover_context_window
from app.adapters.llm.network import (
    PUBLIC_ENDPOINT_CREDENTIAL,
    PublicAsyncBackend,
    PublicSyncBackend,
    _DeadlineStream,
    public_async_client,
    public_client,
    validate_member_connection,
)
from app.adapters.llm.response_limits import MAX_PROBE_BYTES, ResponseBudget
from app.adapters.llm.runtime import (
    build_chat_model,
    build_embeddings,
    build_reranker,
    test_model_connection,
)
from app.application.models.registry import test_registered_model
from app.infra.models.output import MAX_CONTEXT_WINDOW_TOKENS
from app.ports.llm import ModelProviderError


class ModelNetworkTests(unittest.TestCase):
    def test_private_and_mixed_dns_addresses_are_rejected(self):
        for addresses in (
            ("127.0.0.1",),
            ("169.254.169.254",),
            ("::1",),
            ("93.184.216.34", "10.0.0.2"),
        ):
            answers = [
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443))
                for address in addresses
            ]
            with patch(
                "app.adapters.llm.network.socket.getaddrinfo", return_value=answers
            ):
                with self.assertRaises(ModelProviderError):
                    validate_member_connection(
                        "openai_compatible",
                        {"api_base": "https://model.example.com"},
                        {},
                    )

    def test_credentials_and_transport_overrides_are_not_inherited(self):
        from fastapi import HTTPException

        from app.application.models.registry import normalize_model_request_params

        with self.assertRaisesRegex(ModelProviderError, "explicit AWS"):
            validate_member_connection("bedrock", {"region_name": "us-east-1"}, {})
        with self.assertRaisesRegex(ModelProviderError, "official regional"):
            validate_member_connection(
                "bedrock",
                {
                    "region_name": "us-east-1",
                    "endpoint_url": "https://evil.example.com",
                    "aws_access_key_id": "own",
                    "aws_secret_access_key": "own",
                },
                {},
            )
        for key in ("client_args", "http_options", "http_client", "vertexai"):
            with self.assertRaisesRegex(ModelProviderError, "override connection"):
                validate_member_connection("google_genai", {}, {key: {}})
        for key in ("credentials_profile_name", "bedrock_api_key", "openai_api_base"):
            with self.assertRaisesRegex(ModelProviderError, "override connection"):
                validate_member_connection("bedrock", {"region_name": "us-east-1", "aws_access_key_id": "own", "aws_secret_access_key": "own"}, {key: "evil"})
            with self.assertRaises(HTTPException) as exc_info:
                normalize_model_request_params({key: "evil"}, "chat")
            self.assertEqual(exc_info.exception.status_code, 422)

    def test_dns_is_checked_at_each_connection_and_only_validated_ips_are_used(self):
        from httpcore import SyncBackend

        with patch(
            "app.adapters.llm.network.public_addresses", return_value=("93.184.216.34",)
        ):
            with patch.object(
                SyncBackend, "connect_tcp", return_value="stream"
            ) as connect:
                self.assertEqual(
                    PublicSyncBackend().connect_tcp("model.example.com", 443), "stream"
                )
                self.assertEqual(connect.call_args.args[0], "93.184.216.34")
        with patch(
            "app.adapters.llm.network.public_addresses",
            side_effect=ModelProviderError("private"),
        ):
            with patch.object(SyncBackend, "connect_tcp") as connect:
                with self.assertRaises(ModelProviderError):
                    PublicSyncBackend().connect_tcp("model.example.com", 443)
                connect.assert_not_called()

    def test_public_reranker_rechecks_dns_after_endpoint_validation(self):
        credentials = {
            "api_base": "https://models.example.com",
            "api_key": "own-key",
            PUBLIC_ENDPOINT_CREDENTIAL: "true",
        }
        public_answer = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))
        ]
        private_answer = [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))
        ]
        with patch(
            "app.adapters.llm.network.socket.getaddrinfo",
            side_effect=[public_answer, private_answer],
        ) as resolve:
            validate_member_connection("openai_compatible", credentials, {})
            reranker = build_reranker("openai_compatible", credentials, "rerank")
            with self.assertRaisesRegex(ModelProviderError, "public network"):
                reranker.rerank("question", ["document"])
            self.assertEqual(resolve.call_count, 2)

    def test_public_reranker_preserves_request_and_results(self):
        import json

        import httpx

        results = [{"index": 0, "relevance_score": 0.9}]

        def respond(request):
            self.assertEqual(str(request.url), "https://models.example.com/v1/rerank")
            self.assertEqual(request.headers["authorization"], "Bearer own-key")
            self.assertEqual(
                json.loads(request.content),
                {"model": "rerank", "query": "question", "documents": ["document"]},
            )
            return httpx.Response(200, json={"results": results})

        reranker = build_reranker(
            "openai_compatible",
            {
                "api_base": "https://models.example.com",
                "api_key": "own-key",
                PUBLIC_ENDPOINT_CREDENTIAL: "true",
            },
            "rerank",
        )
        with patch(
            "app.adapters.llm.runtime.public_client",
            return_value=httpx.Client(transport=httpx.MockTransport(respond)),
        ), patch(
            "app.adapters.llm.runtime.httpx.Client",
            side_effect=AssertionError("Public reranker bypassed its checked transport."),
        ):
            self.assertEqual(reranker.rerank("question", ["document"]), results)

    def test_public_probe_rejects_oversize_and_encoded_responses_before_parsing(self):
        for content_encoding in ("identity", "gzip"):
            chunks_read = []
            closed = []

            def chunks():
                for chunk in (b"12345", b"67890", b"unused"):
                    chunks_read.append(chunk)
                    yield chunk

            class TestStream(httpx.SyncByteStream):
                def __iter__(self):
                    return chunks()

                def close(self):
                    closed.append(True)

            def respond(request):
                self.assertEqual(request.headers["accept-encoding"], "identity")
                return httpx.Response(
                    200, headers={"content-encoding": content_encoding}, stream=TestStream()
                )

            with patch("app.adapters.llm.response_limits.MAX_PROBE_BYTES", 8), patch(
                "app.adapters.llm.network.public_transport",
                return_value=httpx.MockTransport(respond),
            ):
                with self.assertRaises(ModelProviderError):
                    test_model_connection(
                        "openai_compatible",
                        {
                            "api_base": "https://models.example.com",
                            PUBLIC_ENDPOINT_CREDENTIAL: "true",
                        },
                        "embedding",
                        "EMBEDDING",
                    )
            self.assertTrue(closed)
            expected = [b"12345", b"67890"] if content_encoding == "identity" else []
            self.assertEqual(chunks_read, expected)

    def test_transport_timeout_preserves_the_registration_timeout_status(self):
        from fastapi import HTTPException

        from app.application.models.registry import run_model_test
        from app.ports.llm import ModelProviderTimeoutError

        with patch(
            "app.application.models.registry.test_model_connection",
            side_effect=ModelProviderTimeoutError("Model request timed out."),
        ):
            with self.assertRaises(HTTPException) as error:
                run_model_test("openai_compatible", {}, "test", "LLM")
        self.assertEqual(error.exception.status_code, 504)

    def test_probe_fallback_has_the_same_event_budget_and_closes(self):
        from app.ports.llm import ModelProviderStatusError

        closed = []

        def events():
            try:
                for _ in range(4):
                    yield SimpleNamespace(usage_metadata={})
            finally:
                closed.append(True)

        rejecting = MagicMock()
        rejecting.stream.side_effect = ModelProviderStatusError(422)
        fallback = MagicMock()
        fallback.stream.return_value = events()
        with patch("app.adapters.llm.runtime.MAX_PROBE_EVENTS", 2), patch(
            "app.adapters.llm.runtime.build_chat_model", side_effect=[rejecting, fallback]
        ):
            with self.assertRaisesRegex(ModelProviderError, "too many events"):
                test_model_connection("openai_compatible", {}, "test", "LLM")
        self.assertEqual(closed, [True])

    def test_probe_rejects_empty_stream_and_missing_ranking(self):
        with patch("app.adapters.llm.runtime.build_chat_model") as chat:
            chat.return_value.stream.return_value = iter(())
            with self.assertRaisesRegex(ModelProviderError, "response was invalid"):
                test_model_connection("openai_compatible", {}, "test", "LLM")
        with patch("app.adapters.llm.runtime.build_reranker") as reranker:
            reranker.return_value.rerank.return_value = []
            with self.assertRaisesRegex(ModelProviderError, "response was invalid"):
                test_model_connection("openai_compatible", {}, "test", "RERANKER")

    def test_reranker_bounds_regular_body_as_well_as_probe(self):
        def chunks():
            yield b'{"results":'
            yield b'[]}'
            self.fail("Read continued beyond response budget.")

        credentials = {
            "api_base": "https://models.example.com",
            PUBLIC_ENDPOINT_CREDENTIAL: "true",
        }
        with patch("app.adapters.llm.runtime.MAX_RERANK_BYTES", 12), patch(
            "app.adapters.llm.network.public_transport",
            return_value=httpx.MockTransport(lambda _: httpx.Response(200, content=chunks())),
        ):
            with self.assertRaisesRegex(ModelProviderError, "size limit"):
                build_reranker("openai_compatible", credentials, "rerank").rerank("q", ["d"])

    def test_socket_reads_share_the_deadline_across_tls(self):
        from app.ports.llm import ModelProviderTimeoutError

        stream = MagicMock()
        with patch("app.adapters.llm.response_limits.monotonic", side_effect=[0, 1, 3, 5]):
            bounded = _DeadlineStream(stream, ResponseBudget(32, 5))
            secure = bounded.start_tls(None, "public.example", 6)
            stream.start_tls.assert_called_once_with(None, "public.example", 4)
            secure.read(128, 6)
            stream.start_tls.return_value.read.assert_called_once_with(128, 2)
            with self.assertRaises(ModelProviderTimeoutError):
                secure.read(128)
            secure.close()
            stream.start_tls.return_value.close.assert_called_once()

    def test_async_backend_pins_tcp_and_clients_ignore_environment_proxies(self):
        from httpcore import AnyIOBackend

        async def run():
            with patch(
                "app.adapters.llm.network.public_addresses",
                return_value=("93.184.216.34",),
            ):
                with patch.object(
                    AnyIOBackend, "connect_tcp", new=AsyncMock(return_value="stream")
                ) as connect:
                    self.assertEqual(
                        await PublicAsyncBackend().connect_tcp(
                            "model.example.com", 443
                        ),
                        "stream",
                    )
                    self.assertEqual(connect.call_args.args[0], "93.184.216.34")
            for http in (httpx, httpx2):
                async with public_async_client(http=http) as client:
                    self.assertFalse(client.follow_redirects)
                    self.assertIsInstance(
                        client._transport.create()._pool._network_backend, PublicAsyncBackend
                    )
                    with self.assertRaises(ModelProviderError):
                        await client.get("http://127.0.0.1:9")

        asyncio.run(run())
        for http in (httpx, httpx2):
            with public_client(http=http) as client:
                self.assertFalse(client.follow_redirects)
                self.assertIsInstance(
                    client._transport.create()._pool._network_backend, PublicSyncBackend
                )
                with self.assertRaises(ModelProviderError):
                    client.get("http://127.0.0.1:9")

    def test_borrowed_http_transport_reuses_pool_until_lifecycle_shutdown(self):
        from app.infra.http_clients import (
            BorrowedAsyncHTTPTransport,
            close_http_clients,
        )

        async def run():
            responses = []

            def respond(request):
                responses.append(request.url.path)
                return httpx.Response(200)

            inner = httpx.MockTransport(respond)
            create = MagicMock(return_value=inner)
            with patch.object(inner, "aclose", new_callable=AsyncMock) as close:
                for path in ("/first", "/second"):
                    async with httpx.AsyncClient(
                        transport=BorrowedAsyncHTTPTransport("test-borrowed", create)
                    ) as caller:
                        await caller.get(f"https://example.com{path}")
                create.assert_called_once()
                close.assert_not_awaited()
                await close_http_clients()
                close.assert_awaited_once()
            self.assertEqual(responses, ["/first", "/second"])

        asyncio.run(run())

    def test_httpx2_probes_enforce_the_response_budget(self):
        def respond(request):
            self.assertEqual(request.headers["accept-encoding"], "identity")
            return httpx2.Response(200, stream=httpx2.ByteStream(b"too large"))

        with httpx2.Client(
            transport=httpx2.MockTransport(respond),
            event_hooks=ResponseBudget(4, 5).hooks(),
        ) as client:
            with self.assertRaisesRegex(ModelProviderError, "exceeds the size limit"):
                client.get("https://models.example.com")

    def test_every_supported_sdk_uses_hardened_transports(self):
        credentials = {
            "api_base": "https://models.example.com",
            "api_key": "own-key",
            "azure_endpoint": "https://models.example.com",
            "api_version": "2024-10-21",
            PUBLIC_ENDPOINT_CREDENTIAL: "true",
        }
        for provider, name in (
            ("openai_compatible", "chat"),
            ("deepseek", "deepseek-chat"),
            ("azure_openai", "chat"),
        ):
            model = build_chat_model(provider, credentials, name)
            self.assertIsInstance(
                model.http_client._transport.create()._pool._network_backend, PublicSyncBackend
            )
            self.assertIsInstance(
                model.http_async_client._transport.create()._pool._network_backend,
                PublicAsyncBackend,
            )
            model.http_client.close()
            asyncio.run(model.http_async_client.aclose())
        anthropic = build_chat_model("anthropic", credentials, "claude-test")
        self.assertIsInstance(
            anthropic._client._client._transport.create()._pool._network_backend,
            PublicSyncBackend,
        )
        self.assertIsInstance(anthropic._client._client, httpx2.Client)
        self.assertIsInstance(anthropic._async_client._client, httpx2.AsyncClient)
        self.assertIsInstance(
            anthropic._async_client._client._transport.create()._pool._network_backend,
            PublicAsyncBackend,
        )
        anthropic._client.close()
        asyncio.run(anthropic._async_client.close())
        google = build_chat_model("google_genai", credentials, "gemini-test")
        self.assertIsInstance(
            google.client._api_client._httpx_client._transport.create()._pool._network_backend,
            PublicSyncBackend,
        )
        google.client.close()
        asyncio.run(google.client.aio.aclose())
        ollama = build_chat_model("ollama", credentials, "chat")
        self.assertIsInstance(
            ollama._client._client._transport.create()._pool._network_backend, PublicSyncBackend
        )
        self.assertIsInstance(
            ollama._async_client._client._transport.create()._pool._network_backend,
            PublicAsyncBackend,
        )
        ollama._client._client.close()
        asyncio.run(ollama._async_client._client.aclose())
        for provider in ("openai_compatible", "azure_openai", "google_genai", "ollama"):
            embedding = build_embeddings(provider, credentials, "embedding")._delegate
            if provider in {"openai_compatible", "azure_openai"}:
                client = embedding.http_client
            elif provider == "google_genai":
                client = embedding.client._api_client._httpx_client
            else:
                client = embedding._client._client
            self.assertIsInstance(
                client._transport.create()._pool._network_backend, PublicSyncBackend
            )
            client.close()
        self.assertTrue(
            build_reranker(
                "openai_compatible", credentials, "rerank"
            ).public_endpoint_only
        )

    def test_request_params_and_url_credentials_reject_transport_injection(self):
        from fastapi import HTTPException

        from app.application.models.registry import (
            normalize_model_request_params,
            normalize_url_credential,
        )

        for key in ("http_client", "http_options", "vertexai", "openai_proxy"):
            with self.assertRaises(HTTPException) as exc_info:
                normalize_model_request_params({key: "evil"}, "LLM")
            self.assertEqual(exc_info.exception.status_code, 422)

        for bad_url in (
            "https://user:pass@models.example.com/v1",
            "https://models.example.com/v1?token=secret",
            "https://models.example.com/v1#frag",
            "https://models.example.com\\evil",
        ):
            with self.assertRaises(HTTPException) as exc_info:
                normalize_url_credential(bad_url, "api_base")
            self.assertEqual(exc_info.exception.status_code, 422)

        google_chat = build_chat_model("google_genai", {"api_key": "own-key"}, "gemini-test")
        self.assertFalse(google_chat.client._api_client.vertexai)
        google_chat.client.close()
        asyncio.run(google_chat.client.aio.aclose())


class ContextDiscoveryTests(unittest.IsolatedAsyncioTestCase):
    async def lookup(
        self, response, *, provider="openai_compatible", name="chat", path=""
    ):
        requests = []

        def handle(request):
            requests.append(request)
            if isinstance(response, BaseException):
                raise response
            return response

        client = httpx.AsyncClient(
            transport=httpx.MockTransport(handle), follow_redirects=True
        )
        credentials = {
            "api_base": f"https://models.example:8443{path}",
            "api_key": "test-key",
            PUBLIC_ENDPOINT_CREDENTIAL: "true",
        }
        with patch(
            "app.adapters.llm.context_discovery.public_async_client",
            return_value=client,
        ):
            window = await discover_context_window(provider, credentials, name)
        self.assertTrue(client.is_closed)
        self.assertEqual(len(requests), 1)
        request = requests[0]
        self.assertEqual(request.method, "GET")
        self.assertEqual(request.content, b"")
        self.assertEqual(request.headers["accept-encoding"], "identity")
        return window, request

    async def test_exact_id_same_origin_and_conservative_limits(self):
        response = httpx.Response(
            200,
            json={
                "data": [
                    {"id": "CHAT", "context_length": 512},
                    {"id": "chat-pro", "max_model_len": 1024},
                    {"id": "chat", "context_length": 131072, "max_model_len": 65536},
                    {"id": "chat", "top_provider": {"context_length": 32768}},
                ]
            },
        )
        window, request = await self.lookup(response, path="/custom/v2/")
        self.assertEqual(window, 32768)
        self.assertEqual(
            str(request.url), "https://models.example:8443/custom/v2/models"
        )
        self.assertEqual(request.headers["authorization"], "Bearer test-key")

        for field in (
            "max_model_len",
            "max_input_tokens",
            "context_window",
            "context_window_tokens",
        ):
            result, request = await self.lookup(
                httpx.Response(200, json={"data": [{"id": "chat", field: 3_000_000}]}),
                provider="deepseek",
            )
            self.assertEqual(result, MAX_CONTEXT_WINDOW_TOKENS)
            self.assertEqual(str(request.url), "https://models.example:8443/v1/models")

    async def test_ollama_loaded_instances_prefer_exact_tag_and_preserve_small_windows(
        self,
    ):
        models = [
            {"model": "chat:latest", "context_length": 8192},
            {"name": "chat:8b", "context_length": 2048},
        ]
        for name, expected in (("chat", 8192), ("chat:8b", 2048), ("chat:7b", None)):
            window, request = await self.lookup(
                httpx.Response(200, json={"models": models}),
                provider="ollama",
                name=name,
            )
            self.assertEqual(window, expected)
            self.assertEqual(str(request.url), "https://models.example:8443/api/ps")
            self.assertNotIn("authorization", request.headers)
        models.append({"model": "chat", "context_length": 1024})
        result, _ = await self.lookup(
            httpx.Response(200, json={"models": models}), provider="ollama"
        )
        self.assertEqual(result, 1024)

    async def test_unavailable_invalid_or_oversized_catalog_returns_none(self):
        class Oversized(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b" " * MAX_PROBE_BYTES
                yield b'{"data":[{"id":"chat","context_length":8192}]}'
                raise AssertionError("Reader did not stop at the size limit.")

        for response in (
            httpx.Response(302, headers={"location": "https://other.example/"}),
            httpx.Response(404),
            httpx.Response(200, stream=Oversized()),
            httpx.Response(
                200, headers={"content-encoding": "gzip"}, stream=Oversized()
            ),
            httpx.Response(200, headers={"content-length": str(MAX_PROBE_BYTES + 1)}),
            httpx.Response(200, content=b"not json"),
            httpx.Response(200, json={"error": {"message": "failed"}}),
            httpx.Response(200, json={"data": {}}),
            httpx.Response(
                200,
                json={
                    "data": [
                        None,
                        {"id": "other", "context_length": 12345},
                        {
                            "id": "chat",
                            "max_tokens": 4096,
                            "max_output_tokens": 512,
                            "usage": {"total_tokens": 1024},
                            "context_length": True,
                            "context_window": 4096.0,
                            "max_input_tokens": "8192",
                            "max_model_len": 0,
                            "context_window_tokens": -1,
                        },
                    ]
                },
            ),
            httpx.ReadTimeout("timeout"),
            ModelProviderError("private address"),
        ):
            window, _ = await self.lookup(response)
            self.assertIsNone(window)
        with self.assertRaises(asyncio.CancelledError):
            await self.lookup(asyncio.CancelledError())

    async def test_deadline_includes_body_reads(self):
        class Stalled(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b'{"data":'
                await asyncio.sleep(1)
                raise AssertionError("Reader ignored the discovery deadline.")

        with patch("app.adapters.llm.context_discovery._TIMEOUT", 0.01):
            result, _ = await self.lookup(httpx.Response(200, stream=Stalled()))
        self.assertIsNone(result)

    async def test_private_provider_without_key_and_unsupported_endpoints(self):
        async def handler(request):
            self.assertNotIn("authorization", request.headers)
            return httpx.Response(
                200, json={"data": [{"id": "chat", "context_length": 8192}]}
            )

        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        with patch(
            "app.adapters.llm.context_discovery.httpx.AsyncClient", return_value=client
        ) as create:
            for provider, base in (
                ("anthropic", "https://models.example"),
                ("deepseek", ""),
                ("ollama", "https://user:pass@models.example"),
                ("openai_compatible", "https://models.example?token=invalid"),
                ("openai_compatible", "https://models.example#frag"),
                ("openai_compatible", "https://models.example\\bad"),
            ):
                self.assertIsNone(
                    await discover_context_window(provider, {"api_base": base}, "chat")
                )
            create.assert_not_called()
            result = await discover_context_window(
                "openai_compatible", {"api_base": "http://localhost:8000"}, "chat"
            )
            self.assertEqual(result, 8192)
            create.assert_called_once_with(
                timeout=1.5, trust_env=False, follow_redirects=False
            )


class SpeechConnectionTests(unittest.IsolatedAsyncioTestCase):
    async def probe(self, provider, name, **credentials):
        return await test_registered_model(
            "openai_compatible",
            {"api_base": "https://speech.example/v1", "api_key": "private-key", **credentials},
            name, "STT", timeout_seconds=3, provider=provider,
        )

    async def test_recording_checks_response_and_never_returns_credentials(self):
        async def check(response):
            client = httpx.AsyncClient(transport=httpx.MockTransport(lambda _: response))
            with patch("app.adapters.llm.speech_recording.public_async_client", return_value=client):
                return await self.probe(
                    "model_openai_provider", "whisper-1",
                    **{PUBLIC_ENDPOINT_CREDENTIAL: "true"},
                )

        self.assertEqual(await check(httpx.Response(200, json={"text": ""})), {})
        for response, expected in (
            (httpx.Response(401, json={"error": {"message": "Bearer private-key"}}), "401"),
            (httpx.Response(403), "403"),
            (httpx.Response(429, json={"error": {"code": "insufficient_quota"}}), "quota"),
            (httpx.Response(200, json={"code": "ModelNotFound", "text": ""}), "model not found"),
            (httpx.Response(200, json={"err_no": 3302, "text": ""}), "3302"),
            (httpx.Response(200, headers={"X-Api-Status-Code": "45000030"}), "45000030"),
            (httpx.Response(200, json={"error": "bad", "text": "ignored"}), "rejected"),
            (httpx.Response(200, json={"text": None}), "invalid response"),
            (httpx.Response(200, content=b"<html>private-key</html>"), "invalid response"),
            (httpx.Response(200, content=b" " * 262145), "size limit"),
        ):
            with self.subTest(expected=expected), self.assertRaises(HTTPException) as caught:
                await check(response)
            self.assertEqual(caught.exception.status_code, 400)
            self.assertIn(expected, caught.exception.detail)
            self.assertNotIn("private-key", caught.exception.detail)

    async def test_unsupported_recording_model_is_rejected_before_connecting(self):
        with patch("app.adapters.llm.speech_recording.httpx.AsyncClient") as client:
            with self.assertRaises(HTTPException) as mismatch:
                await self.probe("aliyun_bai_lian_model_provider", "unknown-asr")
            self.assertIn("unsupported speech model", mismatch.exception.detail)
            client.assert_not_called()

    async def test_recording_timeout(self):
        def slow(request):
            raise httpx.ReadTimeout("private-key")

        client = httpx.AsyncClient(transport=httpx.MockTransport(slow))
        with patch("app.adapters.llm.speech_recording.httpx.AsyncClient", return_value=client):
            with self.assertRaises(HTTPException) as timeout:
                await self.probe("model_openai_provider", "whisper-1")
            self.assertEqual(timeout.exception.status_code, 504)


if __name__ == "__main__":
    unittest.main()
