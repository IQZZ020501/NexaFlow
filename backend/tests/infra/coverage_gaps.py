"""Unit tests closing backend coverage gaps across execution, live streams, config, and tasks.

Pure unit tests: Redis, OpenSandbox, PostgreSQL sessions, and background task
helpers are mocked so the suite runs with zero external services.

Run from ``backend/`` with:

    uv run python -m tests.infra.coverage_gaps
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import os
import sys
import unittest
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import tests.support  # noqa: F401  (sets required env before app imports)
from fastapi import HTTPException
from jinja2 import TemplateError
from redis.exceptions import RedisError
from sqlalchemy.exc import IntegrityError

from app.adapters.announcements import live_stream as ann_stream
from app.adapters.execution import capacity as capacity_mod
from app.adapters.execution import lifecycle as lifecycle_mod
from app.adapters.execution import opensandbox as opensandbox_mod
from app.adapters.execution import placement as placement_adapter_mod
from app.adapters.execution import pool as pool_mod
from app.adapters.execution import staging as staging_mod
from app.adapters.notifications import live_stream as notif_stream
from app.application.announcements import service as ann_service
from app.application.notifications import live as notif_live
from app.entities.announcements.models import Announcement
from app.entities.defaults import utc_now
from app.entities.execution import ExecutionPlacement, ExecutionRun, ExecutionSession
from app.entities.identity.user import User
from app.infra.config import execution_hosts as hosts_mod
from app.infra.config.settings import Settings
from app.infra.db.repositories.execution import idle as idle_repo
from app.infra.execution import placement as placement_infra_mod
from app.infra.execution import sessions as sessions_mod
from app.infra.runtime import workflow_templates as wf_templates
from app.ports.announcements import AnnouncementStreamEntry
from app.ports.execution import (
    ExecutionBusy,
    ExecutionError,
    ExecutionNotStarted,
    ExecutionScope,
    WorkspaceImport,
    execution_scope,
)
from app.ports.notifications import NotificationLiveEntry
from app.schemas.announcements.contracts import (
    AnnouncementCreateRequest,
    AnnouncementUpdateRequest,
)
from app.tasks import runtime as tasks_runtime
from app.tasks.agents import jobs as agent_jobs
from app.tasks.automations import jobs as automation_jobs
from app.tasks.execution import jobs as execution_jobs
from app.tasks.mcp import jobs as mcp_jobs
from app.tasks.memories import jobs as memory_jobs


def _base_settings(**overrides) -> Settings:
    defaults = {
        "database_url": "sqlite+aiosqlite:///:memory:",
        "knowledge_storage_dir": "/tmp/nexaflow-test-kb",
        "qdrant_url": "http://127.0.0.1:6333",
        "celery_broker_url": "redis://127.0.0.1:6379/0",
        "public_app_url": "http://127.0.0.1:3000",
        "bootstrap_admin_username": "admin",
        "bootstrap_admin_email": "admin@example.com",
        "bootstrap_admin_name": "Admin",
        "bootstrap_admin_password": "StrongPassword!99",
        "opensandbox_url": "http://127.0.0.1:8080",
        "opensandbox_api_key": "test-sandbox-key",
        "opensandbox_host_id": "host-a",
        "opensandbox_max_sandboxes": 4,
        "opensandbox_warm_pool_size": 0,
        "opensandbox_image": "nexaflow/sandbox:latest",
    }
    defaults.update(overrides)
    return Settings(**defaults)


class _FakePipeline:
    def __init__(self, *, fail_exc: Exception | None = None) -> None:
        self.fail_exc = fail_exc
        self.calls: list[tuple[str, tuple, dict]] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def xadd(self, *args, **kwargs):
        self.calls.append(("xadd", args, kwargs))

    async def expire(self, *args, **kwargs):
        self.calls.append(("expire", args, kwargs))

    async def execute(self):
        self.calls.append(("execute", (), {}))
        if self.fail_exc is not None:
            raise self.fail_exc
        return [b"1-0", True]


class _FakeRedis:
    def __init__(
        self,
        *,
        pipeline_exc: Exception | None = None,
        xread_result=None,
        xread_exc: Exception | None = None,
        close_exc: Exception | None = None,
        eval_results: list | None = None,
        eval_exc: Exception | None = None,
        zrem_result: int = 1,
        zrem_exc: Exception | None = None,
        hdel_exc: Exception | None = None,
    ) -> None:
        self.pipeline_obj = _FakePipeline(fail_exc=pipeline_exc)
        self.xread_result = xread_result if xread_result is not None else []
        self.xread_exc = xread_exc
        self.close_exc = close_exc
        self.eval_results = list(eval_results) if eval_results is not None else [1]
        self.eval_exc = eval_exc
        self.zrem_result = zrem_result
        self.zrem_exc = zrem_exc
        self.hdel_exc = hdel_exc
        self.closed = False
        self.hdel_calls: list[tuple] = []
        self.zrem_calls: list[tuple] = []
        self.eval_calls: list[tuple] = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    def pipeline(self, transaction: bool = False):
        return self.pipeline_obj

    async def xread(self, *args, **kwargs):
        if self.xread_exc is not None:
            raise self.xread_exc
        return self.xread_result

    async def eval(self, *args, **kwargs):
        self.eval_calls.append(args)
        if self.eval_exc is not None:
            raise self.eval_exc
        if len(self.eval_results) > 1:
            return self.eval_results.pop(0)
        return self.eval_results[0]

    async def zrem(self, *args):
        self.zrem_calls.append(args)
        if self.zrem_exc is not None:
            raise self.zrem_exc
        return self.zrem_result

    async def hdel(self, *args):
        self.hdel_calls.append(args)
        if self.hdel_exc is not None:
            raise self.hdel_exc
        return 1

    async def aclose(self):
        self.closed = True
        if self.close_exc is not None:
            raise self.close_exc


def _fake_session_factory(db):
    @asynccontextmanager
    async def _ctx():
        yield db

    return _ctx


# ============================================================
# 1. Announcements & Notifications Live Streams & Services
# ============================================================


class AnnouncementLiveStreamTests(unittest.TestCase):
    def test_stream_keys_and_client(self) -> None:
        self.assertEqual(
            ann_stream.announcement_stream_key("global"),
            "nexaflow:announcement-live:global",
        )
        self.assertEqual(
            ann_stream.announcement_stream_key("workspace", "ws-1"),
            "nexaflow:announcement-live:workspace:ws-1",
        )
        with self.assertRaises(ValueError):
            ann_stream.announcement_stream_key("workspace", None)

        settings = _base_settings()
        fake = _FakeRedis()
        with patch.object(ann_stream, "pooled_redis", return_value=fake) as mock_pool:
            client = ann_stream._redis_client(settings)
            self.assertIs(client, fake)
            mock_pool.assert_called_once()

    def test_publisher_publish_filter_error_and_close(self) -> None:
        settings = _base_settings()
        fake = _FakeRedis()
        with patch.object(ann_stream, "pooled_redis", return_value=fake):
            pub = ann_stream.RedisAnnouncementLiveStreamPublisher(settings)

        async def _run():
            # Unknown event type is ignored
            await pub.publish(
                scope_type="global",
                workspace_id=None,
                event={"type": "other.event"},
            )
            self.assertEqual(fake.pipeline_obj.calls, [])

            # Valid event publishes xadd + expire + execute
            await pub.publish(
                scope_type="workspace",
                workspace_id="ws-1",
                event={"type": "announcement.published", "message_id": "m1"},
            )
            self.assertEqual(
                [name for name, _, _ in fake.pipeline_obj.calls],
                ["xadd", "expire", "execute"],
            )
            await pub.close()
            self.assertTrue(fake.closed)

        asyncio.run(_run())

        # Error handling during publish and close
        failing = _FakeRedis(
            pipeline_exc=RedisError("down"),
            close_exc=RuntimeError("close-err"),
        )
        with patch.object(ann_stream, "pooled_redis", return_value=failing):
            pub_err = ann_stream.RedisAnnouncementLiveStreamPublisher(settings)

        async def _run_err():
            await pub_err.publish(
                scope_type="global",
                workspace_id=None,
                event={"type": "announcement.updated", "message_id": "m2"},
            )
            await pub_err.close()

        asyncio.run(_run_err())

    def test_reader_parsing_unavailable_and_errors(self) -> None:
        settings = _base_settings()
        g_key = ann_stream.announcement_stream_key("global")
        w_key = ann_stream.announcement_stream_key("workspace", "ws-1")
        xread_payload = [
            ("unknown:stream", [("0-1", {"payload": '{"type":"announcement.published"}'})]),
            (
                g_key,
                [
                    ("1-0", {"payload": 123}),
                    ("1-1", {"payload": "{not-json"}),
                    ("1-2", {"payload": json.dumps(["not-a-dict"])}),
                    ("1-3", {"payload": json.dumps({"type": "ignored"})}),
                    (
                        "1-4",
                        {"payload": json.dumps({"type": "announcement.published", "id": "a1"})},
                    ),
                ],
            ),
            (
                w_key,
                [
                    (
                        "2-0",
                        {"payload": json.dumps({"type": "announcement.archived", "id": "a2"})},
                    ),
                ],
            ),
        ]
        fake = _FakeRedis(xread_result=xread_payload)
        with patch.object(ann_stream, "pooled_redis", return_value=fake):
            reader = ann_stream.RedisAnnouncementLiveStreamReader(
                settings, workspace_id="ws-1"
            )

        async def _run():
            self.assertTrue(reader.available)
            entries = await reader.read(global_after="0-0", workspace_after=None)
            self.assertEqual(len(entries), 2)
            self.assertEqual(entries[0].scope_type, "global")
            self.assertEqual(entries[0].entry_id, "1-4")
            self.assertEqual(entries[1].scope_type, "workspace")
            self.assertEqual(entries[1].entry_id, "2-0")

            # Simulate Redis failure -> becomes unavailable and subsequent reads return []
            fake.xread_exc = RedisError("boom")
            self.assertEqual(
                await reader.read(global_after="1-4", workspace_after="2-0"),
                [],
            )
            self.assertFalse(reader.available)
            self.assertEqual(
                await reader.read(global_after="1-4", workspace_after="2-0"),
                [],
            )
            fake.close_exc = RuntimeError("close-fail")
            await reader.close()
            self.assertTrue(fake.closed)

        asyncio.run(_run())


class NotificationLiveStreamTests(unittest.TestCase):
    def test_decode_event_variants(self) -> None:
        self.assertEqual(notif_stream._decode_event({"payload": '{"ok":true}'}), {"ok": True})
        self.assertEqual(notif_stream._decode_event({b"payload": b'{"ok":1}'}), {"ok": 1})
        self.assertIsNone(notif_stream._decode_event({}))
        self.assertIsNone(notif_stream._decode_event({"payload": ""}))
        self.assertIsNone(notif_stream._decode_event({"payload": 42}))
        self.assertIsNone(notif_stream._decode_event({"payload": "{bad"}))
        self.assertIsNone(notif_stream._decode_event({"payload": "[1,2]"}))

    def test_publisher_and_reader_paths(self) -> None:
        settings = _base_settings()
        fake_pub = _FakeRedis(pipeline_exc=RedisError("publish-fail"), close_exc=RuntimeError("c"))
        with patch.object(notif_stream, "pooled_redis", return_value=fake_pub):
            pub = notif_stream.RedisNotificationLiveStreamPublisher(settings, user_id="u1")

        fake_reader = _FakeRedis(
            xread_result=[
                (
                    notif_stream.user_notification_stream_key("u1"),
                    [
                        ("1-0", {"payload": "bad-json"}),
                        ("1-1", {"payload": json.dumps({"type": "n.created", "id": "n1"})}),
                    ],
                )
            ],
            close_exc=OSError("close-err"),
        )
        with patch.object(notif_stream, "pooled_redis", return_value=fake_reader):
            reader = notif_stream.RedisNotificationLiveStreamReader(settings, user_id="u1")

        async def _run():
            # Publisher logs warning on RedisError and suppresses close error
            await pub.publish({"type": "notification"})
            self.assertTrue(fake_pub.closed)

            # Reader decodes valid records
            entries = await reader.read(after="0-0", timeout_ms=10)
            self.assertEqual(len(entries), 1)
            self.assertEqual(entries[0].entry_id, "1-1")

            # Empty response
            fake_reader.xread_result = []
            self.assertEqual(await reader.read(after="1-1", timeout_ms=10), [])

            # Error transitions to unavailable
            fake_reader.xread_exc = RedisError("read-fail")
            self.assertEqual(await reader.read(after="1-1", timeout_ms=10), [])
            self.assertFalse(reader.available)
            self.assertEqual(await reader.read(after="1-1", timeout_ms=10), [])
            await reader.close()
            self.assertTrue(fake_reader.closed)

        asyncio.run(_run())


class UnifiedMessageStreamTests(unittest.TestCase):
    def test_stream_multiplexes_announcements_notifications_keepalive_and_unavailable(self) -> None:
        settings = _base_settings()
        user = User(id="u-1", username="alice", name="Alice")

        class _ScriptedAnnReader:
            def __init__(self, responses):
                self._responses = list(responses)
                self.available = True
                self.closed = False
                self.calls = []

            async def read(self, *, global_after, workspace_after):
                self.calls.append((global_after, workspace_after))
                if not self._responses:
                    self.available = False
                    return []
                nxt = self._responses.pop(0)
                if nxt == "UNAVAILABLE":
                    self.available = False
                    return []
                return nxt

            async def close(self):
                self.closed = True

        class _ScriptedNotifReader:
            def __init__(self, responses):
                self._responses = list(responses)
                self.available = True
                self.closed = False
                self.calls = []

            async def read(self, *, after):
                self.calls.append(after)
                if not self._responses:
                    self.available = False
                    return []
                nxt = self._responses.pop(0)
                if nxt == "UNAVAILABLE":
                    self.available = False
                    return []
                return nxt

            async def close(self):
                self.closed = True

        async def _run():
            # Scenario 1: announcements (global + workspace), notification, keep-alive, then both unavailable
            ann = _ScriptedAnnReader(
                [
                    [
                        AnnouncementStreamEntry("global", "1-0", {"type": "announcement.published"}),
                        AnnouncementStreamEntry("workspace", "2-0", {"type": "announcement.updated"}),
                    ],
                    [],
                    "UNAVAILABLE",
                ]
            )
            notif = _ScriptedNotifReader(
                [
                    [NotificationLiveEntry("3-0", {"type": "notification.created"})],
                    [],
                    "UNAVAILABLE",
                ]
            )
            with (
                patch.object(notif_live, "build_announcement_live_stream_reader", return_value=ann),
                patch.object(notif_live, "build_notification_live_stream_reader", return_value=notif),
            ):
                updates = [
                    u
                    async for u in notif_live.stream_unified_message_updates(
                        settings,
                        user=user,
                        workspace_id="ws-1",
                        global_after=None,
                        workspace_after=None,
                        notification_after=None,
                        max_lifetime_seconds=5,
                    )
                ]
            kinds = [u.kind for u in updates]
            self.assertIn("announcement", kinds)
            self.assertIn("notification", kinds)
            self.assertIn("keep-alive", kinds)
            self.assertEqual(kinds[-1], "unavailable")
            self.assertTrue(ann.closed and notif.closed)

            # Scenario 2: both readers unavailable from the start
            ann2 = _ScriptedAnnReader([])
            ann2.available = False
            notif2 = _ScriptedNotifReader([])
            notif2.available = False
            with (
                patch.object(notif_live, "build_announcement_live_stream_reader", return_value=ann2),
                patch.object(notif_live, "build_notification_live_stream_reader", return_value=notif2),
            ):
                updates2 = [
                    u
                    async for u in notif_live.stream_unified_message_updates(
                        settings,
                        user=user,
                        workspace_id=None,
                        global_after=None,
                        workspace_after=None,
                        max_lifetime_seconds=5,
                    )
                ]
            self.assertEqual([u.kind for u in updates2], ["unavailable"])

            # Scenario 3: stop_event cancels pending tasks & max_lifetime_seconds <= 0 returns immediately
            class _SlowReader:
                available = True
                closed = False

                async def read(self, **_kwargs):
                    await asyncio.sleep(10)
                    return []

                async def close(self):
                    self.closed = True

            stop = asyncio.Event()
            stop.set()
            s_ann = _SlowReader()
            s_notif = _SlowReader()
            with (
                patch.object(notif_live, "build_announcement_live_stream_reader", return_value=s_ann),
                patch.object(notif_live, "build_notification_live_stream_reader", return_value=s_notif),
            ):
                updates3 = [
                    u
                    async for u in notif_live.stream_unified_message_updates(
                        settings,
                        user=user,
                        workspace_id=None,
                        global_after=None,
                        workspace_after=None,
                        max_lifetime_seconds=5,
                        stop_event=stop,
                    )
                ]
            self.assertEqual(updates3, [])
            self.assertTrue(s_ann.closed and s_notif.closed)

            # Scenario 4: expired deadline before first loop iteration
            s_ann2 = _SlowReader()
            s_notif2 = _SlowReader()
            with (
                patch.object(notif_live, "build_announcement_live_stream_reader", return_value=s_ann2),
                patch.object(notif_live, "build_notification_live_stream_reader", return_value=s_notif2),
            ):
                updates4 = [
                    u
                    async for u in notif_live.stream_unified_message_updates(
                        settings,
                        user=user,
                        workspace_id=None,
                        global_after=None,
                        workspace_after=None,
                        max_lifetime_seconds=0,
                    )
                ]
            self.assertEqual(updates4, [])

        asyncio.run(_run())


class AnnouncementServiceGapTests(unittest.TestCase):
    def test_announcement_service_error_and_update_branches(self) -> None:
        settings = _base_settings()
        actor = User(id="u-1", username="admin", name="Admin", is_global_admin=True)
        now = utc_now()

        # _message_response without published_at raises RuntimeError
        draft = Announcement(id="a-1", title="T", body="B", status="draft", published_at=None)
        with self.assertRaises(RuntimeError):
            ann_service._message_response(draft, None)

        # _validate_expiry with expires_at <= published_at raises 422
        with self.assertRaises(HTTPException) as ctx:
            ann_service._validate_expiry(now, now)
        self.assertEqual(ctx.exception.status_code, 422)

        async def _run():
            db = AsyncMock()
            create_payload = AnnouncementCreateRequest(title="Hi", body="Body")

            # Global with workspace_id -> 422
            with self.assertRaises(HTTPException) as exc1:
                await ann_service.create_announcement(
                    db,
                    scope_type="global",
                    workspace_id="ws-1",
                    actor=actor,
                    payload=create_payload,
                )
            self.assertEqual(exc1.exception.status_code, 422)

            # Workspace without workspace_id -> 422
            with self.assertRaises(HTTPException) as exc2:
                await ann_service.create_announcement(
                    db,
                    scope_type="workspace",
                    workspace_id=None,
                    actor=actor,
                    payload=create_payload,
                )
            self.assertEqual(exc2.exception.status_code, 422)

            # update_announcement: 404, 409 archived, and full-field update on published
            with patch.object(ann_service.repository, "get_by_id", AsyncMock(return_value=None)):
                with self.assertRaises(HTTPException) as e404:
                    await ann_service.update_announcement(
                        db,
                        scope_type="global",
                        workspace_id=None,
                        announcement_id="missing",
                        actor=actor,
                        payload=AnnouncementUpdateRequest(body="new"),
                        settings=settings,
                    )
                self.assertEqual(e404.exception.status_code, 404)

            archived = Announcement(id="a-arch", title="T", body="B", status="archived")
            with patch.object(ann_service.repository, "get_by_id", AsyncMock(return_value=archived)):
                with self.assertRaises(HTTPException) as e409:
                    await ann_service.update_announcement(
                        db,
                        scope_type="global",
                        workspace_id=None,
                        announcement_id="a-arch",
                        actor=actor,
                        payload=AnnouncementUpdateRequest(body="new"),
                        settings=settings,
                    )
                self.assertEqual(e409.exception.status_code, 409)

            published = Announcement(
                id="a-pub",
                scope_type="global",
                title="Old",
                body="OldBody",
                severity="info",
                pinned=False,
                status="published",
                published_at=now,
            )
            fake_pub = AsyncMock()
            with (
                patch.object(ann_service.repository, "get_by_id", AsyncMock(return_value=published)),
                patch.object(ann_service.repository, "save", AsyncMock(side_effect=lambda _db, item: item)),
                patch.object(ann_service, "record_audit_log"),
                patch.object(ann_service, "build_announcement_live_stream_publisher", return_value=fake_pub),
            ):
                resp = await ann_service.update_announcement(
                    db,
                    scope_type="global",
                    workspace_id=None,
                    announcement_id="a-pub",
                    actor=actor,
                    payload=AnnouncementUpdateRequest(
                        body="Updated Body",
                        severity="critical",
                        pinned=True,
                        expires_at=now + timedelta(hours=2),
                    ),
                    settings=settings,
                )
            self.assertEqual(resp.body, "Updated Body")
            self.assertEqual(resp.severity, "critical")
            self.assertTrue(resp.pinned)
            fake_pub.publish.assert_awaited_once()
            fake_pub.close.assert_awaited_once()

            # publish_announcement: 404 & 409 archived
            with patch.object(ann_service.repository, "get_by_id", AsyncMock(return_value=None)):
                with self.assertRaises(HTTPException) as pe404:
                    await ann_service.publish_announcement(
                        db,
                        scope_type="global",
                        workspace_id=None,
                        announcement_id="missing",
                        actor=actor,
                        settings=settings,
                    )
                self.assertEqual(pe404.exception.status_code, 404)

            with patch.object(ann_service.repository, "get_by_id", AsyncMock(return_value=archived)):
                with self.assertRaises(HTTPException) as pe409:
                    await ann_service.publish_announcement(
                        db,
                        scope_type="global",
                        workspace_id=None,
                        announcement_id="a-arch",
                        actor=actor,
                        settings=settings,
                    )
                self.assertEqual(pe409.exception.status_code, 409)

            # archive_announcement: 404
            with patch.object(ann_service.repository, "get_by_id", AsyncMock(return_value=None)):
                with self.assertRaises(HTTPException) as ae404:
                    await ann_service.archive_announcement(
                        db,
                        scope_type="global",
                        workspace_id=None,
                        announcement_id="missing",
                        actor=actor,
                        settings=settings,
                    )
                self.assertEqual(ae404.exception.status_code, 404)

            # delete_announcement: 404
            with patch.object(ann_service.repository, "get_by_id", AsyncMock(return_value=None)):
                with self.assertRaises(HTTPException) as de404:
                    await ann_service.delete_announcement(
                        db,
                        scope_type="global",
                        workspace_id=None,
                        announcement_id="missing",
                        actor=actor,
                    )
                self.assertEqual(de404.exception.status_code, 404)

            # mark_message_read: 404
            with patch.object(ann_service.repository, "get_visible_message", AsyncMock(return_value=None)):
                with self.assertRaises(HTTPException) as me404:
                    await ann_service.mark_message_read(
                        db,
                        user=actor,
                        workspace_id=None,
                        announcement_id="missing",
                    )
                self.assertEqual(me404.exception.status_code, 404)

        asyncio.run(_run())


# ============================================================
# 2. Execution Placement (Infra & Adapter)
# ============================================================


class ExecutionPlacementInfraTests(unittest.TestCase):
    def _multi_host_settings(self) -> Settings:
        return _base_settings(
            opensandbox_hosts=(
                hosts_mod.SandboxHost(id="host-a", url="http://host-a:8080", api_key="k-a", max_sandboxes=4),
                hosts_mod.SandboxHost(id="host-b", url="http://host-b:8080", api_key="k-b", max_sandboxes=4),
            )
        )

    def test_require_host_failures(self) -> None:
        settings = self._multi_host_settings()
        host_a = next(hosts_mod.host_settings(settings))
        bad_id = SimpleNamespace(host_id="host-x", host_fingerprint=placement_infra_mod.host_fingerprint(host_a))
        with self.assertRaises(ExecutionNotStarted):
            placement_infra_mod.require_host(host_a, bad_id)

        bad_fp = SimpleNamespace(host_id="host-a", host_fingerprint="wrong")
        with self.assertRaises(ExecutionNotStarted):
            placement_infra_mod.require_host(host_a, bad_fp)

        missing_fp = SimpleNamespace(host_id="host-a", host_fingerprint="")
        with self.assertRaises(ExecutionNotStarted):
            placement_infra_mod.require_host(host_a, missing_fp)

    def test_placement_store_select_existing_and_release_due(self) -> None:
        settings = self._multi_host_settings()
        store = placement_infra_mod.PlacementStore()
        scope = ExecutionScope(workspace_id="ws-1", invocation_id="inv-1", run_id="run-1", worker_task_id="t-1")
        future = utc_now() + timedelta(minutes=10)
        run = ExecutionRun(
            deadline_at=future,
            worker_task_id="t-1",
            access_source="public",
            consumer_id="c-1",
            resource_profile="standard",
            reservation_profiles=("standard",),
        )
        profile = {"fingerprint": "fp-1", "image": settings.opensandbox_image}
        host_a_settings = next(hosts_mod.host_settings(settings))
        host_a_fp = placement_infra_mod.host_fingerprint(host_a_settings)
        pid = placement_infra_mod.placement_id("ws-1", "run-1")

        async def _run():
            db = AsyncMock()
            factory = _fake_session_factory(db)

            # 1. Run missing or expired -> ExecutionNotStarted
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.sessions, "lock_capacity", AsyncMock()),
                patch.object(placement_infra_mod.sessions, "run_for_execution", AsyncMock(return_value=None)),
            ):
                with self.assertRaises(ExecutionNotStarted):
                    await store.select(settings, scope, AsyncMock())

            # 2. Worker task mismatch -> ExecutionBusy
            wrong_run = replace(run, worker_task_id="other-task")
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.sessions, "lock_capacity", AsyncMock()),
                patch.object(placement_infra_mod.sessions, "run_for_execution", AsyncMock(return_value=(wrong_run, profile))),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.select(settings, scope, AsyncMock())

            # 3. Existing placement whose host is no longer configured -> ExecutionNotStarted
            stale_placement = ExecutionPlacement(
                id=pid,
                workspace_id="ws-1",
                run_id="run-1",
                host_id="host-gone",
                host_fingerprint="fp",
                profile_fingerprint="fp-1",
                profiles=["standard"],
                expires_at=future,
            )
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.sessions, "lock_capacity", AsyncMock()),
                patch.object(placement_infra_mod.sessions, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(placement_infra_mod, "require_execution_profile"),
                patch.object(placement_infra_mod.placements, "get", AsyncMock(return_value=stale_placement)),
            ):
                with self.assertRaises(ExecutionNotStarted):
                    await store.select(settings, scope, AsyncMock())

            # 4. Existing released placement -> reactivates on original host
            released_placement = ExecutionPlacement(
                id=pid,
                workspace_id="ws-1",
                run_id="run-1",
                host_id="host-a",
                host_fingerprint=host_a_fp,
                profile_fingerprint="fp-1",
                profiles=["standard"],
                expires_at=future,
                released=True,
            )
            reserve_mock = AsyncMock()
            reactivate_mock = AsyncMock()
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.sessions, "lock_capacity", AsyncMock()),
                patch.object(placement_infra_mod.sessions, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(placement_infra_mod, "require_execution_profile"),
                patch.object(placement_infra_mod.placements, "get", AsyncMock(return_value=released_placement)),
                patch.object(placement_infra_mod.sessions, "capacity_records", AsyncMock(return_value=[])),
                patch.object(placement_infra_mod.placements, "reactivate", reactivate_mock),
            ):
                chosen = await store.select(settings, scope, reserve_mock)
            self.assertEqual(chosen.opensandbox_host_id, "host-a")
            reserve_mock.assert_awaited_once()
            reactivate_mock.assert_awaited_once_with(db, pid)

            # 5. New placement: host-a loaded so host-b tried first; first raises Busy, second succeeds
            cap_rec = SimpleNamespace(
                id="r-1",
                host_id="host-a",
                capacity_reservation={"id": "res-1", "profiles": ["standard", "heavy"]},
            )
            attempts = []

            async def _reserve_second(host, placement, records):
                attempts.append(host.opensandbox_host_id)
                if len(attempts) == 1:
                    raise ExecutionBusy("full", reason="host_capacity")

            create_mock = AsyncMock()
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.sessions, "lock_capacity", AsyncMock()),
                patch.object(placement_infra_mod.sessions, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(placement_infra_mod, "require_execution_profile"),
                patch.object(placement_infra_mod.placements, "get", AsyncMock(return_value=None)),
                patch.object(placement_infra_mod.sessions, "capacity_records", AsyncMock(return_value=[cap_rec])),
                patch.object(placement_infra_mod.placements, "create", create_mock),
            ):
                chosen_new = await store.select(settings, scope, _reserve_second)
            self.assertEqual(attempts[0], "host-b")
            self.assertEqual(chosen_new.opensandbox_host_id, "host-a")
            create_mock.assert_awaited_once()

            # 6. All hosts busy -> raises ExecutionBusy
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.sessions, "lock_capacity", AsyncMock()),
                patch.object(placement_infra_mod.sessions, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(placement_infra_mod, "require_execution_profile"),
                patch.object(placement_infra_mod.placements, "get", AsyncMock(return_value=None)),
                patch.object(placement_infra_mod.sessions, "capacity_records", AsyncMock(return_value=[])),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.select(
                        settings,
                        scope,
                        AsyncMock(side_effect=ExecutionBusy("all busy")),
                    )

            # 7. existing(): None, missing host, valid host
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.placements, "get", AsyncMock(return_value=None)),
            ):
                self.assertIsNone(await store.existing(settings, "ws-1", "run-1"))

            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.placements, "get", AsyncMock(return_value=stale_placement)),
            ):
                with self.assertRaises(ExecutionNotStarted):
                    await store.existing(settings, "ws-1", "run-1")

            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.placements, "get", AsyncMock(return_value=released_placement)),
            ):
                ex = await store.existing(settings, "ws-1", "run-1")
                self.assertEqual(ex.opensandbox_host_id, "host-a")

            # 8. release_due()
            release_mock = AsyncMock()
            prune_mock = AsyncMock()
            with (
                patch.object(placement_infra_mod, "get_session_factory", return_value=factory),
                patch.object(placement_infra_mod.placements, "releasable", AsyncMock(return_value=[released_placement])),
                patch.object(placement_infra_mod.placements, "release", release_mock),
                patch.object(placement_infra_mod.placements, "prune_ephemeral", prune_mock),
            ):
                due = await store.release_due("host-a")
            self.assertEqual(due, [released_placement])
            release_mock.assert_awaited_once_with(db, released_placement.id)
            prune_mock.assert_awaited_once()

        asyncio.run(_run())


class PlacedExecutionAdapterTests(unittest.TestCase):
    def _multi_host_settings(self) -> Settings:
        return _base_settings(
            opensandbox_hosts=(
                hosts_mod.SandboxHost(id="host-a", url="http://host-a:8080", api_key="k-a", max_sandboxes=4),
                hosts_mod.SandboxHost(id="host-b", url="http://host-b:8080", api_key="k-b", max_sandboxes=4),
            )
        )

    def test_placed_execution_all_operations(self) -> None:
        settings = self._multi_host_settings()
        placed = placement_adapter_mod.PlacedExecution(settings)
        host_a, host_b = list(hosts_mod.host_settings(settings))
        future = utc_now() + timedelta(minutes=5)
        pl_a = ExecutionPlacement(
            id="p-a",
            workspace_id="ws-1",
            run_id="run-1",
            host_id="host-a",
            host_fingerprint=placement_infra_mod.host_fingerprint(host_a),
            profile_fingerprint="fp",
            profiles=["standard"],
            expires_at=future,
        )
        pl_missing = replace(pl_a, id="p-miss", host_id="host-gone")
        pl_bad_fp = replace(pl_a, id="p-bad", host_fingerprint="wrong")

        async def _run():
            # Disabled execution fails closed on execute / read_session_file and no-ops on close / reclaim
            disabled = placement_adapter_mod.PlacedExecution(
                _base_settings(opensandbox_url="", opensandbox_api_key="", opensandbox_hosts=())
            )
            with self.assertRaises(ExecutionNotStarted):
                await disabled.execute({"code": "1"}, timeout_seconds=5, max_output_bytes=1024)
            with self.assertRaises(ExecutionNotStarted):
                await disabled.read_session_file("ws-1", "run-1", "/tmp/x", 10)
            await disabled.close_session("ws-1", "run-1")
            await disabled.reclaim_sessions()

            # _reserve delegates to capacity.restore + acquire
            fake_cap = SimpleNamespace(restore=AsyncMock(), acquire=AsyncMock())
            with patch.object(
                placement_adapter_mod,
                "OpenSandboxExecution",
                return_value=SimpleNamespace(capacity=fake_cap),
            ):
                await placed._reserve(host_a, pl_a, [])
            fake_cap.restore.assert_awaited_once()
            fake_cap.acquire.assert_awaited_once()

            # _adapter without run scope -> ExecutionNotStarted
            tok = execution_scope.set(None)
            try:
                with self.assertRaises(ExecutionNotStarted):
                    await placed._adapter()
            finally:
                execution_scope.reset(tok)

            # execute with Run scope: selects adapter, clears waiting hash on all hosts, executes
            fake_redis = _FakeRedis()
            adapter_inst = SimpleNamespace(
                capacity=SimpleNamespace(key="cap-key", _redis=lambda: fake_redis),
                execute=AsyncMock(return_value={"ok": True}),
            )
            tok = execution_scope.set(ExecutionScope(workspace_id="ws-1", invocation_id="i-1", run_id="run-1"))
            try:
                with (
                    patch.object(placed.store, "select", AsyncMock(return_value=host_a)),
                    patch.object(placement_adapter_mod, "OpenSandboxExecution", return_value=adapter_inst),
                ):
                    res = await placed.execute({"command": "echo hi"}, timeout_seconds=10, max_output_bytes=1024)
                self.assertEqual(res, {"ok": True})
                self.assertEqual(len(fake_redis.hdel_calls), 2)
                self.assertEqual(
                    adapter_inst.execute.call_args.args[0]["execution_session"],
                    "agent_run",
                )
            finally:
                execution_scope.reset(tok)

            # execute without Run scope: imports rejected; ephemeral falls back from Busy host-a to host-b
            tok = execution_scope.set(None)
            try:
                with self.assertRaises(ExecutionNotStarted):
                    await placed.execute(
                        {"command": "echo"},
                        timeout_seconds=5,
                        max_output_bytes=1024,
                        imports=[WorkspaceImport(files=[], load=AsyncMock())],
                    )

                call_hosts = []

                def _make_ephemeral(h):
                    call_hosts.append(h.opensandbox_host_id)
                    if h.opensandbox_host_id == "host-a":
                        return SimpleNamespace(execute=AsyncMock(side_effect=ExecutionBusy("busy")))
                    return SimpleNamespace(execute=AsyncMock(return_value={"ok": True, "host": "b"}))

                with patch.object(placement_adapter_mod, "OpenSandboxExecution", side_effect=_make_ephemeral):
                    ephemeral_res = await placed.execute({"code": "print(1)"}, timeout_seconds=5, max_output_bytes=1024)
                self.assertEqual(ephemeral_res["host"], "b")
                self.assertEqual(call_hosts, ["host-a", "host-b"])

                # All hosts busy -> raises ExecutionBusy
                with patch.object(
                    placement_adapter_mod,
                    "OpenSandboxExecution",
                    return_value=SimpleNamespace(execute=AsyncMock(side_effect=ExecutionBusy("all busy"))),
                ):
                    with self.assertRaises(ExecutionBusy):
                        await placed.execute({"code": "print(1)"}, timeout_seconds=5, max_output_bytes=1024)
            finally:
                execution_scope.reset(tok)

            # read_session_file: missing existing -> ExecutionNotStarted; found -> delegates
            with patch.object(placed.store, "existing", AsyncMock(return_value=None)):
                with self.assertRaises(ExecutionNotStarted):
                    await placed.read_session_file("ws-1", "run-1", "/tmp/f", 100)

            read_adapter = SimpleNamespace(read_session_file=AsyncMock(return_value=b"abc"))
            with (
                patch.object(placed.store, "existing", AsyncMock(return_value=host_b)),
                patch.object(placement_adapter_mod, "OpenSandboxExecution", return_value=read_adapter),
            ):
                data = await placed.read_session_file("ws-1", "run-1", "/tmp/f", 100)
            self.assertEqual(data, b"abc")

            # _release_due: handles missing host, valid release, and exception logging
            release_cap = SimpleNamespace(release_reservation=AsyncMock())
            with (
                patch.object(placed.store, "release_due", AsyncMock(return_value=[pl_missing, pl_a, pl_bad_fp])),
                patch.object(
                    placement_adapter_mod,
                    "OpenSandboxExecution",
                    return_value=SimpleNamespace(capacity=release_cap),
                ),
            ):
                await placed._release_due()
            release_cap.release_reservation.assert_awaited_once()

            # close_session: discards waiter on each host, closes existing session, calls _release_due
            close_adapter = SimpleNamespace(
                capacity=SimpleNamespace(discard_waiter=AsyncMock()),
                close_session=AsyncMock(),
            )
            with (
                patch.object(placement_adapter_mod, "OpenSandboxExecution", return_value=close_adapter),
                patch.object(placed.store, "existing", AsyncMock(return_value=host_a)),
                patch.object(placed, "_release_due", AsyncMock()) as mock_rel,
            ):
                await placed.close_session("ws-1", "run-1")
            self.assertEqual(close_adapter.capacity.discard_waiter.await_count, 2)
            close_adapter.close_session.assert_awaited_once_with("ws-1", "run-1")
            mock_rel.assert_awaited_once()

            # reclaim_sessions: calls per host, catches host failure, then calls _release_due
            def _make_reclaim(h):
                if h.opensandbox_host_id == "host-a":
                    return SimpleNamespace(reclaim_sessions=AsyncMock(side_effect=RuntimeError("host down")))
                return SimpleNamespace(reclaim_sessions=AsyncMock())

            with (
                patch.object(placement_adapter_mod, "OpenSandboxExecution", side_effect=_make_reclaim),
                patch.object(placed, "_release_due", AsyncMock()) as mock_rel2,
            ):
                await placed.reclaim_sessions()
            mock_rel2.assert_awaited_once()

        asyncio.run(_run())


# ============================================================
# 3. OpenSandbox Adapter, Lifecycle, Capacity, Sessions, Staging
# ============================================================


class OpenSandboxGapTests(unittest.TestCase):
    def tearDown(self) -> None:
        opensandbox_mod.OpenSandboxExecution._sessions.clear()
        opensandbox_mod.OpenSandboxExecution._capacity_slots.clear()
        opensandbox_mod.OpenSandboxExecution._scope_slots.clear()

    def test_helpers_network_session_key_and_cached_env(self) -> None:
        settings = _base_settings(opensandbox_egress_domains=("example.com",))
        platform = opensandbox_mod.OpenSandboxExecution(settings)

        # _sandbox_http_client
        with patch.object(opensandbox_mod, "shared_async_http_resource", return_value="client") as mock_res:
            self.assertEqual(opensandbox_mod._sandbox_http_client(), "client")
            mock_res.assert_called_once()

        # _cached_environment with empty bootstrap_id
        rec = ExecutionSession(id="s1", environments={"": {"environment_hash": "h"}})
        self.assertIsNone(platform._cached_environment(rec, {"shell": {"bootstrap_id": ""}}))

        # _network_domains: validate_egress_domain ValueError -> ExecutionNotStarted
        with patch.object(opensandbox_mod, "validate_egress_domain", side_effect=ValueError("bad")):
            with self.assertRaises(ExecutionNotStarted):
                platform._network_domains({"network_domains": ["example.com"]})

        # _session_key: integration_cli with extra keys -> ExecutionNotStarted
        with self.assertRaises(ExecutionNotStarted):
            platform._session_key({"integration_cli": {}, "extra": 1}, None)
        with self.assertRaises(ExecutionNotStarted):
            platform._session_key({"execution_session": "bad"}, None)

    def test_execute_view_image_imports_integration_cli_cached_and_cleanup_error(self) -> None:
        settings = _base_settings()
        platform = opensandbox_mod.OpenSandboxExecution(settings)
        scope = ExecutionScope(workspace_id="ws-1", invocation_id="inv-1", run_id="run-1")

        async def _run():
            # view_image without agent_run session -> ExecutionNotStarted
            with self.assertRaises(ExecutionNotStarted):
                await platform.execute(
                    {"view_image": "/workspace/a.png"},
                    timeout_seconds=5,
                    max_output_bytes=1024,
                )

            # view_image with agent_run transforms request via image_request
            with patch.object(platform, "_execute_request", AsyncMock(return_value={"ok": True})) as mock_exec:
                res = await platform.execute(
                    {"view_image": "/workspace/a.png", "execution_session": "agent_run"},
                    timeout_seconds=5,
                    max_output_bytes=1024,
                )
            self.assertEqual(res, {"ok": True})
            self.assertIn("artifact", mock_exec.call_args.args[0])

            # imports without command -> ExecutionNotStarted
            with self.assertRaises(ExecutionNotStarted):
                await platform.execute(
                    {"code": "1", "execution_session": "agent_run"},
                    timeout_seconds=5,
                    max_output_bytes=1024,
                    imports=[WorkspaceImport(files=[], load=AsyncMock())],
                )

            # integration_cli invoke without deliver_cli_credentials -> ExecutionNotStarted
            fake_sandbox = SimpleNamespace(id="sb-cli", destroy=AsyncMock(), close=AsyncMock())

            async def _fake_run_cached(_settings, _sb, job, send_cli):
                return await send_cli(job)

            tok = execution_scope.set(ExecutionScope(workspace_id="ws-1", invocation_id="inv-1"))
            try:
                with (
                    patch.object(platform, "_network_domains", return_value=[]),
                    patch.object(platform, "_create_sandbox", AsyncMock(return_value=fake_sandbox)),
                    patch.object(opensandbox_mod, "run_cached", side_effect=_fake_run_cached),
                    patch.object(lifecycle_mod, "destroy_sandbox", AsyncMock(side_effect=RuntimeError("cleanup boom"))),
                ):
                    with self.assertRaises(ExecutionNotStarted):
                        await platform.execute(
                            {"integration_cli": {"action": "invoke", "brand": "x"}, "limits": {"timeout_ms": 1000}},
                            timeout_seconds=5,
                            max_output_bytes=1024,
                        )
            finally:
                execution_scope.reset(tok)

            # Cached environment returned inside perform() and inside _execute_record()
            rec = ExecutionSession(
                id="s-cache",
                workspace_id="ws-1",
                run_id="run-1",
                sandbox_id="sb-1",
                environments={"env1:boot1": {"environment_hash": "h1", "environment_lock": "l1"}},
                expires_at=utc_now() + timedelta(minutes=5),
            )
            run = ExecutionRun(
                deadline_at=utc_now() + timedelta(minutes=5),
                worker_task_id=None,
                access_source="console",
                consumer_id="u1",
            )
            req = {
                "execution_session": "agent_run",
                "skill_environment": "env1",
                "shell": {"bootstrap_id": "boot1"},
                "expected_environment_hash": "h1",
            }
            # Direct _execute_record cached hit (line 395)
            cached_direct = await platform._execute_record(
                fake_sandbox, rec, req, 5, 1024, opensandbox_mod._RequestProgress()
            )
            self.assertTrue(cached_direct["ok"])
            self.assertEqual(cached_direct["environment_hash"], "h1")

            # Inside perform() cached hit (lines 291-293)
            tok = execution_scope.set(scope)
            try:
                with (
                    patch.object(platform.store, "acquire", AsyncMock(return_value=(rec, run, False, False))),
                    patch.object(platform, "_connect_record", AsyncMock(return_value=(fake_sandbox, False))),
                    patch.object(platform.store, "current", AsyncMock(return_value=True)),
                    patch.object(platform.store, "release", AsyncMock()),
                ):
                    res_cached = await platform.execute(req, timeout_seconds=5, max_output_bytes=1024)
                self.assertEqual(res_cached["environment_hash"], "h1")
            finally:
                execution_scope.reset(tok)

        asyncio.run(_run())

    def test_connect_record_fenced_stale_create_egress_and_read_file(self) -> None:
        settings = _base_settings(opensandbox_max_sandboxes=0)
        platform = opensandbox_mod.OpenSandboxExecution(settings)
        scope = ExecutionScope(workspace_id="ws-1", invocation_id="inv-1", run_id="run-1")
        future = utc_now() + timedelta(minutes=5)

        async def _run():
            # 1. _connect_record: stale cached handle closed, pause_requested resumes & publishes False
            old_sb = SimpleNamespace(id="sb-old", close=AsyncMock())
            new_sb = SimpleNamespace(id="sb-cur", close=AsyncMock(), renew=AsyncMock())
            rec = ExecutionSession(
                id="s-1",
                workspace_id="ws-1",
                run_id="run-1",
                sandbox_id="sb-cur",
                pause_requested=True,
                capacity_token="tok-1",
                expires_at=future,
            )
            platform._sessions[rec.id] = opensandbox_mod._Session(old_sb, future)
            with (
                patch.object(lifecycle_mod, "pause_or_resume", AsyncMock()) as mock_resume,
                patch.object(opensandbox_mod.Sandbox, "connect", AsyncMock(return_value=new_sb)),
                patch.object(platform.store, "publish", AsyncMock()) as mock_pub,
                patch.object(platform.capacity, "renew", AsyncMock()),
            ):
                sb, reset = await platform._connect_record(rec, scope, 10)
            self.assertIs(sb, new_sb)
            self.assertFalse(reset)
            old_sb.close.assert_awaited_once()
            mock_resume.assert_awaited_once_with(platform, rec, pause=False)
            mock_pub.assert_awaited_once_with(rec, scope=scope, pause_requested=False)

            # 2. _connect_record: pause_requested with matching cached sandbox closes it before reconnect
            matching_sb = SimpleNamespace(id="sb-cur", close=AsyncMock(), renew=AsyncMock())
            platform._sessions[rec.id] = opensandbox_mod._Session(matching_sb, future)
            with (
                patch.object(lifecycle_mod, "pause_or_resume", AsyncMock()),
                patch.object(opensandbox_mod.Sandbox, "connect", AsyncMock(return_value=new_sb)),
                patch.object(platform.store, "publish", AsyncMock()),
                patch.object(platform.capacity, "renew", AsyncMock()),
            ):
                await platform._connect_record(rec, scope, 10)
            matching_sb.close.assert_awaited_once()

            # 3. _connect_record: 404 with allow_create=False and closing()=False -> ExecutionBusy
            rec_404 = replace(rec, pause_requested=False)
            not_found = RuntimeError("gone")
            not_found.status_code = 404
            platform._sessions.pop(rec_404.id, None)
            with (
                patch.object(opensandbox_mod.Sandbox, "connect", AsyncMock(side_effect=not_found)),
                patch.object(platform.store, "closing", AsyncMock(return_value=False)),
            ):
                with self.assertRaises(ExecutionBusy):
                    await platform._connect_record(rec_404, scope, 10, allow_create=False)

            # 4. _connect_record: publish failure after _create_sandbox destroys sandbox
            rec_new = replace(rec, sandbox_id=None, creation_pending=False)
            created_sb = SimpleNamespace(id="sb-created", close=AsyncMock())
            with (
                patch.object(platform, "_create_sandbox", AsyncMock(return_value=created_sb)),
                patch.object(platform.store, "publish", AsyncMock(side_effect=RuntimeError("db fail"))),
                patch.object(lifecycle_mod, "destroy_sandbox", AsyncMock()) as mock_destroy,
            ):
                with self.assertRaises(RuntimeError):
                    await platform._connect_record(rec_new, scope, 10)
            mock_destroy.assert_awaited_once()

            # 5. _fenced: guard triggers ExecutionBusy when store.current returns False
            async def _slow_op():
                await asyncio.sleep(5)
                return {"ok": True}

            with (
                patch.object(opensandbox_mod.asyncio, "sleep", AsyncMock(return_value=None)),
                patch.object(platform.store, "current", AsyncMock(return_value=False)),
            ):
                with self.assertRaises(ExecutionBusy):
                    await platform._fenced(rec, scope, _slow_op())

            # _fenced: operation finishes quickly, post-check store.current returns False -> ExecutionBusy
            async def _fast_op():
                return {"ok": True}

            with patch.object(platform.store, "current", AsyncMock(return_value=False)):
                with self.assertRaises(ExecutionBusy):
                    await platform._fenced(rec, scope, _fast_op())

            # 6. _stop_stale_processes error -> ExecutionError
            bad_sb = SimpleNamespace(
                commands=SimpleNamespace(run=AsyncMock(return_value=SimpleNamespace(error="fail", exit_code=1)))
            )
            with self.assertRaises(ExecutionError):
                await platform._stop_stale_processes(bad_sb)

            # 7. _create_sandbox: untracked publish failure releases capacity
            with (
                patch.object(platform.capacity, "acquire", AsyncMock(return_value="slot-1")),
                patch.object(platform.capacity, "release", AsyncMock()) as mock_rel,
                patch.object(platform.store, "publish", AsyncMock(side_effect=RuntimeError("pub-err"))),
            ):
                with self.assertRaises(RuntimeError):
                    await platform._create_sandbox(
                        scope, [], 10, persistent=True, record=rec_new
                    )
            mock_rel.assert_awaited_once()

            # 8. _create_sandbox: warm pool hit patches metadata and allows egress
            warm_sb = SimpleNamespace(
                id="sb-warm",
                patch_metadata=AsyncMock(),
                patch_egress_rules=AsyncMock(),
            )
            with (
                patch.object(platform.capacity, "acquire", AsyncMock(return_value="slot-w")),
                patch.object(pool_mod, "acquire", AsyncMock(return_value=warm_sb)),
                patch.object(platform, "_allow_egress", AsyncMock()) as mock_allow,
                patch.object(platform, "_require_enforcement", AsyncMock()),
            ):
                got = await platform._create_sandbox(
                    scope, ["example.com"], 10, persistent=False
                )
            self.assertIs(got, warm_sb)
            warm_sb.patch_metadata.assert_awaited_once()
            mock_allow.assert_awaited_once_with(warm_sb, ["example.com"])

            # 9. _allow_egress error branches (ExecutionError vs generic Exception)
            eg_sb = SimpleNamespace(
                id="sb-eg",
                patch_egress_rules=AsyncMock(side_effect=ExecutionError("bad policy")),
            )
            with self.assertRaises(ExecutionNotStarted):
                await platform._allow_egress(eg_sb, ["example.com"])

            eg_sb2 = SimpleNamespace(
                id="sb-eg2",
                patch_egress_rules=AsyncMock(side_effect=RuntimeError("net err")),
            )
            with self.assertRaises(ExecutionNotStarted):
                await platform._allow_egress(eg_sb2, ["example.com"])

            # 10. _reconcile_egress generic Exception -> ExecutionNotStarted
            with patch.object(platform, "_read_policy", AsyncMock(side_effect=RuntimeError("boom"))):
                with self.assertRaises(ExecutionNotStarted):
                    await platform._reconcile_egress(eg_sb, ["example.com"])

            # 11. _fetch_policy oversized payload -> ExecutionError
            class _BigResponse:
                async def __aenter__(self):
                    return self

                async def __aexit__(self, *_exc):
                    return False

                def raise_for_status(self):
                    return None

                async def aiter_bytes(self):
                    yield b"x" * 20000

            fake_http = SimpleNamespace(stream=lambda *_a, **_kw: _BigResponse())
            pol_sb = SimpleNamespace(
                id="sb-pol",
                get_endpoint=AsyncMock(return_value=SimpleNamespace(headers={})),
            )
            with patch.object(opensandbox_mod, "_sandbox_http_client", return_value=fake_http):
                with self.assertRaises(ExecutionError):
                    await platform._fetch_policy(pol_sb)

            # 12. read_session_file: disabled, missing scope, reset, not current, oversized, and happy path
            valid_path = f"/tmp/nexaflow-exports/{'a' * 32}/0"
            disabled_plat = opensandbox_mod.OpenSandboxExecution(
                _base_settings(opensandbox_url="", opensandbox_api_key="")
            )
            with self.assertRaises(ExecutionNotStarted):
                await disabled_plat.read_session_file("ws-1", "run-1", valid_path, 100)

            tok = execution_scope.set(None)
            try:
                with self.assertRaises(ExecutionNotStarted):
                    await platform.read_session_file("ws-1", "run-1", valid_path, 100)
            finally:
                execution_scope.reset(tok)

            run_info = ExecutionRun(
                deadline_at=future,
                worker_task_id=None,
                access_source="console",
                consumer_id="u1",
            )

            async def _chunks(items):
                for c in items:
                    yield c

            tok = execution_scope.set(scope)
            try:
                # reset=True + stale=True -> stops stale then raises ExecutionError
                sb_ok = SimpleNamespace(
                    id="sb-r",
                    commands=SimpleNamespace(run=AsyncMock(return_value=SimpleNamespace(error=None, exit_code=0))),
                    files=SimpleNamespace(read_bytes_stream=AsyncMock(return_value=_chunks([b"hello", b" world"]))),
                )
                with (
                    patch.object(platform.store, "acquire_existing", AsyncMock(return_value=(rec, run_info, False, True))),
                    patch.object(platform, "_connect_record", AsyncMock(return_value=(sb_ok, True))),
                    patch.object(platform.store, "release", AsyncMock()),
                ):
                    with self.assertRaises(ExecutionError):
                        await platform.read_session_file("ws-1", "run-1", valid_path, 100)

                # current=False -> ExecutionBusy
                with (
                    patch.object(platform.store, "acquire_existing", AsyncMock(return_value=(rec, run_info, False, False))),
                    patch.object(platform, "_connect_record", AsyncMock(return_value=(sb_ok, False))),
                    patch.object(platform.store, "current", AsyncMock(return_value=False)),
                    patch.object(platform.store, "release", AsyncMock()),
                ):
                    with self.assertRaises(ExecutionBusy):
                        await platform.read_session_file("ws-1", "run-1", valid_path, 100)

                # Happy path reading stream bytes
                with (
                    patch.object(platform.store, "acquire_existing", AsyncMock(return_value=(rec, run_info, False, False))),
                    patch.object(platform, "_connect_record", AsyncMock(return_value=(sb_ok, False))),
                    patch.object(platform.store, "current", AsyncMock(return_value=True)),
                    patch.object(platform.store, "release", AsyncMock()),
                ):
                    content = await platform.read_session_file("ws-1", "run-1", valid_path, 100)
                self.assertEqual(content, b"hello world")

                # Exceeds max_bytes -> ExecutionError
                sb_big = SimpleNamespace(
                    id="sb-r",
                    files=SimpleNamespace(read_bytes_stream=AsyncMock(return_value=_chunks([b"123456"]))),
                )
                with (
                    patch.object(platform.store, "acquire_existing", AsyncMock(return_value=(rec, run_info, False, False))),
                    patch.object(platform, "_connect_record", AsyncMock(return_value=(sb_big, False))),
                    patch.object(platform.store, "current", AsyncMock(return_value=True)),
                    patch.object(platform.store, "release", AsyncMock()),
                ):
                    with self.assertRaises(ExecutionError):
                        await platform.read_session_file("ws-1", "run-1", valid_path, 4)
            finally:
                execution_scope.reset(tok)

        asyncio.run(_run())


class ExecutionLifecycleGapTests(unittest.TestCase):
    def test_matches_checkpoint_pause_resume_reclaim_and_close(self) -> None:
        settings = _base_settings()
        platform = opensandbox_mod.OpenSandboxExecution(settings)
        fp = placement_infra_mod.host_fingerprint(settings)
        prof_fp = lifecycle_mod.execution_profile(settings)["fingerprint"]
        future = utc_now() + timedelta(minutes=10)
        rec = ExecutionSession(
            id="s-1",
            workspace_id="ws-1",
            run_id="run-1",
            host_id=settings.opensandbox_host_id,
            host_fingerprint=fp,
            profile_fingerprint=prof_fp,
            sandbox_id="sb-1",
            capacity_token="tok-1",
            expires_at=future,
        )

        async def _run():
            # 1. _matches_checkpoint
            guest = SimpleNamespace(
                commands=SimpleNamespace(run=AsyncMock(return_value=SimpleNamespace(error=None, exit_code=0))),
                close=AsyncMock(),
            )
            with patch.object(lifecycle_mod.Sandbox, "connect", AsyncMock(return_value=guest)):
                self.assertTrue(await lifecycle_mod._matches_checkpoint(platform, rec, "abc"))
            guest.close.assert_awaited_once()

            # 2. pause_or_resume: pause, resume from paused, running no-op, invalid state error
            mgr = SimpleNamespace(
                pause_sandbox=AsyncMock(),
                resume_sandbox=AsyncMock(),
                get_sandbox_info=AsyncMock(return_value=SimpleNamespace(status=SimpleNamespace(state="Paused"))),
                close=AsyncMock(),
            )
            with patch.object(lifecycle_mod.SandboxManager, "create", AsyncMock(return_value=mgr)):
                await lifecycle_mod.pause_or_resume(platform, rec, pause=True)
                mgr.pause_sandbox.assert_awaited_once_with("sb-1")

                await lifecycle_mod.pause_or_resume(platform, rec, pause=False)
                mgr.resume_sandbox.assert_awaited_once_with("sb-1")

                mgr.get_sandbox_info = AsyncMock(return_value=SimpleNamespace(status=SimpleNamespace(state="Running")))
                await lifecycle_mod.pause_or_resume(platform, rec, pause=False)

                mgr.get_sandbox_info = AsyncMock(return_value=SimpleNamespace(status=SimpleNamespace(state="Stopped")))
                with self.assertRaises(ExecutionError):
                    await lifecycle_mod.pause_or_resume(platform, rec, pause=False)

            # 3. reclaim_idle: mismatched profile, matching checkpoint closes, exception deferred, deadline break
            rec_wrong_prof = replace(rec, id="s-wp", profile_fingerprint="other")
            rec_err = replace(rec, id="s-err")
            with (
                patch.object(
                    platform.store,
                    "idle_candidates",
                    AsyncMock(return_value=[(rec_wrong_prof, 1), (rec, 2), (rec_err, 3)]),
                ),
                patch.object(
                    platform.store,
                    "saved_digest",
                    AsyncMock(side_effect=["digest-1", RuntimeError("db err")]),
                ),
                patch.object(lifecycle_mod, "_matches_checkpoint", AsyncMock(return_value=True)),
                patch.object(platform.store, "close_if_idle", AsyncMock(return_value=True)),
                patch.object(lifecycle_mod, "close_record", AsyncMock()) as mock_close_rec,
            ):
                await lifecycle_mod.reclaim_idle(platform)
            mock_close_rec.assert_awaited_once()

            # reclaim_idle deadline immediately exceeded -> breaks on first check
            with (
                patch.object(platform.store, "idle_candidates", AsyncMock(return_value=[(rec, 1)])),
                patch.object(lifecycle_mod, "CLEANUP_TIMEOUT_SECONDS", -1.0),
            ):
                await lifecycle_mod.reclaim_idle(platform)

            # 4. reclaim_sessions: reclaimable error, due_admissions (ok + error), paginated orphan scan + kill error
            adm_ok = ExecutionPlacement(
                id="adm-1",
                workspace_id="ws-1",
                run_id=None,
                host_id=settings.opensandbox_host_id,
                host_fingerprint=fp,
                profile_fingerprint=prof_fp,
                profiles=["small"],
                expires_at=future,
            )
            adm_bad = replace(adm_ok, id="adm-2", host_fingerprint="wrong")
            old_ts = utc_now() - timedelta(minutes=10)
            info_other_cp = SimpleNamespace(
                id="sb-other",
                metadata={"owner": "nexaflow", "control_plane": "other-cp"},
                created_at=old_ts,
            )
            info_orphan = SimpleNamespace(
                id="sb-orphan",
                metadata={"owner": "nexaflow", "control_plane": fp[:32], "purpose": "run"},
                created_at=old_ts,
            )
            page1 = SimpleNamespace(
                sandbox_infos=[info_other_cp],
                pagination=SimpleNamespace(has_next_page=True),
            )
            page2 = SimpleNamespace(
                sandbox_infos=[info_orphan],
                pagination=SimpleNamespace(has_next_page=False),
            )
            scan_mgr = SimpleNamespace(
                list_sandbox_infos=AsyncMock(side_effect=[page1, page2]),
                kill_sandbox=AsyncMock(side_effect=RuntimeError("kill fail")),
                close=AsyncMock(),
            )
            with (
                patch.object(platform.store, "reclaimable", AsyncMock(return_value=[rec])),
                patch.object(lifecycle_mod, "close_record", AsyncMock(side_effect=RuntimeError("close err"))),
                patch.object(lifecycle_mod, "reclaim_idle", AsyncMock()),
                patch.object(platform.store, "due_admissions", AsyncMock(return_value=[adm_ok, adm_bad])),
                patch.object(platform.capacity, "release_reservation", AsyncMock()) as mock_rel_res,
                patch.object(platform.store, "tracked", AsyncMock(return_value={})),
                patch.object(lifecycle_mod.SandboxManager, "create", AsyncMock(return_value=scan_mgr)),
            ):
                await lifecycle_mod.reclaim_sessions(platform)
            mock_rel_res.assert_awaited_once()
            scan_mgr.kill_sandbox.assert_awaited_once_with("sb-orphan")
            scan_mgr.close.assert_awaited_once()

            # 5. close_record: creation_pending + future expires -> early return; mismatched cached sandbox closed
            rec_pending = replace(rec, sandbox_id=None, creation_pending=True, expires_at=future)
            with patch.object(platform.store, "closing", AsyncMock(return_value=True)):
                await lifecycle_mod.close_record(platform, rec_pending)

            mismatch_sb = SimpleNamespace(id="sb-mismatch", close=AsyncMock())
            platform._sessions[rec.id] = opensandbox_mod._Session(mismatch_sb, future)
            with (
                patch.object(platform.store, "closing", AsyncMock(return_value=True)),
                patch.object(lifecycle_mod, "destroy_sandbox", AsyncMock(return_value=True)),
                patch.object(lifecycle_mod, "record_closed", AsyncMock()),
            ):
                await lifecycle_mod.close_record(platform, rec)
            mismatch_sb.close.assert_awaited_once()

            # 6. record_closed: no sandbox_id with capacity_token releases token
            rec_no_sb = replace(rec, sandbox_id=None, capacity_token="tok-release", capacity_reservation={})
            with (
                patch.object(platform.store, "confirm_deleted", AsyncMock(return_value=True)),
                patch.object(platform.store, "closed", AsyncMock(return_value=True)),
                patch.object(platform.capacity, "release", AsyncMock(return_value=True)) as mock_cap_rel,
            ):
                await lifecycle_mod.record_closed(platform, rec_no_sb)
            mock_cap_rel.assert_awaited_once()

            # 7. _consume_cleanup consumes task exception without unhandled warning
            async def _boom():
                raise RuntimeError("late failure")

            failed_task = asyncio.create_task(_boom())
            await asyncio.wait({failed_task})
            lifecycle_mod._consume_cleanup(failed_task)

        asyncio.run(_run())


class SandboxCapacityGapTests(unittest.TestCase):
    def test_budget_validation_acquire_release_and_waiter(self) -> None:
        # CapacityScope.tracked
        self.assertFalse(capacity_mod.CapacityScope().tracked)
        self.assertTrue(capacity_mod.CapacityScope(workspace_key="ws-1").tracked)

        # Negative budgets
        with self.assertRaises(ValueError):
            capacity_mod.SandboxCapacity(_base_settings(opensandbox_memory_budget_mib=-1))
        with self.assertRaises(ValueError):
            capacity_mod.SandboxCapacity(_base_settings(opensandbox_cpu_budget=-1))

        # Memory / CPU exhausted by warm pool
        with self.assertRaises(ValueError):
            capacity_mod.SandboxCapacity(
                _base_settings(opensandbox_memory_budget_mib=2048, opensandbox_warm_pool_size=1)
            )
        with self.assertRaises(ValueError):
            capacity_mod.SandboxCapacity(
                _base_settings(opensandbox_cpu_budget=2, opensandbox_warm_pool_size=1)
            )

        # Valid budgets
        cap = capacity_mod.SandboxCapacity(
            _base_settings(
                opensandbox_max_sandboxes=4,
                opensandbox_warm_pool_size=1,
                opensandbox_memory_budget_mib=8192,
                opensandbox_cpu_budget=8,
            )
        )
        self.assertEqual(cap.memory_limit, 6144)
        self.assertEqual(cap.cpu_limit, 6)

        scope = capacity_mod.CapacityScope(consumer_key="c-1", workspace_key="ws-1")

        async def _run():
            # Acquire succeeds
            fake_ok = _FakeRedis(eval_results=[1])
            with patch.object(cap, "_redis", return_value=fake_ok):
                token = await cap.acquire(60, scope)
            self.assertIsNotNone(token)

            # Acquire polls once then succeeds
            fake_poll = _FakeRedis(eval_results=[-1, 1])
            with (
                patch.object(cap, "_redis", return_value=fake_poll),
                patch.object(capacity_mod, "ACQUIRE_WAIT_SECONDS", 1.0),
                patch.object(capacity_mod, "ACQUIRE_POLL_SECONDS", 0.001),
            ):
                token2 = await cap.acquire(60, scope)
            self.assertIsNotNone(token2)

            # Acquire fails with host/consumer/workspace reasons
            for code, expected_reason in (
                (-1, "host_capacity"),
                (-2, "consumer_quota"),
                (-3, "workspace_quota"),
            ):
                fake_busy = _FakeRedis(eval_results=[code])
                with patch.object(cap, "_redis", return_value=fake_busy):
                    with self.assertRaises(ExecutionBusy) as exc:
                        await cap.acquire(60, scope)
                    self.assertEqual(exc.exception.reason, expected_reason)

            # Acquire RedisError -> ExecutionNotStarted
            fake_err = _FakeRedis(eval_exc=RedisError("down"))
            with patch.object(cap, "_redis", return_value=fake_err):
                with self.assertRaises(ExecutionNotStarted):
                    await cap.acquire(60, scope)

            # Release (non-reservation) calls zrem on host/consumer/workspace + notify_capacity_released
            fake_rel = _FakeRedis(zrem_result=1)
            with (
                patch.object(cap, "_redis", return_value=fake_rel),
                patch("app.infra.execution.wakeup.notify_capacity_released", AsyncMock()) as mock_wake,
            ):
                await cap.release("tok-1", scope)
            self.assertEqual(len(fake_rel.zrem_calls), 3)
            mock_wake.assert_awaited_once_with(cap)

            # Release RedisError is caught and logged
            fake_rel_err = _FakeRedis(zrem_exc=RedisError("rel-err"))
            with patch.object(cap, "_redis", return_value=fake_rel_err):
                await cap.release("tok-1", scope)

            # discard_waiter normal + RedisError
            fake_dw = _FakeRedis()
            with patch.object(cap, "_redis", return_value=fake_dw):
                await cap.discard_waiter("res-1")
            self.assertEqual(len(fake_dw.hdel_calls), 1)

            fake_dw_err = _FakeRedis(hdel_exc=RedisError("hdel-err"))
            with patch.object(cap, "_redis", return_value=fake_dw_err):
                await cap.discard_waiter("res-1")

        asyncio.run(_run())


class SessionStoreGapTests(unittest.TestCase):
    def test_session_store_branches(self) -> None:
        settings = _base_settings()
        store = sessions_mod.SessionStore()
        scope = ExecutionScope(workspace_id="ws-1", invocation_id="inv-1", run_id="run-1", worker_task_id="w-1")
        now = utc_now()
        future = now + timedelta(minutes=10)
        past = now - timedelta(minutes=1)
        fp = placement_infra_mod.host_fingerprint(settings)
        profile = {"fingerprint": "fp-1", "image": settings.opensandbox_image}
        run = ExecutionRun(deadline_at=future, worker_task_id="w-1", access_source="console", consumer_id="u1")
        sess = ExecutionSession(
            id="sess-1",
            workspace_id="ws-1",
            run_id="run-1",
            host_id=settings.opensandbox_host_id,
            host_fingerprint=fp,
            image=settings.opensandbox_image,
            profile_fingerprint="fp-1",
            state="ready",
            holder="h-1",
            holder_expires_at=future,
            expires_at=future,
        )

        async def _run():
            db = AsyncMock()
            factory = _fake_session_factory(db)

            # 1. current_network_rules
            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod.network_repository, "get", AsyncMock(return_value=SimpleNamespace(rules={"a.com": "allow"}))),
            ):
                self.assertEqual(await store.current_network_rules(), {"a.com": "allow"})

            # 2. admit: lost lease, update_owned False, and intent creation when session is None
            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod.repository, "lock_capacity", AsyncMock()),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=None)),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.admit(settings, sess, scope, AsyncMock())

            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod.repository, "lock_capacity", AsyncMock()),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(sessions_mod.repository, "capacity_records", AsyncMock(return_value=[])),
                patch.object(sessions_mod.repository, "update_owned", AsyncMock(return_value=False)),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.admit(settings, sess, scope, AsyncMock(return_value=("tok", {})))

            intent = ExecutionPlacement(
                id="int-1",
                workspace_id="ws-1",
                run_id=None,
                host_id=settings.opensandbox_host_id,
                host_fingerprint=fp,
                profile_fingerprint="fp-1",
                profiles=["small"],
                expires_at=future,
            )
            create_pl = AsyncMock()
            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod.repository, "lock_capacity", AsyncMock()),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "capacity_records", AsyncMock(return_value=[])),
                patch.object(sessions_mod.placements, "create", create_pl),
            ):
                tok = await store.admit(settings, None, scope, AsyncMock(return_value=("tok-i", {})), intent=intent)
            self.assertEqual(tok, "tok-i")
            create_pl.assert_awaited_once_with(db, intent)

            # 3. acquire: expired session triggers mark_closing -> ExecutionBusy; IntegrityError -> rollback + ExecutionBusy
            expired_sess = replace(sess, expires_at=past)
            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(sessions_mod, "require_execution_profile"),
                patch.object(sessions_mod.repository, "live_session", AsyncMock(return_value=expired_sess)),
                patch.object(sessions_mod.repository, "mark_closing", AsyncMock()) as mock_mc,
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.acquire(settings, scope, 10)
            mock_mc.assert_awaited_once()

            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(sessions_mod, "require_execution_profile"),
                patch.object(sessions_mod.repository, "live_session", AsyncMock(return_value=None)),
                patch.object(sessions_mod.repository, "previous_session", AsyncMock(return_value=None)),
                patch.object(
                    sessions_mod.repository,
                    "create",
                    AsyncMock(side_effect=IntegrityError("dup", {}, Exception("dup"))),
                ),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.acquire(settings, scope, 10)

            # 4. acquire_existing error branches
            with self.assertRaises(ExecutionNotStarted):
                await store.acquire_existing(settings, scope, 10, purpose="other")

            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=None)),
            ):
                with self.assertRaises(ExecutionNotStarted):
                    await store.acquire_existing(settings, scope, 10)

            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(
                    sessions_mod.repository,
                    "run_for_execution",
                    AsyncMock(return_value=(replace(run, worker_task_id="other"), profile)),
                ),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.acquire_existing(settings, scope, 10)

            for bad_sess, expected_err in (
                (replace(sess, state="closing"), ExecutionBusy),
                (replace(sess, expires_at=past), ExecutionNotStarted),
                (replace(sess, image="other-image"), ExecutionNotStarted),
            ):
                with (
                    patch.object(sessions_mod, "get_session_factory", return_value=factory),
                    patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                    patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=(run, profile))),
                    patch.object(sessions_mod, "require_execution_profile"),
                    patch.object(sessions_mod.repository, "live_session", AsyncMock(return_value=bad_sess)),
                ):
                    with self.assertRaises(expected_err):
                        await store.acquire_existing(settings, scope, 10)

            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(sessions_mod, "require_execution_profile"),
                patch.object(sessions_mod.repository, "live_session", AsyncMock(return_value=sess)),
                patch.object(sessions_mod.repository, "claim", AsyncMock(return_value=False)),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.acquire_existing(settings, scope, 10)

            # 5. publish: lost scope lease and update_owned False
            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=None)),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.publish(sess, scope=scope, state="ready")

            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod.repository, "update_owned", AsyncMock(return_value=False)),
            ):
                with self.assertRaises(ExecutionBusy):
                    await store.publish(sess, state="ready")

            # 6. current(): valid -> extends holder_expires_at
            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.repository, "run_for_execution", AsyncMock(return_value=(run, profile))),
                patch.object(sessions_mod.repository, "get", AsyncMock(return_value=sess)),
                patch.object(sessions_mod.repository, "update_owned", AsyncMock(return_value=True)),
            ):
                self.assertTrue(await store.current(sess, scope))

            # 7. release_admission, due_admissions, reservation_held
            rel_pl = AsyncMock()
            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod.placements, "release", rel_pl),
            ):
                await store.release_admission("int-1")
            rel_pl.assert_awaited_once_with(db, "int-1")

            with patch.object(placement_infra_mod.PlacementStore, "release_due", AsyncMock(return_value=[intent])):
                self.assertEqual(await store.due_admissions("host-a"), [intent])

            with (
                patch.object(sessions_mod, "get_session_factory", return_value=factory),
                patch.object(sessions_mod, "database_now", AsyncMock(return_value=now)),
                patch.object(sessions_mod.placements, "get", AsyncMock(return_value=intent)),
            ):
                self.assertTrue(await store.reservation_held("int-1"))

        asyncio.run(_run())


class ExecutionStagingGapTests(unittest.TestCase):
    def test_staging_validation_and_skill_mounts(self) -> None:
        # _project_prefix invalid
        with self.assertRaises(staging_mod.WorkspaceImportRejected):
            staging_mod._project_prefix("", "work")
        with self.assertRaises(staging_mod.WorkspaceImportRejected):
            staging_mod._project_prefix("p1", "invalid")

        # prepare_restore with both project and files
        with self.assertRaises(staging_mod.WorkspaceImportRejected):
            staging_mod.prepare_restore(
                {"restore_project_files": {"project_id": "p1", "role": "work", "files": {}}, "restore_files": {}},
                set(),
            )

        # _batches invalid size (0 for non-role, negative, or > MAX_BATCH_BYTES)
        plan_zero = WorkspaceImport(files=[("id1", "a.txt", 0)], load=AsyncMock())
        with self.assertRaises(staging_mod.WorkspaceImportRejected):
            list(staging_mod._batches(plan_zero, set()))

        # _encode missing/mismatched content
        with self.assertRaises(staging_mod.WorkspaceImportRejected):
            staging_mod._encode([("id1", "a.txt", 5)], {"id1": b"hi"})

        # _package_root invalid environment & _package_files non-dict
        with self.assertRaises(ExecutionNotStarted):
            staging_mod._package_root({"skill_environment": "not-32-hex"})
        with self.assertRaises(ExecutionNotStarted):
            staging_mod._package_files({"files": ["not-a-dict"]})

        # prepare_package skill_mounts validation & mounting/dedup
        with self.assertRaises(ExecutionNotStarted):
            staging_mod.prepare_package({"skill_mounts": ["bad"]}, set())
        with self.assertRaises(ExecutionNotStarted):
            staging_mod.prepare_package({"skill_mounts": {"BAD_NAME": {}}}, set())

        staged: set[str] = set()
        encoded = base64.b64encode(b"print(1)").decode("ascii")
        req = {"skill_mounts": {"my-skill": {"run.py": encoded}}}
        job_req, entries, pkg_key = staging_mod.prepare_package(req, staged)
        self.assertNotIn("skill_mounts", job_req)
        self.assertIsNone(pkg_key)
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0].path, "/skills/my-skill/run.py")
        # Second call skips already staged mount
        _, entries2, _ = staging_mod.prepare_package(req, staged)
        self.assertEqual(entries2, [])

        # import_workspace error handling: ExecutionBusy, ExecutionNotStarted, generic ExecutionError
        rec = ExecutionSession(id="s-1", staged_packages=[])

        async def _run():
            plan_busy = WorkspaceImport(
                files=[("id1", "a.txt", 2)],
                load=AsyncMock(side_effect=ExecutionBusy("busy")),
            )
            with self.assertRaises(ExecutionBusy):
                await staging_mod.import_workspace([plan_busy], rec, AsyncMock())

            plan_ok = WorkspaceImport(
                files=[("id1", "a.txt", 2)],
                load=AsyncMock(return_value={"id1": b"ok"}),
            )
            with self.assertRaises(ExecutionNotStarted):
                await staging_mod.import_workspace(
                    [plan_ok], rec, AsyncMock(side_effect=ExecutionNotStarted("ns"))
                )
            with self.assertRaises(ExecutionNotStarted):
                await staging_mod.import_workspace(
                    [plan_ok], rec, AsyncMock(side_effect=ExecutionError("generic"))
                )

        asyncio.run(_run())


# ============================================================
# 4. Config: Settings & Execution Hosts
# ============================================================


class ConfigValidationGapTests(unittest.TestCase):
    def test_execution_hosts_parse_and_settings(self) -> None:
        self.assertEqual(hosts_mod.parse_hosts("   "), ())

        raw = json.dumps(
            [
                {
                    "id": "host-a",
                    "url": "https://a.example.com/",
                    "api_key_env": "TEST_OSB_KEY_A",
                    "max_sandboxes": 6,
                    "memory_budget_mib": 4096,
                    "cpu_budget": 4,
                }
            ]
        )
        with patch.dict(os.environ, {"TEST_OSB_KEY_A": "secret-a"}):
            parsed = hosts_mod.parse_hosts(raw)
        self.assertEqual(len(parsed), 1)
        self.assertEqual(parsed[0].url, "https://a.example.com")
        self.assertEqual(parsed[0].api_key, "secret-a")

        s = _base_settings(opensandbox_hosts=parsed)
        derived = list(hosts_mod.host_settings(s))
        self.assertEqual(len(derived), 1)
        self.assertEqual(derived[0].opensandbox_host_id, "host-a")
        self.assertEqual(derived[0].opensandbox_max_sandboxes, 6)

        # Invalid host payloads
        bad_payloads = [
            "not-json",
            "[]",
            json.dumps([{"id": "a", "url": "http://a", "api_key_env": "K", "extra": 1}]),
            json.dumps([{"id": "a", "url": "http://a", "api_key_env": "bad_lower"}]),
            json.dumps([{"id": "a", "url": "http://a", "api_key_env": "MISSING_HOST_KEY_XYZ"}]),
            json.dumps([{"id": "a", "url": "http://a", "api_key_env": "TEST_OSB_KEY_A", "max_sandboxes": 0}]),
            json.dumps([{"id": 123, "url": "http://a", "api_key_env": "TEST_OSB_KEY_A"}]),
        ]
        with patch.dict(os.environ, {"TEST_OSB_KEY_A": "secret-a"}):
            for payload in bad_payloads:
                with self.assertRaises(RuntimeError):
                    hosts_mod.parse_hosts(payload)

    def test_settings_validate_branches(self) -> None:
        # Positive concurrency / queue wait
        with self.assertRaises(ValueError):
            _base_settings(run_concurrency=0).validate()
        with self.assertRaises(ValueError):
            _base_settings(run_queue_wait_seconds=0).validate()

        # opensandbox_hosts validation: duplicate/bad IDs, warm pool, missing key/capacity, valid multi-host
        h_good = hosts_mod.SandboxHost(id="host-a", url="http://host-a:8080", api_key="k1", max_sandboxes=2)
        h_dup = hosts_mod.SandboxHost(id="host-a", url="http://host-b:8080", api_key="k2", max_sandboxes=2)
        with self.assertRaises(RuntimeError):
            _base_settings(opensandbox_hosts=(h_good, h_dup)).validate()
        with self.assertRaises(RuntimeError):
            _base_settings(
                opensandbox_hosts=(hosts_mod.SandboxHost(id="host-a", url="http://host-a:8080", api_key="", max_sandboxes=2),)
            ).validate()
        _base_settings(opensandbox_hosts=(h_good,)).validate()

        # searxng_url invalid and non-HTTPS in production
        with self.assertRaises(RuntimeError):
            _base_settings(searxng_url="http://search.local?q=1").validate()
        with self.assertRaises(RuntimeError):
            _base_settings(
                environment="production",
                public_app_url="https://app.example.com",
                opensandbox_url="https://sb.example.com",
                opensandbox_image=f"nexaflow/sandbox@sha256:{'a' * 64}",
                searxng_url="http://search.example.com",
            ).validate()

        # Remaining RuntimeError checks in Settings.validate
        invalid_cases = [
            {"celery_broker_url": ""},
            {"public_app_url": "ftp://example.com"},
            {"public_app_url": "http://example.com/subpath"},
            {"bootstrap_admin_password": "NexaFlow@123.."},
            {"agent_shell_max_turns": 0},
            {"agent_shell_max_tool_calls": 0},
            {"agent_shell_run_timeout_seconds": 0},
            {"opensandbox_url": "http://127.0.0.1:badport"},
            {"opensandbox_image": "bad image with spaces"},
            {
                "environment": "production",
                "public_app_url": "https://app.example.com",
                "opensandbox_url": "https://sb.example.com",
                "opensandbox_image": "nexaflow/sandbox:latest",
            },
            {"opensandbox_egress_domains": ("EXAMPLE.COM",)},
            {"opensandbox_command_network": "bogus"},
            {"opensandbox_command_network": "allowlist", "opensandbox_command_domains": ()},
            {"opensandbox_command_network": "allowlist", "opensandbox_command_domains": ("*.example.com",)},
            {"opensandbox_memory_budget_mib": -1},
            {"opensandbox_max_sandboxes_per_workspace": 9},
            {"db_pool_size": 0},
            {"db_max_overflow": -1},
            {"db_pool_recycle": -1},
            {"jwt_expires_minutes": 0},
            {"refresh_token_expires_days": 0},
        ]
        for kwargs in invalid_cases:
            with self.assertRaises(RuntimeError, msg=f"Expected RuntimeError for {kwargs}"):
                _base_settings(**kwargs).validate()


# ============================================================
# 5. Workflow Templates & Execution Idle Repository
# ============================================================


class WorkflowTemplatesGapTests(unittest.TestCase):
    def test_tracker_limits_child_and_context_limits(self) -> None:
        # _VariableTracker.visit_Filter and visit_Call direct invocation
        tracker = wf_templates._VariableTracker(wf_templates._ENV)
        self.assertIsNone(tracker.visit_Filter(None, None))
        self.assertIsNone(tracker.visit_Call(None, None))

        # template_variables catches TemplateError from tracker.visit
        wf_templates.template_variables.cache_clear()
        with patch.object(wf_templates._VariableTracker, "visit", side_effect=TemplateError("boom")):
            with self.assertRaises(ValueError):
                wf_templates.template_variables("{{ x }}")
        wf_templates.template_variables.cache_clear()

        # _set_process_limits on linux (non-darwin)
        with (
            patch.object(wf_templates.os, "name", "posix"),
            patch.object(wf_templates.sys, "platform", "linux"),
            patch("resource.setrlimit") as mock_rlimit,
        ):
            wf_templates._set_process_limits()
            self.assertEqual(mock_rlimit.call_count, 3)

        # _set_process_limits on Windows (nt) with mocked win32 modules
        fake_win32api = SimpleNamespace(GetCurrentProcess=lambda: 99)
        fake_limits = {"BasicLimitInformation": {"LimitFlags": 0}}
        fake_win32job = SimpleNamespace(
            CreateJobObject=lambda *_a: "job-handle",
            JobObjectExtendedLimitInformation=9,
            JOB_OBJECT_LIMIT_PROCESS_MEMORY=0x100,
            QueryInformationJobObject=lambda *_a: fake_limits,
            SetInformationJobObject=MagicMock(),
            AssignProcessToJobObject=MagicMock(),
        )
        with (
            patch.object(wf_templates.os, "name", "nt"),
            patch.dict(sys.modules, {"win32api": fake_win32api, "win32job": fake_win32job}),
        ):
            handle = wf_templates._set_process_limits()
            self.assertEqual(handle, "job-handle")
            fake_win32job.AssignProcessToJobObject.assert_called_once_with("job-handle", 99)

        # _child() success and output limit exceeded
        payload = json.dumps(["Hello {{ name }}", {"name": "World"}]).encode("utf-8")
        fake_in = SimpleNamespace(buffer=io.BytesIO(payload))
        fake_out = SimpleNamespace(buffer=io.BytesIO())
        with (
            patch.object(wf_templates, "_set_process_limits", return_value=None),
            patch.object(wf_templates.sys, "stdin", fake_in),
            patch.object(wf_templates.sys, "stdout", fake_out),
        ):
            wf_templates._child()
        self.assertEqual(fake_out.buffer.getvalue(), b"Hello World")

        fake_in_big = SimpleNamespace(buffer=io.BytesIO(payload))
        fake_out_big = SimpleNamespace(buffer=io.BytesIO())
        with (
            patch.object(wf_templates, "_set_process_limits", return_value=None),
            patch.object(wf_templates, "MAX_OUTPUT_BYTES", 4),
            patch.object(wf_templates.sys, "stdin", fake_in_big),
            patch.object(wf_templates.sys, "stdout", fake_out_big),
        ):
            with self.assertRaises(ValueError):
                wf_templates._child()

        # render_template UTF-8 byte-length overflow check (line 174):
        # len(part) fits in limit, but len(part.encode("utf-8")) exceeds limit
        with patch.object(wf_templates, "MAX_CONTEXT_BYTES", 30):
            with self.assertRaises(ValueError):
                wf_templates.render_template("{{ a }}", {"a": "中" * 9})


class ExecutionIdleRepoGapTests(unittest.TestCase):
    def test_saved_digest_branches(self) -> None:
        session = ExecutionSession(id="s-1", workspace_id="ws-1", run_id="run-1")
        run_ok = SimpleNamespace(id="run-1", workspace_id="ws-1")
        run_other_ws = SimpleNamespace(id="run-1", workspace_id="ws-2")

        async def _run():
            db = AsyncMock()

            # 1. Run missing or workspace mismatch -> None
            db.get = AsyncMock(return_value=None)
            self.assertIsNone(await idle_repo.saved_digest(db, session))
            db.get = AsyncMock(return_value=run_other_ws)
            self.assertIsNone(await idle_repo.saved_digest(db, session))

            # 2. Project state version missing / path mismatch -> None
            db.get = AsyncMock(return_value=run_ok)
            state = SimpleNamespace(project_id="proj-1", file_heads={"a.py": "v1", "b.py": "v2"})
            with (
                patch.object(idle_repo, "get_run_state", AsyncMock(return_value=state)),
                patch.object(idle_repo, "version_metadata", AsyncMock(return_value={})),
            ):
                self.assertIsNone(await idle_repo.saved_digest(db, session))

            # 3. Valid project work + deleted files + too many total files (> 128) -> None
            v1 = SimpleNamespace(path="a.py", deleted=False, role="work", content_hash="h1")
            v2 = SimpleNamespace(path="b.py", deleted=True, role="work", content_hash="h2")
            many_outputs = [(f"art-{i}", f"f{i}.txt", 10) for i in range(130)]
            with (
                patch.object(idle_repo, "get_run_state", AsyncMock(return_value=state)),
                patch.object(idle_repo, "version_metadata", AsyncMock(return_value={"v1": v1, "v2": v2})),
                patch.object(idle_repo, "list_conversation_files", AsyncMock(return_value=many_outputs)),
            ):
                self.assertIsNone(await idle_repo.saved_digest(db, session))

            # 4. Outputs with missing digest -> None
            outputs = [("art-1", "out.txt", 10)]
            db.execute = AsyncMock(return_value=SimpleNamespace(all=lambda: []))
            with (
                patch.object(idle_repo, "get_run_state", AsyncMock(return_value=state)),
                patch.object(idle_repo, "version_metadata", AsyncMock(return_value={"v1": v1, "v2": v2})),
                patch.object(idle_repo, "list_conversation_files", AsyncMock(return_value=outputs)),
            ):
                self.assertIsNone(await idle_repo.saved_digest(db, session))

            # 5. Outputs with valid digest -> deterministic sha256
            db.execute = AsyncMock(return_value=SimpleNamespace(all=lambda: [("art-1", "h-out")]))
            with (
                patch.object(idle_repo, "get_run_state", AsyncMock(return_value=state)),
                patch.object(idle_repo, "version_metadata", AsyncMock(return_value={"v1": v1, "v2": v2})),
                patch.object(idle_repo, "list_conversation_files", AsyncMock(return_value=outputs)),
            ):
                digest = await idle_repo.saved_digest(db, session)
            expected = hashlib.sha256(
                json.dumps({"outputs/out.txt": "h-out", "project/a.py": "h1"}, sort_keys=True).encode()
            ).hexdigest()
            self.assertEqual(digest, expected)

        asyncio.run(_run())


# ============================================================
# 6. Celery Task Entrypoints & Task Runtime Shutdown
# ============================================================


class CeleryTaskJobsGapTests(unittest.TestCase):
    def test_task_entrypoints(self) -> None:
        settings = _base_settings()

        # execution/jobs.py
        with (
            patch.object(execution_jobs.Settings, "from_env", return_value=settings),
            patch.object(execution_jobs, "configure_task_worker") as mock_cfg,
            patch.object(execution_jobs, "wake_resource_waiters", return_value="coro"),
            patch.object(
                execution_jobs,
                "run_task_async",
                return_value=([("r1", "unified"), ("r2", "legacy")], ["inv-1"]),
            ),
            patch.object(execution_jobs.run_agent_job, "apply_async") as mock_agent_apply,
            patch.object(execution_jobs.run_tool_invocation_job, "apply_async") as mock_tool_apply,
        ):
            execution_jobs.wake_resource_waiters_job()
        mock_cfg.assert_called_once_with(settings)
        self.assertEqual(mock_agent_apply.call_count, 2)
        mock_agent_apply.assert_any_call(args=("r1", "unified"), queue="agents-v2")
        mock_agent_apply.assert_any_call(args=("r2", "legacy"), queue="agents-legacy")
        mock_tool_apply.assert_called_once_with(args=("inv-1",))

        # mcp/jobs.py
        with (
            patch.object(mcp_jobs.Settings, "from_env", return_value=settings),
            patch.object(mcp_jobs, "configure_task_worker"),
            patch.object(mcp_jobs, "recover_revocations", new=MagicMock(return_value="coro1")),
            patch.object(mcp_jobs, "recover_remote_task_cancellations", new=MagicMock(return_value="coro2")),
            patch.object(mcp_jobs, "run_task_async") as mock_run_mcp,
        ):
            mcp_jobs.recover_mcp_revocations_job()
            mcp_jobs.recover_mcp_tasks_job()
        self.assertEqual(mock_run_mcp.call_count, 2)

        # automations/jobs.py
        with (
            patch.object(automation_jobs.Settings, "from_env", return_value=settings),
            patch.object(automation_jobs, "configure_task_worker"),
            patch.object(automation_jobs, "dispatch_execution_by_id", new=MagicMock(return_value="coro")),
            patch.object(automation_jobs, "run_task_async") as mock_run_auto,
        ):
            automation_jobs.dispatch_automation_execution_job("exec-1")
        mock_run_auto.assert_called_once_with("coro")

        # agents/jobs.py
        with (
            patch.object(agent_jobs.Settings, "from_env", return_value=settings),
            patch.object(agent_jobs, "configure_task_worker"),
            patch.object(agent_jobs, "dispatch_waiting_runs", new=MagicMock(return_value="coro")),
            patch.object(agent_jobs, "run_task_async") as mock_run_agent,
        ):
            agent_jobs.wake_agent_runs_job()
        mock_run_agent.assert_called_once_with("coro")

        # memories/jobs.py
        with (
            patch.object(memory_jobs.Settings, "from_env", return_value=settings),
            patch.object(memory_jobs, "configure_task_worker"),
            patch.object(memory_jobs, "extract_memories", new=MagicMock(return_value="coro")),
            patch.object(memory_jobs, "run_task_async") as mock_run_mem,
        ):
            memory_jobs.extract_user_memories_job("job-1")
        mock_run_mem.assert_called_once_with("coro")

    def test_close_task_http_clients_shutdown_paths(self) -> None:
        orig_loop = tasks_runtime._event_loop
        orig_pid = tasks_runtime._event_loop_process_id
        try:
            # No running loop -> returns immediately
            tasks_runtime._event_loop = None
            tasks_runtime._event_loop_process_id = None
            tasks_runtime.close_task_http_clients()

            # Running loop -> closes clients cleanly
            fake_loop = SimpleNamespace(is_running=lambda: True)
            tasks_runtime._event_loop = fake_loop
            tasks_runtime._event_loop_process_id = os.getpid()

            ok_future = MagicMock()
            ok_future.result.return_value = None
            with (
                patch.object(tasks_runtime, "close_http_clients", return_value="coro"),
                patch.object(tasks_runtime.asyncio, "run_coroutine_threadsafe", return_value=ok_future),
            ):
                tasks_runtime.close_task_http_clients()
            ok_future.result.assert_called_once_with(timeout=5)

            # Failure during close -> cancels future and logs error
            bad_future = MagicMock()
            bad_future.result.side_effect = RuntimeError("shutdown timeout")
            with (
                patch.object(tasks_runtime, "close_http_clients", return_value="coro"),
                patch.object(tasks_runtime.asyncio, "run_coroutine_threadsafe", return_value=bad_future),
                patch.object(tasks_runtime, "log_error") as mock_log,
            ):
                tasks_runtime.close_task_http_clients()
            bad_future.cancel.assert_called_once()
            mock_log.assert_called_once()
        finally:
            tasks_runtime._event_loop = orig_loop
            tasks_runtime._event_loop_process_id = orig_pid


if __name__ == "__main__":
    unittest.main()
