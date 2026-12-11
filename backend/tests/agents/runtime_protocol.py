"""Run compatibility and crash recovery without a live provider."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from langchain_core.messages import AIMessage
from tests.agents.evaluation import ScriptedModel, answer_message

from app.domain.agents.runtime import AgentToolResult, create_agent_tool, run_agent
from app.domain.applications.runtime import (
    require_runtime_compatibility,
    runtime_protocol,
    versioned_checkpoint,
)


async def assert_runtime_checkpoint_recovery():
    calls = []

    async def execute(arguments):
        calls.append(arguments)
        return AgentToolResult(content="saved", summary="Saved")

    tool = create_agent_tool(
        name="save",
        description="Save a value",
        kind="builtin",
        parameters={"type": "object", "properties": {}},
        execute=execute,
    )
    model = ScriptedModel(
        [
            AIMessage(
                content="", tool_calls=[{"name": "save", "args": {}, "id": "once"}]
            ),
            answer_message("finished"),
        ]
    )
    checkpoint = None

    class WorkerStopped(RuntimeError):
        pass

    async def crash_after_tool(state, phase):
        nonlocal checkpoint
        if state["tool_call_count"] == 1 and phase == "agent":
            checkpoint = json.loads(json.dumps(state))
            raise WorkerStopped()

    try:
        await run_agent(
            model,
            [{"role": "user", "content": "save"}],
            [tool],
            on_checkpoint=crash_after_tool,
        )
    except WorkerStopped:
        pass
    else:
        raise AssertionError("Fault injection did not stop execution")
    assert checkpoint is not None
    assert checkpoint["runtime_protocol"] == runtime_protocol("agent")
    assert checkpoint["turn"] == 1 and checkpoint["tool_call_count"] == 1
    for legacy in (False, True):
        state = dict(checkpoint)
        if legacy:
            state.pop("runtime_protocol")
        resumed = await run_agent(
            ScriptedModel([answer_message("finished")]),
            [{"role": "user", "content": "save"}],
            [tool],
            checkpoint=state,
        )
        assert resumed.content == "finished"
    assert len(calls) == 1

    for kind in ("agent", "workflow"):
        snapshot = {"runtime_protocol": runtime_protocol(kind)}
        require_runtime_compatibility(kind, snapshot=snapshot, checkpoint={})
        require_runtime_compatibility(kind, checkpoint={})
        frozen = versioned_checkpoint(kind, {"turn": 1})
        require_runtime_compatibility(kind, snapshot=snapshot, checkpoint=frozen)
        for key, value in (
            ("runtime_type", "unknown"),
            ("runtime_version", 999),
            ("checkpoint_schema_version", 999),
            ("tool_protocol_version", 999),
            ("runtime_version", True),
        ):
            bad = {
                **snapshot,
                "runtime_protocol": {**runtime_protocol(kind), key: value},
            }
            for fields in ({"snapshot": bad}, {"checkpoint": bad}):
                try:
                    require_runtime_compatibility(kind, **fields)
                except ValueError:
                    pass
                else:
                    raise AssertionError("Unknown protocol was accepted")
        persisted = {"messages": []} if kind == "agent" else {"workflow_engine": {}}
        try:
            require_runtime_compatibility(kind, snapshot=snapshot, checkpoint=persisted)
        except ValueError:
            pass
        else:
            raise AssertionError("Versioned execution state lost its protocol")

    from app.application.agents.runs import executor as agents
    from app.application.workflows.runs import executor as workflows

    for module, loader, kind in (
        (agents, agents._load_execution_scope, "agent"),
        (workflows, workflows._load_scope, "workflow"),
    ):
        session = AsyncMock()
        session.__aenter__.return_value = session
        run = SimpleNamespace(
            status="running_v2",
            application_snapshot={
                "runtime_protocol": {**runtime_protocol(kind), "runtime_version": 999},
            },
            checkpoint={},
        )
        with (
            patch.object(module, "get_session_factory", return_value=lambda: session),
            patch.object(
                module.agent_repository,
                "get_agent_run_by_id",
                AsyncMock(return_value=run),
            ),
            patch.object(module, "get_agent_model", AsyncMock()) as get_model,
            patch.object(
                module.agent_repository, "get_agent_by_id", AsyncMock()
            ) as get_agent,
            patch.object(
                workflows.workflow_repository,
                "get_run_detail",
                AsyncMock(return_value=object()),
            ),
        ):
            try:
                await loader("run")
            except (agents.AgentRunnerError, workflows.WorkflowEngineError) as exc:
                assert "runtime protocol is not supported" in str(exc)
            else:
                raise AssertionError("Incompatible Run reached execution")
            get_model.assert_not_awaited()
            get_agent.assert_not_awaited()


def assert_runtime_protocol():
    asyncio.run(assert_runtime_checkpoint_recovery())
