"""Real SDK response handling without paid requests or external networking."""

import asyncio
import base64
import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from openai import AsyncOpenAI
from tests.tools.image_providers import NativeImageTests as NativeImageTests

from app.adapters.llm import image as image_adapter
from app.ports.llm import ModelProviderError, resolve_image_options

PNG = image_adapter.PNG_SIGNATURE + b"response-fixture"


class ImageResponseTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.close_budget = patch.object(
            image_adapter, "IMAGE_CLOSE_TIMEOUT_SECONDS", 0.02, create=True
        )
        self.close_budget.start()
        self.addCleanup(self.close_budget.stop)

    async def asyncTearDown(self):
        pending = list(getattr(image_adapter, "_image_cleanup_tasks", ()))
        if pending:
            await asyncio.wait_for(asyncio.gather(*pending), 1)
        self.assertTrue(self.state["response_closed"])
        self.assertTrue(self.state["client_closed"])

    async def generate(
        self, payload=None, *, end_body=True, close_mode="normal", chunks=None,
        options=None, params=None, provider="model_openai_provider",
        model_name="gpt-image-2.6-flare", base="https://image-fixture.invalid/v1",
    ):
        wire = json.dumps(
            payload
            if payload is not None
            else {
                "data": [{"b64_json": base64.b64encode(PNG).decode()}],
                "revised_prompt": '一张测试图片，包含括号 } 和转义引号 "。',
            },
            ensure_ascii=False,
        ).encode()
        state = {"requests": 0, "response_closed": False, "client_closed": False}
        self.state = state

        class Body(httpx.AsyncByteStream):
            async def __aiter__(self):
                for chunk in chunks if chunks is not None else (wire[:31], wire[31:]):
                    yield chunk
                if not end_body:
                    await asyncio.Event().wait()

            async def aclose(self):
                state["response_closed"] = True
                if close_mode == "response_stalls":
                    await asyncio.Event().wait()

        class Transport(httpx.AsyncBaseTransport):
            async def handle_async_request(self, request):
                state["requests"] += 1
                state["body"] = json.loads(request.content)
                state["url"] = str(request.url)
                return httpx.Response(
                    200,
                    headers={"content-type": "application/json"},
                    stream=Body(),
                )

            async def aclose(self):
                state["client_closed"] = True
                if close_mode == "client_stalls":
                    await asyncio.Event().wait()
                if close_mode == "client_error":
                    raise OSError("fixture close failure")

        def client(**options):
            return AsyncOpenAI(
                **options, http_client=httpx.AsyncClient(transport=Transport())
            )

        with (
            patch.object(image_adapter, "AsyncOpenAI", client),
            patch.object(
                image_adapter,
                "_registered_model_credentials",
                return_value={
                    "api_key": "fixture-only",
                    "api_base": base,
                },
            ),
        ):
            # This guards against a stalled stream, not CPU time spent decoding large fixtures.
            async with asyncio.timeout(5 if chunks is not None else 1):
                return await image_adapter.generate_registered_image(
                    SimpleNamespace(
                        id="image-model",
                        provider=provider,
                        model_name=model_name,
                        meta={"request_params": params or {}},
                    ),
                    SimpleNamespace(model_request_timeout_seconds=60),
                    "Test image",
                    options or resolve_image_options(model_name, "portrait", "2K"),
                )

    async def test_dynamic_image_controls_reach_the_wire_once(self):
        params = {
            "quality": "low",
            "extra_body": {
                "image_size": "1K", "resolution": "1K", "aspect_ratio": "1:1",
                "quality": "medium", "size": "1024x1024", "n": 3, "custom": True,
                "stream": True, "partial_images": 2, "response_format": "url",
                "model": "other", "output_format": "jpeg", "prompt": "other",
            },
        }
        options = resolve_image_options("gpt-image-2.6-flare", "9:16", "4K", "high")
        self.assertEqual(await self.generate(options=options, params=params), PNG)
        self.assertEqual(self.state["requests"], 1)
        self.assertEqual(self.state["body"], {
            "model": "gpt-image-2.6-flare", "prompt": "Test image", "n": 1,
            "size": "2160x3840", "quality": "high", "output_format": "png",
            "image_size": "4K", "resolution": "4K", "aspect_ratio": "9:16",
            "custom": True,
        })
        self.assertEqual(params["extra_body"]["quality"], "medium")
        self.assertEqual(params["extra_body"]["image_size"], "1K")

    async def test_complete_endpoint_and_compatible_image_format(self):
        for provider in ("model_local_provider", "model_custom_provider"):
            endpoint = "https://example.test/images/generations"
            self.assertEqual(await self.generate(
                base=endpoint, provider=provider, model_name="deployed-image",
                params={"extra_body":{"n": 4, "stream": True, "output_format": "jpeg"}},
            ), PNG)
            self.assertEqual(self.state["url"], endpoint)
            self.assertEqual(self.state["body"], {
                "model": "deployed-image", "prompt": "Test image", "n": 1,
                "size": "1344x2016", "response_format": "b64_json",
            })

    async def test_auto_keeps_the_model_default_without_adding_extensions(self):
        options = resolve_image_options("gpt-image-2.6-flare", "auto", "auto", "auto")
        await self.generate(options=options, params={"quality": "medium"})
        self.assertEqual(self.state["body"], {
            "model": "gpt-image-2.6-flare", "prompt": "Test image", "n": 1,
            "size": "auto", "quality": "medium", "output_format": "png",
        })

    async def test_complete_json_response(self):
        self.assertEqual(await self.generate(), PNG)
        self.assertEqual(self.state["requests"], 1)

    async def test_complete_image_does_not_wait_for_body_eof(self):
        self.assertEqual(await self.generate(end_body=False), PNG)
        self.assertEqual(self.state["requests"], 1)

    async def test_complete_image_does_not_wait_for_client_close(self):
        self.assertEqual(await self.generate(close_mode="client_stalls"), PNG)

    async def test_complete_image_does_not_wait_for_response_close(self):
        self.assertEqual(await self.generate(close_mode="response_stalls"), PNG)

    async def test_close_errors_do_not_discard_a_completed_image(self):
        self.assertEqual(await self.generate(close_mode="client_error"), PNG)

    async def test_truncated_json_is_not_a_completed_image(self):
        with self.assertRaises(TimeoutError):
            await self.generate(
                end_body=False, chunks=[b'{"data":[{"b64_json":"iVBORw0KGgo=']
            )

    async def test_invalid_payloads_do_not_produce_images(self):
        for payload in (
            {},
            {"data": []},
            {"data": [None]},
            {"data": [{"b64_json": "invalid base64!"}]},
            {"data": [{"b64_json": base64.b64encode(b"not-png").decode()}]},
        ):
            with self.subTest(payload=payload), self.assertRaises(ModelProviderError):
                await self.generate(payload)

    async def test_large_metadata_does_not_count_toward_image_size(self):
        def chunks():
            yield b'{"metadata":{"data":[{"b64_json":"ignored"}],"extra":"'
            block = b"x" * (512 * 1024)
            for _ in range(64):
                yield block
            yield b'"},"data":[{"b64_json":"' + base64.b64encode(PNG)
            yield b'","encrypted_edit_state":"'
            for _ in range(16):
                yield block
            yield b'"}]}'

        self.assertEqual(await self.generate(chunks=chunks(), end_body=False), PNG)
        self.assertEqual(self.state["requests"], 1)

    async def test_only_first_image_is_accepted(self):
        second = {"b64_json": base64.b64encode(PNG).decode()}
        with self.assertRaises(ModelProviderError):
            await self.generate({"data": [{}, second]})

    async def test_split_utf8_escapes_and_metadata(self):
        encoded = base64.b64encode(PNG)
        wire = (
            b'\xef\xbb\xbf {"other": [null, true, false, -1.2e+5, 0, {}, [], "'
            + "中文".encode()
            + b'\\"}"], "d\\u0061ta":[{"b64_json":"\\u0069'
            + encoded[1:]
            + b'"}, {"b64_json":"ignored"}]} \n'
        )
        # End the last chunk at the root brace, without an HTTP EOF.
        chunks = (bytes([byte]) for byte in wire.rstrip())
        self.assertEqual(await self.generate(chunks=chunks, end_body=False), PNG)

    async def test_invalid_metadata_after_image_is_rejected(self):
        prefix = b'{"data":[{"b64_json":"' + base64.b64encode(PNG) + b'"}],"other":'
        for tail in (
            b'"\xff"}',
            b'"\\q"}',
            b'"\x00"}',
            b"1e}",
            b"troo}",
            b"[1,]}",
            b"0}{}",
        ):
            with self.subTest(tail=tail), self.assertRaises(ModelProviderError):
                await self.generate(chunks=[prefix, tail])

    async def test_image_size_guard_still_applies(self):
        with patch.object(image_adapter, "MAX_ENCODED_IMAGE_CHARS", 16):
            with self.assertRaises(ModelProviderError):
                await self.generate(end_body=False)

    async def test_eof_with_invalid_json_is_rejected(self):
        with self.assertRaises(ModelProviderError):
            await self.generate(chunks=[b'{"data":'])

    async def test_received_bytes_are_not_logged(self):
        with self.assertLogs("NexaFlow.app.adapters.llm.image", level="INFO") as logs:
            self.assertEqual(await self.generate(), PNG)
            await asyncio.sleep(0)
        text = "\n".join(logs.output)
        self.assertNotIn(base64.b64encode(PNG).decode(), text)
        self.assertNotIn("fixture-only", text)
        self.assertNotIn("Test image", text)


if __name__ == "__main__":
    unittest.main()
