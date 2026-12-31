from __future__ import annotations

import json
import logging
import os
import select
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
import tomllib
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from backend.scripts import dev as api_dev
from deploy.opensandbox.configure import server_config
from scripts import dev
from scripts.dev import (
    BUILD_INPUTS_LABEL,
    VENDOR_IMAGES,
    DevError,
    LocalImageBuild,
    ManagedProcess,
    build_inputs_fingerprint,
    development_log_level,
    development_port,
    ensure_env_file,
    ensure_local_image,
    ensure_local_opensandbox,
    infrastructure_configuration,
    is_managed_opensandbox_url,
    preload_opensandbox_images,
    prepare,
    read_env,
    require_development_ports,
    set_env_value,
    should_forward_log,
    start_stack,
)
from scripts.dev_process import stop_group


class EnvironmentFileTests(unittest.TestCase):
    def test_admin_password_is_private_unique_and_stable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".env"
            template = Path(directory) / ".env.example"
            template.write_text("BOOTSTRAP_ADMIN_PASSWORD=\n", encoding="utf-8")
            with (
                patch("scripts.dev.ENV_FILE", path),
                patch("scripts.dev.ENV_EXAMPLE", template),
                patch("scripts.dev.log"),
            ):
                first = ensure_env_file()["BOOTSTRAP_ADMIN_PASSWORD"]
                self.assertGreaterEqual(len(first), 32)
                self.assertEqual(ensure_env_file()["BOOTSTRAP_ADMIN_PASSWORD"], first)
                path.unlink()
                second = ensure_env_file()["BOOTSTRAP_ADMIN_PASSWORD"]
                self.assertNotEqual(first, second)
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
                set_env_value(path, "BOOTSTRAP_ADMIN_PASSWORD", "NexaFlow@123..")
                self.assertNotEqual(ensure_env_file()["BOOTSTRAP_ADMIN_PASSWORD"], "NexaFlow@123..")
                set_env_value(path, "BOOTSTRAP_ADMIN_PASSWORD", "Operator@Chosen123")
                self.assertEqual(ensure_env_file()["BOOTSTRAP_ADMIN_PASSWORD"], "Operator@Chosen123")

    def test_set_env_value_replaces_duplicates_without_changing_other_lines(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".env"
            path.write_text("# local\nTOKEN=old\nOTHER='kept'\nTOKEN=stale\n", encoding="utf-8")

            set_env_value(path, "TOKEN", "new")

            self.assertEqual(
                path.read_text(encoding="utf-8"),
                "# local\nTOKEN=new\nOTHER='kept'\nTOKEN=new\n",
            )
            self.assertEqual(read_env(path), {"TOKEN": "new", "OTHER": "kept"})
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)

    def test_set_env_value_appends_missing_key(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".env"
            path.write_text("EXISTING=value\n", encoding="utf-8")

            set_env_value(path, "ADDED", "value")

            self.assertEqual(read_env(path)["ADDED"], "value")


class OpenSandboxUrlTests(unittest.TestCase):
    def test_accepts_only_the_local_managed_endpoint(self) -> None:
        self.assertTrue(is_managed_opensandbox_url("http://127.0.0.1:8088"))
        self.assertTrue(is_managed_opensandbox_url("http://localhost:8088/"))
        self.assertFalse(is_managed_opensandbox_url("https://127.0.0.1:8088"))
        self.assertFalse(is_managed_opensandbox_url("http://127.0.0.1:8089"))
        self.assertFalse(is_managed_opensandbox_url("http://execution.example:8088"))


class ApiReloadTests(unittest.TestCase):
    def test_windows_uses_selector_loop_for_psycopg(self) -> None:
        with (
            patch.object(sys, "platform", "win32"),
            patch.object(sys, "argv", ["dev.py"]),
            patch.object(api_dev, "_port_is_available", return_value=True),
            patch.object(api_dev.subprocess, "Popen") as launch,
        ):
            api_dev.main()
        args = launch.call_args.args[0]
        self.assertEqual(args[args.index("--loop") + 1], "asyncio:SelectorEventLoop")

    def test_reload_watches_application_only(self) -> None:
        with (
            patch.object(sys, "argv", ["dev.py"]),
            patch.object(api_dev, "_port_is_available", return_value=True),
            patch.object(api_dev.subprocess, "Popen") as launch,
        ):
            api_dev.main()
        args = launch.call_args.args[0]
        self.assertIn("--reload", args)
        self.assertEqual(
            [args[i + 1] for i, arg in enumerate(args) if arg == "--reload-dir"], ["app"]
        )
        self.assertEqual(args[args.index("--http") + 1], api_dev.HTTP_PROTOCOL)
        self.assertIn("--timeout-graceful-shutdown", args)


class WorkerReloadTests(unittest.TestCase):
    WORKER = """
import signal, sys, time
from pathlib import Path
sys.path.insert(0, str(Path.cwd()))
from app.tasks.job import version

def record(event):
    with Path("events").open("a") as output:
        print(event, version, file=output)

def drain(*args):
    record("draining")
    while not Path("done").exists():
        time.sleep(0.02)
    record("stopped")
    sys.exit(0)

signal.signal(signal.SIGTERM, drain)
record("started")
while True:
    signal.pause()
"""

    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.job = self.root / "app/tasks/job.py"
        self.job.parent.mkdir(parents=True)
        self.job.write_text("version = 1")
        self.mtime = 1_700_000_000_000_000_000
        os.utime(self.job, ns=(self.mtime, self.mtime))
        worker = self.root / "scripts/worker.py"
        worker.parent.mkdir()
        worker.write_text(self.WORKER)
        self.events = self.root / "events"
        self.log = self.root / "worker.log"
        self.done = self.root / "done"

    def start(self) -> subprocess.Popen:
        script = Path(__file__).resolve().parents[1] / "backend/scripts/dev_worker.py"
        with self.log.open("w") as log:
            process = subprocess.Popen(
                [sys.executable, str(script)], cwd=self.root, process_group=0,
                stdout=log, stderr=subprocess.STDOUT,
            )
        self.addCleanup(stop_group, process, timeout=2)
        self.addCleanup(self.done.touch)
        return process

    def wait_for_events(self, *expected: str) -> None:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            lines = self.events.read_text().splitlines() if self.events.exists() else []
            if len(lines) >= len(expected):
                break
            time.sleep(0.02)
        self.assertEqual(lines, list(expected), self.log.read_text())

    def test_reload_drains_once_and_loads_latest_edit_before_next_task(self) -> None:
        process = self.start()
        self.wait_for_events("started 1")
        (self.root / "test.py").touch()
        self.job.with_suffix(".txt").touch()
        time.sleep(1)
        self.wait_for_events("started 1")
        self.job.write_text("version = 2")
        self.wait_for_events("started 1", "draining 1")
        # The final edit has the original size and whole-second timestamp.
        self.job.write_text("version = 3")
        os.utime(self.job, ns=(self.mtime, self.mtime + 100_000_000))
        self.done.touch()
        events = ("started 1", "draining 1", "stopped 1", "started 3")
        self.wait_for_events(*events)
        process.terminate()
        self.assertEqual(process.wait(timeout=5), 0)
        self.wait_for_events(*events, "draining 3", "stopped 3")

    def test_initial_worker_failure_reaches_supervisor(self) -> None:
        self.job.write_text("raise SystemExit(7)")
        self.assertEqual(self.start().wait(timeout=5), 7)

    def test_broken_import_waits_for_a_fix_without_restarting_the_stack(self) -> None:
        process = self.start()
        self.wait_for_events("started 1")
        self.done.touch()
        self.job.unlink()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if "Celery reload failed" in self.log.read_text():
                break
            time.sleep(0.02)
        self.assertIn("Celery reload failed", self.log.read_text())
        self.job.write_text("version = 2")
        self.wait_for_events("started 1", "draining 1", "stopped 1", "started 2")
        self.assertIsNone(process.poll())


class OpenSandboxConfigurationTests(unittest.TestCase):
    def test_managed_development_ports_avoid_ephemeral_range(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "server.toml"
            generated = server_config(path.parent, "local-test-key", development=True)
            ports = "port_range_min = 20000\nport_range_max = 29999\n"
            self.assertIn(ports, generated)
            legacy = generated.replace(ports, "")
            custom = generated.replace(ports, "port_range_min = 31000\n")
            manual = legacy.split("\n", 1)[1]
            values = {
                "OPENSANDBOX_URL": "http://127.0.0.1:8088",
                "OPENSANDBOX_API_KEY": "local-test-key",
                "OPENSANDBOX_IMAGE": "nexaflow/execution:local",
            }
            with (
                patch.dict(os.environ, {}, clear=True),
                patch("scripts.dev.OPEN_SANDBOX_CONFIG", path),
                patch("scripts.dev.read_env", return_value=values),
                patch("scripts.dev.log") as log_mock,
            ):
                for original in (legacy, generated, custom, manual):
                    path.write_text(original, encoding="utf-8")
                    ensure_local_opensandbox(values)
                    expected = generated if original == legacy else original
                    self.assertEqual(path.read_text(encoding="utf-8"), expected)
                log_mock.assert_called_once()

    def test_guest_pid_budget(self) -> None:
        config = server_config(Path("/tmp"), "test", development=True)
        self.assertEqual(tomllib.loads(config)["docker"]["pids_limit"], 96)

    def test_upgrades_generated_legacy_execd_without_changing_other_settings(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "server.toml"
            original = (
                "# Generated for opensandbox-server==0.2.3; keep this file private.\n"
                '[server]\napi_key = "local-test-key"\n'
                "max_sandbox_timeout_seconds = 1860\n"
                '[runtime]\ntype = "docker"\n'
                'execd_image = "opensandbox/execd:v1.0.22"\n'
                '[docker]\nnetwork_mode = "bridge"\n'
            )
            path.write_text(original, encoding="utf-8")
            values = {
                "OPENSANDBOX_URL": "http://127.0.0.1:8088",
                "OPENSANDBOX_API_KEY": "local-test-key",
                "OPENSANDBOX_IMAGE": "nexaflow/execution:local",
            }
            image = tomllib.loads(
                server_config(Path(directory), "local-test-key", development=True)
            )["runtime"]["execd_image"]
            with (
                patch.dict(os.environ, {}, clear=True),
                patch("scripts.dev.OPEN_SANDBOX_CONFIG", path),
                patch("scripts.dev.read_env", return_value=values),
                patch("scripts.dev.run") as run_mock,
                patch("scripts.dev.log") as log_mock,
            ):
                self.assertEqual(ensure_local_opensandbox(values), (values, "local"))
                updated = path.read_text(encoding="utf-8")
                self.assertNotIn("opensandbox/execd:v1.0.22", updated)
                self.assertEqual(
                    updated, original.replace("opensandbox/execd:v1.0.22", image)
                )
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
                ensure_local_opensandbox(values)
                self.assertEqual(path.read_text(encoding="utf-8"), updated)
                run_mock.assert_not_called()
                log_mock.assert_called_once()

    def test_upgrades_previously_pinned_sidecars_once(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "server.toml"
            values = {
                "OPENSANDBOX_URL": "http://127.0.0.1:8088",
                "OPENSANDBOX_API_KEY": "local-test-key",
                "OPENSANDBOX_IMAGE": "nexaflow/execution:local",
            }
            generated = server_config(path.parent, "local-test-key", development=True)
            expected = generated.replace("==1.3.1;", "==0.2.3;")
            previous = expected.replace(
                VENDOR_IMAGES["execd"],
                "sandbox-registry.cn-zhangjiakou.cr.aliyuncs.com/opensandbox/execd"
                "@sha256:6cf7dba2f21f0b536e100563d841ac58a9f31c2b0a081b7ac76796a24d6f47e2",
            ).replace(VENDOR_IMAGES["egress"], "opensandbox/egress:v1.1.7")
            path.write_text(previous, encoding="utf-8")
            with (
                patch.dict(os.environ, {}, clear=True),
                patch("scripts.dev.OPEN_SANDBOX_CONFIG", path),
                patch("scripts.dev.read_env", return_value=values),
                patch("scripts.dev.log") as log_mock,
            ):
                ensure_local_opensandbox(values)
                ensure_local_opensandbox(values)
                self.assertEqual(path.read_text(encoding="utf-8"), expected)
                log_mock.assert_called_once()

    def test_preserves_operator_managed_execd_images(self) -> None:
        for header, image in (
            ("# Operator-managed configuration\n", "opensandbox/execd:v1.0.22"),
            (
                "# Generated for opensandbox-server==0.2.3; keep this file private.\n",
                "custom/execd:operator-owned",
            ),
        ):
            with (
                self.subTest(header=header, image=image),
                tempfile.TemporaryDirectory() as directory,
            ):
                path = Path(directory) / "server.toml"
                original = (
                    header + '[server]\napi_key = "local-test-key"\n'
                    "max_sandbox_timeout_seconds = 1860\n"
                    f'[runtime]\ntype = "docker"\nexecd_image = "{image}"\n'
                    '[egress]\nimage = "custom/egress:operator-owned"\n'
                )
                path.write_text(original, encoding="utf-8")
                values = {
                    "OPENSANDBOX_URL": "http://127.0.0.1:8088",
                    "OPENSANDBOX_API_KEY": "local-test-key",
                    "OPENSANDBOX_IMAGE": "nexaflow/execution:local",
                }
                with (
                    patch.dict(os.environ, {}, clear=True),
                    patch("scripts.dev.OPEN_SANDBOX_CONFIG", path),
                    patch("scripts.dev.read_env", return_value=values),
                    patch("scripts.dev.run") as run_mock,
                    patch("scripts.dev.log") as log_mock,
                ):
                    ensure_local_opensandbox(values)
                self.assertEqual(path.read_text(encoding="utf-8"), original)
                run_mock.assert_not_called()
                log_mock.assert_not_called()

    def test_upgrades_generated_legacy_timeout_without_changing_other_settings(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "server.toml"
            original = (
                "# Generated for opensandbox-server==0.2.3; keep this file private.\n"
                '[server]\napi_key = "local-test-key"\n'
                "max_sandbox_timeout_seconds = 360\n"
                '[docker]\nnetwork_mode = "bridge"\n'
            )
            path.write_text(original, encoding="utf-8")
            values = {
                "OPENSANDBOX_URL": "http://127.0.0.1:8088",
                "OPENSANDBOX_API_KEY": "local-test-key",
                "OPENSANDBOX_IMAGE": "nexaflow/execution:local",
            }
            with (
                patch.dict(os.environ, {}, clear=True),
                patch("scripts.dev.OPEN_SANDBOX_CONFIG", path),
                patch("scripts.dev.read_env", return_value=values),
                patch("scripts.dev.run") as run_mock,
                patch("scripts.dev.log"),
            ):
                self.assertEqual(ensure_local_opensandbox(values), (values, "local"))
                updated = path.read_text(encoding="utf-8")
                self.assertEqual(updated, original.replace("= 360\n", "= 1860\n"))
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600)
                ensure_local_opensandbox(values)
                self.assertEqual(path.read_text(encoding="utf-8"), updated)
                run_mock.assert_not_called()

    def test_preserves_custom_and_current_configuration(self) -> None:
        for header, timeout in (
            ("# Operator-managed configuration\n", 360),
            (
                "# Generated for opensandbox-server==0.2.3; keep this file private.\n",
                600,
            ),
            (
                "# Generated for opensandbox-server==0.2.3; keep this file private.\n",
                1860,
            ),
        ):
            with (
                self.subTest(header=header, timeout=timeout),
                tempfile.TemporaryDirectory() as directory,
            ):
                path = Path(directory) / "server.toml"
                original = (
                    header + '[server]\napi_key = "local-test-key"\n'
                    f"max_sandbox_timeout_seconds = {timeout}\n"
                )
                path.write_text(original, encoding="utf-8")
                values = {
                    "OPENSANDBOX_URL": "http://localhost:8088",
                    "OPENSANDBOX_API_KEY": "local-test-key",
                    "OPENSANDBOX_IMAGE": "nexaflow/execution:local",
                }
                with (
                    patch.dict(os.environ, {}, clear=True),
                    patch("scripts.dev.OPEN_SANDBOX_CONFIG", path),
                    patch("scripts.dev.read_env", return_value=values),
                    patch("scripts.dev.run") as run_mock,
                ):
                    ensure_local_opensandbox(values)
                self.assertEqual(path.read_text(encoding="utf-8"), original)
                run_mock.assert_not_called()

    def test_blank_url_bootstraps_local_sandbox_unless_test_opt_out(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            env_path = Path(directory) / ".env"
            env_path.write_text("OPENSANDBOX_URL=\nOPENSANDBOX_API_KEY=\n", encoding="utf-8")
            config_path = Path(directory) / "server.toml"
            with (
                patch.dict(os.environ, {}, clear=True),
                patch("scripts.dev.ENV_FILE", env_path),
                patch("scripts.dev.OPEN_SANDBOX_CONFIG", config_path),
                patch("scripts.dev.OPEN_SANDBOX_STATE_DIR", Path(directory)),
                patch("scripts.dev.run") as run_mock,
            ):
                self.assertEqual(
                    ensure_local_opensandbox(
                        {"OPENSANDBOX_URL": "http://127.0.0.1:8088", "OPENSANDBOX_API_KEY": "k"},
                        disable_sandbox=True,
                    ),
                    ({"OPENSANDBOX_URL": "http://127.0.0.1:8088", "OPENSANDBOX_API_KEY": "k"}, "disabled"),
                )
                self.assertIn("OPENSANDBOX_URL=\n", env_path.read_text(encoding="utf-8"))
                run_mock.assert_not_called()

                env_values = {
                    "OPENSANDBOX_URL": "",
                    "OPENSANDBOX_API_KEY": "",
                    "OPENSANDBOX_IMAGE": "",
                }
                with patch("scripts.dev.log") as log_mock:
                    updated, mode = ensure_local_opensandbox(env_values)
                self.assertEqual(mode, "local")
                self.assertEqual(updated["OPENSANDBOX_URL"], "http://127.0.0.1:8088")
                self.assertEqual(updated["OPENSANDBOX_IMAGE"], "nexaflow/execution:local")
                generated = updated["OPENSANDBOX_API_KEY"]
                self.assertGreaterEqual(len(generated), 32)
                self.assertEqual(stat.S_IMODE(env_path.stat().st_mode), 0o600)
                self.assertNotIn(generated, str(log_mock.call_args_list))
                run_mock.assert_called_once()
                self.assertEqual(run_mock.call_args.kwargs["env"]["OPENSANDBOX_API_KEY"], generated)
                config_path.write_text(server_config(Path(directory), generated, development=True))
                self.assertEqual(ensure_local_opensandbox(updated), (updated, "local"))
                run_mock.assert_called_once()
                with self.assertRaisesRegex(DevError, "does not match"):
                    ensure_local_opensandbox({**updated, "OPENSANDBOX_API_KEY": "mismatch"})

                self.assertEqual(
                    ensure_local_opensandbox(
                        {"OPENSANDBOX_HOSTS": '[{"id":"east","url":"https://east.example","api_key_env":"EAST_KEY"}]'}
                    )[1],
                    "external",
                )

    def test_isolated_mode_drops_existing_execution_settings(self) -> None:
        with (
            patch.dict(os.environ, {}, clear=True),
            patch("scripts.dev._request_status", return_value=None),
            patch("scripts.dev._port_available", return_value=True),
            patch("scripts.dev.wait_for_http"),
            patch("scripts.dev.time.sleep", side_effect=KeyboardInterrupt),
            patch("scripts.dev.log"),
            patch("scripts.dev.ManagedProcess.start") as start_mock,
        ):
            start_mock.return_value = SimpleNamespace(
                process=SimpleNamespace(poll=lambda: None), stop=Mock(),
            )
            self.assertEqual(
                start_stack(
                    {"OPENSANDBOX_URL": "http://127.0.0.1:8088", "OPENSANDBOX_API_KEY": "stale-key"},
                    sandbox_mode="disabled",
                    api_port=8000,
                    frontend_port=3000,
                ),
                0,
            )
            self.assertEqual([call.args[0] for call in start_mock.call_args_list], ["api", "worker", "web"])
            for call in start_mock.call_args_list:
                if call.args[0] in {"api", "worker"}:
                    self.assertEqual(call.kwargs["env"]["OPENSANDBOX_URL"], "")
                    self.assertEqual(call.kwargs["env"]["OPENSANDBOX_API_KEY"], "")
                    self.assertEqual(call.kwargs["env"]["OPENSANDBOX_HOSTS"], "")

    def test_external_sandbox_must_be_ready_before_processes_start(self) -> None:
        for status, reason in (
            (None, "unreachable"),
            (401, "rejected OPENSANDBOX_API_KEY"),
            (503, "HTTP 503"),
        ):
            with (
                self.subTest(status=status),
                patch.dict(os.environ, {}, clear=True),
                patch("scripts.dev._request_status", return_value=status) as check,
                patch("scripts.dev.ManagedProcess.start") as launch,
                self.assertRaisesRegex(DevError, reason),
            ):
                start_stack(
                    {
                        "OPENSANDBOX_URL": "https://sandbox.internal.example",
                        "OPENSANDBOX_API_KEY": "external-key",
                    },
                    sandbox_mode="external",
                    api_port=8000,
                    frontend_port=3000,
                )
            launch.assert_not_called()
            check.assert_called_once_with(
                "https://sandbox.internal.example/v1/sandboxes",
                headers={"OPEN-SANDBOX-API-KEY": "external-key"},
            )

    def test_fleet_and_control_plane_credentials_stay_out_of_web_process(self) -> None:
        values = {
            "NF_FILE_SECRET_KEY": "test-only-independent-application-key",
            "OPENSANDBOX_HOSTS": '[{"id":"east","url":"https://east.example","api_key_env":"EAST_KEY"}]',
            "OPENSANDBOX_API_KEY": "private-key",
            "EAST_KEY": "private-east",
        }
        with (
            patch.dict(os.environ, values, clear=True),
            patch("scripts.dev._port_available", return_value=True),
            patch("scripts.dev.wait_for_http"),
            patch("scripts.dev.time.sleep", side_effect=KeyboardInterrupt),
            patch("scripts.dev.log"),
            patch("scripts.dev.ManagedProcess.start") as start_mock,
        ):
            start_mock.return_value = SimpleNamespace(
                process=SimpleNamespace(poll=lambda: None), stop=Mock(),
            )
            self.assertEqual(
                start_stack(values, sandbox_mode="external", api_port=8000, frontend_port=3000),
                0,
            )
        for call in start_mock.call_args_list:
            env = call.kwargs["env"]
            if call.args[0] == "web":
                self.assertFalse(set(values).intersection(env))
            else:
                self.assertEqual(env["EAST_KEY"], "private-east")


class DevelopmentDiagnosticsTests(unittest.TestCase):
    def test_doctor_reports_missing_prerequisites_without_changing_files_or_showing_values(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample = root / ".env.example"
            sample.write_text("OPENSANDBOX_URL=https://private.invalid/hidden\n")
            with (
                patch.dict(os.environ, {}, clear=True),
                patch.object(dev, "ENV_FILE", root / ".env"),
                patch.object(dev, "ENV_EXAMPLE", sample),
                patch.object(dev, "log") as log,
                patch.object(dev, "require_development_ports"),
                patch.object(dev, "_request_status") as request,
                patch("shutil.which", side_effect=lambda name: None if name == "bun" else name),
                patch("subprocess.run", side_effect=subprocess.TimeoutExpired("private", 5)) as run,
            ):
                self.assertEqual(dev.main(["--doctor"]), 1)
                self.assertEqual(list(root.iterdir()), [sample])
                request.assert_not_called()
                output = "\n".join(call.args[0] for call in log.call_args_list)
                self.assertNotIn("private", output)
                self.assertIn("[failed] bun", output)
                self.assertIn("[failed] OpenSandbox", output)
                self.assertIn("[failed] Docker Engine", output)
                self.assertEqual([call.args[0] for call in run.call_args_list], [
                    ("docker", "info"), ("docker", "compose", "config", "--quiet")
                ])

    def test_start_failure_runs_diagnostics_without_repeating_setup(self) -> None:
        with (
            patch("signal.signal"),
            patch.object(dev, "log"),
            patch.object(dev, "require_commands", side_effect=DevError("offline")) as check,
            patch.object(dev, "doctor") as diagnose,
        ):
            self.assertEqual(dev.main(["--no-sandbox"]), 1)
            check.assert_called_once()
            diagnose.assert_called_once_with(infrastructure_only=False, no_sandbox=True)


@unittest.skipIf(sys.platform == "win32", "development launcher requires Unix")
class DevelopmentDaemonTests(unittest.TestCase):
    # Exercise the real launcher, supervisor and process guards. Only the external
    # binaries are stand-ins. The restricted PATH cannot reach a live Docker host.
    FAKE_TOOL = """
import http.server, json, os, sys, time
command = os.path.basename(sys.argv[0])
if command == "docker" and "--format" in sys.argv:
    print(json.dumps({"services": {"db": {"healthcheck": {}}, "redis": {}, "qdrant": {}}}))
elif command == "uv" and "scripts/dev_worker.py" in sys.argv:
    time.sleep(60)
elif (command == "bun" and sys.argv[1:] == ["run", "dev"]) or "scripts/dev.py" in sys.argv:
    port = int(os.environ["PORT"] if command == "bun" else sys.argv[-1])
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
    http.server.HTTPServer(("127.0.0.1", port), Handler).serve_forever()
"""

    def checkout(self, root: Path) -> None:
        for folder in ("scripts", "backend", "frontend", "deploy/dockerfiles", "bin"):
            (root / folder).mkdir(parents=True)
        for script in ("dev.py", "dev_process.py", "dev_daemon.py"):
            shutil.copy(dev.ROOT / "scripts" / script, root / "scripts")
        (root / "deploy/dockerfiles/postgres.Dockerfile").touch()
        (root / "deploy/vendor-images.toml").write_text('redis="redis"\nqdrant="qdrant"\n')
        (root / ".env.example").write_text("BOOTSTRAP_ADMIN_PASSWORD=isolated-test\n")
        for tool in ("uv", "bun", "docker", "node"):
            path = root / "bin" / tool
            path.write_text(f"#!{sys.executable}\n" + self.FAKE_TOOL)
            path.chmod(0o700)

    def test_detach_stop_and_stale_state_are_checkout_local(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            other = root / "other"
            self.checkout(root)
            self.checkout(other)
            with socket.create_server(("127.0.0.1", 0)) as api, socket.create_server(("127.0.0.1", 0)) as web:
                ports = api.getsockname()[1], web.getsockname()[1]

            def launch(folder: Path, *args: str) -> subprocess.CompletedProcess:
                return subprocess.run(
                    [sys.executable, "scripts/dev.py", "--no-sandbox", *args],
                    cwd=folder, capture_output=True, text=True, timeout=25, check=False,
                    env={
                        "PATH": str(folder / "bin"), "HOME": str(folder),
                        "NEXAFLOW_DEV_API_PORT": str(ports[0]),
                        "NEXAFLOW_DEV_FRONTEND_PORT": str(ports[1]),
                    },
                )

            log = root / "deploy/data/dev/supervisor.log"
            try:
                result = launch(root, "--daemon")
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(stat.S_IMODE(log.stat().st_mode), 0o600)
                self.assertIn("NexaFlow is ready", log.read_text())
                self.assertEqual(launch(root, "--daemon").returncode, 1)
                self.assertEqual(launch(other, "--stop").returncode, 0)
                for port in ports:
                    with socket.create_connection(("127.0.0.1", port), timeout=2):
                        pass
            finally:
                self.assertEqual(launch(root, "--stop").returncode, 0)
            self.assertEqual(launch(root, "--stop").returncode, 0)
            require_development_ports(*ports)
            # A failed startup must reach the caller without forwarding logs
            # or allowing an old readiness flag to produce a false success.
            with socket.create_server(("127.0.0.1", ports[0])):
                result = launch(root, "--daemon")
                self.assertEqual(result.returncode, 1)
                self.assertIn("[failed] Development ports", result.stdout)
                self.assertNotIn("isolated-test", result.stdout + result.stderr)
            self.assertEqual(launch(root, "--stop").returncode, 0)


class DevelopmentPortTests(unittest.TestCase):
    def test_uses_default_port(self) -> None:
        self.assertEqual(development_port("NEXAFLOW_TEST_UNUSED_PORT", 8000), 8000)

    def test_frontend_detects_ipv4_wildcard_listener(self) -> None:
        with (
            socket.create_server(("0.0.0.0", 0)) as server,
            self.assertRaisesRegex(DevError, "NEXAFLOW_DEV_FRONTEND_PORT"),
        ):
            require_development_ports(0, server.getsockname()[1])

    @unittest.skipUnless(socket.has_dualstack_ipv6(), "requires dual-stack IPv6")
    def test_frontend_detects_next_default_listener(self) -> None:
        with (
            socket.create_server(("::", 0), family=socket.AF_INET6, dualstack_ipv6=True) as server,
            self.assertRaisesRegex(DevError, "NEXAFLOW_DEV_FRONTEND_PORT"),
        ):
            require_development_ports(0, server.getsockname()[1])


class DevelopmentProcessTests(unittest.TestCase):
    LISTENER = """
import os, socket, time
with socket.create_server(("127.0.0.1", 0)) as server:
    print(os.getpid(), server.getsockname()[1], flush=True)
    time.sleep(30)
"""

    def listener(self, owner: subprocess.Popen[str]) -> tuple[int, int]:
        self.assertTrue(select.select([owner.stdout], [], [], 5)[0], "listener did not start")
        pid, port = map(int, owner.stdout.readline().split()[-2:])
        with self.assertRaises(OSError):
            socket.create_server(("127.0.0.1", port)).close()
        return pid, port

    def assert_port_released(self, pid: int, port: int) -> None:
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            try:
                with socket.create_server(("127.0.0.1", port)):
                    return
            except OSError:
                time.sleep(0.02)
        os.kill(pid, signal.SIGKILL)
        self.fail(f"listener {pid} still holds port {port}")

    def test_killing_supervisor_releases_listener(self) -> None:
        supervisor = """
import os, sys, time
from pathlib import Path
from scripts.dev import ManagedProcess
service = ManagedProcess.start("web", [sys.executable, "-c", sys.argv[1]],
                               cwd=Path.cwd(), env=os.environ.copy())
time.sleep(30)
"""
        with subprocess.Popen(
            [sys.executable, "-c", supervisor, self.LISTENER],
            cwd=Path(__file__).parents[1],
            stdout=subprocess.PIPE,
            text=True,
        ) as owner:
            try:
                pid, port = self.listener(owner)
            finally:
                owner.kill()
                owner.wait(timeout=5)
            self.assert_port_released(pid, port)

    def test_exited_launcher_does_not_hide_stubborn_listener(self) -> None:
        launcher = """
import os, signal
if os.fork():
    os._exit(0)
signal.signal(signal.SIGTERM, signal.SIG_IGN)
"""
        with subprocess.Popen(
            [sys.executable, "-c", launcher + self.LISTENER],
            stdout=subprocess.PIPE,
            text=True,
            start_new_session=True,
        ) as process:
            pid, port = self.listener(process)
            self.assertEqual(process.wait(timeout=5), 0)
            stop_group(process, timeout=0.1)
            self.assert_port_released(pid, port)

    def test_uv_exit_stops_all_managed_services(self) -> None:
        services = [Mock(), Mock(), Mock()]
        with (
            patch("scripts.dev.LAUNCHER_PID", -1),
            patch("scripts.dev.require_development_ports"),
            patch("scripts.dev.wait_for_http"),
            patch("scripts.dev.log"),
            patch("scripts.dev.ManagedProcess.start", side_effect=services),
        ):
            self.assertEqual(
                start_stack({}, sandbox_mode="disabled", api_port=8000, frontend_port=3000), 0
            )
        for service in services:
            service.stop.assert_called_once_with()


class DevelopmentLogTests(unittest.TestCase):
    def test_hides_low_level_process_logs_and_keeps_errors_with_tracebacks(self) -> None:
        lines = [
            "DEBUG: request headers",
            "INFO: 127.0.0.1 - GET /health 200",
            "[2026-11-19 11:51:04,722: INFO/MainProcess] Task cleanup received",
            "2026-11-19 11:51:30,869 | INFO | NexaFlow | httpx | HTTP Request: GET /v1/sandboxes",
            "\033[32mINFO\033[0m: opensandbox_server.api.lifecycle: listSandboxes",
            "WARNING: lease is expiring",
            "[2026-11-19 11:51:04,722: WARNING/MainProcess] Worker retry",
            "2026-11-19 11:51:30,869 | ERROR | NexaFlow | executor | Run failed",
            "Traceback (most recent call last):",
            '  File "job.py", line 1, in run',
            "ValueError: invalid input",
            "CRITICAL: worker stopped",
            "Frontend ready; text mentions INFO without a log prefix",
        ]
        with patch("scripts.dev.log") as log_mock:
            process = ManagedProcess.start(
                "test",
                [sys.executable, "-c", f"import json; [print(line) for line in json.loads({json.dumps(json.dumps(lines))})]"],
                cwd=Path(__file__).parents[1],
                env={"PYTHONUNBUFFERED": "1"},
            )
            try:
                self.assertEqual(process.process.wait(timeout=5), 0)
                process.output_thread.join(timeout=5)
                self.assertFalse(process.output_thread.is_alive())
            finally:
                process.stop()
                process.process.stdout.close()
        self.assertEqual(
            [call.args[0] for call in log_mock.call_args_list],
            [f"[test] {line}" for line in lines[5:]],
        )

    def test_process_can_show_info_when_requested(self) -> None:
        with patch("scripts.dev.log") as log_mock:
            process = ManagedProcess.start(
                "test",
                [sys.executable, "-c", "print('DEBUG: hidden'); print('INFO: visible')"],
                cwd=Path(__file__).parents[1],
                env={"PYTHONUNBUFFERED": "1"},
                log_level=logging.INFO,
            )
            try:
                self.assertEqual(process.process.wait(timeout=5), 0)
                process.output_thread.join(timeout=5)
                self.assertFalse(process.output_thread.is_alive())
            finally:
                process.stop()
                process.process.stdout.close()
        self.assertEqual([call.args[0] for call in log_mock.call_args_list], ["[test] INFO: visible"])

    def test_configured_threshold_and_environment_precedence(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(development_log_level({}), logging.WARNING)
            self.assertEqual(development_log_level({"LOG_LEVEL": "info"}), logging.INFO)
            self.assertEqual(development_log_level({"LOG_LEVEL": "ERROR"}), logging.ERROR)
        with patch.dict(os.environ, {"LOG_LEVEL": "critical"}):
            self.assertEqual(development_log_level({"LOG_LEVEL": "INFO"}), logging.CRITICAL)
        with (
            patch.dict(os.environ, {"LOG_LEVEL": "TRACE"}),
            self.assertRaisesRegex(DevError, "Invalid LOG_LEVEL"),
        ):
            development_log_level({})

    def test_plain_diagnostics_and_level_words_inside_messages_are_not_hidden(self) -> None:
        self.assertTrue(should_forward_log("Request failed: INFO from upstream", logging.WARNING))
        self.assertTrue(should_forward_log("WARN: server retry", logging.WARNING))
        self.assertTrue(should_forward_log("FATAL: server stopped", logging.CRITICAL))
        self.assertFalse(should_forward_log("WARNING: retry", logging.ERROR))
        self.assertTrue(should_forward_log("DEBUG: diagnostic", logging.DEBUG))

    def test_stack_applies_the_same_display_threshold_to_all_processes(self) -> None:
        for configured, expected in (({}, logging.WARNING), ({"LOG_LEVEL": "INFO"}, logging.INFO)):
            with (
                self.subTest(configured=configured),
                patch.dict(os.environ, {}, clear=True),
                patch("scripts.dev._request_status", return_value=None),
                patch("scripts.dev._port_available", return_value=True),
                patch("scripts.dev.wait_for_http"),
                patch("scripts.dev.time.sleep", side_effect=KeyboardInterrupt),
                patch("scripts.dev.log"),
                patch("scripts.dev.ManagedProcess.start") as start_mock,
            ):
                start_mock.return_value = SimpleNamespace(
                    process=SimpleNamespace(poll=lambda: None), stop=Mock(),
                )
                self.assertEqual(start_stack(
                    {**configured, "OPENSANDBOX_API_KEY": "local-key"}, api_port=8000, frontend_port=3000,
                ), 0)
                self.assertEqual([call.args[0] for call in start_mock.call_args_list], ["sandbox", "api", "worker", "web"])
                self.assertTrue(all(call.kwargs["log_level"] == expected for call in start_mock.call_args_list))


class DevelopmentPreparationTests(unittest.TestCase):
    def test_backend_commands_ignore_the_launchers_virtual_environment(self) -> None:
        with (
            patch.dict(os.environ, {"VIRTUAL_ENV": "/project/.venv"}, clear=True),
            patch("scripts.dev.start_infrastructure"),
            patch("scripts.dev.run") as setup,
            patch("scripts.dev.require_development_ports"),
            patch("scripts.dev.wait_for_http"),
            patch("scripts.dev.time.sleep", side_effect=KeyboardInterrupt),
            patch("scripts.dev.log"),
            patch("scripts.dev.ManagedProcess.start") as start,
        ):
            start.return_value.process.poll.return_value = None
            prepare({}, local_opensandbox=False)
            start_stack({}, sandbox_mode="disabled", api_port=8000, frontend_port=3000)

        commands = [call.args[0] for call in setup.call_args_list if call.args[0][0] == "uv"]
        commands.extend(
            call.args[1] for call in start.call_args_list if call.args[0] in {"api", "worker"}
        )
        self.assertEqual([command[1] for command in commands], ["sync", "run", "run", "run"])
        self.assertEqual(commands[-1][-1], "scripts/dev_worker.py")
        for command in commands:
            with self.subTest(command=command):
                options = command[2:command.index("python")] if "python" in command else command[2:]
                self.assertIn("--no-active", options)

    def test_stack_sets_the_actual_frontend_origin_and_preserves_overrides(self) -> None:
        for values, environment, expected in (
            ({}, {}, "http://127.0.0.1:3001"),
            ({"PUBLIC_APP_URL": "https://file.example/"}, {}, "https://file.example"),
            ({"PUBLIC_APP_URL": "https://file.example"}, {"PUBLIC_APP_URL": "https://env.example/"}, "https://env.example"),
        ):
            with (
                self.subTest(values=values, environment=environment),
                patch.dict(os.environ, environment, clear=True),
                patch("scripts.dev._request_status", return_value=200),
                patch("scripts.dev._port_available", return_value=True),
                patch("scripts.dev.wait_for_http"),
                patch("scripts.dev.time.sleep", side_effect=KeyboardInterrupt),
                patch("scripts.dev.log"),
                patch("scripts.dev.ManagedProcess.start") as start_mock,
            ):
                start_mock.return_value = SimpleNamespace(
                    process=SimpleNamespace(poll=lambda: None), stop=Mock(),
                )
                self.assertEqual(start_stack(
                    values, sandbox_mode="disabled", api_port=8001, frontend_port=3001,
                ), 0)
                for call in start_mock.call_args_list:
                    if call.args[0] in {"api", "worker"}:
                        self.assertEqual(call.kwargs["env"]["PUBLIC_APP_URL"], expected)

    @patch("scripts.dev.infrastructure_configuration", return_value={})
    @patch("scripts.dev.ensure_local_image")
    @patch("scripts.dev.run")
    def test_infrastructure_start_does_not_force_image_build(
        self,
        run_mock,
        ensure_image_mock,
        _configuration_mock,
    ) -> None:
        with patch("scripts.dev.preload_opensandbox_images") as preload:
            prepare({}, local_opensandbox=False)
            preload.assert_not_called()

        ensure_image_mock.assert_called_once()
        compose_command = next(
            call.args[0]
            for call in run_mock.call_args_list
            if call.args[0][:2] == ["docker", "compose"]
        )
        self.assertNotIn("--build", compose_command)

    def test_preloads_only_missing_local_sandbox_images(self) -> None:
        with (
            tempfile.TemporaryDirectory() as directory,
            patch("scripts.dev.OPEN_SANDBOX_CONFIG", Path(directory) / "server.toml") as path,
        ):
            config = server_config(path.parent, "test", development=True)
            execd, egress = VENDOR_IMAGES["execd"], VENDOR_IMAGES["egress"]
            version = execd.split(":release-")[1].split("@")[0]
            execd_tag = f"opensandbox/execd:{version}"
            egress_tag = f"opensandbox/egress:{version}"
            for content, missing, expected in (
                (
                    config,
                    {execd, egress, execd_tag, egress_tag},
                    [
                        ["docker", "pull", execd],
                        ["docker", "image", "tag", execd, execd_tag],
                        ["docker", "pull", egress],
                        ["docker", "image", "tag", egress, egress_tag],
                    ],
                ),
                (config, {execd}, [["docker", "pull", execd]]),
                (config, set(), []),
                (config, {egress_tag}, [["docker", "image", "tag", egress, egress_tag]]),
                (config.replace(execd, "custom/execd:local"), {execd, execd_tag}, []),
            ):
                with (
                    self.subTest(missing=missing),
                    patch("scripts.dev.run") as setup,
                    patch("scripts.dev.subprocess.run") as inspect,
                ):
                    path.write_text(content, encoding="utf-8")
                    inspect.side_effect = lambda cmd, absent=missing, **_: SimpleNamespace(
                        returncode=int(cmd[-1] in absent)
                    )
                    preload_opensandbox_images()
                    self.assertEqual([call.args[0] for call in setup.call_args_list], expected)

    def test_sandbox_pull_failure_stops_preparation_before_migration(self) -> None:
        def fail_pull(command, **kwargs):
            if command[:2] == ["docker", "pull"]:
                raise subprocess.CalledProcessError(1, command)
            return SimpleNamespace(returncode=1 if command[:2] == ["docker", "image"] else 0)

        with (
            tempfile.TemporaryDirectory() as directory,
            patch("scripts.dev.OPEN_SANDBOX_CONFIG", Path(directory) / "server.toml") as path,
            patch("scripts.dev.start_infrastructure"),
            patch("scripts.dev.ensure_local_image"),
            patch("scripts.dev.log"),
            patch("scripts.dev.subprocess.run", side_effect=fail_pull) as command,
        ):
            config = server_config(path.parent, "test", development=True)
            path.write_text(config, encoding="utf-8")
            with self.assertRaisesRegex(DevError, "docker pull"):
                prepare({}, local_opensandbox=True)
            self.assertEqual(command.call_args.args[0], ["docker", "pull", VENDOR_IMAGES["execd"]])
            self.assertFalse(any("alembic" in call.args[0] for call in command.call_args_list))

    @patch("scripts.dev.infrastructure_configuration", return_value={})
    @patch("scripts.dev.ensure_local_image")
    @patch("scripts.dev.run")
    def test_open_sandbox_uses_standalone_dockerfile(
        self,
        run_mock,
        ensure_image_mock,
        _configuration_mock,
    ) -> None:
        with patch("scripts.dev.preload_opensandbox_images") as preload:
            prepare(
                {"OPENSANDBOX_IMAGE": "nexaflow/execution:test"}, local_opensandbox=True
            )
            preload.assert_called_once_with()

        builds = [call.args[0] for call in ensure_image_mock.call_args_list]
        self.assertEqual(len(builds), 2)
        sandbox_build = ensure_image_mock.call_args_list[1].args[0]
        self.assertEqual(
            sandbox_build.dockerfile.name,
            "sandbox.Dockerfile",
        )
        self.assertIsNone(sandbox_build.target)
        self.assertEqual(sandbox_build.image, "nexaflow/execution:test")


class InfrastructureConfigurationTests(unittest.TestCase):
    @patch("scripts.dev.subprocess.run")
    def test_reuses_one_topology_without_deployment_secrets_or_services(
        self, run_mock
    ) -> None:
        run_mock.return_value = SimpleNamespace(
            stdout=json.dumps(
                {
                    "services": {
                        "db": {
                            "image": "published/postgres",
                            "environment": {"POSTGRES_PASSWORD": "deployment-only"},
                            "healthcheck": {},
                            "networks": {"default": None},
                        },
                        "redis": {"image": "redis:7-alpine"},
                        "qdrant": {"image": "qdrant/qdrant:v1.19.0"},
                        "api": {"image": "published/app"},
                    }
                }
            )
        )
        config = infrastructure_configuration(
            {"POSTGRES_PASSWORD": "local$credential", "POSTGRES_PORT": "15432"}
        )
        self.assertEqual(set(config["services"]), {"db", "redis", "qdrant"})
        for service in ("redis", "qdrant"):
            self.assertEqual(config["services"][service]["image"], VENDOR_IMAGES[service])
        database = config["services"]["db"]
        self.assertEqual(
            database["environment"]["POSTGRES_PASSWORD"], "local$$credential"
        )
        self.assertEqual(database["ports"], ["127.0.0.1:15432:5432"])
        self.assertEqual(database["environment"]["TZ"], "Asia/Shanghai")
        self.assertEqual(database["container_name"], "nexaflow-db")
        self.assertNotIn("networks", database)
        self.assertNotIn("deployment-only", json.dumps(config))
        self.assertEqual(run_mock.call_args.args[0].count("-f"), 1)


class LocalImageBuildTests(unittest.TestCase):
    def build(self) -> LocalImageBuild:
        dockerfile = Path(__file__).parents[1] / "deploy" / "dockerfiles" / "postgres.Dockerfile"
        return LocalImageBuild(
            name="PostgreSQL",
            image="nexaflow/postgres:test",
            dockerfile=dockerfile,
            inputs=(dockerfile,),
        )

    @patch("scripts.dev.run")
    @patch("scripts.dev.docker_image_label")
    def test_reuses_image_when_inputs_match(self, image_label_mock, run_mock) -> None:
        build = self.build()
        image_label_mock.return_value = build_inputs_fingerprint(build.inputs)

        self.assertFalse(ensure_local_image(build))

        run_mock.assert_not_called()

    @patch("scripts.dev.run")
    @patch("scripts.dev.docker_image_label", return_value="stale")
    def test_rebuilds_image_when_inputs_change(self, _image_label_mock, run_mock) -> None:
        build = self.build()

        self.assertTrue(ensure_local_image(build))

        command = run_mock.call_args.args[0]
        self.assertEqual(command[:3], ["docker", "build", "-f"])
        self.assertIn(
            f"{BUILD_INPUTS_LABEL}={build_inputs_fingerprint(build.inputs)}",
            command,
        )

    @patch("scripts.dev.run")
    @patch("scripts.dev.docker_image_label")
    def test_force_rebuild_ignores_matching_fingerprint(
        self,
        image_label_mock,
        run_mock,
    ) -> None:
        build = self.build()
        image_label_mock.return_value = build_inputs_fingerprint(build.inputs)

        self.assertTrue(ensure_local_image(build, force=True))

        run_mock.assert_called_once()


if __name__ == "__main__":
    unittest.main()
