"""Regression checks for queued configurations, recovery, and live authorization."""

import asyncio
from datetime import datetime, timedelta
from unittest.mock import patch

import tests.support  # noqa: F401
from tests.automations.api import (
    _seed_model,
    _set_automation_next_run_at,
    _simple_workflow_graph,
)
from tests.support import activate_admin, auth_headers, settings, test_client

from app.application.automations.scheduler import (
    process_due_automations,
    reconcile_automation_notifications,
    recover_pending_automation_executions,
)
from app.application.automations.service import dispatch_execution_by_id
from app.entities.defaults import utc_now


async def assert_automation_tool_execution(run_id, runtime_settings):
    """Exercise the Agent bridge, real ledger, approvals and replay without network I/O."""
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from app.application.agents.tools.runtime import (
        UnifiedAgentToolRuntime,
        agent_tool_invocation_identity,
    )
    from app.application.tools.runtime.service import execute_tool_invocation
    from app.domain.agents.runtime import AgentExecutionPaused
    from app.domain.tools.runtime import tool_snapshot_from_payload
    from app.infra.db.repositories.agents import repository as runs
    from app.infra.db.repositories.tools import repository as tools
    from app.infra.db.session import get_session_factory
    from app.ports.tools import ToolRuntimeResult

    worker_id = "automation-tool-worker"
    async with get_session_factory()() as db:
        now = utc_now()
        assert await runs.claim_agent_run(
            db,
            run_id,
            worker_id,
            now,
            now + timedelta(seconds=60),
            generation="unified",
        )
        await db.commit()
        run = await runs.get_agent_run_by_id(db, run_id)
    snapshots = [tool_snapshot_from_payload(item) for item in run.tool_snapshots]
    runtime = UnifiedAgentToolRuntime(
        run, snapshots, worker_id, runtime_settings, asyncio.Event()
    )
    adapter_call = AsyncMock(
        return_value=ToolRuntimeResult(
            ok=True,
            data={"text": "fixture result"},
            summary="Fixture result",
            error_code=None,
            error_message=None,
            outcome="confirmed",
            usage={},
        )
    )
    with patch(
        "app.application.tools.runtime.service.build_tool_adapter",
        side_effect=lambda snapshot, *_: SimpleNamespace(
            kind=snapshot.kind, invoke=adapter_call
        ),
    ):
        for index, (name, arguments) in enumerate(
            [
                ("bash", {"command": "printf OK"}),
                ("automation_mcp_probe", {}),
            ],
            start=1,
        ):
            call = {"id": name, "name": name, "arguments": arguments}
            if name == "automation_mcp_probe":
                try:
                    await runtime.before(index, call, {}, arguments)
                except AgentExecutionPaused:
                    pass
                else:
                    raise AssertionError("Automation MCP call bypassed approval.")
                _, key = agent_tool_invocation_identity(run.id, index, name)
                async with get_session_factory()() as db:
                    invocation = await tools.get_tool_invocation_by_idempotency_key(
                        db, run.workspace_id, key
                    )
                    assert invocation.status == "awaiting_approval"
                    assert adapter_call.await_count == 1  # Only bash has executed.
                    assert await tools.resolve_tool_invocation_approval(
                        db,
                        run.workspace_id,
                        invocation.id,
                        run.consumer_id,
                        utc_now(),
                        utc_now() + timedelta(seconds=30),
                        approve=True,
                    )
                    await db.commit()
            result = await runtime.before(index, call, {}, arguments)
            assert not result.is_error, result.content
            _, key = agent_tool_invocation_identity(run.id, index, name)
            async with get_session_factory()() as db:
                invocation = await tools.get_tool_invocation_by_idempotency_key(
                    db, run.workspace_id, key
                )
                assert invocation.status == "succeeded"
                assert invocation.access_source == "automation"
                assert invocation.execution_user_id == run.execution_user_id
                assert (
                    invocation.run_id == run.id
                    and invocation.root_run_id == run.root_run_id
                )
            # Worker replay returns the durable result without dispatching twice.
            calls_before = adapter_call.await_count
            replay = await execute_tool_invocation(
                invocation.id, runtime_settings, "replay-worker"
            )
            assert replay.ok and adapter_call.await_count == calls_before
        assert adapter_call.await_count == 2
    # Leave the lease expired so the existing revoked-publication test can reclaim.
    async with get_session_factory()() as db:
        current = await runs.get_agent_run_by_id(db, run.id)
        current.lease_expires_at = utc_now() - timedelta(seconds=1)
        await runs.save_agent_run(db, current)
        await db.commit()


def assert_workflow_form_resume(
    client, headers, base, model_id, runtime_settings, *, tool_ref=None
):
    """Exercise the real worker and preserve its first deadline across a form wait."""
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    from sqlalchemy import select

    from app.application.workflows.runs.executor import run_durable_workflow_run
    from app.domain.workflows.models import WorkflowRunDetail
    from app.infra.db.session import get_session_factory
    from app.ports.tools import ToolRuntimeResult

    response = client.post(
        f"{base}/agents",
        headers=headers,
        json={
            "name": "Worker smoke",
            "app_type": "workflow",
            "model_id": model_id,
            "instructions": "Use the confirmation form",
        },
    )
    response.raise_for_status()
    workflow_id = response.json()["id"]
    workflow_url = f"{base}/workflows/{workflow_id}"
    graph = _simple_workflow_graph()
    if tool_ref:
        graph["nodes"].append(
            {
                "id": "mcp-probe",
                "type": "workflow",
                "position": {"x": 300, "y": 0},
                "data": {
                    "title": "MCP probe",
                    "type": "tool",
                    "config": {"tool": tool_ref},
                },
            }
        )
        graph["edges"][1]["target"] = "mcp-probe"
        graph["edges"].append(
            {
                "id": "e3",
                "source": "mcp-probe",
                "target": "answer-1",
                "sourceHandle": None,
                "targetHandle": None,
            }
        )
    client.put(
        f"{workflow_url}/definition",
        headers=headers,
        json={"graph": graph, "expected_revision": 1},
    ).raise_for_status()
    client.post(f"{workflow_url}/publish", headers=headers).raise_for_status()
    response = client.post(
        f"{base}/automations",
        headers=headers,
        json={
            "name": "Worker smoke",
            "target_app_id": workflow_id,
            "trigger_type": "daily",
            "trigger_config": {"hour": 9, "minute": 0},
            "input_config": {"mode": "text", "text": "Confirm the environment"},
            "approval_mode": "full_access" if tool_ref else "always_ask",
        },
    )
    response.raise_for_status()
    worker_url = f"{base}/automations/{response.json()['id']}"
    invoke = AsyncMock(
        return_value=ToolRuntimeResult(
            ok=True,
            data={"text": "fixture result"},
            summary="Fixture result",
            error_code=None,
            error_message=None,
            outcome="confirmed",
            usage={},
        )
    )
    with (
        patch("app.application.automations.service.enqueue_prepared_agent_run"),
        patch("app.application.workflows.runs.service.enqueue_agent_run"),
        patch(
            "app.application.tools.runtime.service.build_tool_adapter",
            return_value=SimpleNamespace(kind="mcp", invoke=invoke),
        ),
    ):
        response = client.post(f"{worker_url}/execute", headers=headers)
        response.raise_for_status()
        execution = response.json()
        asyncio.run(
            run_durable_workflow_run(
                execution["run_id"], runtime_settings, generation="unified"
            )
        )
        detail_url = f"{worker_url}/executions/{execution['id']}"
        waiting = client.get(detail_url, headers=headers).json()
        assert waiting["run_status"] == "awaiting_input", waiting
        assert [(node["node_title"], node["status"]) for node in waiting["workflow_nodes"]] == [
            ("Start", "succeeded"),
            ("Confirm Env", "awaiting_input"),
        ]
        pending = client.get(
            f"{worker_url}/executions?filter=needs_action", headers=headers
        ).json()
        assert pending["total"] == 1
        assert client.get(worker_url, headers=headers).json()["has_active_execution"]
        assert client.delete(worker_url, headers=headers).status_code == 409

        async def deadline():
            async with get_session_factory()() as db:
                detail = await db.scalar(
                    select(WorkflowRunDetail).where(
                        WorkflowRunDetail.run_id == execution["run_id"]
                    )
                )
                return detail.deadline_at

        original_deadline = asyncio.run(deadline())
        client.post(
            f"{detail_url}/form",
            headers=headers,
            json={"runtime_node_id": "form-1", "form_data": {"env": "production"}},
        ).raise_for_status()
        asyncio.run(
            run_durable_workflow_run(
                execution["run_id"], runtime_settings, generation="unified"
            )
        )
        completed = client.get(detail_url, headers=headers).json()
        assert completed["run_status"] == "succeeded", completed
        assert completed["workflow_run"]["outputs"]["result"] == "production"
        nodes = completed["workflow_nodes"]
        assert [node["node_type"] for node in nodes] == (
            ["start", "form-node", "tool", "end"] if tool_ref else ["start", "form-node", "end"]
        )
        assert all(node["status"] == "succeeded" for node in nodes)
        assert all("inputs" not in node and "outputs" not in node for node in nodes)
        assert asyncio.run(deadline()) == original_deadline
        assert invoke.await_count == int(tool_ref is not None)
        if tool_ref:
            context = invoke.await_args.args[2]
            assert (
                context.origin == "workflow" and context.access_source == "automation"
            )
            assert context.run_id == execution["run_id"]


def test_frozen_config_and_recovery() -> None:
    runtime_settings = settings()
    with test_client() as client:
        token, workspace_id = activate_admin(client)
        headers = auth_headers(token)
        base = f"/api/v1/workspaces/{workspace_id}"
        model_id = _seed_model(client, token, workspace_id)
        from tests.tools.tools import seed_private_tool

        from app.entities.tools import ToolPolicy
        from app.infra.db.repositories.tools import repository as tools
        from app.infra.db.session import get_session_factory

        owner_id = client.get("/api/v1/auth/me", headers=headers).json()["user"]["id"]
        mcp_tool, mcp_version = asyncio.run(
            seed_private_tool(workspace_id, owner_id, "automation_mcp_probe")
        )

        async def allow_mcp_tool():
            async with get_session_factory()() as db:
                await tools.save_tool_policy(
                    db,
                    ToolPolicy(
                        workspace_id=workspace_id,
                        tool_id=mcp_tool.id,
                        tool_version_id=mcp_version.id,
                        definition_hash=mcp_version.definition_hash,
                        approval="each_call",
                        effect="external_read",
                        allowed_access_sources=["console"],
                        workflow_callable=True,
                        reviewed_by_user_id=owner_id,
                    ),
                )
                await db.commit()

        asyncio.run(allow_mcp_tool())
        agent = client.post(
            f"{base}/agents",
            headers=headers,
            json={
                "name": "Frozen worker",
                "instructions": "Version one",
                "model_id": model_id,
                "tools": [{"tool_id": mcp_tool.id, "version_id": mcp_version.id}],
            },
        ).json()
        app_url = f"{base}/agents/{agent['id']}"
        client.patch(
            app_url, headers=headers, json={"published": True}
        ).raise_for_status()
        v1 = client.get(f"{app_url}/versions", headers=headers).json()["items"][0]["id"]
        client.patch(
            app_url,
            headers=headers,
            json={"published": True, "instructions": "Version two"},
        ).raise_for_status()
        v2 = client.get(f"{app_url}/versions", headers=headers).json()["items"][0]["id"]
        payload = {
            "name": "Frozen schedule",
            "target_app_id": agent["id"],
            "publication_version_id": v1,
            "approval_mode": "always_ask",
            "trigger_type": "daily",
            "trigger_config": {"hour": 9, "minute": 0},
            "input_config": {"mode": "text", "text": "Original input"},
        }
        # A new schedule can be removed before its first trigger without pausing it.
        unused = client.post(
            f"{base}/automations", headers=headers, json=payload
        ).json()
        unused_url = f"{base}/automations/{unused['id']}"
        assert client.delete(unused_url, headers=headers).status_code == 204
        assert not client.get(f"{base}/automations", headers=headers).json()["items"]
        assert not asyncio.run(
            process_due_automations(runtime_settings, now=utc_now() + timedelta(days=1))
        )

        created = client.post(f"{base}/automations", headers=headers, json=payload)
        assert created.status_code == 201, created.text
        assert created.json()["has_active_execution"] is False
        auto_url = f"{base}/automations/{created.json()['id']}"
        with patch(
            "app.application.automations.service.dispatch_execution_by_id",
            return_value=None,
        ):
            queued = client.post(
                f"{auto_url}/execute", headers=headers, json={"request_id": "frozen"}
            )
        assert queued.status_code == 202, queued.text
        execution_id = queued.json()["id"]
        overdue = utc_now() - timedelta(days=2)
        asyncio.run(_set_automation_next_run_at(created.json()["id"], overdue))
        updated = client.patch(
            auto_url,
            headers=headers,
            json={
                "publication_version_id": v2,
                "approval_mode": "full_access",
                "input_config": {"mode": "text", "text": "Changed input"},
            },
        )
        assert updated.status_code == 200, updated.text
        assert updated.json()["has_active_execution"] is True
        assert client.delete(auto_url, headers=headers).status_code == 409
        enqueued = []

        async def enqueue(run_id, *_args, **_kwargs):
            enqueued.append(run_id)
            return True

        with patch(
            "app.application.automations.service.enqueue_prepared_agent_run",
            side_effect=enqueue,
        ):
            asyncio.run(dispatch_execution_by_id(execution_id, runtime_settings))
        detail = client.get(
            f"{auto_url}/executions/{execution_id}", headers=headers
        ).json()
        assert detail["agent_run"]["goal"] == "Original input"
        assert detail["agent_run"]["approval_mode"] == "always_ask", detail
        assert detail["frozen_config"]["publication_version_id"] == v1

        async def check_pinned_run():
            from app.infra.db.repositories.agents import repository
            from app.infra.db.session import get_session_factory

            async with get_session_factory()() as db:
                run = await repository.get_agent_run_by_id(db, detail["run_id"])
                assert run.agent_publication_version_id == v1

        asyncio.run(check_pinned_run())
        asyncio.run(
            assert_automation_tool_execution(detail["run_id"], runtime_settings)
        )
        # Editing inputs or a name must not discard an overdue, unprocessed schedule slot.
        assert datetime.fromisoformat(updated.json()["next_run_at"]) == overdue

        # A pending queue publish must stay paused, then recover without creating a second Run.
        pending_auto = client.post(
            f"{base}/automations",
            headers=headers,
            json={**payload, "name": "Pending publish"},
        ).json()
        pending_url = f"{base}/automations/{pending_auto['id']}"
        with patch(
            "app.application.automations.service.enqueue_prepared_agent_run",
            side_effect=RuntimeError("offline"),
        ):
            pending = client.post(f"{pending_url}/execute", headers=headers).json()
        assert pending["dispatch_status"] == "pending_dispatch"
        paused = client.post(f"{pending_url}/pause", headers=headers)
        paused.raise_for_status()
        assert paused.json()["has_active_execution"] is True
        assert client.delete(pending_url, headers=headers).status_code == 409
        with patch(
            "app.application.automations.service.enqueue_prepared_agent_run",
            side_effect=enqueue,
        ):
            before = len(enqueued)
            asyncio.run(recover_pending_automation_executions(runtime_settings))
            assert len(enqueued) == before
            client.post(f"{pending_url}/resume", headers=headers).raise_for_status()
            asyncio.run(recover_pending_automation_executions(runtime_settings))
        recovered = client.get(
            f"{pending_url}/executions/{pending['id']}", headers=headers
        ).json()
        assert recovered["run_id"] == pending["run_id"]
        assert recovered["dispatch_status"] == "dispatched"

        # A paused receipt cannot rely on Beat to clear a pending dispatch after cancellation.
        stalled = client.post(
            f"{base}/automations", headers=headers, json={**payload, "name": "Stalled"}
        ).json()
        stalled_url = f"{base}/automations/{stalled['id']}"
        with patch(
            "app.application.automations.service.enqueue_prepared_agent_run",
            return_value=False,
        ):
            receipt = client.post(f"{stalled_url}/execute", headers=headers).json()
        assert receipt["dispatch_status"] == "pending_dispatch"
        client.post(f"{stalled_url}/pause", headers=headers).raise_for_status()
        client.post(
            f"{stalled_url}/executions/{receipt['id']}/cancel", headers=headers
        ).raise_for_status()
        assert (
            client.get(stalled_url, headers=headers).json()["has_active_execution"]
            is False
        )
        assert client.delete(stalled_url, headers=headers).status_code == 204

        # A one-time trigger paused over its due time must still run once on resume.
        one_time = client.post(
            f"{base}/automations",
            headers=headers,
            json={
                **payload,
                "name": "Paused once",
                "trigger_type": "once",
                "trigger_config": {
                    "run_at": (utc_now() - timedelta(minutes=1)).isoformat()
                },
            },
        ).json()
        once_url = f"{base}/automations/{one_time['id']}"
        client.post(f"{once_url}/pause", headers=headers).raise_for_status()
        resumed = client.post(f"{once_url}/resume", headers=headers)
        assert resumed.status_code == 200, resumed.text
        assert resumed.json()["next_run_at"] is not None
        with patch(
            "app.application.automations.service.enqueue_prepared_agent_run",
            side_effect=enqueue,
        ):
            asyncio.run(process_due_automations(runtime_settings))
            asyncio.run(process_due_automations(runtime_settings))
        history = client.get(f"{once_url}/executions", headers=headers).json()
        assert history["total"] == 1

        client.post(
            f"{once_url}/executions/" + history["items"][0]["id"] + "/cancel",
            headers=headers,
        ).raise_for_status()

        # Queued cancellation also has a durable notification, without creating a Run.
        queued_auto = client.post(
            f"{base}/automations",
            headers=headers,
            json={**payload, "name": "Cancel queued"},
        ).json()
        queued_url = f"{base}/automations/{queued_auto['id']}"
        with patch(
            "app.application.automations.service.dispatch_execution_by_id",
            return_value=None,
        ):
            queued = client.post(f"{queued_url}/execute", headers=headers).json()
        cancelled = client.post(
            f"{queued_url}/executions/{queued['id']}/cancel", headers=headers
        )
        assert cancelled.status_code == 200, cancelled.text
        assert cancelled.json()["run_status"] == "cancelled"
        assert client.get(queued_url, headers=headers).json()["has_active_execution"] is False

        # Rejection before a Run exists still produces one failure notification.
        client.patch(
            app_url, headers=headers, json={"published": False}
        ).raise_for_status()
        from app.application.agents.runs.executor import run_durable_unified_agent_run

        with patch(
            "app.application.agents.runs.executor.build_chat_model"
        ) as model_factory:
            asyncio.run(
                run_durable_unified_agent_run(detail["run_id"], runtime_settings)
            )
            model_factory.assert_not_called()
        rejected = client.post(f"{once_url}/execute", headers=headers).json()
        assert rejected["dispatch_status"] == "rejected"
        with patch(
            "app.application.automations.scheduler.publish_live_task_notification"
        ):
            asyncio.run(reconcile_automation_notifications(runtime_settings))
            asyncio.run(reconcile_automation_notifications(runtime_settings))
        messages = client.get(
            f"/api/v1/messages?workspace_id={workspace_id}", headers=headers
        ).json()
        assert (
            len([m for m in messages if m.get("execution_id") == rejected["id"]]) == 1
        )
        assert (
            len(
                [
                    m
                    for m in messages
                    if m.get("execution_id") == queued["id"]
                    and m.get("event_type") == "cancelled"
                ]
            )
            == 1
        )
        assert_workflow_form_resume(
            client,
            headers,
            base,
            model_id,
            runtime_settings,
            tool_ref={"tool_id": mcp_tool.id, "version_id": mcp_version.id},
        )


def test_published_agent_integration() -> None:
    """Shared chat and the caller's own schedule reuse only that caller's grant."""
    from tests.agents.agents import StreamingProvider
    from tests.agents.interactive import _call, _current, _drive
    from tests.support import create_active_user
    from tests.tools.integrations import saved_snapshot

    from app.domain.tools.integrations import service
    from app.entities.tools.integrations import IntegrationConnection
    from app.infra.db.repositories.tools import integrations
    from app.infra.db.session import get_session_factory
    from app.ports.llm import ModelCompletion

    async def seed_projects(user_id):
        connection = IntegrationConnection(
            workspace_id=workspace_id, user_id=user_id, provider="dida", generation=1
        )
        service.accept_tokens(
            connection, {"access_token": "fixture-" + user_id}, settings()
        )
        async with get_session_factory()() as db:
            await integrations.save_connection(db, connection)
            await service.install_tools(db, connection)
            await db.commit()
        return await saved_snapshot(workspace_id, user_id, connection.source_id)

    async def list_projects(
        provider, operation, _args, grant, *_, check_connection, **_options
    ):
        await check_connection()
        assert (provider, operation) == ("dida", "list_projects")
        assert grant["access_token"] == "fixture-" + caller_id
        return {"projects": ["Published demo"]}

    with (
        test_client() as client,
        patch("app.application.agents.access.service.enqueue_prepared_agent_run"),
        patch("app.application.agents.runs.session.enqueue_prepared_agent_run"),
        patch("app.application.automations.service.enqueue_prepared_agent_run"),
    ):
        token, workspace_id = activate_admin(client)
        publisher = auth_headers(token)
        publisher_id = client.get("/api/v1/auth/me", headers=publisher).json()["user"][
            "id"
        ]
        caller_id, caller_token = create_active_user(client, token, "schedule-owner")
        caller = auth_headers(caller_token)
        base = f"/api/v1/workspaces/{workspace_id}"
        client.post(
            f"{base}/members",
            headers=publisher,
            json={"user_id": caller_id, "role": "member"},
        ).raise_for_status()
        read = asyncio.run(seed_projects(publisher_id))
        personal = asyncio.run(seed_projects(caller_id))
        assert read.tool_id != personal.tool_id
        agent = client.post(
            f"{base}/agents",
            headers=publisher,
            json={
                "name": "Shared projects",
                "model_id": _seed_model(client, token, workspace_id),
                "tools": [{"tool_id": read.tool_id, "version_id": read.version_id}],
            },
        )
        agent.raise_for_status()
        agent_id = agent.json()["id"]
        url = f"{base}/agents/{agent_id}"
        client.patch(
            url, headers=publisher, json={"published": True}
        ).raise_for_status()
        client.put(
            f"{url}/permissions/{caller_id}",
            headers=publisher,
            json={"permission": "view"},
        ).raise_for_status()
        chat = client.post(
            f"/api/v1/public/agents/{agent_id}/runs",
            headers=caller,
            json={"goal": "List Dida projects", "approval_mode": "ask_risky"},
        )
        chat.raise_for_status()
        chat_id = chat.json()["id"]
        member_run = asyncio.run(_current(chat_id))
        assert read.tool_id not in str(member_run.application_snapshot)
        assert personal.tool_id not in str(member_run.tool_snapshots)
        assert _drive(chat_id, StreamingProvider(
            [_call("connect_integration", {"provider": "dida"})], [[]]
        )) == "awaiting_input"
        public_run = f"/api/v1/public/agents/{agent_id}/runs/{chat_id}"
        (question,) = client.get(public_run, headers=caller).json()["questions"]
        assert question["operations"] == ["list_projects"]
        answer = {"question_id": question["id"], "answer": "connect", "connection_generation": 1}
        schedule = {
            "name": "My schedule",
            "target_app_id": agent_id,
            "trigger_type": "daily",
            "trigger_config": {"hour": 9, "minute": 0},
            "input_config": {"mode": "text", "text": "List Dida projects"},
            "approval_mode": "ask_risky",
        }
        blocked = client.post(f"{base}/automations", headers=caller, json=schedule)
        assert blocked.status_code == 409 and "Authorize" in blocked.text
        client.post(f"{public_run}/answers", headers=caller, json=answer).raise_for_status()
        job = client.post(f"{base}/automations", headers=caller, json=schedule)
        job.raise_for_status()
        assert job.json()["owner_user_id"] == caller_id
        assert job.json()["has_personal_integrations"] and "integration_grants" not in job.json()
        # Changing the instructions does not change the member's consent.
        client.patch(
            url, headers=publisher, json={"published": True, "instructions": "New version"}
        ).raise_for_status()
        member_chat = f"/api/v1/public/agents/{agent_id}/runs"
        newer = client.post(
            member_chat,
            headers=caller,
            json={
                "goal": "New projects",
                "integration": {"provider": "dida"},
                "approval_mode": "ask_risky",
            },
        )
        newer.raise_for_status()
        newer_id = newer.json()["id"]
        revised = asyncio.run(_current(newer_id))
        assert revised.application_snapshot_hash != member_run.application_snapshot_hash
        assert [
            t["tool_id"] for t in revised.tool_snapshots if t["kind"] == "integration"
        ] == [personal.tool_id]
        done = StreamingProvider([ModelCompletion("Done", (), "stop")], [[]])
        assert _drive(newer_id, done) == "finished"

        # Approving a broader scope must not change the pinned job's grant.
        operations = ["list_projects", "list_tags"]
        client.patch(
            url,
            headers=publisher,
            json={
                "published": True,
                "tools": [],
                "integrations": [{"provider": "dida", "operations": operations}],
            },
        ).raise_for_status()
        expanded = client.post(
            member_chat,
            headers=caller,
            json={"goal": "List tags", "integration": {"provider": "dida"}},
        )
        expanded.raise_for_status()
        expanded_id = expanded.json()["id"]
        assert _drive(expanded_id, StreamingProvider([], [])) == "awaiting_input"
        endpoint = f"{member_chat}/{expanded_id}"
        (prompt,) = client.get(endpoint, headers=caller).json()["questions"]
        assert prompt["operations"] == operations
        client.post(
            f"{endpoint}/answers",
            headers=caller,
            json={**answer, "question_id": prompt["id"]},
        ).raise_for_status()
        execution = client.post(
            f"{base}/automations/{job.json()['id']}/execute", headers=caller
        )
        execution.raise_for_status()
        for run_id in (chat_id, execution.json()["run_id"]):
            run = asyncio.run(_current(run_id))
            assert (
                run.consumer_id == caller_id and run.execution_user_id == publisher_id
            )
            if run.access_source == "automation":
                assert "integrations" not in run.application_snapshot.get("interactive_tools", {})
                assert [
                    t["tool_id"]
                    for t in run.tool_snapshots
                    if t["kind"] == "integration"
                ] == [personal.tool_id]
            model = StreamingProvider(
                [
                    _call("activate_tools", {"names": [personal.function_name]}),
                    _call(
                        personal.function_name,
                        {"arguments": {}, "requires_approval": False},
                    ),
                    ModelCompletion("Done", (), "stop"),
                ],
                [[], [], []],
            )
            with patch(
                "app.application.tools.runtime.adapters.integration.call_integration",
                side_effect=list_projects,
            ) as invoke:
                assert _drive(run_id, model) == "finished"
                invoke.assert_awaited_once()
                assert "Published demo" in str(model.requests[-1])


def test_private_publication_schedule() -> None:
    """Pinned schedules and webhooks cannot cross publication scopes."""
    from tests.support import create_active_user

    from app.domain.automations import sign_webhook_payload

    with (
        test_client() as client,
        patch("app.application.automations.service.enqueue_prepared_agent_run") as enqueue,
    ):
        token, workspace_id = activate_admin(client)
        owner = auth_headers(token)
        viewer_id, viewer_token = create_active_user(client, token, "schedule-viewer")
        viewer = auth_headers(viewer_token)
        base = f"/api/v1/workspaces/{workspace_id}"
        client.post(
            f"{base}/members",
            headers=owner,
            json={"user_id": viewer_id, "role": "member"},
        ).raise_for_status()
        agent = client.post(
            f"{base}/agents",
            headers=owner,
            json={"name": "Scoped", "model_id": _seed_model(client, token, workspace_id)},
        ).json()
        url = f"{base}/agents/{agent['id']}"
        client.put(
            f"{url}/permissions/{viewer_id}", headers=owner, json={"permission": "view"}
        ).raise_for_status()

        def publish(scope):
            result = client.patch(
                url, headers=owner, json={"published": True, "publication_scope": scope}
            )
            result.raise_for_status()
            assert result.json()["publication_scope"] == scope
            return result.json()["current_published_version_id"]

        jobs = f"{base}/automations"
        payload = {
            "name": "Scoped timer",
            "target_app_id": agent["id"],
            "trigger_type": "daily",
            "trigger_config": {"hour": 9, "minute": 0},
            "input_config": {"mode": "text", "text": "Summarize"},
        }
        webhook = {"trigger_type": "webhook", "trigger_config": {}}
        shared_id = publish("workspace")
        shared = client.post(jobs, headers=viewer, json=payload).json()
        assert shared["publication_scope"] == "workspace"
        hook = client.post(jobs, headers=owner, json={**payload, **webhook}).json()
        private_id = publish("private")
        for version in ({}, {"publication_version_id": private_id}, {"publication_version_id": shared_id}):
            denied = client.post(jobs, headers=viewer, json={**payload, **version})
            assert denied.status_code in (403, 404), denied.text
        old_job = f"{jobs}/{shared['id']}"
        rejected = client.post(f"{old_job}/execute", headers=viewer).json()
        assert rejected["dispatch_status"] == "rejected" and not rejected["run_id"]
        client.post(f"{old_job}/pause", headers=viewer).raise_for_status()
        assert client.post(f"{old_job}/resume", headers=viewer).status_code in (403, 404)
        assert client.post(jobs, headers=owner, json={**payload, **webhook}).status_code == 422
        assert client.patch(
            f"{jobs}/{hook['id']}",
            headers=owner,
            json={"publication_version_id": private_id},
        ).status_code == 422
        now = str(int(utc_now().timestamp()))
        body = b'{"message":"test"}'
        receipt = client.post(
            hook["webhook_url"],
            content=body,
            headers={
                "Content-Type": "application/json",
                "X-NexaFlow-Timestamp": now,
                "X-NexaFlow-Event-Id": "scope-change",
                "X-NexaFlow-Signature": sign_webhook_payload(
                    hook["webhook_secret"], now, body, "scope-change"
                ),
            },
        )
        assert receipt.status_code == 404, receipt.text
        assert client.post(
            f"{jobs}/{hook['id']}/webhook-secret/rotate", headers=owner
        ).status_code == 404

        private = client.post(jobs, headers=owner, json=payload).json()
        assert private["publication_scope"] == "private"
        assert private["publication_version_id"] == private_id
        detail = f"{jobs}/{private['id']}"
        assert client.patch(detail, headers=owner, json=webhook).status_code == 422
        assert client.get(detail, headers=owner).json()["publication_scope"] == "private"
        scopes = {
            item["id"]: (item["publication_scope"], item.get("publication_scope_changed", False))
            for item in client.get(jobs, headers=owner).json()["items"]
        }
        assert scopes == {hook["id"]: ("workspace", True), private["id"]: ("private", False)}
        client.post(f"{detail}/pause", headers=owner).raise_for_status()
        client.post(f"{detail}/resume", headers=owner).raise_for_status()
        publish("workspace")
        assert client.get(detail, headers=owner).json()["publication_scope_changed"]
        assert not client.get(f"{jobs}/{hook['id']}", headers=owner).json().get("publication_scope_changed")
        denied = client.post(
            jobs, headers=owner, json={**payload, "publication_version_id": private_id}
        )
        assert denied.status_code == 404
        rejected = client.post(f"{detail}/execute", headers=owner).json()
        assert rejected["dispatch_status"] == "rejected" and not rejected["run_id"]
        enqueue.assert_not_awaited()


def test_personal_mailbox_schedule() -> None:
    """An ordinary member can schedule private work, never delegate inbox access."""
    from tests.agents.agents import StreamingProvider
    from tests.agents.interactive import _call, _current, _drive
    from tests.support import create_active_user
    from tests.tools.integrations import saved_snapshot

    from app.ports.llm import ModelCompletion

    with (
        test_client() as client,
        patch("app.application.agents.runs.service.enqueue_prepared_agent_run"),
        patch("app.application.agents.access.service.enqueue_prepared_agent_run"),
        patch("app.application.automations.service.enqueue_prepared_agent_run"),
        patch("app.adapters.llm.network.public_addresses", return_value=("8.8.8.8",)),
        patch("app.ports.integrations.verify_mailbox"),
        patch(
            "app.ports.integrations.call_mailbox", return_value={"text": "Private"}
        ) as mail,
    ):
        token, workspace_id = activate_admin(client)
        admin = auth_headers(token)
        owner_id, owner_token = create_active_user(client, token, "mail-owner")
        owner = auth_headers(owner_token)
        base = f"/api/v1/workspaces/{workspace_id}"
        client.post(
            f"{base}/members",
            headers=admin,
            json={"user_id": owner_id, "role": "member"},
        ).raise_for_status()
        mailbox = f"{base}/integrations/mailbox"
        account = {
            "email": "member@example.org",
            "password": "fixture-only",
            "imap_host": "imap.example.org",
            "smtp_host": "smtp.example.org",
        }
        connection = client.post(f"{mailbox}/connect", headers=owner, json=account)
        connection.raise_for_status()
        read, write = [
            asyncio.run(
                saved_snapshot(
                    workspace_id, owner_id, connection.json()["source_id"], key
                )
            )
            for key in ("list_emails", "mark_as_read")
        ]
        agents = f"{base}/agents"
        created = client.post(
            agents,
            headers=owner,
            json={
                "name": "Inbox",
                "instructions": "Summarize mail",
                "model_id": _seed_model(client, owner_token, workspace_id),
                "tools": [
                    {"tool_id": tool.tool_id, "version_id": tool.version_id}
                    for tool in (read, write)
                ],
            },
        )
        created.raise_for_status()
        agent_id = created.json()["id"]
        url = f"{agents}/{agent_id}"
        assert created.json()["is_personal_mailbox"]
        assert client.get(agents, headers=owner).json()[0]["is_personal_mailbox"]
        assert client.get(url, headers=owner).json()["is_personal_mailbox"]
        assert (
            client.patch(url, headers=owner, json={"published": True}).status_code
            == 403
        )
        schedules = f"{base}/automations"
        payload = {
            "name": "Daily inbox",
            "target_app_id": agent_id,
            "approval_mode": "full_access",
            "trigger_type": "daily",
            "trigger_config": {"hour": 9, "minute": 0},
            "input_config": {"mode": "text", "text": "Summarize private mail"},
        }
        assert client.post(schedules, headers=admin, json=payload).status_code == 403
        webhook = {**payload, "trigger_type": "webhook", "trigger_config": {}}
        assert client.post(schedules, headers=owner, json=webhook).status_code == 422
        schedule = client.post(schedules, headers=owner, json=payload)
        schedule.raise_for_status()
        assert schedule.json()["is_personal_mailbox"]
        assert schedule.json()["target_version_number"] == 1
        assert client.get(schedules, headers=owner).json()["items"][0][
            "is_personal_mailbox"
        ]
        identity = schedule.json()["id"]
        detail = f"{schedules}/{identity}"
        assert client.get(detail, headers=owner).json()["is_personal_mailbox"]
        assert client.get(detail, headers=admin).status_code == 404
        assert client.get(f"{url}/versions", headers=owner).json()["items"] == []
        assert client.get(url, headers=owner).json()["published"] is False
        assert (
            client.get(
                f"/api/v1/public/agents/{agent_id}/profile", headers=owner
            ).status_code
            == 404
        )
        for change in (
            {"trigger_type": "webhook", "trigger_config": {}},
            {"publication_version_id": schedule.json()["publication_version_id"]},
        ):
            assert client.patch(detail, headers=owner, json=change).status_code == 422
        client.post(f"{detail}/pause", headers=owner).raise_for_status()
        client.post(f"{detail}/resume", headers=owner).raise_for_status()
        client.patch(
            url, headers=owner, json={"instructions": "New draft"}
        ).raise_for_status()
        asyncio.run(
            _set_automation_next_run_at(identity, utc_now() - timedelta(minutes=1))
        )
        asyncio.run(process_due_automations(settings()))
        (execution,) = client.get(f"{detail}/executions", headers=owner).json()["items"]
        run_id = execution["run_id"]
        run = asyncio.run(_current(run_id))
        assert (
            run.execution_user_id
            == run.consumer_id
            == run.requested_by_user_id
            == owner_id
        )
        assert run.instructions == "Summarize mail"
        model = StreamingProvider(
            [
                _call(
                    "activate_tools",
                    {"names": [read.function_name, write.function_name]},
                ),
                _call(read.function_name, {}),
                _call(write.function_name, {"message_id": "1:2"}),
                ModelCompletion("Private mail summary", (), "stop"),
            ],
            [[], [], [], []],
        )
        assert _drive(run_id, model) == "awaiting_approval"
        mail.assert_awaited_once()
        assert mail.await_args.args[0]["email"] == "member@example.org"
        assert mail.await_args.args[1] == "list_emails"
        path = f"{detail}/executions/{execution['id']}"
        pending = client.get(path, headers=owner).json()["tool_calls"][-1]
        assert pending["approval_required"] and pending["status"] == "awaiting_approval"
        approval = f"{path}/tool-calls/{pending['call_id']}/approval"
        assert (
            client.post(approval, headers=admin, json={"approve": True}).status_code
            == 404
        )
        client.post(approval, headers=owner, json={"approve": True}).raise_for_status()
        assert _drive(run_id, model) == "finished"
        assert mail.await_count == 2 and mail.await_args.args[1] == "mark_as_read"
        assert "Private mail summary" in client.get(path, headers=owner).text
        logs = client.get(f"{url}/logs", headers=admin)
        logs.raise_for_status()
        assert logs.json()["items"][0]["result"] == ""
        assert logs.json()["items"][0]["question"] == ""
        # Chat approval covers the exact draft, and a stale approval cannot
        # silently schedule replacement instructions or create an orphan version.
        for stale in (True, False):
            chat = client.post(
                f"{url}/runs",
                headers=owner,
                json={"goal": "Schedule my inbox", "approval_mode": "full_access"},
            )
            chat.raise_for_status()
            chat_id = chat.json()["id"]
            model = StreamingProvider(
                [
                    _call(
                        "create_automation",
                        {
                            "name": "Chat summary",
                            "prompt": "What arrived today?",
                            "trigger_type": "daily",
                            "hour": 10,
                            "minute": 0,
                        },
                    ),
                    ModelCompletion("Done", (), "stop"),
                ],
                [[], []],
            )
            assert _drive(chat_id, model) == "awaiting_approval"
            calls = f"{url}/runs/{chat_id}/tool-calls"
            (preview,) = client.get(calls, headers=owner).json()
            assert preview["arguments"]["is_personal_mailbox"]
            if stale:
                client.patch(
                    url, headers=owner, json={"instructions": "Review again"}
                ).raise_for_status()
            client.post(
                f"{calls}/{preview['turn']}:{preview['call_id']}/approve",
                headers=owner,
            ).raise_for_status()
            assert _drive(chat_id, model) == "finished"
            items = client.get(schedules, headers=owner).json()["items"]
            assert len(items) == (1 if stale else 2)
            if not stale:
                assert max(item["target_version_number"] for item in items) == 2

        chat = client.post(
            f"{url}/runs", headers=owner,
            json={"goal": "Pause my inbox task", "approval_mode": "full_access"},
        )
        chat.raise_for_status()
        chat_id = chat.json()["id"]
        model = StreamingProvider(
            [
                _call("activate_tools", {"names": ["pause_automation"]}),
                _call("pause_automation", {"automation_id": identity}),
                ModelCompletion("Done", (), "stop"),
            ],
            [[], [], []],
        )
        assert _drive(chat_id, model) == "awaiting_approval"
        calls = f"{url}/runs/{chat_id}/tool-calls"
        (preview,) = client.get(calls, headers=owner).json()
        assert preview["arguments"]["is_personal_mailbox"]
        client.post(
            f"{calls}/{preview['turn']}:{preview['call_id']}/approve", headers=owner
        ).raise_for_status()
        assert _drive(chat_id, model) == "finished"
        assert client.get(detail, headers=owner).json()["status"] == "paused"
        client.post(f"{detail}/resume", headers=owner).raise_for_status()

        # The owner can also pin a privately published version with a personal model.
        published = client.patch(
            url, headers=owner, json={"published": True, "publication_scope": "private"}
        )
        published.raise_for_status()
        assert client.post(schedules, headers=owner, json=webhook).status_code == 422
        version_id = published.json()["current_published_version_id"]
        chat_runs = f"/api/v1/public/agents/{agent_id}/runs"
        chat = client.post(
            chat_runs, headers=owner,
            json={"goal": "Schedule my inbox", "approval_mode": "full_access"},
        )
        chat.raise_for_status()
        chat_id = chat.json()["id"]
        model = StreamingProvider(
            [
                _call("create_automation", {
                    "name": "Private inbox",
                    "prompt": "What arrived today?",
                    "trigger_type": "daily",
                    "hour": 10,
                    "minute": 0,
                }),
                ModelCompletion("Done", (), "stop"),
            ],
            [[], []],
        )
        assert _drive(chat_id, model) == "awaiting_approval"
        calls = f"{chat_runs}/{chat_id}/tool-calls"
        (preview,) = client.get(calls, headers=owner).json()
        assert preview["arguments"]["publication_version_id"] == version_id
        assert preview["arguments"]["uses_mailbox"]
        client.post(f"{calls}/1:same-id/approve", headers=owner).raise_for_status()
        assert _drive(chat_id, model) == "finished"
        (pinned,) = [
            item for item in client.get(schedules, headers=owner).json()["items"]
            if item["publication_version_id"] == version_id
        ]
        assert pinned["publication_scope"] == "private"
        assert not pinned.get("is_personal_mailbox")
        result = client.post(
            f"{schedules}/{pinned['id']}/execute", headers=owner
        ).json()
        assert result["run_id"], result
        personal = asyncio.run(_current(result["run_id"]))
        assert personal is not None
        assert personal.agent_publication_version_id == version_id
        assert personal.consumer_id == personal.execution_user_id == owner_id
        model = StreamingProvider(
            [
                _call("activate_tools", {"names": [read.function_name]}),
                _call(read.function_name, {"arguments": {}, "requires_approval": False}),
                ModelCompletion("Done", (), "stop"),
            ],
            [[], [], []],
        )
        assert _drive(personal.id, model) == "finished"
        assert mail.await_args is not None
        assert mail.await_count == 3 and mail.await_args.args[1] == "list_emails"

        # Editing a pinned inbox schedule needs confirmation too.
        change = client.post(
            chat_runs, headers=owner,
            json={"goal": "Pause my inbox schedule", "approval_mode": "full_access"},
        )
        change.raise_for_status()
        model = StreamingProvider(
            [
                _call("activate_tools", {"names": ["pause_automation"]}),
                _call("pause_automation", {"automation_id": pinned["id"]}),
            ],
            [[], []],
        )
        assert _drive(change.json()["id"], model) == "awaiting_approval"
        assert client.get(f"{schedules}/{pinned['id']}", headers=owner).json()["status"] == "active"
        client.patch(url, headers=owner, json={"published": False}).raise_for_status()

        # A normal edit never authorizes a newer mailbox binding.
        client.post(
            f"{mailbox}/connect",
            headers=owner,
            json={**account, "email": "new@example.org"},
        ).raise_for_status()
        rename = client.patch(url, headers=owner, json={"name": "Inbox v2"})
        rename.raise_for_status()
        assert {t["version_id"] for t in rename.json()["tools"]} == {
            read.version_id,
            write.version_id,
        }
        assert not rename.json().get("is_personal_mailbox")
        assert client.post(
            f"{url}/runs", headers=owner, json={"goal": "Read mail"}
        ).is_error
        assert (
            client.post(f"{detail}/execute", headers=owner).json()["dispatch_status"]
            == "rejected"
        )
        fresh = asyncio.run(
            saved_snapshot(
                workspace_id, owner_id, connection.json()["source_id"], "list_emails"
            )
        )
        rebind = client.patch(
            url,
            headers=owner,
            json={
                "tools": [{"tool_id": fresh.tool_id, "version_id": fresh.version_id}]
            },
        )
        assert rebind.json()["is_personal_mailbox"]

        # Even a future public version must not expose private schedule snapshots.
        client.patch(
            f"{base}/members/{owner_id}", headers=admin, json={"role": "admin"}
        ).raise_for_status()
        shared_model = _seed_model(client, token, workspace_id)
        publication = {
            "published": True,
            "publication_scope": "workspace",
            "model_id": shared_model,
        }
        shared = client.patch(url, headers=owner, json=publication)
        shared.raise_for_status()
        assert shared.json()["integrations"] == [
            {"provider": "mailbox", "operations": ["list_emails"]}
        ]
        assert not shared.json()["tools"]
        (public,) = client.get(f"{url}/versions", headers=owner).json()["items"]
        private_id = schedule.json()["publication_version_id"]
        assert public["id"] != private_id
        replay = client.post(
            schedules,
            headers=owner,
            json={**payload, "publication_version_id": private_id},
        )
        assert replay.status_code == 404
        client.delete(mailbox, headers=owner).raise_for_status()
        assert (
            client.post(f"{detail}/execute", headers=owner).json()["dispatch_status"]
            == "rejected"
        )
        assert mail.await_count == 3


if __name__ == "__main__":
    test_private_publication_schedule()
    test_personal_mailbox_schedule()
    test_published_agent_integration()
    test_frozen_config_and_recovery()
    print("AUTOMATIONS_RELIABILITY_OK")
