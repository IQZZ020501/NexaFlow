"""Transport-neutral contract for a single microphone recording."""

from __future__ import annotations

from typing import TYPE_CHECKING

from app.ports.llm import ModelProviderError

if TYPE_CHECKING:
    from app.entities.models import RegisteredModel
    from app.infra.config.settings import Settings


class SpeechRejected(ModelProviderError):
    """The speech provider reported a failure despite a successful HTTP status."""

    def __init__(self, code: object = None, message: str = ""):
        super().__init__("Speech provider rejected the request.")
        self.code = str(code) if isinstance(code, (str, int)) else ""
        self.message = message


def supports_speech_model(provider: str, model_name: str) -> bool:
    from app.adapters.llm.providers.speech import supports_speech_model as _supports

    return _supports(provider, model_name)


async def transcribe_recording(
    model: RegisteredModel, settings: Settings, pcm: bytes
) -> str:
    from app.adapters.llm.speech_recording import transcribe

    return await transcribe(model, settings, pcm)


async def test_speech_connection(
    provider: str,
    model_name: str,
    credentials: dict[str, str],
    *,
    timeout: float,
) -> None:
    from app.adapters.llm.speech_recording import test_recording_connection

    await test_recording_connection(provider, model_name, credentials, timeout=timeout)
