"""Opt-in real OpenSandbox checks against a dedicated test execution server.

Run from backend with OPENSANDBOX_API_KEY set; never uses the business database.
The server must already have the execution image and pinned execd/egress images.
"""

import argparse
import asyncio
import base64
import json
import os
import subprocess
import sys
import time
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import timedelta
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import httpx
import tests.support  # noqa: F401
from opensandbox import Sandbox
from opensandbox.config import ConnectionConfig
from opensandbox.models import NetworkPolicy, NetworkRule
from opensandbox.models.execd import RunCommandOpts
from sqlalchemy import update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from tests.support import settings

from app.adapters.execution import lifecycle, pool
from app.adapters.execution.capacity import CapacityScope, SandboxCapacity
from app.adapters.execution.opensandbox import OpenSandboxExecution
from app.domain.agents.models import AgentRunState
from app.domain.execution.models import ExecutionSession as SessionRow
from app.entities.defaults import utc_now
from app.entities.governance.models import SandboxNetworkSettings
from app.entities.runs import AgentRun
from app.infra.db.base import Base
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.governance import network
from app.infra.execution import sessions
from app.infra.execution.network import DENIED_NETWORKS
from app.infra.execution.profile import execution_profile
from app.ports.execution import (
    ExecutionBusy,
    ExecutionNotStarted,
    ExecutionOutcomeUnknown,
    ExecutionScope,
    execution_scope,
)
from app.ports.mcp import close_mcp_run_sessions


def encoded(value: str) -> str:
    return base64.b64encode(value.encode()).decode()


@asynccontextmanager
async def isolated_run_store(runtime, *, tools=()):
    with TemporaryDirectory(prefix="nexaflow-execution-smoke-db-") as temporary:
        engine = create_async_engine(f"sqlite+aiosqlite:///{temporary}/sessions.db")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        try:
            async with engine.begin() as connection:
                await connection.run_sync(Base.metadata.create_all)
            async with factory() as db:
                await runs.create_agent_run(
                    db,
                    AgentRun(
                        id="smoke-run",
                        workspace_id="smoke-workspace",
                        agent_id="smoke-agent",
                        requested_by_user_id="smoke-user",
                        configuration_source="draft",
                        status="running_v2",
                        worker_task_id="smoke-worker",
                        tool_snapshots=[{"execution_spec": {"builtin": name}} for name in tools],
                        execution_deadline_at=utc_now() + timedelta(seconds=900),
                        application_snapshot={
                            "execution_profile": execution_profile(runtime)
                        },
                    ),
                )
                await db.commit()
            with patch.object(sessions, "get_session_factory", return_value=factory):
                yield
        finally:
            await engine.dispose()


async def assert_pause_recovery(platform):
    # Uncommitted scratch state must survive an idle wait, without a new guest.
    before = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
    async with sessions.get_session_factory()() as db:
        old = utc_now() - timedelta(minutes=3)
        await db.execute(update(SessionRow).where(SessionRow.id == before.id).values(last_used_at=old))
        await db.execute(
            update(AgentRunState).where(AgentRunState.run_id == "smoke-run")
            .values(status="awaiting_approval_v2", worker_task_id=None, updated_at=old)
        )
        await db.commit()
    await lifecycle.reclaim_idle(platform)
    paused = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
    assert paused.pause_requested and not paused.holder
    info = await platform._sessions[before.id].sandbox.get_info()
    assert info.status.state.lower() == "paused"
    async with sessions.get_session_factory()() as db:
        await db.execute(
            update(AgentRunState).where(AgentRunState.run_id == "smoke-run")
            .values(status="running_v2", worker_task_id="smoke-worker")
        )
        await db.commit()
    logs = []

    async def output(tail):
        logs.append(tail)

    token = execution_scope.set(replace(execution_scope.get(), on_log=output))
    try:
        response = await platform.execute(
            {"execution_session": "agent_run", "command": {
                "command": "cat state; sleep 1; echo resumed", "timeout_seconds": 6,
            }},
            timeout_seconds=16, max_output_bytes=16384,
        )
    finally:
        execution_scope.reset(token)
    assert "preserved" in response["stdout"] and logs and "preserved" in logs[0], (response, logs)
    after = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
    assert not after.pause_requested and after.sandbox_id == before.sandbox_id
    assert after.expires_at == before.expires_at
    print("OPENSANDBOX_PAUSE_AND_LOGS_OK")


async def assert_live_shell(platform):
    # Use the same offline render probe as the release image, through the
    # actual bash supervisor, resource limits and Run-private working directory.
    design = await platform.execute(
        {
            "execution_session": "agent_run",
            "command": {
                "command": "python -I /opt/nexaflow/runtime/renderer_checks/design.py",
                "timeout_seconds": 60,
            },
        },
        timeout_seconds=70,
        max_output_bytes=16384,
    )
    assert design["exit_code"] == 0 and "OFFICE_DESIGN_OK" in design["stdout"], design
    print("OPENSANDBOX_OFFICE_DESIGN_OK")
    local = await platform.execute(
        {
            "execution_session": "agent_run",
            "command": {
                "command": """
set -eu
test "$(ulimit -Sn)" = 128
test "$(ulimit -Hn)" = 128
exec 127>/dev/null
exec 127>&-
nexaflow-process start job bash -c 'echo done'
nexaflow-process wait job > job.log
grep -qx done job.log
mkdir site
echo '<p>ok</p>' > site/index.html
nexaflow-snapshot save first site
nexaflow-snapshot restore first restored
nexaflow-preview --port 8000 --html page.html --check 'curl -fsS "$PREVIEW_URL"' -- \
    python -m http.server 8000 --bind 127.0.0.1 -d restored
cmp page.html site/index.html
python -c 'from PIL import Image; Image.new("RGB", (32, 20), "green").save("chart.png")'
ln -s chart.png link.png
""",
                "timeout_seconds": 10,
            },
        },
        timeout_seconds=20,
        max_output_bytes=16384,
    )
    assert local["exit_code"] == 0 and "<p>ok</p>" in local["stdout"], local
    for name in ("chart.png", "link.png", "page.html"):
        preview = await platform.execute(
            {"execution_session": "agent_run", "view_image": f"/workspace/{name}"},
            timeout_seconds=15,
            max_output_bytes=128 * 1024,
        )
        if name == "chart.png":
            assert preview["ok"], preview
            assert base64.b64decode(preview["artifact"]["content_base64"]).startswith(b"\xff\xd8\xff")
        else:
            assert not preview["ok"]
    request = {
        "execution_session": "agent_run",
        "command": {
            "command": "echo preserved > state; setsid sleep 60 >/dev/null 2>&1 & echo $! > escaped-pid; sleep .1; printf 'artifact' > outputs/result.txt; id -u; exit 7",
            "timeout_seconds": 5,
        },
        "skill_mounts": {
            "sample-version": {"scripts/main.sh": encoded("echo readonly")}
        },
    }
    response = await platform.execute(
        request, timeout_seconds=15, max_output_bytes=128 * 1024
    )
    assert (
        response["ok"]
        and response["exit_code"] == 7
        and response["stdout"].strip() == "65532"
    ), response
    content = await platform.read_session_file(
        "smoke-workspace",
        "smoke-run",
        response["artifacts"][0]["path"],
        5 * 1024 * 1024,
    )
    assert content == b"artifact"
    # Drop process-local handles to force the next worker to connect by ID.
    for item in list(platform._sessions.values()):
        await item.sandbox.close()
    platform._sessions.clear()
    response = await platform.execute(
        {
            "execution_session": "agent_run",
            "command": {
                "command": "cat state; ! kill -0 $(cat escaped-pid) 2>/dev/null; ! echo tampered >> /skills/sample-version/scripts/main.sh; bash /skills/sample-version/scripts/main.sh; python -c 'import socket; socket.create_connection((\"1.1.1.1\",443),timeout=.2)'",
                "timeout_seconds": 5,
            },
        },
        timeout_seconds=15,
        max_output_bytes=128 * 1024,
    )
    assert (
        response["ok"]
        and response["exit_code"] != 0
        and "preserved" in response["stdout"]
        and "readonly" in response["stdout"]
    ), response
    timed = await platform.execute(
        {
            "execution_session": "agent_run",
            "command": {"command": "sleep 10", "timeout_seconds": 1},
        },
        timeout_seconds=11,
        max_output_bytes=128 * 1024,
    )
    assert timed["ok"] and timed["exit_code"] == 124, timed
    truncated = await platform.execute(
        {
            "execution_session": "agent_run",
            "command": {
                "command": "printf BEGIN; head -c 100000 /dev/zero | tr '\\0' x; printf END",
                "timeout_seconds": 5,
            },
        },
        timeout_seconds=15,
        max_output_bytes=128 * 1024,
    )
    assert (
        truncated["truncated"]
        and truncated["stdout"].startswith("BEGIN")
        and truncated["stdout"].endswith("END")
    ), truncated
    await assert_pause_recovery(platform)

    # A dead worker's UID processes must stop before a successor uses the guest.
    record = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
    cached = platform._sessions[record.id].sandbox
    await cached.commands.run(
        "setsid sleep 60 >/dev/null 2>&1 & echo $! > /workspace/stale-pid",
        opts=RunCommandOpts(uid=65532, gid=65532),
    )
    async with sessions.get_session_factory()() as db:
        await db.execute(
            update(SessionRow)
            .where(SessionRow.id == record.id)
            .values(
                holder="abandoned", holder_expires_at=utc_now() - timedelta(seconds=1)
            )
        )
        await db.commit()
    takeover = await platform.execute(
        {
            "execution_session": "agent_run",
            "command": {
                "command": "p=$(cat stale-pid); test ! -e /proc/$p/status || grep -q '^State:.*Z' /proc/$p/status",
                "timeout_seconds": 5,
            },
        },
        timeout_seconds=15,
        max_output_bytes=128 * 1024,
    )
    assert takeover["ok"] and takeover["exit_code"] == 0, takeover

    # Lose the guest between commands, then rebuild while importing a saved
    # artifact. Temporary files disappear; a durable environment event remains
    # even though the subsequent bash response has workspace_reset=False.
    # Simulate a remote loss without closing the worker's local SDK handle.
    await platform._delete_sandbox(record.sandbox_id)
    restored = await platform.execute(
        {"execution_session": "agent_run", "restore_files": {"result.txt": encoded("artifact")}},
        timeout_seconds=15, max_output_bytes=4096,
    )
    assert restored["ok"] and restored["workspace_reset"] is True, restored
    rebuilt = await platform.execute(
        {"execution_session": "agent_run", "command": {"command": "test ! -e state && cat outputs/result.txt", "timeout_seconds": 5}},
        timeout_seconds=15, max_output_bytes=4096,
    )
    assert rebuilt["exit_code"] == 0 and rebuilt["stdout"] == "artifact", rebuilt
    assert not rebuilt.get("workspace_reset"), rebuilt
    async with sessions.get_session_factory()() as db:
        run = await runs.get_agent_run_by_id(db, "smoke-run", include_events=True)
        assert any(event["type"] == "environment" for event in run.events)
    print("OPENSANDBOX_REBUILD_RECOVERY_OK")


async def assert_live_pool_and_capacity(runtime, redis_url):
    """Opt-in shared Redis checks; the URL must be an isolated test instance."""
    platform = OpenSandboxExecution(
        replace(
            runtime,
            celery_broker_url=redis_url,
            opensandbox_warm_pool_size=1,
            opensandbox_max_sandboxes=5,
        )
    )
    guest = None
    slots = []
    capacity = SandboxCapacity(platform.settings)
    assert capacity.limit == 4
    try:
        guest = await platform._create_sandbox(
            None, [], 10, persistent=False, profile="standard"
        )
        await lifecycle.destroy_sandbox(platform, guest)
        guest = None
        sdk_pool = pool._pools[
            (asyncio.get_running_loop(), pool.pool_name(platform.settings, "standard"))
        ]
        async with asyncio.timeout(45):
            while not (idle := await sdk_pool.snapshot_idle_entries()):
                await asyncio.sleep(0.2)
        warmed_id = idle[0].sandbox_id
        guest = await platform._create_sandbox(
            None, [], 10, persistent=False, profile="standard"
        )
        assert guest.id == warmed_id, (
            "An idle sandbox was not acquired from the SDK pool"
        )
        info = await guest.get_info()
        assert (
            info.metadata["owner"] == "nexaflow"
            and info.metadata["purpose"] == "ephemeral"
            and not info.metadata.get("pool")
        ), info
        await platform._require_enforcement(guest, [])
        consumer_a = CapacityScope(consumer_key="consumer-a")
        consumer_b = CapacityScope(consumer_key="consumer-b")
        for _ in range(2):
            slots.append(
                (await capacity.acquire(120, consumer_a), consumer_a)
            )
        with patch("app.adapters.execution.capacity.ACQUIRE_WAIT_SECONDS", 0):
            try:
                await capacity.acquire(120, consumer_a)
            except ExecutionBusy:
                pass
            else:
                raise AssertionError("A visitor reserved a third sandbox")
            slots.append(
                (await capacity.acquire(120, consumer_b), consumer_b)
            )
            try:
                await capacity.acquire(120)
            except ExecutionBusy:
                pass
            else:
                raise AssertionError(
                    "Warm capacity was not deducted from the host limit"
                )
        # A workspace is bounded like a consumer, for console Runs as well.
        for token, scope in slots:
            await capacity.release(token, scope)
        slots.clear()
        workspace = CapacityScope(workspace_key="workspace-a")
        for _ in range(2):
            slots.append((await capacity.acquire(120, workspace), workspace))
        with patch("app.adapters.execution.capacity.ACQUIRE_WAIT_SECONDS", 0):
            try:
                await capacity.acquire(120, workspace)
            except ExecutionBusy:
                pass
            else:
                raise AssertionError("A workspace reserved a third sandbox")
        token, scope = slots.pop()
        await capacity.release(token, scope)
        slots.append((await capacity.acquire(120, workspace), workspace))
        print("OPENSANDBOX_POOL_CAPACITY_OK")
    finally:
        for token, scope in slots:
            await capacity.release(token, scope)
        if guest is not None:
            await lifecycle.destroy_sandbox(platform, guest)
        for key, sdk_pool in list(pool._pools.items()):
            if key[0] is asyncio.get_running_loop():
                await sdk_pool.shutdown()
                await sdk_pool.release_all_idle()
                pool._pools.pop(key, None)


async def assert_live_worker_crash(platform):
    """Kill the execution client process, then fence its live guest command."""
    database_url = str(sessions.get_session_factory().kw["bind"].url)
    assert database_url.startswith("sqlite+aiosqlite:///"), "Use the isolated smoke database only"
    source = '''
import asyncio, json, os, sys
from dataclasses import replace
import tests.support
from tests.support import settings
from app.infra.db.session import configure_database
from app.ports.execution import build_execution_platform, execution_scope, ExecutionScope
async def main():
 config = replace(settings(), **json.loads(sys.argv[1]), opensandbox_api_key=os.environ['OPENSANDBOX_API_KEY'])
 configure_database(config)
 execution_scope.set(ExecutionScope('smoke-workspace','command','smoke-run','smoke-worker'))
 await build_execution_platform(config).execute(
  {'execution_session':'agent_run','command':{'command':'echo kept > crash-state; setsid sleep 120 >/dev/null 2>&1 & echo $! > crash-pid; wait','timeout_seconds':120}},
  timeout_seconds=130,max_output_bytes=4096)
asyncio.run(main())
'''
    settings = platform.settings
    options = {"database_url": database_url, "opensandbox_url": settings.opensandbox_url,
        "opensandbox_image": settings.opensandbox_image, "celery_broker_url": settings.celery_broker_url}
    record = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
    cached = platform._sessions[record.id].sandbox
    with TemporaryDirectory(prefix="nexaflow-worker-crash-") as directory:
        with open(os.path.join(directory, "worker.log"), "w") as output:
            child = subprocess.Popen([sys.executable, "-c", source, json.dumps(options)],
                env={**os.environ, "OPENSANDBOX_API_KEY": settings.opensandbox_api_key},
                stdout=output, stderr=subprocess.STDOUT)
            try:
                async with asyncio.timeout(25):
                    while True:
                        assert child.poll() is None, "Execution child exited before dispatch"
                        marker = await cached.commands.run("test -s /workspace/crash-pid")
                        if marker.exit_code == 0:
                            break
                        await asyncio.sleep(0.1)
                child.kill()
                assert await asyncio.to_thread(child.wait, timeout=5) < 0
                # Simulate the expired Run lease being claimed by a new Worker.
                async with sessions.get_session_factory()() as db:
                    await db.execute(update(AgentRunState).where(AgentRunState.run_id == "smoke-run").values(worker_task_id="successor"))
                    await db.execute(update(SessionRow).where(SessionRow.id == record.id).values(holder_expires_at=utc_now()-timedelta(seconds=1)))
                    await db.commit()
                await cached.close()
                platform._sessions.clear()
                token = execution_scope.set(ExecutionScope("smoke-workspace", "command", "smoke-run", "successor"))
                try:
                    result = await platform.execute(
                        {"execution_session":"agent_run", "command":{"command":"p=$(cat crash-pid); (test ! -e /proc/$p/status || grep -q '^State:.*Z' /proc/$p/status) && cat crash-state", "timeout_seconds":5}},
                        timeout_seconds=15, max_output_bytes=4096)
                    assert result["exit_code"] == 0 and result["stdout"].strip() == "kept", result
                    current = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
                    assert current.sandbox_id == record.sandbox_id
                    assert not result.get("workspace_reset")
                finally:
                    execution_scope.reset(token)
            finally:
                if child.poll() is None:
                    child.kill()
                    await asyncio.to_thread(child.wait, timeout=5)
                async with sessions.get_session_factory()() as db:
                    await db.execute(update(AgentRunState).where(AgentRunState.run_id == "smoke-run").values(worker_task_id="smoke-worker"))
                    await db.commit()
    print("OPENSANDBOX_WORKER_SIGKILL_RECOVERY_OK")


async def assert_live_redis_restart(runtime, restart):
    """Restart an explicit disposable Redis with a live guest and unused slot."""
    from redis.asyncio import Redis

    runtime = replace(runtime, opensandbox_warm_pool_size=0, opensandbox_max_sandboxes=1)
    platform = OpenSandboxExecution(runtime)
    token = execution_scope.set(ExecutionScope("smoke-workspace", "command", "smoke-run", "smoke-worker"))
    try:
        async with sessions.get_session_factory()() as db:
            from app.domain.agents.models import AgentRunSnapshot

            snapshot = await db.get(AgentRunSnapshot, "smoke-run")
            snapshot.application_snapshot = {**snapshot.application_snapshot,
                "sandbox_requirements": {"schema_version": 1, "profiles": ["standard"]}}
            await db.commit()
        command = {"execution_session": "agent_run", "command": {"command": "echo retained > redis-state", "timeout_seconds": 5}}
        result = await platform.execute(command, timeout_seconds=15, max_output_bytes=4096)
        assert result["exit_code"] == 0, result
        before = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
        assert len(before.capacity_reservation["profiles"]) == 1
        await restart()
        redis = Redis.from_url(runtime.celery_broker_url)
        try:
            assert await redis.zcard(platform.capacity.key) == 0
            capacity_scope = CapacityScope(workspace_key="other-workspace")

            async def reserve(records):
                await platform.capacity.restore(records)
                assert await redis.zcard(platform.capacity.key) == 1
                return await platform.capacity.acquire(30, capacity_scope), {}

            try:
                await platform.store.admit(runtime, None, None, reserve)
            except ExecutionBusy:
                pass
            else:
                raise AssertionError("Redis restart lost the unused resource promise")
            result = await platform.execute(
                {"execution_session": "agent_run", "command": {"command": "cat redis-state", "timeout_seconds": 5}},
                timeout_seconds=15, max_output_bytes=4096)
            after = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
            assert after.sandbox_id == before.sandbox_id and result["stdout"].strip() == "retained"
        finally:
            await redis.aclose()
    finally:
        await platform.close_session("smoke-workspace", "smoke-run")
        execution_scope.reset(token)
    print("OPENSANDBOX_REDIS_RESTART_RECOVERY_OK")


async def assert_live_workspace_quota(platform):
    async def command(text):
        return await platform.execute(
            {"execution_session": "agent_run", "command": {"command": text, "timeout_seconds": 5}},
            timeout_seconds=10, max_output_bytes=128 * 1024,
        )

    # Sparse files exercise logical size accounting without filling the host.
    seeded = await command("for n in {0..15}; do truncate -s 64M quota$n || exit; done")
    assert seeded["exit_code"] == 0, seeded
    cleaned = await command("rm quota0; sleep 0.6; rm -f quota*")
    assert cleaned["exit_code"] == 0 and not cleaned["quota_exceeded"], cleaned
    grown = await command("for n in {0..29}; do truncate -s 64M quota$n || exit; sleep 0.05; done")
    assert grown["exit_code"] == 125 and grown["quota_exceeded"], grown
    cleaned = await command("rm -f quota*")
    assert cleaned["exit_code"] == 0, cleaned
    print("OPENSANDBOX_WORKSPACE_QUOTA_OK")


async def assert_live_export_reads(platform):
    response = await platform.execute(
        {"execution_session": "agent_run", "command": {"command": "printf captured > outputs/captured.txt", "timeout_seconds": 5}},
        timeout_seconds=10, max_output_bytes=128 * 1024,
    )
    assert response["exit_code"] == 0 and response["artifacts"], response
    path = response["artifacts"][0]["path"]
    content = await platform.read_session_file("smoke-workspace", "smoke-run", path, 1000)
    assert content == b"captured", content
    record = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
    guest = platform._sessions.pop(record.id).sandbox
    await guest.destroy()
    with patch.object(Sandbox, "create", AsyncMock()) as create:
        try:
            await platform.read_session_file("smoke-workspace", "smoke-run", path, 1000)
        except ExecutionNotStarted:
            pass
        else:
            raise AssertionError("An export survived its missing guest")
        create.assert_not_awaited()
    assert await platform.store.for_run("smoke-workspace", "smoke-run") == []
    print("OPENSANDBOX_EXPORT_READ_OK")


async def assert_live_uncached_cleanup(platform):
    for already_gone in (False, True):
        await platform.execute(
            {"execution_session": "agent_run", "code": "print('cleanup')"},
            timeout_seconds=10, max_output_bytes=10000,
        )
        record = (await platform.store.for_run("smoke-workspace", "smoke-run"))[0]
        guest = platform._sessions.pop(record.id).sandbox
        if already_gone:
            await guest.destroy()
        else:
            await guest.close()
        with patch.object(Sandbox, "connect", AsyncMock()) as connect:
            await platform.close_session("smoke-workspace", "smoke-run")
            connect.assert_not_awaited()
        assert not await platform.store.for_run("smoke-workspace", "smoke-run")
    print("OPENSANDBOX_UNCACHED_CLEANUP_OK")


async def assert_live_execution_deadline(platform):
    await platform.execute(
        {"execution_session": "agent_run", "code": "print('ready')"},
        timeout_seconds=10, max_output_bytes=10000,
    )
    started = time.monotonic()
    with patch("app.adapters.execution.opensandbox.DEADLINE_OVERHEAD_SECONDS", 0.5):
        try:
            await platform.execute(
                {"execution_session": "agent_run", "command": {"command": "sleep 5", "timeout_seconds": 5}},
                timeout_seconds=0.5, max_output_bytes=10000,
            )
        except ExecutionOutcomeUnknown:
            pass
        else:
            raise AssertionError("A dispatched deadline did not preserve uncertainty")
    elapsed = time.monotonic() - started
    assert elapsed < 2, elapsed
    await platform.close_session("smoke-workspace", "smoke-run")
    print(f"OPENSANDBOX_EXECUTION_DEADLINE_OK elapsed={elapsed:.3f}s")


async def assert_live_cleanup(runtime):
    ids = []
    started = asyncio.Event()
    create = Sandbox.create

    async def tracked_create(*args, **kwargs):
        instance = await create(*args, **kwargs)
        ids.append(instance.id)
        command = instance.commands.run

        async def run_command(*args, **kwargs):
            started.set()
            return await command(*args, **kwargs)

        instance.commands.run = run_command
        return instance

    headers = {"OPEN-SANDBOX-API-KEY": runtime.opensandbox_api_key}
    async with httpx.AsyncClient(
        trust_env=False, follow_redirects=False, timeout=10
    ) as client:
        with patch.object(Sandbox, "create", side_effect=tracked_create):
            task = asyncio.create_task(
                OpenSandboxExecution(runtime).execute(
                    {"code": "while True: pass", "limits": {"timeout_ms": 30000}},
                    timeout_seconds=30,
                    max_output_bytes=10000,
                )
            )
            try:
                await asyncio.wait_for(started.wait(), 30)
            finally:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        assert ids
        info = await client.get(
            f"{runtime.opensandbox_url}/v1/sandboxes/{ids[0]}", headers=headers
        )
        assert info.status_code == 404, "Cancelled execution was not destroyed"

        config = ConnectionConfig(
            domain=runtime.opensandbox_url.split("://", 1)[1],
            protocol=runtime.opensandbox_url.split("://", 1)[0],
            api_key=runtime.opensandbox_api_key,
            use_server_proxy=True,
            disable_metrics=True,
        )
        expired = await create(
            runtime.opensandbox_image,
            connection_config=config,
            timeout=timedelta(seconds=60),
            ready_timeout=timedelta(seconds=5),
            metadata={"owner": "nexaflow-smoke", "purpose": "native-expiry"},
            network_policy=NetworkPolicy(
                default_action="deny",
                egress=[
                    NetworkRule(action="deny", target=target)
                    for target in DENIED_NETWORKS
                ],
            ),
            resource={"cpu": "1", "memory": "512Mi"},
        )
        try:
            await expired.close()  # Worker disappearance without destroy.
            async with asyncio.timeout(80):
                while True:
                    info = await client.get(
                        f"{runtime.opensandbox_url}/v1/sandboxes/{expired.id}",
                        headers=headers,
                    )
                    if info.status_code == 404:
                        break
                    info.raise_for_status()
                    await asyncio.sleep(5)
        finally:
            # Destroy only this test's sandbox if its expiry did not run.
            if info.status_code != 404:
                cleanup = await client.delete(
                    f"{runtime.opensandbox_url}/v1/sandboxes/{expired.id}",
                    headers=headers,
                )
                cleanup.raise_for_status()


async def run_checks(runtime) -> None:
    scope = execution_scope.set(
        ExecutionScope(
            "smoke-workspace", "smoke-invocation", "smoke-run", "smoke-worker"
        )
    )
    try:
        platform = OpenSandboxExecution(runtime)
        for path, code in (
            (
                "scripts/main.py",
                "import os, json, sys\nfrom pathlib import Path\np = Path(os.environ['NEXAFLOW_SKILL_DIR']) / 'assets/data.txt'\nassert p.read_text() == 'pinned'\ntry:\n p.write_text('tampered')\nexcept PermissionError:\n pass\nelse:\n raise AssertionError('Package was writable')\nprint(json.loads(sys.stdin.read())['value'] + 1)",
            ),
            (
                "scripts/main.js",
                "const fs = require('fs'); const input = JSON.parse(fs.readFileSync(0, 'utf8')); console.log(input.value + 1);",
            ),
        ):
            result = await platform.execute(
                {
                    "script": path,
                    "files": {
                        path: encoded(code),
                        "assets/data.txt": encoded("pinned"),
                    },
                    "stdin": '{"value": 2}',
                    "limits": {"timeout_ms": 5000},
                },
                timeout_seconds=6,
                max_output_bytes=10000,
            )
            assert result.get("ok") and result["stdout"].strip() == "3", result
        environment = "1" * 32
        session_script = "import smoke_dependency\nprint(smoke_dependency.VALUE)\n"
        installed = await platform.execute(
            {
                "execution_session": "agent_run",
                "skill_environment": environment,
                "files": {"scripts/session.py": encoded(session_script)},
                "shell": {
                    "manager": "python",
                    "command": (
                        "printf 'VALUE = 7\\n' > "
                        '"$NEXAFLOW_PYTHON_PACKAGES/smoke_dependency.py"'
                    ),
                    "bootstrap_id": "a" * 64,
                },
                "limits": {"timeout_ms": 5000},
            },
            timeout_seconds=6,
            max_output_bytes=10000,
        )
        assert installed.get("ok") and installed.get("environment_hash"), installed
        session_result = await platform.execute(
            {
                "execution_session": "agent_run",
                "skill_environment": environment,
                "script": "scripts/session.py",
                "files": {"scripts/session.py": encoded(session_script)},
                "limits": {"timeout_ms": 5000},
            },
            timeout_seconds=6,
            max_output_bytes=10000,
        )
        assert session_result.get("ok"), session_result
        assert session_result["stdout"].strip() == "7", session_result
        await assert_live_shell(platform)
        await assert_live_worker_crash(platform)
        await assert_live_workspace_quota(platform)
        await assert_live_export_reads(platform)
        await assert_live_uncached_cleanup(platform)
        await assert_live_execution_deadline(platform)
        await platform.close_session("smoke-workspace", "smoke-run")
        probe = await platform.execute(
            {
                "code": "import os, json, socket\nassert not any(k in os.environ for k in ['DATABASE_URL', 'OPENSANDBOX_API_KEY', 'MODEL_SECRET_KEY', 'JWT_SECRET_KEY'])\nfor target in [('1.1.1.1', 443), ('169.254.169.254', 80)]:\n try:\n  socket.create_connection(target, timeout=0.3)\n except OSError:\n  pass\n else:\n  raise AssertionError('Unexpected egress')\nprint('isolated')",
                "limits": {"timeout_ms": 2000},
            },
            timeout_seconds=3,
            max_output_bytes=10000,
        )
        assert probe.get("ok") and probe["stdout"].strip() == "isolated", probe
        failed = await platform.execute(
            {"code": "while True: pass", "limits": {"timeout_ms": 200}},
            timeout_seconds=2,
            max_output_bytes=10000,
        )
        assert not failed.get("ok"), failed
        await assert_live_cleanup(runtime)
        print("OPENSANDBOX_SMOKE_OK")
    finally:
        await close_mcp_run_sessions("smoke-run")
        await OpenSandboxExecution(runtime).close_session(
            "smoke-workspace", "smoke-run"
        )
        execution_scope.reset(scope)


async def assert_live_network_policy(runtime):
    """Exercise temporary egress and revocation without contacting any service."""
    host = "docs.example.org"
    runtime = replace(
        runtime, opensandbox_command_network="allowlist", opensandbox_command_domains=(host,)
    )
    async with isolated_run_store(runtime):
        platform = OpenSandboxExecution(runtime)
        token = execution_scope.set(
            ExecutionScope("smoke-workspace", "network", "smoke-run", "smoke-worker")
        )
        request = {
            "execution_session": "agent_run",
            "command": {"command": "printf approved", "timeout_seconds": 5},
            "network_domains": [host],
            "approved_network_command": True,
            "automatic_network_approval": True,
        }
        try:
            for revision, action in enumerate(("allow", "ask", "deny"), 1):
                async with sessions.get_session_factory()() as db:
                    policy = SandboxNetworkSettings(
                        revision=revision, rules={host: action}, updated_by_user_id="smoke-admin"
                    )
                    assert await network.save(db, policy)
                    await db.commit()
                if action == "deny":
                    request.pop("automatic_network_approval")
                try:
                    result = await platform.execute(request, timeout_seconds=10, max_output_bytes=4096)
                except ExecutionNotStarted as exc:
                    assert action != "allow"
                    assert ("approval" if action == "ask" else "denied") in str(exc)
                else:
                    assert action == "allow" and result["stdout"] == "approved"
                record, = await platform.store.for_run("smoke-workspace", "smoke-run")
                await platform._require_enforcement(platform._sessions[record.id].sandbox, [])
        finally:
            await platform.close_session("smoke-workspace", "smoke-run")
            execution_scope.reset(token)
    print("OPENSANDBOX_NETWORK_POLICY_OK")


async def run(url: str, image: str, redis_url: str | None = None) -> None:
    runtime = replace(
        settings(),
        opensandbox_url=url,
        opensandbox_image=image,
        opensandbox_api_key=os.environ["OPENSANDBOX_API_KEY"],
    )
    await assert_live_network_policy(runtime)
    async with isolated_run_store(runtime, tools=("shell", "skill_guide")):
        await run_checks(runtime)
        if redis_url:
            await assert_live_pool_and_capacity(runtime, redis_url)


def main() -> None:
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument(
        "--redis-url",
        help="Explicit isolated Redis for SDK pool and visitor capacity checks",
    )
    args = parser.parse_args()
    asyncio.run(run(args.url, args.image, args.redis_url))


if __name__ == "__main__":
    main()
