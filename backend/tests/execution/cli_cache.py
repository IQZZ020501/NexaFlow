"""Exercise the private CLI cache with local storage and fresh SDK doubles."""

import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.adapters.execution import cli_cache
from app.ports.execution import (
    ExecutionError,
    ExecutionNotStarted,
    ExecutionOutcomeUnknown,
)
from app.ports.integrations import CLI_VERSIONS, install_progress

_DATA = b"\x1f\x8bpublic-cli-archive"
_DIGEST = sha256(_DATA).hexdigest()
_PATH = "/tmp/nexaflow-cli.tar.gz"
_INSTALL = {
    "provider": "tencent_meeting",
    "version": CLI_VERSIONS["tencent_meeting"],
    "action": "install",
}
_OK = {"ok": True, "arch": "amd64", "digest": _DIGEST}


def _guest(machine="x86_64", data=_DATA):
    async def probe(command, *, opts, handlers):
        assert command == "/usr/bin/uname -m"
        assert opts.uid == opts.gid == 65532
        assert opts.timeout.total_seconds() <= 5 and handlers.skip_accumulation
        await handlers.on_stdout(SimpleNamespace(text=machine))
        await handlers.on_stdout(SimpleNamespace(text="\n"))
        return SimpleNamespace(error=None, exit_code=0)

    async def archive():
        yield data[:3]
        yield data[3:]

    async def archive_for_path(path):
        assert path == _PATH
        return archive()

    return SimpleNamespace(
        commands=SimpleNamespace(run=AsyncMock(side_effect=probe)),
        files=SimpleNamespace(
            read_bytes_stream=AsyncMock(side_effect=archive_for_path),
            write_files=AsyncMock(),
        ),
    )


class CliCacheTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.settings = SimpleNamespace(
            knowledge_storage_dir=self.root,
            object_storage_backend="local",
            model_secret_key="test-only-cli-cache-key",
        )

    async def install(self, job=_INSTALL, guest=None, response=_OK):
        guest = guest or _guest()
        send = AsyncMock(return_value=response)
        result = await cli_cache.run_cached(self.settings, guest, job, send)
        self.assertEqual(result, response)
        send.assert_awaited_once_with(job)
        guest.files.write_files.assert_not_awaited()
        if response.get("ok"):
            guest.files.read_bytes_stream.assert_awaited_once_with(_PATH)
        else:
            guest.files.read_bytes_stream.assert_not_awaited()

    async def rejected(self, job, guest=None):
        send = AsyncMock()
        guest = guest or _guest()
        with self.assertRaises(ExecutionNotStarted):
            await cli_cache.run_cached(self.settings, guest, job, send)
        send.assert_not_awaited()
        guest.files.read_bytes_stream.assert_not_awaited()

    async def test_fresh_guests_reuse_only_the_authenticated_archive(self):
        stages = []
        self.addCleanup(install_progress.reset, install_progress.set(stages.append))
        await self.install()
        self.assertEqual(stages, ["cache", "download", "save"])
        original = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        self.assertEqual(len(original), 2)
        self.assertIn(_DATA, original.values())
        for action in ("install", "login", "invoke"):
            with self.subTest(action=action):
                stages.clear()
                guest = _guest("amd64")
                job: dict = {**_INSTALL, "action": action}
                if action == "invoke":
                    await self.rejected(
                        {**job, "credentials": {"account": "private"}}, _guest()
                    )
                send = AsyncMock(return_value={**_OK, "result": "user-specific"})
                result = await cli_cache.run_cached(self.settings, guest, job, send)
                expected = {"install": ["cache", "verify"], "login": ["authorization"]}
                self.assertEqual(stages, expected.get(action, []))
                self.assertIs(result, send.return_value)
                self.assertNotIn("digest", job)
                send.assert_awaited_once_with({**job, "digest": _DIGEST})
                guest.files.read_bytes_stream.assert_not_awaited()
                guest.files.write_files.assert_awaited_once()
                [entry] = guest.files.write_files.await_args.args[0]
                self.assertEqual((entry.path, entry.data), (_PATH, _DATA))
                self.assertEqual(
                    (entry.owner, entry.group, entry.mode),
                    ("nexaflow", "nexaflow", 400),
                )
        self.assertEqual(
            {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}, original
        )

    async def test_architecture_and_provider_cannot_share_a_manifest(self):
        await self.install()
        job = {**_INSTALL, "action": "invoke"}
        await self.rejected(job, _guest("aarch64"))
        await self.rejected(
            {**job, "provider": "feishu", "version": CLI_VERSIONS["feishu"]}
        )
        manifest = next(self.root.rglob("manifest.enc"))
        await self.install(guest=_guest("aarch64"), response={**_OK, "arch": "arm64"})
        other = next(p for p in self.root.rglob("manifest.enc") if p != manifest)
        other.write_bytes(manifest.read_bytes())
        await self.rejected(job, _guest("arm64"))

    async def test_login_and_invocation_never_reinstall_corrupt_or_missing_bundles(
        self,
    ):
        for action in ("login", "invoke"):
            await self.rejected({**_INSTALL, "action": action})
        await self.install()
        for glob in ("manifest.enc", "*.tar.gz"):
            path = next(self.root.rglob(glob))
            path.write_bytes(b"tampered")
            for action in ("login", "invoke"):
                await self.rejected({**_INSTALL, "action": action})
            await self.install()

    async def test_invalid_job_or_untrusted_probe_does_not_dispatch(self):
        for changes in (
            {"action": "download"},
            {"provider": "../other"},
            {"version": "latest"},
            {"digest": _DIGEST},
            {"credentials": {"account": "private"}},
        ):
            guest = _guest()
            await self.rejected({**_INSTALL, **changes}, guest)
            guest.commands.run.assert_not_awaited()
        for machine in ("mips", "a" * 65):
            await self.rejected(_INSTALL, _guest(machine))
        guest = _guest()
        guest.commands.run.side_effect = TimeoutError
        await self.rejected(_INSTALL, guest)

    async def test_unverified_installs_never_publish(self):
        await self.install(response={"ok": False})
        for response, data in (
            ({**_OK, "arch": "arm64"}, _DATA),
            (_OK, b"wrong"),
            ({**_OK, "digest": sha256(b"").hexdigest()}, b""),
        ):
            with self.assertRaises(ExecutionError) as error:
                await self.install(guest=_guest(data=data), response=response)
            self.assertNotIsInstance(error.exception, ExecutionNotStarted)
        with patch.object(cli_cache, "_MAX_BYTES", len(_DATA) - 1):
            with self.assertRaises(ExecutionError):
                await self.install()
        self.assertFalse(list(self.root.iterdir()))

    async def test_install_storage_failure_is_redacted_and_never_replayed(self):
        for method in ("_lookup", "_publish"):
            send = AsyncMock(return_value=_OK)
            with patch.object(cli_cache, method, side_effect=OSError("private")):
                result = await cli_cache.run_cached(
                    self.settings, _guest(), _INSTALL, send
                )
            self.assertEqual(result, {"ok": False, "install_error": "cache"})
            self.assertEqual(send.await_count, int(method == "_publish"))
            self.assertFalse(list(self.root.iterdir()))

    async def test_install_policy_denial_is_distinct_from_startup_failure(self):
        from app.adapters.execution import opensandbox
        from app.adapters.integrations import cli
        from app.infra.config.settings import Settings

        settings = Settings(
            "sqlite+aiosqlite:///:memory:", "", "", "", "", opensandbox_api_key="test"
        )
        platform = opensandbox.OpenSandboxExecution(settings)
        with (
            patch.object(cli, "build_execution_platform", return_value=platform),
            patch.object(platform, "_create_sandbox", AsyncMock()) as create,
            patch.object(
                platform.store,
                "current_network_rules",
                AsyncMock(return_value={"registry.npmjs.org": "deny"}),
            ),
            self.assertRaisesRegex(
                cli.IntegrationProviderError, "network policy blocks"
            ),
        ):
            await cli.install("tencent_meeting", "workspace", settings)
        create.assert_not_awaited()

    async def test_cli_delivery_only_after_cache_and_final_policy_check(self):
        from app.adapters.execution import opensandbox
        from app.adapters.integrations import cli
        from app.infra.config.settings import Settings
        from app.ports.execution import ExecutionScope, execution_scope

        await self.install()
        settings = Settings(
            database_url="sqlite+aiosqlite:///:memory:",
            bootstrap_admin_username="admin",
            bootstrap_admin_email="admin@example.test",
            bootstrap_admin_name="Admin",
            bootstrap_admin_password="fixture",
            opensandbox_api_key="local-fixture",
            knowledge_storage_dir=self.root,
            model_secret_key=self.settings.model_secret_key,
        )
        platform = opensandbox.OpenSandboxExecution(settings)
        scope = ExecutionScope("workspace", "invocation", "ordinary-run")
        self.addCleanup(execution_scope.reset, execution_scope.set(scope))
        guest = _guest()
        checked = AsyncMock()
        token = {"profile": {"config": "private"}}
        with (
            patch.object(cli, "build_execution_platform", return_value=platform),
            patch.object(platform, "_create_sandbox", AsyncMock(return_value=guest)),
            patch.object(
                platform.store, "current_network_rules", AsyncMock(return_value={})
            ) as rules,
            patch.object(opensandbox.lifecycle, "destroy_sandbox", AsyncMock()),
            patch.object(
                opensandbox,
                "run_request",
                AsyncMock(return_value={"ok": True, "payload": []}),
            ) as dispatch,
        ):

            async def invoke():
                return await cli.invoke(
                    "tencent_meeting",
                    "list_meetings",
                    {},
                    token,
                    "request",
                    settings,
                    15,
                    False,
                    check_connection=checked,
                )

            self.assertEqual(await invoke(), [])
            checked.assert_awaited_once()
            self.assertEqual(rules.await_count, 2)
            self.assertEqual(guest.files.write_files.await_count, 1)
            self.assertEqual(
                dispatch.await_args.args[2]["integration_cli"]["credentials"], token
            )
            self.assertIs(execution_scope.get(), scope)
            rules.side_effect = [{}, {"api.meeting.qq.com": "deny"}]
            with self.assertRaises(cli.IntegrationProviderError):
                await invoke()
            dispatch.assert_awaited_once()
            checked.assert_awaited_once()

    async def test_only_predispatch_failures_are_not_started(self):
        await self.install()
        job = {**_INSTALL, "action": "invoke"}
        guest = _guest()
        guest.files.write_files.side_effect = OSError("stage failed")
        await self.rejected(job, guest)
        send = AsyncMock(side_effect=ExecutionOutcomeUnknown("lost"))
        with self.assertRaises(ExecutionOutcomeUnknown):
            await cli_cache.run_cached(self.settings, _guest(), job, send)
        send.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
