"""Deterministic harness integration: lifecycle, loadout, context and durable input."""

import asyncio
import base64
import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import tests.support  # noqa: F401
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from tests.agents.agents import (
    AgentModelHandler,
    StreamingProvider,
    agent_model_server,
    agents_url,
    model_payload,
)
from tests.agents.evaluation import ScriptedModel, answer_message
from tests.support import activate_admin, auth_headers, create_active_user, test_client
from tests.support import settings as test_settings

from app.adapters.llm.runtime import ModelCompletion, ModelToolCall
from app.application.agents.runs.executor import run_durable_agent_run
from app.application.agents.runs.memory import _run_messages
from app.domain.agent_skills.catalog import skill_execution_context
from app.domain.agents.models import AgentRunState
from app.domain.agents.runtime import AgentToolResult, create_agent_tool, run_agent
from app.domain.agents.runtime.capabilities import CapabilityRegistry
from app.domain.agents.runtime.context import AgentContextManager
from app.domain.agents.runtime.extensions import AgentExtension, ExtensionRuntime
from app.domain.agents.runtime.session import AgentSession
from app.entities.agent_skills import AgentSkillSnapshot
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.infra.db.base import Base
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.runs.runs import finalize_agent_run
from app.infra.db.repositories.runs.session_inputs import (
    enqueue_session_input,
    pending_session_inputs,
)
from app.infra.db.session import get_session_factory
from app.ports.llm import ModelAdmissionBusy


def call(name, args, call_id):
    return AIMessage(
        content="",
        tool_calls=[{"name": name, "args": args, "id": call_id, "type": "tool_call"}],
        response_metadata={"finish_reason": "tool_calls"},
    )


def skill():
    return AgentSkillSnapshot(
        schema_version=2,
        skill_id="s1",
        version_id="v1",
        version_number=1,
        name="Research",
        description="Research a topic",
        definition={
            "instructions": "PRIVATE_FULL_SKILL_INSTRUCTIONS",
            "intents": ["research"],
        },
        definition_hash="hash",
        bound_by_user_id="owner",
    )


async def assert_capabilities_and_lazy_skills():
    calls = []

    empty_registry = CapabilityRegistry(ExtensionRuntime([]), [])
    assert [tool.name for tool in empty_registry.management_tools] == [
        "search_tools",
        "activate_tools",
    ]

    async def echo(raw):
        calls.append(raw)
        return AgentToolResult(content=raw, summary="Echo done.")

    tool = create_agent_tool(
        name="echo",
        description="Echo a value",
        parameters={
            "type": "object",
            "properties": {"value": {"type": "string"}},
            "required": ["value"],
        },
        execute=echo,
        kind="builtin",
    )
    extensions = ExtensionRuntime([AgentExtension("echo_plugin", "1", (tool,))])
    registry = CapabilityRegistry(extensions, [skill()])
    load_skill = next(
        tool for tool in registry.management_tools if tool.name == "load_skill"
    )
    assert load_skill.args_schema["properties"]["version_id"]["enum"] == ["v1"]
    catalog = skill_execution_context([skill()])
    assert "PRIVATE_FULL_SKILL_INSTRUCTIONS" not in catalog
    assert "v1" in catalog
    model = ScriptedModel(
        [
            call("load_skill", {"version_id": "v1"}, "load"),
            call("activate_tools", {"names": []}, "disable"),
            call("activate_tools", {"names": ["echo"]}, "enable"),
            call("echo", {"value": "ready"}, "echo"),
            answer_message("Done"),
        ]
    )
    checkpoints = []

    async def save(state, phase):
        checkpoints.append((state, phase))

    result = await run_agent(
        model,
        [
            {"role": "system", "content": catalog},
            {"role": "user", "content": "Research"},
        ],
        registry.tools,
        session=AgentSession(registry),
        on_checkpoint=save,
    )
    assert result.content == "Done" and len(calls) == 1
    assert result.harness["loaded_skills"] == ["v1"]
    assert "PRIVATE_FULL_SKILL_INSTRUCTIONS" not in str(model.requests[0])
    assert "PRIVATE_FULL_SKILL_INSTRUCTIONS" in str(model.requests[1])
    assert "echo" not in model.bindings[2] and "echo" in model.bindings[3]
    inactive = next(
        state
        for state, phase in checkpoints
        if phase == "agent" and state["harness"].get("active_tools") == []
    )
    restored = CapabilityRegistry(extensions, [skill()])
    restored.restore(inactive["harness"])
    assert "echo" not in [item.name for item in restored.tools]
    rejected = await restored.management_tools[1].ainvoke({"names": ["unauthorized"]})
    assert rejected.is_error and restored.active_names == []
    rejected = await restored.management_tools[2].ainvoke({"version_id": "unbound"})
    assert rejected.is_error
    try:
        CapabilityRegistry(
            ExtensionRuntime(
                [AgentExtension("bad", "1", (replace_tool_name(tool, "load_skill"),))]
            ),
            [],
        )
    except ValueError:
        pass
    else:
        raise AssertionError("Reserved tool name was accepted")


def replace_tool_name(tool, name):
    return tool.model_copy(update={"name": name})


async def assert_skill_file_reads_and_revocation():
    snapshot = replace(
        skill(),
        definition={
            "instructions": "Read references/guide.md when needed.",
            "files": {
                "references/guide.md": base64.b64encode(
                    ("x" * 12000 + "next-page").encode()
                ).decode(),
                "assets/data.bin": base64.b64encode(b"\x00\xff").decode(),
            },
        },
    )
    authorize = AsyncMock()
    registry = CapabilityRegistry(ExtensionRuntime([]), [snapshot], authorize)
    read = registry.management_tools[3]
    arguments = {"version_id": "v1", "path": "references/guide.md"}
    assert (await read.ainvoke(arguments)).is_error
    authorize.assert_not_awaited()
    await registry.management_tools[2].ainvoke({"version_id": "v1"})
    result = await read.ainvoke(arguments)
    assert result.content == "x" * 12000
    result = await read.ainvoke({**arguments, "offset": 12000})
    assert result.content == "next-page"
    assert (await read.ainvoke({**arguments, "path": "assets/data.bin"})).is_error
    assert (await read.ainvoke({**arguments, "path": "../escape"})).is_error
    authorize.side_effect = ValueError("revoked")
    for tool, args in (
        (registry.management_tools[2], {"version_id": "v1"}),
        (read, arguments),
    ):
        try:
            await tool.ainvoke(args)
        except ValueError as exc:
            assert str(exc) == "revoked"
        else:
            raise AssertionError("Lazy Skill access bypassed live revocation")
    for state in ({"active_tools": [{}]}, {"loaded_skills": [{}]}):
        try:
            registry.restore(state)
        except ValueError:
            pass
        else:
            raise AssertionError("Malformed checkpoint capability accepted")

    tools = [
        create_agent_tool(
            name=f"tool_{number}",
            description="optional capability",
            parameters={"type": "object"},
            execute=AsyncMock(),
            kind="builtin",
        )
        for number in range(9)
    ]
    large = CapabilityRegistry(
        ExtensionRuntime([AgentExtension("large", "1", tuple(tools))]), []
    )
    assert large.active_names == []
    result = await large.management_tools[0].ainvoke({"query": "capability"})
    assert len(result.output) == 9
    huge = tools[0].model_copy(update={"description": "x" * 17000})
    assert (
        CapabilityRegistry(
            ExtensionRuntime([AgentExtension("huge", "1", (huge,))]), []
        ).active_names
        == []
    )

    generate_image = replace_tool_name(tools[1], "generate_image")
    mixed_registry = CapabilityRegistry(
        ExtensionRuntime(
            [
                AgentExtension(
                    "configured",
                    "1",
                    (huge, generate_image, *tools[2:7]),
                )
            ]
        ),
        [],
    )
    assert "generate_image" in mixed_registry.active_names
    assert huge.name not in mixed_registry.active_names
    result = await mixed_registry.management_tools[0].ainvoke(
        {"query": "generate_image"}
    )
    assert result.output == [
        {
            "name": "generate_image",
            "description": "optional capability",
            "active": True,
        }
    ]
    assert (
        "call activate_tools with its exact name"
        in mixed_registry.management_tools[0].description
    )


async def assert_loading_script_skill_activates_authorized_runner():
    snapshot = replace(
        skill(),
        definition={
            "instructions": "Execute the bundled script.",
            "files": {"main.py": base64.b64encode(b"print('ready')").decode()},
        },
    )
    execute = AsyncMock(
        return_value=AgentToolResult(content="ready", summary="Script completed.")
    )
    tools = [
        create_agent_tool(
            name="run_skill_script" if number == 0 else f"optional_{number}",
            description="Authorized capability",
            parameters={"type": "object"},
            execute=execute if number == 0 else AsyncMock(),
            kind="builtin",
        )
        for number in range(9)
    ]
    extensions = ExtensionRuntime([AgentExtension("script_tools", "1", tuple(tools))])
    authorize = AsyncMock()
    registry = CapabilityRegistry(extensions, [snapshot], authorize)
    assert registry.active_names == []
    load = registry.management_tools[2]
    await load.ainvoke({"version_id": "v1"})
    assert registry.active_names == ["run_skill_script"]
    authorize.assert_awaited_once_with(snapshot)
    await load.ainvoke({"version_id": "v1"})
    assert registry.active_names == ["run_skill_script"]
    restored = CapabilityRegistry(extensions, [snapshot], authorize)
    restored.restore(registry.snapshot())
    assert "run_skill_script" in [tool.name for tool in restored.tools]

    registry = CapabilityRegistry(extensions, [snapshot], authorize)
    model = ScriptedModel(
        [
            call("load_skill", {"version_id": "v1"}, "load"),
            call("run_skill_script", {}, "run"),
            answer_message("Done"),
        ]
    )
    result = await run_agent(
        model,
        [{"role": "user", "content": "Execute the bundled script."}],
        registry.tools,
        session=AgentSession(registry),
    )
    assert result.content == "Done"
    assert "run_skill_script" not in model.bindings[0]
    assert "run_skill_script" in model.bindings[1]
    assert result.harness["active_tools"] == ["run_skill_script"]
    execute.assert_awaited_once()

    bash = create_agent_tool(name="bash", description="Commands", parameters={"type": "object"}, execute=AsyncMock(), kind="builtin")
    registry = CapabilityRegistry(ExtensionRuntime([AgentExtension("shell", "1", (bash,))]), [snapshot], authorize)
    loaded = await registry.management_tools[2].ainvoke({"version_id": "v1"})
    import json

    from app.domain.agent_skills.paths import skill_mount_name
    content = json.loads(loaded.content)
    assert content["bash_path"] == f"/skills/{skill_mount_name(snapshot.name, snapshot.version_id)}/"
    assert "bash_guidance" in content

    instructions_only = replace(snapshot, definition={"files": {"guide.md": ""}})
    registry = CapabilityRegistry(extensions, [instructions_only])
    await registry.management_tools[2].ainvoke({"version_id": "v1"})
    assert registry.active_names == []

    no_runner = ExtensionRuntime([AgentExtension("references", "1", tuple(tools[1:]))])
    registry = CapabilityRegistry(no_runner, [snapshot])
    await registry.management_tools[1].ainvoke({"names": []})
    await registry.management_tools[2].ainvoke({"version_id": "v1"})
    assert registry.active_names == [] and "run_skill_script" not in registry.catalog

    authorize.side_effect = ValueError("revoked")
    registry = CapabilityRegistry(extensions, [snapshot], authorize)
    try:
        await registry.management_tools[2].ainvoke({"version_id": "v1"})
    except ValueError:
        pass
    else:
        raise AssertionError("Skill load bypassed live authorization")
    assert registry.active_names == [] and registry.loaded_skills == []


async def assert_core_tools_are_always_active():
    execute = AsyncMock(return_value=AgentToolResult(content="ready", summary="Done"))
    bash = create_agent_tool(
        name="bash",
        description="Run sandbox commands",
        parameters={"type": "object"},
        execute=execute,
        kind="builtin",
    )
    optional = tuple(
        replace_tool_name(bash, f"optional_{number}") for number in range(9)
    )
    search = replace_tool_name(bash, "web_search")
    extensions = ExtensionRuntime(
        [AgentExtension("tools", "1", (*optional, bash, search))]
    )
    registry = CapabilityRegistry(extensions, [])
    assert registry.active_names == ["bash", "web_search"]
    await registry.management_tools[1].ainvoke({"names": []})
    assert registry.active_names == ["bash", "web_search"]
    registry.restore({"active_tools": []})
    assert registry.active_names == ["bash", "web_search"]
    model = ScriptedModel([call("bash", {}, "command"), answer_message("Done")])
    result = await run_agent(
        model,
        [{"role": "user", "content": "Run the command"}],
        registry.tools,
        session=AgentSession(registry),
    )
    assert result.content == "Done"
    assert {"bash", "web_search"} <= set(model.bindings[0])
    assert "optional_0" not in model.bindings[0]
    execute.assert_awaited_once()

    large_tool = create_agent_tool(
        name="large_schema",
        description="x" * 16350,
        parameters={"type": "object"},
        execute=execute,
        kind="builtin",
    )
    small_catalog = CapabilityRegistry(
        ExtensionRuntime([AgentExtension("tools", "1", (large_tool, bash))]), []
    )
    assert small_catalog.active_names == ["bash"]


def assert_implicit_web_search():
    from app.application.agents.runs.children import preflight_workflow_agent_snapshots
    from app.application.agents.runs.service import prepare_agent_run
    from app.domain.agents.access.publications import agent_publication_hash
    from app.infra.db.repositories.identity import users
    from app.infra.db.repositories.tools import repository as tools

    configured = replace(
        test_settings(),
        searxng_url="https://search.example.org",
        opensandbox_api_key="",
    )
    with (
        patch("tests.support.settings", return_value=configured),
        test_client() as client,
        agent_model_server() as base_url,
    ):
        token, workspace_id = activate_admin(client)
        headers = auth_headers(token)
        model = client.post(
            f"/api/v1/workspaces/{workspace_id}/models",
            headers=headers,
            json=model_payload(base_url),
        )
        model.raise_for_status()
        created = client.post(
            agents_url(workspace_id),
            headers=headers,
            json={"name": "Search", "model_id": model.json()["id"]},
        )
        created.raise_for_status()
        agent_id = created.json()["id"]
        published = client.patch(
            agents_url(workspace_id, f"/{agent_id}"),
            headers=headers,
            json={"published": True, "publication_scope": "workspace"},
        )
        published.raise_for_status()
        assert published.json()["tools"] == []

        async def check():
            async with get_session_factory()() as db:
                actor = await users.get_active_user_by_username(db, "admin")
                version = await agent_repository.get_agent_publication_version(
                    db, workspace_id, published.json()["current_published_version_id"]
                )
                assert actor is not None and version is not None
                assert version.resource_snapshot["tools"] == []

                async def prepare(settings=configured, **options):
                    run, _ = await prepare_agent_run(
                        db,
                        workspace_id,
                        agent_id,
                        "Find news",
                        actor,
                        "admin",
                        persist=False,
                        settings=settings,
                        **options,
                    )
                    return run.tool_snapshots

                (search,) = await prepare()
                assert search["function_name"] == "web_search"
                assert configured.searxng_url not in str(search)
                assert await prepare(publication_version=version) == [search]
                assert await prepare(
                    publication_version=version,
                    access_source="api",
                    consumer_id="api-client",
                ) == [search]
                assert not await tools.list_application_tool_bindings(
                    db, workspace_id, agent_id
                )
                assert not await prepare(
                    publication_version=version, authorized_by_parent=True
                )
                assert not await prepare(
                    publication_version=version,
                    access_source="public",
                    consumer_id=actor.id,
                    conversation_id="fs:bot",
                    feishu_chat_id="bot",
                    use_memory=False,
                )

                # An older publication may already carry the same explicit pin.
                resources = {**version.resource_snapshot, "tools": [search]}
                legacy = replace(
                    version,
                    resource_snapshot=resources,
                    configuration_hash=agent_publication_hash(
                        version.configuration_snapshot, resources
                    ),
                )
                assert await prepare(publication_version=legacy) == [search]
                assert not await prepare(
                    replace(configured, searxng_url=""), publication_version=legacy
                )
                assert legacy.resource_snapshot["tools"] == [search]
                policy = await tools.get_tool_policy(
                    db, workspace_id, search["tool_id"]
                )
                assert policy is not None
                policy.allowed_access_sources = ["console"]
                await tools.save_tool_policy(db, policy)
                assert not await prepare(
                    publication_version=legacy,
                    access_source="api",
                    consumer_id="api-client",
                )
                policy.approval = "disabled"
                await tools.save_tool_policy(db, policy)
                assert not await prepare(publication_version=legacy)
                # A Workflow Agent node may still pin the historical publication.
                snapshot = {
                    "agent_id": agent_id,
                    "version_id": legacy.id,
                    "configuration_hash": legacy.configuration_hash,
                    "configuration_snapshot": legacy.configuration_snapshot,
                    "resource_snapshot": legacy.resource_snapshot,
                    "bound_by_user_id": actor.id,
                }
                with patch.object(
                    agent_repository,
                    "get_agent_publication_version",
                    return_value=legacy,
                ):
                    await preflight_workflow_agent_snapshots(
                        db,
                        workspace_id,
                        [snapshot],
                        execution_user_id=actor.id,
                        access_source="console",
                    )

        asyncio.run(check())


def assert_implicit_shell_agent_run():
    from app.infra.db.repositories.tools import repository as tool_repository

    with (
        test_client() as client,
        agent_model_server() as model_base_url,
        patch(
            "app.application.agents.runs.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
    ):
        token, workspace_id = activate_admin(client)
        headers = auth_headers(token)
        model_response = client.post(
            f"/api/v1/workspaces/{workspace_id}/models",
            headers=headers,
            json=model_payload(model_base_url),
        )
        assert model_response.status_code == 201, model_response.text
        created = client.post(
            agents_url(workspace_id),
            headers=headers,
            json={"name": "Built-in shell", "model_id": model_response.json()["id"]},
        )
        assert created.status_code == 201 and created.json()["tools"] == [], created.text
        base = agents_url(workspace_id, f"/{created.json()['id']}")
        prepared = client.post(
            f"{base}/runs", headers=headers, json={"goal": "Write code"}
        )
        assert prepared.status_code == 201, prepared.text
        run_id = prepared.json()["id"]

        async def check_run():
            async with get_session_factory()() as db:
                run = await agent_repository.get_agent_run_by_id(db, run_id)
                assert run is not None
                assert sorted(item["function_name"] for item in run.tool_snapshots) == [
                    "bash", "skill_creator",
                ]
                assert (
                    run.max_runtime_seconds
                    == test_settings().agent_shell_run_timeout_seconds
                )
                assert not await tool_repository.list_application_tool_bindings(
                    db, workspace_id, run.agent_id
                )

        asyncio.run(check_run())
        model = StreamingProvider(
            [
                ModelCompletion(
                    content="",
                    tool_calls=(
                        ModelToolCall("command", "bash", '{"command":"printf ready"}'),
                    ),
                    finish_reason="tool_calls",
                ),
                ModelCompletion(
                    content="Code ran successfully", tool_calls=(), finish_reason="stop"
                ),
            ],
            [[], []],
        )

        async def execute_with_progress(*_args, **_kwargs):
            async with get_session_factory()() as db:
                history = await agent_repository.list_agent_run_events(db, run_id)
                assert any(
                    event.get("type") == "tool"
                    and event.get("tool_name") == "bash"
                    and event.get("summary") == "agent.tool_running"
                    and event.get("status") == "running"
                    for item in history
                    for event in [item.event.get("event", {})]
                ), "Tool execution started without durable running progress"
            return {
                "ok": True,
                "exit_code": 0,
                "stdout": "ready",
                "stderr": "",
                "artifacts": [],
            }

        platform = SimpleNamespace(execute=AsyncMock(side_effect=execute_with_progress))
        with (
            patch.object(model, "bind_tools", wraps=model.bind_tools) as bind_tools,
            patch(
                "app.application.agents.runs.executor.build_chat_model", return_value=model
            ),
            patch(
                "app.application.tools.runtime.adapters.shell.build_execution_platform",
                return_value=platform,
            ),
        ):
            outcome = asyncio.run(
                run_durable_agent_run(run_id, test_settings(), "shell-worker")
            )
        assert outcome == "finished"
        assert {"bash", "skill_creator"} <= {
            tool.name for tool in bind_tools.call_args_list[0].args[0]
        }
        platform.execute.assert_awaited_once()

        async def check_ledger():
            async with get_session_factory()() as db:
                run = await agent_repository.get_agent_run_by_id(db, run_id)
                assert run is not None and run.status == "succeeded"
                assert run.result == "Code ran successfully"
                calls = await tool_repository.list_tool_invocations(
                    db, workspace_id, run_id
                )
                assert len(calls) == 1 and calls[0].status == "succeeded"
                assert calls[0].arguments == {"command": "printf ready"}

        asyncio.run(check_ledger())

        rejected = client.post(
            f"{base}/runs", headers=headers, json={"goal": "Create a PDF"}
        )
        assert rejected.status_code == 201
        rejected_id = rejected.json()["id"]
        platform.execute = AsyncMock(return_value={
            "ok": True, "exit_code": 0, "stdout": "", "stderr": "", "artifacts": [],
            "warnings": ["Output omitted: report.pdf: unreadable CJK title"],
        })
        model = StreamingProvider(
            [
                ModelCompletion(
                    content="",
                    tool_calls=(ModelToolCall("export", "bash", '{"command":"python report.py"}'),),
                    finish_reason="tool_calls",
                ),
                ModelCompletion(content="Report not delivered.", tool_calls=(), finish_reason="stop"),
            ],
            [[], []],
        )
        with (
            patch("app.application.agents.runs.executor.build_chat_model", return_value=model),
            patch("app.application.tools.runtime.adapters.shell.build_execution_platform", return_value=platform),
        ):
            outcome = asyncio.run(run_durable_agent_run(rejected_id, test_settings(), "shell-worker"))
        assert outcome == "finished"

        async def check_rejected():
            async with get_session_factory()() as db:
                run = await agent_repository.get_agent_run_by_id(db, rejected_id)
                assert run and run.status == "failed" and run.result == "Report not delivered."
                assert run.last_error == "Agent file delivery failed."
                calls = await tool_repository.list_tool_invocations(db, workspace_id, rejected_id)
                assert len(calls) == 1 and calls[0].status == "succeeded"

        asyncio.run(check_rejected())


async def assert_shell_follow_up_budget():
    async def inputs(consumed):
        return [] if consumed else [
            {"id": 1, "input_id": "slides", "mode": "follow_up", "content": "Create slides"}
        ]

    async def guide(_):
        return AgentToolResult(content="Loaded.", summary="Loaded.")

    for hard_limit in (5, 7):
        results = [
            {"exit_code": 0, "artifacts": [{"filename": "plan.docx"}]},
            {"exit_code": 1, "stderr": "chart error", "artifacts": []},
            {"exit_code": 0, "artifacts": [{"filename": "slides.pptx"}]},
        ]

        async def bash(_):
            data = results.pop(0)
            return AgentToolResult(content=json.dumps(data), output=data, summary="Command finished.")

        tools = tuple(
            create_agent_tool(name=name, description=name, kind="builtin",
                              parameters={"type": "object", "properties": {}}, execute=fn)
            for name, fn in (("bash", bash), ("pptx_skill", guide))
        )
        registry = CapabilityRegistry(ExtensionRuntime([AgentExtension("test", "1", tools)]), [])
        responses = [
            call("bash", {}, "word"), answer_message("Word ready"),
            call("pptx_skill", {}, "guide"), call("bash", {}, "build"),
        ]
        if hard_limit == 7:
            responses.append(call("bash", {}, "repair"))
        model = ScriptedModel([*responses, answer_message("Final response")])
        result = await run_agent(
            model, [{"role": "user", "content": "Create Word"}], registry.tools,
            max_turns=hard_limit, session=AgentSession(registry, input_source=inputs, turn_window=3),
        )
        assert "turn 1/3" in model.requests[0][-1].content
        assert "turn 3/5" in model.requests[2][-1].content
        assert result.events[2]["status"] == "failed"
        assert result.events[2]["output"]["stderr"] == "chart error"
        assert any(isinstance(m, ToolMessage) and m.status == "error" for m in model.requests[4])
        assert result.harness["inputs"][0]["previous_answer"] == "Word ready"
        if hard_limit == 7:
            assert "turn 5/7" in model.requests[4][-1].content
            assert not result.harness.get("delivery_error")
            assert not results
        else:
            assert "final model turn" in model.requests[-1][-1].content
            assert result.harness["delivery_error"] == "Agent file delivery incomplete."
            assert len(results) == 1

    # A queued correction can deliver a previously rejected file. Keep the
    # earlier answer, but don't carry its failure into the corrected result.
    results = [
        {"exit_code": 0, "warnings": ["Output omitted: slides.pptx: invalid package"]},
        {"exit_code": 0, "artifacts": [{"filename": "slides.pptx"}]},
    ]
    model = ScriptedModel([
        call("bash", {}, "invalid"), answer_message("Invalid presentation."),
        call("bash", {}, "corrected"), answer_message("Presentation ready."),
    ])
    result = await run_agent(
        model, [{"role": "user", "content": "Create slides"}], registry.tools,
        max_turns=5, session=AgentSession(registry, input_source=inputs, turn_window=3),
    )
    assert result.harness["inputs"][0]["previous_answer"] == "Invalid presentation."
    assert not result.harness.get("delivery_error")
    assert not results

    # Neither a different file nor a same-named export in another folder
    # repairs a missing deliverable. A follow-up may repair the original path.
    for path, follow_up, incomplete in (
        ("notes.txt", False, True),
        ("draft/slides.pptx", False, True),
        ("notes.txt", True, True),
        ("final/slides.pptx", True, False),
    ):
        results = [
            {"exit_code": 0, "warnings": [
                "Output omitted: final/slides.pptx (limit: 8 files, 5 MiB each).",
                "Output omitted: Report: draft.pdf: ValueError: invalid package",
            ]},
            {"exit_code": 0, "artifacts": [
                {"relative_path": path, "filename": path.split("/")[-1]},
                {"relative_path": "Report: draft.pdf", "filename": "Report: draft.pdf"},
            ]},
        ]
        model = ScriptedModel([
            call("bash", {}, "first"),
            *([answer_message("Export failed.")] if follow_up else []),
            call("bash", {}, "second"), answer_message("Done."),
        ])
        result = await run_agent(
            model, [{"role": "user", "content": "Create a deck and report"}], registry.tools,
            session=AgentSession(registry, input_source=inputs if follow_up else None),
        )
        assert result.harness.get("delivery_error") == (
            "Agent file delivery incomplete." if incomplete else None
        )


async def assert_follow_up_queue():
    inputs = [
        {
            "id": 1,
            "input_id": "follow",
            "mode": "follow_up",
            "content": "Then summarize",
        }
    ]

    async def source(consumed):
        return [item for item in inputs if item["id"] not in consumed]

    registry = CapabilityRegistry(ExtensionRuntime([]), [])
    model = StreamingProvider(
        [
            ModelCompletion(
                content="First answer", tool_calls=(), finish_reason="stop"
            ),
            ModelCompletion(
                content="Final summary", tool_calls=(), finish_reason="stop"
            ),
        ],
        [[], []],
    )
    checkpoints = []
    emitted = []

    async def save(state, phase):
        checkpoints.append((state, phase))

    async def emit(event):
        emitted.append(event)

    result = await run_agent(
        model,
        [{"role": "user", "content": "Start"}],
        registry.tools,
        session=AgentSession(registry, input_source=source),
        on_checkpoint=save,
        on_event=emit,
    )
    assert result.content == "Final summary"
    assert result.harness["input_ids"] == [1]
    assert result.harness["inputs"][0]["previous_answer"] == "First answer"
    assert result.harness["inputs"][0]["previous_answer_turn"] == 1
    assert {
        "type": "answer_reset",
        "applied_inputs": [
            {
                "sequence": 1,
                "input_id": "follow",
                "mode": "follow_up",
                "content": "Then summarize",
                "previous_answer_turn": 1,
            }
        ],
    } in emitted
    history_run = AgentRun(
        status="succeeded",
        goal="Start",
        result=result.content,
        checkpoint={"harness": result.harness},
    )
    history = _run_messages(history_run)
    assert [item["content"] for item in history] == [
        f"Historical source run_id: {history_run.id}\nStart",
        "First answer",
        "Then summarize",
        "Final summary",
    ]
    assert "Then summarize" not in str(model.requests[0])
    assert "Then summarize" in str(model.requests[1])
    restored = ScriptedModel([])
    await run_agent(
        restored,
        [{"role": "user", "content": "Start"}],
        registry.tools,
        checkpoint=checkpoints[-1][0],
        session=AgentSession(
            CapabilityRegistry(ExtensionRuntime([]), []), input_source=source
        ),
    )
    assert restored.requests == []
    # A late accepted input blocks finalization and resumes the completed
    # checkpoint without resetting turns or replaying prior actions.
    inputs.append(
        {"id": 2, "input_id": "late", "mode": "follow_up", "content": "One more task"}
    )
    resumed_model = ScriptedModel([answer_message("Late task completed")])
    resumed = await run_agent(
        resumed_model,
        [{"role": "user", "content": "Start"}],
        registry.tools,
        checkpoint=checkpoints[-1][0],
        session=AgentSession(
            CapabilityRegistry(ExtensionRuntime([]), []), input_source=source
        ),
    )
    assert resumed.content == "Late task completed"
    assert resumed.harness["input_ids"] == [1, 2]
    assert len(resumed_model.requests) == 1


async def assert_context_compaction_and_hooks():
    model = ScriptedModel(
        [answer_message(json.dumps({
            "goals": ["Complete the task"], "user_constraints": ["Retain constraints"],
            "decisions": [], "files": [], "pending_work": [],
            "completed_work": [], "important_results": [],
        })) for _ in range(10)]
    )
    messages = [
        SystemMessage(content="Trusted system rules"),
        HumanMessage(content="Original goal " + "x" * 1100),
        AIMessage(content="Older work " + "y" * 1100),
        HumanMessage(content="Continue " + "z" * 1100),
        AIMessage(content="Older step"),
        HumanMessage(content="Latest goal"),
        call("echo", {"value": "ok"}, "c1"),
        ToolMessage(content="Result", tool_call_id="c1"),
        AIMessage(content="Next step"),
        HumanMessage(content="Continue now"),
    ]
    manager = AgentContextManager(model, 4096)
    compacted, usage = await manager.prepare(messages, [])
    assert compacted[0] == messages[0]
    assert usage["compaction"]["model_calls"] == len(model.requests)
    assert messages[1].content.startswith("Original goal")
    assert manager.tokens(compacted, []) < manager.tokens(messages, [])
    assert any(
        isinstance(item, ToolMessage) and item.tool_call_id == "c1"
        for item in compacted
    )
    seen = []

    async def context(items):
        seen.append("context")
        return items

    async def before(name, args):
        seen.append("before")
        return AgentToolResult(
            content="Blocked by extension", summary="Blocked", is_error=True
        )

    runtime = ExtensionRuntime(
        [AgentExtension("policy", "1", context=context, before_tool=before)]
    )
    assert await runtime.prepare_context(messages) == messages
    assert (await runtime.before_tool("echo", {})).is_error
    assert seen == ["context", "before"]

    async def after(name, args, result):
        seen.append("after")
        return AgentToolResult(content=f"Wrapped: {result.content}", summary="Wrapped")

    decorated = ExtensionRuntime([AgentExtension("decorate", "1", after_tool=after)])
    wrapped = await decorated.after_tool(
        "echo", {}, AgentToolResult(content="Original", summary="Original")
    )
    assert wrapped.content == "Wrapped: Original" and seen[-1] == "after"
    oversized = [SystemMessage(content="Rules"), HumanMessage(content="x" * 8000)]
    try:
        await manager.prepare(oversized, [])
    except ValueError:
        pass
    else:
        raise AssertionError("Oversized current interaction was silently discarded")
    assert oversized[1].content == "x" * 8000
    try:
        ExtensionRuntime([AgentExtension("same", "1"), AgentExtension("same", "2")])
    except ValueError:
        pass
    else:
        raise AssertionError("Duplicate extension registration was accepted")


async def assert_durable_input_finalization():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        factory = async_sessionmaker(engine, expire_on_commit=False)
        async with factory() as db:
            db.add(
                AgentRunState(
                    run_id="run1",
                    workspace_id="ws1",
                    agent_id="agent1",
                    access_source="console",
                    consumer_id="owner",
                    conversation_id="conversation1",
                    worker_generation="legacy",
                    status="running",
                    worker_task_id="worker",
                )
            )
            await db.commit()
            first = await enqueue_session_input(
                db, "ws1", "run1", "input1", "Summarize"
            )
            await db.commit()
            duplicate = await enqueue_session_input(
                db, "ws1", "run1", "input1", "Summarize"
            )
            assert duplicate.id == first.id
            try:
                await enqueue_session_input(db, "ws1", "run1", "input1", "Different")
            except ValueError:
                pass
            else:
                raise AssertionError("Idempotency conflict was accepted")
            assert len(await pending_session_inputs(db, "run1", [])) == 1
            finalized = await finalize_agent_run(
                db,
                "run1",
                "worker",
                status="succeeded",
                result="Done",
                events=[],
                last_error=None,
                finished_at=utc_now(),
                session_input_ids=[],
            )
            assert not finalized
            finalized = await finalize_agent_run(
                db,
                "run1",
                "worker",
                status="succeeded",
                result="Done",
                events=[],
                last_error=None,
                finished_at=utc_now(),
                session_input_ids=[first.id],
            )
            assert finalized
            await db.commit()
            try:
                await enqueue_session_input(db, "ws1", "run1", "late", "Late")
            except ValueError:
                pass
            else:
                raise AssertionError("Input accepted after finalization")
            assert (
                await enqueue_session_input(db, "ws1", "run1", "input1", "Summarize")
            ).id == first.id
    finally:
        await engine.dispose()


async def assert_durable_session_memory(run_id):
    async with get_session_factory()() as db:
        current = await agent_repository.get_agent_run_by_id(db, run_id)
        _, history = await agent_repository.list_conversation_memory_runs(
            db,
            AgentRun(
                id="future",
                workspace_id=current.workspace_id,
                agent_id=current.agent_id,
                access_source=current.access_source,
                consumer_id=current.consumer_id,
                execution_user_id=current.execution_user_id,
                conversation_id=current.conversation_id,
                created_at=utc_now(),
            ),
            limit=7,
        )
        assert history and [item["content"] for item in _run_messages(history[-1])] == [
            f"Historical source run_id: {history[-1].id}\nStart",
            "Completed.",
            "Use Chinese",
            "Then summarize",
            "Completed.",
        ]


def assert_session_input_api_isolation():
    with (
        test_client() as client,
        agent_model_server() as model_base_url,
        patch(
            "app.application.agents.runs.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.access.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ) as dispatch,
        patch(
            "app.application.agents.access.service.enforce_external_agent_rate_limit",
            new=AsyncMock(),
        ),
    ):
        token, workspace_id = activate_admin(client)
        owner = auth_headers(token)
        other_id, other_token = create_active_user(client, token, "harness-other")
        other = auth_headers(other_token)
        membership = client.post(
            f"/api/v1/workspaces/{workspace_id}/members",
            headers=owner,
            json={"user_id": other_id, "role": "admin"},
        )
        assert membership.status_code == 201, membership.text
        model = client.post(
            f"/api/v1/workspaces/{workspace_id}/models",
            headers=owner,
            json=model_payload(model_base_url),
        )
        assert model.status_code == 201, model.text
        agent = client.post(
            agents_url(workspace_id),
            headers=owner,
            json={
                "name": "Harness",
                "instructions": "Answer directly.",
                "model_id": model.json()["id"],
            },
        )
        assert agent.status_code == 201, agent.text
        agent_id = agent.json()["id"]
        management = agents_url(workspace_id, f"/{agent_id}")
        granted = client.put(
            f"{management}/permissions/{other_id}",
            headers=owner,
            json={"permission": "view"},
        )
        assert granted.status_code == 200, granted.text
        published = client.patch(management, headers=owner, json={"published": True})
        assert published.status_code == 200, published.text
        keys = [
            client.post(
                f"{management}/api-credentials", headers=owner, json={"name": name}
            )
            for name in ("A", "B")
        ]
        assert all(key.status_code == 201 for key in keys)
        api_owner, api_other = [auth_headers(key.json()["token"]) for key in keys]

        async def check_implicit_shell(run_id):
            async with get_session_factory()() as db:
                run = await agent_repository.get_agent_run_by_id(db, run_id)
                assert run is not None
                assert sorted(item["function_name"] for item in run.tool_snapshots) == [
                    "bash", "skill_creator",
                ]
                if run.access_source == "api":
                    assert "interactive_tools" not in run.application_snapshot
                else:
                    assert run.application_snapshot["interactive_tools"]["ask_user"]

        origins = [
            (management, owner, other),
            (f"/api/v1/public/agents/{agent_id}", owner, other),
        ]
        payload = {
            "input_id": "input1",
            "mode": "follow_up",
            "content": "Use Chinese",
        }
        for base, headers, stranger in origins:
            created = client.post(
                f"{base}/runs", headers=headers, json={"goal": "Start"}
            )
            assert created.status_code == 201, created.text
            run_id = created.json()["id"]

            asyncio.run(check_implicit_shell(run_id))
            url = f"{base}/runs/{run_id}/inputs"
            denied = client.post(url, headers=stranger, json=payload)
            assert denied.status_code == 404, denied.text
            assert client.post(url, json=payload).status_code == 401
            accepted = client.post(url, headers=headers, json=payload)
            assert accepted.status_code == 202, accepted.text
            unsupported = client.post(
                url,
                headers=headers,
                json={**payload, "input_id": "unsupported", "mode": "immediate"},
            )
            assert unsupported.status_code == 422, unsupported.text
            repeated = client.post(url, headers=headers, json=payload)
            assert repeated.status_code == 202 and repeated.json() == accepted.json()
            conflict = client.post(
                url, headers=headers, json={**payload, "content": "Different"}
            )
            assert conflict.status_code == 409, conflict.text
            blank = client.post(
                url,
                headers=headers,
                json={**payload, "input_id": "blank", "content": " "},
            )
            assert blank.status_code == 422, blank.text
            current = client.get(f"{base}/runs/{run_id}", headers=headers)
            assert current.status_code == 200, current.text
            assert current.json()["session_inputs"] == [accepted.json()]
            # A public principal cannot inject input through the console route.
            if base != management:
                denied_console = client.post(
                    f"{management}/runs/{run_id}/inputs", headers=owner, json=payload
                )
                assert denied_console.status_code == 404, denied_console.text
            follow_up = client.post(
                url,
                headers=headers,
                json={
                    "input_id": "follow",
                    "mode": "follow_up",
                    "content": "Then summarize",
                },
            )
            assert follow_up.status_code == 202, follow_up.text
            AgentModelHandler.calls = []
            outcome = asyncio.run(
                run_durable_agent_run(
                    run_id, test_settings(), worker_task_id=f"harness-{run_id}"
                )
            )
            assert outcome == "finished"
            finished = client.get(f"{base}/runs/{run_id}", headers=headers)
            assert finished.status_code == 200, finished.text
            assert finished.json()["status"] == "succeeded", finished.text
            assert all(
                item["status"] == "applied"
                for item in finished.json()["session_inputs"]
            )
            assert (
                finished.json()["session_inputs"][0]["previous_answer"] == "Completed."
            )
            assert finished.json()["session_inputs"][0]["previous_answer_turn"] == 1
            assert len(AgentModelHandler.calls) == 3
            suggestion_call = AgentModelHandler.calls[-1]
            source = json.loads(suggestion_call["messages"][-1]["content"])
            assert source == {"question": "Then summarize", "answer": "Completed."}
            assert not suggestion_call.get("tools")
            assert len(finished.json()["suggested_questions"]) == 3
            assert "Use Chinese" not in str(AgentModelHandler.calls[0])
            assert "Then summarize" not in str(AgentModelHandler.calls[0])
            assert "Use Chinese" in str(AgentModelHandler.calls[1])
            assert "Then summarize" in str(AgentModelHandler.calls[1])
            asyncio.run(assert_durable_session_memory(run_id))
            late = client.post(
                url, headers=headers, json={**payload, "input_id": "late"}
            )
            assert late.status_code == 409, late.text
            # An idempotent retry remains safe after the Run becomes terminal.
            applied_retry = client.post(url, headers=headers, json=payload)
            assert (
                applied_retry.status_code == 202
                and applied_retry.json()["status"] == "applied"
            )

        # Machine callers can continue a finished response, never append to an
        # active Run through a console/member route or the retired input route.
        request = {"model": agent_id, "input": "Start", "background": True}
        queued = client.post("/v1/responses", headers=api_owner, json=request)
        assert queued.status_code == 200 and queued.json()["status"] == "queued"
        assert dispatch.await_args is not None
        api_run_id = dispatch.await_args.args[0]
        asyncio.run(check_implicit_shell(api_run_id))
        for base, headers in (
            (management, owner),
            (f"/api/v1/public/agents/{agent_id}", owner),
            (f"/api/v1/agent-api/{agent_id}", api_owner),
        ):
            denied = client.post(
                f"{base}/runs/{api_run_id}/inputs", headers=headers, json=payload
            )
            assert denied.status_code == 404, denied.text
        followup = {
            **request,
            "previous_response_id": queued.json()["id"],
            "input": "Then summarize",
        }
        for headers, expected in ((api_other, 404), (api_owner, 409)):
            denied = client.post("/v1/responses", headers=headers, json=followup)
            assert denied.status_code == expected, denied.text
        AgentModelHandler.calls = []
        assert (
            asyncio.run(
                run_durable_agent_run(
                    api_run_id, test_settings(), worker_task_id=f"harness-{api_run_id}"
                )
            )
            == "finished"
        )
        result = client.get(f"/v1/responses/{queued.json()['id']}", headers=api_owner)
        assert result.status_code == 200 and result.json()["status"] == "completed"
        assert "suggested_questions" not in result.json()
        assert len(AgentModelHandler.calls) == 1
        assert "Then summarize" not in str(AgentModelHandler.calls[0])


async def assert_compaction_survives_model_wait():
    from app.domain.agents.runtime.context import MEMORY_FIELDS

    summaries = []
    checkpoints = []
    messages = [
        {"role": "user", "content": "A" * 5700},
        {"role": "assistant", "content": "B" * 1100},
        {"role": "user", "content": "C" * 2650},
    ]

    async def save(state, _phase):
        checkpoints.append(json.loads(json.dumps(state)))

    class Model(ScriptedModel):
        async def ainvoke(self, messages):
            if "Extract durable memory" in str(messages[0].content):
                summaries.append(messages)
                memory = {key: [] for key in MEMORY_FIELDS}
                memory["goals"] = ["Finish the report"]
                return answer_message(json.dumps(memory), tokens=60)
            if not self.responses:
                raise ModelAdmissionBusy("model_rate_limit", 60)
            assert "Finish the report" in str(messages)
            return await super().ainvoke(messages)

    for attempt in range(3):
        model = Model([answer_message("Done", tokens=10)] if attempt == 2 else [])
        registry = CapabilityRegistry(ExtensionRuntime([]), [])
        try:
            result = await run_agent(
                model, messages, [], on_checkpoint=save,
                checkpoint=checkpoints[-1] if checkpoints else None,
                session=AgentSession(registry, AgentContextManager(model, 16384)),
            )
        except ModelAdmissionBusy:
            assert attempt < 2 and checkpoints[-1]["turn"] == 0
        else:
            assert attempt == 2 and result.content == "Done"
            assert result.model_usage["total_tokens"] == 70
            assert result.model_usage["compaction"]["model_calls"] == 1
    assert len(summaries) == 1


async def assert_compaction_checkpoint_resume_and_result_readback():
    from app.domain.agents.runtime import deserialize_agent_state
    from app.domain.agents.runtime.context import MEMORY_FIELDS

    full_payload = ("ROW_DATA_" * 350) + "EXACT_TAIL_TOKEN_987"
    assert len(full_payload) > 3000
    preview_payload = {
        "stdout": full_payload[:2000],
        "stderr": "",
        "exit_code": 0,
        "truncated": True,
        "full_result_available": True,
        "result_id": "res-full-1",
        "total_characters": len(full_payload),
        "artifacts": [
            {
                "artifact_id": "art-doc-1",
                "filename": "report.md",
                "relative_path": "report.md",
                "content_hash": "hash-abc",
                "previous_artifact_id": None,
                "download_url": "/download/art-doc-1",
            }
        ],
    }

    async def large_tool(_raw: str) -> AgentToolResult:
        return AgentToolResult(
            content=json.dumps(preview_payload, ensure_ascii=False),
            summary="Large result produced.",
            output=preview_payload,
        )

    async def read_result(result_id: str, offset: int, limit: int) -> AgentToolResult:
        assert result_id == "res-full-1"
        chunk = full_payload[offset : offset + limit]
        page = {
            "result_id": result_id,
            "offset": offset,
            "next_offset": offset + len(chunk) if offset + len(chunk) < len(full_payload) else None,
            "total_characters": len(full_payload),
            "content": chunk,
        }
        return AgentToolResult(
            content=json.dumps(page, ensure_ascii=False),
            summary="Stored Tool result read.",
            output=page,
        )

    tool = create_agent_tool(
        name="large_tool",
        description="Produce large output",
        parameters={"type": "object", "properties": {}, "additionalProperties": False},
        execute=large_tool,
        kind="builtin",
    )
    registry = CapabilityRegistry(
        ExtensionRuntime([AgentExtension("large", "1", (tool,))]),
        [],
        result_reader=read_result,
    )

    class CompactionAwareModel:
        def __init__(self, responses: list[AIMessage]) -> None:
            self.responses = list(responses)
            self.requests: list[list] = []
            self.compaction_requests: list[list] = []

        def bind_tools(self, *_args, **_kwargs):
            return self

        async def ainvoke(self, messages):
            if messages and "Extract durable memory" in str(messages[0].content):
                self.compaction_requests.append(list(messages))
                return AIMessage(
                    content=json.dumps(
                        {
                            **{key: [] for key in MEMORY_FIELDS},
                            "goals": ["Verify exact tail"],
                            "files": ["report.md"],
                            "important_results": ["result_id: res-full-1"],
                        }
                    ),
                    usage_metadata={"input_tokens": 20, "output_tokens": 10, "total_tokens": 30},
                )
            self.requests.append(list(messages))
            return self.responses.pop(0)

    deadline = datetime.now(UTC) + timedelta(seconds=600)
    checkpoints: list[dict] = []

    async def save_checkpoint(state, _phase):
        checkpoints.append(json.loads(json.dumps(state)))

    model = CompactionAwareModel(
        [
            call("large_tool", {}, "call-large-1"),
            answer_message("Initial draft complete. " + "d" * 4000),
        ]
    )
    manager = AgentContextManager(model, 16384)
    first_result = await run_agent(
        model,
        [{"role": "user", "content": "Run large_tool and draft report. " + "q" * 1200}],
        [],
        session=AgentSession(registry, manager),
        on_checkpoint=save_checkpoint,
        max_turns=8,
        max_tool_calls=8,
        execution_deadline_at=deadline,
    )
    assert first_result.content.startswith("Initial draft complete.")
    assert "res-full-1" in first_result.harness["exact_references"]["results"]
    assert "art-doc-1" in first_result.harness["exact_references"]["artifacts"]

    follow_ups = [
        {"id": 1, "input_id": "verify-tail", "mode": "follow_up", "content": "Check exact tail of res-full-1. " + "f" * 1200}
    ]

    async def input_source(consumed):
        return [item for item in follow_ups if item["id"] not in consumed]

    resumed_model = CompactionAwareModel(
        [
            call(
                "read_tool_result",
                {"result_id": "res-full-1", "offset": len(full_payload) - 100, "limit": 200},
                "call-read-tail",
            ),
            answer_message("Verified: EXACT_TAIL_TOKEN_987"),
        ]
    )
    resumed_registry = CapabilityRegistry(
        ExtensionRuntime([AgentExtension("large", "1", (tool,))]),
        [],
        result_reader=read_result,
    )
    resumed_session = AgentSession(
        resumed_registry,
        AgentContextManager(resumed_model, 16384),
        input_source=input_source,
    )
    resumed = await run_agent(
        resumed_model,
        [{"role": "user", "content": "Ignored on resume"}],
        [],
        checkpoint=checkpoints[-1],
        session=resumed_session,
        max_turns=8,
        max_tool_calls=8,
        execution_deadline_at=deadline,
    )
    assert resumed.content == "Verified: EXACT_TAIL_TOKEN_987"
    assert resumed.harness["compaction_count"] >= 1
    assert "res-full-1" in resumed.harness["exact_references"]["results"]
    assert "art-doc-1" in resumed.harness["exact_references"]["artifacts"]
    assert "3/8" in resumed_model.requests[0][-1].content
    assert "1/8" in resumed_model.requests[0][-1].content
    assert "4/8" in resumed_model.requests[1][-1].content
    assert "2/8" in resumed_model.requests[1][-1].content
    assert "EXACT_TAIL_TOKEN_987" in str(resumed_model.requests[1])
    assert "Execution deadline" in resumed_model.requests[0][-1].content
    restored_state = deserialize_agent_state(checkpoints[-1])
    assert restored_state["turn"] == 2
    assert restored_state["tool_call_count"] == 1


def main():
    from tests.agents.runtime_protocol import assert_runtime_protocol

    assert_runtime_protocol()
    from tests.agents.mcp_approval import assert_mcp_conversation_approval

    assert_mcp_conversation_approval()
    from tests.agents.mcp_calls import assert_mcp_calls

    assert_mcp_calls()
    from tests.agents.result_recovery import (
        assert_retained_mcp_results,
        assert_tool_result_migration,
    )

    asyncio.run(assert_retained_mcp_results())
    asyncio.run(assert_tool_result_migration())
    asyncio.run(assert_capabilities_and_lazy_skills())
    from tests.agents.harness_efficiency import assert_efficiency_feedback

    asyncio.run(assert_efficiency_feedback())
    asyncio.run(assert_skill_file_reads_and_revocation())
    asyncio.run(assert_loading_script_skill_activates_authorized_runner())
    asyncio.run(assert_core_tools_are_always_active())
    assert_implicit_web_search()
    assert_implicit_shell_agent_run()
    asyncio.run(assert_shell_follow_up_budget())
    asyncio.run(assert_follow_up_queue())
    asyncio.run(assert_context_compaction_and_hooks())
    asyncio.run(assert_compaction_survives_model_wait())
    asyncio.run(assert_compaction_checkpoint_resume_and_result_readback())
    asyncio.run(assert_durable_input_finalization())
    assert_session_input_api_isolation()
    from tests.agents.interactive import assert_interactive_tools

    assert_interactive_tools()
    from tests.agents.subagents import assert_subagents

    assert_subagents()
    print("AGENT_HARNESS_OK")


if __name__ == "__main__":
    main()
