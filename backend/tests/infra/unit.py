"""Pure unit tests for the infra feature (moved from the former tests/unit.py).

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.infra.unit
"""
import tests.support  # noqa: F401  (sets required env before app imports)

"""Pure unit tests for business services.

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.unit
"""

import asyncio
from types import SimpleNamespace

from fastapi import HTTPException


def expect_http_error(callback, status_code: int) -> None:
    try:
        callback()
    except HTTPException as exc:
        assert exc.status_code == status_code, exc.status_code
        return
    raise AssertionError("expected HTTPException")

def payload_with(**fields):
    return SimpleNamespace(model_dump=lambda: fields)

def test_coverage_runner_times_out_suites() -> None:
    import importlib.util
    import subprocess
    from pathlib import Path

    path = Path(__file__).parents[2] / "scripts/coverage.py"
    spec = importlib.util.spec_from_file_location("coverage_runner", path)
    assert spec is not None and spec.loader is not None
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    original_run = runner.subprocess.run

    def timeout(*_args, **kwargs):
        assert kwargs["timeout"] == runner.COMMAND_TIMEOUT_SECONDS
        raise subprocess.TimeoutExpired("coverage", kwargs["timeout"])

    runner.subprocess.run = timeout
    log_path = None
    try:
        suite, returncode, log_path = runner._run_suite("unit", 20260818)
        assert suite == "unit"
        assert returncode == 124
        assert "timed out" in log_path.read_text()
    finally:
        runner.subprocess.run = original_run
        if log_path is not None:
            log_path.unlink(missing_ok=True)

def test_celery_worker_pool_is_fork_safe_without_prefork() -> None:
    from app.infra.queue.celery import worker_pool_for_platform

    assert worker_pool_for_platform("darwin") == "threads"
    assert worker_pool_for_platform("win32") == "solo"
    assert worker_pool_for_platform("linux") == "prefork"


def _load_worker_script():
    import importlib.util
    from pathlib import Path

    path = Path(__file__).parents[2] / "scripts/worker.py"
    spec = importlib.util.spec_from_file_location("nexaflow_worker_script", path)
    assert spec is not None and spec.loader is not None
    worker = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    return worker


def test_worker_command_consumes_all_application_queues() -> None:
    worker = _load_worker_script()

    pidfile = worker.worker_pidfile("redis://user:secret@localhost:6379/0")
    command = worker.worker_command(
        ["--autoscale=10,0"],
        pidfile=pidfile,
        role=worker.worker_role("all", "linux"),
    )
    assert "--beat" in command
    assert "--queues=celery,agents-legacy,agents-v2" in command
    assert command[command.index("--pool") + 1] == "prefork"
    assert not any(part.startswith("--concurrency") for part in command)
    assert command[command.index("--pidfile") + 1] == str(pidfile)
    assert command[-1] == "--autoscale=10,0"
    assert "secret" not in str(pidfile)
    assert pidfile == worker.worker_pidfile(
        "redis://different:credentials@localhost:6379/0"
    )
    assert pidfile != worker.worker_pidfile("redis://localhost:6379/1")


def test_macos_worker_preserves_system_proxies_before_celery_starts() -> None:
    import os
    from unittest.mock import patch
    from urllib.request import getproxies_environment

    import httpx
    from celery.apps.worker import Worker

    worker = _load_worker_script()
    system_proxies = {
        "http": "http://127.0.0.1:7897",
        "https": "http://127.0.0.1:7897",
    }

    def macos_proxies():
        return getproxies_environment() or system_proxies

    with (
        patch.dict(os.environ, {}, clear=True),
        patch.object(worker, "getproxies", side_effect=macos_proxies),
        patch("httpx._utils.getproxies", side_effect=macos_proxies),
    ):
        worker.preserve_macos_proxy_environment("darwin")
        Worker.macOS_proxy_detection_workaround(None)
        assert macos_proxies()["https"] == system_proxies["https"]
        assert os.environ["celery_dummy_proxy"] == "set_by_celeryd"
        with httpx.Client() as client:
            assert {key.pattern for key in client._mounts} >= {"http://", "https://"}

    for platform in ("linux", "win32"):
        with patch.object(worker, "getproxies") as detect:
            worker.preserve_macos_proxy_environment(platform)
            detect.assert_not_called()

    for configured in (
        {"HTTPS_PROXY": "http://configured.example:8080", "NO_PROXY": "localhost"},
        {"all_proxy": "http://configured.example:8080"},
        {"no_proxy": "*"},
    ):
        with patch.dict(os.environ, configured, clear=True):
            worker.preserve_macos_proxy_environment("darwin")
            assert dict(os.environ) == configured

    with patch.dict(os.environ, {}, clear=True), patch.object(worker, "getproxies", return_value={}):
        worker.preserve_macos_proxy_environment("darwin")
        assert not os.environ


def test_worker_roles_split_agent_runs_from_background_jobs() -> None:
    worker = _load_worker_script()
    broker = "redis://localhost:6379/0"

    background = worker.worker_command(
        ["--autoscale=10,0"],
        pidfile=worker.worker_pidfile(broker, "background"),
        role=worker.worker_role("background", "linux"),
    )
    assert "--beat" in background
    assert "--queues=celery" in background
    assert background[background.index("--pool") + 1] == "prefork"

    agents = worker.worker_command(
        [],
        pidfile=worker.worker_pidfile(broker, "agents"),
        role=worker.worker_role("agents", "linux"),
    )
    assert "--beat" not in agents
    assert "--queues=agents-legacy,agents-v2" in agents
    assert agents[agents.index("--pool") + 1] == "threads"
    assert f"--concurrency={worker.AGENT_WORKER_CONCURRENCY}" in agents
    assert worker.worker_pidfile(broker, "agents") != worker.worker_pidfile(
        broker, "background"
    )

    role, concurrency, celery_arguments = worker.parse_worker_arguments(
        ["--role=agents", "-c", "8", "--loglevel=warning"]
    )
    assert (role, concurrency, celery_arguments) == ("agents", 8, ["--loglevel=warning"])
    tuned = worker.worker_command(
        celery_arguments,
        pidfile=worker.worker_pidfile(broker, role),
        role=worker.worker_role(role, "linux"),
        concurrency=concurrency,
    )
    assert "--concurrency=8" in tuned
    assert f"--concurrency={worker.AGENT_WORKER_CONCURRENCY}" not in tuned
    assert worker.parse_worker_arguments(["--autoscale=10,0"]) == (
        "all",
        None,
        ["--autoscale=10,0"],
    )
    try:
        worker.worker_role("unknown")
    except ValueError as exc:
        assert "unknown" in str(exc)
    else:
        raise AssertionError("expected an unsupported worker role to be rejected")


def test_task_event_loop_offloads_blocking_calls_to_a_wide_executor() -> None:
    import threading

    from app.tasks import runtime

    async def offloaded_thread_name() -> str:
        loop = asyncio.get_running_loop()
        assert loop._default_executor._max_workers == runtime.TASK_LOOP_EXECUTOR_THREADS
        return await asyncio.to_thread(lambda: threading.current_thread().name)

    assert runtime.run_task_async(offloaded_thread_name()).startswith(
        "nexaflow-task-io"
    )


def test_celery_registers_one_task_per_job_type() -> None:
    from app.infra.queue.celery import celery_app

    celery_app.loader.import_default_modules()
    registered = {name for name in celery_app.tasks if name.startswith("app.")}
    assert registered == {
        "app.runs.wake",
        "app.agents.run",
        "app.automations.dispatch",
        "app.memories.extract",
        "app.email.send",
        "app.mcp.revoke",
        "app.mcp.cancel_tasks",
        "app.execution.wake",
        "app.knowledge.run_task",
        "app.maintenance.run",
        "app.storage.cleanup",
        "app.tools.run",
    }
    assert {
        entry["task"] for entry in celery_app.conf.beat_schedule.values()
    } == {"app.maintenance.run"}


def test_celery_nonfork_pool_runs_tasks_concurrently() -> None:
    import threading

    from celery.concurrency import get_implementation

    from app.infra.queue.celery import worker_pool_for_platform

    pool = get_implementation(worker_pool_for_platform("darwin"))(limit=2)
    first_started = threading.Event()
    second_started = threading.Event()
    release = threading.Event()

    def block(name: str) -> None:
        (first_started if name == "first" else second_started).set()
        if name == "first":
            release.wait(2)

    pool.start()
    try:
        pool.apply_async(block, args=("first",), callback=lambda _: None)
        assert first_started.wait(2)
        pool.apply_async(block, args=("second",), callback=lambda _: None)
        assert second_started.wait(2)
    finally:
        release.set()
        pool.stop()

def test_worker_database_rejects_in_memory_sqlite() -> None:
    from tests.support import settings

    from app.infra.db.session import configure_database

    try:
        configure_database(settings(), worker_process=True)
    except ValueError as exc:
        assert "in-memory SQLite" in str(exc)
        return
    raise AssertionError("expected in-memory SQLite worker database to be rejected")


def test_worker_execution_profile_matches_test_client() -> None:
    from tests.support import settings

    from app.infra.config.settings import Settings
    from app.infra.execution.profile import execution_profile

    # Eager workers load Settings.from_env(), while TestClient uses settings().
    assert execution_profile(Settings.from_env()) == execution_profile(settings())


def test_database_event_loop_uses_selector_on_windows() -> None:
    from unittest.mock import patch

    from app.infra.runtime import event_loop

    async def current_loop() -> asyncio.AbstractEventLoop:
        return asyncio.get_running_loop()

    with (
        patch.object(event_loop, "sys", SimpleNamespace(platform="win32")),
        patch.object(asyncio, "new_event_loop", side_effect=AssertionError),
    ):
        loop = event_loop.run_async(current_loop())
        assert isinstance(loop, asyncio.SelectorEventLoop)
        assert loop.is_closed()

    with (
        patch.object(event_loop, "sys", SimpleNamespace(platform="linux")),
        patch.object(asyncio, "new_event_loop", wraps=asyncio.new_event_loop) as default,
    ):
        loop = event_loop.run_async(current_loop())
        default.assert_called_once_with()
        assert loop.is_closed()


def test_recover_unified_agent_runs_passes_settings() -> None:
    from unittest.mock import patch

    from tests.support import settings as test_settings

    from app.tasks.maintenance import jobs

    runtime_settings = test_settings()
    seen: list[object] = []

    async def fake_reconcile(passed_settings=None):
        seen.append(passed_settings)
        return []

    async def fake_list_recoverable(_passed_settings=None) -> list[str]:
        return []

    with (
        patch.object(jobs, "reconcile_workflow_agent_children", fake_reconcile),
        patch.object(
            jobs,
            "dispatch_waiting_runs",
            fake_list_recoverable,
        ),
    ):
        jobs._recover_unified_agent_runs(runtime_settings)

    assert seen == [runtime_settings]


def test_worker_starts_without_sandbox_credentials() -> None:
    import os
    from unittest.mock import AsyncMock, patch

    from tests.support import settings as test_settings

    worker = _load_worker_script()
    disabled = test_settings()
    disabled = type(disabled)(
        **{
            **disabled.__dict__,
            "opensandbox_url": "",
            "opensandbox_api_key": "",
            "opensandbox_hosts": (),
        }
    )
    with (
        patch.dict(os.environ, {"OPENSANDBOX_API_KEY": "", "OPENSANDBOX_HOSTS": ""}),
        patch.object(worker.sys, "argv", ["worker.py", "--role=background"]),
        patch.object(worker.Settings, "from_env", return_value=disabled),
        patch.object(worker, "resolve_deployment_keys", AsyncMock(return_value={})),
        patch.object(worker.os, "execv") as execv_mock,
    ):
        worker.main()
    execv_mock.assert_called_once()


def main() -> None:
    from tests.infra.telemetry import test_execution_traces

    test_execution_traces()
    test_coverage_runner_times_out_suites()
    test_celery_worker_pool_is_fork_safe_without_prefork()
    test_worker_command_consumes_all_application_queues()
    test_macos_worker_preserves_system_proxies_before_celery_starts()
    test_worker_roles_split_agent_runs_from_background_jobs()
    test_task_event_loop_offloads_blocking_calls_to_a_wide_executor()
    test_celery_registers_one_task_per_job_type()
    test_celery_nonfork_pool_runs_tasks_concurrently()
    test_worker_database_rejects_in_memory_sqlite()
    test_worker_execution_profile_matches_test_client()
    test_database_event_loop_uses_selector_on_windows()
    test_recover_unified_agent_runs_passes_settings()
    test_worker_starts_without_sandbox_credentials()
    print("INFRA_UNIT_OK")


if __name__ == "__main__":
    main()
