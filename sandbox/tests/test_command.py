"""Host-safe command tests; Linux UID escape checks also run in the image."""

import base64
import sys
import tempfile
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import Mock, patch
from uuid import uuid4

from ..runtime import artifact_check, command


class CommandLimitTests(unittest.TestCase):
    def test_shell_file_descriptor_limits(self):
        with patch.object(command.resource, "setrlimit") as limit, patch.object(command, "os"):
            command._child_limits(5, Mock())
        limit.assert_any_call(command.resource.RLIMIT_NOFILE, (128, 128))

    def test_kill_user_processes_and_stop_stale(self):
        with tempfile.TemporaryDirectory() as tmp:
            proc = Path(tmp) / "proc"
            proc.mkdir()
            (proc / "self").mkdir()
            # Zombie matching UID -> ignored
            (proc / "100").mkdir()
            (proc / "100/status").write_text(f"Uid:\t{command.UID}\t0\nState:\tZ (zombie)\n")
            # Different UID -> ignored
            (proc / "101").mkdir()
            (proc / "101/status").write_text("Uid:\t0\t0\nState:\tS (sleeping)\n")
            # Active matching UID -> killed
            (proc / "102").mkdir()
            (proc / "102/status").write_text(f"Uid:\t{command.UID}\t0\nState:\tS (sleeping)\n")
            # Missing status file -> FileNotFoundError ignored
            (proc / "103").mkdir()

            killed = []

            def fake_kill(pid, sig):
                killed.append((pid, sig))
                status = proc / str(pid) / "status"
                if status.exists():
                    status.unlink()

            real_path = Path

            def fake_path(arg, *rest):
                return proc if arg == "/proc" and not rest else real_path(arg, *rest)

            with (
                patch.object(command, "Path", side_effect=fake_path),
                patch.object(command.os, "kill", side_effect=fake_kill),
                patch.object(command.time, "sleep"),
            ):
                command.kill_user_processes()
            self.assertEqual(killed, [(102, command.signal.SIGKILL)])

            # Persistent process raises RuntimeError after 5 sweeps
            (proc / "200").mkdir()
            (proc / "200/status").write_text(f"Uid:\t{command.UID}\t0\nState:\tR (running)\n")
            with (
                patch.object(command, "Path", side_effect=fake_path),
                patch.object(command.os, "kill"),
                patch.object(command.time, "sleep"),
                self.assertRaisesRegex(RuntimeError, "could not be stopped"),
            ):
                command.kill_user_processes()

            # stop_stale() requires root and kills stale /opt/nexaflow/job.py processes
            with (
                patch.object(command.os, "geteuid", return_value=1000),
                self.assertRaisesRegex(RuntimeError, "requires root"),
            ):
                command.stop_stale()

            (proc / "300").mkdir()
            (proc / "300/cmdline").write_bytes(b"python\x00/opt/nexaflow/job.py\x00")
            (proc / "301").mkdir()  # missing cmdline -> FileNotFoundError ignored
            (proc / str(command.os.getpid())).mkdir(exist_ok=True)
            stale_killed = []
            with (
                patch.object(command.os, "geteuid", return_value=0),
                patch.object(command, "Path", side_effect=fake_path),
                patch.object(
                    command.os, "kill", side_effect=lambda p, s: stale_killed.append((p, s))
                ),
                patch.object(command, "kill_user_processes") as sweep,
            ):
                command.stop_stale()
            self.assertEqual(stale_killed, [(300, command.signal.SIGKILL)])
            sweep.assert_called_once()


class CommandTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.workspace = root / "workspace"
        for name, value in (("WORKSPACE", self.workspace), ("EXPORTS", root / "exports"), ("SESSION", root / "session")):
            self.stack.enter_context(patch.object(command, name, value))
        self.stack.enter_context(patch.object(command, "_child_limits"))
        self.stack.enter_context(patch.object(artifact_check, "_limits"))
        self.stack.enter_context(patch.object(command, "kill_user_processes"))
        self.stack.enter_context(patch.object(command.os, "geteuid", return_value=0))
        self.stack.enter_context(patch.object(command.os, "chown"))
        self.stack.enter_context(patch.object(command.os, "fchown"))
        # The real export owner is checked in the Linux guest. Local tests
        # keep all files owned by the invoking developer.
        self.real_lstat = Path.lstat
        def lstat(path):
            info = self.real_lstat(path)
            if path == command.EXPORTS:
                values = list(info)
                values[4] = 0
                return command.os.stat_result(values)
            return info
        self.stack.enter_context(patch.object(Path, "lstat", lstat))

    def tearDown(self):
        self.stack.close()

    def run_command(self, text, timeout=2):
        return command.execute({"command": text, "timeout_seconds": timeout}, python_binary=sys.executable)

    def test_commands_use_china_standard_time(self):
        result = self.run_command("date +%z")
        self.assertEqual(result["exit_code"], 0)
        self.assertEqual(result["stdout"].strip(), "+0800")

    def test_nonzero_and_timeout_are_results(self):
        result = self.run_command("printf 'failed'; exit 7")
        self.assertTrue(result["ok"])
        self.assertEqual(result["exit_code"], 7)
        self.assertEqual(result["stdout"], "failed")
        result = self.run_command("sleep 3", timeout=1)
        self.assertTrue(result["ok"])
        self.assertEqual(result["exit_code"], 124)
        self.assertTrue(result["timed_out"])

    def test_bounded_logs_keep_beginning_and_end(self):
        result = self.run_command("printf BEGIN; head -c 100000 /dev/zero | tr '\\0' x; printf END")
        self.assertTrue(result["truncated"])
        self.assertLessEqual(len((result["stdout"] + result["stderr"]).encode()), command.MAX_LOG)
        self.assertTrue(result["stdout"].startswith("BEGIN"))
        self.assertTrue(result["stdout"].endswith("END"))
        log = command.BoundedLog(128)
        log.append(b"\xff" * 1000)
        self.assertLessEqual(len(log.text().encode()), 128)

    def test_log_updates_are_bounded_and_opt_in(self):
        with patch("builtins.print") as output:
            self.run_command("echo ordinary")
            output.assert_not_called()
            result = command.execute(
                {"command": "printf 'test log'; sleep 0.1", "stream": True},
                python_binary=sys.executable,
            )
            self.assertEqual(result["stdout"], "test log")
            output.assert_called_once_with("LOG dGVzdCBsb2c=", flush=True)

    def test_persistent_workspace_and_changed_artifacts(self):
        first = self.run_command("echo saved > state; echo first > outputs/result.txt")
        self.assertEqual(len(first["artifacts"]), 1)
        self.assertEqual(Path(first["artifacts"][0]["path"]).read_text(), "first\n")
        second = self.run_command("cat state")
        self.assertEqual(second["stdout"], "saved\n")
        self.assertEqual(second["artifacts"], [])
        third = self.run_command("echo changed > outputs/result.txt; ln -s /etc/passwd outputs/link; ln outputs/result.txt outputs/hardlink")
        self.assertEqual(third["artifacts"], [])

    def test_invalid_file_is_omitted_and_can_be_repaired(self):
        first = self.run_command("printf '%%PDF-1.7 broken' > outputs/report.pdf; echo ready > outputs/valid.txt")
        self.assertEqual([item["filename"] for item in first["artifacts"]], ["valid.txt"])
        self.assertTrue(any("report.pdf" in warning for warning in first["warnings"]))
        self.assertEqual(first["artifacts"][0]["inspection"]["status"], "passed")
        fixed = self.run_command("rm outputs/report.pdf; echo corrected > outputs/report.txt")
        self.assertEqual([item["filename"] for item in fixed["artifacts"]], ["report.txt"])

    def test_restore_then_edit_a_file_in_a_new_workspace(self):
        first = self.run_command("printf '<h1>old</h1>' > outputs/page.html")
        saved = Path(first["artifacts"][0]["path"]).read_bytes()
        with patch.object(command, "WORKSPACE", self.workspace.parent / "next-run"):
            command.restore_files({"page.html": base64.b64encode(saved).decode()})
            unchanged = self.run_command("cat outputs/page.html")
            self.assertEqual(unchanged["stdout"], "<h1>old</h1>")
            self.assertEqual(unchanged["artifacts"], [])
            changed = self.run_command(
                "python3 -c \"from pathlib import Path; p=Path('outputs/page.html'); "
                "p.write_text(p.read_text().replace('old','new'))\""
            )
            command.restore_files({"page.html": base64.b64encode(saved).decode()})
            self.assertEqual(
                (command.WORKSPACE / "outputs/page.html").read_text(), "<h1>new</h1>"
            )
            self.assertEqual(Path(changed["artifacts"][0]["path"]).read_bytes(), b"<h1>new</h1>")
        self.assertEqual(Path(first["artifacts"][0]["path"]).read_bytes(), saved)

    def test_restore_preserves_nested_paths_and_rejects_unsafe_paths(self):
        encoded = base64.b64encode(b"saved").decode()
        command.restore_files({"nested/page.html": encoded})
        self.assertEqual((self.workspace / "outputs/nested/page.html").read_bytes(), b"saved")
        for path in ("/absolute", "../escape", "nested/../escape", "a//b", "./page", "a\\b"):
            with self.assertRaises(ValueError):
                command.restore_files({path: encoded})
        outside = self.workspace.parent / "outside"
        outside.mkdir()
        (self.workspace / "outputs/link").symlink_to(outside, target_is_directory=True)
        with self.assertRaises(OSError):
            command.restore_files({"link/page.html": encoded})
        self.assertFalse((outside / "page.html").exists())

    def test_project_snapshot_retries_edits_and_tracks_rename_delete(self):
        command.restore_files({"script.py": base64.b64encode(b"print(1)").decode()}, project_role="work")
        def run(text):
            return command.execute({"command": text, "timeout_seconds": 2, "project": True}, python_binary=sys.executable)
        first = run("printf 'print(2)' > project/script.py; mkdir -p project/node_modules; echo skip > project/node_modules/cache")
        self.assertTrue(first["project_snapshot"])
        self.assertEqual([item["relative_path"] for item in first["project_changes"]], ["script.py"])
        retry = run(":")
        self.assertEqual(first["project_changes"][0]["sha256"], retry["project_changes"][0]["sha256"])
        renamed = run("mv project/script.py project/main.py")
        self.assertEqual([item["relative_path"] for item in renamed["project_changes"]], ["main.py"])
        deleted = run("rm project/main.py")
        self.assertTrue(deleted["project_snapshot"])
        self.assertEqual(deleted["project_changes"], [])
        linked = run("ln -s /etc/passwd project/secret.txt")
        self.assertFalse(linked["project_snapshot"])
        self.assertIn("links", linked["project_error"])

    def test_project_source_restore_is_separate_and_frozen(self):
        with patch.object(command, "PROJECT_SOURCE_BASE", self.workspace.parent):
            encoded = base64.b64encode(b"source").decode()
            command.restore_files({"data.csv": encoded}, project_role="source")
            source = self.workspace.parent / "project/sources/data.csv"
            self.assertEqual(source.read_bytes(), b"source")
            self.assertEqual(source.stat().st_mode & 0o777, 0o444)
            self.assertFalse((self.workspace / "project/data.csv").exists())
            command.restore_files({"data.csv": encoded}, project_role="source")
            with self.assertRaisesRegex(ValueError, "frozen"):
                command.restore_files({"data.csv": base64.b64encode(b"different").decode()}, project_role="source")

    def test_project_preserves_empty_files(self):
        command.restore_files({"pkg/__init__.py": ""}, project_role="work")
        self.assertEqual((self.workspace / "project/pkg/__init__.py").read_bytes(), b"")
        snapshot = command.execute({"command": ":", "timeout_seconds": 2, "project": True}, python_binary=sys.executable)
        self.assertTrue(snapshot["project_snapshot"])
        self.assertEqual(snapshot["project_changes"][0]["relative_path"], "pkg/__init__.py")
        self.assertEqual(snapshot["project_changes"][0]["size_bytes"], 0)
        with self.assertRaises(ValueError):
            command.restore_files({"empty-output.txt": ""})

    def test_export_limits_and_input_validation(self):
        result = self.run_command("for n in {1..10}; do echo file > outputs/$n.txt; done")
        self.assertEqual(len(result["artifacts"]), 8)
        self.assertEqual(len(result["warnings"]), 2)
        for payload in ({"command": ""}, {"command": "true", "timeout_seconds": True}, {"command": "true", "timeout_seconds": 301}):
            with self.assertRaises(ValueError):
                command.execute(payload, python_binary=sys.executable)

    def test_workspace_quota_stops_a_growing_command(self):
        """A command that keeps growing the workspace is stopped."""
        with patch.object(command, "MAX_WORKSPACE_BYTES", 256 * 1024):
            result = self.run_command(
                "for n in {1..200}; do head -c 65536 /dev/zero > blob$n; sleep 0.02; done",
                timeout=20,
            )
        self.assertTrue(result["quota_exceeded"])
        self.assertEqual(result["exit_code"], 125)
        self.assertTrue(
            any("size limit" in warning for warning in result["warnings"]),
            result["warnings"],
        )

    def test_workspace_quota_allows_cleanup(self):
        """A shrinking workspace is cleanup and must stay possible."""
        with patch.object(command, "MAX_WORKSPACE_BYTES", 64 * 1024):
            self.run_command("head -c 200000 /dev/zero > blob", timeout=20)
            result = self.run_command("rm -f blob; echo cleaned", timeout=20)
        self.assertFalse(result["quota_exceeded"])
        self.assertEqual(result["stdout"].strip(), "cleaned")

    def test_workspace_quota_allows_gradual_cleanup_above_limit(self):
        self.workspace.mkdir()
        for index in range(4):
            (self.workspace / f"blob{index}").write_bytes(b"x" * 65536)
        with patch.object(command, "MAX_WORKSPACE_BYTES", 32768):
            result = self.run_command("rm blob0; sleep 0.6; rm blob1 blob2 blob3")
        self.assertEqual(result["exit_code"], 0)
        self.assertFalse(result["quota_exceeded"])
        self.assertEqual(list(self.workspace.glob("blob*")), [])

    def test_export_directories_are_pruned(self):
        """Old export directories are reclaimed instead of accumulating."""
        command.EXPORTS.mkdir(mode=0o700, exist_ok=True)
        for _ in range(command.KEPT_EXPORT_DIRECTORIES + 3):
            destination = command.EXPORTS / uuid4().hex
            destination.mkdir(mode=0o700)
            (destination / "0").write_bytes(b"x")
        self.run_command("true")
        remaining = [
            child
            for child in command.EXPORTS.iterdir()
            if child.is_dir() and not child.is_symlink()
        ]
        self.assertLessEqual(len(remaining), command.KEPT_EXPORT_DIRECTORIES)

    def test_snapshot_usage_prune_restore_and_execute_edge_branches(self):
        # _snapshot on missing dir / symlink and excluded file
        self.assertEqual(command._snapshot(self.workspace / "missing"), {})
        sample = self.workspace / "sample"
        sample.mkdir(parents=True)
        (sample / "keep.txt").write_bytes(b"1")
        (sample / "skip.txt").write_bytes(b"2")
        self.assertEqual(
            set(command._snapshot(sample, excluded=frozenset({"skip.txt"}))),
            {"keep.txt"},
        )

        # _workspace_usage ignores symlinks and OSError on lstat
        (sample / "sym").symlink_to(sample / "keep.txt")
        real_lstat = command.Path.lstat

        def flaky_lstat(self_path):
            if self_path.name == "skip.txt":
                raise OSError("vanished")
            return real_lstat(self_path)

        with patch.object(command.Path, "lstat", flaky_lstat):
            total, count = command._workspace_usage()
        self.assertEqual((total, count), (1, 1))

        # _prune_exports skips non-dir files, symlinks, and stat OSError
        command.EXPORTS.mkdir(mode=0o700, exist_ok=True)
        (command.EXPORTS / "plain.txt").write_bytes(b"x")
        bad_dir = command.EXPORTS / "vanishing"
        bad_dir.mkdir(mode=0o700)
        real_stat = Path.stat

        def flaky_stat(self_path, *args, **kwargs):
            if self_path == bad_dir:
                raise OSError("gone")
            return real_stat(self_path, *args, **kwargs)

        with patch.object(Path, "stat", flaky_stat):
            command._prune_exports()

        # restore_files validations
        with (
            patch.object(command.os, "geteuid", return_value=1000),
            self.assertRaisesRegex(RuntimeError, "trusted supervisor"),
        ):
            command.restore_files({})
        with self.assertRaisesRegex(ValueError, "Invalid project file role"):
            command.restore_files({}, project_role="invalid")
        with self.assertRaisesRegex(ValueError, "Invalid conversation files"):
            command.restore_files([])
        with (
            patch.object(command, "MAX_FILE", 8),
            self.assertRaisesRegex(ValueError, "transfer exceeds 5 MiB"),
        ):
            command.restore_files(
                {
                    "a.txt": base64.b64encode(b"12345").decode(),
                    "b.txt": base64.b64encode(b"67890").decode(),
                }
            )
        with (
            patch.object(command, "MAX_WORKSPACE_BYTES", 2),
            self.assertRaisesRegex(ValueError, "workspace size limit"),
        ):
            command.restore_files({"a.txt": base64.b64encode(b"12345").decode()})

        # restore_files rejects symlink workspace and existing symlink file
        sym_ws = self.workspace.parent / "sym_ws"
        sym_ws.symlink_to(self.workspace)
        with (
            patch.object(command, "WORKSPACE", sym_ws),
            self.assertRaisesRegex(ValueError, "Invalid workspace directory"),
        ):
            command.restore_files({"a.txt": base64.b64encode(b"x").decode()})

        (self.workspace / "outputs").mkdir(exist_ok=True)
        (self.workspace / "outputs/existing_link.txt").symlink_to(sample / "keep.txt")
        with self.assertRaisesRegex(ValueError, "Invalid existing conversation file"):
            command.restore_files({"existing_link.txt": base64.b64encode(b"x").decode()})

        # execute() root check, symlink workspace, bad export mode, symlink project dir
        with (
            patch.object(command.os, "geteuid", return_value=1000),
            self.assertRaisesRegex(RuntimeError, "requires root"),
        ):
            self.run_command("true")
        with (
            patch.object(command, "WORKSPACE", sym_ws),
            self.assertRaisesRegex(ValueError, "Invalid workspace directory"),
        ):
            self.run_command("true")
        command.EXPORTS.chmod(0o755)
        try:
            with self.assertRaisesRegex(ValueError, "Invalid export directory"):
                self.run_command("true")
        finally:
            command.EXPORTS.chmod(0o700)

        (self.workspace / "project").symlink_to(sample)
        with self.assertRaisesRegex(ValueError, "Invalid project directory"):
            command.execute(
                {"command": "true", "timeout_seconds": 2, "project": True},
                python_binary=sys.executable,
            )
        (self.workspace / "project").unlink()

        # ProcessBudget exceeded branch in execute()
        with patch.object(command.ProcessBudget, "exceeded", return_value=True):
            res = self.run_command("sleep 0.5")
        self.assertTrue(res["quota_exceeded"])
        self.assertEqual(res["exit_code"], 125)
        self.assertTrue(
            any("process and thread budget" in w for w in res["warnings"]),
            res["warnings"],
        )

        # Inspection deadline exceeded branch in execute()
        real_monotonic = command.time.monotonic
        offset = [0.0]

        def slow_inspect(name, content, **_kwargs):
            offset[0] = 20.0
            return {
                "schema_version": 1,
                "validator": "test",
                "status": "passed",
                "format": "txt",
                "sha256": "0" * 64,
                "checks": ["size"],
                "details": {},
                "warnings": [],
            }

        with (
            patch.object(
                command.time, "monotonic", side_effect=lambda: real_monotonic() + offset[0]
            ),
            patch.object(command, "inspect_artifact", side_effect=slow_inspect),
        ):
            res = self.run_command("echo 1 > outputs/a.txt; echo 2 > outputs/b.txt")
        self.assertTrue(
            any("budget exceeded" in w for w in res["warnings"]),
            res["warnings"],
        )

        # Project mode error paths: auto-create project dir, removed project dir, too many files, oversized file, ignored .git file
        auto_res = command.execute(
            {"command": "touch project/.git; printf ok > project/a.txt", "timeout_seconds": 2, "project": True},
            python_binary=sys.executable,
        )
        self.assertTrue(auto_res["project_snapshot"])
        self.assertEqual([c["relative_path"] for c in auto_res["project_changes"]], ["a.txt"])

        removed = command.execute(
            {"command": "rm -rf project", "timeout_seconds": 2, "project": True},
            python_binary=sys.executable,
        )
        self.assertFalse(removed["project_snapshot"])
        self.assertIn("removed or replaced", removed["project_error"])

        with patch.object(command, "MAX_PROJECT_FILES", 1):
            too_many = command.execute(
                {"command": "echo 1 > project/a.txt; echo 2 > project/b.txt", "timeout_seconds": 2, "project": True},
                python_binary=sys.executable,
            )
        self.assertFalse(too_many["project_snapshot"])
        self.assertIn("64 files", too_many["project_error"])

        with patch.object(command, "MAX_FILE", 4):
            oversized = command.execute(
                {"command": "rm -f project/b.txt; printf '12345678' > project/a.txt", "timeout_seconds": 2, "project": True},
                python_binary=sys.executable,
            )
        self.assertFalse(oversized["project_snapshot"])
        self.assertIn("5 MiB", oversized["project_error"])
