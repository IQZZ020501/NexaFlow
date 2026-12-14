"""Keep each native CLI alive only for the owner's device authorization attempt."""

import asyncio
import re
from datetime import UTC

from fastapi import HTTPException

from app.entities.defaults import utc_now
from app.infra.db.repositories.tools import integrations as repository
from app.infra.db.session import get_session_factory
from app.ports import integrations as provider_api

# Existing Tencent HTTP grants cannot initialize a native CLI profile.
TENCENT_PROFILE_REVISION = 1
PROVIDERS = {"tencent_meeting", "github", "notion"}
_FAILED = "Integration authorization failed. Please authorize again."
_TENCENT_URL = re.compile(
    r"https://meeting\.tencent\.com/marketplace/tencentmeeting-cli-auth\.html"
    r"\?code=[A-Za-z0-9_~+.=%-]{1,4096}"
)
_pending: set[asyncio.Task] = set()
_CHECK_SECONDS = 5


async def _login(provider, workspace_id, attempt, settings, on_login):
    # Cancellation or replacement can be handled by a different API worker.
    # Don't hold a transaction or a database connection while the user signs in.
    guest = asyncio.create_task(
        provider_api.login_cli(provider, workspace_id, settings, on_login)
    )
    try:
        while True:
            done, _ = await asyncio.wait({guest}, timeout=_CHECK_SECONDS)
            if done:
                return guest.result()
            async with get_session_factory()() as db:
                saved = await repository.authorization(db, attempt.state_hash)
            if (
                not saved
                or saved.status != "pending"
                or saved.generation != attempt.generation
            ):
                raise provider_api.IntegrationProviderError(_FAILED)
    finally:
        if not guest.done():
            guest.cancel()
        await asyncio.gather(guest, return_exceptions=True)


async def _save(attempt, ciphertext):
    async with get_session_factory()() as db:
        saved = await repository.authorization(db, attempt.state_hash, lock=True)
        if (
            not saved
            or saved.status != "pending"
            or saved.generation != attempt.generation
            or saved.expires_at.replace(tzinfo=UTC) <= utc_now()
        ):
            return
        saved.secrets_ciphertext = ciphertext
        saved.status = "ready" if ciphertext else "failed"
        await repository.save_authorization(db, saved)
        await db.commit()


async def start(provider, workspace_id, attempt, settings, seal):
    link = asyncio.get_running_loop().create_future()

    def on_login(value):
        if link.done():
            return
        if provider == "github" and re.fullmatch(r"[A-Z0-9]{4}-[A-Z0-9]{4}", value):
            link.set_result(
                {
                    "authorization_url": "https://github.com/login/device",
                    "user_code": value,
                }
            )
        elif provider == "notion" and re.fullmatch(r"[A-Z0-9]{3}-[A-Z0-9]{3}", value):
            link.set_result(
                {
                    "authorization_url": (
                        "https://app.notion.com/workers/cli-login?verificationCode="
                        + value
                    ),
                    "user_code": value,
                }
            )
        elif provider == "tencent_meeting" and _TENCENT_URL.fullmatch(value):
            link.set_result({"authorization_url": value})

    async def run():
        try:
            grant = await _login(provider, workspace_id, attempt, settings, on_login)
            if not link.done():
                raise provider_api.IntegrationProviderError(_FAILED)
            await _save(attempt, seal(grant, settings))
        except Exception as exc:
            if not link.done():
                message = (
                    str(exc)
                    if isinstance(exc, provider_api.IntegrationProviderError)
                    else _FAILED
                )
                link.set_exception(HTTPException(502, message))
            await _save(attempt, "")

    def finished(task):
        _pending.discard(task)
        if not task.cancelled():
            task.exception()  # No provider output or personal data in task logs.

    task = asyncio.create_task(run())
    _pending.add(task)
    task.add_done_callback(finished)
    try:
        # The isolated CLI polls after the browser receives the URL. The
        # encrypted result is consumed under the normal callback row locks,
        # even if that HTTP request is served by another API worker.
        return await asyncio.wait_for(link, timeout=40)
    except (TimeoutError, asyncio.CancelledError) as exc:
        task.cancel()
        if isinstance(exc, asyncio.CancelledError):
            raise
        raise HTTPException(502, _FAILED) from exc
