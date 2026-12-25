"""One authenticated, bounded upstream connection per speech capture."""

import asyncio
import json
import logging
import zlib
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from urllib.parse import urlsplit

from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import InvalidStatus, WebSocketException

from app.adapters.llm.network import public_addresses
from app.adapters.llm.providers.speech import supports_speech_model
from app.adapters.llm.response_limits import MAX_PROBE_EVENTS
from app.adapters.llm.runtime import _registered_model_credentials
from app.adapters.llm.speech_protocols import (
    TENCENT,
    VOLC,
    XFYUN,
    SpeechProtocol,
    endpoint,
    speech_rejection,
)
from app.entities.models import RegisteredModel
from app.infra.config.settings import Settings
from app.ports.llm import (
    PUBLIC_ENDPOINT_CREDENTIAL,
    ModelProviderError,
    ModelProviderStatusError,
    ModelProviderTimeoutError,
)

# WebSocket debug traces can contain authentication headers, signed URLs and audio.
_logger = logging.Logger("speech-transport")
_logger.disabled = True


class _DirectConnect(connect):
    def process_redirect(self, exc: Exception) -> Exception:
        return exc


class _Session:
    def __init__(self, socket: ClientConnection, protocol: SpeechProtocol):
        self.socket = socket
        self.protocol = protocol
        self.rate = protocol.rate
        self.frame_ms = protocol.frame_ms

    async def append(self, pcm: bytes) -> None:
        await self.socket.send(self.protocol.audio(pcm))

    async def finish(self) -> None:
        await self.socket.send(self.protocol.audio(b"", final=True))

    async def transcripts(self, *, max_events: int | None = None) -> AsyncIterator[str]:
        previous = ""
        while True:
            if max_events is not None:
                if max_events <= 0:
                    raise ModelProviderError("Model probe returned too many events.")
                max_events -= 1
            text, done = self.protocol.result(await self.socket.recv())
            if text is not None and text != previous:
                if not isinstance(text, str) or len(text) > 8192:
                    raise ValueError("Invalid transcript.")
                previous = text
                yield text[:4000]
            if done:
                return


@asynccontextmanager
async def _open_session(
    provider: str, model_name: str, config: dict[str, str]
) -> AsyncIterator[_Session]:
    if not supports_speech_model(provider, model_name, "STT_REALTIME"):
        raise ModelProviderError("Unsupported realtime speech model.")
    try:
        uri, headers = endpoint(provider, config, model_name)
    except (LookupError, ValueError):
        raise ModelProviderError("Invalid realtime ASR configuration.") from None
    protocol = SpeechProtocol(provider, model_name, config.get("app_id", ""))
    try:
        options = {}
        if config.get(PUBLIC_ENDPOINT_CREDENTIAL):
            target = urlsplit(uri)
            if not target.hostname:
                raise ModelProviderError("Invalid realtime ASR configuration.")
            # Pin the validated address at connect time, keeping the original TLS host.
            port = target.port or (443 if target.scheme == "wss" else 80)
            addresses = await asyncio.to_thread(public_addresses, target.hostname, port)
            options = {"host": addresses[0], "port": port}
        async with _DirectConnect(
            uri,
            additional_headers=headers,
            open_timeout=8,
            close_timeout=1,
            max_size=262144,
            max_queue=8,
            proxy=None,
            compression=None,
            logger=_logger,
            **options,
        ) as socket:
            setup = protocol.setup()
            if setup:
                await socket.send(setup)
            if provider not in {VOLC, XFYUN}:
                async with asyncio.timeout(8):
                    message = json.loads(await socket.recv())
                    if message.get("type") == "session.created" and not message.get(
                        "error"
                    ):
                        message = json.loads(await socket.recv())
                    if (
                        message.get("error")
                        or message.get("code", 0) != 0
                        or message.get("type") == "error"
                    ):
                        raise speech_rejection(message)
                    ready = (
                        message.get("code") == 0
                        if provider == TENCENT
                        else message.get("type") == "session.updated"
                    )
                    if not ready:
                        raise ModelProviderError("Model response was invalid.")
            yield _Session(socket, protocol)
    except TimeoutError:
        raise ModelProviderTimeoutError("Model request timed out.") from None
    except InvalidStatus as exc:
        raise ModelProviderStatusError(exc.response.status_code) from None
    except (WebSocketException, OSError):
        raise ModelProviderError("Speech service unavailable.") from None
    except (
        LookupError,
        TypeError,
        ValueError,
        AttributeError,
        zlib.error,
        RecursionError,
    ):
        raise ModelProviderError("Model response was invalid.") from None


@asynccontextmanager
async def connect_speech(
    model: RegisteredModel, settings: Settings
) -> AsyncIterator[_Session]:
    config = _registered_model_credentials(model, settings, "STT_REALTIME")
    async with _open_session(model.provider, model.model_name, config) as session:
        yield session


async def test_realtime_connection(
    provider: str, model_name: str, credentials: dict[str, str], *, timeout: float
) -> None:
    # Some providers validate the model only on the first audio frame. Require
    # the protocol's final acknowledgement even when silence produces no text.
    async with (
        asyncio.timeout(timeout),
        _open_session(provider, model_name, credentials) as session,
    ):

        async def read_result() -> None:
            async for _ in session.transcripts(max_events=MAX_PROBE_EVENTS):
                pass

        # Read while sending. A rejection can arrive with a close frame, so a
        # subsequent write alone would hide the reason for the failure.
        reader = asyncio.create_task(read_result())
        try:
            frame = bytes(session.rate * 2 * session.frame_ms // 1000)
            for _ in range(600 // session.frame_ms):
                await session.append(frame)
                done, _pending = await asyncio.wait(
                    {reader}, timeout=session.frame_ms / 1000
                )
                if done:
                    await reader
                    raise ModelProviderError("Model response was invalid.")
            await session.finish()
            await reader
        finally:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)
