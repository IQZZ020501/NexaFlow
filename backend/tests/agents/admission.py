"""Deterministic admission, cancellation and recovery contracts."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

import tests.support  # noqa: F401
from sqlalchemy import event, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.domain.agents.models import AGENT_CHAT_WAIT_ERROR, AgentRunState
from app.domain.applications.admission import AdmissionLimits, RunQueueFull
from app.domain.governance.models import ModelUsageReservation
from app.domain.workflows.models import WorkflowNodeExecution
from app.domain.workflows.runtime.engine import (
    NodeResult,
    NodeState,
    WorkflowEngine,
    WorkflowEngineState,
)
from app.entities.agents import AgentToolCall
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.entities.workflows import WorkflowRunDetail
from app.infra.db.base import Base
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.governance import tokens
from app.infra.db.repositories.runs import admission, leases, runs
from app.infra.db.repositories.tools import repository as tools
from app.infra.db.repositories.workflows import repository as workflows
from app.infra.models.admission import ModelRunScope, model_run_scope
from app.ports.llm import ModelAdmissionBusy, ModelProviderError


async def check_chat_wait_expiry(factory):
    now = utc_now()
    cutoff = now - timedelta(minutes=30)
    async with factory() as db:

        async def waiting(status, since=cutoff, source="console"):
            run = await runs.create_agent_run(
                db,
                AgentRun(
                    workspace_id="test",
                    agent_id="agent",
                    requested_by_user_id="owner",
                    configuration_source="draft"
                    if status.endswith("_v2")
                    else "legacy",
                    status=status,
                    access_source=source,
                    updated_at=since,
                ),
            )
            return run.id

        approval = await waiting("awaiting_approval")
        question = await waiting("awaiting_input_v2")
        recent = await waiting("awaiting_approval_v2", cutoff + timedelta(seconds=1))
        scheduled = await waiting("awaiting_input_v2", source="automation")
        form = await waiting("awaiting_input_v2")
        await workflows.create_run_detail(
            db, WorkflowRunDetail(workspace_id="test", run_id=form)
        )
        active = await waiting("running_v2")
        cancelled = await waiting("cancelled")
        for run_id, name, status in (
            (approval, "write", "awaiting_approval"),
            (question, "ask_user", "pending"),
        ):
            await agents.create_agent_tool_call(
                db,
                AgentToolCall(
                    workspace_id="test",
                    run_id=run_id,
                    call_id=name,
                    tool_name=name,
                    status=status,
                ),
            )
        await db.commit()

        assert set(await leases.expire_agent_chat_waits(db, now)) == {
            approval,
            question,
        }
        await db.commit()
        assert not await leases.expire_agent_chat_waits(db, now)
        for run_id in (approval, question):
            run = await runs.get_agent_run_by_id(db, run_id)
            assert run is not None
            assert run.status == "failed" and run.finished_at is not None
            assert run.last_error == AGENT_CHAT_WAIT_ERROR
            (call,) = await agents.list_agent_tool_calls(db, run_id)
            assert call.status == "failed" and call.last_error == AGENT_CHAT_WAIT_ERROR
        assert not await leases.queue_agent_run(db, approval)
        assert not await leases.queue_agent_run_from_input(db, question, {})
        approved = await agents.create_agent_tool_call(
            db, AgentToolCall(
                workspace_id="test", run_id=recent, call_id="approved",
                tool_name="write", status="awaiting_approval", approval_required=True,
            ),
        )
        assert await tools.resolve_tool_invocation_approval(
            db, "test", approved.id, "owner", now, now + timedelta(minutes=5), approve=True,
        )
        assert await leases.queue_agent_run(db, recent)
        assert not await leases.expire_agent_chat_waits(db, now + timedelta(days=1))
        for run_id, status in (
            (recent, "queued_v2"),
            (scheduled, "awaiting_input_v2"),
            (form, "awaiting_input_v2"),
            (active, "running_v2"),
            (cancelled, "cancelled"),
        ):
            run = await runs.get_agent_run_by_id(db, run_id)
            assert run is not None and run.status == status

        resumed_workflow = await waiting("queued_v2", now)
        for index, status in enumerate((
            "succeeded", "awaiting_child", "awaiting_input", "awaiting_approval", "running",
        )):
            db.add(WorkflowNodeExecution(
                run_id=resumed_workflow, workspace_id="test", node_id=str(index),
                node_type="agent", status=status, sequence=index,
            ))
        await admission.initialize_waiters(db, now, AdmissionLimits(wait_seconds=5))
        await admission.expire_waiters(db, now + timedelta(seconds=6))
        await db.commit()
        run = await runs.get_agent_run_by_id(db, recent)
        assert run.status == "failed"
        (call,) = await tools.list_tool_invocations(db, "test", recent)
        assert call.status == "failed" and call.finished_at == run.finished_at
        assert call.error_message == run.last_error
        nodes = await workflows.list_node_executions(db, resumed_workflow)
        assert [node.status for node in nodes] == ["succeeded", *["failed"] * 4]
        assert all(node.finished_at == run.finished_at for node in nodes[1:])


async def check():
    with TemporaryDirectory(prefix="nexaflow-admission-unit-") as directory:
        engine = create_async_engine(f"sqlite+aiosqlite:///{directory}/test.db")
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        policy = AdmissionLimits(
            run_concurrency=2,
            workspace_concurrency=1,
            consumer_concurrency=1,
            queue_size=6,
            workspace_queue_size=4,
            model_concurrency=1,
        )

        async def enqueue(workspace, consumer):
            run = AgentRun(
                workspace_id=workspace,
                agent_id=workspace,
                requested_by_user_id=consumer,
                execution_user_id=consumer,
                consumer_id=consumer,
                configuration_source="draft",
                status="queued_v2",
            )
            async with factory() as db:
                await admission.prepare_queue(db, run, policy)
                saved = await runs.create_agent_run(db, run)
                await db.commit()
                return saved

        async def claim(run):
            async with factory() as db:
                now = utc_now()
                granted = await leases.claim_agent_run(
                    db,
                    run.id,
                    run.id,
                    now,
                    now + timedelta(seconds=90),
                    generation="unified",
                    execution_deadline_at=now + timedelta(seconds=120),
                    admission_limits=policy,
                )
                await db.commit()
                return granted

        try:
            # A stalled worker must not regain capacity already granted elsewhere.
            stalled = await enqueue("stalled", "owner")
            assert await claim(stalled)
            replacement = await enqueue("replacement", "owner")
            async with factory() as db:
                now = utc_now()
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.run_id == stalled.id)
                    .values(lease_expires_at=now - timedelta(seconds=1))
                )
                assert await leases.claim_agent_run(
                    db,
                    replacement.id,
                    replacement.id,
                    now,
                    now + timedelta(seconds=90),
                    generation="unified",
                    admission_limits=replace(policy, run_concurrency=1),
                )
                assert not await leases.renew_agent_run_lease(
                    db, stalled.id, stalled.id, now + timedelta(seconds=90)
                )
                await leases.cancel_agent_run_tree(db, stalled.id, now)
                await leases.cancel_agent_run_tree(db, replacement.id, now)
                await db.commit()

            # An explicit resume needs one new delivery even inside the lease window.
            resumed = await enqueue("resume", "owner")
            async with factory() as db:
                assert await admission.ready_deliveries(db, policy) == [
                    (resumed.id, "unified")
                ]
                await db.commit()
            for wait in ("approval", "child"):
                assert await claim(resumed)
                async with factory() as db:
                    if wait == "approval":
                        assert await runs.pause_agent_run(
                            db, resumed.id, resumed.id, wait
                        )
                        assert await leases.queue_agent_run(db, resumed.id)
                    else:
                        assert await runs.pause_agent_run_for_child(
                            db, resumed.id, resumed.id
                        )
                        assert await leases.queue_agent_run_from_child(db, resumed.id)
                    assert await admission.ready_deliveries(db, policy) == [
                        (resumed.id, "unified")
                    ], f"Resuming from {wait} retained the previous delivery"
                    assert await admission.ready_deliveries(db, policy) == []
                    await db.commit()
            async with factory() as db:
                await leases.cancel_agent_run_tree(db, resumed.id, utc_now())
                await db.commit()

            # A delivery rejected by allow_claim clears redispatched_at so it
            # does not sit stranded for the full lease window once capacity opens.
            r1 = await enqueue("R", "r1")
            r2 = await enqueue("R", "r2")
            async with factory() as db:
                assert await admission.ready_deliveries(db, policy) == [
                    (r1.id, "unified")
                ]
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.run_id == r2.id)
                    .values(redispatched_at=utc_now())
                )
                await db.commit()
            assert await claim(r1)
            assert not await claim(r2)
            async with factory() as db:
                r2_state = await db.get(AgentRunState, r2.id)
                assert r2_state.wait_reason == "run_capacity"
                assert r2_state.redispatched_at is None
            async with factory() as db:
                # While workspace R is full, ready_deliveries does not spin.
                assert await admission.ready_deliveries(db, policy) == []
                await leases.cancel_agent_run_tree(db, r1.id, utc_now())
                # Once capacity opens, r2 is immediately eligible within the lease window.
                assert await admission.ready_deliveries(db, policy) == [
                    (r2.id, "unified")
                ]
                await leases.cancel_agent_run_tree(db, r2.id, utc_now())
                await db.commit()

            a1, a2 = await enqueue("A", "a1"), await enqueue("A", "a2")
            b1, b2 = await enqueue("B", "b1"), await enqueue("B", "b2")
            assert await claim(a1)
            assert not await claim(a2)
            assert await claim(b1)
            assert not await claim(b2)
            # A full pool only needs its live leases. With capacity, neither
            # the fairness query nor candidate selection needs Run payloads.
            statements = []

            def capture(_conn, _cursor, statement, *_args):
                statements.append(statement)

            event.listen(engine.sync_engine, "before_cursor_execute", capture)
            try:
                async with factory() as db:
                    assert not await admission.candidates(db, utc_now(), policy)
                    assert len(statements) == 1, len(statements)
                    assert not await admission.candidates(
                        db, utc_now(), replace(policy, run_concurrency=3)
                    )
                assert all(
                    "agent_run_states.checkpoint" not in sql
                    and "agent_run_states.result" not in sql
                    for sql in statements
                )
            finally:
                event.remove(engine.sync_engine, "before_cursor_execute", capture)
            async with factory() as db:
                running = list(
                    (
                        await db.scalars(
                            select(AgentRunState).where(
                                AgentRunState.status == "running_v2"
                            )
                        )
                    ).all()
                )
                assert len(running) == 2 and {row.workspace_id for row in running} == {
                    "A",
                    "B",
                }
                await leases.cancel_agent_run_tree(db, a1.id, utc_now())
                await leases.cancel_agent_run_tree(db, a2.id, utc_now())
                await db.commit()
            assert not await claim(a2), "Cancelled queue entry executed"
            a3 = await enqueue("A", "a3")
            assert await claim(a3)
            assert not await claim(a3), "Duplicate live delivery was admitted"
            async with factory() as db:
                assert (await db.get(AgentRunState, a3.id)).wait_reason is None
            original_deadline = None
            scope_token = model_run_scope.set(ModelRunScope(a3.id, a3.id))
            try:
                async with factory() as db:
                    original_deadline = (
                        await db.get(AgentRunState, a3.id)
                    ).execution_deadline_at
                    await tokens.reserve(
                        db, "A", "model", "request-1", 100, admission=policy
                    )
                    await db.commit()
                async with factory() as db:
                    try:
                        await tokens.reserve(
                            db, "A", "model", "request-2", 100, admission=policy
                        )
                    except ModelAdmissionBusy:
                        await db.rollback()
                    else:
                        raise AssertionError(
                            "Concurrent model request exceeded its limit"
                        )
                async with factory() as db:
                    assert await admission.wait_for_model(
                        db, a3.id, a3.id, "model_capacity", 2, policy
                    )
                    await db.commit()
                async with factory() as db:
                    waiting = await db.get(AgentRunState, a3.id)
                    wait_deadline = waiting.queue_deadline_at
                    assert (
                        waiting.attempts == 0
                        and waiting.wait_reason == "model_capacity"
                    )
                    assert waiting.execution_deadline_at == original_deadline
                    await db.execute(
                        update(AgentRunState)
                        .where(AgentRunState.run_id == a3.id)
                        .values(next_attempt_at=utc_now())
                    )
                    await db.commit()
                assert await claim(a3)
                async with factory() as db:
                    await admission.wait_for_model(
                        db, a3.id, a3.id, "model_capacity", 2, policy
                    )
                    await db.commit()
                async with factory() as db:
                    assert (
                        await db.get(AgentRunState, a3.id)
                    ).queue_deadline_at == wait_deadline
                    await tokens.settle(db, "request-1", None)
                    await db.commit()
                    record = await db.get(ModelUsageReservation, "request-1")
                    assert (
                        record.state == "uncertain"
                        and record.request_expires_at is not None
                    )
                    await leases.cancel_agent_run_tree(db, a3.id, utc_now())
                    await db.commit()
                async with factory() as db:
                    try:
                        await tokens.reserve(
                            db,
                            "A",
                            "other-model",
                            "after-cancel",
                            100,
                            admission=policy,
                        )
                    except ModelProviderError:
                        await db.rollback()
                    else:
                        raise AssertionError(
                            "Cancelled delivery dispatched a model request"
                        )
            finally:
                model_run_scope.reset(scope_token)
            # Fairness rotates to the less recently admitted workspace even when
            # another workspace submitted its backlog first.
            async with factory() as db:
                await leases.cancel_agent_run_tree(db, b1.id, utc_now())
                await db.commit()
                selected = await admission.candidates(
                    db, utc_now(), replace(policy, run_concurrency=1)
                )
                assert selected[0].run_id == b2.id
            for number in range(4):
                await enqueue("C", str(number))
            try:
                await enqueue("C", "overflow")
            except RunQueueFull:
                pass
            else:
                raise AssertionError("Workspace queue overflow was admitted")
            async with factory() as db:
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.workspace_id == "C")
                    .values(queue_deadline_at=utc_now() - timedelta(seconds=1))
                )
                await admission.expire_waiters(db, utc_now())
                await db.commit()
                expired = list(
                    (
                        await db.scalars(
                            select(AgentRunState).where(
                                AgentRunState.workspace_id == "C"
                            )
                        )
                    ).all()
                )
                assert all(
                    row.status == "failed" and row.wait_reason is None
                    for row in expired
                )
            # Legacy and approval-resumed entries receive a fresh bounded wait,
            # without extending the execution deadline frozen on the first claim.
            resumed = await enqueue("D", "resumed")
            async with factory() as db:
                deadline = utc_now() + timedelta(seconds=20)
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.run_id == resumed.id)
                    .values(
                        wait_reason=None,
                        queue_deadline_at=None,
                        execution_deadline_at=deadline,
                    )
                )
                await admission.ready_deliveries(db, policy)
                row = await db.get(AgentRunState, resumed.id)
                assert row.wait_reason == "worker" and row.queue_deadline_at is not None
                assert row.execution_deadline_at == row.queue_deadline_at
                await db.commit()
            async with factory() as db:
                await leases.cancel_agent_run_tree(db, b2.id, utc_now())
                await db.execute(
                    update(AgentRunState)
                    .where(AgentRunState.run_id == resumed.id)
                    .values(
                        status="running_v2",
                        worker_task_id="lost-worker",
                        attempts=1,
                        lease_expires_at=utc_now() - timedelta(seconds=1),
                        execution_deadline_at=utc_now() - timedelta(seconds=1),
                    )
                )
                deliveries = await admission.ready_deliveries(
                    db, policy, redispatch_after=0
                )
                assert any(run_id == resumed.id for run_id, _ in deliveries), (
                    "Expired lost worker was stranded"
                )
                await db.commit()
            await check_workflow_resume()
            await check_chat_wait_expiry(factory)
            print("RUN_ADMISSION_OK")
        finally:
            await engine.dispose()


async def check_workflow_resume():
    nodes = [
        {
            "id": name,
            "position": {"x": index * 100, "y": 0},
            "data": {"type": kind, "title": name, "config": config},
        }
        for index, (name, kind, config) in enumerate(
            [
                ("start", "start", {}),
                ("finished", "variable", {"value": "done"}),
                ("model", "llm", {"prompt": "question"}),
                ("end", "end", {"outputs": {"result": "done"}}),
            ]
        )
    ]
    edges = [
        {"id": str(index), "source": source, "target": target}
        for index, (source, target) in enumerate(
            [
                ("start", "finished"),
                ("start", "model"),
                ("finished", "end"),
                ("model", "end"),
            ]
        )
    ]
    engine = WorkflowEngine(
        {"nodes": nodes, "edges": edges},
        max_steps=4,
        max_model_tokens=100,
        deadline_at=datetime.now(UTC) + timedelta(seconds=10),
    )
    state = engine.initial_state()
    counts = {}
    busy = True
    checkpoint = None

    async def execute(node, _context):
        counts[node.id] = counts.get(node.id, 0) + 1
        if node.id == "model" and busy:
            raise ModelAdmissionBusy()
        return NodeResult(
            outputs={"text": "done"}, model_tokens=5 if node.id == "model" else 0
        )

    async def save(_transition, current):
        nonlocal checkpoint
        checkpoint = WorkflowEngineState.from_dict(current.to_dict())

    try:
        await engine.run({}, execute, state=state, on_node_finished=save)
    except ModelAdmissionBusy:
        pass
    else:
        raise AssertionError("Workflow did not yield model capacity")
    assert checkpoint.node_states["finished"] == NodeState.SUCCEEDED
    assert checkpoint.node_states["model"] == NodeState.PENDING
    assert checkpoint.step_count == 2 and checkpoint.model_tokens == 0
    busy = False
    result = await engine.run({}, execute, state=checkpoint)
    assert counts == {"start": 1, "finished": 1, "model": 2, "end": 1}, counts
    assert result.state.step_count == 4 and result.state.model_tokens == 5


def check_external_cancellation():
    from tests.agents.agents import (
        agent_model_server,
        create_workspace_user,
        model_payload,
    )
    from tests.support import activate_admin, activate_user, auth_headers, test_client
    from tests.workflows.workflows import graph

    with (
        test_client() as client,
        agent_model_server() as endpoint,
        patch(
            "app.bootstrap.runs.enqueue_agent_run",
            new=AsyncMock(return_value=True),
        ),
    ):
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        model = client.post(
            f"/api/v1/workspaces/{workspace}/models",
            headers=headers,
            json=model_payload(endpoint),
        )
        assert model.status_code == 201, model.text
        agent = client.post(
            f"/api/v1/workspaces/{workspace}/agents",
            headers=headers,
            json={
                "name": "Cancel Workflow",
                "app_type": "workflow",
                "model_id": model.json()["id"],
            },
        )
        assert agent.status_code == 201, agent.text
        workflow_id = agent.json()["id"]
        base = f"/api/v1/workspaces/{workspace}/workflows/{workflow_id}"
        definition = client.get(f"{base}/definition", headers=headers).json()
        saved = client.put(
            f"{base}/definition",
            headers=headers,
            json={"expected_revision": definition["revision"], "graph": graph()},
        )
        assert saved.status_code == 200, saved.text
        published = client.post(f"{base}/publish", headers=headers)
        assert published.status_code == 201, published.text
        public = f"/api/v1/public/workflows/{workflow_id}"
        run = client.post(
            f"{public}/runs", headers=headers, json={"question": "cancel queued"}
        )
        assert run.status_code == 201, run.text
        run_id = run.json()["id"]
        assert run.json()["waiting"]["reason"] == "worker"
        _, initial = create_workspace_user(client, token, workspace)
        member = activate_user(
            client, "agent-member", initial, "Admission-Member-1234!"
        )
        forbidden_consumer = client.post(
            f"{public}/runs/{run_id}/cancel", headers=auth_headers(member)
        )
        assert forbidden_consumer.status_code == 404, forbidden_consumer.text
        # A console Run belonging to the same caller is a different access scope.
        console = client.post(
            f"{base}/runs", headers=headers, json={"question": "console"}
        )
        assert console.status_code == 201, console.text
        forbidden = client.post(
            f"{public}/runs/{console.json()['id']}/cancel", headers=headers
        )
        assert forbidden.status_code == 404, forbidden.text
        for _ in range(2):
            cancelled = client.post(f"{public}/runs/{run_id}/cancel", headers=headers)
            assert cancelled.status_code == 200, cancelled.text
            assert cancelled.json()[
                "status"
            ] == "cancelled" and not cancelled.json().get("waiting")


def main():
    asyncio.run(check())
    check_external_cancellation()


if __name__ == "__main__":
    main()
