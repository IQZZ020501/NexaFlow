"""Pure unit tests for the platform feature (moved from the former tests/unit.py).

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.platform.unit
"""
import tests.support  # noqa: F401  (sets required env before app imports)

"""Pure unit tests for business services.

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.unit
"""

import asyncio
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException

from app.application.resource_folders.service import (
    descendant_folder_ids,
    move_resource,
)
from app.domain.analytics.services import (
    MEMBER_TREND_LIMIT,
    AnalyticsPeriod,
    _build_frequent_questions,
    _build_member_trends,
    _collect_member_usage,
)
from app.entities.analytics import (
    WorkspaceAnalyticsMemberDay,
    WorkspaceAnalyticsQuestionGroup,
)
from app.entities.resource_folders.models import ResourceFolder
from app.schemas.resource_folders.contracts import ResourceFolderMoveRequest


def expect_http_error(callback, status_code: int) -> None:
    try:
        callback()
    except HTTPException as exc:
        assert exc.status_code == status_code, exc.status_code
        return
    raise AssertionError("expected HTTPException")

def payload_with(**fields):
    return SimpleNamespace(model_dump=lambda: fields)

def test_resource_folder_descendants_cover_nested_children() -> None:
    folders = [
        ResourceFolder(id="parent", parent_id=None),
        ResourceFolder(id="child", parent_id="parent"),
        ResourceFolder(id="grandchild", parent_id="child"),
        ResourceFolder(id="sibling", parent_id=None),
    ]
    assert descendant_folder_ids(folders, "parent") == {
        "parent",
        "child",
        "grandchild",
    }


def test_resource_folder_rejects_moving_builtin_tools() -> None:
    db = SimpleNamespace(commit=AsyncMock())
    set_resources_folder = AsyncMock()

    async def move_builtin_tool() -> HTTPException:
        with (
            patch(
                "app.application.resource_folders.service.require_managed_tool",
                new=AsyncMock(return_value=SimpleNamespace(kind="builtin")),
            ),
            patch(
                "app.application.resource_folders.service.repository.set_resources_folder",
                new=set_resources_folder,
            ),
        ):
            try:
                await move_resource(
                    db,
                    "workspace-1",
                    ResourceFolderMoveRequest(
                        resource_type="tool",
                        resource_id="builtin-tool-1",
                        folder_id=None,
                    ),
                    SimpleNamespace(id="admin-1", is_global_admin=False),
                    "admin",
                )
            except HTTPException as exc:
                return exc
        raise AssertionError("expected HTTPException")

    error = asyncio.run(move_builtin_tool())

    assert error.status_code == 422
    assert error.detail == "Built-in tools cannot be moved."
    set_resources_folder.assert_not_awaited()
    db.commit.assert_not_awaited()


def test_team_to_response() -> None:
    from app.domain.teams.services import team_to_response
    from app.entities.teams.models import Team

    team = Team(
        id="team-1",
        workspace_id="ws-1",
        name="Research",
        description="desc",
        status="active",
        is_default=True,
    )
    response = team_to_response(team)
    assert response.name == "Research"
    assert response.status == "active"
    assert response.is_default is True

def test_workspace_daily_quota_uses_shanghai_day_boundary() -> None:
    from datetime import UTC, datetime

    from app.application.governance.service import enforce_workspace_run_quota

    db = object()
    count_runs = AsyncMock(return_value=0)
    with (
        patch(
            "app.application.governance.service.utc_now",
            return_value=datetime(2026, 9, 5, 16, 30, tzinfo=UTC),
        ),
        patch(
            "app.application.governance.service.workspace_governance_repository.get",
            new=AsyncMock(return_value=SimpleNamespace(
                daily_run_limit=10, alert_threshold_percent=80
            )),
        ),
        patch(
            "app.application.governance.service.governance_repository.daily_run_count",
            new=count_runs,
        ),
    ):
        asyncio.run(enforce_workspace_run_quota(db, "workspace-1"))

    count_runs.assert_awaited_once_with(
        db,
        "workspace-1",
        datetime(2026, 9, 5, 16, tzinfo=UTC),
    )


def test_message_stream_releases_reader_at_lifetime_limit() -> None:
    from app.application.announcements.live import stream_message_updates

    reader = SimpleNamespace(available=True, read=AsyncMock(), close=AsyncMock())

    async def wait_for_event(**_kwargs):
        await asyncio.sleep(0.05)
        return []

    reader.read.side_effect = wait_for_event

    async def consume() -> list:
        with patch(
            "app.application.announcements.live.build_announcement_live_stream_reader",
            return_value=reader,
        ):
            return [
                update
                async for update in stream_message_updates(
                    object(),
                    workspace_id=None,
                    global_after=None,
                    workspace_after=None,
                    max_lifetime_seconds=0.01,
                )
            ]

    assert asyncio.run(consume()) == []
    reader.close.assert_awaited_once()


def test_workspace_analytics_member_trends() -> None:
    period = AnalyticsPeriod(
        from_date=date(2026, 8, 1),
        to_date=date(2026, 8, 4),
        previous_from_date=date(2026, 7, 29),
        previous_to_date=date(2026, 8, 1),
    )

    days = [
        WorkspaceAnalyticsMemberDay(date(2026, 8, 1), "u-1", "Alice", 1, 100),
        WorkspaceAnalyticsMemberDay(date(2026, 8, 2), "u-1", "Alice", 1, 250),
    ]
    days.extend(
        WorkspaceAnalyticsMemberDay(
            date(2026, 8, 2), f"u-extra-{index:02d}", f"User {index:02d}", 1, 100 - index
        )
        for index in range(21)
    )
    series = _build_member_trends(_collect_member_usage(days), period)
    assert len(series) == MEMBER_TREND_LIMIT
    assert series[0].user_id == "u-1"
    assert series[0].name == "Alice"
    assert series[0].total_runs == 2
    assert series[0].total_tokens == 350
    assert [(p.date, p.runs, p.total_tokens) for p in series[0].daily] == [
        (date(2026, 8, 1), 1, 100),
        (date(2026, 8, 2), 1, 250),
        (date(2026, 8, 3), 0, 0),
    ]
    assert series[1].user_id == "u-extra-00"
    assert series[-1].user_id == "u-extra-18"
    assert all(item.user_id not in {"u-public", "u-api"} for item in series)


async def test_workspace_analytics_question_groups() -> None:
    latest_at = datetime(2026, 8, 2, tzinfo=UTC)

    async def groups():
        yield WorkspaceAnalyticsQuestionGroup(" STRASSE\t Status ", 2, latest_at, "r-1")
        yield WorkspaceAnalyticsQuestionGroup("Straße Status", 1, latest_at, "r-2")
        yield WorkspaceAnalyticsQuestionGroup("Another question", 2, latest_at, "r-3")
        yield WorkspaceAnalyticsQuestionGroup("\u3000\t", 10, latest_at, "r-4")

    questions = await _build_frequent_questions(groups())
    assert [(item.question, item.count, item.latest_at) for item in questions] == [
        ("Straße Status", 3, latest_at)
    ]


def test_audit_retention_policy_and_cleanup() -> None:
    from app.domain.audit.services import (
        cleanup_expired_audit_logs,
        get_audit_retention_policy,
        update_audit_retention_policy,
    )
    from app.entities.audit import AuditRetentionSettings

    fixed_now = datetime(2026, 11, 26, 8, 0, tzinfo=UTC)
    actor = SimpleNamespace(id="admin-1", username="admin", name="Admin")

    async def exercise() -> None:
        db = SimpleNamespace(commit=AsyncMock())

        with patch(
            "app.domain.audit.services.audit_repository.get_retention_settings",
            new=AsyncMock(return_value=None),
        ):
            default_policy = await get_audit_retention_policy(db)
            assert default_policy.retention_days is None
            assert default_policy.updated_at is None

        saved_row = AuditRetentionSettings(
            retention_days=90,
            updated_by_user_id="admin-1",
            created_at=fixed_now,
            updated_at=fixed_now,
        )
        add_mock = AsyncMock()
        with (
            patch(
                "app.domain.audit.services.audit_repository.get_retention_settings",
                new=AsyncMock(return_value=None),
            ),
            patch(
                "app.domain.audit.services.audit_repository.save_retention_settings",
                new=AsyncMock(return_value=saved_row),
            ) as save_mock,
            patch(
                "app.domain.audit.services.audit_repository.add",
                new=lambda session, entity: add_mock.call_args_list.append((session, entity)),
            ),
        ):
            updated = await update_audit_retention_policy(db, actor, 90)
            assert updated.retention_days == 90
            save_mock.assert_awaited_once_with(
                db,
                retention_days=90,
                updated_by_user_id="admin-1",
            )
            db.commit.assert_awaited_once()
            assert len(add_mock.call_args_list) == 1
            logged = add_mock.call_args_list[0][1]
            assert logged.action == "audit.retention.update"
            assert logged.details == {
                "previous_retention_days": None,
                "retention_days": 90,
            }

        # Keep-all policy must not issue deletes.
        db_keep_all = SimpleNamespace(commit=AsyncMock())
        with (
            patch(
                "app.domain.audit.services.audit_repository.get_retention_settings",
                new=AsyncMock(return_value=AuditRetentionSettings(retention_days=None)),
            ),
            patch(
                "app.domain.audit.services.workspace_governance.list_retention_workspace_ids",
                new=AsyncMock(return_value=[]),
            ),
            patch(
                "app.domain.audit.services.audit_repository.delete_audit_logs_before",
                new=AsyncMock(return_value=999),
            ) as delete_mock,
        ):
            assert await cleanup_expired_audit_logs(db_keep_all) == 0
            delete_mock.assert_not_awaited()
            db_keep_all.commit.assert_not_awaited()

        # Finite retention deletes across batches until below batch_size.
        db_cleanup = SimpleNamespace(commit=AsyncMock())
        with (
            patch(
                "app.domain.audit.services.utc_now",
                return_value=fixed_now,
            ),
            patch(
                "app.domain.audit.services.audit_repository.get_retention_settings",
                new=AsyncMock(return_value=AuditRetentionSettings(retention_days=30)),
            ),
            patch(
                "app.domain.audit.services.workspace_governance.list_retention_workspace_ids",
                new=AsyncMock(return_value=[]),
            ),
            patch(
                "app.domain.audit.services.audit_repository.delete_audit_logs_before",
                new=AsyncMock(side_effect=[2, 1]),
            ) as delete_mock,
        ):
            deleted = await cleanup_expired_audit_logs(
                db_cleanup,
                batch_size=2,
                max_batches=5,
            )
            assert deleted == 3
            assert delete_mock.await_count == 2
            expected_cutoff = fixed_now - timedelta(days=30)
            for call in delete_mock.await_args_list:
                assert call.args == (db_cleanup, expected_cutoff)
                assert call.kwargs == {"batch_size": 2}
            assert db_cleanup.commit.await_count == 2

        with (
            patch("app.domain.audit.services.utc_now", return_value=fixed_now),
            patch(
                "app.domain.audit.services.audit_repository.get_retention_settings",
                new=AsyncMock(return_value=None),
            ),
            patch(
                "app.domain.audit.services.workspace_governance.list_retention_workspace_ids",
                new=AsyncMock(return_value=["workspace-1"]),
            ),
            patch(
                "app.domain.audit.services.workspace_governance.get",
                new=AsyncMock(return_value=SimpleNamespace(retention_days=7)),
            ),
            patch(
                "app.domain.audit.services.audit_repository.delete_audit_logs_before",
                new=AsyncMock(return_value=2),
            ) as delete_mock,
        ):
            assert await cleanup_expired_audit_logs(db_cleanup, batch_size=2) == 2
            delete_mock.assert_awaited_once_with(
                db_cleanup, fixed_now - timedelta(days=7),
                batch_size=2, workspace_id="workspace-1",
            )

    asyncio.run(exercise())


def test_audit_and_system_log_search_escape_wildcards_and_cleanup_system_logs() -> None:
    from datetime import datetime, timedelta, timezone
    from unittest.mock import AsyncMock, patch

    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.application.audit.system_logs import cleanup_expired_system_logs
    from app.domain.audit.models import AuditLog
    from app.infra.db.repositories.audit import repository as audit_repo
    from app.infra.db.repositories.audit import system_logs as system_log_repo
    from app.infra.observability.system_log import SystemLog

    async def exercise() -> None:
        engine = create_async_engine("sqlite+aiosqlite:///:memory:")
        async with engine.begin() as conn:
            await conn.run_sync(AuditLog.__table__.create)
            await conn.run_sync(SystemLog.__table__.create)
        session_factory = async_sessionmaker(engine, expire_on_commit=False)

        now = datetime(2026, 6, 1, tzinfo=timezone.utc)
        old_time = now - timedelta(days=120)
        recent_time = now - timedelta(days=5)

        async with session_factory() as db:
            db.add_all(
                [
                    AuditLog(
                        id="a-literal",
                        actor_user_id="u-literal",
                        actor_username="100%_ops",
                        actor_name="Ops % User",
                        action="secret_key.rotate",
                        resource_type="key",
                        resource_id="k1",
                        resource_name="100% key",
                        details={},
                        created_at=recent_time,
                    ),
                    AuditLog(
                        id="a-other",
                        actor_user_id="u-other",
                        actor_username="100xops",
                        actor_name="Normal User",
                        action="user.login",
                        resource_type="user",
                        resource_id="u1",
                        resource_name="plain",
                        details={},
                        created_at=recent_time,
                    ),
                    SystemLog(
                        id="s-old",
                        level="error",
                        event="old_event",
                        message="100% disk",
                        path="/api/v1/old",
                        username="u_1",
                        details={},
                        created_at=old_time,
                    ),
                    SystemLog(
                        id="s-recent-literal",
                        level="error",
                        event="recent_50%_err",
                        message="match % literal",
                        path="/api/v1/x_y",
                        username="u_1",
                        details={},
                        created_at=recent_time,
                    ),
                    SystemLog(
                        id="s-recent-other",
                        level="error",
                        event="recent_other",
                        message="ordinary message",
                        path="/api/v1/xy",
                        username="u1",
                        details={},
                        created_at=recent_time,
                    ),
                ]
            )
            await db.commit()

            percent_audit = await audit_repo.list_audit_logs(db, 20, search="100%")
            assert [row.id for row in percent_audit] == ["a-literal"]
            underscore_actor = await audit_repo.list_audit_logs(db, 20, actor="100%_")
            assert [row.id for row in underscore_actor] == ["a-literal"]

            percent_sys = await system_log_repo.list_system_logs(db, 20, search="50%")
            assert [row.id for row in percent_sys] == ["s-recent-literal"]
            underscore_sys = await system_log_repo.list_system_logs(db, 20, search="x_y")
            assert [row.id for row in underscore_sys] == ["s-recent-literal"]

            with patch("app.application.audit.system_logs.utc_now", return_value=now):
                deleted = await cleanup_expired_system_logs(
                    db, retention_days=90, batch_size=10
                )
            assert deleted == 1
            remaining = await system_log_repo.list_system_logs(db, 20)
            assert {row.id for row in remaining} == {"s-recent-literal", "s-recent-other"}

        # Bounded loop with AsyncMock session
        mock_db = SimpleNamespace(commit=AsyncMock())
        with patch.object(
            system_log_repo, "delete_system_logs_before", new=AsyncMock(return_value=0)
        ):
            assert await cleanup_expired_system_logs(mock_db) == 0
            mock_db.commit.assert_not_awaited()
        await engine.dispose()

    asyncio.run(exercise())


def main() -> None:
    test_resource_folder_descendants_cover_nested_children()
    test_resource_folder_rejects_moving_builtin_tools()
    test_team_to_response()
    test_workspace_daily_quota_uses_shanghai_day_boundary()
    test_message_stream_releases_reader_at_lifetime_limit()
    test_workspace_analytics_member_trends()
    asyncio.run(test_workspace_analytics_question_groups())
    test_audit_retention_policy_and_cleanup()
    test_audit_and_system_log_search_escape_wildcards_and_cleanup_system_logs()
    print("PLATFORM_UNIT_OK")


if __name__ == "__main__":
    main()
