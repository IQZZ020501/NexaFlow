"""Job protocol regression tests. VM, cgroup and egress checks run separately."""

import asyncio
import base64
import json
import sys
import tempfile
import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from . import job, mcp_bridge
from .artifact_tests import ArtifactQualityTests  # noqa: F401
from .command_tests import CommandTests  # noqa: F401
from .documents_tests import DocumentInspectionTests  # noqa: F401
from .pptx_tests import PptxAuthoringTests  # noqa: F401
from .self_check import check_execution
from .skill_guide_tests import SkillGuideTests  # noqa: F401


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

    def test_mcp_health_checks_modern_child_and_propagates_timeout(self):
        tool_client = SimpleNamespace(list_tools=AsyncMock(), call_tool=AsyncMock())

        async def verify():
            tool_client.list_tools.reset_mock()
            tool_client.call_tool.reset_mock()
            with (
                patch.object(mcp_bridge, "Client") as client,
                patch.object(mcp_bridge, "Server") as server,
                patch.object(mcp_bridge.uvicorn, "Server") as uvicorn_server,
            ):
                client.return_value.__aenter__.return_value = tool_client
                uvicorn_server.return_value.serve = AsyncMock()
                await mcp_bridge.serve({
                    "config": {"command": "fixture"},
                    "token": "local-fixture-token-for-mcp-bridge",
                    "timeout_seconds": 4.5,
                })
                self.assertEqual(client.call_args.kwargs["read_timeout_seconds"], 4.5)
                route = server.return_value.streamable_http_app.call_args.kwargs[
                    "custom_starlette_routes"
                ][0]
                self.assertEqual((await route.endpoint(None)).status_code, 200)
                tool_client.list_tools.assert_awaited_once_with(cache_mode="reload")
                tool_client.list_tools.side_effect = RuntimeError("child exited")
                self.assertEqual((await route.endpoint(None)).status_code, 503)

                call_tool = server.call_args.kwargs["on_call_tool"]
                await call_tool(None, SimpleNamespace(name="echo", arguments={}, meta=None))
                tool_client.call_tool.assert_awaited_once_with(
                    "echo", {}, meta=None, read_timeout_seconds=4.5
                )

        asyncio.run(verify())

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
        self.assertFalse(job._use_address_space_limit({"mcp": {}}))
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

    def test_mcp_pagination_and_typed_call(self):
        async def cases():
            tool = SimpleNamespace(model_dump=lambda **kwargs: {"name": "echo"})
            fake = AsyncMock()
            fake.__aenter__.return_value = fake
            fake.list_tools.side_effect = [
                SimpleNamespace(tools=[tool], next_cursor="page-2"),
                SimpleNamespace(tools=[tool], next_cursor=None),
            ]
            request = {
                "operation": "discover",
                "config": {"command": "server"},
                "timeout": 300,
            }
            with (
                patch("mcp.Client", return_value=fake),
                patch("mcp.client.stdio.stdio_client") as transport,
            ):
                result = await job.mcp_request(request)
                self.assertEqual(transport.call_args.args[0].env["TZ"], "Asia/Shanghai")
                self.assertEqual(len(result["tools"]), 2)
                fake.list_tools.assert_any_await(cursor="page-2", cache_mode="reload")
                fake.list_tools.side_effect = None
                fake.list_tools.return_value = SimpleNamespace(
                    tools=[tool], next_cursor="repeat"
                )
                with self.assertRaisesRegex(ValueError, "pages"):
                    await job.mcp_request(request)
                fake.list_tools.return_value = SimpleNamespace(
                    tools=[tool] * 65, next_cursor=None
                )
                with self.assertRaisesRegex(ValueError, "too many tools"):
                    await job.mcp_request(request)
                payload = {
                    "content": [{"type": "text", "text": "ok"}],
                    "structuredContent": {"x": 1},
                    "_meta": {"trace": "t"},
                }
                fake.call_tool.return_value = SimpleNamespace(
                    model_dump=lambda **kwargs: payload
                )
                result = await job.mcp_request(
                    {
                        **request,
                        "operation": "call",
                        "name": "echo",
                        "arguments": {},
                        "meta": {"key": "k"},
                    }
                )
                self.assertEqual(result, payload)
                fake.call_tool.assert_awaited_once_with("echo", {}, meta={"key": "k"})

        asyncio.run(cases())


if __name__ == "__main__":
    unittest.main()
