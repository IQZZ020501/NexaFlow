"""Focused unit/mock tests closing coverage gaps in automations, projects, identity, and memories."""

from __future__ import annotations

import asyncio
import hashlib
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from zoneinfo import ZoneInfo

import tests.support  # noqa: F401
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from tests.support import settings as build_settings

from app.application.automations import agent_tools, scheduler
from app.application.automations import service as auto_service
from app.application.identity import (
    enterprise as enterprise_service,
)
from app.application.identity import (
    invitations as invitation_service,
)
from app.application.identity import (
    service as identity_service,
)
from app.application.identity import (
    sessions as session_service,
)
from app.application.memories import (
    extraction as memory_extraction,
)
from app.application.memories import (
    interests as memory_interests,
)
from app.application.memories import (
    service as memory_service,
)
from app.application.projects import (
    chat as project_chat,
)
from app.application.projects import (
    dependencies as project_deps,
)
from app.application.projects import (
    runtime as project_runtime,
)
from app.application.projects import (
    service as project_service,
)
from app.domain.automations import (
    AUTOMATION_STATUS_ACTIVE,
    AUTOMATION_STATUS_COMPLETED,
    AUTOMATION_STATUS_PAUSED,
    EXECUTION_DISPATCH_DISPATCHED,
    EXECUTION_DISPATCH_PENDING,
    EXECUTION_DISPATCH_QUEUED,
    EXECUTION_DISPATCH_REJECTED,
    EXECUTION_DISPATCH_SKIPPED,
    MAX_WEBHOOK_PAYLOAD_BYTES,
    build_execution_input_snapshot,
    compute_next_schedule_at,
    resolve_due_schedule_slot,
    sign_webhook_payload,
    validate_input_config,
    validate_trigger_config,
    verify_webhook_signature,
)
from app.domain.memories.interests import MAX_INTERESTS, InterestSignal
from app.domain.memories.services import MAX_MEMORIES
from app.domain.projects.services import ProjectFileConflict
from app.entities.agents import Agent, AgentPublicationVersion, AgentRun
from app.entities.automations import Automation, AutomationExecution
from app.entities.defaults import to_app_timezone, utc_now
from app.entities.identity.enterprise import (
    EnterpriseIdentity,
    EnterpriseIdentityConnection,
    EnterpriseLoginState,
)
from app.entities.identity.invitations import WorkspaceInvitation
from app.entities.identity.user import User
from app.entities.memories import MemoryPreferences, UserInterest, UserMemory
from app.entities.projects import (
    AgentProject,
    ChatConversation,
    ChatProject,
    ProjectFileVersion,
    ProjectRunState,
)
from app.infra.execution.network import NODE_PACKAGE_DOMAINS, PYTHON_PACKAGE_DOMAINS
from app.infra.security.agent_rate_limit import (
    WebhookRateLimitExceeded,
    WebhookRateLimitUnavailable,
)
from app.infra.security.auth import hash_password
from app.ports.enterprise_identity import ExternalPrincipal
from app.ports.execution import (
    ExecutionError,
    ExecutionNotStarted,
    ExecutionScope,
    execution_scope,
)
from app.ports.llm import ModelProviderStatusError
from app.schemas.automations import (
    AutomationNotificationPreferences,
    AutomationUpdateRequest,
)
from app.schemas.identity.contracts import UserUpdateRequest
from app.schemas.identity.invitations import WorkspaceInvitationAcceptRequest
from app.schemas.memories import InterestUpdateRequest, MemoryWriteRequest
from app.schemas.workflows.contracts import WorkflowFormSubmitRequest

BJ = ZoneInfo("Asia/Shanghai")


class _FakeDB:
    def __init__(self) -> None:
        self.commits = 0
        self.rollbacks = 0
        self.expired = 0

    async def commit(self) -> None:
        self.commits += 1

    async def rollback(self) -> None:
        self.rollbacks += 1

    def expire_all(self) -> None:
        self.expired += 1

    @asynccontextmanager
    async def begin_nested(self):
        yield

    async def __aenter__(self) -> _FakeDB:
        return self

    async def __aexit__(self, exc_type, exc, tb) -> None:
        return None


def _session_factory(db: _FakeDB | None = None):
    target = db or _FakeDB()

    def factory():
        return target

    return factory


def _integrity_error() -> IntegrityError:
    return IntegrityError("INSERT", {}, Exception("unique constraint"))


def _assert_raises(exc_type, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except exc_type as exc:
        return exc
    raise AssertionError(f"Expected {exc_type.__name__} to be raised")


async def _assert_raises_async(exc_type, coro):
    try:
        await coro
    except exc_type as exc:
        return exc
    raise AssertionError(f"Expected {exc_type.__name__} to be raised")


def _make_user(
    user_id: str = "u-1",
    *,
    is_active: bool = True,
    password_hash: str = "hash",
    is_global_admin: bool = False,
) -> User:
    return User(
        id=user_id,
        username=f"user_{user_id}",
        email=f"{user_id}@example.com",
        name=f"User {user_id}",
        password_hash=password_hash,
        is_active=is_active,
        is_global_admin=is_global_admin,
    )


def _make_automation(**overrides) -> Automation:
    defaults = dict(
        id="auto-1",
        workspace_id="ws-1",
        owner_user_id="u-1",
        name="Auto",
        target_app_id="agent-1",
        target_app_type="agent",
        target_version_number=1,
        publication_version_id="pv-1",
        trigger_type="daily",
        trigger_config={"hour": 9, "minute": 0, "timezone": "Asia/Shanghai"},
        input_config={"mode": "text", "text": "Run task"},
        status=AUTOMATION_STATUS_ACTIVE,
        config_revision=1,
    )
    defaults.update(overrides)
    return Automation(**defaults)


def _make_execution(**overrides) -> AutomationExecution:
    defaults = dict(
        id="exec-1",
        workspace_id="ws-1",
        automation_id="auto-1",
        owner_user_id="u-1",
        trigger_source="schedule",
        dedup_key="schedule:1:2026-11-24T01:00:00+00:00",
        config_revision=1,
        dispatch_status=EXECUTION_DISPATCH_QUEUED,
        frozen_input={"mode": "text", "goal": "Run task", "extra_inputs": {}},
        frozen_config={
            "target_app_id": "agent-1",
            "target_app_type": "agent",
            "publication_version_id": "pv-1",
            "workflow_version_id": None,
            "target_version_number": 1,
            "approval_mode": "ask_risky",
            "name": "Auto",
            "notification_config": {},
        },
    )
    defaults.update(overrides)
    return AutomationExecution(**defaults)


# ---------------------------------------------------------------------------
# 1. Domain Automations: webhook.py, schedule.py, inputs.py
# ---------------------------------------------------------------------------


def test_domain_webhook_gaps() -> None:
    now = datetime(2026, 11, 24, 12, 0, tzinfo=UTC)
    ts = str(int(now.timestamp()))
    # Invalid timestamp (non-digit) -> L64
    _assert_raises(
        ValueError,
        verify_webhook_signature,
        secret="s",
        timestamp_header="not-a-ts",
        signature_header="sha256=" + "a" * 64,
        event_id_header="evt-1",
        raw_body=b"{}",
        now_utc=now,
    )
    # Missing sha256= prefix -> L72
    _assert_raises(
        ValueError,
        verify_webhook_signature,
        secret="s",
        timestamp_header=ts,
        signature_header="md5=" + "a" * 64,
        event_id_header="evt-1",
        raw_body=b"{}",
        now_utc=now,
    )
    # Malformed hex digest -> L77
    _assert_raises(
        ValueError,
        verify_webhook_signature,
        secret="s",
        timestamp_header=ts,
        signature_header="sha256=" + "z" * 64,
        event_id_header="evt-1",
        raw_body=b"{}",
        now_utc=now,
    )


def test_domain_schedule_gaps() -> None:
    # _as_utc naive datetime -> L13, _parse_once_run_at trailing Z -> L23
    cfg_once = validate_trigger_config("once", {"run_at": "2026-11-25T14:00:00Z"})
    naive_after = datetime(2026, 11, 25, 13, 0, 0)
    assert compute_next_schedule_at("once", cfg_once, after_utc=naive_after) is not None

    # _parse_once_run_at invalid type -> L26
    _assert_raises(ValueError, validate_trigger_config, "once", {"run_at": 12345})
    # _validate_int_field bool & out-of-range -> L36, L38
    _assert_raises(ValueError, validate_trigger_config, "daily", {"hour": True, "minute": 0})
    _assert_raises(ValueError, validate_trigger_config, "daily", {"hour": 24, "minute": 0})
    # weekly empty weekdays -> L76
    _assert_raises(
        ValueError,
        validate_trigger_config,
        "weekly",
        {"hour": 8, "minute": 0, "weekdays": []},
    )
    # unsupported trigger_type -> L100
    _assert_raises(ValueError, validate_trigger_config, "cron", {})

    # compute_next_schedule_at weekly empty weekdays -> L138
    _assert_raises(
        ValueError,
        compute_next_schedule_at,
        "weekly",
        {"hour": 8, "minute": 0, "weekdays": []},
        after_utc=datetime(2026, 11, 24, 0, 0, tzinfo=UTC),
    )
    # compute_next_schedule_at weekly impossible weekday returns None -> L148
    assert (
        compute_next_schedule_at(
            "weekly",
            {"hour": 8, "minute": 0, "weekdays": [9]},
            after_utc=datetime(2026, 11, 24, 0, 0, tzinfo=UTC),
        )
        is None
    )
    # compute_next_schedule_at unsupported trigger_type -> L150
    _assert_raises(
        ValueError,
        compute_next_schedule_at,
        "cron",
        {"hour": 8, "minute": 0},
        after_utc=datetime(2026, 11, 24, 0, 0, tzinfo=UTC),
    )

    # resolve_due_schedule_slot not yet due -> L169
    _assert_raises(
        ValueError,
        resolve_due_schedule_slot,
        "daily",
        {"hour": 9, "minute": 0},
        datetime(2026, 11, 25, 0, 0, tzinfo=UTC),
        datetime(2026, 11, 24, 0, 0, tzinfo=UTC),
    )
    # daily latest_bj < start_bj -> L185
    start_bj = datetime(2026, 11, 24, 9, 0, tzinfo=BJ).astimezone(UTC)
    now_bj = datetime(2026, 11, 24, 9, 30, tzinfo=BJ).astimezone(UTC)
    latest, missed, _ = resolve_due_schedule_slot(
        "daily", {"hour": 10, "minute": 0}, start_bj, now_bj
    )
    assert latest == start_bj and missed == 0

    # weekly empty weekdays -> L197
    _assert_raises(
        ValueError,
        resolve_due_schedule_slot,
        "weekly",
        {"hour": 8, "minute": 0, "weekdays": []},
        start_bj,
        now_bj,
    )
    # weekly latest_bj < start_bj -> L215
    mon_start = datetime(2026, 11, 23, 8, 0, tzinfo=BJ).astimezone(UTC)
    mon_now = datetime(2026, 11, 23, 9, 0, tzinfo=BJ).astimezone(UTC)
    w_latest, w_missed, _ = resolve_due_schedule_slot(
        "weekly", {"hour": 23, "minute": 0, "weekdays": [1]}, mon_start, mon_now
    )
    assert w_latest == mon_start and w_missed == 0

    # weekly extra_days > 0 -> L220-222
    start_mon = datetime(2026, 11, 16, 8, 0, tzinfo=BJ).astimezone(UTC)
    now_fri = datetime(2026, 11, 27, 9, 0, tzinfo=BJ).astimezone(UTC)
    w2_latest, w2_missed, _ = resolve_due_schedule_slot(
        "weekly", {"hour": 8, "minute": 0, "weekdays": [1, 3, 5]}, start_mon, now_fri
    )
    assert w2_latest.astimezone(BJ) == datetime(2026, 11, 27, 8, 0, tzinfo=BJ)
    assert w2_missed == 5

    # resolve_due_schedule_slot unsupported trigger_type -> L231
    _assert_raises(
        ValueError,
        resolve_due_schedule_slot,
        "cron",
        {"hour": 8, "minute": 0},
        start_bj,
        now_bj,
    )


def test_domain_inputs_gaps() -> None:
    # _render_template dict/list value -> L32
    snap = build_execution_input_snapshot(
        {"mode": "text", "webhook_prompt_template": "Payload: {{data}}"},
        webhook_payload={"data": {"k": 1}},
    )
    assert '{"k": 1}' in snap["goal"]

    # validate_input_config error branches -> L43, L47, L49, L52, L62, L66, L75, L82, L90
    _assert_raises(ValueError, validate_input_config, {"mode": "xml"})
    norm = validate_input_config({"mode": "json", "text": None})
    assert norm["text"] == ""
    _assert_raises(ValueError, validate_input_config, {"mode": "text", "text": 123})
    _assert_raises(
        ValueError, validate_input_config, {"mode": "text", "text": "a" * 4001}
    )
    _assert_raises(
        ValueError, validate_input_config, {"mode": "json", "json_payload": [1, 2]}
    )
    _assert_raises(
        ValueError,
        validate_input_config,
        {"mode": "json", "json_payload": {"big": "x" * (256 * 1024 + 10)}},
    )
    _assert_raises(
        ValueError,
        validate_input_config,
        {"mode": "text", "webhook_input_path": "bad path!"},
    )
    _assert_raises(
        ValueError,
        validate_input_config,
        {"mode": "text", "webhook_prompt_template": "x" * 4001},
    )
    _assert_raises(ValueError, validate_input_config, {"mode": "text"})

    # build_execution_input_snapshot non-dict webhook payload -> L113
    _assert_raises(
        ValueError,
        build_execution_input_snapshot,
        {"mode": "json"},
        webhook_payload="not-a-dict",  # type: ignore[arg-type]
    )
    # missing webhook_input_path -> L119
    _assert_raises(
        ValueError,
        build_execution_input_snapshot,
        {"mode": "text", "webhook_input_path": "nested.missing"},
        webhook_payload={"nested": {}},
    )
    # json mode picking candidate key -> L159-160
    snap_cand = build_execution_input_snapshot(
        {"mode": "json", "json_payload": {"message": "Alert body"}}
    )
    assert snap_cand["goal"] == "Alert body"

    # json mode empty payload -> L165
    snap_empty = build_execution_input_snapshot({"mode": "json"})
    assert snap_empty["goal"] == "Execute scheduled task"

    # text mode with text + non-str webhook payload -> L174-175
    snap_txt_wh = build_execution_input_snapshot(
        {"mode": "text", "text": "Handle"},
        webhook_payload={"count": 3},
    )
    assert "```json" in snap_txt_wh["goal"]

    # json mode with text + json_payload -> L182-183
    snap_json_txt = build_execution_input_snapshot(
        {"mode": "json", "text": "Run job", "json_payload": {"env": "prod"}}
    )
    assert "```json" in snap_json_txt["goal"]


# ---------------------------------------------------------------------------
# 2. Application Automations: agent_tools.py
# ---------------------------------------------------------------------------


async def test_agent_tools_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    actor = _make_user("u-1")
    run = AgentRun(
        id="run-1",
        workspace_id="ws-1",
        agent_id="agent-1",
        consumer_id="u-1",
        execution_user_id="u-1",
        access_source="console",
        agent_publication_version_id="pv-1",
    )

    # _changes invalid trigger config -> L78-79
    _assert_raises(
        ValueError,
        agent_tools._changes,
        {"trigger_type": "daily", "hour": 99, "minute": 0},
    )

    # _preview create_automation when version is None -> L102
    with patch.object(
        auto_service,
        "_resolve_target_binding",
        new=AsyncMock(return_value=(Agent(id="agent-1", name="A"), None, None, 1)),
    ):
        await _assert_raises_async(
            ValueError,
            agent_tools._preview(
                db,
                run,
                actor,
                "create_automation",
                {"name": "A", "prompt": "p", "trigger_type": "daily", "hour": 9, "minute": 0},
            ),
        )

    # _preview private scope with missing/wrong version -> L140
    now = utc_now()
    private_item = SimpleNamespace(
        id="auto-1",
        name="Auto",
        target_app_name="A",
        target_version_number=1,
        is_personal_mailbox=False,
        updated_at=now,
        status=AUTOMATION_STATUS_ACTIVE,
        publication_scope="private",
        publication_version_id="pv-1",
        trigger_type="daily",
        input_config=SimpleNamespace(mode="text"),
    )
    with (
        patch.object(auto_service, "get_automation_detail", new=AsyncMock(return_value=private_item)),
        patch.object(
            agent_tools.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            agent_tools._preview(db, run, actor, "pause_automation", {"automation_id": "auto-1"}),
        )
        assert exc.status_code == 404

    # _preview update_automation webhook non-name change -> L146
    webhook_item = SimpleNamespace(
        id="auto-1",
        name="Auto",
        target_app_name="A",
        target_version_number=1,
        is_personal_mailbox=False,
        updated_at=now,
        status=AUTOMATION_STATUS_ACTIVE,
        publication_scope="workspace",
        publication_version_id="pv-1",
        trigger_type="webhook",
        input_config=SimpleNamespace(mode="text"),
    )
    with patch.object(auto_service, "get_automation_detail", new=AsyncMock(return_value=webhook_item)):
        await _assert_raises_async(
            ValueError,
            agent_tools._preview(
                db,
                run,
                actor,
                "update_automation",
                {"automation_id": "auto-1", "prompt": "new prompt"},
            ),
        )

    # _preview update_automation prompt on json input_config -> L150
    json_item = SimpleNamespace(
        id="auto-1",
        name="Auto",
        target_app_name="A",
        target_version_number=1,
        is_personal_mailbox=False,
        updated_at=now,
        status=AUTOMATION_STATUS_ACTIVE,
        publication_scope="workspace",
        publication_version_id="pv-1",
        trigger_type="daily",
        input_config=SimpleNamespace(mode="json"),
    )
    with patch.object(auto_service, "get_automation_detail", new=AsyncMock(return_value=json_item)):
        await _assert_raises_async(
            ValueError,
            agent_tools._preview(
                db,
                run,
                actor,
                "update_automation",
                {"automation_id": "auto-1", "prompt": "new prompt"},
            ),
        )

    # _preview completed automation pause/resume -> L155
    completed_item = SimpleNamespace(
        id="auto-1",
        name="Auto",
        target_app_name="A",
        target_version_number=1,
        is_personal_mailbox=False,
        updated_at=now,
        status=AUTOMATION_STATUS_COMPLETED,
        publication_scope="workspace",
        publication_version_id="pv-1",
        trigger_type="once",
        input_config=SimpleNamespace(mode="text"),
    )
    with patch.object(auto_service, "get_automation_detail", new=AsyncMock(return_value=completed_item)):
        await _assert_raises_async(
            ValueError,
            agent_tools._preview(db, run, actor, "resume_automation", {"automation_id": "auto-1"}),
        )

    # _apply unsupported operation -> L218
    owned = _make_automation(updated_at=now, status=AUTOMATION_STATUS_ACTIVE)
    with patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=owned)):
        await _assert_raises_async(
            ValueError,
            agent_tools._apply(
                db,
                run,
                actor,
                "bogus_op",
                {
                    "automation_id": "auto-1",
                    "updated_at": to_app_timezone(now).isoformat(),
                    "status": AUTOMATION_STATUS_ACTIVE,
                },
                cfg,
            ),
        )

    # dispatch_automation_tool forbidden when can_manage_automations is False -> L225
    with patch.object(agent_tools, "can_manage_automations", return_value=False):
        exc = await _assert_raises_async(
            HTTPException,
            agent_tools.dispatch_automation_tool(
                db, run, "list_automations", {"offset": 0}, cfg, preview=True
            ),
        )
        assert exc.status_code == 403

    # dispatch_automation_tool inactive/missing actor -> L230
    with (
        patch.object(agent_tools, "can_manage_automations", return_value=True),
        patch.object(agent_tools.users, "get_user_by_id", new=AsyncMock(return_value=None)),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            agent_tools.dispatch_automation_tool(
                db, run, "list_automations", {"offset": 0}, cfg, preview=True
            ),
        )
        assert exc.status_code == 403


# ---------------------------------------------------------------------------
# 3. Application Automations: scheduler.py
# ---------------------------------------------------------------------------


async def test_scheduler_gaps() -> None:
    cfg = build_settings()
    now = datetime(2026, 11, 24, 10, 0, tzinfo=UTC)

    # _materialize_due_schedule_execution inactive / missing -> L67-68
    db = _FakeDB()
    with (
        patch.object(scheduler, "get_session_factory", return_value=_session_factory(db)),
        patch.object(scheduler.automation_repository, "get_automation", new=AsyncMock(return_value=None)),
    ):
        assert await scheduler._materialize_due_schedule_execution("auto-1", now) is None
        assert db.rollbacks == 1

    # _materialize_due_schedule_execution not yet due -> L76-77
    db = _FakeDB()
    future_auto = _make_automation(next_run_at=now + timedelta(hours=1))
    with (
        patch.object(scheduler, "get_session_factory", return_value=_session_factory(db)),
        patch.object(
            scheduler.automation_repository, "get_automation", new=AsyncMock(return_value=future_auto)
        ),
    ):
        assert await scheduler._materialize_due_schedule_execution("auto-1", now) is None
        assert db.rollbacks == 1

    # _materialize_due_schedule_execution existing dedup_key (once & daily) -> L92-100
    for trig, tcfg in [
        ("once", {"run_at": "2026-11-24T17:00:00+08:00", "timezone": "Asia/Shanghai"}),
        ("daily", {"hour": 17, "minute": 0, "timezone": "Asia/Shanghai"}),
    ]:
        db = _FakeDB()
        auto = _make_automation(
            trigger_type=trig,
            trigger_config=tcfg,
            next_run_at=datetime(2026, 11, 24, 9, 0, tzinfo=UTC),
        )
        existing = _make_execution(id=f"ex-{trig}")
        with (
            patch.object(scheduler, "get_session_factory", return_value=_session_factory(db)),
            patch.object(
                scheduler.automation_repository, "get_automation", new=AsyncMock(return_value=auto)
            ),
            patch.object(
                scheduler.automation_repository,
                "get_execution_by_dedup_key",
                new=AsyncMock(return_value=existing),
            ),
            patch.object(scheduler.automation_repository, "save_automation", new=AsyncMock()),
        ):
            res = await scheduler._materialize_due_schedule_execution("auto-1", now)
            assert res == f"ex-{trig}"
            if trig == "once":
                assert auto.status == AUTOMATION_STATUS_COMPLETED
                assert auto.next_run_at is None
            else:
                assert auto.next_run_at is not None

    # _materialize_due_schedule_execution IntegrityError fallback -> L134-139
    db = _FakeDB()
    auto = _make_automation(next_run_at=datetime(2026, 11, 24, 1, 0, tzinfo=UTC))
    fallback = _make_execution(id="ex-fb")
    with (
        patch.object(scheduler, "get_session_factory", return_value=_session_factory(db)),
        patch.object(
            scheduler.automation_repository, "get_automation", new=AsyncMock(return_value=auto)
        ),
        patch.object(
            scheduler.automation_repository,
            "get_execution_by_dedup_key",
            new=AsyncMock(side_effect=[None, fallback]),
        ),
        patch.object(
            scheduler.automation_repository,
            "create_execution",
            new=AsyncMock(side_effect=_integrity_error()),
        ),
    ):
        assert await scheduler._materialize_due_schedule_execution("auto-1", now) == "ex-fb"

    # recover_pending_automation_executions exception handling -> L172-174
    db = _FakeDB()
    with (
        patch.object(scheduler, "get_session_factory", return_value=_session_factory(db)),
        patch.object(
            scheduler.automation_repository,
            "list_recoverable_execution_ids",
            new=AsyncMock(return_value=["exec-err"]),
        ),
        patch.object(
            scheduler, "dispatch_execution_by_id", new=AsyncMock(side_effect=RuntimeError("boom"))
        ),
    ):
        assert await scheduler.recover_pending_automation_executions(cfg) == []

    # _wait_token_for_run awaiting_input without node_id -> L188
    run_input = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        status="awaiting_input",
        checkpoint={"workflow_engine": {"step_count": 3}},
    )
    assert await scheduler._wait_token_for_run(db, run_input) == "input:3"

    # _wait_token_for_run awaiting_approval with empty pending_ids -> L202
    run_appr = AgentRun(id="r-2", workspace_id="ws-1", status="awaiting_approval", checkpoint={})
    with patch.object(
        scheduler.tool_repository, "list_tool_invocations", new=AsyncMock(return_value=[])
    ):
        assert await scheduler._wait_token_for_run(db, run_appr) == "approval"

    # reconcile_automation_notifications branches -> L220, L225-226, L231-235, L278-282, L285-289
    ex_no_auto = _make_execution(id="e1", automation_id="a1")
    ex_closed = _make_execution(id="e2", automation_id="a2", notification_closed=True)
    ex_inactive_user = _make_execution(id="e3", automation_id="a3", owner_user_id="u-dead")
    ex_no_run = _make_execution(
        id="e4",
        automation_id="a4",
        run_id="missing-run",
        dispatch_status=EXECUTION_DISPATCH_DISPATCHED,
    )
    ex_child_run = _make_execution(
        id="e5",
        automation_id="a5",
        run_id="child-run",
        dispatch_status=EXECUTION_DISPATCH_DISPATCHED,
    )
    auto_ok = _make_automation()
    active_user = _make_user("u-1", is_active=True)
    inactive_user = _make_user("u-dead", is_active=False)
    child_run = AgentRun(id="child-run", workspace_id="ws-1", depth=1, parent_run_id="parent-1")

    db = _FakeDB()
    with (
        patch.object(scheduler, "get_session_factory", return_value=_session_factory(db)),
        patch.object(
            scheduler.automation_repository,
            "list_unclosed_notification_executions",
            new=AsyncMock(
                return_value=[
                    (ex_no_auto, auto_ok),
                    (ex_closed, auto_ok),
                    (ex_inactive_user, auto_ok),
                    (ex_no_run, auto_ok),
                    (ex_child_run, auto_ok),
                ]
            ),
        ),
        patch.object(
            scheduler.automation_repository,
            "get_automation",
            new=AsyncMock(side_effect=[None, auto_ok, auto_ok, auto_ok, auto_ok]),
        ),
        patch.object(
            scheduler.automation_repository,
            "get_execution",
            new=AsyncMock(side_effect=[ex_closed, ex_inactive_user, ex_no_run, ex_child_run]),
        ),
        patch.object(
            scheduler.user_repository,
            "get_user_by_id",
            new=AsyncMock(side_effect=[inactive_user, active_user, active_user]),
        ),
        patch.object(
            scheduler.agent_repository,
            "get_agent_run_by_id",
            new=AsyncMock(side_effect=[None, child_run]),
        ),
        patch.object(scheduler.automation_repository, "save_execution", new=AsyncMock()),
    ):
        assert await scheduler.reconcile_automation_notifications(cfg) == 0
        assert ex_inactive_user.notification_closed is True
        assert ex_no_run.notification_closed is True
        assert ex_child_run.notification_closed is True


# ---------------------------------------------------------------------------
# 4. Application Automations: service.py
# ---------------------------------------------------------------------------


async def test_automations_service_resolve_binding_gaps() -> None:
    db = _FakeDB()
    actor = _make_user("u-1")
    now = utc_now()

    # _reject_json_constant -> L116, _as_utc naive -> L121
    _assert_raises(ValueError, auto_service._reject_json_constant, "NaN")
    assert auto_service._as_utc(datetime(2026, 1, 1, 0, 0)).tzinfo == UTC

    # _normalize_configs ValueError -> L424-425
    exc = _assert_raises(
        HTTPException,
        auto_service._normalize_configs,
        trigger_type="cron",
        raw_trigger_config={},
        raw_input_config={"mode": "text", "text": "x"},
    )
    assert exc.status_code == 422

    # Inactive target app -> L265
    inactive_agent = Agent(id="a-1", workspace_id="ws-1", status="disabled")
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=inactive_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "a-1", actor),
        )
        assert exc.status_code == 409

    # Personal mailbox lock_agent returns None -> L280
    unpub_owner_agent = Agent(
        id="a-1",
        workspace_id="ws-1",
        app_type="agent",
        status="active",
        published=False,
        created_by_user_id="u-1",
    )
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=unpub_owner_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(auto_service.agent_repository, "lock_agent", new=AsyncMock(return_value=None)),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "a-1", actor),
        )
        assert exc.status_code == 404

    # Unpublished non-owner agent -> L291
    unpub_other_agent = Agent(
        id="a-1",
        workspace_id="ws-1",
        app_type="agent",
        status="active",
        published=False,
        created_by_user_id="u-other",
    )
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=unpub_other_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "a-1", actor),
        )
        assert exc.status_code == 409

    # Published agent with workflow_version_id -> L298; missing selected_version_id -> L306
    pub_agent = Agent(
        id="a-1",
        workspace_id="ws-1",
        app_type="agent",
        status="active",
        published=True,
        published_by_user_id="u-1",
        published_at=now,
        current_published_version_id=None,
        created_by_user_id="u-other",
    )
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=pub_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(
                db, "ws-1", "a-1", actor, workflow_version_id="wv-1"
            ),
        )
        assert exc.status_code == 422
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "a-1", actor),
        )
        assert exc.status_code == 409

    # private_binding not resume or wrong owner -> L327; unpublished non-private -> L329
    pv_mailbox = AgentPublicationVersion(
        id="pv-1",
        workspace_id="ws-1",
        agent_id="a-1",
        version_number=1,
        published_by_user_id="u-1",
        resource_snapshot={"personal_mailbox": True},
    )
    pub_agent_v = Agent(
        id="a-1",
        workspace_id="ws-1",
        app_type="agent",
        status="active",
        published=True,
        published_by_user_id="u-1",
        published_at=now,
        current_published_version_id="pv-1",
        created_by_user_id="u-other",
    )
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=pub_agent_v)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=pv_mailbox),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "a-1", actor, resume=False),
        )
        assert exc.status_code == 404

    pv_normal = AgentPublicationVersion(
        id="pv-2",
        workspace_id="ws-1",
        agent_id="a-1",
        version_number=1,
        published_by_user_id="u-1",
        resource_snapshot={"publication_scope": "workspace"},
    )
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=unpub_other_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=pv_normal),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(
                db, "ws-1", "a-1", actor, publication_version_id="pv-2", resume=True
            ),
        )
        assert exc.status_code == 409

    # agent_publication_from_version raises ValueError -> L338-339
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=pub_agent_v)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=pv_normal),
        ),
        patch.object(
            auto_service, "agent_publication_from_version", side_effect=ValueError("bad snap")
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "a-1", actor),
        )
        assert exc.status_code == 409

    # Agent publisher inactive -> L353
    fake_pub = SimpleNamespace(tools=(), model_id="m-1")
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=pub_agent_v)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=pv_normal),
        ),
        patch.object(auto_service, "agent_publication_from_version", return_value=fake_pub),
        patch.object(auto_service, "require_mailbox_access"),
        patch.object(
            auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=None)
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "a-1", actor),
        )
        assert exc.status_code == 409

    # Workflow target branches -> L369, L375, L380, L384-385, L397
    wf_agent = Agent(
        id="wf-1",
        workspace_id="ws-1",
        app_type="workflow",
        status="active",
        published=True,
        published_by_user_id="u-pub",
        published_at=now,
        model_id="m-1",
    )
    wf_v1 = SimpleNamespace(id="wv-1", version_number=1, default_model_id="m-1")
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=wf_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(
                db, "ws-1", "wf-1", actor, publication_version_id="pv-1"
            ),
        )
        assert exc.status_code == 422

    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=wf_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.workflow_repository, "list_versions", new=AsyncMock(return_value=[])
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "wf-1", actor),
        )
        assert exc.status_code == 409

    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=wf_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.workflow_repository, "list_versions", new=AsyncMock(return_value=[wf_v1])
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(
                db, "ws-1", "wf-1", actor, workflow_version_id="wv-missing"
            ),
        )
        assert exc.status_code == 404

    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=wf_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.workflow_repository, "list_versions", new=AsyncMock(return_value=[wf_v1])
        ),
        patch.object(
            auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=None)
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(
                db, "ws-1", "wf-1", actor, workflow_version_id="wv-1"
            ),
        )
        assert exc.status_code == 409

    # Unsupported app_type -> L407
    weird_agent = Agent(
        id="x-1",
        workspace_id="ws-1",
        app_type="other",
        status="active",
        published=True,
        published_by_user_id="u-1",
        published_at=now,
    )
    with (
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=weird_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._resolve_target_binding(db, "ws-1", "x-1", actor),
        )
        assert exc.status_code == 422


async def test_automations_service_lifecycle_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    actor = _make_user("u-1")

    # update_automation notification_config (L658) + completed->webhook (L744)
    completed_auto = _make_automation(
        status=AUTOMATION_STATUS_COMPLETED,
        trigger_type="once",
        trigger_config={"run_at": "2026-11-24T17:00:00+08:00", "timezone": "Asia/Shanghai"},
    )
    fake_detail = auto_service._automation_to_response(
        completed_auto,
        target_app_name="A",
        publication_scope="workspace",
        live_scope="workspace",
    )
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=completed_auto)),
        patch.object(
            auto_service.agent_repository, "get_agent_publication_version",
            new=AsyncMock(return_value=SimpleNamespace(resource_snapshot={})),
        ),
        patch.object(auto_service, "_binding_scope", new=AsyncMock(return_value=("workspace", "workspace"))),
        patch.object(auto_service.automation_repository, "save_automation", new=AsyncMock(return_value=completed_auto)),
        patch.object(auto_service, "record_audit_log"),
        patch.object(auto_service, "get_automation_detail", new=AsyncMock(return_value=fake_detail)),
    ):
        await auto_service.update_automation(
            db,
            "ws-1",
            "auto-1",
            AutomationUpdateRequest(
                trigger_type="webhook",
                trigger_config={"max_pending": 5},
                notification_config=AutomationNotificationPreferences(on_succeeded=False),
            ),
            actor,
            cfg,
        )
        assert completed_auto.status == AUTOMATION_STATUS_ACTIVE

    # update_automation paused automation clears next_run_at -> L746
    paused_auto = _make_automation(status=AUTOMATION_STATUS_PAUSED, next_run_at=utc_now())
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=paused_auto)),
        patch.object(auto_service.automation_repository, "save_automation", new=AsyncMock(return_value=paused_auto)),
        patch.object(auto_service, "record_audit_log"),
        patch.object(auto_service, "get_automation_detail", new=AsyncMock(return_value=fake_detail)),
    ):
        await auto_service.update_automation(
            db,
            "ws-1",
            "auto-1",
            AutomationUpdateRequest(name="Renamed"),
            actor,
            cfg,
        )
        assert paused_auto.next_run_at is None

    # pause_automation completed -> L829
    comp = _make_automation(status=AUTOMATION_STATUS_COMPLETED)
    with patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=comp)):
        exc = await _assert_raises_async(
            HTTPException, auto_service.pause_automation(db, "ws-1", "auto-1", actor)
        )
        assert exc.status_code == 409

    # resume_automation completed -> L866
    with patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=comp)):
        exc = await _assert_raises_async(
            HTTPException, auto_service.resume_automation(db, "ws-1", "auto-1", actor, cfg)
        )
        assert exc.status_code == 409

    # resume_automation dispatches queued execution -> L919
    paused_wh = _make_automation(status=AUTOMATION_STATUS_PAUSED, trigger_type="webhook", trigger_config={"max_pending": 5})
    pub_mock = AsyncMock()
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=paused_wh)),
        patch.object(auto_service, "_resolve_target_binding", new=AsyncMock()),
        patch.object(auto_service.automation_repository, "save_automation", new=AsyncMock(return_value=paused_wh)),
        patch.object(auto_service, "record_audit_log"),
        patch.object(
            auto_service.automation_repository,
            "get_next_queued_execution_id",
            new=AsyncMock(return_value="exec-q1"),
        ),
        patch.object(auto_service, "_publish_webhook_dispatch", new=pub_mock),
        patch.object(auto_service, "get_automation_detail", new=AsyncMock(return_value=fake_detail)),
    ):
        await auto_service.resume_automation(db, "ws-1", "auto-1", actor, cfg)
        pub_mock.assert_awaited_once_with("exec-q1", cfg)

    # rotate_automation_webhook_secret non-webhook -> L942
    daily_auto = _make_automation(trigger_type="daily")
    with patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=daily_auto)):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.rotate_automation_webhook_secret(db, "ws-1", "auto-1", actor, cfg),
        )
        assert exc.status_code == 409


async def test_automations_service_prepare_run_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    owner = _make_user("u-1")
    auto = _make_automation()
    now = utc_now()

    # Missing frozen config -> L986
    await _assert_raises_async(
        ValueError,
        auto_service._prepare_run_for_execution(
            db, cfg, auto, _make_execution(frozen_config={})
        ),
    )

    # Owner missing/inactive -> L1003
    with patch.object(auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=None)):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(db, cfg, auto, _make_execution()),
        )
        assert exc.status_code == 403

    # Workspace missing/inactive -> L1011
    with (
        patch.object(auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(auto_service.workspace_repository, "get_workspace_by_id", new=AsyncMock(return_value=None)),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(db, cfg, auto, _make_execution()),
        )
        assert exc.status_code == 409

    # Target app unavailable -> L1023
    ws_active = SimpleNamespace(id="ws-1", status="active")
    with (
        patch.object(auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(auto_service.workspace_repository, "get_workspace_by_id", new=AsyncMock(return_value=ws_active)),
        patch.object(auto_service, "build_workspace_context", new=AsyncMock()),
        patch.object(auto_service.agent_repository, "get_agent_by_id", new=AsyncMock(return_value=None)),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(db, cfg, auto, _make_execution()),
        )
        assert exc.status_code == 409

    # Personal mailbox via webhook -> L1045
    agent_ok = Agent(
        id="agent-1",
        workspace_id="ws-1",
        app_type="agent",
        status="active",
        published=True,
        published_by_user_id="u-1",
        published_at=now,
        created_by_user_id="u-1",
        publication_scope="private",
    )
    pv_mailbox = AgentPublicationVersion(
        id="pv-1",
        workspace_id="ws-1",
        agent_id="agent-1",
        published_by_user_id="u-1",
        resource_snapshot={"personal_mailbox": True},
    )
    with (
        patch.object(auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(auto_service.workspace_repository, "get_workspace_by_id", new=AsyncMock(return_value=ws_active)),
        patch.object(auto_service, "build_workspace_context", new=AsyncMock()),
        patch.object(auto_service.agent_repository, "get_agent_by_id", new=AsyncMock(return_value=agent_ok)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=pv_mailbox),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(
                db, cfg, auto, _make_execution(trigger_source="webhook")
            ),
        )
        assert exc.status_code == 403

    # Private agent via webhook -> L1054
    pv_private = AgentPublicationVersion(
        id="pv-1",
        workspace_id="ws-1",
        agent_id="agent-1",
        published_by_user_id="u-1",
        resource_snapshot={"publication_scope": "private"},
    )
    with (
        patch.object(auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(auto_service.workspace_repository, "get_workspace_by_id", new=AsyncMock(return_value=ws_active)),
        patch.object(auto_service, "build_workspace_context", new=AsyncMock()),
        patch.object(auto_service.agent_repository, "get_agent_by_id", new=AsyncMock(return_value=agent_ok)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=pv_private),
        ),
        patch.object(auto_service, "_require_publication_scope"),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(
                db, cfg, auto, _make_execution(trigger_source="webhook")
            ),
        )
        assert exc.status_code == 422

    # Agent publisher inactive -> L1067
    with (
        patch.object(
            auto_service.user_repository,
            "get_user_by_id",
            new=AsyncMock(side_effect=[owner, None]),
        ),
        patch.object(auto_service.workspace_repository, "get_workspace_by_id", new=AsyncMock(return_value=ws_active)),
        patch.object(auto_service, "build_workspace_context", new=AsyncMock()),
        patch.object(auto_service.agent_repository, "get_agent_by_id", new=AsyncMock(return_value=agent_ok)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(
            auto_service.agent_repository,
            "get_agent_publication_version",
            new=AsyncMock(return_value=pv_private),
        ),
        patch.object(auto_service, "_require_publication_scope"),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(db, cfg, auto, _make_execution()),
        )
        assert exc.status_code == 409

    # Workflow missing pinned version -> L1103; workflow publisher inactive -> L1113
    wf_agent = Agent(
        id="wf-1",
        workspace_id="ws-1",
        app_type="workflow",
        status="active",
        published=True,
        published_by_user_id="u-pub",
        published_at=now,
    )
    wf_exec = _make_execution(
        frozen_config={
            "target_app_id": "wf-1",
            "target_app_type": "workflow",
            "publication_version_id": None,
            "workflow_version_id": "wv-1",
            "target_version_number": 1,
            "approval_mode": "ask_risky",
        }
    )
    with (
        patch.object(auto_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(auto_service.workspace_repository, "get_workspace_by_id", new=AsyncMock(return_value=ws_active)),
        patch.object(auto_service, "build_workspace_context", new=AsyncMock()),
        patch.object(auto_service.agent_repository, "get_agent_by_id", new=AsyncMock(return_value=wf_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(auto_service.workflow_repository, "list_versions", new=AsyncMock(return_value=[])),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(db, cfg, auto, wf_exec),
        )
        assert exc.status_code == 409

    wf_v1 = SimpleNamespace(id="wv-1", version_number=1)
    with (
        patch.object(
            auto_service.user_repository,
            "get_user_by_id",
            new=AsyncMock(side_effect=[owner, None]),
        ),
        patch.object(auto_service.workspace_repository, "get_workspace_by_id", new=AsyncMock(return_value=ws_active)),
        patch.object(auto_service, "build_workspace_context", new=AsyncMock()),
        patch.object(auto_service.agent_repository, "get_agent_by_id", new=AsyncMock(return_value=wf_agent)),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(auto_service.workflow_repository, "list_versions", new=AsyncMock(return_value=[wf_v1])),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service._prepare_run_for_execution(db, cfg, auto, wf_exec),
        )
        assert exc.status_code == 409


async def test_automations_service_dispatch_gaps() -> None:
    cfg = build_settings()
    auto = _make_automation()

    # 1. Execution not found before lock -> L1168
    db = _FakeDB()
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=None)),
    ):
        assert await auto_service.dispatch_execution_by_id("exec-1", cfg) is None

    # 2. Execution disappeared after lock -> L1176
    db = _FakeDB()
    ex = _make_execution()
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(side_effect=[ex, None])),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
    ):
        assert await auto_service.dispatch_execution_by_id("exec-1", cfg) is None

    # 3. Parent automation deleted -> L1178-1184
    db = _FakeDB()
    ex = _make_execution()
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=None)),
        patch.object(auto_service.automation_repository, "save_execution", new=AsyncMock(return_value=ex)),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is not None and res.dispatch_status == EXECUTION_DISPATCH_REJECTED

    # 4. Parent automation paused -> L1187-1188
    db = _FakeDB()
    ex = _make_execution()
    paused = _make_automation(status=AUTOMATION_STATUS_PAUSED)
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=paused)),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is ex and db.rollbacks == 1

    # 5. PENDING with run_id=None -> L1192-1198
    db = _FakeDB()
    ex = _make_execution(dispatch_status=EXECUTION_DISPATCH_PENDING, run_id=None)
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
        patch.object(auto_service.automation_repository, "save_execution", new=AsyncMock(return_value=ex)),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is not None and res.dispatch_status == EXECUTION_DISPATCH_REJECTED

    # 6. PENDING with missing linked run -> L1203-1209
    db = _FakeDB()
    ex = _make_execution(dispatch_status=EXECUTION_DISPATCH_PENDING, run_id="r-missing")
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
        patch.object(auto_service.agent_repository, "get_agent_run_by_id", new=AsyncMock(return_value=None)),
        patch.object(auto_service.automation_repository, "save_execution", new=AsyncMock(return_value=ex)),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is not None and res.dispatch_status == EXECUTION_DISPATCH_REJECTED

    # 7. PENDING with already-running linked run -> L1211-1215
    db = _FakeDB()
    ex = _make_execution(dispatch_status=EXECUTION_DISPATCH_PENDING, run_id="r-running")
    running_run = AgentRun(id="r-running", status="running")
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.agent_repository, "get_agent_run_by_id", new=AsyncMock(return_value=running_run)
        ),
        patch.object(auto_service.automation_repository, "save_execution", new=AsyncMock(return_value=ex)),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is not None and res.dispatch_status == EXECUTION_DISPATCH_DISPATCHED

    # 8. QUEUED non-schedule not next in queue -> L1233-1234
    db = _FakeDB()
    ex = _make_execution(id="exec-2", trigger_source="webhook", dispatch_status=EXECUTION_DISPATCH_QUEUED)
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_next_queued_execution_id",
            new=AsyncMock(return_value="exec-1"),
        ),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-2", cfg)
        assert res is ex and db.rollbacks == 1

    # 9. QUEUED non-schedule with active run defers -> L1248-1249
    db = _FakeDB()
    ex = _make_execution(id="exec-1", trigger_source="webhook", dispatch_status=EXECUTION_DISPATCH_QUEUED)
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_next_queued_execution_id",
            new=AsyncMock(return_value="exec-1"),
        ),
        patch.object(
            auto_service.automation_repository,
            "has_active_execution_or_run",
            new=AsyncMock(return_value=True),
        ),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is ex and db.rollbacks == 1

    # 10. QUEUED _prepare_run_for_execution fails and locked execution already changed -> L1279
    db = _FakeDB()
    ex = _make_execution(id="exec-1", trigger_source="schedule", dispatch_status=EXECUTION_DISPATCH_QUEUED)
    ex_done = _make_execution(id="exec-1", dispatch_status=EXECUTION_DISPATCH_DISPATCHED)
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(
            auto_service.automation_repository,
            "get_execution",
            new=AsyncMock(side_effect=[ex, ex, ex_done]),
        ),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "has_active_execution_or_run",
            new=AsyncMock(return_value=False),
        ),
        patch.object(
            auto_service, "_prepare_run_for_execution", new=AsyncMock(side_effect=ValueError("bad"))
        ),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is ex

    # 11. Already dispatched/skipped -> L1296-1297
    db = _FakeDB()
    ex_skip = _make_execution(dispatch_status=EXECUTION_DISPATCH_SKIPPED)
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(auto_service.automation_repository, "get_execution", new=AsyncMock(return_value=ex_skip)),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is ex_skip and db.rollbacks == 1

    # 12. PENDING enqueue succeeds but execution no longer pending in done_db -> L1332
    db = _FakeDB()
    ex_pend = _make_execution(dispatch_status=EXECUTION_DISPATCH_PENDING, run_id="r-q")
    ex_not_pend = _make_execution(dispatch_status=EXECUTION_DISPATCH_DISPATCHED, run_id="r-q")
    queued_run = AgentRun(id="r-q", status="queued_v2", configuration_source="published")
    with (
        patch.object(auto_service, "get_session_factory", return_value=_session_factory(db)),
        patch.object(
            auto_service.automation_repository,
            "get_execution",
            new=AsyncMock(side_effect=[ex_pend, ex_pend, ex_not_pend]),
        ),
        patch.object(auto_service.automation_repository, "get_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.agent_repository, "get_agent_run_by_id", new=AsyncMock(return_value=queued_run)
        ),
        patch.object(auto_service, "enqueue_prepared_agent_run", new=AsyncMock(return_value=True)),
    ):
        res = await auto_service.dispatch_execution_by_id("exec-1", cfg)
        assert res is ex_not_pend


async def test_automations_service_manual_and_webhook_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    actor = _make_user("u-1")
    auto = _make_automation()
    existing = _make_execution(id="exec-existing")
    fake_detail = SimpleNamespace(id="exec-existing")

    # execute_automation_manually existing dedup_key -> L1377
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_by_dedup_key",
            new=AsyncMock(return_value=existing),
        ),
        patch.object(
            auto_service, "_load_execution_after_dispatch", new=AsyncMock(return_value=fake_detail)
        ),
    ):
        res = await auto_service.execute_automation_manually(
            db, "ws-1", "auto-1", "req-1", actor, "admin", cfg
        )
        assert res is fake_detail

    # execute_automation_manually IntegrityError recovering existing -> L1415-1422
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_by_dedup_key",
            new=AsyncMock(side_effect=[None, existing]),
        ),
        patch.object(auto_service, "_require_idle_automation", new=AsyncMock()),
        patch.object(
            auto_service.automation_repository,
            "create_execution",
            new=AsyncMock(side_effect=_integrity_error()),
        ),
        patch.object(auto_service, "dispatch_execution_by_id", new=AsyncMock()),
        patch.object(
            auto_service, "_load_execution_after_dispatch", new=AsyncMock(return_value=fake_detail)
        ),
    ):
        res = await auto_service.execute_automation_manually(
            db, "ws-1", "auto-1", "req-1", actor, "admin", cfg
        )
        assert res is fake_detail

    # execute_automation_manually IntegrityError when existing is None -> L1421
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_by_dedup_key",
            new=AsyncMock(side_effect=[None, None]),
        ),
        patch.object(auto_service, "_require_idle_automation", new=AsyncMock()),
        patch.object(
            auto_service.automation_repository,
            "create_execution",
            new=AsyncMock(side_effect=_integrity_error()),
        ),
    ):
        await _assert_raises_async(
            IntegrityError,
            auto_service.execute_automation_manually(
                db, "ws-1", "auto-1", "req-2", actor, "admin", cfg
            ),
        )

    # receive_webhook_trigger: payload too large -> L1442
    exc = await _assert_raises_async(
        HTTPException,
        auto_service.receive_webhook_trigger(
            db,
            "hook-1",
            b"x" * (MAX_WEBHOOK_PAYLOAD_BYTES + 1),
            timestamp_header="1",
            signature_header="sha256=" + "a" * 64,
            event_id_header="evt-1",
            settings=cfg,
        ),
    )
    assert exc.status_code == 413

    # Rate limit exceeded (L1449-1450) & unavailable (L1455-1456)
    with patch.object(
        auto_service,
        "enforce_webhook_rate_limit",
        new=AsyncMock(side_effect=WebhookRateLimitExceeded(30)),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.receive_webhook_trigger(
                db,
                "hook-1",
                b"{}",
                timestamp_header="1",
                signature_header="sha256=" + "a" * 64,
                event_id_header="evt-1",
                settings=cfg,
            ),
        )
        assert exc.status_code == 429

    with patch.object(
        auto_service,
        "enforce_webhook_rate_limit",
        new=AsyncMock(side_effect=WebhookRateLimitUnavailable("down")),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.receive_webhook_trigger(
                db,
                "hook-1",
                b"{}",
                timestamp_header="1",
                signature_header="sha256=" + "a" * 64,
                event_id_header="evt-1",
                settings=cfg,
            ),
        )
        assert exc.status_code == 503

    # Helper for signed webhook requests
    secret = "whsec_test_secret_value_123456"
    now_ts = str(int(utc_now().timestamp()))
    wh_auto = _make_automation(
        trigger_type="webhook",
        trigger_config={"max_pending": 5},
        input_config={"mode": "text", "webhook_input_path": "msg"},
        webhook_hook_id="hook-1",
        webhook_secret_ciphertext="cipher-1",
    )

    def _signed_headers(body: bytes, event_id: str = "evt-1") -> dict[str, str]:
        return {
            "timestamp_header": now_ts,
            "signature_header": sign_webhook_payload(secret, now_ts, body, event_id),
            "event_id_header": event_id,
        }

    # Disappeared after lock (L1496) and rotated secret during lock (L1498)
    body_ok = b'{"msg":"hi"}'
    with (
        patch.object(auto_service, "enforce_webhook_rate_limit", new=AsyncMock()),
        patch.object(auto_service, "application_secret_key", return_value="k"),
        patch.object(auto_service, "decrypt_secret", return_value=secret),
        patch.object(
            auto_service.automation_repository,
            "get_automation_by_hook_id",
            new=AsyncMock(side_effect=[wh_auto, None]),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.receive_webhook_trigger(
                db, "hook-1", body_ok, settings=cfg, **_signed_headers(body_ok)
            ),
        )
        assert exc.status_code == 404

    wh_auto_rotated = _make_automation(
        trigger_type="webhook",
        webhook_hook_id="hook-1",
        webhook_secret_ciphertext="cipher-2",
    )
    with (
        patch.object(auto_service, "enforce_webhook_rate_limit", new=AsyncMock()),
        patch.object(auto_service, "application_secret_key", return_value="k"),
        patch.object(auto_service, "decrypt_secret", return_value=secret),
        patch.object(
            auto_service.automation_repository,
            "get_automation_by_hook_id",
            new=AsyncMock(side_effect=[wh_auto, wh_auto_rotated]),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.receive_webhook_trigger(
                db, "hook-1", body_ok, settings=cfg, **_signed_headers(body_ok)
            ),
        )
        assert exc.status_code == 401

    # Invalid JSON / NaN (L116, L1505-1506), non-dict JSON (L1511), canonical_payload_hash error (L1518-1519)
    with (
        patch.object(auto_service, "enforce_webhook_rate_limit", new=AsyncMock()),
        patch.object(auto_service, "application_secret_key", return_value="k"),
        patch.object(auto_service, "decrypt_secret", return_value=secret),
        patch.object(
            auto_service.automation_repository,
            "get_automation_by_hook_id",
            new=AsyncMock(return_value=wh_auto),
        ),
        patch.object(auto_service, "_require_webhook_target", new=AsyncMock()),
    ):
        for bad_body in (b'{"a": NaN}', b"[1, 2, 3]"):
            exc = await _assert_raises_async(
                HTTPException,
                auto_service.receive_webhook_trigger(
                    db, "hook-1", bad_body, settings=cfg, **_signed_headers(bad_body)
                ),
            )
            assert exc.status_code == 422

        with patch.object(
            auto_service, "canonical_payload_hash", side_effect=ValueError("nan")
        ):
            exc = await _assert_raises_async(
                HTTPException,
                auto_service.receive_webhook_trigger(
                    db, "hook-1", body_ok, settings=cfg, **_signed_headers(body_ok)
                ),
            )
            assert exc.status_code == 422

        # Paused automation -> L1541
        paused_wh = _make_automation(
            trigger_type="webhook",
            status=AUTOMATION_STATUS_PAUSED,
            webhook_hook_id="hook-1",
            webhook_secret_ciphertext="cipher-1",
        )
        with (
            patch.object(
                auto_service.automation_repository,
                "get_automation_by_hook_id",
                new=AsyncMock(return_value=paused_wh),
            ),
            patch.object(
                auto_service.automation_repository,
                "get_execution_by_dedup_key",
                new=AsyncMock(return_value=None),
            ),
        ):
            exc = await _assert_raises_async(
                HTTPException,
                auto_service.receive_webhook_trigger(
                    db, "hook-1", body_ok, settings=cfg, **_signed_headers(body_ok)
                ),
            )
            assert exc.status_code == 409

        # Invalid input mapping -> L1551-1552
        bad_input_body = b'{"other":"val"}'
        with patch.object(
            auto_service.automation_repository,
            "get_execution_by_dedup_key",
            new=AsyncMock(return_value=None),
        ):
            exc = await _assert_raises_async(
                HTTPException,
                auto_service.receive_webhook_trigger(
                    db, "hook-1", bad_input_body, settings=cfg, **_signed_headers(bad_input_body)
                ),
            )
            assert exc.status_code == 422

        # IntegrityError races -> L1594-1606 (None, mismatched hash, matching hash)
        from app.domain.automations import canonical_payload_hash

        ok_hash = canonical_payload_hash({"msg": "hi"})
        with (
            patch.object(
                auto_service.automation_repository,
                "count_pending_webhook_executions",
                new=AsyncMock(return_value=0),
            ),
            patch.object(
                auto_service.automation_repository,
                "create_execution",
                new=AsyncMock(side_effect=_integrity_error()),
            ),
        ):
            # Case 1: existing is None -> re-raise
            with patch.object(
                auto_service.automation_repository,
                "get_execution_by_dedup_key",
                new=AsyncMock(side_effect=[None, None]),
            ):
                await _assert_raises_async(
                    IntegrityError,
                    auto_service.receive_webhook_trigger(
                        db, "hook-1", body_ok, settings=cfg, **_signed_headers(body_ok)
                    ),
                )
            # Case 2: mismatched payload hash -> 409
            diff_ex = _make_execution(payload_hash="different")
            with patch.object(
                auto_service.automation_repository,
                "get_execution_by_dedup_key",
                new=AsyncMock(side_effect=[None, diff_ex]),
            ):
                exc = await _assert_raises_async(
                    HTTPException,
                    auto_service.receive_webhook_trigger(
                        db, "hook-1", body_ok, settings=cfg, **_signed_headers(body_ok)
                    ),
                )
                assert exc.status_code == 409
            # Case 3: matching payload hash -> deduplicated receipt
            same_ex = _make_execution(payload_hash=ok_hash, received_at=utc_now())
            with patch.object(
                auto_service.automation_repository,
                "get_execution_by_dedup_key",
                new=AsyncMock(side_effect=[None, same_ex]),
            ):
                receipt = await auto_service.receive_webhook_trigger(
                    db, "hook-1", body_ok, settings=cfg, **_signed_headers(body_ok)
                )
                assert receipt.deduplicated is True

    # _publish_webhook_dispatch exception swallowed -> L1639-1640
    with patch(
        "app.infra.queue.celery.publish_task",
        new=AsyncMock(side_effect=RuntimeError("broker down")),
    ):
        await auto_service._publish_webhook_dispatch("exec-1", cfg)


async def test_automations_service_execution_control_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    actor = _make_user("u-1")
    auto = _make_automation()
    wf_auto = _make_automation(target_app_type="workflow")

    # get_automation_execution_detail not found -> L1692
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.get_automation_execution_detail(
                db, "ws-1", "auto-1", "exec-1", actor, "admin", cfg
            ),
        )
        assert exc.status_code == 404

    # get_automation_execution_detail wrong run consumer -> L1706
    ex_with_run = _make_execution(run_id="r-1")
    wrong_run = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="agent-1",
        access_source="console",
        consumer_id="other",
    )
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=ex_with_run),
        ),
        patch.object(
            auto_service.agent_repository,
            "get_agent_run_by_id",
            new=AsyncMock(return_value=wrong_run),
        ),
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=Agent(id="agent-1"))),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.get_automation_execution_detail(
                db, "ws-1", "auto-1", "exec-1", actor, "admin", cfg
            ),
        )
        assert exc.status_code == 404

    # get_automation_execution_detail swallows HTTPException on tool_calls & artifacts -> L1735-1736, L1754-1755
    ok_run = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="agent-1",
        access_source="automation",
        consumer_id="u-1",
        status="succeeded",
        goal="Run",
    )
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=ex_with_run),
        ),
        patch.object(
            auto_service.agent_repository, "get_agent_run_by_id", new=AsyncMock(return_value=ok_run)
        ),
        patch.object(auto_service, "get_agent", new=AsyncMock(return_value=Agent(id="agent-1"))),
        patch.object(auto_service, "require_agent_view", new=AsyncMock()),
        patch.object(auto_service, "run_to_response", return_value=None),
        patch.object(
            auto_service,
            "list_agent_run_tool_calls",
            new=AsyncMock(side_effect=HTTPException(403, "denied")),
        ),
        patch.object(
            auto_service,
            "list_authorized_run_artifacts",
            new=AsyncMock(side_effect=HTTPException(403, "denied")),
        ),
    ):
        detail = await auto_service.get_automation_execution_detail(
            db, "ws-1", "auto-1", "exec-1", actor, "admin", cfg
        )
        assert detail.tool_calls == [] and detail.artifacts == []

    # cancel_automation_execution not found (L1786) and non-queued without run_id (L1808)
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.cancel_automation_execution(
                db, "ws-1", "auto-1", "exec-1", actor, "admin", cfg
            ),
        )
        assert exc.status_code == 404

    ex_rej = _make_execution(run_id=None, dispatch_status=EXECUTION_DISPATCH_REJECTED)
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=ex_rej),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.cancel_automation_execution(
                db, "ws-1", "auto-1", "exec-1", actor, "admin", cfg
            ),
        )
        assert exc.status_code == 409

    # resolve_automation_tool_approval not found (L1852) and workflow target (L1857)
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.resolve_automation_tool_approval(
                db, "ws-1", "auto-1", "exec-1", "call-1", True, actor, "admin", cfg
            ),
        )
        assert exc.status_code == 404

    wf_resolve_mock = AsyncMock()
    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=wf_auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=ex_with_run),
        ),
        patch.object(auto_service, "resolve_workflow_tool_approval", new=wf_resolve_mock),
        patch.object(
            auto_service,
            "get_automation_execution_detail",
            new=AsyncMock(return_value=SimpleNamespace(id="exec-1")),
        ),
    ):
        await auto_service.resolve_automation_tool_approval(
            db, "ws-1", "auto-1", "exec-1", "call-1", True, actor, "admin", cfg
        )
        wf_resolve_mock.assert_awaited_once()

    # submit_automation_workflow_form non-workflow (L1905) and missing execution (L1913)
    form_req = WorkflowFormSubmitRequest(runtime_node_id="form-1", form_data={"env": "prod"})
    with patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=auto)):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.submit_automation_workflow_form(
                db, "ws-1", "auto-1", "exec-1", form_req, actor, "admin", cfg
            ),
        )
        assert exc.status_code == 409

    with (
        patch.object(auto_service, "_load_owned_automation", new=AsyncMock(return_value=wf_auto)),
        patch.object(
            auto_service.automation_repository,
            "get_execution_for_automation",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            auto_service.submit_automation_workflow_form(
                db, "ws-1", "auto-1", "exec-1", form_req, actor, "admin", cfg
            ),
        )
        assert exc.status_code == 404


# ---------------------------------------------------------------------------
# 5. Application Projects: runtime.py, dependencies.py, service.py, chat.py
# ---------------------------------------------------------------------------


async def test_projects_runtime_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    scope_list = ["ws-1", "a-1", "console", "u-1", "conv-1"]

    # _authorized_project: invalid access_source (L37), legacy bad owner (L47, L51), legacy ok (L52), inactive owner (L55)
    run_bad_src = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="automation",
        consumer_id="u-1",
        execution_user_id="u-1",
        conversation_id="conv-1",
        application_snapshot={"project": {"id": "p-1", "owner_id": "u-1"}},
    )
    await _assert_raises_async(
        ExecutionNotStarted, project_runtime._authorized_project(db, run_bad_src)
    )

    run_legacy_bad = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="public",
        consumer_id="u-1",
        execution_user_id="u-1",
        conversation_id="conv-1",
        application_snapshot={"project": {"id": "p-1", "owner_id": "u-1"}},
    )
    await _assert_raises_async(
        ExecutionNotStarted, project_runtime._authorized_project(db, run_legacy_bad)
    )

    run_legacy_ok = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="console",
        consumer_id="u-1",
        execution_user_id="u-1",
        conversation_id="conv-1",
        application_snapshot={"project": {"id": "p-1", "owner_id": "u-1"}},
    )
    with patch.object(project_runtime.users, "get_user_by_id", new=AsyncMock(return_value=None)):
        await _assert_raises_async(
            ExecutionNotStarted, project_runtime._authorized_project(db, run_legacy_ok)
        )

    # _cursor missing state -> L65
    project = AgentProject(id="p-1", workspace_id="ws-1", created_by_user_id="u-1")
    with patch.object(
        project_runtime.repository, "get_run_state", new=AsyncMock(return_value=None)
    ):
        await _assert_raises_async(
            ExecutionError, project_runtime._cursor(db, run_legacy_ok, project)
        )

    # _versions invalid version metadata -> L77
    state = ProjectRunState(run_id="r-1", project_id="p-1", file_heads={"a.txt": "v-1"})
    with patch.object(
        project_runtime.repository, "version_metadata", new=AsyncMock(return_value={})
    ):
        await _assert_raises_async(
            ExecutionError, project_runtime._versions(db, project, state)
        )

    # project_imports without project -> L105
    run_no_proj = AgentRun(id="r-0", application_snapshot={})
    assert await project_runtime.project_imports(run_no_proj) == []

    # _manifest validation errors -> L146, L149, L152
    _assert_raises(
        ValueError,
        project_runtime._manifest,
        {"project_snapshot": True, "project_changes": [{"relative_path": 123}]},
    )
    valid_entry = {
        "relative_path": "a.txt",
        "path": "/workspace/a.txt",
        "sha256": "a" * 64,
        "size_bytes": 10,
        "deleted": False,
    }
    _assert_raises(
        ValueError,
        project_runtime._manifest,
        {"project_snapshot": True, "project_changes": [valid_entry, valid_entry]},
    )
    big_entries = [
        {
            "relative_path": f"f{i}.bin",
            "path": f"/workspace/f{i}.bin",
            "sha256": "a" * 64,
            "size_bytes": 5 * 1024 * 1024,
            "deleted": False,
        }
        for i in range(14)
    ]
    _assert_raises(
        ValueError,
        project_runtime._manifest,
        {"project_snapshot": True, "project_changes": big_entries},
    )

    # save_project_files without project -> L165
    ctx = SimpleNamespace(
        workspace_id="ws-1",
        run_id="r-1",
        invocation_id="inv-1",
        idempotency_key="idem-1",
    )
    assert await project_runtime.save_project_files(cfg, run_no_proj, ctx, None, {}, {}) == {}

    # save_project_files: work file conflicts with source path -> L178
    run_proj = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="console",
        consumer_id="u-1",
        execution_user_id="u-1",
        conversation_id="conv-1",
        application_snapshot={
            "project": {"id": "p-1", "owner_id": "u-1", "conversation_scope": scope_list}
        },
    )
    src_ver = ProjectFileVersion(
        id="v-src", project_id="p-1", path="a.txt", role="source", content_hash="h" * 64
    )
    with (
        patch.object(project_runtime, "get_session_factory", return_value=_session_factory(db)),
        patch.object(project_runtime, "_authorized_project", new=AsyncMock(return_value=project)),
        patch.object(project_runtime, "_cursor", new=AsyncMock(return_value=state)),
        patch.object(
            project_runtime, "_versions", new=AsyncMock(return_value={"a.txt": src_ver})
        ),
    ):
        res = await project_runtime.save_project_files(
            cfg,
            run_proj,
            ctx,
            SimpleNamespace(),
            {"project_snapshot": True, "project_changes": [valid_entry]},
            {},
        )
        assert res["project_saved"] is False and "source path" in res["project_error"]

    # save_project_files: export content hash mismatch -> L195
    platform = SimpleNamespace(read_session_file=AsyncMock(return_value=b"wrong-bytes"))
    with (
        patch.object(project_runtime, "get_session_factory", return_value=_session_factory(db)),
        patch.object(project_runtime, "_authorized_project", new=AsyncMock(return_value=project)),
        patch.object(project_runtime, "_cursor", new=AsyncMock(return_value=state)),
        patch.object(project_runtime, "_versions", new=AsyncMock(return_value={})),
    ):
        await _assert_raises_async(
            ExecutionError,
            project_runtime.save_project_files(
                cfg,
                run_proj,
                ctx,
                platform,
                {"project_snapshot": True, "project_changes": [valid_entry]},
                {},
            ),
        )

    # save_project_files: checkpoint changed during execution (L225) & conflict artifact recovery (L236-237, L243-245, L258)
    content = b"hello world"
    digest = hashlib.sha256(content).hexdigest()
    good_entry = {
        "relative_path": "new.txt",
        "path": "/workspace/new.txt",
        "sha256": digest,
        "size_bytes": len(content),
        "deleted": False,
    }
    work_old = ProjectFileVersion(
        id="v-old", project_id="p-1", path="removed.txt", role="work", content_hash="0" * 64
    )
    platform_ok = SimpleNamespace(read_session_file=AsyncMock(return_value=content))
    token = execution_scope.set(
        ExecutionScope(
            workspace_id="ws-1",
            invocation_id="inv-1",
            run_id="r-1",
            worker_task_id="task-1",
        )
    )
    try:
        # L225: file_heads changed
        state_a = ProjectRunState(run_id="r-1", project_id="p-1", file_heads={"x": "v1"})
        state_b = ProjectRunState(run_id="r-1", project_id="p-1", file_heads={"x": "v2"})
        with (
            patch.object(project_runtime, "get_session_factory", return_value=_session_factory(db)),
            patch.object(project_runtime, "_authorized_project", new=AsyncMock(return_value=project)),
            patch.object(project_runtime, "_cursor", new=AsyncMock(side_effect=[state_a, state_b])),
            patch.object(project_runtime, "_versions", new=AsyncMock(return_value={})),
            patch.object(project_runtime.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
        ):
            await _assert_raises_async(
                ExecutionError,
                project_runtime.save_project_files(
                    cfg,
                    run_proj,
                    ctx,
                    platform_ok,
                    {"project_snapshot": True, "project_changes": [good_entry]},
                    {},
                ),
            )

        # L236-237 (deleted conflict) + L243-245, L258 (non-empty content conflict artifact)
        state_same = ProjectRunState(
            run_id="r-1", project_id="p-1", file_heads={"removed.txt": "v-old"}
        )
        fake_link = SimpleNamespace(
            artifact_id="art-1",
            filename="project-conflict.bin",
            content_hash=digest,
            download_url="/dl/art-1",
            size_bytes=len(content),
        )
        with (
            patch.object(project_runtime, "get_session_factory", return_value=_session_factory(db)),
            patch.object(project_runtime, "_authorized_project", new=AsyncMock(return_value=project)),
            patch.object(project_runtime, "_cursor", new=AsyncMock(return_value=state_same)),
            patch.object(
                project_runtime, "_versions", new=AsyncMock(return_value={"removed.txt": work_old})
            ),
            patch.object(project_runtime.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
            patch.object(
                project_runtime,
                "save_changes",
                new=AsyncMock(side_effect=ProjectFileConflict("conflict")),
            ),
            patch.object(
                project_runtime,
                "create_generated_artifact",
                new=AsyncMock(return_value=fake_link),
            ),
        ):
            res = await project_runtime.save_project_files(
                cfg,
                run_proj,
                ctx,
                platform_ok,
                {"project_snapshot": True, "project_changes": [good_entry]},
                {},
            )
            assert res["project_saved"] is False
            assert len(res["project_conflicts"]) == 2
    finally:
        execution_scope.reset(token)


async def test_projects_dependencies_gaps() -> None:
    db = _FakeDB()
    # _eligible: missing fingerprint / bad manager (L24), unknown skill version_id (L30)
    run_no_fp = AgentRun(application_snapshot={})
    assert project_deps._eligible(run_no_fp, "run:bash", "python") is False

    run_elig = AgentRun(
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="public",
        consumer_id="u-1",
        execution_user_id="u-1",
        conversation_id="conv-1",
        worker_task_id="wt-1",
        application_snapshot={
            "execution_profile": {
                "fingerprint": "fp-1",
                "egress_domains": list(PYTHON_PACKAGE_DOMAINS) + list(NODE_PACKAGE_DOMAINS),
            },
            "project": {
                "id": "p-1",
                "owner_id": "u-1",
                "conversation_scope": ["ws-1", "a-1", "public", "u-1", "conv-1"],
                "dependency_locks": {},
            },
        },
        tool_snapshots=[{"execution_spec": {"builtin": "install_dependencies"}}],
        skill_snapshots=[{"version_id": "sv-1"}],
    )
    assert project_deps._eligible(run_elig, "sv-missing", "python") is False

    # _tree branches: conversation wrong workspace (L54), invalid shared scope (L68),
    # project missing/dissolved (L79), tree wrong owner (L87)
    private_tree = AgentProject(id="p-1", workspace_id="ws-1", created_by_user_id="u-1")
    bad_conv = ChatConversation(
        workspace_id="ws-other", agent_id="a-1", owner_user_id="u-1", conversation_id="conv-1"
    )
    with patch.object(project_deps.chat, "get_conversation", new=AsyncMock(return_value=bad_conv)):
        assert await project_deps._tree(db, run_elig, private_tree, lock=False) is None

    run_bad_shared = AgentRun(
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="public",
        consumer_id="u-1",
        conversation_id="conv-1",
        application_snapshot={
            "chat_project": {
                "id": "cp-1",
                "workspace_id": "ws-wrong",
                "agent_id": "a-1",
                "owner_id": "u-1",
                "source_tree": {"id": "st-1"},
            }
        },
    )
    ok_conv = ChatConversation(
        workspace_id="ws-1",
        agent_id="a-1",
        owner_user_id="u-1",
        conversation_id="conv-1",
        project_id="cp-1",
    )
    with patch.object(project_deps.chat, "get_conversation", new=AsyncMock(return_value=ok_conv)):
        assert await project_deps._tree(db, run_bad_shared, private_tree, lock=False) is None

    run_shared = AgentRun(
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="public",
        consumer_id="u-1",
        conversation_id="conv-1",
        application_snapshot={
            "chat_project": {
                "id": "cp-1",
                "workspace_id": "ws-1",
                "agent_id": "a-1",
                "owner_id": "u-1",
                "source_tree": {"id": "st-1"},
            }
        },
    )
    with (
        patch.object(project_deps.chat, "get_conversation", new=AsyncMock(return_value=ok_conv)),
        patch.object(project_deps.chat, "get_project", new=AsyncMock(return_value=None)),
    ):
        assert await project_deps._tree(db, run_shared, private_tree, lock=False) is None

    cp_ok = ChatProject(
        id="cp-1",
        workspace_id="ws-1",
        agent_id="a-1",
        owner_user_id="u-1",
        file_tree_id="st-1",
    )
    wrong_owner_tree = AgentProject(id="st-1", workspace_id="ws-1", created_by_user_id="other")
    with (
        patch.object(project_deps.chat, "get_conversation", new=AsyncMock(return_value=ok_conv)),
        patch.object(project_deps.chat, "get_project", new=AsyncMock(return_value=cp_ok)),
        patch.object(
            project_deps.repository, "get_project", new=AsyncMock(return_value=wrong_owner_tree)
        ),
    ):
        assert await project_deps._tree(db, run_shared, private_tree, lock=False) is None

    # freeze_dependencies when _tree returns None -> L114
    with patch.object(project_deps, "_tree", new=AsyncMock(return_value=None)):
        assert await project_deps.freeze_dependencies(db, run_elig, private_tree) == {}

    # _scope returns None when run mismatch (L153), ineligible (L169), state missing (L172)
    ctx = SimpleNamespace(
        origin="agent",
        run_id="r-1",
        run_worker_task_id="wt-1",
        approval_required=True,
        access_source="public",
        workspace_id="ws-1",
        execution_user_id="u-1",
    )
    with patch.object(project_deps.runs, "get_agent_run_by_id", new=AsyncMock(return_value=None)):
        assert await project_deps._scope(db, ctx, {"manager": "python"}) is None

    with patch.object(
        project_deps.runs, "get_agent_run_by_id", new=AsyncMock(return_value=run_elig)
    ):
        assert await project_deps._scope(db, ctx, {"manager": "ruby"}) is None

    with (
        patch.object(
            project_deps.runs, "get_agent_run_by_id", new=AsyncMock(return_value=run_elig)
        ),
        patch.object(project_deps.repository, "get_run_state", new=AsyncMock(return_value=None)),
    ):
        assert await project_deps._scope(db, ctx, {"manager": "python"}) is None

    # checkpoint_dependencies early returns -> L217, L227, L230, L233-234, L242, L245, L264
    state = ProjectRunState(run_id="r-1", project_id="p-1", dependency_locks={})
    good_inv = SimpleNamespace(
        status="succeeded",
        approved_at=utc_now(),
        approved_by_user_id="u-1",
        arguments={"manager": "python", "packages": ["requests"]},
        result_data={
            "exit_code": 0,
            "manager": "python",
            "packages": ["requests"],
            "environment_hash": "a" * 64,
        },
    )
    # L217: bad result_data
    bad_inv = SimpleNamespace(
        **{**good_inv.__dict__, "result_data": {"exit_code": 1}}
    )
    with (
        patch.object(
            project_deps,
            "_scope",
            new=AsyncMock(return_value=(run_elig, state, "run:bash", "python", [])),
        ),
        patch.object(project_deps.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
    ):
        await project_deps.checkpoint_dependencies(db, ctx, bad_inv)

    # L227: inactive/missing owner
    with (
        patch.object(
            project_deps,
            "_scope",
            new=AsyncMock(return_value=(run_elig, state, "run:bash", "python", [])),
        ),
        patch.object(project_deps.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
        patch.object(project_deps.users, "get_user_by_id", new=AsyncMock(return_value=None)),
    ):
        await project_deps.checkpoint_dependencies(db, ctx, good_inv)

    # L230, L233-234: build_workspace_context raises HTTPException
    owner = _make_user("u-1")
    with (
        patch.object(
            project_deps,
            "_scope",
            new=AsyncMock(return_value=(run_elig, state, "run:bash", "python", [])),
        ),
        patch.object(project_deps.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
        patch.object(project_deps.users, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(
            project_deps,
            "build_workspace_context",
            new=AsyncMock(side_effect=HTTPException(403, "no access")),
        ),
    ):
        await project_deps.checkpoint_dependencies(db, ctx, good_inv)

    # L242: _tree returns None
    with (
        patch.object(
            project_deps,
            "_scope",
            new=AsyncMock(return_value=(run_elig, state, "run:bash", "python", [])),
        ),
        patch.object(project_deps.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
        patch.object(project_deps.users, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(project_deps, "build_workspace_context", new=AsyncMock()),
        patch.object(project_deps.repository, "get_project", new=AsyncMock(return_value=private_tree)),
        patch.object(project_deps, "_tree", new=AsyncMock(return_value=None)),
    ):
        await project_deps.checkpoint_dependencies(db, ctx, good_inv)

    # L245: packages already installed in state.dependency_locks
    dup_state = ProjectRunState(
        run_id="r-1",
        project_id="p-1",
        dependency_locks={
            "run:bash": [{"manager": "python", "packages": ["requests"], "environment_hash": "a" * 64}]
        },
    )
    with (
        patch.object(
            project_deps,
            "_scope",
            new=AsyncMock(return_value=(run_elig, dup_state, "run:bash", "python", [])),
        ),
        patch.object(project_deps.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
        patch.object(project_deps.users, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(project_deps, "build_workspace_context", new=AsyncMock()),
        patch.object(project_deps.repository, "get_project", new=AsyncMock(return_value=private_tree)),
        patch.object(project_deps, "_tree", new=AsyncMock(return_value=private_tree)),
    ):
        await project_deps.checkpoint_dependencies(db, ctx, good_inv)

    # L264: serialized locks exceed _MAX_LOCK_BYTES
    huge_inv = SimpleNamespace(
        **{
            **good_inv.__dict__,
            "arguments": {"manager": "python", "packages": ["p" * 9000]},
            "result_data": {
                "exit_code": 0,
                "manager": "python",
                "packages": ["p" * 9000],
                "environment_hash": "a" * 64,
            },
        }
    )
    fresh_state = ProjectRunState(run_id="r-1", project_id="p-1", dependency_locks={})
    save_proj_mock = AsyncMock()
    with (
        patch.object(
            project_deps,
            "_scope",
            new=AsyncMock(return_value=(run_elig, fresh_state, "run:bash", "python", [])),
        ),
        patch.object(project_deps.repository, "lock_run_writer", new=AsyncMock(return_value=True)),
        patch.object(project_deps.users, "get_user_by_id", new=AsyncMock(return_value=owner)),
        patch.object(project_deps, "build_workspace_context", new=AsyncMock()),
        patch.object(project_deps.repository, "get_project", new=AsyncMock(return_value=private_tree)),
        patch.object(project_deps, "_tree", new=AsyncMock(return_value=private_tree)),
        patch.object(project_deps.repository, "save_run_state", new=AsyncMock()),
        patch.object(project_deps.repository, "save_project", new=save_proj_mock),
    ):
        await project_deps.checkpoint_dependencies(db, ctx, huge_inv)
        save_proj_mock.assert_not_awaited()


async def test_projects_service_gaps() -> None:
    db = _FakeDB()
    project = AgentProject(id="p-1", workspace_id="ws-1", created_by_user_id="u-1", revision=1)

    # require_project 404 -> L31
    with patch.object(project_service.repository, "get_project", new=AsyncMock(return_value=None)):
        exc = await _assert_raises_async(
            HTTPException, project_service.require_project(db, "ws-1", "p-1", "u-1")
        )
        assert exc.status_code == 404

    # save_changes: duplicate path (L46), deleted with content (L54), run changing source (L56),
    # retry idempotent write (L67), history limit exceeded (L97)
    with patch.object(project_service.repository, "latest_files", new=AsyncMock(return_value=[])):
        await _assert_raises_async(
            ValueError,
            project_service.save_changes(
                db,
                project,
                [
                    {"path": "a.txt", "role": "work", "content": b"1"},
                    {"path": "a.txt", "role": "work", "content": b"2"},
                ],
            ),
        )
        await _assert_raises_async(
            ValueError,
            project_service.save_changes(
                db,
                project,
                [{"path": "a.txt", "role": "work", "deleted": True, "content": b"x"}],
            ),
        )
        await _assert_raises_async(
            ValueError,
            project_service.save_changes(
                db,
                project,
                [{"path": "a.txt", "role": "source", "content": b"x"}],
                run_id="r-1",
            ),
        )

    digest = hashlib.sha256(b"same").hexdigest()
    existing_ver = ProjectFileVersion(
        id="v-2",
        project_id="p-1",
        path="a.txt",
        role="work",
        previous_version_id="v-1",
        deleted=False,
        content_hash=digest,
        size_bytes=4,
    )
    with (
        patch.object(
            project_service.repository, "latest_files", new=AsyncMock(return_value=[existing_ver])
        ),
        patch.object(project_service.repository, "history_bytes", new=AsyncMock(return_value=0)),
    ):
        _, saved = await project_service.save_changes(
            db,
            project,
            [
                {
                    "path": "a.txt",
                    "role": "work",
                    "content": b"same",
                    "expected_version_id": "v-1",
                }
            ],
        )
        assert saved == []

    with (
        patch.object(project_service.repository, "latest_files", new=AsyncMock(return_value=[])),
        patch.object(
            project_service.repository,
            "history_bytes",
            new=AsyncMock(return_value=256 * 1024 * 1024),
        ),
    ):
        await _assert_raises_async(
            ValueError,
            project_service.save_changes(
                db,
                project,
                [{"path": "b.txt", "role": "work", "content": b"123"}],
            ),
        )

    # conversation_run_snapshot: missing agent (L153), invalid scope (L173), ProjectFileConflict -> 409 (L214-215), ValueError -> 422 (L216-217)
    run = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="console",
        consumer_id="u-1",
        conversation_id="conv-1",
    )
    with patch("app.infra.db.repositories.agents.repository.lock_agent", new=AsyncMock(return_value=None)):
        exc = await _assert_raises_async(
            HTTPException, project_service.conversation_run_snapshot(db, run)
        )
        assert exc.status_code == 404

    agent_ok = Agent(id="a-1", workspace_id="ws-1")
    prev_bad = AgentRun(
        application_snapshot={"project": {"id": "p-1", "conversation_scope": ["wrong"]}}
    )
    with (
        patch("app.infra.db.repositories.agents.repository.lock_agent", new=AsyncMock(return_value=agent_ok)),
        patch(
            "app.infra.db.repositories.agents.repository.list_agent_runs",
            new=AsyncMock(return_value=[prev_bad]),
        ),
    ):
        await _assert_raises_async(
            ValueError, project_service.conversation_run_snapshot(db, run)
        )

    for err, expected_code in ((ProjectFileConflict("conflict"), 409), (ValueError("bad"), 422)):
        with (
            patch("app.infra.db.repositories.agents.repository.lock_agent", new=AsyncMock(return_value=agent_ok)),
            patch("app.infra.db.repositories.agents.repository.list_agent_runs", new=AsyncMock(return_value=[])),
            patch.object(project_service.repository, "save_project", new=AsyncMock(return_value=project)),
            patch.object(project_service.repository, "latest_files", new=AsyncMock(return_value=[])),
            patch.object(project_service, "save_changes", new=AsyncMock(side_effect=err)),
        ):
            exc = await _assert_raises_async(
                HTTPException,
                project_service.conversation_run_snapshot(
                    db, run, files=[{"path": "a.txt", "content": b"x"}]
                ),
            )
            assert exc.status_code == expected_code


async def test_projects_chat_gaps() -> None:
    db = _FakeDB()
    actor = _make_user("u-1")
    ws_ctx = SimpleNamespace(agent=Agent(id="a-1", workspace_id="ws-1"))

    # _scope write lock_agent returns None -> L43
    with (
        patch.object(
            project_chat, "get_workspace_published_agent_context", new=AsyncMock(return_value=ws_ctx)
        ),
        patch.object(project_chat.runs, "lock_agent", new=AsyncMock(return_value=None)),
    ):
        exc = await _assert_raises_async(
            HTTPException, project_chat._scope(db, "a-1", actor, write=True)
        )
        assert exc.status_code == 404

    # move_conversation creating ChatConversation from existing runs -> L160
    with (
        patch.object(project_chat, "_scope", new=AsyncMock(return_value="ws-1")),
        patch.object(project_chat.repository, "get_conversation", new=AsyncMock(return_value=None)),
        patch.object(
            project_chat.runs,
            "list_agent_runs",
            new=AsyncMock(return_value=[AgentRun(id="r-1")]),
        ),
        patch.object(project_chat, "_require_idle", new=AsyncMock()),
        patch.object(
            project_chat.repository,
            "save_conversation",
            new=AsyncMock(side_effect=lambda _db, conv: conv),
        ),
    ):
        conv = await project_chat.move_conversation(db, "a-1", actor, "conv-1", None)
        assert conv.conversation_id == "conv-1"

    # _add_files path too long (L206) and save_changes raises ValueError (L226-227)
    cp = ChatProject(id="cp-1", workspace_id="ws-1", agent_id="a-1", owner_user_id="u-1", file_tree_id="t-1")
    tree = AgentProject(id="t-1", workspace_id="ws-1", created_by_user_id="u-1")
    exc = await _assert_raises_async(
        HTTPException, project_chat._add_files(db, cp, tree, [("a" * 510, b"1")])
    )
    assert exc.status_code == 422

    with (
        patch.object(project_chat.files, "latest_files", new=AsyncMock(return_value=[])),
        patch.object(project_chat, "save_changes", new=AsyncMock(side_effect=ValueError("bad"))),
    ):
        exc = await _assert_raises_async(
            HTTPException, project_chat._add_files(db, cp, tree, [("a.txt", b"1")])
        )
        assert exc.status_code == 422

    # save_artifact with child run (L259) and mismatched consumer/agent (L265)
    art = SimpleNamespace(run_id="child-r", filename="out.txt", content=b"hi")
    child_r = AgentRun(id="child-r", parent_run_id="root-r", root_run_id="root-r")
    root_r = AgentRun(id="root-r", agent_id="other-agent", access_source="public", consumer_id="u-1")
    with (
        patch.object(project_chat, "_source_tree", new=AsyncMock(return_value=(cp, tree))),
        patch.object(project_chat, "get_authorized_artifact", new=AsyncMock(return_value=art)),
        patch.object(
            project_chat.runs,
            "get_agent_run_by_id",
            new=AsyncMock(side_effect=[child_r, root_r]),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException, project_chat.save_artifact(db, "a-1", actor, "cp-1", "art-1")
        )
        assert exc.status_code == 404

    # read_file 404 (L276) and delete_file 404 (L301)
    with (
        patch.object(project_chat, "_source_tree", new=AsyncMock(return_value=(cp, tree))),
        patch.object(project_chat.files, "get_version", new=AsyncMock(return_value=None)),
        patch.object(project_chat.files, "latest_files", new=AsyncMock(return_value=[])),
    ):
        exc = await _assert_raises_async(
            HTTPException, project_chat.read_file(db, "a-1", actor, "cp-1", "v-missing")
        )
        assert exc.status_code == 404

    with (
        patch.object(project_chat, "_source_tree", new=AsyncMock(return_value=(cp, tree))),
        patch.object(project_chat.files, "latest_files", new=AsyncMock(return_value=[])),
    ):
        exc = await _assert_raises_async(
            HTTPException, project_chat.delete_file(db, "a-1", actor, "cp-1", "v-missing")
        )
        assert exc.status_code == 404

    # frozen_source_versions scope invalid (L369) and version snapshot mismatch (L386)
    bad_scope_run = AgentRun(
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="console",
        consumer_id="u-1",
        application_snapshot={"chat_project": {"id": "cp-1", "workspace_id": "ws-1"}},
    )
    await _assert_raises_async(ValueError, project_chat.frozen_source_versions(db, bad_scope_run))

    snap_run = AgentRun(
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="public",
        consumer_id="u-1",
        application_snapshot={
            "chat_project": {
                "id": "cp-1",
                "workspace_id": "ws-1",
                "agent_id": "a-1",
                "owner_id": "u-1",
                "source_tree": {
                    "id": "t-1",
                    "files": [
                        {
                            "version_id": "v-1",
                            "path": "a.txt",
                            "deleted": False,
                            "sha256": "a" * 64,
                        }
                    ],
                },
            }
        },
    )
    with (
        patch.object(project_chat, "require_project", new=AsyncMock(return_value=tree)),
        patch.object(project_chat.files, "version_metadata", new=AsyncMock(return_value={})),
    ):
        await _assert_raises_async(ValueError, project_chat.frozen_source_versions(db, snap_run))


# ---------------------------------------------------------------------------
# 6. Application Identity: enterprise.py, invitations.py, service.py, sessions.py
# ---------------------------------------------------------------------------


async def test_identity_enterprise_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    actor = _make_user("admin-1")
    target = _make_user("u-2")
    conn = EnterpriseIdentityConnection(
        id="conn-1",
        workspace_id="ws-1",
        provider="feishu",
        name="Feishu",
        client_id="cli-1",
        client_secret_ciphertext="enc",
        tenant_id="tenant-1",
        enabled=True,
    )
    ident = EnterpriseIdentity(
        id="eid-1",
        connection_id="conn-1",
        subject_id="sub-1",
        user_id=None,
        status="active",
    )

    # bind_identity IntegrityError -> L321-323
    with (
        patch.object(
            enterprise_service.identity_repository,
            "get_identity_by_id",
            new=AsyncMock(return_value=ident),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "get_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(
            enterprise_service.workspace_repository,
            "get_workspace_member_row",
            new=AsyncMock(return_value=(SimpleNamespace(), target)),
        ),
        patch.object(
            enterprise_service.user_repository,
            "delete_refresh_sessions_for_enterprise_identity",
            new=AsyncMock(),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "save_identity",
            new=AsyncMock(side_effect=_integrity_error()),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            enterprise_service.bind_identity(db, "ws-1", "eid-1", "u-2", actor),
        )
        assert exc.status_code == 409

    # complete_login helper
    raw_state = "state-token"
    nonce = "browser-nonce"

    def _fresh_state() -> EnterpriseLoginState:
        return EnterpriseLoginState(
            connection_id="conn-1",
            state_hash=enterprise_service._digest(raw_state),
            browser_nonce_hash=enterprise_service._digest(nonce),
            next_path="/app",
            expires_at=utc_now() + timedelta(minutes=5),
            used_at=None,
        )

    # 1. Empty tenant_id on connection -> L407
    no_tenant_conn = EnterpriseIdentityConnection(
        id="conn-1",
        workspace_id="ws-1",
        provider="feishu",
        client_id="cli-1",
        tenant_id="  ",
        enabled=True,
    )
    with (
        patch.object(
            enterprise_service.identity_repository,
            "lock_login_state",
            new=AsyncMock(return_value=_fresh_state()),
        ),
        patch.object(enterprise_service.identity_repository, "save_login_state", new=AsyncMock()),
        patch.object(
            enterprise_service.identity_repository,
            "get_connection_by_id",
            new=AsyncMock(return_value=no_tenant_conn),
        ),
    ):
        exc = await _assert_raises_async(
            enterprise_service.EnterpriseLoginRejected,
            enterprise_service.complete_login(db, "feishu", raw_state, nonce, "code", cfg),
        )
        assert exc.code == "tenant_mismatch"

    # 2. Connection changed/disabled before lock_connection_by_id -> L447-448
    principal = ExternalPrincipal(
        subject_id="sub-1", tenant_id="tenant-1", display_name="Alice", email="a@example.com"
    )
    with (
        patch.object(
            enterprise_service.identity_repository,
            "lock_login_state",
            new=AsyncMock(return_value=_fresh_state()),
        ),
        patch.object(enterprise_service.identity_repository, "save_login_state", new=AsyncMock()),
        patch.object(
            enterprise_service.identity_repository,
            "get_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(enterprise_service, "application_secret_key", return_value="k"),
        patch.object(enterprise_service, "decrypt_secret", return_value="sec"),
        patch.object(
            enterprise_service, "resolve_external_principal", new=AsyncMock(return_value=principal)
        ),
        patch.object(
            enterprise_service.identity_repository,
            "lock_connection_by_id",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            enterprise_service.EnterpriseLoginRejected,
            enterprise_service.complete_login(db, "feishu", raw_state, nonce, "code", cfg),
        )
        assert exc.code == "invalid_state"

    # 3. save_identity IntegrityError recovery + identity_disabled (L465-476, L485-486)
    disabled_ident = EnterpriseIdentity(
        id="eid-dis",
        connection_id="conn-1",
        subject_id="sub-1",
        user_id="u-2",
        status="disabled",
    )
    with (
        patch.object(
            enterprise_service.identity_repository,
            "lock_login_state",
            new=AsyncMock(return_value=_fresh_state()),
        ),
        patch.object(enterprise_service.identity_repository, "save_login_state", new=AsyncMock()),
        patch.object(
            enterprise_service.identity_repository,
            "get_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(enterprise_service, "application_secret_key", return_value="k"),
        patch.object(enterprise_service, "decrypt_secret", return_value="sec"),
        patch.object(
            enterprise_service, "resolve_external_principal", new=AsyncMock(return_value=principal)
        ),
        patch.object(
            enterprise_service.identity_repository,
            "lock_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "lock_identity_by_subject",
            new=AsyncMock(side_effect=[None, disabled_ident]),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "save_identity",
            new=AsyncMock(side_effect=[_integrity_error(), disabled_ident]),
        ),
    ):
        exc = await _assert_raises_async(
            enterprise_service.EnterpriseLoginRejected,
            enterprise_service.complete_login(db, "feishu", raw_state, nonce, "code", cfg),
        )
        assert exc.code == "identity_disabled"

    # 4. save_identity IntegrityError when re-lock returns None -> L471
    with (
        patch.object(
            enterprise_service.identity_repository,
            "lock_login_state",
            new=AsyncMock(return_value=_fresh_state()),
        ),
        patch.object(enterprise_service.identity_repository, "save_login_state", new=AsyncMock()),
        patch.object(
            enterprise_service.identity_repository,
            "get_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(enterprise_service, "application_secret_key", return_value="k"),
        patch.object(enterprise_service, "decrypt_secret", return_value="sec"),
        patch.object(
            enterprise_service, "resolve_external_principal", new=AsyncMock(return_value=principal)
        ),
        patch.object(
            enterprise_service.identity_repository,
            "lock_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "lock_identity_by_subject",
            new=AsyncMock(side_effect=[None, None]),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "save_identity",
            new=AsyncMock(side_effect=_integrity_error()),
        ),
    ):
        await _assert_raises_async(
            IntegrityError,
            enterprise_service.complete_login(db, "feishu", raw_state, nonce, "code", cfg),
        )

    # 5. Active identity but user inactive / no workspace membership -> L493-494
    active_ident = EnterpriseIdentity(
        id="eid-act",
        connection_id="conn-1",
        subject_id="sub-1",
        user_id="u-2",
        status="active",
    )
    with (
        patch.object(
            enterprise_service.identity_repository,
            "lock_login_state",
            new=AsyncMock(return_value=_fresh_state()),
        ),
        patch.object(enterprise_service.identity_repository, "save_login_state", new=AsyncMock()),
        patch.object(
            enterprise_service.identity_repository,
            "get_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(enterprise_service, "application_secret_key", return_value="k"),
        patch.object(enterprise_service, "decrypt_secret", return_value="sec"),
        patch.object(
            enterprise_service, "resolve_external_principal", new=AsyncMock(return_value=principal)
        ),
        patch.object(
            enterprise_service.identity_repository,
            "lock_connection_by_id",
            new=AsyncMock(return_value=conn),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "lock_identity_by_subject",
            new=AsyncMock(return_value=active_ident),
        ),
        patch.object(
            enterprise_service.identity_repository,
            "save_identity",
            new=AsyncMock(return_value=active_ident),
        ),
        patch.object(
            enterprise_service.user_repository, "get_user_by_id", new=AsyncMock(return_value=target)
        ),
        patch.object(
            enterprise_service.workspace_repository,
            "get_workspace_membership",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            enterprise_service.EnterpriseLoginRejected,
            enterprise_service.complete_login(db, "feishu", raw_state, nonce, "code", cfg),
        )
        assert exc.code == "access_denied"


async def test_identity_invitations_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    actor = _make_user("admin-1")

    # revoke_workspace_invitation already revoked -> L219
    revoked_inv = WorkspaceInvitation(
        id="inv-1", workspace_id="ws-1", revoked_at=utc_now()
    )
    with patch.object(
        invitation_service.invitation_repository,
        "get_by_id",
        new=AsyncMock(return_value=revoked_inv),
    ):
        await invitation_service.revoke_workspace_invitation(db, "ws-1", "inv-1", actor)

    payload = WorkspaceInvitationAcceptRequest(
        token="tok-12345678901234567890", password="Password@123!"
    )

    # accept_workspace_invitation personal invite missing email -> L296
    bad_personal = WorkspaceInvitation(
        id="inv-2", workspace_id="ws-1", username="alice", email=None, name="Alice"
    )
    with patch.object(
        invitation_service.invitation_repository,
        "get_by_token_hash",
        new=AsyncMock(return_value=bad_personal),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            invitation_service.accept_workspace_invitation(db, payload, cfg),
        )
        assert exc.status_code == 400

    # accept_workspace_invitation disappears on re-fetch after hashing -> L303
    ok_personal = WorkspaceInvitation(
        id="inv-3",
        workspace_id="ws-1",
        username="alice",
        email="alice@example.com",
        name="Alice",
        role="member",
        invited_by_user_id="admin-1",
    )
    with (
        patch.object(
            invitation_service.invitation_repository,
            "get_by_token_hash",
            new=AsyncMock(side_effect=[ok_personal, None]),
        ),
        patch.object(
            invitation_service.user_repository,
            "find_users_by_identity",
            new=AsyncMock(return_value=[]),
        ),
        patch.object(
            invitation_service, "hash_password_async", new=AsyncMock(return_value="hashed")
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            invitation_service.accept_workspace_invitation(db, payload, cfg),
        )
        assert exc.status_code == 400

    # accept_workspace_invitation missing workspace -> L306
    with (
        patch.object(
            invitation_service.invitation_repository,
            "get_by_token_hash",
            new=AsyncMock(return_value=ok_personal),
        ),
        patch.object(
            invitation_service.user_repository,
            "find_users_by_identity",
            new=AsyncMock(return_value=[]),
        ),
        patch.object(
            invitation_service, "hash_password_async", new=AsyncMock(return_value="hashed")
        ),
        patch.object(
            invitation_service.workspace_repository,
            "get_workspace_by_id",
            new=AsyncMock(return_value=None),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            invitation_service.accept_workspace_invitation(db, payload, cfg),
        )
        assert exc.status_code == 404

    # accept_workspace_invitation IntegrityError -> L367-369
    ws_active = SimpleNamespace(id="ws-1", name="WS", status="active")
    with (
        patch.object(
            invitation_service.invitation_repository,
            "get_by_token_hash",
            new=AsyncMock(return_value=ok_personal),
        ),
        patch.object(
            invitation_service.user_repository,
            "find_users_by_identity",
            new=AsyncMock(return_value=[]),
        ),
        patch.object(
            invitation_service, "hash_password_async", new=AsyncMock(return_value="hashed")
        ),
        patch.object(
            invitation_service.workspace_repository,
            "get_workspace_by_id",
            new=AsyncMock(return_value=ws_active),
        ),
        patch.object(
            invitation_service.user_repository,
            "create_user",
            new=AsyncMock(side_effect=_integrity_error()),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            invitation_service.accept_workspace_invitation(db, payload, cfg),
        )
        assert exc.status_code == 409


async def test_identity_service_and_sessions_gaps() -> None:
    db = _FakeDB()
    cfg = build_settings()
    actor = _make_user("admin-1", is_global_admin=True)
    pw_old = "OldPassword@123!"
    pw_new = "NewPassword@456!"
    old_hash = hash_password(pw_old)
    new_hash = hash_password(pw_new)
    user = _make_user("u-1", password_hash=old_hash)

    # update_user missing locked_user -> L324
    with patch.object(
        identity_service.user_repository, "lock_user", new=AsyncMock(return_value=None)
    ):
        exc = await _assert_raises_async(
            HTTPException,
            identity_service.update_user(db, user, actor, UserUpdateRequest(name="Bob")),
        )
        assert exc.status_code == 404

    # change_user_password missing locked_user -> L383
    with patch.object(
        identity_service.user_repository, "lock_user", new=AsyncMock(return_value=None)
    ):
        exc = await _assert_raises_async(
            HTTPException,
            identity_service.change_user_password(db, user, actor, pw_new, cfg),
        )
        assert exc.status_code == 404

    # change_password: locked_user missing/inactive -> L683
    with patch.object(
        identity_service.user_repository, "lock_user", new=AsyncMock(return_value=None)
    ):
        exc = await _assert_raises_async(
            HTTPException,
            identity_service.change_password(db, user, pw_new, cfg, current_password=pw_old),
        )
        assert exc.status_code == 401

    # change_password: concurrent password change invalidates current_password -> L686, L690
    changed_user = _make_user("u-1", password_hash=hash_password("OtherPassword@789!"))
    with patch.object(
        identity_service.user_repository, "lock_user", new=AsyncMock(return_value=changed_user)
    ):
        exc = await _assert_raises_async(
            HTTPException,
            identity_service.change_password(db, user, pw_new, cfg, current_password=pw_old),
        )
        assert exc.status_code == 400

    # change_password: concurrent password change where new_password now matches -> L691-692
    # Simulate different hash string that still verifies current_password, and matches new_password check.
    same_new_user = _make_user("u-1", password_hash=new_hash)
    with (
        patch.object(
            identity_service.user_repository, "lock_user", new=AsyncMock(return_value=same_new_user)
        ),
        patch.object(
            identity_service,
            "verify_password_async",
            new=AsyncMock(side_effect=[True, False, True, True]),
        ),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            identity_service.change_password(db, user, pw_new, cfg, current_password=pw_old),
        )
        assert exc.status_code == 400

    # revoke_other_user_sessions -> sessions.py L94-96, L99-100, L103
    revoke_mock = AsyncMock()
    active_sess = SimpleNamespace(id="sess-curr")
    with (
        patch.object(
            session_service.user_repository,
            "get_active_refresh_session",
            new=AsyncMock(return_value=active_sess),
        ),
        patch.object(
            session_service.user_repository, "revoke_other_refresh_sessions", new=revoke_mock
        ),
    ):
        await session_service.revoke_other_user_sessions(db, user, "raw-refresh-token")
        revoke_mock.assert_awaited_once()
        assert revoke_mock.await_args.args[2] == "sess-curr"


# ---------------------------------------------------------------------------
# 7. Application Memories: extraction.py, service.py, interests.py
# ---------------------------------------------------------------------------


async def test_memories_extraction_gaps() -> None:
    cfg = build_settings()
    job = SimpleNamespace(id="job-1", run_id="r-1", profile_id="prof-1", epoch=1)

    # 1. Missing run -> L49-51
    db = _FakeDB()
    finish_mock = AsyncMock()
    with (
        patch.object(memory_extraction, "get_session_factory", return_value=_session_factory(db)),
        patch.object(memory_extraction.repository, "claim_job", new=AsyncMock(return_value=job)),
        patch.object(memory_extraction.runs, "get_agent_run_by_id", new=AsyncMock(return_value=None)),
        patch.object(memory_extraction.repository, "finish_job", new=finish_mock),
    ):
        await memory_extraction.extract_memories("job-1", cfg)
        finish_mock.assert_awaited_once()

    # Common fixtures for remaining extraction branches
    now = utc_now()
    run = AgentRun(
        id="r-1",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="console",
        consumer_id="u-1",
        execution_user_id="u-1",
        model_id="m-1",
        status="succeeded",
        goal="Remember I prefer Python and dark mode.",
        result="",
        created_at=now,
        application_snapshot={"user_memory": {"enabled": True, "profile_id": "prof-1", "automatic": True}},
    )
    profile = MemoryPreferences(
        id="prof-1", workspace_id="ws-1", user_id="u-1", enabled=True, automatic=True, epoch=1
    )
    reg_model = SimpleNamespace(provider_type="openai", meta={})

    # 2. Truncated finish_reason == "length" -> L175 + exception handler L280-282, L288, L293-294
    db = _FakeDB()
    fake_model = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value=SimpleNamespace(text="[]", response_metadata={"finish_reason": "length"})
        )
    )
    finish_mock = AsyncMock()
    with (
        patch.object(memory_extraction, "get_session_factory", return_value=_session_factory(db)),
        patch.object(memory_extraction.repository, "claim_job", new=AsyncMock(return_value=job)),
        patch.object(memory_extraction.runs, "get_agent_run_by_id", new=AsyncMock(return_value=run)),
        patch.object(memory_extraction, "_run_profile", new=AsyncMock(return_value=profile)),
        patch.object(memory_extraction.repository, "list_memories", new=AsyncMock(return_value=[])),
        patch.object(memory_extraction, "get_agent_model", new=AsyncMock(return_value=reg_model)),
        patch.object(memory_extraction, "build_chat_model", return_value=fake_model),
        patch.object(memory_extraction.repository, "finish_job", new=finish_mock),
    ):
        await memory_extraction.extract_memories("job-1", cfg)
        finish_mock.assert_awaited_once_with(db, job, retry=True)

    # Permanent ModelProviderStatusError(401) -> retry=False
    db = _FakeDB()
    finish_mock = AsyncMock()
    with (
        patch.object(memory_extraction, "get_session_factory", return_value=_session_factory(db)),
        patch.object(memory_extraction.repository, "claim_job", new=AsyncMock(return_value=job)),
        patch.object(memory_extraction.runs, "get_agent_run_by_id", new=AsyncMock(return_value=run)),
        patch.object(memory_extraction, "_run_profile", new=AsyncMock(return_value=profile)),
        patch.object(memory_extraction.repository, "list_memories", new=AsyncMock(return_value=[])),
        patch.object(
            memory_extraction,
            "get_agent_model",
            new=AsyncMock(side_effect=ModelProviderStatusError(401, "unauthorized")),
        ),
        patch.object(memory_extraction.repository, "finish_job", new=finish_mock),
    ):
        await memory_extraction.extract_memories("job-1", cfg)
        finish_mock.assert_awaited_once_with(db, job, retry=False)

    # 3. owns_job returns False -> L194
    db = _FakeDB()
    ok_model = SimpleNamespace(
        ainvoke=AsyncMock(
            return_value=SimpleNamespace(text="[]", response_metadata={"finish_reason": "stop"})
        )
    )
    finish_mock = AsyncMock()
    with (
        patch.object(memory_extraction, "get_session_factory", return_value=_session_factory(db)),
        patch.object(memory_extraction.repository, "claim_job", new=AsyncMock(return_value=job)),
        patch.object(memory_extraction.runs, "get_agent_run_by_id", new=AsyncMock(return_value=run)),
        patch.object(memory_extraction, "_run_profile", new=AsyncMock(return_value=profile)),
        patch.object(memory_extraction.repository, "list_memories", new=AsyncMock(return_value=[])),
        patch.object(memory_extraction, "get_agent_model", new=AsyncMock(return_value=reg_model)),
        patch.object(memory_extraction, "build_chat_model", return_value=ok_model),
        patch.object(memory_extraction.repository, "owns_job", new=AsyncMock(return_value=False)),
        patch.object(memory_extraction.repository, "finish_job", new=finish_mock),
    ):
        await memory_extraction.extract_memories("job-1", cfg)
        finish_mock.assert_not_awaited()

    # 4. Candidate skipped due to newer/manual item (L239) and MAX_MEMORIES reached (L249)
    db = _FakeDB()
    existing_items = [
        UserMemory(
            id=f"m-{i}",
            profile_id="prof-1",
            key=f"k-{i}",
            content="val",
            origin="manual",
            source_created_at=now + timedelta(seconds=10),
        )
        for i in range(MAX_MEMORIES)
    ]
    candidates = [
        {
            "action": "upsert",
            "key": "k-0",
            "content": "older",
            "category": "preference",
            "origin": "auto",
            "project_id": "",
            "source_quote": "prefer",
            "recall_terms": "",
        },
        {
            "action": "upsert",
            "key": "brand-new-key",
            "content": "overflow",
            "category": "preference",
            "origin": "explicit",
            "project_id": "",
            "source_quote": "prefer",
            "recall_terms": "",
        },
    ]
    save_mock = AsyncMock()
    with (
        patch.object(memory_extraction, "get_session_factory", return_value=_session_factory(db)),
        patch.object(memory_extraction.repository, "claim_job", new=AsyncMock(return_value=job)),
        patch.object(memory_extraction.runs, "get_agent_run_by_id", new=AsyncMock(return_value=run)),
        patch.object(memory_extraction, "_run_profile", new=AsyncMock(return_value=profile)),
        patch.object(
            memory_extraction.repository, "list_memories", new=AsyncMock(return_value=existing_items)
        ),
        patch.object(memory_extraction, "get_agent_model", new=AsyncMock(return_value=reg_model)),
        patch.object(memory_extraction, "build_chat_model", return_value=ok_model),
        patch.object(memory_extraction, "parse_candidates", return_value=candidates),
        patch.object(memory_extraction.repository, "owns_job", new=AsyncMock(return_value=True)),
        patch.object(memory_extraction, "record_interests", new=AsyncMock()),
        patch.object(memory_extraction.repository, "save_memory", new=save_mock),
        patch.object(memory_extraction.repository, "finish_job", new=AsyncMock()),
    ):
        await memory_extraction.extract_memories("job-1", cfg)
        save_mock.assert_not_awaited()


async def test_memories_service_and_interests_gaps() -> None:
    db = _FakeDB()
    actor = _make_user("u-1")
    profile = MemoryPreferences(
        id="prof-1", workspace_id="ws-1", user_id="u-1", enabled=True, automatic=True, epoch=1
    )

    # _project missing -> L59
    with patch.object(memory_service.projects, "get_project", new=AsyncMock(return_value=None)):
        exc = await _assert_raises_async(
            HTTPException, memory_service._project(db, profile, "cp-missing")
        )
        assert exc.status_code == 404

    # get_memory_profile with naive expires_at -> L92
    naive_mem = UserMemory(
        id="m-1",
        profile_id="prof-1",
        key="k",
        content="v",
        category="goal",
        origin="manual",
        expires_at=datetime(2027, 1, 1, 0, 0),
    )
    with (
        patch.object(memory_service, "_profile", new=AsyncMock(return_value=profile)),
        patch.object(memory_service.repository, "list_memories", new=AsyncMock(return_value=[naive_mem])),
        patch.object(
            memory_service.runs, "list_agent_run_sources_by_ids", new=AsyncMock(return_value={})
        ),
        patch.object(memory_service.repository, "memory_agent_names", new=AsyncMock(return_value={})),
        patch.object(memory_service.repository, "list_interests", new=AsyncMock(return_value=[])),
    ):
        prof_resp = await memory_service.get_memory_profile(db, "ws-1", actor)
        assert prof_resp.items[0].expires_at is not None
        assert prof_resp.items[0].expires_at.tzinfo == UTC

    # write_memory MAX_MEMORIES reached -> L195
    full_items = [
        UserMemory(id=f"m-{i}", profile_id="prof-1", key=f"k-{i}", content="c")
        for i in range(MAX_MEMORIES)
    ]
    with (
        patch.object(memory_service, "_profile", new=AsyncMock(return_value=profile)),
        patch.object(memory_service.repository, "list_memories", new=AsyncMock(return_value=full_items)),
    ):
        exc = await _assert_raises_async(
            HTTPException,
            memory_service.write_memory(
                db,
                "ws-1",
                actor,
                MemoryWriteRequest(category="preference", key="new-key", content="new val"),
            ),
        )
        assert exc.status_code == 409

    # _api_profile: get_published_agent_context raises HTTPException (L254-255) & workspace mismatch (L257)
    api_run = AgentRun(
        id="r-api",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="api",
        consumer_id="cred-1",
        application_snapshot={
            "api_memory": {"subject_hash": "a" * 64, "text": "remember this"}
        },
    )
    with patch.object(
        memory_service,
        "get_published_agent_context",
        new=AsyncMock(side_effect=HTTPException(404, "missing")),
    ):
        assert await memory_service._api_profile(db, api_run) is None

    with patch.object(
        memory_service,
        "get_published_agent_context",
        new=AsyncMock(return_value=SimpleNamespace(agent=Agent(workspace_id="ws-other"))),
    ):
        assert await memory_service._api_profile(db, api_run) is None

    # freeze_memory_policy returns early for unsupported access_source -> L271
    auto_run = AgentRun(id="r-auto", depth=0, access_source="automation", application_snapshot={})
    await memory_service.freeze_memory_policy(db, auto_run)
    assert "user_memory" not in auto_run.application_snapshot

    # _run_profile: inactive user (L299), public agent HTTPException (L303-304), unsupported source (L309)
    pub_run = AgentRun(
        id="r-pub",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="public",
        consumer_id="u-1",
        application_snapshot={"user_memory": {"enabled": True, "profile_id": "prof-1"}},
    )
    with patch.object(memory_service.users, "get_user_by_id", new=AsyncMock(return_value=None)):
        assert await memory_service._run_profile(db, pub_run) is None

    with (
        patch.object(memory_service.users, "get_user_by_id", new=AsyncMock(return_value=actor)),
        patch.object(
            memory_service,
            "get_workspace_published_agent_context",
            new=AsyncMock(side_effect=HTTPException(403, "denied")),
        ),
    ):
        assert await memory_service._run_profile(db, pub_run) is None

    other_src_run = AgentRun(
        id="r-other",
        access_source="automation",
        application_snapshot={"user_memory": {"enabled": True, "profile_id": "prof-1"}},
    )
    assert await memory_service._run_profile(db, other_src_run) is None

    # memory_context swallows HTTPException from _project -> L331-332
    proj_run = AgentRun(
        id="r-p",
        workspace_id="ws-1",
        agent_id="a-1",
        access_source="console",
        consumer_id="u-1",
        application_snapshot={"chat_project": {"id": "cp-gone"}},
    )
    with (
        patch.object(memory_service, "_run_profile", new=AsyncMock(return_value=profile)),
        patch.object(
            memory_service, "_project", new=AsyncMock(side_effect=HTTPException(404, "gone"))
        ),
        patch.object(memory_service.repository, "list_memories", new=AsyncMock(return_value=[])),
    ):
        assert await memory_service.memory_context(db, proj_run, "hello") == ""

    # interests.py: record_interests visible >= MAX_INTERESTS (L86), observed >= MAX_INTERESTS (L93), _save_interest limit (L134)
    now = utc_now()
    int_run = AgentRun(id="r-int", conversation_id="conv-1", created_at=now)
    confirmed_items = [
        UserInterest(profile_id="prof-1", topic_key=f"t-{i}", topic=f"T {i}", status="confirmed")
        for i in range(MAX_INTERESTS)
    ]
    observed_items = [
        UserInterest(profile_id="prof-1", topic_key=f"o-{i}", topic=f"O {i}", status="observed")
        for i in range(MAX_INTERESTS)
    ]
    save_int_mock = AsyncMock()
    with (
        patch.object(memory_interests.repository, "delete_observations", new=AsyncMock()),
        patch.object(
            memory_interests.repository,
            "list_interests",
            new=AsyncMock(side_effect=[confirmed_items, observed_items]),
        ),
        patch.object(memory_interests.repository, "save_interest", new=save_int_mock),
    ):
        await memory_interests.record_interests(
            db,
            "prof-1",
            int_run,
            [InterestSignal("New Explicit", ["new"], "I love New Explicit", True)],
        )
        await memory_interests.record_interests(
            db,
            "prof-1",
            int_run,
            [InterestSignal("New Observed", ["obs"], "Looking at New Observed", False)],
        )
        save_int_mock.assert_not_awaited()

    with patch.object(
        memory_interests.repository, "list_interests", new=AsyncMock(return_value=confirmed_items)
    ):
        exc = await _assert_raises_async(
            HTTPException,
            memory_interests._save_interest(
                db,
                profile,
                InterestUpdateRequest(topic="Overflow Topic", keywords=["a"]),
                None,
            ),
        )
        assert exc.status_code == 409


def main() -> None:
    test_domain_webhook_gaps()
    test_domain_schedule_gaps()
    test_domain_inputs_gaps()
    asyncio.run(test_agent_tools_gaps())
    asyncio.run(test_scheduler_gaps())
    asyncio.run(test_automations_service_resolve_binding_gaps())
    asyncio.run(test_automations_service_lifecycle_gaps())
    asyncio.run(test_automations_service_prepare_run_gaps())
    asyncio.run(test_automations_service_dispatch_gaps())
    asyncio.run(test_automations_service_manual_and_webhook_gaps())
    asyncio.run(test_automations_service_execution_control_gaps())
    asyncio.run(test_projects_runtime_gaps())
    asyncio.run(test_projects_dependencies_gaps())
    asyncio.run(test_projects_service_gaps())
    asyncio.run(test_projects_chat_gaps())
    asyncio.run(test_identity_enterprise_gaps())
    asyncio.run(test_identity_invitations_gaps())
    asyncio.run(test_identity_service_and_sessions_gaps())
    asyncio.run(test_memories_extraction_gaps())
    asyncio.run(test_memories_service_and_interests_gaps())
    print("AUTOMATIONS_COVERAGE_GAPS_OK")


if __name__ == "__main__":
    main()
