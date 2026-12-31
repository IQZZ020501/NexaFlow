"""Isolated integration guests and private login delivery without network calls."""

import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from app.adapters.execution.transport import run_request
from app.adapters.integrations import cli
from app.ports.execution import (
    ExecutionBusy,
    ExecutionError,
    ExecutionNotStarted,
    ExecutionOutcomeUnknown,
    ExecutionScope,
    execution_scope,
)
from app.ports.integrations import (
    CLI_VERSIONS,
    IntegrationProviderError,
    install_progress,
)
from app.ports.tools import ToolAdapterBusy


class CliAdapterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.settings = SimpleNamespace(execution_enabled=True)
        self.parent_scope = ExecutionScope(
            "workspace", "invocation", "run", "worker", on_log=AsyncMock()
        )
        self.addCleanup(execution_scope.reset, execution_scope.set(self.parent_scope))
        self.calls = []
        self.check_connection = AsyncMock()
        self.deliveries = []
        self.reply = {"ok": True, "payload": {"result": 1}, "profile": "updated"}

        async def execute(request, *, timeout_seconds, max_output_bytes):
            self.assertEqual(set(request), {"integration_cli", "limits"})
            self.assertEqual(
                request["limits"], {"timeout_ms": int(timeout_seconds * 1000)}
            )
            self.assertEqual(max_output_bytes, 3 * 1024 * 1024)
            self.calls.append(
                (execution_scope.get(), request["integration_cli"], timeout_seconds)
            )
            job = request["integration_cli"]
            self.assertNotIn("credentials", job)
            if job["action"] == "invoke":
                deliver = execution_scope.get().deliver_cli_credentials
                with self.assertRaises(ExecutionNotStarted):
                    await deliver(job)
                staged = {**job, "digest": "a" * 64}
                with self.assertRaises(ExecutionNotStarted):
                    await deliver({**staged, "argv": ["other"]})
                self.deliveries.append(await deliver(staged))
                with self.assertRaises(ExecutionNotStarted):
                    await deliver(staged)
            if isinstance(self.reply, Exception):
                raise self.reply
            return self.reply

        platform = SimpleNamespace(execute=execute)
        self.enterContext(
            patch.object(cli, "build_execution_platform", return_value=platform)
        )

    async def invoke(
        self,
        provider="dida",
        operation="list_projects",
        arguments=None,
        *,
        write=False,
        timeout: float = 15,
    ):
        self.credentials = {
            "brand": "lark",
            "client_id": "client",
            "access_token": "access",
            "refresh_token": "private",
            "client_secret": "private",
            "profile": "original",
        }
        return await cli.invoke(
            provider,
            operation,
            arguments or {},
            self.credentials,
            "request",
            self.settings,
            timeout,
            write,
            check_connection=self.check_connection,
        )

    async def test_install_and_invoke_use_distinct_scopes_and_egress(self):
        for provider, operation, args, keys, install_domains, invoke_domains in (
            (
                "dida",
                "list_projects",
                {},
                {"access_token"},
                ["registry.npmjs.org"],
                ["api.dida365.com"],
            ),
            (
                "github",
                "list_repos",
                {},
                {"access_token"},
                ["github.com", "release-assets.githubusercontent.com"],
                ["api.github.com"],
            ),
            (
                "notion",
                "search",
                {"query": "roadmap"},
                {"access_token"},
                ["registry.npmjs.org"],
                ["api.notion.com"],
            ),
            (
                "tencent_meeting",
                "list_meetings",
                {},
                {"profile"},
                ["registry.npmjs.org"],
                ["work.medialab.qq.com", "api.meeting.qq.com"],
            ),
            (
                "feishu",
                "read_api",
                {
                    "operation": "calendar.events.get",
                    "params": {"calendar_id": "calendar", "event_id": "event"},
                },
                {"brand", "client_id", "access_token"},
                ["github.com", "release-assets.githubusercontent.com"],
                ["open.larksuite.com"],
            ),
        ):
            with self.subTest(provider=provider):
                await cli.install(provider, "workspace", self.settings)
                result = await self.invoke(provider, operation, args, timeout=120)
                self.assertEqual(result, {"result": 1})
                (install, package, _), (invoke, job, timeout) = self.calls[-2:]
                self.assertEqual(
                    package,
                    {
                        "provider": provider,
                        "action": "install",
                        "version": CLI_VERSIONS[provider],
                    },
                )
                self.assertEqual(cli.network_domains(package), install_domains)
                self.assertEqual(cli.network_domains(job), invoke_domains)
                self.assertEqual(job["action"], "invoke")
                self.assertEqual(set(self.deliveries[-1]), keys)
                self.assertNotIn("access_token", repr(invoke))
                self.assertNotIn("access_token", repr(job))
                self.assertNotIn("private", str(job))
                self.assertNotIn("access", job["argv"])
                self.assertEqual(timeout, 90)
                self.assertNotEqual(install.invocation_id, invoke.invocation_id)
                self.assertIsNot(install.attempt, self.parent_scope.attempt)
                self.assertIs(invoke.attempt, self.parent_scope.attempt)
                self.assertEqual(invoke.invocation_id, self.parent_scope.invocation_id)
                for scope in (install, invoke):
                    self.assertEqual(scope.workspace_id, self.parent_scope.workspace_id)
                    self.assertIsNone(scope.run_id)
                    self.assertIsNone(scope.worker_task_id)
                    self.assertIsNone(scope.on_log)
                self.assertIs(execution_scope.get(), self.parent_scope)
                if provider == "tencent_meeting":
                    self.assertEqual(self.credentials["profile"], "updated")
                if provider == "feishu":
                    job["brand"] = "feishu"
                    self.assertEqual(cli.network_domains(job), ["open.feishu.cn"])

    async def test_revoked_connection_stops_credential_delivery(self):
        self.check_connection.side_effect = IntegrationProviderError("Revoked")
        with self.assertRaisesRegex(IntegrationProviderError, "Revoked"):
            await self.invoke()
        self.assertFalse(self.deliveries)
        self.assertIs(execution_scope.get(), self.parent_scope)

    async def test_local_discovery_and_rejected_requests_do_not_launch_guests(self):
        self.assertIn("operations", await self.invoke("feishu", "list_operations"))
        with self.assertRaisesRegex(IntegrationProviderError, "timed out"):
            await self.invoke(timeout=0.5)
        with self.assertRaises(IntegrationProviderError):
            await self.invoke("unknown")
        self.addCleanup(execution_scope.reset, execution_scope.set(None))
        with self.assertRaises(IntegrationProviderError):
            await self.invoke()
        self.settings.execution_enabled = False
        with self.assertRaisesRegex(IntegrationProviderError, "OpenSandbox"):
            await cli.install("dida", "workspace", self.settings)
        for provider, action, version in (
            ("dida", "login", CLI_VERSIONS["dida"]),
            ("dida", "install", "latest"),
            ("unknown", "invoke", "1"),
        ):
            with self.assertRaises(ExecutionNotStarted):
                cli.network_domains(
                    {"provider": provider, "action": action, "version": version}
                )
        self.assertFalse(self.calls)

    async def test_dida_acknowledgements_and_batch_results_are_distinct(self):
        await self.invoke(
            operation="complete_task",
            arguments={"project_id": "p", "task_id": "a"},
            write=True,
        )
        await self.invoke(
            operation="complete_tasks", arguments={"task_ids": ["a", "b"]}, write=True
        )
        self.assertEqual(
            [job["output"] for _, job, _ in self.calls], ["empty", "batch"]
        )

    async def test_failed_installation_or_missing_profile_never_indicate_success(self):
        for error, message in (
            (ExecutionNotStarted("private"), "Could not start"),
            ({"ok": False}, "installation failed"),
            ({"ok": False, "install_error": ["private"]}, "installation failed"),
            ({"ok": False, "install_error": "private"}, "installation failed"),
            ({"ok": False, "install_error": "download"}, "Could not download"),
            ({"ok": False, "install_error": "verification"}, "verification failed"),
            ({"ok": False, "install_error": "cache"}, "shared storage"),
        ):
            self.reply = error
            with self.assertRaisesRegex(IntegrationProviderError, message) as caught:
                await cli.install("dida", "workspace", self.settings)
            self.assertNotIn("private", str(caught.exception))
        self.reply = {"ok": True}
        with self.assertRaisesRegex(IntegrationProviderError, "authorization failed"):
            await cli.login("tencent_meeting", "workspace", self.settings, Mock())

    async def test_interactive_install_waits_only_for_pre_dispatch_capacity(self):
        stages = []
        self.addCleanup(install_progress.reset, install_progress.set(stages.append))
        busy = ExecutionBusy("full")
        with (
            patch.object(cli.asyncio, "sleep", AsyncMock()) as sleep,
            patch.object(
                cli.build_execution_platform.return_value,
                "execute",
                AsyncMock(
                    side_effect=[busy, {"ok": True}, ExecutionOutcomeUnknown("lost")]
                ),
            ) as dispatch,
        ):
            await cli.install("github", "workspace", self.settings)
            self.assertEqual(stages, ["waiting"])
            with self.assertRaises(IntegrationProviderError):
                await cli.install("github", "workspace", self.settings)
            self.assertEqual(dispatch.await_count, 3)
            sleep.assert_awaited_once_with(5)
        self.assertIs(execution_scope.get(), self.parent_scope)

    async def test_capacity_and_write_uncertainty_preserve_the_parent_attempt(self):
        self.reply = ExecutionBusy("no slot")
        with self.assertRaises(ToolAdapterBusy):
            await self.invoke()
        with self.assertRaisesRegex(IntegrationProviderError, "busy"):
            await cli.install("dida", "workspace", self.settings)
        for error, write, uncertain in (
            (ExecutionNotStarted("preparation failed"), True, False),
            (ExecutionOutcomeUnknown("lost"), True, True),
            (ExecutionOutcomeUnknown("lost"), False, False),
            ({"ok": False, "started": False}, True, False),
            ({"ok": False, "started": True, "unauthorized": True}, True, True),
        ):
            with self.subTest(error=error, write=write):
                self.reply = error
                with self.assertRaises(IntegrationProviderError) as caught:
                    if write:
                        await self.invoke(
                            operation="create_project",
                            arguments={"name": "project"},
                            write=True,
                        )
                    else:
                        await self.invoke()
                self.assertEqual(caught.exception.uncertain, uncertain)
                self.assertEqual(
                    caught.exception.unauthorized,
                    isinstance(error, dict) and bool(error.get("unauthorized")),
                )
                self.assertIs(execution_scope.get(), self.parent_scope)

    async def test_missing_feishu_scope_does_not_expire_other_grants(self):
        for code, hint in (
            (99991679, "reauthorize Feishu"),
            (99991676, "reauthorize Feishu"),
            (99991672, "app administrator"),
            (1061004, "resource access"),
        ):
            with self.subTest(code=code):
                self.reply = {
                    "ok": False,
                    "started": True,
                    "failure": "permission",
                    "provider_code": code,
                }
                with self.assertRaisesRegex(IntegrationProviderError, hint) as caught:
                    await self.invoke(
                        "feishu", "read_api", {"operation": "drive.files.list"}
                    )
                self.assertFalse(caught.exception.unauthorized)
                self.assertIn(f"(code {code})", str(caught.exception))

    async def test_tencent_cli_quota_exhaustion_does_not_expire_authorization(self):
        self.reply = {
            "ok": False,
            "started": True,
            "failure": "provider",
            "provider_code": 500246,
        }
        with self.assertRaises(IntegrationProviderError) as caught:
            await self.invoke(
                "tencent_meeting", "get_by_code", {"meeting_code": "123456789"}
            )
        self.assertEqual(
            str(caught.exception),
            "Tencent Meeting CLI call quota exhausted. Do not retry until quota is available. (code 500246)",
        )
        self.assertFalse(caught.exception.unauthorized)
        self.assertFalse(caught.exception.uncertain)
        with self.assertRaisesRegex(IntegrationProviderError, "platform rejected"):
            await self.invoke()

    async def test_invocation_errors_are_actionable_without_forwarding_guest_text(self):
        for category, message in (
            ("permission", "permission denied"),
            ("parameters", "request parameters"),
            ("network", "could not be reached"),
            ("timeout", "timed out"),
            ("rate_limit", "rate limit"),
            ("invalid_response", "invalid response"),
            ("output_limit", "2 MiB"),
            ("provider", "platform rejected"),
            (["private"], "execution failed"),
            (None, "execution failed"),
        ):
            with self.subTest(category=category):
                self.reply = {
                    "ok": False,
                    "started": True,
                    "failure": category,
                    "provider_code": "private",
                    "detail": "private",
                }
                with self.assertRaisesRegex(
                    IntegrationProviderError, message
                ) as caught:
                    await self.invoke()
                self.assertNotIn("private", str(caught.exception))
                self.assertFalse(caught.exception.unauthorized)

        self.reply = {"ok": False, "started": True, "failure": "permission"}
        for value in (99991672, True, -1, 0, 1234567890, "99991672", ["private"]):
            self.reply["provider_code"] = value
            with self.assertRaises(IntegrationProviderError) as caught:
                await self.invoke(
                    operation="create_project", arguments={"name": "p"}, write=True
                )
            self.assertTrue(caught.exception.uncertain)
            expected = "Integration permission denied. Check application permissions and resource access."
            if value == 99991672:
                expected += " (code 99991672)"
            self.assertEqual(str(caught.exception), expected)
        self.reply = {"ok": False, "started": False}
        with self.assertRaisesRegex(IntegrationProviderError, "could not start"):
            await self.invoke()
        self.reply = ExecutionOutcomeUnknown("private")
        with self.assertRaisesRegex(IntegrationProviderError, "sandbox did not return"):
            await self.invoke()

    async def test_login_is_private_and_restricted_to_the_identity_endpoint(self):
        callback = Mock()
        self.reply = {"ok": True, "profile": "profile"}
        self.assertEqual(
            await cli.login("tencent_meeting", "workspace", self.settings, callback),
            {"profile": "profile"},
        )
        [(scope, job, timeout)] = self.calls
        self.assertIs(scope.on_cli_login, callback)
        self.assertIsNone(scope.on_log)
        self.assertIsNone(scope.run_id)
        self.assertEqual(timeout, 325)
        self.assertEqual(cli.network_domains(job), ["work.medialab.qq.com"])
        self.assertIs(execution_scope.get(), self.parent_scope)

    async def test_device_login_only_accepts_a_valid_grant(self):
        for provider, domains in (
            ("github", ["github.com", "api.github.com"]),
            ("notion", ["app.notion.com"]),
        ):
            callback = Mock()
            self.reply = {
                "ok": True,
                "access_token": "test_grant",
                "ignored": "private",
            }
            self.assertEqual(
                await cli.login(provider, "workspace", self.settings, callback),
                {"access_token": "test_grant"},
            )
            scope, job, timeout = self.calls[-1]
            self.assertIs(scope.on_cli_login, callback)
            self.assertIsNone(scope.on_log)
            self.assertIsNone(scope.run_id)
            self.assertEqual(timeout, 325)
            self.assertEqual(cli.network_domains(job), domains)
            for value in (None, "", "test\ngrant", "x" * 8001):
                self.reply = {"ok": True, "access_token": value}
                with self.assertRaisesRegex(
                    IntegrationProviderError, "authorization failed"
                ):
                    await cli.login(provider, "workspace", self.settings, callback)

    async def test_only_login_receives_a_complete_bounded_sdk_message(self):
        callback, log = Mock(), AsyncMock()
        scope = ExecutionScope("workspace", "login", on_cli_login=callback, on_log=log)
        self.addCleanup(execution_scope.reset, execution_scope.set(scope))
        url = "https://meeting.tencent.com/marketplace/tencentmeeting-cli-auth.html?code=test"

        async def run(command, *, opts, handlers):
            self.assertTrue(handlers.skip_accumulation)
            self.assertEqual((opts.uid, opts.gid), (65532, 65532))
            for chunk in fragments:
                await handlers.on_stdout(SimpleNamespace(text=chunk))
            return SimpleNamespace(error=None, exit_code=0)

        async def read(path):
            yield b'{"ok":true}'

        sandbox = SimpleNamespace(
            commands=SimpleNamespace(run=run),
            files=SimpleNamespace(
                write_files=AsyncMock(),
                read_bytes_stream=AsyncMock(side_effect=read),
            ),
        )

        async def dispatch(action):
            return await run_request(
                None,
                sandbox,
                {"integration_cli": {"action": action, "provider": "tencent_meeting"}},
                5,
                1024,
                progress=SimpleNamespace(),
            )

        fragments = ["CLI_LO", "GIN " + url[:30], url[30:] + " CLI_E", "ND\n"]
        for action in ("invoke", "install"):
            await dispatch(action)
        callback.assert_not_called()
        await dispatch("login")
        callback.assert_called_once_with(url)
        self.assertFalse(scope.attempt.unconfirmed)
        fragments = ["CLI_LOGIN incomplete", "x" * 8192]
        with self.assertRaises(ExecutionError):
            await dispatch("login")
        self.assertTrue(scope.attempt.unconfirmed)
        callback.assert_called_once_with(url)
        log.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
