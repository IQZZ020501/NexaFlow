"""Exercise async application paths with blocking I/O detection enabled."""

import asyncio
import io
import logging
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from blockbuster import BlockBuster, BlockBusterFunction, BlockingError
from fastapi import UploadFile
from httpcore import AnyIOBackend
from tests.execution import unit as execution
from tests.infra.mcp_transports import assert_session_pool_concurrency_and_cleanup
from tests.models import unit as models
from tests.support import settings

from app.adapters.llm.network import PublicAsyncBackend, public_addresses
from app.adapters.mcp.client import validate_mcp_destination
from app.application.uploads import service as uploads


class BlockingIOTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # BlockBuster patches process-wide functions. Keep this suite isolated
        # and only flag calls whose stack passes through application code.
        guard = BlockBuster(scanned_modules="app")
        for name in ("socket.getaddrinfo", "os.lstat", "io.open", "builtins.open"):
            guard.functions[name] = BlockBusterFunction(
                None, name, scanned_modules="app"
            )
        # Match BlockBuster's os.stat exception for coverage.py's own file lookup.
        guard.functions["os.lstat"].can_block_in("coverage/control.py", "_should_trace")
        guard.activate()
        cls.addClassCleanup(guard.deactivate)

    async def test_guard_rejects_direct_resolution_but_allows_offloading(self):
        # A numeric host exercises the resolver without any external DNS query.
        with self.assertRaisesRegex(BlockingError, "socket.getaddrinfo"):
            public_addresses("1.1.1.1", 443)
        addresses = await asyncio.to_thread(public_addresses, "1.1.1.1", 443)
        self.assertEqual(addresses, ("1.1.1.1",))

    async def test_model_connection(self):
        with patch.object(AnyIOBackend, "connect_tcp") as connect:
            await PublicAsyncBackend().connect_tcp("1.1.1.1", 443)
            connect.assert_awaited_once()

    def test_chat_requests_and_streams(self):
        models.test_chat_adapters_normalize_sync_async_and_stream_finish_reasons()

    async def test_mcp_destination_and_sessions(self):
        destination = await validate_mcp_destination("https://1.1.1.1/mcp", False)
        self.assertIsNotNone(destination)
        # A blocked opener can fail before signalling the waiting test task.
        async with asyncio.timeout(10):
            await assert_session_pool_concurrency_and_cleanup()

    async def test_local_file_upload_and_readback(self):
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(uploads.workspace_repository, "lock_workspace"),
            patch.object(uploads.user_repository, "lock_user"),
            patch.object(
                uploads.workflow_repository,
                "lock_upload_application",
                return_value=True,
            ),
            patch.object(
                uploads.workflow_repository,
                "create_upload",
                side_effect=lambda db, row: row,
            ),
            patch.object(uploads.workflow_repository, "list_uploads") as list_uploads,
            patch.object(uploads, "queue_upload_cleanups"),
        ):
            config = replace(
                settings(),
                knowledge_storage_dir=Path(root),
                object_storage_backend="local",
            )
            db = AsyncMock()
            agent = Mock(workspace_id="workspace", id="agent")
            policy = uploads.AGENT_ATTACHMENT_CONFIG
            for kind in ("agent", "workflow"):
                with self.subTest(kind=kind):
                    file = UploadFile(file=io.BytesIO(b"hello"), filename="report.txt")
                    [stored] = await uploads._upload_files(
                        db, agent, "user", [file], config, policy, kind
                    )
                    list_uploads.return_value = [stored]
                    if kind == "agent":
                        text, _, _ = await uploads._resolve_agent_file_text(
                            db, agent, "user", [stored.id], config
                        )
                        self.assertIn("hello", text)
                    else:
                        [result] = await uploads._resolve_workflow_files(
                            db,
                            agent,
                            "user",
                            [stored.id],
                            policy,
                            config,
                            extract_text=True,
                        )
                        self.assertEqual(result["content"], "hello")

    async def test_sandbox_execution_and_file_staging(self):
        with (
            patch.object(execution.adapter, "SessionStore", execution.FakeSessionStore),
            # Keep the test runner's synchronous stdout out of the async path.
            patch.object(
                logging.getLogger("app.adapters.execution"), "propagate", False
            ),
        ):
            await execution.assert_execution_lifecycle()
            await execution.assert_conversation_files_stage_once_per_guest()


if __name__ == "__main__":
    unittest.main()
