"""Job protocol regression tests. VM, cgroup and egress checks run separately."""

import base64
import json
import sys
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from unittest.mock import patch

from ..runtime import job
from ..runtime.self_check import check_execution


class JobTests(unittest.TestCase):
    def setUp(self):
        self.real_limits = job.limits
        # The deployed runner is Linux-only. macOS does not implement its AS
        # limit consistently; actual limits are checked in the execution image.
        self.limit_patch = (
            patch.object(job, "limits") if sys.platform == "darwin" else nullcontext()
        )
        self.limit_patch.__enter__()

    def tearDown(self):
        self.limit_patch.__exit__(None, None, None)

    def test_runtime_behaviors_and_fixed_renderers(self):
        check_execution()

    def test_nonzero_exit_and_large_stdin(self):
        failed = job.execute({"code": "raise ValueError('program failed')"})
        self.assertFalse(failed["ok"])
        self.assertIn("program failed", failed["stderr"])
        response = job.execute(
            {"code": "import sys; print(len(sys.stdin.read()))", "stdin": "x" * 200000}
        )
        self.assertEqual(response["stdout"].strip(), "200000")

    def test_package_script_and_binary_asset(self):
        with tempfile.TemporaryDirectory() as temporary:
            package = Path(temporary)
            (package / "main.py").write_text(
                "import os, sys, json\nfrom pathlib import Path\n"
                "from helper import VALUE\nassert VALUE == 3\n"
                "p = Path(os.environ['NEXAFLOW_SKILL_DIR'])\n"
                "assert (p / 'asset.bin').read_bytes() == bytes([0, 255])\n"
                "data = json.load(sys.stdin)\n"
                "Path(os.environ['NEXAFLOW_OUTPUT_PATH']).write_text(data['text'])\n"
                "print('completed')\n"
            )
            (package / "asset.bin").write_bytes(bytes([0, 255]))
            (package / "helper.py").write_text("VALUE = 3\n")
            with patch.object(job, "PACKAGE_DIR", package):
                result = job.execute(
                    {
                        "script": "main.py",
                        "files": {"main.py": "", "helper.py": "", "asset.bin": ""},
                        "stdin": '{"text":"version-pinned"}',
                        "artifact": {"filename": "result.txt", "format": "txt"},
                    }
                )
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["stdout"].strip(), "completed")
            self.assertEqual(
                base64.b64decode(result["artifact"]["content_base64"]),
                b"version-pinned",
            )

    def test_run_session_dependency_survives_separate_script_call(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            packages = root / "packages"
            package = packages / ("1" * 32)
            package.mkdir(parents=True)
            (package / "main.py").write_text(
                "import demo_dependency\nprint(demo_dependency.VALUE)\n"
            )
            session = root / "session"
            setup = {
                "shell": {
                    "manager": "python",
                    "command": (
                        'mkdir -p "$NEXAFLOW_PYTHON_PACKAGES" && '
                        "printf 'VALUE = 7\\n' > "
                        '"$NEXAFLOW_PYTHON_PACKAGES/demo_dependency.py"'
                    ),
                    "bootstrap_id": "a" * 64,
                },
                "skill_environment": "1" * 32,
                "files": {"main.py": ""},
            }
            with (
                patch.object(job, "PACKAGE_DIR", packages),
                patch.object(job, "SESSION_DIR", session, create=True),
            ):
                installed = job.execute(setup)
                result = job.execute(
                    {
                        "script": "main.py",
                        "skill_environment": "1" * 32,
                        "files": {"main.py": ""},
                    }
                )
                repeated = job.execute(setup)
            self.assertTrue(installed["ok"], installed)
            self.assertEqual(result["stdout"].strip(), "7")
            self.assertTrue(repeated["ok"], repeated)
            self.assertTrue(repeated.get("bootstrap_skipped"))

    def test_failed_dependency_install_does_not_pollute_session(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            packages = root / "packages"
            package = packages / ("2" * 32)
            package.mkdir(parents=True)
            (package / "main.py").write_text(
                "import demo_dependency\nprint(demo_dependency.VALUE)\n"
            )
            session = root / "session"
            request = {
                "shell": {
                    "manager": "python",
                    "command": (
                        "printf 'VALUE = 9\\n' > "
                        '"$NEXAFLOW_PYTHON_PACKAGES/demo_dependency.py"; exit 1'
                    ),
                    "bootstrap_id": "b" * 64,
                },
                "skill_environment": "2" * 32,
                "files": {"main.py": ""},
            }
            with (
                patch.object(job, "PACKAGE_DIR", packages),
                patch.object(job, "SESSION_DIR", session, create=True),
            ):
                failed = job.execute(request)
                result = job.execute(
                    {
                        "script": "main.py",
                        "skill_environment": "2" * 32,
                        "files": {"main.py": ""},
                    }
                )
            self.assertFalse(failed["ok"], failed)
            self.assertFalse(result["ok"], result)
            self.assertIn("demo_dependency", result["stderr"])

    def test_protocol_rejections(self):
        for request in (
            {"limits": {"timeout_ms": 0}},
            {"limits": {"timeout_ms": 120001}},
            {"mcp": {}, "limits": {"timeout_ms": 300001}},
            {"skill": "untrusted", "artifact": {"filename": "x", "format": "txt"}},
            {"skill": "documents", "artifact": {"filename": "x", "format": "pdf"}},
            {"skills": ["unknown"]},
            {"skills": "documents"},
            {"files": []},
            {"files": {str(n): "" for n in range(65)}},
            {"files": {"../escape.py": ""}},
            {"files": {"/absolute.py": ""}},
            {"files": {"a\\b.py": ""}},
            {"script": "other.py", "files": {"main.py": ""}},
            {"script": "shell.sh", "files": {"shell.sh": ""}},
        ):
            with self.subTest(request=request), self.assertRaises(ValueError):
                job.execute(request)
        for name in ("..", ".", "../unsafe.txt", "/unsafe.txt", "a\\b", "a\0b"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                job.execute({"artifact": {"filename": name, "format": "txt"}})

    def test_limits_configuration(self):
        self.assertTrue(job._use_address_space_limit({"code": "print(1)"}))
        self.assertFalse(
            job._use_address_space_limit(
                {"shell": {"manager": "node", "command": "npm install"}}
            )
        )
        self.assertFalse(job._use_address_space_limit({"script": "main.js"}))
        self.assertTrue(job._use_address_space_limit({"skill": "pptx"}))
        with patch.object(job.resource, "setrlimit") as apply_limit:
            self.real_limits(0.2)
            calls = {call.args[0]: call.args[1] for call in apply_limit.call_args_list}
            self.assertEqual(calls[job.resource.RLIMIT_CPU], (1, 2))
            self.assertEqual(calls[job.resource.RLIMIT_FSIZE], (job.MAX_FILE + 1,) * 2)
            self.assertEqual(calls[job.resource.RLIMIT_NPROC], (32, 32))
            self.assertEqual(calls[job.resource.RLIMIT_NOFILE], (64, 64))
            self.assertEqual(calls[job.resource.RLIMIT_CORE], (0, 0))
            apply_limit.reset_mock()
            self.real_limits(300, address_space=False)
            self.assertNotIn(
                job.resource.RLIMIT_AS,
                {call.args[0] for call in apply_limit.call_args_list},
            )

    def test_pptx_no_longer_accepts_fixed_renderer_jobs(self):
        with self.assertRaisesRegex(ValueError, "Invalid built-in Skill"):
            job.execute({
                "skill": "pptx", "stdin": "{}",
                "artifact": {"filename": "rejected.pptx", "format": "pptx"},
            })

    def test_readonly_guides_and_bounded_numeric_threads(self):
        result = job.execute({
            "skills": ["pptx", "skill-creator"],
            "code": (
                "import os; from pathlib import Path; "
                "assert os.environ['OPENBLAS_NUM_THREADS'] == '1'; "
                "assert os.environ['OMP_NUM_THREADS'] == '1'; "
                "assert os.environ['TZ'] == 'Asia/Shanghai'; "
                "assert (Path(os.environ['NEXAFLOW_SKILLS_DIR']) / 'pptx/SKILL.md').is_file(); "
                "print('guides available')"
            ),
        })
        self.assertTrue(result["ok"], result)
        self.assertIn("guides available", result["stdout"])

    def test_result_protocol_errors(self):
        with tempfile.TemporaryDirectory() as temporary:
            request = Path(temporary) / "request.json"
            response = Path("/tmp/nexaflow-response.json")
            # Never write the production response location from host tests.
            original_path = job.Path

            def path(value):
                return (
                    Path(temporary) / "response.json"
                    if str(value) == str(response)
                    else original_path(value)
                )

            with (
                patch.object(job, "Path", side_effect=path),
                patch.object(sys, "argv", ["job", str(request)]),
            ):
                for payload in (b"bad json", b"x" * (job.MAX_INPUT + 1)):
                    request.write_bytes(payload)
                    job.main()
                    result = json.loads((Path(temporary) / "response.json").read_text())
                    self.assertFalse(result["ok"])
                    self.assertLessEqual(len(result["error"]), 1000)

    def test_mcp_requests_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "Sandboxed MCP execution has been removed"):
            job.execute({"mcp": {"operation": "discover"}})

    def test_limits_tasks_dependency_locks_storage_and_rollback(self):
        from unittest.mock import MagicMock

        # limits() with explicit ProcessBudget tasks object
        tasks = MagicMock()
        with patch.object(job.resource, "setrlimit"):
            self.real_limits(1, tasks=tasks)
        tasks.apply_in_child.assert_called_once()

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            py_dir = root / "python"
            node_dir = root / "node"
            py_dir.mkdir()
            node_dir.mkdir()
            (py_dir / "mod.py").write_text("X = 1\n")
            (py_dir / "link.py").symlink_to("mod.py")
            dist = py_dir / "demo-1.0.0.dist-info"
            dist.mkdir()
            (dist / "METADATA").write_text("Name: Demo\nVersion: 1.0.0\n")
            lock, digest = job._environment_lock("python", py_dir, node_dir)
            self.assertEqual(lock["manager"], "python")
            self.assertEqual(lock["packages"], [{"name": "demo", "version": "1.0.0"}])
            self.assertEqual(len(digest), 64)

            # Node package-lock.json parsing with mixed entries
            (node_dir / "package-lock.json").write_text(
                json.dumps(
                    {
                        "packages": {
                            "": {"version": "0.0.0"},
                            "node_modules/not-dict": "ignored",
                            "node_modules/no-version": {"name": "skip"},
                            "node_modules/explicit": {
                                "name": "explicit-pkg",
                                "version": "2.0.0",
                                "integrity": "sha512-abc",
                            },
                            "node_modules/derived": {"version": "1.2.3"},
                        }
                    }
                )
            )
            node_lock, _ = job._environment_lock("node", py_dir, node_dir)
            self.assertEqual(
                node_lock["packages"],
                [
                    {"name": "derived", "version": "1.2.3"},
                    {
                        "name": "explicit-pkg",
                        "version": "2.0.0",
                        "integrity": "sha512-abc",
                    },
                ],
            )

            # Too many packages (> 256)
            (node_dir / "package-lock.json").write_text(
                json.dumps(
                    {
                        "packages": {
                            f"node_modules/p{i}": {"version": "1.0.0"}
                            for i in range(257)
                        }
                    }
                )
            )
            with self.assertRaisesRegex(ValueError, "too many packages"):
                job._environment_lock("node", py_dir, node_dir)

            # _require_bounded_dependency_storage skips symlinks/dirs and enforces limits
            job._require_bounded_dependency_storage(py_dir)
            with (
                patch.object(job, "MAX_DEPENDENCY_FILES", 1),
                self.assertRaisesRegex(ValueError, "storage limit"),
            ):
                job._require_bounded_dependency_storage(py_dir)

            # _directory_usage: symlink skip, OSError skip, byte/file limits
            usage_dir = root / "usage"
            usage_dir.mkdir()
            (usage_dir / "a.bin").write_bytes(b"12345")
            (usage_dir / "b.bin").write_bytes(b"67890")
            (usage_dir / "sym").symlink_to("a.bin")
            self.assertEqual(job._directory_usage(usage_dir), (10, 2))
            self.assertEqual(job._directory_usage(usage_dir, limit_bytes=4), (5, 1))
            self.assertEqual(job._directory_usage(usage_dir, limit_files=1), (10, 2))
            real_stat = Path.stat

            def flaky_stat(self_path, *args, **kwargs):
                if self_path.name == "b.bin":
                    raise OSError("vanished")
                return real_stat(self_path, *args, **kwargs)

            with patch.object(Path, "stat", flaky_stat):
                self.assertEqual(job._directory_usage(usage_dir), (5, 1))

            # _replace_dependency_directory rolls back target when staged rename fails
            staged = root / "staged"
            target = root / "target"
            staged.mkdir()
            target.mkdir()
            (target / "keep.txt").write_text("original")
            real_rename = Path.rename

            def failing_rename(self_path, dst):
                if self_path == staged:
                    raise OSError("rename failed")
                return real_rename(self_path, dst)

            with (
                patch.object(Path, "rename", failing_rename),
                self.assertRaises(OSError),
            ):
                job._replace_dependency_directory(staged, target)
            self.assertEqual((target / "keep.txt").read_text(), "original")

    def test_execute_dispatch_validation_node_js_and_runtime_limits(self):
        from unittest.mock import MagicMock

        # command.py delegation paths in execute()
        with patch("os.geteuid", return_value=1000):
            with self.assertRaises(RuntimeError):
                job.execute({"restore_files": {}})
            with self.assertRaisesRegex(ValueError, "Invalid project file restoration"):
                job.execute({"restore_project_files": {"role": "bad", "files": {}}})
            with self.assertRaises(RuntimeError):
                job.execute({"restore_project_files": {"role": "work", "files": {}}})
            with self.assertRaises(RuntimeError):
                job.execute({"command": {"command": "true"}})

        # Shell and skill_environment validation branches
        valid_env = "a" * 32
        valid_boot = "b" * 64
        for request in (
            {"skill_environment": "short"},
            {"shell": {"manager": "python", "command": "true", "bootstrap_id": valid_boot}},
            {"skill_environment": valid_env, "shell": "not-a-dict"},
            {
                "skill_environment": valid_env,
                "shell": {"manager": "ruby", "command": "true", "bootstrap_id": valid_boot},
            },
            {
                "skill_environment": valid_env,
                "shell": {"manager": "python", "command": "  ", "bootstrap_id": valid_boot},
            },
            {
                "skill_environment": valid_env,
                "shell": {"manager": "python", "command": "true", "bootstrap_id": "bad"},
            },
        ):
            with self.subTest(request=request), self.assertRaises(ValueError):
                job.execute(request)

        # Node shell bootstrap + rollback cleanup on storage error + JS script symlink path
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            packages = root / "packages"
            package = packages / ("3" * 32)
            package.mkdir(parents=True)
            (package / "main.js").write_text("console.log('ok');\n")
            session = root / "session"
            node_setup = {
                "shell": {
                    "manager": "node",
                    "command": 'mkdir -p "$NEXAFLOW_NODE_PREFIX/node_modules"',
                    "bootstrap_id": "c" * 64,
                },
                "skill_environment": "3" * 32,
                "files": {"main.js": ""},
            }
            with (
                patch.object(job, "PACKAGE_DIR", packages),
                patch.object(job, "SESSION_DIR", session),
            ):
                installed = job.execute(node_setup)
                self.assertTrue(installed["ok"], installed)
                self.assertEqual(installed["environment_lock"]["manager"], "node")

                # Rollback cleanup when post-shell commit raises
                failing_setup = {
                    **node_setup,
                    "shell": {**node_setup["shell"], "bootstrap_id": "d" * 64},
                }
                with (
                    patch.object(
                        job,
                        "_replace_dependency_directory",
                        side_effect=RuntimeError("boom"),
                    ),
                    self.assertRaisesRegex(RuntimeError, "boom"),
                ):
                    job.execute(failing_setup)
                staging = session / ("3" * 32) / f".node.{'d' * 64}.staging"
                self.assertFalse(staging.exists())

                # JS script branch links node_modules and dispatches node binary
                fake_proc = MagicMock(pid=99999, returncode=0)
                fake_proc.poll.return_value = 0
                with (
                    patch.object(job.subprocess, "Popen", return_value=fake_proc) as popen,
                    patch.object(job.os, "killpg", side_effect=ProcessLookupError),
                ):
                    res = job.execute(
                        {
                            "script": "main.js",
                            "skill_environment": "3" * 32,
                            "files": {"main.js": ""},
                        }
                    )
                self.assertTrue(res["ok"])
                self.assertEqual(popen.call_args.args[0][0], "/usr/local/bin/node")

        # ProcessBudget exceeded during execute()
        with (
            patch.object(job.ProcessBudget, "exceeded", return_value=True),
            self.assertRaisesRegex(ValueError, "process and thread budget"),
        ):
            job.execute({"code": "import time; time.sleep(0.5)"})

        # Output exceeds 128 KiB during poll loop
        with self.assertRaisesRegex(ValueError, "output exceeds 128 KiB"):
            job.execute(
                {
                    "code": (
                        "import sys, time; "
                        "sys.stdout.write('x' * 200000); sys.stdout.flush(); "
                        "time.sleep(0.2)"
                    )
                }
            )

        # Storage exceeds limit during poll loop
        with (
            patch.object(job, "STORAGE_CHECK_SECONDS", 0.0),
            patch.object(job, "MAX_JOB_FILES", 1),
            self.assertRaisesRegex(ValueError, "storage exceeds its limit"),
        ):
            job.execute(
                {
                    "code": (
                        "import time; from pathlib import Path; "
                        "Path('extra1').write_text('a'); Path('extra2').write_text('b'); "
                        "time.sleep(0.2)"
                    )
                }
            )

        # Empty artifact rejected, and failed inspection returns ok=False
        with self.assertRaisesRegex(ValueError, "between 1 byte and 5 MiB"):
            job.execute(
                {
                    "code": "import os; from pathlib import Path; Path(os.environ['NEXAFLOW_OUTPUT_PATH']).write_bytes(b'')",
                    "artifact": {"filename": "empty.txt", "format": "txt"},
                }
            )
        failed = job.execute(
            {
                "code": "import os; from pathlib import Path; Path(os.environ['NEXAFLOW_OUTPUT_PATH']).write_bytes(b'%PDF-1.7 broken')",
                "artifact": {"filename": "broken.pdf", "format": "pdf"},
            }
        )
        self.assertFalse(failed["ok"])
        self.assertIn("File inspection failed", failed["stderr"])


if __name__ == "__main__":
    unittest.main()
