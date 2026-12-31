"""One non-streaming generation per call, using each provider's wire format."""

import asyncio
import json
from contextlib import closing
from urllib.parse import quote, urlsplit

import boto3
import httpx
from botocore.exceptions import BotoCoreError, ClientError

from app.adapters.llm.image_content import (
    INVALID_IMAGE,
    MAX_NATIVE_RESPONSE_BYTES,
    decode_image,
    download_image,
    native_png,
    read_response,
)
from app.adapters.llm.image_signing import hunyuan_request, spark_request
from app.adapters.llm.providers.images import BAILIAN, TOKENHUB
from app.adapters.llm.runtime import _bedrock_credentials, openai_compatible_base
from app.ports.llm import (
    PUBLIC_ENDPOINT_CREDENTIAL,
    ImageOptions,
    ModelProviderError,
    ModelProviderTimeoutError,
)

_DASHSCOPE_PATH = "/api/v1/services/aigc/multimodal-generation/generation"


def _dashscope(name: str) -> bool:
    return name.startswith(("wan2.7-", "qwen-image-2.0"))


def _bailian_base(base: str, *, native: bool) -> str:
    parsed = urlsplit(base)
    path = parsed.path.removesuffix("/images/generations")
    for suffix in (_DASHSCOPE_PATH, "/compatible-mode/v1", "/api/v1"):
        if path.endswith(suffix):
            path = path.removesuffix(suffix)
            break
    else:
        if path == "/v1" and (parsed.hostname or "").endswith(".aliyuncs.com"):
            path = ""
        elif path and not native:
            return base.removesuffix("/images/generations")
    return parsed._replace(
        path=path + (_DASHSCOPE_PATH if native else "/compatible-mode/v1")
    ).geturl()


def build_request(
    provider: str,
    name: str,
    credentials: dict[str, str],
    prompt: str,
    options: ImageOptions,
    params: dict,
) -> httpx.Request:
    if provider == "model_tencent_provider":
        return hunyuan_request(credentials, prompt, options, params)
    if provider == "model_xf_provider":
        return spark_request(credentials, prompt, options)

    base = credentials.get("api_base", "").rstrip("/")
    key = credentials.get("api_key")
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    if provider == "model_gemini_provider":
        base = base or "https://generativelanguage.googleapis.com"
        prefix, _, suffix = base.rpartition("/")
        if suffix in {"v1beta", "v1", "v1alpha"}:
            base = prefix
        else:
            suffix = "v1beta"
        version = credentials.get("api_version") or suffix
        model = quote(name.removeprefix("models/"), safe="")
        config: dict = {"responseModalities": ["IMAGE"]}
        if options.size != "auto":
            config["imageConfig"] = {
                "aspectRatio": options.aspect_ratio,
            }
            if not model.startswith("gemini-2.5-flash-image"):
                config["imageConfig"]["imageSize"] = options.resolution
        return httpx.Request(
            "POST",
            f"{base}/{version}/models/{model}:generateContent",
            headers={"x-goog-api-key": credentials["api_key"]},
            json={
                "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                "generationConfig": config,
            },
        )

    body = {**params, "model": name, "prompt": prompt, "size": options.size}
    if options.quality is not None:
        body["quality"] = options.quality
    if provider == TOKENHUB:
        if name.startswith("hy-image-"):
            path = "/wand/hunyuan-image/v35-generation"
            body.pop("prompt")
            body["messages"] = [
                {"role": "user", "content": [{"type": "text", "text": prompt}]}
            ]
        else:
            path = "/wand/si-image/generation"
            body.update(response_format="b64_json", output_format="png")
        return httpx.Request(
            "POST",
            openai_compatible_base(base.removesuffix(path)) + path,
            headers=headers,
            json=body,
        )
    if provider == "model_azure_provider":
        endpoint = (
            credentials["azure_endpoint"]
            .rstrip("/")
            .removesuffix("/images/generations")
            .removesuffix("/openai/v1")
        )
        return httpx.Request(
            "POST",
            f"{endpoint}/openai/v1/images/generations",
            params={"api-version": credentials["api_version"]},
            headers={"api-key": credentials["api_key"]},
            json={**body, "n": 1, "output_format": "png"},
        )

    supplied_endpoint = base.endswith("/images/generations")
    base = base.removesuffix("/images/generations")
    if not supplied_endpoint and not urlsplit(base).path:
        base += {
            "model_volcanic_engine_provider": "/api/v3",
            "model_zhipu_provider": "/api/paas/v4",
            "model_wenxin_provider": "/v2",
        }.get(provider, "")
    if provider == BAILIAN:
        if _dashscope(name):
            return httpx.Request(
                "POST",
                _bailian_base(base, native=True),
                headers=headers,
                json={
                    "model": name,
                    "input": {
                        "messages": [{"role": "user", "content": [{"text": prompt}]}]
                    },
                    "parameters": {
                        **params,
                        "size": options.size.replace("x", "*"),
                        "n": 1,
                    },
                },
            )
        base = _bailian_base(base, native=False)
        body.update(n=1, response_format="b64_json")
    elif provider == "model_siliconflow_provider":
        body["image_size"] = body.pop("size")
    elif provider == "model_wenxin_provider":
        base = base.removesuffix("/musesteamer") + "/musesteamer"
    elif provider == "model_volcanic_engine_provider":
        body.update(response_format="b64_json", sequential_image_generation="disabled")
        if name.startswith("doubao-seedream-5-"):
            body["output_format"] = "png"
    elif provider == "model_regolo_provider":
        body["n"] = 1
    elif provider in {"model_vllm_provider", "model_xinference_provider"}:
        body.update(n=1, response_format="b64_json")
    elif provider == "model_docker_ai_provider":
        if base.endswith("/engines/v1") or not urlsplit(base).path:
            base = base.removesuffix("/engines/v1") + "/engines/diffusers/v1"
    elif provider != "model_zhipu_provider":
        raise ModelProviderError("Unsupported image provider.")
    if not supplied_endpoint:
        base = openai_compatible_base(base)
    return httpx.Request(
        "POST",
        f"{base}/images/generations",
        headers=headers,
        json=body,
    )


def _bedrock(
    name: str,
    credentials: dict,
    prompt: str,
    options: ImageOptions,
    params: dict,
    timeout: float,
) -> bytes:
    # Keep the existing Bedrock credential checks, endpoint policy and zero retries.
    config = _bedrock_credentials(credentials, timeout)
    for field in ("aws_access_key_id", "aws_secret_access_key", "aws_session_token"):
        config[field] = credentials.get(field)
    body = {
        **params,
        "prompt": prompt,
        "aspect_ratio": options.aspect_ratio,
        "output_format": "png",
    }
    with closing(
        boto3.client(
            "bedrock-runtime", endpoint_url=credentials.get("endpoint_url"), **config
        )
    ) as client:
        response = client.invoke_model(
            modelId=name,
            body=json.dumps(body),
            contentType="application/json",
            accept="application/json",
        )
        with closing(response["body"]) as stream:
            data = stream.read(MAX_NATIVE_RESPONSE_BYTES + 1)
    if len(data) > MAX_NATIVE_RESPONSE_BYTES:
        raise ModelProviderError(INVALID_IMAGE)
    return data


async def _result(provider: str, name: str, data: dict) -> bytes:
    if not isinstance(data, dict) or data.get("error"):
        raise ModelProviderError(INVALID_IMAGE)
    if provider == BAILIAN and _dashscope(name):
        parts = data["output"]["choices"][0]["message"]["content"]
        for part in parts:
            if part.get("image"):
                return await download_image(part["image"])
        raise ModelProviderError(INVALID_IMAGE)
    if provider == "model_siliconflow_provider":
        return await download_image(data["images"][0]["url"])
    if provider in {"model_zhipu_provider", "model_wenxin_provider"}:
        return await download_image(data["data"][0]["url"])
    if provider == TOKENHUB and name.startswith("hy-image-"):
        delta = data["choices"][0]["delta"]
        item = delta.get("image") or next(
            (
                part
                for part in delta.get("images", [])
                if part.get("source") == "generate"
            ),
            None,
        )
        if not item:
            raise ModelProviderError(INVALID_IMAGE)
        if item.get("b64_json"):
            return await asyncio.to_thread(decode_image, item["b64_json"])
        return await download_image(item["url"])
    if provider == "model_gemini_provider":
        for part in data["candidates"][0]["content"]["parts"]:
            inline = part.get("inlineData")
            if (
                not part.get("thought")
                and inline
                and inline["mimeType"] in {"image/png", "image/jpeg", "image/webp"}
            ):
                return await asyncio.to_thread(decode_image, inline["data"])
        raise ModelProviderError(INVALID_IMAGE)
    if provider == "model_tencent_provider":
        encoded = data["Response"]["ResultImage"]
    elif provider == "model_xf_provider":
        if data["header"]["code"] != 0:
            raise ModelProviderError(INVALID_IMAGE)
        encoded = data["payload"]["choices"]["text"][0]["content"]
    elif provider == "model_aws_bedrock_provider":
        if any(data.get("finish_reasons", [])):
            raise ModelProviderError(INVALID_IMAGE)
        encoded = data["images"][0]
    else:
        encoded = data["data"][0]["b64_json"]
    return await asyncio.to_thread(decode_image, encoded)


async def generate_native_image(
    provider: str,
    name: str,
    credentials: dict[str, str],
    prompt: str,
    options: ImageOptions,
    request_params: dict,
    timeout: float,
) -> bytes:
    params = dict(request_params)
    params.update(params.pop("extra_body", {}))
    try:
        async with asyncio.timeout(timeout):
            if provider == "model_aws_bedrock_provider":
                raw = await asyncio.to_thread(
                    _bedrock, name, credentials, prompt, options, params, timeout
                )
            else:
                request = build_request(
                    provider, name, credentials, prompt, options, params
                )
                raw = await read_response(
                    request,
                    public=credentials.get(PUBLIC_ENDPOINT_CREDENTIAL) == "true",
                    limit=MAX_NATIVE_RESPONSE_BYTES,
                )
            payload = await asyncio.to_thread(json.loads, raw)
            content = await _result(provider, name, payload)
            return await asyncio.to_thread(native_png, content)
    except (TimeoutError, httpx.TimeoutException):
        raise ModelProviderTimeoutError("Model request timed out.") from None
    except (httpx.HTTPError, httpx.InvalidURL, OSError, BotoCoreError, ClientError):
        raise ModelProviderError("Model request failed.") from None
    except (ValueError, AttributeError, LookupError, TypeError, RecursionError):
        raise ModelProviderError(INVALID_IMAGE) from None
