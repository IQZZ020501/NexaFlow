"""Confirmed guest destruction, idle eviction and orphan reconciliation."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta

from opensandbox import Sandbox, SandboxManager
from opensandbox.models import SandboxFilter
from opensandbox.models.execd import RunCommandOpts

from app.adapters.execution import pool
from app.adapters.execution.capacity import CapacityScope
from app.infra.db.repositories.execution.sessions import aware
from app.infra.execution.placement import host_fingerprint, require_host
from app.infra.execution.profile import execution_profile
from app.infra.observability.logger import log_event
from app.ports.execution import ExecutionError

logger = logging.getLogger(__name__)
CLEANUP_TIMEOUT_SECONDS = 10.0
CLEANUP_REQUEST_TIMEOUT_SECONDS = 30.0
_pending_cleanups: set[asyncio.Task] = set()


async def _matches_checkpoint(platform, record, digest):
    # Run only the image's read-only verifier. No renewal, creation or user
    # program. An older image or an unavailable guest simply retains its slot.
    guest = await Sandbox.connect(
        record.sandbox_id,
        connection_config=platform._connection_config(5, request_timeout_seconds=5),
    )
    try:
        result = await guest.commands.run(
            f"/opt/nexaflow/.venv/bin/python -I /opt/nexaflow/runtime/idle.py {digest}",
            opts=RunCommandOpts(timeout=timedelta(seconds=5), uid=65532, gid=65532),
        )
        return not result.error and result.exit_code == 0
    finally:
        await guest.close()


async def reclaim_idle(platform):
    settings = platform.settings
    # A slow control plane must not monopolize the periodic cleanup pass.
    loop = asyncio.get_running_loop()
    deadline = loop.time() + CLEANUP_TIMEOUT_SECONDS
    candidates = await platform.store.idle_candidates(settings.opensandbox_host_id)
    for record, version in candidates:
        if loop.time() >= deadline:
            break
        try:
            require_host(settings, record)
            if record.profile_fingerprint != execution_profile(settings)["fingerprint"]:
                continue
            digest = None if record.environments else await platform.store.saved_digest(record)
            if digest:
                async with asyncio.timeout_at(min(deadline, loop.time() + 8)):
                    matches = await _matches_checkpoint(platform, record, digest)
                if matches:
                    if await platform.store.close_if_idle(record, version, digest):
                        await close_record(platform, record, deadline=deadline)
                    continue
            # Scratch state or installed packages require the same guest. Keep
            # the capacity reservation and the original native TTL while paused.
            if loop.time() < deadline and await platform.store.reserve_pause(
                record, version
            ):
                try:
                    async with asyncio.timeout_at(deadline):
                        await pause_or_resume(platform, record, pause=True)
                finally:
                    await platform.store.release(record)
        except Exception:
            logger.warning(
                "OpenSandbox idle check deferred", extra={"session_id": record.id}
            )


async def pause_or_resume(platform, record, *, pause):
    manager = await SandboxManager.create(
        connection_config=platform._connection_config(5, request_timeout_seconds=5)
    )
    try:
        if pause:
            await manager.pause_sandbox(record.sandbox_id)
        else:
            info = await manager.get_sandbox_info(record.sandbox_id)
            if info.status.state.lower() == "paused":
                await manager.resume_sandbox(record.sandbox_id)
            elif info.status.state.lower() != "running":
                raise ExecutionError("Sandbox is not ready to resume.")
    finally:
        await manager.close()


async def reclaim_sessions(platform) -> None:
    if not platform.settings.execution_enabled:
        return
    for record in await platform.store.reclaimable(
        platform.settings.opensandbox_host_id
    ):
        try:
            await close_record(platform, record)
        except Exception:
            logger.warning(
                "OpenSandbox session cleanup deferred", extra={"session_id": record.id}
            )
    await reclaim_idle(platform)
    for admission in await platform.store.due_admissions(
        platform.settings.opensandbox_host_id
    ):
        if admission.host_id == platform.settings.opensandbox_host_id:
            try:
                require_host(platform.settings, admission)
                await platform.capacity.release_reservation(
                    admission.id,
                    CapacityScope(
                        workspace_key=admission.workspace_id,
                        consumer_key=admission.consumer_key,
                    ),
                )
            except Exception:
                logger.warning(
                    "OpenSandbox quota cleanup deferred",
                    extra={"admission_id": admission.id},
                )
    tracked = await platform.store.tracked(platform.settings.opensandbox_host_id)
    manager = None
    try:
        manager = await SandboxManager.create(
            connection_config=platform._connection_config(
                10, request_timeout_seconds=10
            )
        )
        page = 1
        orphans = []
        while True:
            result = await manager.list_sandbox_infos(
                SandboxFilter(metadata={"owner": "nexaflow"}, page=page, page_size=100)
            )
            for info in result.sandbox_infos:
                metadata = info.metadata or {}
                if metadata.get("owner") != "nexaflow":
                    raise ExecutionError(
                        "Control plane ignored the sandbox owner filter."
                    )
                if metadata.get("control_plane") not in {
                    None,
                    host_fingerprint(platform.settings)[:32],
                } or (
                    platform.settings.opensandbox_hosts
                    and metadata.get("control_plane") is None
                ):
                    continue
                # Creation/publish is not atomic across the DB and control plane.
                if (
                    info.id not in tracked.values()
                    and not (
                        metadata.get("session") in tracked
                        and tracked[metadata["session"]] is None
                    )
                    and metadata.get("purpose") != "ephemeral"
                    and metadata.get("pool")
                    not in pool.current_pool_names(platform.settings)
                    and (datetime.now(UTC) - info.created_at).total_seconds() > 120
                ):
                    orphans.append((info.id, metadata.get("session")))
            if not result.pagination.has_next_page:
                break
            page += 1
        # An acquired warm guest can be old while its new DB owner is still
        # publishing; refresh before deletion and honor creating intents.
        tracked = await platform.store.tracked(platform.settings.opensandbox_host_id)
        for sandbox_id, session_id in orphans:
            if sandbox_id not in tracked.values() and not (
                session_id in tracked and tracked[session_id] is None
            ):
                try:
                    await manager.kill_sandbox(sandbox_id)
                except Exception:
                    logger.warning(
                        "OpenSandbox orphan cleanup deferred",
                        extra={"sandbox_id": sandbox_id},
                    )
    except ExecutionError:
        raise
    except Exception:
        logger.warning(
            "OpenSandbox orphan reconciliation deferred; control plane is unavailable."
        )
    finally:
        if manager is not None:
            await manager.close()


async def close_record(platform, record, *, owned=False, deadline=None):
    require_host(platform.settings, record)
    if not await platform.store.closing(record, owned=owned):
        return
    cached = platform._sessions.pop(record.id, None)
    # Older workers may have left the missing guest's ID on a pending replacement.
    if record.creation_pending and aware(record.expires_at) > datetime.now(UTC):
        return
    if not record.sandbox_id:
        await record_closed(platform, record)
        return
    if cached is not None and cached.sandbox.id != record.sandbox_id:
        await cached.sandbox.close()
        cached = None
    guest = cached.sandbox if cached else record.sandbox_id
    await destroy_sandbox(platform, guest, deadline=deadline, record=record)


async def record_closed(platform, record):
    # Keep the cleanup lease and token durable until Redis acknowledges release.
    # A new holder can retry without issuing a second DELETE.
    if not record.capacity_token:
        return await platform.store.closed(record)
    if not await platform.store.confirm_deleted(platform.settings, record):
        return False
    scope = platform._record_scope(record)
    if not await platform.capacity.release(record.capacity_token, scope):
        raise ExecutionError("Sandbox capacity release is pending.")
    if record.capacity_reservation:
        identity = record.capacity_reservation["id"]
        if not await platform.store.reservation_held(identity):
            if not await platform.capacity.release_reservation(identity, scope):
                raise ExecutionError("Sandbox reservation release is pending.")
    return await platform.store.closed(record)


async def _delete_guest(platform, sandbox):
    # Bound the background request below the lease, even for cached SDK handles.
    try:
        async with asyncio.timeout(CLEANUP_REQUEST_TIMEOUT_SECONDS):
            if isinstance(sandbox, str):
                await platform._delete_sandbox(sandbox)
            else:
                await sandbox.destroy()
    except Exception as exc:
        if not _sandbox_is_missing(exc):
            raise


async def destroy_sandbox(
    platform, sandbox: Sandbox | str, *, deadline=None, record=None
) -> bool:
    sandbox_id = sandbox if isinstance(sandbox, str) else sandbox.id
    key = platform._sandbox_key(sandbox_id)
    slot = platform._capacity_slots.get(key)
    scope = platform._scope_slots.get(key)
    loop = asyncio.get_running_loop()
    started = loop.time()
    context = {
        "sandbox_id": sandbox_id,
        "host_id": platform.settings.opensandbox_host_id,
    }
    if record is not None:
        context.update(session_id=record.id, agent_run_id=record.run_id)

    async def destroy() -> bool:
        deleted_at = None
        try:
            await _delete_guest(platform, sandbox)
            deleted_at = loop.time()
            context["delete_ms"] = round((deleted_at - started) * 1000)
            if record is not None:
                closed = await record_closed(platform, record)
            else:
                if scope and scope.reservation.get("ephemeral"):
                    await platform.store.release_admission(scope.reservation["id"])
                await platform.capacity.release(slot, scope)
                closed = True
        except Exception as exc:
            log_event(
                logger, logging.WARNING, "OpenSandbox cleanup failed.",
                **context,
                stage="delete" if deleted_at is None else "finalize",
                elapsed_ms=round((loop.time() - started) * 1000),
                error_type=type(exc).__name__,
                status_code=getattr(exc, "status_code", None)
                or getattr(getattr(exc, "response", None), "status_code", None),
            )
            return False
        finished = loop.time()
        log_event(
            logger, logging.INFO, "OpenSandbox cleanup completed.",
            **context,
            outcome="closed" if closed else "superseded",
            finalize_ms=round((finished - deleted_at) * 1000),
            elapsed_ms=round((finished - started) * 1000),
        )
        return closed

    cleanup = asyncio.create_task(destroy())
    # Keep the task alive even if the foreground caller times out or is cancelled.
    _pending_cleanups.add(cleanup)
    cleanup.add_done_callback(_consume_cleanup)
    try:
        remaining = CLEANUP_TIMEOUT_SECONDS
        if deadline is not None:
            remaining = min(remaining, max(0, deadline - loop.time()))
        done, _ = await asyncio.wait({cleanup}, timeout=remaining)
        if done:
            return cleanup.result()
        log_event(
            logger, logging.WARNING, "OpenSandbox cleanup continues in background.",
            **context,
            stage="finalize" if "delete_ms" in context else "delete",
            elapsed_ms=round((loop.time() - started) * 1000),
        )
        return False
    finally:
        platform._capacity_slots.pop(key, None)
        platform._scope_slots.pop(key, None)


def _sandbox_is_missing(exc: BaseException) -> bool:
    # Some SDK versions re-raise the converted exception from itself.
    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        if (
            getattr(exc, "status_code", None) == 404
            or getattr(getattr(exc, "response", None), "status_code", None) == 404
        ):
            return True
        exc = exc.__cause__
    return False


def _consume_cleanup(task):
    _pending_cleanups.discard(task)
    if not task.cancelled():
        task.exception()
