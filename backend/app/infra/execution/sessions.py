"""Short transactions for Run and sandbox fencing; never hold a DB lock during I/O."""

import hashlib
from datetime import timedelta
from uuid import uuid4

from sqlalchemy.exc import IntegrityError

from app.entities.execution import ExecutionSession
from app.infra.db.repositories.execution import idle, placements
from app.infra.db.repositories.execution import sessions as repository
from app.infra.db.repositories.governance import network as network_repository
from app.infra.db.session import database_now, get_session_factory
from app.infra.execution.placement import host_fingerprint, require_host
from app.infra.execution.profile import require_execution_profile
from app.ports.execution import ExecutionBusy, ExecutionNotStarted

CLEANUP_LEASE_SECONDS = 60


def _capacity_lock_key(settings):
    return (
        "nexaflow:execution-placement"
        if settings.opensandbox_hosts
        else settings.opensandbox_url
    )


class SessionStore:
    async def current_network_rules(self) -> dict[str, str]:
        async with get_session_factory()() as db:
            return (await network_repository.get(db)).rules

    async def admit(self, settings, session, scope, reserve, *, intent=None):
        """Serialize admission and persist intent before any external creation."""
        async with get_session_factory()() as db:
            await repository.lock_capacity(db, _capacity_lock_key(settings))
            now = await database_now(db)
            if session is not None:
                info = await repository.run_for_execution(
                    db, scope.workspace_id, scope.run_id
                )
                if (
                    not info
                    or info[0].deadline_at <= now
                    or (
                        scope.worker_task_id is not None
                        and info[0].worker_task_id != scope.worker_task_id
                    )
                ):
                    raise ExecutionBusy("Run execution lease was lost.")
            token, reservation = await reserve(
                await repository.capacity_records(db, now)
            )
            if session is not None:
                saved = await repository.update_owned(
                    db,
                    session,
                    session.holder,
                    capacity_token=token,
                    capacity_reservation=reservation,
                    # A lost replacement reply must not leave the old ID usable.
                    sandbox_id=None,
                    creation_pending=True,
                )
                if not saved:
                    raise ExecutionBusy("Run sandbox lease was lost.")
            elif intent is not None:
                await placements.create(db, intent)
            await db.commit()
        if session is not None:
            session.capacity_token = token
            session.capacity_reservation = reservation
            session.sandbox_id = None
            session.creation_pending = True
        return token

    async def acquire(self, settings, scope, timeout, *, purpose="run", owner_key=""):
        if purpose != "run":
            raise ExecutionNotStarted("Only Run execution sessions are supported.")
        holder = uuid4().hex
        async with get_session_factory()() as db:
            now = await database_now(db)
            info = await repository.run_for_execution(
                db, scope.workspace_id, scope.run_id
            )
            if info is None or info[0].deadline_at <= now:
                raise ExecutionNotStarted("Run execution has ended or expired.")
            run, profile = info
            if (
                scope.worker_task_id is not None
                and run.worker_task_id != scope.worker_task_id
            ):
                raise ExecutionBusy("Run execution lease was lost.")
            require_execution_profile(settings, profile)
            session = await repository.live_session(
                db, scope.workspace_id, scope.run_id, purpose, owner_key
            )
            stale = bool(
                session
                and session.holder
                and session.holder_expires_at
                and repository.aware(session.holder_expires_at) <= now
            )
            if session and session.state == "closing":
                if session.creation_pending:
                    raise ExecutionNotStarted(
                        "Previous sandbox creation could not be confirmed. "
                        "Execution is unavailable for this Run; continue with other tools."
                    )
                raise ExecutionBusy(
                    "Previous Run sandbox cleanup is pending.",
                    reason="environment_cleanup",
                )
            reset = bool(
                session is None
                and await repository.previous_session(
                    db, scope.workspace_id, scope.run_id, purpose, owner_key
                )
            )
            if session and (
                session.expires_at is not None
                and repository.aware(session.expires_at) <= now
                or session.profile_fingerprint
                != profile["fingerprint"]
                or session.image != profile["image"]
            ):
                await repository.mark_closing(db, session.id)
                await db.commit()
                raise ExecutionBusy(
                    "Expired Run sandbox cleanup is pending.",
                    reason="environment_cleanup",
                )
            # Covers startup; the command watchdog keeps a much shorter lease.
            until = now + timedelta(seconds=60)
            expires = run.deadline_at + timedelta(seconds=60)
            if session is None:
                session = ExecutionSession(
                    workspace_id=scope.workspace_id,
                    run_id=scope.run_id,
                    host_id=settings.opensandbox_host_id,
                    host_fingerprint=host_fingerprint(settings),
                    purpose=purpose,
                    owner_key=owner_key,
                    image=profile["image"],
                    profile_fingerprint=profile["fingerprint"],
                    holder=holder,
                    holder_expires_at=until,
                    expires_at=expires,
                    consumer_key=hashlib.sha256(
                        f"{scope.workspace_id}:{run.access_source}:{run.consumer_id}".encode()
                    ).hexdigest()
                    if run.access_source in {"public", "api", "automation"}
                    else None,
                )
                if run.reservation_profiles:
                    session.capacity_reservation = {
                        "id": hashlib.sha256(
                            f"{scope.workspace_id}:{scope.run_id}".encode()
                        ).hexdigest()[:32],
                        "profiles": list(run.reservation_profiles),
                        "member": "run",
                        "owner": session.id,
                    }
                try:
                    await repository.create(db, session)
                except IntegrityError as exc:
                    await db.rollback()
                    raise ExecutionBusy(
                        "Run sandbox creation is already in progress."
                    ) from exc
            else:
                require_host(settings, session)
                if not await repository.claim(db, session.id, holder, until, now):
                    raise ExecutionBusy("Run sandbox is owned by another command.")
                session.holder = holder
                session.holder_expires_at = until
                session.expires_at = expires
                await repository.update_owned(db, session, holder, expires_at=expires)
            await db.commit()
            return session, run, reset, stale

    async def acquire_existing(
        self, settings, scope, timeout, *, purpose="run", owner_key=""
    ):
        """Claim an existing live session without ever creating one.

        A read must not bring a guest into existence: a missing session means
        the workspace is gone, and creating a fresh guest would only produce
        an empty workspace to fail in.
        """
        if purpose != "run":
            raise ExecutionNotStarted("Only Run execution sessions are supported.")
        holder = uuid4().hex
        async with get_session_factory()() as db:
            now = await database_now(db)
            info = await repository.run_for_execution(
                db, scope.workspace_id, scope.run_id
            )
            if info is None or info[0].deadline_at <= now:
                raise ExecutionNotStarted("Run execution has ended or expired.")
            run, profile = info
            if (
                scope.worker_task_id is not None
                and run.worker_task_id != scope.worker_task_id
            ):
                raise ExecutionBusy("Run execution lease was lost.")
            require_execution_profile(settings, profile)
            session = await repository.live_session(
                db, scope.workspace_id, scope.run_id, purpose, owner_key
            )
            if session is None:
                raise ExecutionNotStarted("Run sandbox no longer exists.")
            require_host(settings, session)
            if session.state == "closing":
                raise ExecutionBusy("Previous Run sandbox cleanup is pending.")
            if (
                session.expires_at is not None
                and repository.aware(session.expires_at) <= now
            ):
                raise ExecutionNotStarted("Run sandbox expired.")
            if (
                session.profile_fingerprint
                != profile["fingerprint"]
                or session.image != profile["image"]
            ):
                raise ExecutionNotStarted(
                    "Execution image or network profile changed after run creation."
                )
            stale = bool(
                session.holder
                and session.holder_expires_at
                and repository.aware(session.holder_expires_at) <= now
            )
            until = now + timedelta(seconds=60)
            if not await repository.claim(db, session.id, holder, until, now):
                raise ExecutionBusy("Run sandbox is owned by another command.")
            session.holder = holder
            session.holder_expires_at = until
            await repository.update_owned(db, session, holder)
            await db.commit()
            return session, run, False, stale

    async def publish(self, session, *, scope=None, **values):
        reset = values.pop("workspace_reset", False)
        async with get_session_factory()() as db:
            if scope is not None:
                now = await database_now(db)
                info = await repository.run_for_execution(
                    db, scope.workspace_id, scope.run_id
                )
                if (
                    not info
                    or info[0].deadline_at <= now
                    or (
                        scope.worker_task_id is not None
                        and info[0].worker_task_id != scope.worker_task_id
                    )
                ):
                    raise ExecutionBusy("Run execution lease was lost.")
            saved = await repository.update_owned(db, session, session.holder, **values)
            if not saved:
                raise ExecutionBusy("Run sandbox lease was lost.")
            if reset:
                await repository.record_workspace_reset(db, session, values["sandbox_id"])
            await db.commit()
        for name, value in values.items():
            setattr(session, name, value)

    async def current(self, session, scope):
        async with get_session_factory()() as db:
            now = await database_now(db)
            info = await repository.run_for_execution(
                db, scope.workspace_id, scope.run_id
            )
            row = await repository.get(db, session.id)
            valid = bool(
                info
                and row
                and row.state in {"creating", "ready"}
                and row.holder == session.holder
                and row.holder_expires_at
                and repository.aware(row.holder_expires_at) > now
                and info[0].deadline_at > now
                and (
                    scope.worker_task_id is None
                    or info[0].worker_task_id == scope.worker_task_id
                )
            )
            if valid:
                valid = await repository.update_owned(
                    db,
                    session,
                    session.holder,
                    holder_expires_at=now + timedelta(seconds=15),
                )
                await db.commit()
            return valid

    async def release(self, session):
        async with get_session_factory()() as db:
            await repository.update_owned(
                db, session, session.holder, holder=None, holder_expires_at=None
            )
            await db.commit()

    async def closing(self, session, *, owned=False):
        """Claim cleanup before external I/O, including for a missing guest."""
        holder = uuid4().hex
        async with get_session_factory()() as db:
            now = await database_now(db)
            until = now + timedelta(seconds=CLEANUP_LEASE_SECONDS)
            changed = await repository.claim_cleanup(
                db, session, holder, until, now, owned=owned
            )
            await db.commit()
        if changed:
            session.state = "closing"
            session.holder = holder
            session.holder_expires_at = until
        return changed

    async def confirm_deleted(self, settings, session):
        """Drain concurrent capacity restores before removing the guest from them."""
        async with get_session_factory()() as db:
            await repository.lock_capacity(db, _capacity_lock_key(settings))
            changed = await repository.confirm_deleted(db, session)
            await db.commit()
        if changed:
            session.sandbox_id = None
            session.creation_pending = False
        return changed

    async def closed(self, session):
        async with get_session_factory()() as db:
            changed = await repository.mark_closed(db, session)
            await db.commit()
            return changed

    async def for_run(self, workspace_id, run_id, host_id=None):
        async with get_session_factory()() as db:
            records = await repository.for_run(db, workspace_id, run_id)
            return [
                record
                for record in records
                if host_id is None or record.host_id == host_id
            ]

    async def reclaimable(self, host_id=None):
        async with get_session_factory()() as db:
            records = await repository.reclaimable(db, await database_now(db))
            return [
                record
                for record in records
                if host_id is None or record.host_id == host_id
            ]

    async def idle_candidates(self, host_id):
        async with get_session_factory()() as db:
            return await idle.candidates(db, await database_now(db), host_id, include_installed=True)

    async def reserve_pause(self, session, version):
        holder = uuid4().hex
        async with get_session_factory()() as db:
            if not await idle.reserve_pause(db, await database_now(db), session, version, holder):
                return False
            await db.commit()
        session.holder = holder
        session.pause_requested = True
        return True

    async def saved_digest(self, session):
        async with get_session_factory()() as db:
            return await idle.saved_digest(db, session)

    async def close_if_idle(self, session, version, digest):
        async with get_session_factory()() as db:
            if not await idle.mark_closing(db, await database_now(db), session, version, digest):
                return False
            await db.commit()
            return True

    async def tracked(self, host_id=None):
        async with get_session_factory()() as db:
            return await repository.tracked_sessions(db, host_id)

    async def release_admission(self, identity):
        async with get_session_factory()() as db:
            await placements.release(db, identity)
            await db.commit()

    async def due_admissions(self, host_id):
        from app.infra.execution.placement import PlacementStore

        return await PlacementStore().release_due(host_id)

    async def reservation_held(self, identity):
        async with get_session_factory()() as db:
            now = await database_now(db)
            placement = await placements.get(db, identity)
            return bool(
                placement
                and not placement.released
                and repository.aware(placement.expires_at) > now
            )
