"""Speech input for authenticated console and published Agent chats."""

import asyncio

from fastapi import APIRouter, HTTPException, Request
from starlette.requests import ClientDisconnect

from app.api.deps import AppSettingsDep, CurrentUserDep, DbSessionDep
from app.application.agents import AgentSpeech, prepare_agent_speech

router = APIRouter(tags=["agent-speech"])
CONSOLE = "/workspaces/{workspace_id}/agents/{agent_id}/speech"
PUBLIC = "/public/agents/{agent_id}/speech"
# 60 seconds of mono, signed little-endian PCM16.
RECORDING_BYTES = 16000 * 2 * 60


async def _recording(request: Request, speech: AgentSpeech) -> dict[str, str]:
    if request.headers.get("content-type") != "application/octet-stream":
        raise HTTPException(415, "Expected PCM16 audio.")
    pcm = bytearray()
    try:
        async with asyncio.timeout(20):
            async for chunk in request.stream():
                if len(chunk) + len(pcm) > RECORDING_BYTES:
                    raise HTTPException(413, "Recording too large.")
                pcm.extend(chunk)
    except (ClientDisconnect, TimeoutError):
        raise HTTPException(408, "Recording interrupted.") from None
    if len(pcm) < 3200 or len(pcm) % 2:
        raise HTTPException(422, "Invalid recording.")
    return {"text": await speech.transcribe(bytes(pcm))}


@router.post(CONSOLE)
async def transcribe_console(
    workspace_id: str,
    agent_id: str,
    request: Request,
    db: DbSessionDep,
    user: CurrentUserDep,
    settings: AppSettingsDep,
) -> dict[str, str]:
    speech = await prepare_agent_speech(db, settings, user, agent_id, workspace_id)
    return await _recording(request, speech)


@router.post(PUBLIC)
async def transcribe_public(
    agent_id: str,
    request: Request,
    db: DbSessionDep,
    user: CurrentUserDep,
    settings: AppSettingsDep,
) -> dict[str, str]:
    speech = await prepare_agent_speech(db, settings, user, agent_id, None)
    return await _recording(request, speech)
