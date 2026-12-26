"""Transcribe one bounded mono PCM16 recording without retaining files."""

import asyncio
import base64
import io
import json
import uuid
import wave
from urllib.parse import quote, urlencode, urlsplit, urlunsplit

import httpx

from app.adapters.llm.network import public_async_client
from app.adapters.llm.providers.speech import supports_speech_model
from app.adapters.llm.runtime import _registered_model_credentials
from app.entities.models import RegisteredModel
from app.infra.config.settings import Settings
from app.ports.llm import (
    PUBLIC_ENDPOINT_CREDENTIAL,
    ModelProviderError,
    ModelProviderStatusError,
    ModelProviderTimeoutError,
)
from app.ports.speech import SpeechRejected


def _wave(pcm: bytes) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16000)
        output.writeframes(pcm)
    return buffer.getvalue()


def _request(provider: str, name: str, credentials: dict[str, str], pcm: bytes):
    if not supports_speech_model(provider, name):
        raise ModelProviderError("Unsupported speech model.")
    key = credentials.get("api_key")
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    base = credentials.get("api_base", "").rstrip("/")
    wav = _wave(pcm)
    if provider == "model_wenxin_provider":
        return f"{base}/server_api", {
            "headers": {**headers, "Content-Type": "audio/pcm;rate=16000"},
            "params": {"dev_pid": name, "cuid": uuid.uuid4().hex},
            "content": pcm,
        }
    if provider == "model_volcanic_engine_provider":
        return f"{base}/api/v3/auc/bigmodel/recognize/flash", {
            "headers": {
                "X-Api-Key": key,
                "X-Api-Resource-Id": name,
                "X-Api-Request-Id": str(uuid.uuid4()),
                "X-Api-Sequence": "-1",
            },
            "json": {
                "user": {"uid": uuid.uuid4().hex},
                "audio": {"data": base64.b64encode(wav).decode()},
                "request": {"model_name": "bigmodel"},
            },
        }
    if provider == "aliyun_bai_lian_model_provider":
        audio = "data:audio/wav;base64," + base64.b64encode(wav).decode()
        base_url = urlsplit(base)
        # Token Plan uses the DashScope service endpoint rather than the
        # OpenAI-compatible /chat/completions route. Keep the configured host
        # so Beijing and other regional endpoints remain selectable.
        if base_url.hostname and base_url.hostname.startswith("token-plan."):
            url = urlunsplit(
                (
                    base_url.scheme,
                    base_url.netloc,
                    "/api/v1/services/aigc/multimodal-generation/generation",
                    "",
                    "",
                )
            )
            return url, {
                "headers": {**headers, "Content-Type": "application/json"},
                "json": {
                    "model": name,
                    "input": {
                        "messages": [
                            {
                                "role": "user",
                                "content": [
                                    {
                                        "type": "input_audio",
                                        "input_audio": {"data": audio},
                                    }
                                ],
                            }
                        ]
                    },
                    "parameters": {"format": "wav"},
                },
            }
        return f"{base}/chat/completions", {
            "headers": headers,
            "json": {
                "model": name,
                "messages": [
                    {
                        "role": "user",
                        "content": [
                            {"type": "input_audio", "input_audio": {"data": audio}}
                        ],
                    }
                ],
            },
        }
    url = f"{base}/audio/transcriptions"
    if provider == "model_azure_provider":
        endpoint = credentials["azure_endpoint"].rstrip("/")
        version = urlencode({"api-version": credentials["api_version"]})
        url = f"{endpoint}/openai/deployments/{quote(name, safe='')}/audio/transcriptions?{version}"
        headers = {"api-key": key}
    return url, {
        "headers": headers,
        "files": {"file": ("speech.wav", wav, "audio/wav")},
        "data": {} if provider == "model_azure_provider" else {"model": name},
    }


def _text(provider: str, payload: dict) -> str:
    if provider == "aliyun_bai_lian_model_provider":
        value = payload.get("output", {}).get("text")
        if not isinstance(value, str):
            value = payload["choices"][0]["message"]["content"]
    elif provider == "model_wenxin_provider":
        value = payload["result"][0]
    elif provider == "model_volcanic_engine_provider":
        value = payload["result"]["text"]
    else:
        value = payload["text"]
    if not isinstance(value, str):
        raise ValueError("Invalid transcript.")
    return value.strip()[:4000]


async def _transcribe(
    provider: str,
    model_name: str,
    credentials: dict[str, str],
    pcm: bytes,
    timeout: float,
) -> str:
    url, options = _request(provider, model_name, credentials, pcm)
    options["headers"]["Accept-Encoding"] = "identity"
    client = (
        public_async_client(timeout)
        if credentials.get(PUBLIC_ENDPOINT_CREDENTIAL)
        else httpx.AsyncClient(timeout=timeout, trust_env=False, follow_redirects=False)
    )
    try:
        async with (
            asyncio.timeout(timeout),
            client,
            client.stream("POST", url, **options) as response,
        ):
            if (
                response.headers.get("content-encoding", "identity").lower()
                != "identity"
            ):
                raise ModelProviderError(
                    "Model response uses an unsupported content encoding."
                )
            data = bytearray()
            async for chunk in response.aiter_bytes(16384):
                if len(data) + len(chunk) > 256 * 1024:
                    raise ModelProviderError("Model response exceeds the size limit.")
                data.extend(chunk)
            if not response.is_success:
                raise ModelProviderStatusError(
                    response.status_code, data[:4096].decode("utf-8", "replace")
                )
            code = response.headers.get("X-Api-Status-Code")
            if code and code != "20000000":
                raise SpeechRejected(code)
            payload = json.loads(data)
            if not isinstance(payload, dict):
                raise ValueError("Invalid transcript.")
            if (
                payload.get("error")
                or payload.get("err_no", 0) != 0
                or payload.get("code") not in (None, 0, "0", 200, "200", "Success")
            ):
                error = payload.get("error")
                source = error if isinstance(error, dict) else payload
                message = source.get("message") or source.get("err_msg") or error
                raise SpeechRejected(
                    source.get("code") or source.get("err_no"),
                    message[:4096] if isinstance(message, str) else "",
                )
            return _text(provider, payload)
    except (TimeoutError, httpx.TimeoutException):
        raise ModelProviderTimeoutError("Model request timed out.") from None
    except (httpx.HTTPError, OSError):
        raise ModelProviderError("Speech service unavailable.") from None
    except (ValueError, TypeError, LookupError, AttributeError, RecursionError):
        raise ModelProviderError("Model response was invalid.") from None


async def test_recording_connection(
    provider: str, model_name: str, credentials: dict[str, str], *, timeout: float
) -> None:
    # One second of silent mono PCM16. A correctly shaped empty transcript is valid.
    await _transcribe(provider, model_name, credentials, bytes(16000 * 2), timeout)


async def transcribe(model: RegisteredModel, settings: Settings, pcm: bytes) -> str:
    credentials = _registered_model_credentials(model, settings, "STT")
    return await _transcribe(
        model.provider,
        model.model_name,
        credentials,
        pcm,
        min(60, settings.model_request_timeout_seconds),
    )
