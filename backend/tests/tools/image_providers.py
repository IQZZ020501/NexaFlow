"""Registered image providers with simulated HTTP and Bedrock responses."""

import base64
import io
import json
import unittest
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from PIL import Image

from app.adapters.llm import image, image_content, image_native, image_signing
from app.adapters.llm.providers.images import BAILIAN
from app.domain.models.runtime import (
    build_model_runtime_snapshot,
    require_model_runtime_snapshot,
)
from app.ports.llm import (
    PUBLIC_ENDPOINT_CREDENTIAL,
    ModelProviderError,
    ModelProviderStatusError,
    ModelProviderTimeoutError,
    resolve_image_options,
    validate_image_configuration,
)

ENCODED = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
PNG = base64.b64decode(ENCODED)
URL = "https://cdn.example.test/result.png?signature=fixture"
EMBEDDED = {"data": [{"b64_json": ENCODED}]}


class NativeImageTests(unittest.IsolatedAsyncioTestCase):
    async def generate(
        self,
        provider,
        name,
        response=EMBEDDED,
        *,
        credentials=None,
        params=None,
        size="9:16",
        resolution="1K",
        quality="auto",
        download=PNG,
    ):
        self.requests = []

        def send(request):
            self.requests.append(request)
            if request.method == "GET":
                self.assertEqual(len(self.requests), 2)
                for key in ("authorization", "cookie", "api-key", "x-goog-api-key"):
                    self.assertNotIn(key, request.headers)
                if isinstance(download, httpx.Response):
                    return download
                return httpx.Response(200, content=download)
            self.assertEqual(request.method, "POST")
            self.assertEqual(len(self.requests), 1)
            if isinstance(response, Exception):
                raise response
            if isinstance(response, httpx.Response):
                return response
            return httpx.Response(
                200, json=response, headers={"set-cookie": "id=fixture"}
            )

        options = resolve_image_options(
            name, size, resolution, quality, provider=provider
        )
        with (
            patch.object(
                image,
                "_registered_model_credentials",
                return_value={
                    PUBLIC_ENDPOINT_CREDENTIAL: "true",
                    **(
                        credentials
                        if credentials is not None
                        else {
                            "api_base": "https://model.example.test/v1",
                            "api_key": "key",
                        }
                    ),
                },
            ),
            patch.object(
                image_content,
                "shared_public_transport",
                return_value=httpx.MockTransport(send),
            ),
        ):
            return await image.generate_registered_image(
                SimpleNamespace(
                    provider=provider,
                    model_name=name,
                    meta={"request_params": params or {}},
                ),
                SimpleNamespace(model_request_timeout_seconds=60),
                "青山",
                options,
            )

    async def test_bailian_regional_endpoints_and_payloads(self):
        root = "https://workspace.cn-beijing.maas.aliyuncs.com/prefix"
        credentials = {"api_base": root + "/compatible-mode/v1", "api_key": "key"}
        self.assertEqual(
            await self.generate(
                BAILIAN,
                "qwen-image-3.5",
                credentials=credentials,
                size="auto",
                resolution="auto",
                params={"extra_body": {"seed": 7}},
            ),
            PNG,
        )
        (post,) = self.requests
        self.assertEqual(str(post.url), root + "/compatible-mode/v1/images/generations")
        self.assertEqual(post.headers["authorization"], "Bearer key")
        self.assertEqual(
            json.loads(post.content),
            {
                "model": "qwen-image-3.5",
                "prompt": "青山",
                "size": "auto",
                "seed": 7,
                "n": 1,
                "response_format": "b64_json",
            },
        )

        for name in ("qwen-image-2.0-pro", "wan2.7-image"):
            parts = [{"text": "description"}, {"image": URL}]
            payload = {"output": {"choices": [{"message": {"content": parts}}]}}
            self.assertEqual(
                await self.generate(
                    BAILIAN,
                    name,
                    payload,
                    credentials=credentials,
                    params={"watermark": True},
                ),
                PNG,
            )
            post, get = self.requests
            self.assertEqual(
                str(post.url),
                root + "/api/v1/services/aigc/multimodal-generation/generation",
            )
            self.assertEqual(
                json.loads(post.content),
                {
                    "model": name,
                    "input": {
                        "messages": [{"role": "user", "content": [{"text": "青山"}]}]
                    },
                    "parameters": {"n": 1, "size": "864*1536", "watermark": True},
                },
            )
            self.assertEqual(str(get.url), URL)

    async def test_gemini_skips_thoughts_and_azure_uses_deployment(self):
        parts = [
            {"text": "description"},
            {
                "thought": True,
                "inlineData": {"mimeType": "image/png", "data": "invalid"},
            },
            {"inlineData": {"mimeType": "image/png", "data": ENCODED}},
        ]
        self.assertEqual(
            await self.generate(
                "model_gemini_provider",
                "models/gemini-3.1-flash-lite-image",
                {"candidates": [{"content": {"parts": parts}}]},
                credentials={"api_key": "key"},
            ),
            PNG,
        )
        (post,) = self.requests
        self.assertEqual(
            str(post.url),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-image:generateContent",
        )
        self.assertNotIn("authorization", post.headers)
        self.assertEqual(post.headers["x-goog-api-key"], "key")
        self.assertEqual(
            json.loads(post.content),
            {
                "contents": [{"role": "user", "parts": [{"text": "青山"}]}],
                "generationConfig": {
                    "responseModalities": ["IMAGE"],
                    "imageConfig": {"aspectRatio": "9:16", "imageSize": "1K"},
                },
            },
        )

        self.assertEqual(
            await self.generate(
                "model_azure_provider",
                "production",
                credentials={
                    "azure_endpoint": "https://demo.openai.azure.com/openai/v1/",
                    "api_version": "preview",
                    "api_key": "key",
                },
                quality="medium",
            ),
            PNG,
        )
        (post,) = self.requests
        self.assertEqual(
            str(post.url),
            "https://demo.openai.azure.com/openai/v1/images/generations?api-version=preview",
        )
        self.assertNotIn("authorization", post.headers)
        self.assertEqual(post.headers["api-key"], "key")
        self.assertEqual(
            json.loads(post.content),
            {
                "model": "production",
                "prompt": "青山",
                "size": "864x1536",
                "n": 1,
                "quality": "medium",
                "output_format": "png",
            },
        )

    async def test_fixed_sizes_and_separate_downloads(self):
        for provider, name, base, path, expected, key, result in (
            (
                "model_siliconflow_provider",
                "Qwen/Qwen-Image",
                "/v1",
                "/v1",
                "928x1664",
                "image_size",
                "images",
            ),
            (
                "model_siliconflow_provider",
                "OpenMOSS-Team/MOSS-Image",
                "/v1",
                "/v1",
                "768x1344",
                "image_size",
                "images",
            ),
            (
                "model_zhipu_provider",
                "glm-image",
                "/api/paas/v4",
                "/api/paas/v4",
                "864x1536",
                "size",
                "data",
            ),
            (
                "model_wenxin_provider",
                "musesteamer-air-image",
                "/v2",
                "/v2/musesteamer",
                "720x1280",
                "size",
                "data",
            ),
        ):
            with self.subTest(provider=provider, name=name):
                url = (
                    "http://cdn.bcebos.com/image"
                    if name == "musesteamer-air-image"
                    else URL
                )
                self.assertEqual(
                    await self.generate(
                        provider,
                        name,
                        {result: [{"url": url}]},
                        credentials={
                            "api_base": "https://model.example.test" + base,
                            "api_key": "key",
                        },
                    ),
                    PNG,
                )
                post, get = self.requests
                self.assertEqual(post.url.path, path + "/images/generations")
                self.assertEqual(
                    json.loads(post.content),
                    {"model": name, "prompt": "青山", key: expected},
                )
                self.assertEqual(str(get.url), url.replace("http://", "https://"))

    async def test_seedream_and_deployed_models(self):
        seedream = {
            "response_format": "b64_json",
            "sequential_image_generation": "disabled",
        }
        embedded = {"response_format": "b64_json", "n": 1}
        for provider, name, base, path, extra in (
            (
                "model_volcanic_engine_provider",
                "doubao-seedream-5-5-261028",
                "/api/v3",
                "/api/v3",
                {**seedream, "output_format": "png"},
            ),
            (
                "model_volcanic_engine_provider",
                "ep-example",
                "/api/v3",
                "/api/v3",
                seedream,
            ),
            ("model_regolo_provider", "Qwen-Image", "/v1", "/v1", {"n": 1}),
            (
                "model_docker_ai_provider",
                "diffusion",
                "/engines/v1",
                "/engines/diffusers/v1",
                {},
            ),
            (
                "model_vllm_provider",
                "custom",
                "/v1/images/generations",
                "/v1",
                embedded,
            ),
            ("model_xinference_provider", "model-uid", "", "/v1", embedded),
        ):
            with self.subTest(provider=provider, name=name):
                self.assertEqual(
                    await self.generate(
                        provider,
                        name,
                        credentials={"api_base": "https://example.test" + base},
                    ),
                    PNG,
                )
                (post,) = self.requests
                self.assertNotIn("authorization", post.headers)
                self.assertEqual(post.url.path, path + "/images/generations")
                self.assertEqual(
                    json.loads(post.content),
                    {"model": name, "prompt": "青山", "size": "864x1536", **extra},
                )

    async def test_tokenhub_routes_are_distinct_from_the_hunyuan_cloud_api(self):
        provider = "model_tencent_cloud_provider"
        credentials = {
            "api_base": "https://tokenhub.tencentmaas.com/v1",
            "api_key": "key",
        }
        self.assertEqual(
            await self.generate(
                provider,
                "hy-image-v3.5-preview",
                {"choices": [{"delta": {"image": {"url": URL}}}]},
                credentials=credentials,
            ),
            PNG,
        )
        post, get = self.requests
        self.assertEqual(post.url.path, "/v1/wand/hunyuan-image/v35-generation")
        self.assertEqual(post.headers["authorization"], "Bearer key")
        self.assertEqual(
            json.loads(post.content),
            {
                "model": "hy-image-v3.5-preview",
                "size": "864x1536",
                "messages": [
                    {"role": "user", "content": [{"type": "text", "text": "青山"}]}
                ],
            },
        )
        self.assertEqual(str(get.url), URL)
        with self.assertRaises(ModelProviderError):
            await self.generate(
                provider,
                "hy-image-v3.5-preview",
                {"choices": [{"delta": {"images": [{"source": "input", "url": URL}]}}]},
                credentials=credentials,
            )
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(
            await self.generate(
                provider,
                "seedream-image-v5.5",
                credentials=credentials,
            ),
            PNG,
        )
        (post,) = self.requests
        self.assertEqual(post.url.path, "/v1/wand/si-image/generation")
        self.assertEqual(
            json.loads(post.content),
            {
                "model": "seedream-image-v5.5",
                "size": "864x1536",
                "prompt": "青山",
                "response_format": "b64_json",
                "output_format": "png",
            },
        )
        with self.assertRaisesRegex(ValueError, "600 characters"):
            resolve_image_options(
                "seedream-image-v5.5", provider=provider, prompt="a" * 601
            )

    async def test_signed_requests(self):
        with patch.object(image_signing, "datetime") as clock:
            clock.now.return_value = datetime(2026, 1, 1, tzinfo=UTC)
            self.assertEqual(
                await self.generate(
                    "model_tencent_provider",
                    "TextToImageLite",
                    {"Response": {"ResultImage": ENCODED}},
                    credentials={"secret_id": "id", "secret_key": "secret"},
                ),
                PNG,
            )
        (post,) = self.requests
        self.assertEqual(str(post.url), "https://hunyuan.tencentcloudapi.com/")
        self.assertEqual(post.headers["X-TC-Action"], "TextToImageLite")
        self.assertEqual(post.headers["X-TC-Timestamp"], "1767225600")
        self.assertEqual(
            post.headers["Authorization"],
            (
                "TC3-HMAC-SHA256 Credential=id/2026-01-01/hunyuan/tc3_request, "
                "SignedHeaders=content-type;host, Signature=4feed2e58c1047b6d1bc846f01c61b679593b510528321079cc439c9985035f7"
            ),
        )
        self.assertEqual(
            json.loads(post.content),
            {"Prompt": "青山", "Resolution": "720:1280", "RspImgType": "base64"},
        )

        with patch.object(
            image_signing, "formatdate", return_value="Thu, 01 Jan 2026 00:00:00 GMT"
        ):
            self.assertEqual(
                await self.generate(
                    "model_xf_provider",
                    "general",
                    {
                        "header": {"code": 0},
                        "payload": {"choices": {"text": [{"content": ENCODED}]}},
                    },
                    credentials={
                        "app_id": "app",
                        "api_key": "key",
                        "api_secret": "secret",
                    },
                ),
                PNG,
            )
        (post,) = self.requests
        self.assertEqual(post.url.host, "spark-api.cn-huabei-1.xf-yun.com")
        self.assertEqual(post.url.path, "/v2.1/tti")
        self.assertEqual(
            base64.b64decode(post.url.params["authorization"]).decode(),
            (
                'api_key="key", algorithm="hmac-sha256", headers="host date request-line", '
                'signature="rulw7tPbWVH+mKx4mIg/bMm41J+G8dVgfBEYz5iX5i0="'
            ),
        )
        self.assertEqual(
            json.loads(post.content),
            {
                "header": {"app_id": "app"},
                "parameter": {
                    "chat": {"domain": "general", "width": 720, "height": 1280}
                },
                "payload": {"message": {"text": [{"role": "user", "content": "青山"}]}},
            },
        )

    async def test_bedrock_invokes_once_with_explicit_credentials(self):
        name = "stability.stable-image-core-v1:1"
        with patch.object(image_native.boto3, "client") as client:
            invoke = client.return_value.invoke_model
            data = json.dumps({"images": [ENCODED], "finish_reasons": [None]}).encode()
            invoke.return_value = {"body": io.BytesIO(data)}
            self.assertEqual(
                await self.generate(
                    "model_aws_bedrock_provider",
                    name,
                    credentials={
                        "region_name": "us-west-2",
                        "aws_access_key_id": "id",
                        "aws_secret_access_key": "key",
                    },
                    params={"seed": 17},
                ),
                PNG,
            )
            self.assertEqual(client.call_args.args, ("bedrock-runtime",))
            config = client.call_args.kwargs
            self.assertTrue(config["config"].ignore_configured_endpoint_urls)
            self.assertEqual(config["config"].retries, {"max_attempts": 0})
            self.assertEqual(config["aws_secret_access_key"], "key")
            invoke.assert_called_once()
            self.assertEqual(invoke.call_args.kwargs["modelId"], name)
            self.assertEqual(
                json.loads(invoke.call_args.kwargs["body"]),
                {
                    "prompt": "青山",
                    "output_format": "png",
                    "aspect_ratio": "9:16",
                    "seed": 17,
                },
            )
            self.assertTrue(invoke.return_value["body"].closed)
            client.return_value.close.assert_called_once()

    async def test_native_error_does_not_retry_or_expose_response(self):
        for response, error in (
            (httpx.Response(429, text="fixture-secret"), ModelProviderStatusError),
            (httpx.ReadTimeout("fixture-secret"), ModelProviderTimeoutError),
            (httpx.Response(200, content=b"fixture-secret"), ModelProviderError),
            ({"data": [{}, {"b64_json": ENCODED}]}, ModelProviderError),
            ({"error": "fixture-secret", **EMBEDDED}, ModelProviderError),
            ({"data": [{"b64_json": "invalid"}]}, ModelProviderError),
        ):
            with self.subTest(error=error), self.assertRaises(error) as failure:
                await self.generate("model_vllm_provider", "local", response)
            self.assertNotIn("fixture-secret", str(failure.exception))
            self.assertEqual(len(self.requests), 1)
        with (
            patch.object(image_native, "MAX_NATIVE_RESPONSE_BYTES", 16),
            self.assertRaisesRegex(ModelProviderError, "size limit"),
        ):
            await self.generate("model_vllm_provider", "local")

    async def test_downloads_are_bounded_and_do_not_follow_redirects(self):
        for url in (
            "http://example.test/",
            "https://user:password@example.test/",
            "file:///test",
            "https://cdn.test/a b",
        ):
            with self.subTest(url=url), self.assertRaises(ModelProviderError):
                await self.generate(
                    "model_zhipu_provider", "glm-image", {"data": [{"url": url}]}
                )
            self.assertEqual(len(self.requests), 1)
        for download in (
            httpx.Response(302, headers={"location": "https://other.example.test"}),
            b"invalid",
            PNG[:33],
        ):
            with self.assertRaises(ModelProviderError) as failure:
                await self.generate(
                    "model_zhipu_provider",
                    "glm-image",
                    {"data": [{"url": URL}]},
                    download=download,
                )
            self.assertNotIsInstance(failure.exception, ModelProviderStatusError)
            self.assertEqual(len(self.requests), 2)
        with (
            patch.object(image_content, "MAX_IMAGE_BYTES", 16),
            self.assertRaisesRegex(ModelProviderError, "size limit"),
        ):
            await self.generate(
                "model_zhipu_provider", "glm-image", {"data": [{"url": URL}]}
            )

    async def test_admin_generation_still_requires_public_download_address(self):
        def generate(request):
            self.assertEqual(request.method, "POST")
            return httpx.Response(
                200, json={"images": [{"url": "https://cdn.example.test/image"}]}
            )

        transport = httpx.MockTransport(generate)
        with (
            patch.object(
                image_content.httpx, "AsyncHTTPTransport", return_value=transport
            ),
            patch.object(
                image_content,
                "shared_public_transport",
                return_value=httpx.MockTransport(
                    lambda request: httpx.Response(200, content=PNG)
                ),
            ) as public,
        ):
            self.assertEqual(
                await image_native.generate_native_image(
                    "model_siliconflow_provider",
                    "Qwen/Qwen-Image",
                    {"api_base": "http://localhost:9000/v1"},
                    "image",
                    resolve_image_options(
                        "Qwen/Qwen-Image", provider="model_siliconflow_provider"
                    ),
                    {},
                    10,
                ),
                PNG,
            )
            public.assert_called_once_with(asynchronous=True)
        with (
            patch(
                "socket.getaddrinfo",
                return_value=[(None, None, None, None, ("127.0.0.1", 443))],
            ),
            self.assertRaisesRegex(ModelProviderError, "public network"),
        ):
            await image_content.download_image(URL)

    async def test_normalizes_jpeg_and_webp_but_rejects_oversized_png(self):
        for fmt in ("JPEG", "WEBP"):
            buf = io.BytesIO()
            Image.new("RGB", (4, 3), "green").save(buf, format=fmt)
            data = buf.getvalue()
            result = await self.generate(
                "model_zhipu_provider",
                "glm-image",
                {"data": [{"url": URL}]},
                download=data,
            )
            with Image.open(io.BytesIO(result)) as img:
                self.assertEqual((img.format, img.size), ("PNG", (4, 3)))
                img.verify()
            with (
                patch.object(image_content, "MAX_IMAGE_BYTES", 1),
                self.assertRaisesRegex(ModelProviderError, "5 MiB"),
            ):
                image_content.native_png(data)

    def test_incompatible_configurations_are_rejected_locally(self):
        official = {"api_base": "https://api.openai.com/v1"}
        for provider, name, params, config in (
            ("model_openai_provider", "gpt-image-1", {}, official),
            (
                "model_openai_provider",
                "gpt-image-2.6-flare",
                {"extra_body": {"quality": "hd"}},
                official,
            ),
            ("model_openai_provider", "gpt-image-2", {"style": "vivid"}, official),
            (
                "model_aws_bedrock_provider",
                "stability.stable-image-core-v1:1",
                {},
                {"region_name": "us-east-1"},
            ),
            ("model_zhipu_provider", "glm-image", {"quality": "standard"}, {}),
            (
                "model_siliconflow_provider",
                "Kwai-Kolors/Kolors",
                {"num_inference_steps": 101},
                {},
            ),
            ("model_wenxin_provider", "musesteamer-air-image", {"seed": 0}, {}),
            (
                "model_tencent_provider",
                "TextToImageLite",
                {"NegativePrompt": "猫" * 257},
                {},
            ),
            (BAILIAN, "qwen-image-3.5", {"seed": True}, {}),
            (BAILIAN, "qwen-image-3.5", {"watermark": "false"}, {}),
            ("model_volcanic_engine_provider", "ep-one", {"extra_body": {"n": 4}}, {}),
            (BAILIAN, "qwen-image-3.5", {"negative_prompt": "bad"}, {}),
            (BAILIAN, "wan2.7-image", {"extra_body": {"enable_sequential": True}}, {}),
            (BAILIAN, "wan2.7-image", {"extra_body": []}, {}),
            (BAILIAN, "unknown", {}, {}),
            ("model_ollama_provider", "image", {}, {}),
        ):
            with (
                self.subTest(provider=provider, name=name, params=params),
                self.assertRaises(ValueError),
            ):
                validate_image_configuration(provider, name, params, config)
        validate_image_configuration(
            "model_custom_provider",
            "gpt-image-1",
            {},
            {"api_base": "https://proxy.test/v1"},
        )
        validate_image_configuration(
            BAILIAN, "qwen-image-3.0", {"negative_prompt": "bad"}, {}
        )
        validate_image_configuration(
            "model_openai_provider", "gpt-image-2.6-flare", {"quality": "max"}, official
        )

    def test_constraints_before_dispatch_and_snapshot_change(self):
        for provider, name, kwargs in (
            ("model_tencent_provider", "TextToImageLite", {"prompt": "猫" * 257}),
            ("model_xf_provider", "general", {"size": "3:2"}),
            ("model_gemini_provider", "gemini-2.5-flash-image", {"resolution": "2K"}),
            (
                "model_aws_bedrock_provider",
                "stability.stable-image-core-v1:1",
                {"size": "4:3"},
            ),
            (
                "model_volcanic_engine_provider",
                "doubao-seedream-5-0-pro-260628",
                {"resolution": "4K"},
            ),
            ("model_wenxin_provider", "musesteamer-air-image", {"resolution": "2K"}),
            ("model_zhipu_provider", "glm-image", {"quality": "medium"}),
            (BAILIAN, "qwen-image-2.0", {"resolution": "4K"}),
            (BAILIAN, "wan2.7-image", {"quality": "high"}),
        ):
            with (
                self.subTest(provider=provider, name=name, kwargs=kwargs),
                self.assertRaises(ValueError),
            ):
                resolve_image_options(name, provider=provider, **kwargs)
        opts = resolve_image_options(
            "glm-image", "3:4", quality="high", provider="model_zhipu_provider"
        )
        self.assertEqual((opts.size, opts.quality), ("1056x1408", "hd"))
        self.assertEqual(
            resolve_image_options(
                "general", "portrait", provider="model_xf_provider"
            ).size,
            "720x1280",
        )
        self.assertEqual(
            resolve_image_options(
                "wan2.7-image-pro", "16:9", "4K", provider=BAILIAN
            ).size,
            "3840x2160",
        )
        model = SimpleNamespace(
            provider="model_vllm_provider",
            model_type="IMAGE",
            model_name="deployment",
            provider_type="openai_compatible",
            id="model",
            meta={},
            api_base="https://example.test/v1",
            credential_config={},
            api_key_updated_at=None,
        )
        snapshot = build_model_runtime_snapshot(model)
        model.provider = "model_docker_ai_provider"
        with self.assertRaisesRegex(ValueError, "configuration changed"):
            require_model_runtime_snapshot(model, snapshot)
