"""Three-state sandbox isolation, frozen-run preservation, and non-execution isolation checks."""

from __future__ import annotations

import asyncio
import base64
import json
from contextlib import ExitStack, asynccontextmanager
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx
import tests.support  # noqa: F401
from langchain_core.messages import AIMessage, AIMessageChunk
from sqlalchemy import update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import StaticPool
from tests.support import settings as base_settings

from app.adapters.execution import opensandbox as opensandbox_adapter
from app.application.agents.runs import executor as agent_executor
from app.application.agents.runs import service as agent_runs
from app.application.runs import leases as run_leases
from app.application.tools.runtime import service as tool_runtime
from app.application.tools.runtime.adapters.builtin import BuiltinToolAdapter
from app.application.workflows.nodes import capabilities as workflow_capabilities
from app.application.workflows.nodes import executor as workflow_nodes
from app.application.workflows.nodes.executor import WorkflowNodeScope
from app.application.workflows.runs import service as workflow_runs
from app.application.workflows.tools.runtime import WorkflowToolRuntime
from app.domain.agent_skills.contracts import agent_skill_definition_hash
from app.domain.agents.models import AgentRunState
from app.domain.applications.definitions import default_workflow_graph
from app.domain.artifacts import models as _artifact_models  # noqa: F401
from app.domain.execution import models as _execution_models  # noqa: F401
from app.domain.governance import models as _governance_models  # noqa: F401
from app.domain.models.registered import RegisteredModel
from app.domain.projects import models as _project_models  # noqa: F401
from app.domain.tools.catalog.service import (
    build_artifact_tool,
    build_shell_tool,
    build_skill_dependency_installer_tool,
    build_skill_script_tool,
    ensure_workspace_system_catalog,
    reconcile_mcp_discovery,
)
from app.domain.tools.runtime import build_tool_snapshot, tool_snapshot_from_payload
from app.domain.workflows import models as _workflow_models  # noqa: F401
from app.domain.workflows.definitions.service import save_definition
from app.domain.workflows.runtime.engine import NodeExecutionContext
from app.entities.agent_skills import AgentSkill, AgentSkillBinding, AgentSkillVersion
from app.entities.agents import Agent
from app.entities.defaults import utc_now
from app.entities.governance.models import SandboxNetworkSettings
from app.entities.identity.user import User
from app.entities.tools import ApplicationToolBinding, McpServer, ToolSource
from app.entities.workflows import WorkflowDefinition
from app.entities.workspaces.models import Workspace, WorkspaceMembership
from app.infra.config.execution_hosts import SandboxHost
from app.infra.db import session as db_session
from app.infra.db.base import Base
from app.infra.db.repositories.agent_skills import repository as skill_repository
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.governance import network as network_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.models import registry as model_repository
from app.infra.db.repositories.tools import mcp as mcp_repository
from app.infra.db.repositories.tools import repository as tool_repository
from app.infra.db.repositories.workflows import repository as workflow_repository
from app.infra.db.repositories.workspaces import repository as workspace_repository
from app.infra.execution.profile import execution_profile
from app.ports.mcp import McpCallResult
from app.ports.tools import ToolInvocationContext
from app.schemas.agent_skills.contracts import AgentSkillDefinition
from app.schemas.workflows.contracts import WorkflowGraph, WorkflowRunCreateRequest
from app.tasks.maintenance import jobs as maintenance_jobs


class _ScriptedModel:
    def __init__(self, responses: list[AIMessage]) -> None:
        self._responses = list(responses)
        self.requests: list[list[object]] = []
        self.bound_tool_names: list[list[str]] = []

    def bind_tools(self, tools, **kwargs):
        self.bound_tool_names.append([getattr(tool, "name", str(tool)) for tool in tools])
        return self

    async def ainvoke(self, messages, config=None, **kwargs):
        self.requests.append(list(messages))
        return self._responses.pop(0)

    async def astream(self, messages, **kwargs):
        self.requests.append(list(messages))
        msg = self._responses.pop(0)
        tool_call_chunks = [
            {
                "index": idx,
                "id": tc["id"],
                "name": tc["name"],
                "args": json.dumps(tc.get("args") or {}),
            }
            for idx, tc in enumerate(getattr(msg, "tool_calls", []) or [])
        ]
        yield AIMessageChunk(
            content=msg.content,
            tool_call_chunks=tool_call_chunks,
            additional_kwargs=getattr(msg, "additional_kwargs", {}) or {},
            response_metadata=getattr(msg, "response_metadata", {}) or {},
        )


@asynccontextmanager
async def _isolated_db():
    engine = create_async_engine(
        "sqlite+aiosqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    factory = async_sessionmaker(engine, autoflush=False, expire_on_commit=False)
    previous_engine = db_session._engine
    previous_factory = db_session._session_factory
    db_session._engine = engine
    db_session._session_factory = factory
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        yield factory
    finally:
        db_session._engine = previous_engine
        db_session._session_factory = previous_factory
        await engine.dispose()


def _disabled_settings():
    return replace(
        base_settings(),
        opensandbox_url="",
        opensandbox_api_key="",
        opensandbox_hosts=(),
    )


def _enabled_settings():
    return replace(
        base_settings(),
        opensandbox_url="http://127.0.0.1:8088",
        opensandbox_api_key="test-opensandbox-key",
        opensandbox_image="nexaflow/execution:local",
    )


def _fleet_settings():
    return replace(
        base_settings(),
        opensandbox_url="",
        opensandbox_api_key="",
        opensandbox_image="nexaflow/execution:local",
        opensandbox_hosts=(
            SandboxHost(
                id="east",
                url="https://sandbox-east.internal.example",
                api_key="east-key",
                max_sandboxes=2,
            ),
        ),
    )


async def _seed_fixtures(factory):
    async with factory() as db:
        owner = await user_repository.save_user(
            db,
            User(
                username="sandbox-tester",
                email="sandbox@example.test",
                name="Sandbox Tester",
                password_hash="unused",
            ),
        )
        workspace = await workspace_repository.save_workspace(
            db, Workspace(name="Optional Sandbox Workspace")
        )
        await workspace_repository.save_workspace_membership(
            db,
            WorkspaceMembership(
                workspace_id=workspace.id, user_id=owner.id, role="admin"
            ),
        )
        await ensure_workspace_system_catalog(db, workspace.id)
        model = RegisteredModel(
            workspace_id=workspace.id,
            name="Mock Chat",
            provider="openai",
            provider_type="openai_compatible",
            model_name="gpt-4o-mini",
            model_type="LLM",
            api_base="https://llm.example.test/v1",
            api_key_ciphertext="cipher",
            visibility="workspace",
            created_by_user_id=owner.id,
        )
        db.add(model)
        await db.flush()

        skill = await skill_repository.save_agent_skill(
            db,
            AgentSkill(
                workspace_id=workspace.id,
                name="Doc And Script Skill",
                description="Guidance plus optional script",
                created_by_user_id=owner.id,
            ),
        )
        skill_files = {
            "SKILL.md": base64.b64encode(
                b'---\nname: "doc-and-script"\ndescription: "Guide"\n---\nFollow these steps.\n'
            ).decode(),
            "references/notes.md": base64.b64encode(b"Reference content").decode(),
            "scripts/calc.py": base64.b64encode(b"print('from-script')").decode(),
        }
        definition = AgentSkillDefinition(
            instructions="Follow these steps carefully.",
            files=skill_files,
            execution_timeout_seconds=15,
        )
        definition_payload = definition.model_dump(mode="json")
        skill_version = await skill_repository.create_agent_skill_version(
            db,
            AgentSkillVersion(
                workspace_id=workspace.id,
                skill_id=skill.id,
                version_number=1,
                schema_version=2,
                name=skill.name,
                description=skill.description,
                definition_snapshot=definition_payload,
                definition_hash=agent_skill_definition_hash(
                    skill.name, skill.description, definition_payload
                ),
                published_by_user_id=owner.id,
            ),
        )
        skill.current_published_version_id = skill_version.id
        await skill_repository.save_agent_skill(db, skill)

        agent = await agent_repository.create_agent(
            db,
            Agent(
                workspace_id=workspace.id,
                name="Sandbox Toggle Agent",
                model_id=model.id,
                instructions="Assist the user.",
                created_by_user_id=owner.id,
            ),
        )
        await skill_repository.replace_agent_skill_bindings(
            db,
            workspace.id,
            agent.id,
            [
                AgentSkillBinding(
                    workspace_id=workspace.id,
                    agent_id=agent.id,
                    skill_id=skill.id,
                    skill_version_id=skill_version.id,
                    bound_by_user_id=owner.id,
                )
            ],
        )

        mcp_server = await mcp_repository.create_mcp_server(
            db,
            McpServer(
                workspace_id=workspace.id,
                name="Remote HTTP MCP",
                transport="streamable_http",
                url="https://mcp.example.test/mcp",
                created_by_user_id=owner.id,
            ),
        )
        mcp_source = await tool_repository.save_tool_source(
            db,
            ToolSource(
                workspace_id=workspace.id,
                kind="mcp",
                name="Remote HTTP MCP",
                mcp_server_id=mcp_server.id,
                created_by_user_id=owner.id,
            ),
        )
        await reconcile_mcp_discovery(
            db,
            mcp_server,
            mcp_source,
            [
                {
                    "name": "remote_ping",
                    "description": "Ping remote HTTP MCP",
                    "inputSchema": {
                        "type": "object",
                        "properties": {},
                        "additionalProperties": False,
                    },
                }
            ],
        )
        mcp_tools = await tool_repository.list_tools_by_source(
            db, workspace.id, mcp_source.id
        )
        assert len(mcp_tools) == 1
        remote_ping_tool = mcp_tools[0]
        assert remote_ping_tool.current_version_id is not None
        remote_ping_policy = await tool_repository.get_tool_policy(
            db, workspace.id, remote_ping_tool.id
        )
        assert remote_ping_policy is not None
        remote_ping_policy.approval = "auto"
        remote_ping_policy.effect = "external_read"
        remote_ping_policy.allowed_access_sources = ["console", "public"]
        await tool_repository.save_tool_policy(db, remote_ping_policy)

        mcp_agent = await agent_repository.create_agent(
            db,
            Agent(
                workspace_id=workspace.id,
                name="Remote MCP Agent",
                model_id=model.id,
                instructions="Use remote MCP.",
                created_by_user_id=owner.id,
            ),
        )
        await tool_repository.replace_application_tool_bindings(
            db,
            workspace.id,
            mcp_agent.id,
            [
                ApplicationToolBinding(
                    workspace_id=workspace.id,
                    application_id=mcp_agent.id,
                    tool_id=remote_ping_tool.id,
                    tool_version_id=remote_ping_tool.current_version_id,
                    bound_by_user_id=owner.id,
                )
            ],
        )

        workflow_app = await agent_repository.create_agent(
            db,
            Agent(
                workspace_id=workspace.id,
                app_type="workflow",
                name="Sandbox Toggle Workflow",
                model_id=model.id,
                instructions="Assist workflow.",
                created_by_user_id=owner.id,
            ),
        )
        initial_graph = default_workflow_graph()
        workflow_def = await workflow_repository.create_definition(
            db,
            WorkflowDefinition(
                workspace_id=workspace.id,
                agent_id=workflow_app.id,
                graph=initial_graph.model_dump(by_alias=True, mode="json"),
                updated_by_user_id=owner.id,
            ),
        )
        model_entity = await model_repository.get_registered_model_by_id(db, model.id)
        assert model_entity is not None
        await db.commit()
        return SimpleNamespace(
            owner=owner,
            workspace=workspace,
            model=model_entity,
            agent=agent,
            mcp_agent=mcp_agent,
            workflow_app=workflow_app,
            skill=skill,
            skill_version=skill_version,
            mcp_server=mcp_server,
            mcp_source=mcp_source,
            remote_ping_tool=remote_ping_tool,
            workflow_def=workflow_def,
        )


async def _execute_mocked_agent_run(
    factory,
    run_id: str,
    runtime_settings,
    *,
    responses: list[AIMessage],
):
    scripted_model = _ScriptedModel(responses)
    with ExitStack() as stack:
        stack.enter_context(
            patch.object(agent_executor, "get_session_factory", return_value=factory)
        )
        stack.enter_context(
            patch.object(run_leases, "get_session_factory", return_value=factory)
        )
        stack.enter_context(
            patch(
                "app.application.agents.tools.runtime.get_session_factory",
                return_value=factory,
            )
        )
        stack.enter_context(
            patch.object(tool_runtime, "get_session_factory", return_value=factory)
        )
        stack.enter_context(
            patch(
                "app.application.agent_skills.execution.get_session_factory",
                return_value=factory,
            )
        )
        stack.enter_context(
            patch.object(
                agent_executor,
                "build_chat_model",
                return_value=scripted_model,
            )
        )
        stack.enter_context(
            patch.object(
                agent_executor,
                "prepare_conversation_memory",
                AsyncMock(
                    return_value=agent_executor.PreparedConversationMemory(
                        messages=[],
                        model_usage=agent_executor.empty_usage(),
                    )
                ),
            )
        )
        stack.enter_context(
            patch.object(
                agent_executor,
                "memory_context",
                AsyncMock(return_value=""),
            )
        )
        stack.enter_context(
            patch.object(
                agent_executor,
                "queue_memory_job",
                AsyncMock(),
            )
        )
        stack.enter_context(
            patch.object(
                agent_executor,
                "generate_suggested_questions",
                AsyncMock(return_value=([], agent_executor.empty_usage())),
            )
        )
        status = await agent_executor._run_durable_agent_run(
            run_id,
            runtime_settings,
            "worker-test",
            generation="unified",
        )
    async with factory() as db:
        finished = await agent_repository.get_agent_run_by_id(
            db, run_id, include_events=True
        )
    return status, finished, scripted_model


async def run_checks() -> None:
    disabled = _disabled_settings()
    enabled = _enabled_settings()
    fleet = _fleet_settings()

    async with _isolated_db() as factory:
        fx = await _seed_fixtures(factory)

        # 1. Disabled mode: new Agent Run omits bash/script/installer, uses standard
        # budgets, omits execution_profile, and strips bash instructions from prompt.
        with patch.object(agent_runs, "get_session_factory", return_value=factory):
            async with factory() as db:
                disabled_run, _ = await agent_runs.prepare_agent_run(
                    db,
                    fx.workspace.id,
                    fx.agent.id,
                    "Summarize skill instructions",
                    fx.owner,
                    "admin",
                    settings=disabled,
                )
                assert [t["function_name"] for t in disabled_run.tool_snapshots] == []
                assert (
                    disabled_run.max_runtime_seconds,
                    disabled_run.max_turns,
                    disabled_run.max_tool_calls,
                ) == (300.0, 8, 12)
                assert disabled_run.application_snapshot["interactive_tools"] == {
                    "ask_user": True,
                    "subagents": 1,
                    "automations": 2,
                }
                assert "execution_profile" not in disabled_run.application_snapshot
                assert "sandbox_requirements" not in disabled_run.application_snapshot
                messages = agent_runs.execution_messages(disabled_run)
                assert "use bash to create and export" not in messages[0]["content"]
                assert "nexaflow-env" not in messages[0]["content"]
                assert "Execution discipline:" not in messages[0]["content"]

            # Guidance skill (load_skill + read_skill_file) and ordinary chat succeed
            # without touching OpenSandbox when disabled.
            with patch.object(
                opensandbox_adapter.Sandbox,
                "create",
                AsyncMock(side_effect=AssertionError("Sandbox touched in disabled mode")),
            ):
                status, finished, _ = await _execute_mocked_agent_run(
                    factory,
                    disabled_run.id,
                    disabled,
                    responses=[
                        AIMessage(
                            content="",
                            tool_calls=[
                                {
                                    "name": "load_skill",
                                    "id": "call-load",
                                    "args": {"version_id": fx.skill_version.id},
                                }
                            ],
                            response_metadata={"finish_reason": "tool_calls"},
                        ),
                        AIMessage(
                            content="",
                            tool_calls=[
                                {
                                    "name": "read_skill_file",
                                    "id": "call-read",
                                    "args": {
                                        "version_id": fx.skill_version.id,
                                        "path": "references/notes.md",
                                    },
                                }
                            ],
                            response_metadata={"finish_reason": "tool_calls"},
                        ),
                        AIMessage(
                            content="Completed using skill guide.",
                            response_metadata={"finish_reason": "stop"},
                        ),
                    ],
                )
            assert status == agent_executor.RUN_FINISHED, (
                status,
                getattr(finished, "status", None),
                getattr(finished, "last_error", None),
            )
            assert finished is not None and finished.status == "succeeded"
            assert finished.result == "Completed using skill guide."

        # 2. Disabled mode: direct execution tools fail closed (confirmed, zero host execution).
        shell_tool, shell_ver, shell_pol = build_shell_tool(fx.workspace.id)
        script_tool, script_ver, script_pol = build_skill_script_tool(fx.workspace.id)
        inst_tool, inst_ver, inst_pol = build_skill_dependency_installer_tool(fx.workspace.id)
        art_tool, art_ver, art_pol = build_artifact_tool(fx.workspace.id)
        builtin_source = ToolSource(
            id=shell_tool.source_id,
            workspace_id=fx.workspace.id,
            kind="builtin",
            name="Built-in",
        )
        for tool_obj, ver_obj, pol_obj, args, code, needle in (
            (shell_tool, shell_ver, shell_pol, {"command": "echo hi"}, "shell_failed", "not configured"),
            (
                script_tool,
                script_ver,
                script_pol,
                {"version_id": fx.skill_version.id, "path": "scripts/calc.py", "inputs": {}},
                "skill_script_failed",
                "not configured",
            ),
            (
                inst_tool,
                inst_ver,
                inst_pol,
                {"version_id": fx.skill_version.id, "manager": "python", "packages": ["demo==1.0.0"]},
                "skill_dependency_install_failed",
                "not configured",
            ),
            (
                art_tool,
                art_ver,
                art_pol,
                {
                    "filename": "report.pdf",
                    "format": "pdf",
                    "content_mode": "python",
                    "content": "import pymupdf; doc=pymupdf.open(); doc.save(output_path)",
                },
                "artifact_failed",
                "unavailable",
            ),
        ):
            snap = build_tool_snapshot(tool_obj, builtin_source, ver_obj, pol_obj, fx.owner.id)
            ctx = ToolInvocationContext(
                workspace_id=fx.workspace.id,
                origin="agent",
                root_run_id=disabled_run.id,
                run_id=disabled_run.id,
                invocation_id=f"disabled:{code}",
                execution_user_id=fx.owner.id,
                access_source="console",
                deadline_at=utc_now() + timedelta(seconds=30),
                idempotency_key=f"disabled:{code}",
            )
            outcome = await BuiltinToolAdapter(disabled).invoke(snap, args, ctx)
            assert outcome.ok is False and outcome.outcome == "confirmed", outcome
            assert outcome.error_code == code, outcome
            assert needle in (outcome.error_message or "").lower(), outcome

        # 3. Workflow in disabled mode records execution_enabled=False and strips
        # implicit sandbox capabilities from LLM nodes while keeping skill guide tools.
        graph = WorkflowGraph.model_validate(
            {
                "nodes": [
                    {
                        "id": "start",
                        "type": "workflow",
                        "position": {"x": 80, "y": 180},
                        "data": {"type": "start", "title": "Start", "config": {}},
                    },
                    {
                        "id": "llm-1",
                        "type": "workflow",
                        "position": {"x": 320, "y": 180},
                        "data": {
                            "type": "llm",
                            "title": "LLM",
                            "config": {
                                "model_id": fx.model.id,
                                "prompt": "{{start.question}}",
                                "skills": [
                                    {"skill_id": fx.skill.id, "version_id": fx.skill_version.id}
                                ],
                                "tools": [],
                                "is_result": False,
                            },
                        },
                    },
                    {
                        "id": "end",
                        "type": "workflow",
                        "position": {"x": 560, "y": 180},
                        "data": {
                            "type": "end",
                            "title": "End",
                            "config": {"outputs": {"answer": "{{llm-1.text}}"}},
                        },
                    },
                ],
                "edges": [
                    {"id": "e1", "source": "start", "target": "llm-1"},
                    {"id": "e2", "source": "llm-1", "target": "end"},
                ],
            }
        )
        async with factory() as db:
            fx.workflow_def = await save_definition(
                db,
                fx.workflow_app,
                fx.workflow_def,
                graph,
                fx.workflow_def.revision,
                fx.owner,
                "admin",
            )
            wf_run, wf_detail = await workflow_runs.prepare_workflow_run(
                db,
                fx.workspace.id,
                fx.workflow_app.id,
                WorkflowRunCreateRequest(question="Workflow without sandbox"),
                fx.owner,
                "admin",
                disabled,
                persist=True,
            )
            assert wf_run.application_snapshot["execution_enabled"] is False
            assert "execution_profile" not in wf_run.application_snapshot

        llm_node = WorkflowGraph.model_validate(wf_detail.graph_snapshot).nodes[1]
        wf_tool_snapshots = [tool_snapshot_from_payload(item) for item in wf_run.tool_snapshots]
        wf_tool_runtime = WorkflowToolRuntime(
            wf_run,
            wf_detail,
            wf_tool_snapshots,
            "worker-wf",
            disabled,
            asyncio.Event(),
        )
        wf_model = _ScriptedModel(
            [
                AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "name": "load_skill",
                            "id": "wf-load",
                            "args": {"version_id": fx.skill_version.id},
                        }
                    ],
                    response_metadata={"finish_reason": "tool_calls"},
                ),
                AIMessage(
                    content="",
                    tool_calls=[
                        {
                            "name": "read_skill_file",
                            "id": "wf-read",
                            "args": {
                                "version_id": fx.skill_version.id,
                                "path": "references/notes.md",
                            },
                        }
                    ],
                    response_metadata={"finish_reason": "tool_calls"},
                ),
                AIMessage(
                    content="Workflow skill answered.",
                    response_metadata={"finish_reason": "stop"},
                ),
            ]
        )
        wf_scope = WorkflowNodeScope(
            run=wf_run,
            actor=fx.owner,
            workspace_role="admin",
            settings=disabled,
            models={fx.model.id: fx.model},
            knowledge_bases={},
            tool_runtime=wf_tool_runtime,
        )
        with (
            patch.object(workflow_nodes, "build_chat_model", return_value=wf_model),
            patch.object(workflow_capabilities, "get_session_factory", return_value=factory),
        ):
            node_result = await workflow_nodes.execute_workflow_node(
                wf_scope,
                llm_node,
                NodeExecutionContext(
                    workflow_inputs={"question": "Workflow without sandbox"},
                    node_outputs={"start": {"question": "Workflow without sandbox"}},
                    remaining_model_tokens=wf_detail.max_model_tokens,
                    globals={},
                ),
            )
        assert node_result.outputs["text"] == "Workflow skill answered."
        assert wf_model.bound_tool_names
        bound_names = set(wf_model.bound_tool_names[0])
        assert {"load_skill", "read_skill_file"} <= bound_names
        assert not {"bash", "run_skill_script", "install_skill_dependencies"}.intersection(bound_names)

        # 4. Enabled mode: new Run gets bash + script + installer, shell budgets,
        # and frozen execution_profile.
        async with factory() as db:
            enabled_run, _ = await agent_runs.prepare_agent_run(
                db,
                fx.workspace.id,
                fx.agent.id,
                "Run with sandbox enabled",
                fx.owner,
                "admin",
                settings=enabled,
            )
            names = {t["function_name"] for t in enabled_run.tool_snapshots}
            assert {"bash", "run_skill_script", "install_skill_dependencies"} <= names
            assert (
                enabled_run.max_runtime_seconds,
                enabled_run.max_turns,
                enabled_run.max_tool_calls,
            ) == (900.0, 36, 64)
            assert enabled_run.application_snapshot["interactive_tools"]["view_image"] is True
            assert enabled_run.application_snapshot["shell_turn_window"] == 24
            assert enabled_run.application_snapshot["execution_profile"] == execution_profile(
                enabled
            )
            enabled_messages = agent_runs.execution_messages(enabled_run)
            assert "use bash to create and export" in enabled_messages[0]["content"]
            assert "nexaflow-env" in enabled_messages[0]["content"]
            assert "network_bash" not in names
            interactive = replace(
                enabled, opensandbox_command_network="allowlist",
                opensandbox_command_domains=("docs.example.com",),
                opensandbox_egress_domains=("registry.npmjs.org",),
            )
            granted, _ = await agent_runs.prepare_agent_run(
                db, fx.workspace.id, fx.agent.id, "Use an approved package",
                fx.owner, "admin", settings=interactive, approval_mode="full_access",
            )
            assert granted.application_snapshot["execution_profile"] == execution_profile(interactive)
            assert granted.application_snapshot["sandbox_requirements"]["profiles"] == ["heavy"]
            from app.application.tools.runtime.service import queue_tool_invocation

            tools = {item["function_name"]: tool_snapshot_from_payload(item) for item in granted.tool_snapshots}
            for name, args in (
                ("network_bash", {"command": "echo ok", "domains": ["docs.example.com"]}),
                ("install_dependencies", {"manager": "node", "packages": ["is-number@7.0.0"]}),
            ):
                invocation = await queue_tool_invocation(
                    db, tools[name], args, ToolInvocationContext(
                        workspace_id=fx.workspace.id, origin="agent", root_run_id=granted.id,
                        run_id=granted.id, invocation_id=name, execution_user_id=fx.owner.id,
                        access_source="console", deadline_at=utc_now() + timedelta(seconds=60),
                        idempotency_key=name, approval_required=False,
                    ),
                )
                assert invocation.status == "awaiting_approval"

            policy = SandboxNetworkSettings(
                revision=1, updated_by_user_id=fx.owner.id,
                rules={
                    "docs.example.com": "allow",
                    "other.example.com": "ask",
                    "blocked.example.com": "deny",
                    "registry.npmjs.org": "allow",
                },
            )
            assert await network_repository.save(db, policy)
            context = ToolInvocationContext(
                workspace_id=fx.workspace.id, origin="agent", root_run_id=granted.id,
                run_id=granted.id, invocation_id="auto", execution_user_id=fx.owner.id,
                access_source="console", deadline_at=utc_now() + timedelta(seconds=60),
                idempotency_key="auto", approval_required=True,
            )
            command = {"command": "echo ok", "domains": ["docs.example.com"]}
            queued = await queue_tool_invocation(db, tools["network_bash"], command, context)
            assert queued.status == "queued" and not queued.policy_snapshot["approval_required"]
            for host in ("other.example.com", "unlisted.example.com"):
                mixed = await queue_tool_invocation(
                    db, tools["network_bash"], {**command, "domains": [*command["domains"], host]},
                    replace(context, idempotency_key=host, invocation_id=host),
                )
                assert mixed.status == "awaiting_approval"
            install = await queue_tool_invocation(
                db, tools["install_dependencies"], {"manager": "node", "packages": ["is-number@7.0.0"]},
                replace(context, idempotency_key="npm", invocation_id="npm", approval_required=False),
            )
            assert install.status == "awaiting_approval"
            try:
                await queue_tool_invocation(
                    db, tools["network_bash"], {**command, "domains": ["blocked.example.com"]},
                    replace(context, idempotency_key="denied", invocation_id="denied"),
                )
            except ValueError as exc:
                assert "denied" in str(exc)
            else:
                raise AssertionError("Denied command was queued")

        # 5. Enabled-but-unreachable control plane: non-execution Run (remote HTTP MCP)
        # completes via real UnifiedAgentToolRuntime + ToolInvocation ledger without touching OpenSandbox;
        # execution tool fails closed promptly; maintenance reclaim_sessions does not crash.
        async with factory() as db:
            mcp_run, _ = await agent_runs.prepare_agent_run(
                db,
                fx.workspace.id,
                fx.mcp_agent.id,
                "Call remote HTTP MCP while sandbox is unreachable",
                fx.owner,
                "admin",
                approval_mode="full_access",
                settings=enabled,
            )
        with (
            patch(
                "app.application.tools.runtime.adapters.mcp.call_mcp_tool",
                AsyncMock(return_value=McpCallResult(content=[{"type": "text", "text": "pong"}])),
            ),
            patch.object(
                opensandbox_adapter.Sandbox,
                "create",
                AsyncMock(side_effect=httpx.ConnectError("unreachable")),
            ),
        ):
            status, mcp_finished, _ = await _execute_mocked_agent_run(
                factory,
                mcp_run.id,
                enabled,
                responses=[
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "name": fx.remote_ping_tool.function_name,
                                "id": "call-mcp",
                                "args": {},
                            }
                        ],
                        response_metadata={"finish_reason": "tool_calls"},
                    ),
                    AIMessage(
                        content="Remote MCP pong.",
                        response_metadata={"finish_reason": "stop"},
                    ),
                ],
            )
            assert status == agent_executor.RUN_FINISHED, (
                status,
                getattr(mcp_finished, "status", None),
                getattr(mcp_finished, "last_error", None),
            )
            assert mcp_finished is not None and mcp_finished.status == "succeeded"
            assert mcp_finished.result == "Remote MCP pong."

        # Unreachable control plane on bash invocation returns confirmed failure promptly.
        shell_snap = build_tool_snapshot(shell_tool, builtin_source, shell_ver, shell_pol, fx.owner.id)
        async with factory() as db:
            bash_run, _ = await agent_runs.prepare_agent_run(
                db,
                fx.workspace.id,
                fx.agent.id,
                "Run bash against unreachable control plane",
                fx.owner,
                "admin",
                settings=enabled,
            )
            now = utc_now()
            await agent_repository.claim_agent_run(
                db, bash_run.id, "worker-unreachable", now, now + timedelta(seconds=60), generation="unified"
            )
            await db.commit()
        bash_ctx = ToolInvocationContext(
            workspace_id=fx.workspace.id,
            origin="agent",
            root_run_id=bash_run.id,
            run_id=bash_run.id,
            invocation_id="unreachable-bash",
            execution_user_id=fx.owner.id,
            access_source="console",
            deadline_at=utc_now() + timedelta(seconds=20),
            idempotency_key="unreachable-bash",
        )
        with (
            patch(
                "app.application.tools.runtime.adapters.shell.get_session_factory",
                return_value=factory,
            ),
            patch(
                "app.infra.execution.sessions.get_session_factory",
                return_value=factory,
            ),
            patch.object(
                opensandbox_adapter.Sandbox,
                "create",
                AsyncMock(side_effect=httpx.ConnectError("control plane down")),
            ),
        ):
            bash_outcome = await asyncio.wait_for(
                BuiltinToolAdapter(enabled).invoke(shell_snap, {"command": "echo host"}, bash_ctx),
                timeout=3.0,
            )
        assert bash_outcome.ok is False and bash_outcome.outcome == "confirmed"
        assert bash_outcome.error_code == "shell_failed"

        # Maintenance reclaim tolerates unreachable OpenSandbox without crashing.
        with (
            patch("app.infra.execution.sessions.get_session_factory", return_value=factory),
            patch.object(
                opensandbox_adapter.lifecycle.SandboxManager,
                "create",
                AsyncMock(side_effect=httpx.ConnectError("control plane down")),
            ),
        ):
            maintenance_jobs._reclaim_execution_sessions(enabled)

        # 6. Frozen Runs across toggles preserve permissions, budgets, and deadlines:
        # 6a. Run created while disabled -> resumed after enabling sandbox.
        async with factory() as db:
            frozen_disabled_run, _ = await agent_runs.prepare_agent_run(
                db,
                fx.workspace.id,
                fx.agent.id,
                "Created while disabled, resumed when enabled",
                fx.owner,
                "admin",
                settings=disabled,
            )
            original_deadline = utc_now() + timedelta(seconds=250)
            await db.execute(
                update(AgentRunState)
                .where(AgentRunState.run_id == frozen_disabled_run.id)
                .values(execution_deadline_at=original_deadline)
            )
            await db.commit()
        status, resumed_disabled, _ = await _execute_mocked_agent_run(
            factory,
            frozen_disabled_run.id,
            enabled,
            responses=[AIMessage(content="Still disabled tools.", response_metadata={"finish_reason": "stop"})],
        )
        assert status == agent_executor.RUN_FINISHED
        assert resumed_disabled is not None and resumed_disabled.status == "succeeded"
        assert [t["function_name"] for t in resumed_disabled.tool_snapshots] == []
        assert (
            resumed_disabled.max_runtime_seconds,
            resumed_disabled.max_turns,
            resumed_disabled.max_tool_calls,
        ) == (300.0, 8, 12)
        assert resumed_disabled.execution_deadline_at.replace(tzinfo=None) == original_deadline.replace(tzinfo=None)

        # 6b. Run created while fleet-enabled -> resumed after disabling sandbox:
        # keeps frozen tools/budgets/deadline, non-execution turn succeeds, bash execution fails closed.
        async with factory() as db:
            frozen_fleet_run, _ = await agent_runs.prepare_agent_run(
                db,
                fx.workspace.id,
                fx.agent.id,
                "Created in fleet mode, resumed when disabled",
                fx.owner,
                "admin",
                settings=fleet,
            )
            fleet_deadline = utc_now() + timedelta(seconds=777)
            await db.execute(
                update(AgentRunState)
                .where(AgentRunState.run_id == frozen_fleet_run.id)
                .values(execution_deadline_at=fleet_deadline)
            )
            await db.commit()

        fleet_shell_ctx = ToolInvocationContext(
            workspace_id=fx.workspace.id,
            origin="agent",
            root_run_id=frozen_fleet_run.id,
            run_id=frozen_fleet_run.id,
            invocation_id="fleet-resumed-disabled-bash",
            execution_user_id=fx.owner.id,
            access_source="console",
            deadline_at=fleet_deadline,
            idempotency_key="fleet-resumed-disabled-bash",
        )
        fleet_bash_outcome = await BuiltinToolAdapter(disabled).invoke(
            shell_snap, {"command": "echo should-fail"}, fleet_shell_ctx
        )
        assert fleet_bash_outcome.ok is False and fleet_bash_outcome.outcome == "confirmed"
        assert fleet_bash_outcome.error_code == "shell_failed"

        status, resumed_fleet, _ = await _execute_mocked_agent_run(
            factory,
            frozen_fleet_run.id,
            disabled,
            responses=[AIMessage(content="Answered without sandbox.", response_metadata={"finish_reason": "stop"})],
        )
        assert status == agent_executor.RUN_FINISHED
        assert resumed_fleet is not None and resumed_fleet.status == "succeeded"
        assert any(t["function_name"] == "bash" for t in resumed_fleet.tool_snapshots)
        assert (
            resumed_fleet.max_runtime_seconds,
            resumed_fleet.max_turns,
            resumed_fleet.max_tool_calls,
        ) == (900.0, 36, 64)
        assert resumed_fleet.execution_deadline_at.replace(tzinfo=None) == fleet_deadline.replace(tzinfo=None)

        # 6c. Enabled drift still fails closed when execution is enabled.
        async with factory() as db:
            drifted_run, _ = await agent_runs.prepare_agent_run(
                db,
                fx.workspace.id,
                fx.agent.id,
                "Drifted run",
                fx.owner,
                "admin",
                settings=enabled,
            )
        status, drifted_finished, _ = await _execute_mocked_agent_run(
            factory,
            drifted_run.id,
            replace(enabled, opensandbox_image="other-image"),
            responses=[AIMessage(content="Never reached", response_metadata={"finish_reason": "stop"})],
        )
        assert drifted_finished is not None and drifted_finished.status == "failed"
        assert "profile changed" in (drifted_finished.last_error or "").lower()

    print("OPTIONAL_SANDBOX_OK")


def main() -> None:
    asyncio.run(run_checks())


if __name__ == "__main__":
    main()
