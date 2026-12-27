"""Database-backed Run fencing checks, isolated from application databases."""

import asyncio
from dataclasses import replace
from datetime import timedelta
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import tests.support  # noqa: F401
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from tests.support import settings

from app.adapters.execution import lifecycle
from app.adapters.execution import opensandbox as adapter
from app.domain.agents.models import AgentRunState
from app.domain.execution.models import ExecutionSession as SessionRow
from app.entities.defaults import utc_now
from app.entities.execution import ExecutionSession
from app.entities.runs import AgentRun
from app.infra.db.base import Base
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.execution import sessions as repository
from app.infra.execution import sessions
from app.infra.execution.profile import execution_profile
from app.ports.execution import ExecutionBusy, ExecutionNotStarted, ExecutionScope


async def check():
    config = replace(
        settings(), opensandbox_api_key="test", opensandbox_image="test-image"
    )
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as db:
        await db.run_sync(Base.metadata.create_all)
    run = AgentRun(
        workspace_id="workspace",
        agent_id="agent",
        requested_by_user_id="user",
        configuration_source="draft",
        status="running_v2",
        worker_task_id="worker-1",
        execution_deadline_at=utc_now() + timedelta(seconds=900),
        application_snapshot={
            "execution_profile": execution_profile(config),
            "sandbox_requirements": {
                "schema_version": 1,
                "profiles": ["standard", "standard"],
            },
        },
    )
    async with factory() as db:
        await runs.create_agent_run(db, run)
        await db.commit()
    scope = ExecutionScope(run.workspace_id, "command", run.id, "worker-1")
    store = sessions.SessionStore()
    try:
        with patch.object(sessions, "get_session_factory", return_value=factory):
            try:
                await store.acquire_existing(config, scope, 10)
            except ExecutionNotStarted:
                pass
            else:
                raise AssertionError("Read created a missing session")
            assert await store.for_run(scope.workspace_id, scope.run_id) == []
            first, _, reset, _ = await store.acquire(config, scope, 10)
            assert first.capacity_reservation["profiles"] == ["standard"]
            assert first.capacity_reservation["member"] == "run"
            try:
                await store.acquire(config, scope, 10, purpose="mcp", owner_key="legacy")
            except ExecutionNotStarted:
                pass
            else:
                raise AssertionError("Legacy MCP execution session was admitted")
            admitted_records = []

            async def reserve(records):
                admitted_records.extend(records)
                return (
                    f"{first.capacity_reservation['id']}:1",
                    first.capacity_reservation,
                )

            await store.admit(config, first, scope, reserve)
            assert not admitted_records and first.creation_pending
            assert (
                not reset
                and first.expires_at
                == run.execution_deadline_at + timedelta(seconds=60)
            )
            try:
                await store.acquire(config, scope, 10)
            except ExecutionBusy:
                pass
            else:
                raise AssertionError("Concurrent holder acquired a live session")
            await store.publish(
                first,
                sandbox_id="guest",
                state="ready",
                creation_pending=False,
                environments={"python": {"environment_hash": "hash"}},
            )
            # Tracked recreation must replace the old ID in the same transaction
            # as admission. A crash before publishing must leave only the intent.
            await store.admit(config, first, scope, reserve)
            async with factory() as db:
                pending = await repository.get(db, first.id)
            assert pending.creation_pending and pending.sandbox_id is None
            assert first.creation_pending and first.sandbox_id is None
            await store.publish(first, sandbox_id="guest", creation_pending=False)
            await store.release(first)
            second, _, _, _ = await store.acquire(config, scope, 10)
            assert (
                second.id == first.id
                and second.sandbox_id == "guest"
                and second.environments
            )
            assert second.holder != first.holder
            assert not await store.closing(first, owned=True)
            assert not await store.current(first, scope)
            async with factory() as db:
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.run_id == run.id)
                    .values(worker_task_id="worker-2")
                )
                await db.commit()
            assert not await store.current(second, scope)
            try:
                await store.acquire(config, scope, 10)
            except ExecutionBusy:
                pass
            else:
                raise AssertionError("Old Run worker reacquired its sandbox")
            await store.release(second)
            current, _, _, _ = await store.acquire(
                config, replace(scope, worker_task_id="worker-2"), 10
            )
            assert current.sandbox_id == "guest"
            async with factory() as db:
                from app.domain.execution.models import ExecutionSession as Row

                await db.execute(
                    update(Row)
                    .where(Row.id == current.id)
                    .values(holder_expires_at=utc_now() - timedelta(seconds=1))
                )
                await db.commit()
            takeover, _, _, stale = await store.acquire(
                config, replace(scope, worker_task_id="worker-2"), 10
            )
            assert stale and takeover.sandbox_id == "guest"
            assert not await store.current(
                current, replace(scope, worker_task_id="worker-2")
            )
            current = takeover
            async with factory() as db:
                await db.execute(
                    update(Row)
                    .where(Row.id == current.id)
                    .values(holder_expires_at=utc_now() - timedelta(seconds=1))
                )
                await db.commit()
            takeover, _, _, stale = await store.acquire_existing(
                config, replace(scope, worker_task_id="worker-2"), 10
            )
            assert stale and takeover.sandbox_id == "guest"
            assert not await store.current(
                current, replace(scope, worker_task_id="worker-2")
            )
            current = takeover
            assert await store.closing(current, owned=True)
            try:
                await store.acquire(
                    config, replace(scope, worker_task_id="worker-2"), 10
                )
            except ExecutionBusy:
                pass
            else:
                raise AssertionError("Created while previous guest cleanup was pending")
            assert current.id not in {row.id for row in await store.reclaimable()}
            assert await store.closed(current)
            replacement, _, reset, _ = await store.acquire(
                config, replace(scope, worker_task_id="worker-2"), 10
            )
            assert reset and replacement.id != current.id
            await store.publish(replacement, sandbox_id="rebuilt", state="ready", workspace_reset=True)
            async with factory() as db:
                restored = await runs.get_agent_run_by_id(db, run.id, include_events=True)
                resets = [event for event in restored.events if event["type"] == "environment"]
                assert len(resets) == 1 and resets[0]["output"]["workspace_reset"] is True
            await store.release(replacement)
            replacement, _, reset, _ = await store.acquire(config, replace(scope, worker_task_id="worker-2"), 10)
            assert not reset and replacement.sandbox_id == "rebuilt"
            async with factory() as db:
                restored = await runs.get_agent_run_by_id(db, run.id, include_events=True)
                assert len([event for event in restored.events if event["type"] == "environment"]) == 1
            # An idle sweep can never reclaim a held or resumed session.
            async def pause(**values):
                async with factory() as db:
                    await db.execute(
                        update(AgentRunState)
                        .where(AgentRunState.run_id == run.id)
                        .values(status="awaiting_approval_v2", worker_task_id=None,
                                updated_at=utc_now() - timedelta(minutes=3))
                    )
                    await db.execute(
                        update(Row).where(Row.id == replacement.id).values(**values)
                    )
                    await db.commit()

            old = utc_now() - timedelta(minutes=3)
            await pause(last_used_at=old)
            assert not await store.idle_candidates("local")  # holder
            await store.release(replacement)
            await pause(last_used_at=utc_now())
            assert not await store.idle_candidates("local")  # still warm
            await pause(last_used_at=old, environments={"pinned": {}})
            [(candidate, version)] = await store.idle_candidates("local")
            assert not await store.reserve_pause(candidate, version + 1)
            assert await store.reserve_pause(candidate, version)
            await store.release(candidate)
            assert not await store.idle_candidates("local")
            await pause(last_used_at=old, environments={}, pause_requested=False)
            assert not await store.idle_candidates("other")
            async with factory() as db:
                await db.execute(
                    update(AgentRunState).where(AgentRunState.run_id == run.id)
                    .values(status="queued_v2", wait_reason="model_capacity",
                            queued_at=old, updated_at=utc_now())
                )
                await db.commit()
            # Repeated attempts update updated_at but preserve the model wait.
            assert len(await store.idle_candidates("local")) == 1
            await pause(last_used_at=old)
            [(candidate, version)] = await store.idle_candidates("local")
            digest = await store.saved_digest(candidate)
            assert digest and not await store.close_if_idle(candidate, version, "stale")
            async with factory() as db:
                await db.execute(
                    update(AgentRunState).where(AgentRunState.run_id == run.id)
                    .values(status="running_v2", worker_task_id="worker-2")
                )
                await db.commit()
            assert not await store.close_if_idle(candidate, version, digest)
            await pause(last_used_at=old)
            [(candidate, version)] = await store.idle_candidates("local")
            assert await store.close_if_idle(candidate, version, digest)
            assert not await store.close_if_idle(candidate, version, digest)
            async with factory() as db:
                try:
                    await repository.create(
                        db,
                        ExecutionSession(
                            workspace_id=run.workspace_id,
                            run_id=run.id,
                            image="test",
                            profile_fingerprint="test",
                        ),
                    )
                except IntegrityError:
                    await db.rollback()
                else:
                    raise AssertionError("Database admitted duplicate live session")
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.run_id == run.id)
                    .values(status="cancelled")
                )
                await db.commit()
            assert replacement.id in {row.id for row in await store.reclaimable()}
            try:
                await store.acquire(
                    config, replace(scope, worker_task_id="worker-2"), 10
                )
            except ExecutionNotStarted:
                pass
            else:
                raise AssertionError("Cancelled Run executed a command")
            async with factory() as db:
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.run_id == run.id)
                    .values(
                        status="running_v2",
                        execution_deadline_at=utc_now() - timedelta(seconds=1),
                    )
                )
                await db.commit()
            assert replacement.id in {row.id for row in await store.reclaimable()}, (
                "Expired Run was retained until native TTL"
            )
    finally:
        await engine.dispose()


async def check_cleanup_leases():
    config = replace(
        settings(), opensandbox_api_key="test", opensandbox_image="test-image"
    )
    directory = TemporaryDirectory(prefix="nexaflow-cleanup-tests-")
    engine = create_async_engine(f"sqlite+aiosqlite:///{directory.name}/sessions.db")
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as db:
        await db.run_sync(Base.metadata.create_all)
    first = adapter.OpenSandboxExecution(config)
    second = adapter.OpenSandboxExecution(config)
    first.capacity.release = AsyncMock()
    second.capacity.release = AsyncMock()
    first.capacity.release_reservation = AsyncMock()
    second.capacity.release_reservation = AsyncMock()
    barriers = []
    tasks = []

    async def create(name, **values):
        record = ExecutionSession(
            workspace_id="cleanup-workspace",
            run_id=name,
            sandbox_id=name,
            image="test-image",
            profile_fingerprint="test-profile",
            state="ready",
            capacity_token=f"slot-{name}",
            expires_at=utc_now() + timedelta(minutes=10),
        )
        for key, value in values.items():
            setattr(record, key, value)
        async with factory() as db:
            await repository.create(db, record)
            await db.commit()
        return record

    async def saved(record):
        async with factory() as db:
            return await repository.get(db, record.id)

    async def wait_closed(record):
        async with asyncio.timeout(2):
            while True:
                closed = (await saved(record)).state == "closed"
                if closed and first.capacity.release.await_count == 1:
                    return
                await asyncio.sleep(0.005)

    try:
        with patch.object(sessions, "get_session_factory", return_value=factory):
            # Distinct workers race on their own copy of the same durable row.
            record = await create("concurrent-cleanup")
            duplicate = await saved(record)
            entered = asyncio.Event()
            finish = asyncio.Event()
            barriers.append(finish)

            async def held_delete(_sandbox_id):
                entered.set()
                await finish.wait()

            first._delete_sandbox = AsyncMock(side_effect=held_delete)
            second._delete_sandbox = AsyncMock(side_effect=held_delete)
            task = asyncio.create_task(lifecycle.close_record(first, record))
            tasks.append(task)
            await asyncio.wait_for(entered.wait(), 2)
            await lifecycle.close_record(
                second, duplicate, deadline=asyncio.get_running_loop().time()
            )
            await asyncio.sleep(0)
            first._delete_sandbox.assert_awaited_once()
            second._delete_sandbox.assert_not_awaited()
            finish.set()
            await task
            await wait_closed(record)
            first.capacity.release.assert_awaited_once()
            second.capacity.release.assert_not_awaited()

            # The caller's deadline does not relinquish a running cleanup lease.
            first.capacity.release.reset_mock()
            record = await create("background-cleanup")
            entered = asyncio.Event()
            finish = asyncio.Event()
            barriers.append(finish)
            first._delete_sandbox = AsyncMock(side_effect=held_delete)
            second._delete_sandbox = AsyncMock()
            await lifecycle.close_record(
                first, record, deadline=asyncio.get_running_loop().time()
            )
            await asyncio.wait_for(entered.wait(), 2)
            pending = await saved(record)
            assert pending.state == "closing" and pending.holder
            assert repository.aware(pending.holder_expires_at) > utc_now()
            assert not await second.store.closing(pending)
            first.capacity.release.assert_not_awaited()
            finish.set()
            await wait_closed(record)
            first.capacity.release.assert_awaited_once()
            second.capacity.release.assert_not_awaited()

            # A dead worker's lease is recoverable, with a fenced late reply.
            first.capacity.release.reset_mock()
            record = await create("takeover-cleanup")
            entered = asyncio.Event()
            finish = asyncio.Event()
            barriers.append(finish)
            first._delete_sandbox = AsyncMock(side_effect=held_delete)
            await lifecycle.close_record(
                first, record, deadline=asyncio.get_running_loop().time()
            )
            await asyncio.wait_for(entered.wait(), 2)
            old_holder = record.holder
            async with factory() as db:
                await db.execute(
                    update(SessionRow)
                    .where(SessionRow.id == record.id)
                    .values(holder_expires_at=utc_now() - timedelta(seconds=1))
                )
                await db.commit()
            takeover = await saved(record)
            assert await second.store.closing(takeover)
            assert takeover.holder != old_holder
            obsolete_finished = asyncio.Event()
            confirm = first.store.confirm_deleted

            async def report_close(settings, session):
                changed = await confirm(settings, session)
                obsolete_finished.set()
                return changed

            with patch.object(first.store, "confirm_deleted", side_effect=report_close):
                finish.set()
                await asyncio.wait_for(obsolete_finished.wait(), 2)
            current = await saved(record)
            assert current.state == "closing" and current.holder == takeover.holder
            assert not await first.store.closed(record)
            first.capacity.release.assert_not_awaited()
            assert await second.store.closed(takeover)

            # Cancelling the foreground waiter leaves cleanup running and fenced.
            first.capacity.release.reset_mock()
            record = await create("cancelled-cleanup")
            entered = asyncio.Event()
            finish = asyncio.Event()
            barriers.append(finish)
            first._delete_sandbox = AsyncMock(side_effect=held_delete)
            second._delete_sandbox = AsyncMock()
            task = asyncio.create_task(lifecycle.close_record(first, record))
            tasks.append(task)
            await asyncio.wait_for(entered.wait(), 2)
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            else:
                raise AssertionError("Cleanup waiter swallowed cancellation")
            current = await saved(record)
            assert current.state == "closing" and current.holder == record.holder
            await lifecycle.close_record(second, current)
            second._delete_sandbox.assert_not_awaited()
            first.capacity.release.assert_not_awaited()
            finish.set()
            await wait_closed(record)
            first.capacity.release.assert_awaited_once()

            # A failed DELETE keeps capacity until a later lease owner confirms it.
            first.capacity.release.reset_mock()
            record = await create("failed-cleanup")
            first._delete_sandbox = AsyncMock(side_effect=TimeoutError("DELETE timeout"))
            second._delete_sandbox = AsyncMock()
            await lifecycle.close_record(first, record)
            current = await saved(record)
            assert current.state == "closing" and current.holder
            first.capacity.release.assert_not_awaited()
            await lifecycle.close_record(second, current)
            second._delete_sandbox.assert_not_awaited()
            async with factory() as db:
                await db.execute(
                    update(SessionRow)
                    .where(SessionRow.id == record.id)
                    .values(holder_expires_at=utc_now() - timedelta(seconds=1))
                )
                await db.commit()
            await lifecycle.close_record(second, await saved(record))
            second._delete_sandbox.assert_awaited_once_with(record.sandbox_id)
            second.capacity.release.assert_awaited_once()
            first.capacity.release.assert_not_awaited()
            assert (await saved(record)).state == "closed"
            second.capacity.release.reset_mock()

            # An old command holder cannot turn a newer command into cleanup.
            record = await create(
                "stale-command",
                holder="new-command",
                holder_expires_at=utc_now() + timedelta(minutes=1),
            )
            stale = replace(record, holder="old-command")
            second._delete_sandbox = AsyncMock()
            await lifecycle.close_record(second, stale, owned=True)
            second._delete_sandbox.assert_not_awaited()
            current = await saved(record)
            assert current.state == "ready" and current.holder == "new-command"

            # A crash after deletion leaves only the quota release to retry.
            record = await create("interrupted-release")
            first._delete_sandbox = AsyncMock()
            second._delete_sandbox = AsyncMock()
            with patch.object(
                first.capacity, "release", side_effect=RuntimeError("interrupted")
            ):
                await lifecycle.close_record(first, record)
            pending = await saved(record)
            assert pending.state == "closing" and pending.sandbox_id is None
            assert pending.capacity_token == record.capacity_token
            first._delete_sandbox.assert_awaited_once()
            async with factory() as db:
                await db.execute(
                    update(SessionRow)
                    .where(SessionRow.id == record.id)
                    .values(holder_expires_at=utc_now() - timedelta(seconds=1))
                )
                await db.commit()
                assert record.id not in {
                    row.id for row in await repository.capacity_records(db, utc_now())
                }
            retry = next(
                row for row in await second.store.reclaimable() if row.id == record.id
            )
            await lifecycle.close_record(second, retry)
            second._delete_sandbox.assert_not_awaited()
            second.capacity.release.assert_awaited_once_with(
                record.capacity_token, second._record_scope(record)
            )
            assert (await saved(record)).state == "closed"
            second.capacity.release.reset_mock()

            # A 404 followed by a lost create reply must fence further commands.
            record = await create(
                "lost-replacement", holder="command", capacity_token="old-slot"
            )
            missing = RuntimeError("old sandbox disappeared")
            missing.status_code = 404
            first.capacity.acquire = AsyncMock(return_value="replacement-slot")
            first._delete_sandbox = AsyncMock()
            first.capacity.release.reset_mock()
            with (
                patch.object(adapter.Sandbox, "connect", side_effect=missing),
                patch.object(adapter.Sandbox, "create", side_effect=TimeoutError) as create_guest,
            ):
                for _ in range(2):
                    try:
                        await first._connect_record(await saved(record), None, 10)
                    except ExecutionNotStarted:
                        pass
                    else:
                        raise AssertionError("Unconfirmed replacement was usable")
                create_guest.assert_awaited_once()
            pending = await saved(record)
            assert pending.sandbox_id is None and pending.creation_pending
            assert pending.capacity_token == "replacement-slot"
            first.capacity.release.reset_mock()
            await lifecycle.close_record(first, pending)
            assert (await saved(record)).state == "closing"
            first.capacity.release.assert_not_awaited()
            first._delete_sandbox.assert_not_awaited()

            # Older workers persisted the lost guest ID alongside a pending create.
            legacy = await create("legacy-replacement", creation_pending=True)
            assert (await first.store.tracked())[legacy.id] is None
            await lifecycle.close_record(first, legacy)
            assert (await saved(legacy)).state == "closing"
            first.capacity.release.assert_not_awaited()
            first._delete_sandbox.assert_not_awaited()

            # Unknown creation retains its ledger and capacity until native expiry.
            record = await create(
                "unknown-creation",
                sandbox_id=None,
                creation_pending=True,
                state="creating",
            )
            await lifecycle.close_record(second, record)
            current = await saved(record)
            assert current.state == "closing" and current.creation_pending
            assert current.capacity_token == record.capacity_token
            second._delete_sandbox.assert_not_awaited()
            second.capacity.release.assert_not_awaited()
            async with factory() as db:
                await db.execute(
                    update(SessionRow)
                    .where(SessionRow.id == record.id)
                    .values(
                        holder_expires_at=utc_now() - timedelta(seconds=1),
                        expires_at=utc_now() - timedelta(seconds=1),
                    )
                )
                await db.commit()
            await lifecycle.close_record(second, await saved(record))
            assert (await saved(record)).state == "closed"
            second.capacity.release.assert_awaited_once()
            second._delete_sandbox.assert_not_awaited()
    finally:
        for barrier in barriers:
            barrier.set()
        await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.sleep(0.02)
        await engine.dispose()
        directory.cleanup()


def main():
    asyncio.run(check())
    asyncio.run(check_cleanup_leases())
    print("EXECUTION_SESSIONS_OK")


if __name__ == "__main__":
    main()
