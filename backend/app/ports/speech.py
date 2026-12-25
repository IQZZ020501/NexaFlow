"""Transport-neutral contract for a single microphone recording."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import AbstractAsyncContextManager
from typing import TYPE_CHECKING, Protocol

from app.ports.llm import ModelProviderError

if TYPE_CHECKING:
    from app.entities.models import RegisteredModel
    from app.infra.config.settings import Settings


class SpeechRejected(ModelProviderError):
    """Speech protocols can reject a request after a successful HTTP handshake."""

    def __init__(self, code: object = None, message: str = ""):
        super().__init__("Speech provider rejected the request.")
        self.code = str(code) if isinstance(code, (str, int)) else ""
        self.message = message


class LiveTranscription(Protocol):
    rate: int
    frame_ms: int

    async def append(self, pcm: bytes) -> None: ...
    async def finish(self) -> None: ...
    def transcripts(self) -> AsyncIterator[str]: ...


def supports_speech_model(provider: str, model_name: str, model_type: str) -> bool:
    from app.adapters.llm.providers.speech import supports_speech_model as _supports

    return _supports(provider, model_name, model_type)


def live_transcription(
    model: RegisteredModel,
    settings: Settings,
) -> AbstractAsyncContextManager[LiveTranscription]:
    from app.adapters.llm.speech_stream import connect_speech

    return connect_speech(model, settings)


async def transcribe_recording(
    model: RegisteredModel, settings: Settings, pcm: bytes
) -> str:
    from app.adapters.llm.speech_recording import transcribe

    return await transcribe(model, settings, pcm)


async def test_speech_connection(
    provider: str,
    model_name: str,
    model_type: str,
    credentials: dict[str, str],
    *,
    timeout: float,
) -> None:
    if model_type == "STT":
        from app.adapters.llm.speech_recording import test_recording_connection

        await test_recording_connection(
            provider, model_name, credentials, timeout=timeout
        )
    elif model_type == "STT_REALTIME":
        from app.adapters.llm.speech_stream import test_realtime_connection

        await test_realtime_connection(
            provider, model_name, credentials, timeout=timeout
        )
    else:
        raise ModelProviderError("Unsupported speech model.")
