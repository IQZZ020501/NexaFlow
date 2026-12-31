"""Exercise real Redis Lua arbitration against an explicit isolated Redis."""

import asyncio
import json
import os
from dataclasses import replace
from datetime import timedelta
from uuid import uuid4

import tests.support  # noqa: F401
from tests.support import settings

from app.adapters.execution.capacity import CapacityScope, SandboxCapacity
from app.entities.defaults import utc_now
from app.entities.execution import ExecutionSession
from app.ports.execution import ExecutionBusy, ExecutionNotStarted


async def check(url):
    config = replace(
        settings(),
        celery_broker_url=url,
        opensandbox_url=f"http://test-{uuid4().hex}",
        opensandbox_max_sandboxes=4,
    )
    capacity = SandboxCapacity(config)

    def scope(
        run, workspace="a", member="run", owner=None, profiles=("standard",)
    ):
        return CapacityScope(
            workspace_key=workspace,
            consumer_key=workspace,
            reservation={
                "id": run,
                "profiles": profiles,
                "member": member,
                "owner": owner or run,
            },
        )

    async def close_bundle(request):
        # Simulate confirmed shutdown of the Run's execution host.
        current = replace(
            request, reservation={**request.reservation, "member": "run"}
        )
        async with capacity._redis() as redis:
            owner = await redis.hget(
                f"{capacity.key}:reservation:{request.reservation['id']}", "run"
            )
        if owner:
            current = replace(
                current, reservation={**current.reservation, "owner": owner}
            )
            await capacity.release("tracked", current)
        await capacity.release_reservation(request.reservation["id"], request)

    async def busy(request, reason=None):
        try:
            await capacity.acquire(60, request)
        except ExecutionBusy as exc:
            if reason:
                assert exc.reason == reason, exc.reason
        else:
            raise AssertionError("Overcommitted sandbox resources")

    try:
        legacy = CapacityScope(workspace_key="legacy", consumer_key="legacy")
        legacy_tokens = [await capacity.acquire(60, legacy) for _ in range(2)]
        await busy(legacy, "consumer_quota")
        for token in legacy_tokens:
            await capacity.release(token, legacy)

        a, a2, b = scope("run-a"), scope("run-a-2"), scope("run-b")
        assert await capacity.acquire(60, a) == "run-a:1"
        assert await capacity.acquire(60, a) == "run-a:1"
        assert await capacity.acquire(60, a2) == "run-a-2:1"
        await busy(b, "consumer_quota")
        await busy(scope("run-a", owner="other-owner"), "environment_owned")
        await capacity.release_reservation("run-a", a)
        async with capacity._redis() as redis:
            assert await redis.zcard(capacity.key) == 2
        # A workspace at quota cannot block a different workspace's queue.
        c = scope("run-c", "c")
        assert await capacity.acquire(60, c) == "run-c:1"
        await close_bundle(a)
        await close_bundle(a2)
        assert await capacity.acquire(60, b) == "run-b:1"
        await close_bundle(b)
        await close_bundle(c)

        # A Redis restart must recover active slots from the committed session
        # before admitting another Run.
        await capacity.restore(
            [
                ExecutionSession(
                    workspace_id="a",
                    run_id="run-a",
                    consumer_key="a",
                    capacity_token="run-a:1",
                    capacity_reservation=a.reservation,
                    creation_pending=True,
                    expires_at=utc_now() + timedelta(seconds=60),
                )
            ]
        )
        capacity.limit = 1
        await busy(scope("after-restart", "other"), "host_capacity")
        async with capacity._redis() as redis:
            assert await redis.zcard(capacity.key) == 1
            assert (
                await redis.hget(f"{capacity.key}:reservation:run-a", "run") == "run-a"
            )
        await close_bundle(a)
        await capacity.release_reservation(
            "after-restart", scope("after-restart", "other")
        )
        capacity.limit = 4

        # Multiple workers racing the same identity reserve exactly one slot.
        results = await asyncio.gather(*(capacity.acquire(60, a) for _ in range(8)))
        assert len(set(results)) == 1
        async with capacity._redis() as redis:
            assert await redis.zcard(capacity.key) == 1
        await close_bundle(a)

        capacity.memory_limit = 2048
        assert await capacity.acquire(60, scope("heavy", profiles=("heavy",)))
        await busy(scope("small", "other", profiles=("small",)), "memory_budget")
        await close_bundle(scope("heavy", profiles=("heavy",)))
        assert await capacity.acquire(60, scope("small", "other", profiles=("small",)))
        await close_bundle(scope("small", "other", profiles=("small",)))

        # A large request can wait for CPU/memory while other work makes
        # progress. It keeps its place once it fits.
        for memory, cpu, reason in (
            (2048, 0, "memory_budget"),
            (0, 2, "cpu_budget"),
        ):
            capacity.memory_limit, capacity.cpu_limit = memory, cpu
            active = scope("active", "active")
            waiting = scope("waiting", "large", profiles=("heavy",))
            backfill = scope("backfill", "light")
            await capacity.acquire(60, active)
            await busy(waiting, reason)
            await asyncio.sleep(0.005)
            await capacity.acquire(60, backfill)
            await busy(waiting, reason)
            await close_bundle(active)
            await close_bundle(backfill)
            await busy(scope("newcomer", "large"), "fair_queue")
            await capacity.acquire(60, waiting)
            await close_bundle(waiting)
            await capacity.discard_waiter("newcomer")

        # A long-waiting workspace with a previous grant precedes a new
        # workspace once both fit. Advance the waiter's age without sleeping.
        capacity.limit = 1
        await capacity.acquire(60, a)
        await busy(a2, "host_capacity")
        async with capacity._redis() as redis:
            key = f"{capacity.key}:waiting"
            entry = json.loads(await redis.hget(key, "run-a-2"))
            entry["arrived"] -= 61_000
            await redis.hset(key, "run-a-2", json.dumps(entry))
        await close_bundle(a)
        await busy(scope("fresh", "fresh"), "fair_queue")
        await capacity.acquire(60, a2)
        await close_bundle(a2)
        await capacity.discard_waiter("fresh")
        capacity.limit = 4
        capacity.memory_limit = 0
        capacity.cpu_limit = 1
        await busy(scope("cpu", profiles=("heavy",)), "cpu_budget")
        await capacity.release_reservation("cpu", a)
        capacity.cpu_limit = 0
        ephemeral = scope("ephemeral", profiles=("small",))
        ephemeral = replace(
            ephemeral, reservation={**ephemeral.reservation, "ephemeral": True}
        )
        # Interactive installs retry with a fresh guest ID. A rejected guest
        # must not keep a place in front of its own replacement.
        capacity.limit = 1
        await capacity.acquire(60, a)
        await busy(ephemeral, "host_capacity")
        await close_bundle(a)
        ephemeral = replace(
            ephemeral, reservation={**ephemeral.reservation, "id": "retry"}
        )
        token = await capacity.acquire(60, ephemeral)
        await capacity.release(token, ephemeral)
        async with capacity._redis() as redis:
            assert await redis.zcard(capacity.key) == 0
        for bad_scope in (
            scope("bad-2", profiles=("standard", "standard")),
            scope("bad-mcp", member="mcp"),
        ):
            try:
                await capacity.acquire(60, bad_scope)
            except ExecutionNotStarted:
                pass
            else:
                raise AssertionError(f"Invalid reservation scope accepted: {bad_scope}")
    finally:
        async with capacity._redis() as redis:
            keys = [key async for key in redis.scan_iter(match=f"{capacity.key}*")]
            if keys:
                await redis.delete(*keys)


if __name__ == "__main__":
    url = os.environ.get("NEXAFLOW_TEST_REDIS_URL")
    if not url:
        raise SystemExit("Set NEXAFLOW_TEST_REDIS_URL to an isolated Redis database.")
    asyncio.run(check(url))
    print("EXECUTION_RESERVATIONS_OK")
