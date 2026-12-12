"""Four concurrent real guests on a dedicated test control plane and empty Redis."""

import argparse
import asyncio
import os
import time
from dataclasses import replace
from datetime import timedelta
from uuid import uuid4

from redis.asyncio import Redis

from app.adapters.execution.opensandbox import OpenSandboxExecution
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as runs
from app.infra.execution import sessions
from app.infra.execution.profile import execution_profile
from app.ports.execution import (
    ExecutionBusy,
    ExecutionScope,
    WorkspaceImport,
    execution_scope,
)


async def check(args):
    # The suite bootstrap supplies a dummy value for ordinary unit tests.
    key = os.environ.get("OPENSANDBOX_API_KEY")
    if not key:
        raise ValueError("Set OPENSANDBOX_API_KEY for an isolated test server.")
    from tests.execution.opensandbox_smoke import isolated_run_store
    from tests.support import settings

    async with Redis.from_url(args.redis_url) as redis:
        if await redis.dbsize():
            raise ValueError("Use an empty, isolated Redis database.")
    config = replace(
        settings(),
        opensandbox_url=args.url,
        opensandbox_image=args.image,
        opensandbox_api_key=key,
        celery_broker_url=args.redis_url,
        opensandbox_max_sandboxes=4,
    )
    platform = OpenSandboxExecution(config)
    async with isolated_run_store(config):
        jobs = []
        async with sessions.get_session_factory()() as db:
            for index in range(5):
                run = AgentRun(
                    workspace_id=f"load-{index // 2}",
                    agent_id="agent",
                    requested_by_user_id=f"owner-{index}",
                    conversation_id=uuid4().hex,
                    configuration_source="draft",
                    status="running_v2",
                    worker_task_id="worker",
                    execution_deadline_at=utc_now() + timedelta(seconds=300),
                    tool_snapshots=[{"execution_spec": {"builtin": "shell"}}],
                    application_snapshot={
                        "execution_profile": execution_profile(config)
                    },
                )
                await runs.create_agent_run(db, run)
                jobs.append(run)
            await db.commit()

        loaded = set()

        async def execute(run):
            async def load(ids):
                assert len(ids) == 64 and run.id not in loaded
                loaded.add(run.id)
                return {key: run.id.encode() for key in ids}

            plan = WorkspaceImport(
                [(str(i), f"{i}.txt", len(run.id)) for i in range(64)],
                load,
            )
            token = execution_scope.set(
                ExecutionScope(run.workspace_id, uuid4().hex, run.id, "worker")
            )
            try:
                result = await platform.execute(
                    {
                        "execution_session": "agent_run",
                        "command": {
                            "command": "test $(ls outputs | wc -l) = 64 && cat outputs/*.txt",
                            "timeout_seconds": 10,
                        },
                    },
                    timeout_seconds=45,
                    max_output_bytes=8192,
                    imports=[plan],
                )
                assert result["exit_code"] == 0 and result["stdout"] == run.id * 64
            finally:
                execution_scope.reset(token)

        try:
            for wave in range(3):
                start = time.monotonic()
                async with asyncio.TaskGroup() as group:
                    for run in jobs[:4]:
                        group.create_task(execute(run))
                print(
                    f"wave={wave + 1} guests=4 seconds={time.monotonic() - start:.3f}"
                )
                assert len(loaded) == 4
                async with platform.capacity._redis() as redis:
                    assert await redis.zcard(platform.capacity.key) == 4
                if not wave:
                    try:
                        await execute(jobs[4])
                    except ExecutionBusy as exc:
                        assert exc.reason == "host_capacity"
                    else:
                        raise AssertionError("Overcommitted execution host")
            await platform.close_session(jobs[0].workspace_id, jobs[0].id)
            await execute(jobs[4])
            assert len(loaded) == 5
        finally:
            for run in jobs:
                await platform.close_session(run.workspace_id, run.id)
        async with platform.capacity._redis() as redis:
            assert not await redis.zcard(platform.capacity.key)
        assert not await platform.store.tracked()
        print("OPENSANDBOX_LOAD_OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True)
    parser.add_argument("--image", required=True)
    parser.add_argument("--redis-url", required=True)
    asyncio.run(check(parser.parse_args()))
