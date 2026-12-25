"""Speech input for authenticated console and published Agent chats."""

import asyncio
from time import monotonic

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.security import HTTPAuthorizationCredentials
from starlette.requests import ClientDisconnect

from app.api.deps import (
    AppSettingsDep,
    CurrentUserDep,
    DbSessionDep,
    get_current_user,
    require_password_changed,
)
from app.application.agents import AgentSpeech, prepare_agent_speech

router = APIRouter(tags=["agent-speech"])
CONSOLE = "/workspaces/{workspace_id}/agents/{agent_id}/speech"
PUBLIC = "/public/agents/{agent_id}/speech"
# 60 seconds of mono, signed little-endian PCM16.
MAX_SECONDS = 60
RECORDING_BYTES = 16000 * 2 * MAX_SECONDS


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
    speech = await prepare_agent_speech(
        db, settings, user, agent_id, workspace_id, realtime=False
    )
    return await _recording(request, speech)


@router.post(PUBLIC)
async def transcribe_public(
    agent_id: str,
    request: Request,
    db: DbSessionDep,
    user: CurrentUserDep,
    settings: AppSettingsDep,
) -> dict[str, str]:
    speech = await prepare_agent_speech(
        db, settings, user, agent_id, None, realtime=False
    )
    return await _recording(request, speech)


async def _relay(socket: WebSocket, speech: AgentSpeech) -> None:
    async with speech.live() as upstream:
        await socket.send_json(
            {"type": "ready", "rate": upstream.rate, "frame_ms": upstream.frame_ms}
        )

        async def send_audio() -> None:
            started = monotonic()
            total = 0
            frame_size = upstream.rate * 2 * upstream.frame_ms // 1000
            short = False
            while True:
                message = await asyncio.wait_for(socket.receive(), timeout=10)
                if message["type"] == "websocket.disconnect":
                    raise WebSocketDisconnect()
                if message.get("text") == "finish" and total >= upstream.rate // 5:
                    await upstream.finish()
                    return
                data = message.get("bytes")
                if not data or short or len(data) > frame_size or len(data) % 2:
                    raise ValueError("Invalid audio frame.")
                short = len(data) < frame_size
                total += len(data)
                # A small allowance absorbs scheduling jitter, not accelerated uploads.
                duration = total / (upstream.rate * 2)
                if duration > MAX_SECONDS or duration > monotonic() - started + 2:
                    raise ValueError("Audio limit exceeded.")
                await upstream.append(data)

        async def receive_text() -> None:
            async for text in upstream.transcripts():
                await socket.send_json({"type": "transcript", "text": text})

        writer = asyncio.create_task(send_audio())
        reader = asyncio.create_task(receive_text())
        try:
            done, _ = await asyncio.wait(
                {reader, writer}, return_when=asyncio.FIRST_COMPLETED
            )
            if writer in done:
                await writer
            await asyncio.wait_for(reader, timeout=15)
            await socket.send_json({"type": "done"})
        finally:
            for task in (writer, reader):
                task.cancel()
            await asyncio.gather(writer, reader, return_exceptions=True)


@router.websocket(CONSOLE + "/live")
@router.websocket(PUBLIC + "/live")
async def transcribe_live(socket: WebSocket, agent_id: str, db: DbSessionDep) -> None:
    # Browsers cannot add a Bearer header to an upgrade. Authenticate in the
    # first frame, never in a URL, cookie, subprotocol, or provider message.
    await socket.accept()
    try:
        settings = socket.app.state.settings
        token = await asyncio.wait_for(socket.receive_text(), timeout=5)
        if not token or len(token) > 4096:
            raise ValueError("Invalid authentication.")
        credentials = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
        user = await require_password_changed(
            await get_current_user(credentials, settings, db)
        )
        speech = await prepare_agent_speech(
            db,
            settings,
            user,
            agent_id,
            socket.path_params.get("workspace_id"),
            realtime=True,
        )
        async with asyncio.timeout(MAX_SECONDS + 35):
            await _relay(socket, speech)
    except WebSocketDisconnect:
        return
    except (HTTPException, ValueError, KeyError):
        await socket.close(code=1008)
    except Exception:
        # Never log provider payloads, bearer tokens or signed URLs.
        await socket.close(code=1011)
    else:
        await socket.close()
