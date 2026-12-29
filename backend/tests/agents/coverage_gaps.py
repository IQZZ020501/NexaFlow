"""Targeted unit and in-memory SQLite coverage tests for Agents, Skills, and Workflows.

Run from backend/:
    uv run --no-active python -m tests.agents.coverage_gaps
"""

from __future__ import annotations

import asyncio
import json
import math
from contextlib import contextmanager
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

from fastapi import HTTPException
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    HumanMessage,
    SystemMessage,
    ToolMessage,
)
from langchain_core.messages.tool import tool_call_chunk
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError

# Import tests.support FIRST so in-memory SQLite, eager Celery, and keys are initialized.
from tests.support import activate_admin, auth_headers, test_client  # noqa: F401
from tests.support import settings as test_settings

from app.adapters.llm.runtime import ModelCompletion
from app.application.agent_skills import service as app_skill_service
from app.application.agents.tools import builder as tool_builder
from app.application.agents.tools import subagents as subagents_tool
from app.application.workflows.definitions import transfer_resources
from app.domain.agent_skills import service as domain_skill_service
from app.domain.agent_skills.contracts import (
    AGENT_SKILL_SCHEMA_VERSION,
    agent_skill_definition_hash,
    build_agent_skill_snapshot,
)
from app.domain.agents import evaluation as agent_eval
from app.domain.agents import evaluation_files as agent_eval_files
from app.domain.agents import service as agent_service
from app.domain.agents.runtime import (
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    AgentToolUncertain,
    run_agent,
)
from app.domain.agents.runtime import context as runtime_context
from app.domain.agents.runtime import graph as runtime_graph
from app.domain.agents.subagents import SUBAGENT_TOOLS
from app.domain.models.registered import RegisteredModel
from app.domain.tools.mcp.service import ResolvedMcpTool
from app.domain.tools.runtime import (
    tool_arguments_hash,
    tool_snapshot_payload,
)
from app.domain.workflows import resources as workflow_resources
from app.domain.workflows.definitions import service as wf_def_service
from app.entities.agent_skills import (
    AgentSkillVersion,
)
from app.entities.agents import Agent, AgentPublicationVersion, AgentToolCall
from app.entities.defaults import new_id, utc_now
from app.entities.identity.user import User
from app.entities.knowledge import KnowledgeBase
from app.entities.runs import AgentRun
from app.entities.tools import (
    ToolRef,
    ToolSnapshot,
)
from app.infra.db.repositories.agent_skills import repository as skill_repository
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.knowledge import repository as kb_repository
from app.infra.db.session import get_session_factory
from app.schemas.agent_skills.contracts import (
    AgentSkillCreateRequest,
    AgentSkillDefinition,
    AgentSkillGuardrails,
    AgentSkillRefSchema,
    AgentSkillUpdateRequest,
)
from app.schemas.agents.transfer import (
    ApplicationDocument,
    ApplicationResource,
)
from app.schemas.tools.contracts import ToolRefSchema
from app.schemas.workflows import contracts as wf_contracts


def assert_raises(exc_type, fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except exc_type as exc:
        return exc
    raise AssertionError(f"Expected {exc_type.__name__} to be raised.")


async def assert_raises_async(exc_type, coro):
    try:
        await coro
    except exc_type as exc:
        return exc
    raise AssertionError(f"Expected {exc_type.__name__} to be raised.")


@contextmanager
def patch_attr(obj: Any, attr: str, value: Any):
    original = getattr(obj, attr)
    setattr(obj, attr, value)
    try:
        yield
    finally:
        setattr(obj, attr, original)


# ---------------------------------------------------------------------------
# 1. app/domain/agents/evaluation.py & evaluation_files.py
# ---------------------------------------------------------------------------

def test_agent_evaluation_and_files() -> None:
    # _strings, _positive_int, _observed_non_negative_int
    assert_raises(ValueError, agent_eval._strings, "not-a-list", "field")
    assert_raises(ValueError, agent_eval._strings, [""], "field")
    assert_raises(ValueError, agent_eval._positive_int, True, "field")
    assert_raises(ValueError, agent_eval._positive_int, 0, "field")
    assert agent_eval._observed_non_negative_int(True) is None
    assert agent_eval._observed_non_negative_int(3.0) == 3
    assert agent_eval._observed_non_negative_int(" 42 ") == 42
    assert agent_eval._observed_non_negative_int("bad") is None
    assert agent_eval._observed_non_negative_int(3.5) is None

    # AgentEvaluationExpectation.from_dict error branches
    assert_raises(ValueError, agent_eval.AgentEvaluationExpectation.from_dict, "bad")
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationExpectation.from_dict,
        {"status": "  "},
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationExpectation.from_dict,
        {"min_sources": True},
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationExpectation.from_dict,
        {"min_sources": -1},
    )

    # AgentEvaluationCase.from_dict error branches
    assert_raises(ValueError, agent_eval.AgentEvaluationCase.from_dict, "bad")
    assert_raises(ValueError, agent_eval.AgentEvaluationCase.from_dict, {"id": ""})
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationCase.from_dict,
        {"id": "c1", "goal": "  "},
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationCase.from_dict,
        {"id": "c1", "goal": "g", "category": ""},
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationCase.from_dict,
        {"id": "c1", "goal": "g", "required": "yes"},
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationCase.from_dict,
        {"id": "c1", "goal": "g", "follow_ups": [{"goal": "x", "samples": 2}]},
    )

    # AgentEvaluationSuite.from_dict error branches
    assert_raises(ValueError, agent_eval.AgentEvaluationSuite.from_dict, "bad")
    assert_raises(ValueError, agent_eval.AgentEvaluationSuite.from_dict, {"cases": []})
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationSuite.from_dict,
        {
            "cases": [
                {"id": "dup", "goal": "a"},
                {"id": "dup", "goal": "b"},
            ]
        },
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationSuite.from_dict,
        {"cases": [{"id": "c1", "goal": "a"}], "gate": "bad"},
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationSuite.from_dict,
        {
            "cases": [{"id": "c1", "goal": "a"}],
            "gate": {"minimum_pass_rate": 0},
        },
    )
    assert_raises(
        ValueError,
        agent_eval.AgentEvaluationSuite.from_dict,
        {
            "cases": [{"id": "c1", "goal": "a"}],
            "gate": {"minimum_pass_rate": True},
        },
    )

    # evaluate_agent_observation failure branches
    case = agent_eval.AgentEvaluationCase.from_dict(
        {
            "id": "c1",
            "goal": "do work",
            "expect": {
                "status": "succeeded",
                "answer_contains": ["hello"],
                "answer_not_contains": ["bad"],
                "required_tool_names": ["search"],
                "forbidden_tool_names": ["bash"],
                "min_sources": 2,
                "max_total_tokens": 100,
                "max_model_calls": 2,
                "max_duration_ms": 500,
            },
        }
    )
    res1 = agent_eval.evaluate_agent_observation(
        case,
        agent_eval.AgentEvaluationObservation(
            status="failed",
            answer="bad",
            successful_tool_names=(),
            observed_tool_names=("bash",),
            source_count=0,
            model_usage={},
            duration_ms=999,
        ),
        sample=1,
    )
    assert not res1.passed
    assert "status:failed" in res1.failures
    assert "answer_missing:1" in res1.failures
    assert "tool_missing:search" in res1.failures
    assert "sources:0" in res1.failures
    assert "usage:invalid" in res1.failures
    assert "duration_ms:999" in res1.failures

    # max_total_tokens exceeded & max_model_calls exceeded
    res2 = agent_eval.evaluate_agent_observation(
        case,
        agent_eval.AgentEvaluationObservation(
            status="succeeded",
            answer="hello",
            successful_tool_names=("search",),
            observed_tool_names=("search",),
            source_count=2,
            model_usage={
                "model_calls": 3,
                "reported_model_calls": 3,
                "total_tokens": 500,
            },
            duration_ms=100,
        ),
        sample=1,
    )
    assert "total_tokens:500" in res2.failures
    assert "model_calls:3" in res2.failures

    # max_model_calls with invalid usage when max_total_tokens is None
    case_calls_only = agent_eval.AgentEvaluationCase.from_dict(
        {"id": "c2", "goal": "g", "expect": {"max_model_calls": 1}}
    )
    res3 = agent_eval.evaluate_agent_observation(
        case_calls_only,
        agent_eval.AgentEvaluationObservation(
            status="succeeded", answer="ok", model_usage={}
        ),
        sample=1,
    )
    assert "usage:invalid" in res3.failures

    # agent_evaluation_gate mismatch count
    suite = agent_eval.AgentEvaluationSuite.from_dict(
        {"cases": [{"id": "c1", "goal": "g", "samples": 2}]}
    )
    assert_raises(ValueError, agent_eval.agent_evaluation_gate, suite, [res1])

    # evaluation_files.py validation & evaluation branches
    assert_raises(ValueError, agent_eval_files.EvaluationFileExpectation.from_dict, "bad")
    assert_raises(
        ValueError,
        agent_eval_files.EvaluationFileExpectation.from_dict,
        {"path": "a.txt", "text_contains": [""]},
    )
    assert_raises(
        ValueError,
        agent_eval_files.EvaluationFileExpectation.from_dict,
        {"path": "a.txt", "cells": "bad"},
    )
    assert_raises(
        ValueError,
        agent_eval_files.EvaluationFileExpectation.from_dict,
        {"path": "a.txt", "cells": {"bad_addr": 1}},
    )
    assert_raises(
        ValueError,
        agent_eval_files.EvaluationFileExpectation.from_dict,
        {"path": "a.txt", "cells": {"Sheet1!A1": [1, 2]}},
    )
    assert_raises(
        ValueError,
        agent_eval_files.EvaluationFileExpectation.from_dict,
        {"path": "a.txt", "cells": {"Sheet1!A1": math.nan}},
    )
    assert_raises(
        ValueError,
        agent_eval_files.EvaluationFileExpectation.from_dict,
        {"path": "a.txt", "min_pages": 0},
    )
    assert_raises(
        ValueError,
        agent_eval_files.EvaluationFileExpectation.from_dict,
        {"path": "a.txt", "changed": "yes"},
    )
    assert_raises(ValueError, agent_eval_files.file_expectations, "bad")
    assert_raises(
        ValueError,
        agent_eval_files.file_expectations,
        [{"path": "a.txt"}, {"path": "a.txt"}],
    )

    exp = agent_eval_files.file_expectations(
        [
            {
                "path": "out.pdf",
                "text_contains": ["expected"],
                "text_not_contains": ["forbidden"],
                "min_pages": 3,
                "min_slides": 2,
                "changed": True,
                "require_inspection": True,
            }
        ]
    )
    failures = agent_eval_files.evaluate_files(
        exp,
        [
            agent_eval_files.EvaluationFileObservation(
                path="out.pdf",
                text="forbidden content",
                pages=1,
                slides=1,
                inspection_passed=False,
                changed=False,
            )
        ],
    )
    assert "file:1:inspection_missing" in failures
    assert "file:1:text_missing:1" in failures
    assert "file:1:text_forbidden:1" in failures
    assert "file:1:pages" in failures
    assert "file:1:slides" in failures
    assert "file:1:unchanged" in failures


# ---------------------------------------------------------------------------
# 2. app/schemas/workflows/contracts.py
# ---------------------------------------------------------------------------

def test_workflow_contracts_schemas() -> None:
    # LlmNodeConfig duplicate tools / skills
    assert_raises(
        ValidationError,
        wf_contracts.LlmNodeConfig,
        prompt="hi",
        tools=[
            ToolRefSchema(tool_id="t1", version_id="v1"),
            ToolRefSchema(tool_id="t1", version_id="v2"),
        ],
    )
    assert_raises(
        ValidationError,
        wf_contracts.LlmNodeConfig,
        prompt="hi",
        skills=[
            AgentSkillRefSchema(skill_id="s1", version_id="v1"),
            AgentSkillRefSchema(skill_id="s1", version_id="v2"),
        ],
    )

    # KnowledgeNodeConfig empty and > 50 KBs
    assert_raises(
        ValidationError,
        wf_contracts.KnowledgeNodeConfig,
        query="q",
    )
    assert_raises(
        ValidationError,
        wf_contracts.KnowledgeNodeConfig,
        knowledge_base_id="kb0",
        knowledge_base_ids=[f"kb{i}" for i in range(1, 51)],
        query="q",
    )

    # FormField select without options
    assert_raises(
        ValidationError,
        wf_contracts.FormField,
        variable="choice",
        name="Choice",
        type="select",
    )

    # FormNodeConfig duplicate variables, reserved names, bad placeholder, bad template
    f1 = wf_contracts.FormField(variable="a", name="A")
    assert_raises(
        ValidationError,
        wf_contracts.FormNodeConfig,
        form_field_list=[f1, f1],
        form_content_format="{{ form }}",
    )
    assert_raises(
        ValidationError,
        wf_contracts.FormNodeConfig,
        form_field_list=[wf_contracts.FormField(variable="form_data", name="F")],
        form_content_format="{{ form }}",
    )
    assert_raises(
        ValidationError,
        wf_contracts.FormNodeConfig,
        form_field_list=[f1],
        form_content_format="no placeholder",
    )
    assert_raises(
        ValidationError,
        wf_contracts.FormNodeConfig,
        form_field_list=[f1],
        form_content_format="{{ form }} {% if x %}",
    )

    # ConditionNodeConfig legacy unparseable, duplicate branch id, bad ELSE, bad ordering
    assert_raises(
        ValidationError,
        wf_contracts.ConditionNodeConfig.model_validate,
        {"left": "bad", "operator": "unknown_op"},
    )
    rule = {"field": ["start", "q"], "compare": "eq", "value": "x"}
    assert_raises(
        ValidationError,
        wf_contracts.ConditionNodeConfig.model_validate,
        {
            "branch": [
                {"id": "b1", "type": "IF", "condition": "and", "conditions": [rule]},
                {"id": "b1", "type": "ELSE", "condition": "and", "conditions": []},
            ]
        },
    )
    assert_raises(
        ValidationError,
        wf_contracts.ConditionNodeConfig.model_validate,
        {
            "branch": [
                {"id": "b1", "type": "ELSE", "condition": "and", "conditions": [rule]},
            ]
        },
    )
    assert_raises(
        ValidationError,
        wf_contracts.ConditionNodeConfig.model_validate,
        {
            "branch": [
                {"id": "b1", "type": "ELSE IF", "condition": "and", "conditions": [rule]},
            ]
        },
    )

    # ReplyNodeConfig custom empty & referencing without fields
    assert_raises(
        ValidationError,
        wf_contracts.ReplyNodeConfig,
        reply_type="custom",
        content="   ",
    )
    assert_raises(
        ValidationError,
        wf_contracts.ReplyNodeConfig,
        reply_type="referencing",
        fields=(["only_one"], "desc"),
    )

    # WorkflowAgentNodeConfig invalid JSON (NaN)
    assert_raises(
        ValidationError,
        wf_contracts.WorkflowAgentNodeConfig,
        agent_id="a1",
        agent_version_id="v1",
        input={"x": math.nan},
    )


# ---------------------------------------------------------------------------
# 3. app/domain/workflows/resources.py
# ---------------------------------------------------------------------------

def _minimal_graph(extra_nodes: list[dict[str, Any]]) -> wf_contracts.WorkflowGraph:
    normalized_extra = [{**node, "type": "workflow"} for node in extra_nodes]
    nodes = [
        {
            "id": "start",
            "type": "workflow",
            "position": {"x": 0, "y": 0},
            "data": {"type": "start", "title": "Start", "config": {}},
        },
        *normalized_extra,
        {
            "id": "end",
            "type": "workflow",
            "position": {"x": 300, "y": 0},
            "data": {"type": "end", "title": "End", "config": {"outputs": {}}},
        },
    ]
    return wf_contracts.WorkflowGraph.model_validate({"nodes": nodes, "edges": []})


def test_workflow_resources() -> None:
    # _unique_tool_refs conflicting versions
    assert_raises(
        ValueError,
        workflow_resources._unique_tool_refs,
        [ToolRef("t1", "v1"), ToolRef("t1", "v2")],
    )

    # legacy_mcp_references on mcp & llm nodes
    mcp_graph = _minimal_graph(
        [
            {
                "id": "m1",
                "type": "mcp",
                "position": {"x": 100, "y": 0},
                "data": {
                    "type": "mcp",
                    "title": "MCP",
                    "config": {"server_id": "srv1", "tool_name": "lookup"},
                },
            },
            {
                "id": "l1",
                "type": "llm",
                "position": {"x": 200, "y": 0},
                "data": {
                    "type": "llm",
                    "title": "LLM",
                    "config": {
                        "prompt": "hi",
                        "mcp_enable": True,
                        "mcp_servers": [{"server_id": "srv2", "tool_name": "search"}],
                    },
                },
            },
        ]
    )
    refs = workflow_resources.legacy_mcp_references(mcp_graph)
    assert ("srv1", "lookup") in refs
    assert ("srv2", "search") in refs

    # canonicalize_workflow_graph missing legacy tool for mcp and llm
    assert_raises(
        ValueError,
        workflow_resources.canonicalize_workflow_graph,
        mcp_graph,
        {},
    )
    assert_raises(
        ValueError,
        workflow_resources.canonicalize_workflow_graph,
        mcp_graph,
        {("srv1", "lookup"): ToolRef("t1", "v1")},
    )

    # workflow_resource_references with knowledge node + workflow_agent_version_references
    kb_agent_graph = _minimal_graph(
        [
            {
                "id": "k1",
                "type": "knowledge",
                "position": {"x": 100, "y": 0},
                "data": {
                    "type": "knowledge",
                    "title": "KB",
                    "config": {"knowledge_base_id": "kb1", "query": "q"},
                },
            },
            {
                "id": "a1",
                "type": "agent",
                "position": {"x": 200, "y": 0},
                "data": {
                    "type": "agent",
                    "title": "Sub",
                    "config": {
                        "agent_id": "ag1",
                        "agent_version_id": "av1",
                        "input": "hello",
                    },
                },
            },
        ]
    )
    kb_ids, _ = workflow_resources.workflow_resource_references(kb_agent_graph)
    assert kb_ids == ["kb1"]
    assert workflow_resources.workflow_agent_version_references(kb_agent_graph) == ["av1"]

    # load_workflow_skill_snapshots error branches
    simple_graph = _minimal_graph([])
    snap = workflow_resources.build_workflow_resource_snapshot([], [])
    snap_hash = workflow_resources.workflow_resource_hash(snap)
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_skill_snapshots,
        simple_graph,
        snap,
        "wrong-hash",
    )
    bad_skills_snap = {**snap, "skills": "not-a-list"}
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_skill_snapshots,
        simple_graph,
        bad_skills_snap,
        workflow_resources.workflow_resource_hash(bad_skills_snap),
    )
    skill_ver = AgentSkillVersion(
        id="sv1",
        workspace_id="ws1",
        skill_id="sk1",
        version_number=1,
        schema_version=AGENT_SKILL_SCHEMA_VERSION,
        name="SkillOne",
        description="desc",
        definition_snapshot={"instructions": "do it"},
        definition_hash=agent_skill_definition_hash(
            "SkillOne", "desc", {"instructions": "do it"}
        ),
        published_by_user_id="u1",
    )
    skill_snap = build_agent_skill_snapshot(skill_ver, "u1")
    extra_skill_snap = workflow_resources.build_workflow_resource_snapshot(
        [], [], skills=[skill_snap]
    )
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_skill_snapshots,
        simple_graph,
        extra_skill_snap,
        workflow_resources.workflow_resource_hash(extra_skill_snap),
    )

    # load_workflow_resource_snapshot error branches
    mismatch_kb_snap = workflow_resources.build_workflow_resource_snapshot(["kb_other"], [])
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_resource_snapshot,
        simple_graph,
        mismatch_kb_snap,
        workflow_resources.workflow_resource_hash(mismatch_kb_snap),
    )
    bad_tools_snap = {**snap, "tools": "not-a-list"}
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_resource_snapshot,
        simple_graph,
        bad_tools_snap,
        workflow_resources.workflow_resource_hash(bad_tools_snap),
    )
    dummy_tool = ToolSnapshot(
        schema_version=1,
        tool_id="t1",
        version_id="v1",
        source_id="src1",
        kind="builtin",
        function_name="fn",
        display_name="Fn",
        description="d",
        input_schema={"type": "object"},
        output_schema=None,
        definition_hash="h" * 64,
        policy_id="pol1",
        policy_revision=1,
        bound_by_user_id="u1",
        approval="auto",
        effect="pure",
        allowed_access_sources=("console",),
        workflow_callable=True,
        parallel_safe=True,
        execution_spec={},
    )
    extra_tool_snap = workflow_resources.build_workflow_resource_snapshot([], [dummy_tool])
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_resource_snapshot,
        simple_graph,
        extra_tool_snap,
        workflow_resources.workflow_resource_hash(extra_tool_snap),
    )

    # load_workflow_agent_snapshots error branches
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_agent_snapshots,
        simple_graph,
        snap,
        "bad-hash",
    )
    bad_agents_snap = {**snap, "agents": ["not-a-dict"]}
    assert_raises(
        ValueError,
        workflow_resources.load_workflow_agent_snapshots,
        simple_graph,
        bad_agents_snap,
        workflow_resources.workflow_resource_hash(bad_agents_snap),
    )
    assert snap_hash  # keep ref


# ---------------------------------------------------------------------------
# 4. app/domain/agents/runtime/graph.py
# ---------------------------------------------------------------------------

def test_runtime_graph_helpers() -> None:
    # _dsml_attribute: single quotes, unquoted, missing
    assert runtime_graph._dsml_attribute("name='foo'", "name") == "foo"
    assert runtime_graph._dsml_attribute("name=bar ", "name") == "bar"
    assert runtime_graph._dsml_attribute("other=1", "name") is None

    # _dsml_matching_tag: no matching close
    assert runtime_graph._dsml_matching_tag([], 0, "parameter") is None

    # _dsml_parameter_value: string_value="false" valid & invalid JSON; string_value=None valid & invalid JSON
    assert runtime_graph._dsml_parameter_value("[1, 2]", "false") == [1, 2]
    assert runtime_graph._dsml_parameter_value("not-json", "false") == "not-json"
    assert runtime_graph._dsml_parameter_value('{"a": 1}', None) == {"a": 1}
    assert runtime_graph._dsml_parameter_value("{bad", None) == "{bad"

    # parse_dsml_tool_calls: non-str
    assert runtime_graph.parse_dsml_tool_calls(123) == (123, ())  # type: ignore[arg-type]

    # ModelTextStreamFilter: empty push, protocol buffering, finish with partial vs normal
    filt = runtime_graph.ModelTextStreamFilter()
    assert filt.push("") == ""
    assert filt.push("<|DSML|invoke name=\"t\">") == ""
    assert filt.push("body") == ""
    assert isinstance(filt.finish(), str)
    filt2 = runtime_graph.ModelTextStreamFilter()
    assert filt2.push("hello <|DSML") == "hello "
    assert filt2.finish() == ""

    # partial_tool_input_preview: parse error, non-dict, non-dict safe_value
    assert runtime_graph.partial_tool_input_preview("not-json!!!") == {}
    assert runtime_graph.partial_tool_input_preview("[1, 2, 3]") == {}
    with patch_attr(runtime_graph, "safe_event_value", lambda *_a, **_kw: "str"):
        assert runtime_graph.partial_tool_input_preview('{"a": 1}') == {}

    # _json_arguments with non-str
    assert runtime_graph._json_arguments({"k": 1}) == {"k": 1}

    # sanitized_model_message fallback AttributeError
    class ReadOnlyMsg:
        def __setattr__(self, name, value):
            raise AttributeError("immutable")

    res_msg = runtime_graph.sanitized_model_message(
        ReadOnlyMsg(),  # type: ignore[arg-type]
        ModelCompletion(content="ok", tool_calls=(), finish_reason="stop"),
    )
    assert isinstance(res_msg, AIMessage) and res_msg.content == "ok"

    # _reasoning_text nested dict & empty; reasoning_content attribute & list blocks
    assert runtime_graph._reasoning_text({"reasoning": {"text": "deep"}}) == "deep"
    assert runtime_graph._reasoning_text({"reasoning": {"other": 1}}) == ""
    chunk_attr = SimpleNamespace(additional_kwargs={}, reasoning_content="from_attr")
    assert runtime_graph.reasoning_content(chunk_attr) == "from_attr"  # type: ignore[arg-type]
    chunk_blocks = AIMessageChunk(
        content=[
            "plain-string",  # type: ignore[list-item]
            {"type": "text", "text": "ignored"},
            {"type": "thinking", "text": "thought"},
        ]
    )
    assert runtime_graph.reasoning_content(chunk_blocks) == "thought"


async def test_runtime_graph_async_paths() -> None:
    # 1. Stream with tool_call_chunk missing id/name (line 695)
    class BlankToolChunkProvider:
        def bind_tools(self, *_a, **_kw):
            return self

        async def astream(self, _messages):
            yield AIMessageChunk(
                content="",
                tool_call_chunks=[tool_call_chunk(name="", args="{}", id="", index=0)],
            )
            yield AIMessageChunk(
                content="done",
                response_metadata={"finish_reason": "stop"},
            )

    from app.domain.agents.runtime.capabilities import CapabilityRegistry
    from app.domain.agents.runtime.extensions import ExtensionRuntime
    from app.domain.agents.runtime.session import AgentSession

    async def _noop_event(_event):
        return None

    await assert_raises_async(
        AgentRunnerError,
        run_agent(
            model=BlankToolChunkProvider(),
            messages=[{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}],
            tools=[],
            on_event=_noop_event,
            max_turns=2,
        ),
    )

    # 2. Queued session input when turn >= max_turns (line 803)
    class SimpleProvider:
        def bind_tools(self, *_a, **_kw):
            return self

        async def ainvoke(self, _messages):
            return AIMessage(content="hi", response_metadata={"finish_reason": "stop"})

        async def astream(self, _messages):
            yield AIMessageChunk(content="hi", response_metadata={"finish_reason": "stop"})

    async def always_input(_consumed):
        return [{"id": "in-1", "content": "follow up"}]

    await assert_raises_async(
        AgentRunnerError,
        run_agent(
            model=SimpleProvider(),
            messages=[{"role": "system", "content": "sys"}, {"role": "user", "content": "hi"}],
            tools=[],
            max_turns=1,
            session=AgentSession(CapabilityRegistry(ExtensionRuntime([]), []), input_source=always_input),
        ),
    )

    # 3. execute_tool_call: prepared.tool is None (line 862) & outcome_uncertain (line 952)
    class FakeCallback:
        def tool_event(self, **kwargs):
            return kwargs

        async def process(self, _event):
            return None

    fake_cb = FakeCallback()
    prepared_missing = runtime_graph.PreparedToolCall(
        call={"id": "c1", "name": "t", "args": {}},
        tool=None,
        metadata={},
        arguments={},
        blocked_result=None,
        parallel_safe=True,
    )
    await assert_raises_async(
        RuntimeError,
        runtime_graph.execute_tool_call(prepared_missing, fake_cb, 1, 5.0),
    )

    class UncertainTool:
        async def ainvoke(self, _raw):
            return AgentToolResult(
                content="maybe",
                summary="uncertain",
                is_error=True,
                outcome_uncertain=True,
            )

    prepared_uncertain = runtime_graph.PreparedToolCall(
        call={"id": "c2", "name": "t", "args": {}},
        tool=UncertainTool(),
        metadata={"kind": "builtin"},
        arguments={},
        blocked_result=None,
        parallel_safe=True,
    )
    await assert_raises_async(
        AgentToolUncertain,
        runtime_graph.execute_tool_call(prepared_uncertain, fake_cb, 1, 5.0),
    )


# ---------------------------------------------------------------------------
# 5. app/domain/agents/runtime/context.py
# ---------------------------------------------------------------------------

def test_runtime_context_helpers() -> None:
    # _split_memory_halves: right branch & single-item None
    two_single = {k: [] for k in runtime_context.MEMORY_FIELDS}
    two_single["user_constraints"] = ["constraint-1"]
    two_single["decisions"] = ["decision-1"]
    halves = runtime_context._split_memory_halves(two_single)
    assert halves is not None and halves[1]["decisions"] == ["decision-1"]

    only_one = {k: [] for k in runtime_context.MEMORY_FIELDS}
    only_one["user_constraints"] = ["only-one"]
    assert runtime_context._split_memory_halves(only_one) is None

    # _validated_memory & _validated_extraction errors
    assert_raises(ValueError, runtime_context._validated_memory, "bad")
    bad_mem = {k: [] for k in runtime_context.MEMORY_FIELDS}
    bad_mem["decisions"] = [123]  # type: ignore[list-item]
    assert_raises(ValueError, runtime_context._validated_memory, bad_mem)
    assert_raises(ValueError, runtime_context._validated_extraction, "bad")
    assert_raises(ValueError, runtime_context._validated_extraction, bad_mem)
    bad_sup = {k: [] for k in runtime_context.MEMORY_FIELDS}
    bad_sup["superseded_constraints"] = [123]  # type: ignore[list-item]
    assert_raises(ValueError, runtime_context._validated_extraction, bad_sup)

    # _parse_json_object non-str & invalid JSON
    assert runtime_context._parse_json_object(123) is None
    assert runtime_context._parse_json_object("{bad json") is None

    # _is_error_tool_message nexaflow_tool_error & project_error
    tm_err = ToolMessage(
        content="ok",
        tool_call_id="c1",
        additional_kwargs={"nexaflow_tool_error": True},
    )
    assert runtime_context._is_error_tool_message(tm_err, None) is True
    tm_ok = ToolMessage(content="{}", tool_call_id="c2")
    assert runtime_context._is_error_tool_message(tm_ok, {"project_error": "boom"}) is True

    # _tool_result_declarations skipping non-dict & empty call_id
    # Wrap with AIMessage subclass or patch isinstance check by attaching attributes
    ai_real = AIMessage(content="")
    object.__setattr__(ai_real, "tool_calls", ["not-a-dict", {"id": "", "name": "x"}])
    assert runtime_context._tool_result_declarations([ai_real]) == {}

    # _with_tool_content fallback (no model_copy)
    class PlainToolMsg:
        def __init__(self, content):
            self.content = content

    copied = runtime_context._with_tool_content(PlainToolMsg("old"), "new")  # type: ignore[arg-type]
    assert copied.content == "new"

    # _retrievable_tool_stub early returns + bash project keys + read_conversation_history
    short_tm = ToolMessage(content="short", tool_call_id="c1")
    assert runtime_context._retrievable_tool_stub(short_tm, "bash", {}, None) is None
    long_err = ToolMessage(
        content="x" * 800,
        tool_call_id="c2",
        additional_kwargs={"nexaflow_tool_error": True},
    )
    assert runtime_context._retrievable_tool_stub(long_err, "bash", {}, None) is None
    cleared_payload = {"cleared_tool_output": True, "pad": "x" * 800}
    cleared_tm = ToolMessage(content=json.dumps(cleared_payload), tool_call_id="c3")
    assert (
        runtime_context._retrievable_tool_stub(
            cleared_tm, "bash", {}, cleared_payload
        )
        is None
    )

    bash_payload = {
        "result_id": "res-1",
        "full_result_available": True,
        "exit_code": 0,
        "workspace_reset": True,
        "project_saved": True,
        "project_conflicts": [],
        "stdout": "x" * 800,
    }
    bash_tm = ToolMessage(content=json.dumps(bash_payload), tool_call_id="c4")
    bash_stub = runtime_context._retrievable_tool_stub(bash_tm, "bash", {}, bash_payload)
    assert bash_stub is not None and "workspace_reset" in bash_stub

    hist_payload = {
        "runs": [{"run_id": "r1"}],
        "artifacts": [{"artifact_id": "a1"}],
        "padding": "z" * 800,
    }
    hist_tm = ToolMessage(content=json.dumps(hist_payload), tool_call_id="c5")
    hist_stub = runtime_context._retrievable_tool_stub(
        hist_tm, "read_conversation_history", {}, hist_payload
    )
    assert hist_stub is not None and "conversation_history_index" in hist_stub

    # _protected_tool_indices with overlay between ToolMessages
    overlay = HumanMessage(
        content="ov", additional_kwargs={next(iter(runtime_context.OVERLAY_MARKERS)): True}
    )
    protected = runtime_context._protected_tool_indices(
        [
            HumanMessage(content="q"),
            ToolMessage(content="a", tool_call_id="1"),
            overlay,
            ToolMessage(content="b", tool_call_id="2"),
        ]
    )
    assert protected == {1, 3}

    # _message_groups orphan ToolMessage appended to previous group
    groups = runtime_context._message_groups(
        [HumanMessage(content="q"), ToolMessage(content="orphan", tool_call_id="1")]
    )
    assert groups == [(0, 2)]

    # _source_chunks limit < 128 error & newline boundary split
    assert_raises(
        ValueError,
        lambda: list(
            runtime_context._source_chunks("abc", "prefix" * 10, lambda _m: ("", 50))
        ),
    )
    multiline = ("line\n" * 60) + "end"
    chunks = list(
        runtime_context._source_chunks(multiline, "P:", lambda _m: ("", 200))
    )
    assert len(chunks) >= 2


async def test_runtime_context_async_paths() -> None:
    empty_mem = {k: [] for k in runtime_context.MEMORY_FIELDS}

    class StubModel:
        def __init__(self, replies: list[Any]):
            self.replies = list(replies)

        async def ainvoke(self, _msgs, **_kw):
            if len(self.replies) > 1:
                return self.replies.pop(0)
            return self.replies[0]

    # _existing_memory_header: base_source_limit too small & fallback skip empty snapshot
    tiny_mgr = runtime_context.AgentContextManager(StubModel([]), context_window=200)
    assert_raises(
        ValueError,
        tiny_mgr._existing_memory_header,
        empty_mem,
        SystemMessage(content="p" * 500),
        100,
    )
    # Only decisions populated, full header too big for budget -> second snapshot has empty constraints/pending -> continue
    mem_decisions_only = {**empty_mem, "decisions": ["d" * 600]}
    hdr_mgr = runtime_context.AgentContextManager(StubModel([]), context_window=4000)
    hdr, _lim = hdr_mgr._existing_memory_header(
        mem_decisions_only, SystemMessage(content="short"), budget=600
    )
    assert hdr == ""

    # _consolidate_once: empty text & invalid JSON
    c_mgr = runtime_context.AgentContextManager(
        StubModel([AIMessage(content="  "), AIMessage(content="not-json")]),
        context_window=8000,
    )
    c1, _u1, fit1 = await c_mgr._consolidate_once(empty_mem, 500, 1000, 5000)
    assert c1 is None and fit1 is True
    c2, _u2, fit2 = await c_mgr._consolidate_once(empty_mem, 500, 1000, 5000)
    assert c2 is None and fit2 is True

    # _consolidate_memory: halves is None when single item doesn't fit budget
    one_huge = {**empty_mem, "decisions": ["x" * 2000]}
    h_mgr = runtime_context.AgentContextManager(StubModel([]), context_window=4000)
    assert (
        await h_mgr._consolidate_memory(one_huge, 300, 600, budget=500, call_usages=[])
        is None
    )

    # _consolidate_memory: split into left + right -> right fails, right succeeds <= available, right succeeds > available -> final pass
    two_big = {
        **empty_mem,
        "user_constraints": ["c" * 300, "d" * 300],
        "decisions": ["e" * 300, "f" * 300],
    }
    small_left = {**empty_mem, "user_constraints": ["c1"]}
    small_right = {**empty_mem, "user_constraints": ["c2"]}
    big_left = {**empty_mem, "user_constraints": ["l" * 180]}
    big_right = {**empty_mem, "user_constraints": ["r" * 180]}
    final_ok = {**empty_mem, "user_constraints": ["done"]}

    # Case A: right returns None (empty content)
    usages_a: list[dict[str, Any]] = []
    mgr_a = runtime_context.AgentContextManager(
        StubModel(
            [
                AIMessage(content=json.dumps(small_left)),
                AIMessage(content=""),
            ]
        ),
        context_window=4000,
    )
    res_a = await mgr_a._consolidate_memory(two_big, 300, 500, budget=1600, call_usages=usages_a)
    assert res_a is None

    # Case B: left + right combined fits available_chars directly
    usages_b: list[dict[str, Any]] = []
    mgr_b = runtime_context.AgentContextManager(
        StubModel(
            [
                AIMessage(content=json.dumps(small_left)),
                AIMessage(content=json.dumps(small_right)),
            ]
        ),
        context_window=4000,
    )
    res_b = await mgr_b._consolidate_memory(two_big, 300, 600, budget=1600, call_usages=usages_b)
    assert res_b is not None and res_b["user_constraints"] == ["c1", "c2"]

    # Case C: left + right combined exceeds available_chars -> final consolidation call
    usages_c: list[dict[str, Any]] = []
    mgr_c = runtime_context.AgentContextManager(
        StubModel(
            [
                AIMessage(content=json.dumps(big_left)),
                AIMessage(content=json.dumps(big_right)),
                AIMessage(content=json.dumps(final_ok)),
            ]
        ),
        context_window=4000,
    )
    res_c = await mgr_c._consolidate_memory(two_big, 300, 420, budget=1600, call_usages=usages_c)
    assert res_c is not None and res_c["user_constraints"] == ["done"]

    # prepare(): usable_budget < MIN_MEMORY_CHARS (line 934)
    tiny_prep = runtime_context.AgentContextManager(StubModel([]), context_window=500)
    await assert_raises_async(
        ValueError,
        tiny_prep.prepare(
            [
                SystemMessage(content="s" * 300),
                HumanMessage(content="m1"),
                HumanMessage(content="m2"),
            ],
            [],
        ),
    )

    # prepare(): available_chars < MIN_MEMORY_CHARS (line 970)
    tight_prep = runtime_context.AgentContextManager(StubModel([]), context_window=2000)
    await assert_raises_async(
        ValueError,
        tight_prep.prepare(
            [
                HumanMessage(content="old" * 200),
                HumanMessage(content="recent" * 200),
            ],
            [],
        ),
    )

    # prepare(): hard_overflow -> consolidated succeeds (lines 1081-1082) and proactive shrink (lines 1106-1109)
    # Build a manager where available_chars is ~500, extraction returns 600 chars, consolidation returns 200 chars
    overflow_extracted = {
        **empty_mem,
        "user_constraints": ["must keep"],
        "decisions": ["d" * 8000],
    }
    shrunk_mem = {
        **empty_mem,
        "user_constraints": ["must keep"],
        "decisions": ["short"],
    }
    ov_mgr = runtime_context.AgentContextManager(
        StubModel(
            [
                AIMessage(content=json.dumps(overflow_extracted)),
                AIMessage(content=json.dumps(shrunk_mem)),
            ]
        ),
        context_window=8000,
    )
    async def _return_shrunk(*_a, **_kw):
        return shrunk_mem

    with patch_attr(ov_mgr, "_consolidate_memory", _return_shrunk):
        prepared_ov, _ = await ov_mgr.prepare(
            [
                HumanMessage(content="old " * 2000),
                HumanMessage(content="keep " * 400),
            ],
            [],
        )
    assert any("short" in str(m.content) for m in prepared_ov)

    # prepare(): proactive consolidation shrinks memory when self.memory is already set
    pro_mgr = runtime_context.AgentContextManager(
        StubModel(
            [
                AIMessage(
                    content=json.dumps(
                        {**empty_mem, "decisions": ["p" * 450]}
                    )
                ),
                AIMessage(content=json.dumps(shrunk_mem)),
            ]
        ),
        context_window=3200,
    )
    pro_mgr.memory = {**empty_mem, "user_constraints": ["c" * 350]}
    with patch_attr(runtime_context, "MAX_ROLLING_MEMORY_CHARS", 300):
        prepared_pro, _ = await pro_mgr.prepare(
            [
                HumanMessage(content="old " * 500),
                HumanMessage(content="keep " * 200),
            ],
            [],
        )
    assert any("short" in str(m.content) for m in prepared_pro)

    # prepare(): consolidated > available_chars (line 1088) and prepared tokens > budget (line 1120)
    bad_consol_mgr = runtime_context.AgentContextManager(
        StubModel([AIMessage(content=json.dumps(overflow_extracted))]),
        context_window=2400,
    )
    async def return_still_too_big(*_a, **_kw):
        return {**empty_mem, "decisions": ["x" * 2000]}

    with patch_attr(bad_consol_mgr, "_consolidate_memory", return_still_too_big):
        await assert_raises_async(
            ValueError,
            bad_consol_mgr.prepare(
                [
                    HumanMessage(content="old " * 220),
                    HumanMessage(content="keep " * 140),
                ],
                [],
            ),
        )


# ---------------------------------------------------------------------------
# 6. app/application/agents/tools/builder.py
# ---------------------------------------------------------------------------

async def test_tool_builder_gaps(workspace_id: str, admin_id: str) -> None:
    from tests.support import settings as test_settings

    # _model_knowledge_hit & _model_knowledge_context_output & knowledge_tool_output
    assert tool_builder.knowledge_tool_output({"hits": "not-list"}) == {
        "hits": "not-list"
    }
    assert tool_builder._model_knowledge_context_output({"hits": "not-list"}) == {
        "hits": "not-list"
    }
    compact_out = tool_builder._model_knowledge_context_output(
        {
            "hits": [
                "not-a-dict",
                {
                    "chunk_id": "ch1",
                    "content": 123,  # non-str content skipped
                    "section_path": [f"s{i}" for i in range(15)],  # > 12 -> truncated
                },
            ]
        }
    )
    assert compact_out["context_truncated"] is True

    # knowledge_sources_from_events: invalid output, non-dict hit, empty/dup chunk_id, > 12 hits
    many_hits = [{"chunk_id": f"c{i}", "content": "x"} for i in range(15)]
    events = [
        {"type": "tool", "tool_kind": "knowledge", "status": "succeeded", "output": "bad"},
        {
            "type": "tool",
            "tool_kind": "knowledge",
            "status": "succeeded",
            "output": {"hits": ["bad", {"chunk_id": ""}, *many_hits]},
        },
    ]
    answer = " ".join(
        f"[source](#nexaflow-source-{tool_builder.knowledge_source_ref(f'c{i}')})"
        for i in range(2, 15)
    )
    sources = tool_builder.knowledge_sources_from_events(events, answer, [])
    assert len(sources) == tool_builder.MAX_AGENT_SOURCE_REFERENCES
    assert sources[0].source_ref == tool_builder.knowledge_source_ref("c2")

    # normalize_agent_source_links: invalid output, non-dict hit, empty chunk_id, unknown ref
    norm = tool_builder.normalize_agent_source_links(
        "See [x](#nexaflow-source-unknownref) and [y](#nexaflow-source-c0).",
        events,
    )
    assert "#nexaflow-source-unknownref" in norm

    # describe_knowledge_sources: drop description & hard truncate
    kbs = [
        KnowledgeBase(
            id="k1",
            workspace_id=workspace_id,
            name="KnowledgeBaseAlpha",
            description="A very long description that will not fit in budget",
            created_by_user_id=admin_id,
        ),
        KnowledgeBase(
            id="k2",
            workspace_id=workspace_id,
            name="KnowledgeBaseBetaExtraLongName",
            description="Another long description",
            created_by_user_id=admin_id,
        ),
    ]
    desc = tool_builder.describe_knowledge_sources(kbs, max_chars=45)
    assert "[… source list truncated …]" in desc

    # safe_agent_run_error non-digit status code
    assert (
        tool_builder.safe_agent_run_error(
            f"{tool_builder.PROVIDER_STATUS_ERROR_PREFIX}bad: boom"
        )
        == "Agent model request failed."
    )

    # build_unified_agent_tool: calling execute outside durable runtime returns error result
    snap = ToolSnapshot(
        schema_version=1,
        tool_id="t1",
        version_id="v1",
        source_id="s1",
        kind="builtin",
        function_name="demo_tool",
        display_name="Demo",
        description="demo",
        input_schema={"type": "object"},
        output_schema=None,
        definition_hash="h" * 64,
        policy_id="pol1",
        policy_revision=1,
        bound_by_user_id=admin_id,
        approval="auto",
        effect="pure",
        allowed_access_sources=("console",),
        workflow_callable=True,
        parallel_safe=True,
        execution_spec={},
    )
    st = tool_builder.build_unified_agent_tool(snap)
    st_res = await st.ainvoke({})
    assert st_res.is_error is True

    # build_knowledge_search_tool with >1 KBs precomputes vectors & passes query_vector (lines 630, 673)
    kb_a = KnowledgeBase(
        id="kba",
        workspace_id=workspace_id,
        name="Alpha",
        description="",
        embedding_model_id="emb1",
        created_by_user_id=admin_id,
    )
    kb_b = KnowledgeBase(
        id="kbb",
        workspace_id=workspace_id,
        name="Beta",
        description="",
        embedding_model_id="emb1",
        created_by_user_id=admin_id,
    )
    captured_vectors: list[Any] = []

    async def fake_accessible(*_a, **_kw):
        return [kb_a, kb_b]

    async def fake_precompute(*_a, **_kw):
        return {"emb1": [0.1, 0.2]}

    async def fake_retrieve(_db, _kb, _payload, *_a, query_vector=None, **_kw):
        captured_vectors.append(query_vector)
        return SimpleNamespace(
            hits=[],
            trace=SimpleNamespace(
                fused_candidates=0,
                rerank_status="skipped",
                trace_id="tr-1",
            ),
        )

    actor = User(id=admin_id, is_global_admin=True)
    runtime_settings = test_settings()
    with (
        patch_attr(tool_builder, "accessible_agent_knowledge_bases", fake_accessible),
        patch_attr(tool_builder, "precompute_query_vectors", fake_precompute),
        patch_attr(tool_builder, "retrieve_knowledge_base", fake_retrieve),
    ):
        ktool = tool_builder.build_knowledge_search_tool(
            [kb_a, kb_b],
            workspace_id,
            actor,
            "admin",
            runtime_settings,
        )
        await ktool.ainvoke({"query": "test", "search_mode": "embedding"})
    assert captured_vectors == [[0.1, 0.2], [0.1, 0.2]]

    # build_mcp_agent_tool: long_task_contracts rejection (line 915)
    fake_server = SimpleNamespace(
        id="srv1",
        workspace_id=workspace_id,
        name="S1",
        status="active",
        long_task_contracts={"do_long": {"start": True}},
    )
    fake_def = SimpleNamespace(
        name="do_long",
        description="d",
        input_schema={"type": "object"},
        annotations=None,
    )
    resolved = ResolvedMcpTool(
        server=fake_server,  # type: ignore[arg-type]
        definition=fake_def,  # type: ignore[arg-type]
        function_name="mcp_do_long",
    )

    async def fake_resolve_mcp(*_a, **_kw):
        return [resolved]

    with patch_attr(tool_builder, "resolve_mcp_tools", fake_resolve_mcp):
        mtool = tool_builder.build_mcp_agent_tool(
            resolved,
            runtime_settings,
            "app-1",
        )
        mres = await mtool.ainvoke({})
    assert mres.is_error is True and "durable task contract" in mres.content


# ---------------------------------------------------------------------------
# 7. app/application/agent_skills/service.py & app/domain/agent_skills/service.py
# ---------------------------------------------------------------------------

async def test_agent_skills_services(
    workspace_id: str,
    admin_id: str,
    member_id: str,
    outsider_id: str,
    kb_id: str,
    agent_id: str,
) -> None:
    admin = User(id=admin_id, is_global_admin=True)
    member = User(id=member_id, is_global_admin=False)
    outsider = User(id=outsider_id, is_global_admin=False)

    async with get_session_factory()() as db:
        # _canonical_definition ValueError -> 422
        with patch_attr(
            app_skill_service,
            "canonical_skill_files",
            lambda *_a, **_kw: (_ for _ in ()).throw(ValueError("bad files")),
        ):
            exc = assert_raises(
                HTTPException,
                app_skill_service._canonical_definition,
                "n",
                "d",
                {"instructions": "hi"},
            )
            assert exc.status_code == 422

        # create_agent_skill forbidden for non-member (line 229)
        create_req = AgentSkillCreateRequest(
            name="Coverage Skill One",
            description="First test skill",
            definition=AgentSkillDefinition(instructions="Follow instructions."),
        )
        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.create_agent_skill(
                db, workspace_id, create_req, outsider, None
            ),
        )
        assert exc.status_code == 403

        # Create two skills as admin
        s1 = await app_skill_service.create_agent_skill(
            db, workspace_id, create_req, admin, "admin"
        )
        await app_skill_service.create_agent_skill(
            db,
            workspace_id,
            AgentSkillCreateRequest(
                name="Coverage Skill Two",
                description="Second test skill",
                definition=AgentSkillDefinition(instructions="Do two."),
            ),
            admin,
            "admin",
        )

        # list_agent_skills skips unviewable skills for member (line 201)
        member_list = await app_skill_service.list_agent_skills(
            db, workspace_id, member, "member", limit=20, offset=0
        )
        assert all(item.id != s1.id for item in member_list)

        # update_agent_skill: name, description, definition + IntegrityError duplicate name (lines 278-284, 302-304)
        updated = await app_skill_service.update_agent_skill(
            db,
            workspace_id,
            s1.id,
            AgentSkillUpdateRequest(
                name="Coverage Skill One Renamed",
                description="Updated description",
                definition=AgentSkillDefinition(instructions="Updated instructions."),
            ),
            admin,
            "admin",
        )
        assert updated.name == "Coverage Skill One Renamed"

        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.update_agent_skill(
                db,
                workspace_id,
                s1.id,
                AgentSkillUpdateRequest(name="Coverage Skill Two"),
                admin,
                "admin",
            ),
        )
        assert exc.status_code == 409

        # publish_agent_skill: disabled skill -> 409 (line 352)
        await app_skill_service.update_agent_skill(
            db,
            workspace_id,
            s1.id,
            AgentSkillUpdateRequest(status="disabled"),
            admin,
            "admin",
        )
        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.publish_agent_skill(
                db, workspace_id, s1.id, admin, "admin"
            ),
        )
        assert exc.status_code == 409

        # Re-enable s1 and test publish IntegrityError (lines 388-390)
        await app_skill_service.update_agent_skill(
            db,
            workspace_id,
            s1.id,
            AgentSkillUpdateRequest(status="active"),
            admin,
            "admin",
        )

        async def fail_create_ver(*_a, **_kw):
            raise IntegrityError("stmt", {}, Exception("dup"))

        with patch_attr(skill_repository, "create_agent_skill_version", fail_create_ver):
            exc = await assert_raises_async(
                HTTPException,
                app_skill_service.publish_agent_skill(
                    db, workspace_id, s1.id, admin, "admin"
                ),
            )
            assert exc.status_code == 409

        # Actually publish s1 and list versions (lines 403-405)
        v1 = await app_skill_service.publish_agent_skill(
            db, workspace_id, s1.id, admin, "admin"
        )
        versions = await app_skill_service.list_agent_skill_versions(
            db, workspace_id, s1.id, admin, "admin"
        )
        assert len(versions) == 1 and versions[0].id == v1.id

        # _detail invalid version (None -> 409 line 170; validate raises -> 409 lines 175-176)
        async def return_none_ver(*_a, **_kw):
            return None

        with patch_attr(skill_repository, "get_agent_skill_version", return_none_ver):
            exc = await assert_raises_async(
                HTTPException,
                app_skill_service.get_agent_skill(
                    db, workspace_id, s1.id, admin, "admin"
                ),
            )
            assert exc.status_code == 409

        with patch_attr(
            app_skill_service,
            "validate_agent_skill_version",
            lambda _v: (_ for _ in ()).throw(ValueError("bad hash")),
        ):
            exc = await assert_raises_async(
                HTTPException,
                app_skill_service.get_agent_skill(
                    db, workspace_id, s1.id, admin, "admin"
                ),
            )
            assert exc.status_code == 409

        # resolve_agent_skill_refs (app + domain): duplicate -> 422, bad version -> 422, disabled -> 422, happy path
        dup_refs = [
            AgentSkillRefSchema(skill_id=s1.id, version_id=v1.id),
            AgentSkillRefSchema(skill_id=s1.id, version_id=v1.id),
        ]
        for mod in (app_skill_service, domain_skill_service):
            exc = await assert_raises_async(
                HTTPException,
                mod.resolve_agent_skill_refs(db, workspace_id, dup_refs, admin, "admin"),
            )
            assert exc.status_code == 422
            exc = await assert_raises_async(
                HTTPException,
                mod.resolve_agent_skill_refs(
                    db,
                    workspace_id,
                    [AgentSkillRefSchema(skill_id=s1.id, version_id="missing-ver")],
                    admin,
                    "admin",
                ),
            )
            assert exc.status_code == 422

        # Domain get_visible_skill 404 (line 63)
        exc = await assert_raises_async(
            HTTPException,
            domain_skill_service.get_visible_skill(
                db, workspace_id, "missing-skill", admin, "admin"
            ),
        )
        assert exc.status_code == 404

        # Happy path resolve + sync + resolve_application_agent_skill_snapshots + list_agent_skill_ref_map
        snaps = await app_skill_service.resolve_agent_skill_refs(
            db,
            workspace_id,
            [AgentSkillRefSchema(skill_id=s1.id, version_id=v1.id)],
            admin,
            "admin",
        )
        assert len(snaps) == 1
        await app_skill_service.sync_agent_skill_bindings(
            db, workspace_id, agent_id, snaps, admin_id
        )
        await db.commit()

        ref_map = await app_skill_service.list_agent_skill_ref_map(
            db, workspace_id, [agent_id]
        )
        assert len(ref_map[agent_id]) == 1

        resolved_app_snaps = await app_skill_service.resolve_application_agent_skill_snapshots(
            db, workspace_id, agent_id
        )
        assert len(resolved_app_snaps) == 1

        # Inactive binder -> 409 on both app and domain
        async def return_inactive_user(*_a, **_kw):
            return User(id=admin_id, is_active=False)

        with patch_attr(user_repository, "get_user_by_id", return_inactive_user):
            for mod in (app_skill_service, domain_skill_service):
                exc = await assert_raises_async(
                    HTTPException,
                    mod.resolve_application_agent_skill_snapshots(
                        db, workspace_id, agent_id
                    ),
                )
                assert exc.status_code == 409

        # Disabled skill -> 422 on resolve_agent_skill_refs, 409 on resolve_application_agent_skill_snapshots
        await app_skill_service.update_agent_skill(
            db,
            workspace_id,
            s1.id,
            AgentSkillUpdateRequest(status="disabled"),
            admin,
            "admin",
        )
        for mod in (app_skill_service, domain_skill_service):
            exc = await assert_raises_async(
                HTTPException,
                mod.resolve_agent_skill_refs(
                    db,
                    workspace_id,
                    [AgentSkillRefSchema(skill_id=s1.id, version_id=v1.id)],
                    admin,
                    "admin",
                ),
            )
            assert exc.status_code == 422
        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.resolve_application_agent_skill_snapshots(
                db, workspace_id, agent_id
            ),
        )
        assert exc.status_code == 409

        # Re-enable s1
        await app_skill_service.update_agent_skill(
            db,
            workspace_id,
            s1.id,
            AgentSkillUpdateRequest(status="active"),
            admin,
            "admin",
        )

        # Permissions: upsert errors (invalid perm, missing member, owner), grant, list, revoke, revoke 404
        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.upsert_agent_skill_permission(
                db, workspace_id, s1.id, member_id, "invalid", admin, "admin"
            ),
        )
        assert exc.status_code == 422
        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.upsert_agent_skill_permission(
                db, workspace_id, s1.id, "ghost-user", "use", admin, "admin"
            ),
        )
        assert exc.status_code == 404
        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.upsert_agent_skill_permission(
                db, workspace_id, s1.id, admin_id, "use", admin, "admin"
            ),
        )
        assert exc.status_code == 422

        await app_skill_service.upsert_agent_skill_permission(
            db, workspace_id, s1.id, member_id, "use", admin, "admin"
        )
        perms = await app_skill_service.list_agent_skill_permissions(
            db, workspace_id, s1.id, admin, "admin"
        )
        assert len(perms) == 1
        await app_skill_service.revoke_agent_skill_permission(
            db, workspace_id, s1.id, member_id, admin, "admin"
        )
        exc = await assert_raises_async(
            HTTPException,
            app_skill_service.revoke_agent_skill_permission(
                db, workspace_id, s1.id, member_id, admin, "admin"
            ),
        )
        assert exc.status_code == 404

        # domain_skill_service.validate_skill_definition_resources (lines 182-209)
        kb = await kb_repository.get_knowledge_base_by_id(db, kb_id)
        assert kb is not None
        kb.status = "archived"
        await kb_repository.save_knowledge_base(db, kb)
        await db.commit()
        try:
            exc = await assert_raises_async(
                HTTPException,
                domain_skill_service.validate_skill_definition_resources(
                    db,
                    workspace_id,
                    AgentSkillDefinition(
                        instructions="use kb", knowledge_base_ids=[kb_id]
                    ),
                    admin,
                    "admin",
                ),
            )
            assert exc.status_code == 422
        finally:
            kb.status = "active"
            await kb_repository.save_knowledge_base(db, kb)
            await db.commit()

        def _fake_snap(effect: str, approval: str) -> ToolSnapshot:
            return ToolSnapshot(
                schema_version=1,
                tool_id="t1",
                version_id="v1",
                source_id="src1",
                kind="mcp",
                function_name="fn",
                display_name="Fn",
                description="d",
                input_schema={"type": "object"},
                output_schema=None,
                definition_hash="h" * 64,
                policy_id="pol1",
                policy_revision=1,
                bound_by_user_id=admin_id,
                approval=approval,
                effect=effect,
                allowed_access_sources=("console",),
                workflow_callable=True,
                parallel_safe=True,
                execution_spec={},
            )

        # external_read blocked when allow_external_reads=False
        async def resolve_ext_read(*_a, **_kw):
            return [_fake_snap("external_read", "auto")]

        with patch_attr(domain_skill_service, "resolve_tool_refs_for_actor", resolve_ext_read):
            exc = await assert_raises_async(
                HTTPException,
                domain_skill_service.validate_skill_definition_resources(
                    db,
                    workspace_id,
                    AgentSkillDefinition(
                        instructions="read",
                        guardrails=AgentSkillGuardrails(allow_external_reads=False),
                    ),
                    admin,
                    "admin",
                ),
            )
            assert exc.status_code == 422

        # external_write blocked when allow_external_writes=False, and when approval != each_call
        async def resolve_ext_write_auto(*_a, **_kw):
            return [_fake_snap("external_write", "auto")]

        with patch_attr(
            domain_skill_service, "resolve_tool_refs_for_actor", resolve_ext_write_auto
        ):
            exc = await assert_raises_async(
                HTTPException,
                domain_skill_service.validate_skill_definition_resources(
                    db,
                    workspace_id,
                    AgentSkillDefinition(
                        instructions="write",
                        guardrails=AgentSkillGuardrails(allow_external_writes=False),
                    ),
                    admin,
                    "admin",
                ),
            )
            assert exc.status_code == 422
            exc = await assert_raises_async(
                HTTPException,
                domain_skill_service.validate_skill_definition_resources(
                    db,
                    workspace_id,
                    AgentSkillDefinition(
                        instructions="write",
                        guardrails=AgentSkillGuardrails(
                            allow_external_writes=True,
                            require_approval_for_external_writes=True,
                        ),
                    ),
                    admin,
                    "admin",
                ),
            )
            assert exc.status_code == 422

        # Clean up binding on agent_id so later tests aren't affected
        await app_skill_service.sync_agent_skill_bindings(
            db, workspace_id, agent_id, [], admin_id
        )
        await db.commit()


# ---------------------------------------------------------------------------
# 8. app/application/workflows/definitions/transfer_resources.py
# ---------------------------------------------------------------------------

async def test_transfer_resources(
    workspace_id: str,
    admin_id: str,
    model_id: str,
    agent_id: str,
    skill_id: str,
) -> None:
    admin = User(id=admin_id, is_global_admin=True)
    async with get_session_factory()() as db:
        labels = await transfer_resources.export_resource_labels(
            db,
            workspace_id,
            admin,
            "admin",
            [
                ApplicationResource(kind="skill", id=skill_id),
                ApplicationResource(kind="agent", id=agent_id),
                ApplicationResource(kind="llm", id=model_id),
                ApplicationResource(kind="skill", id="missing-skill-404"),
            ],
        )
        assert f"skill:{skill_id}" in labels
        assert f"agent:{agent_id}" in labels
        assert f"llm:{model_id}" in labels

        # Unexpected HTTPException (500) re-raises
        async def boom_skill(*_a, **_kw):
            raise HTTPException(500, "db error")

        with patch_attr(transfer_resources, "get_visible_skill", boom_skill):
            exc = await assert_raises_async(
                HTTPException,
                transfer_resources.export_resource_labels(
                    db,
                    workspace_id,
                    admin,
                    "admin",
                    [ApplicationResource(kind="skill", id=skill_id)],
                ),
            )
            assert exc.status_code == 500

    # resolve_draft_resources: stt_model_id, subagent_model_id, validation error branches
    doc = ApplicationDocument.model_validate(
        {
            "format": "nexaflow.application",
            "version": 1,
            "application": {
                "name": "Demo",
                "app_type": "agent",
                "model_id": "m1",
                "interaction_config": {
                    "stt_type": "RECORDING",
                    "stt_model_id": "stt1",
                    "subagent_model_id": "m2",
                },
            },
        }
    )
    resolved_doc, refs = transfer_resources.resolve_draft_resources(doc, model_id="m_new")
    assert resolved_doc.application.model_id == "m_new"
    assert any(r.kind == "stt" for r in refs)
    assert any(r.kind == "llm" and r.id == "m2" for r in refs)

    # Trigger internal type error guards via fake document.model_dump()
    class FakeDoc:
        resource_labels: dict[str, str] = {}

        def __init__(self, payload: dict[str, Any]):
            self._payload = payload

        def model_dump(self, **_kw):
            return self._payload

    # single: non-str ID (line 110)
    assert_raises(
        ValueError,
        transfer_resources.resolve_draft_resources,
        FakeDoc(
            {
                "application": {
                    "model_id": "m1",
                    "knowledge_base_id": 123,
                    "interaction_config": {},
                },
                "graph": None,
            }
        ),  # type: ignore[arg-type]
    )
    # versioned: bad ref (line 122)
    assert_raises(
        ValueError,
        transfer_resources.resolve_draft_resources,
        FakeDoc(
            {
                "application": {
                    "model_id": "m1",
                    "tools": ["not-a-dict"],
                    "interaction_config": {},
                },
                "graph": None,
            }
        ),  # type: ignore[arg-type]
    )
    # bindings: non-list (line 132)
    assert_raises(
        ValueError,
        transfer_resources.resolve_draft_resources,
        FakeDoc(
            {
                "application": {
                    "model_id": "m1",
                    "tools": "not-a-list",
                    "interaction_config": {},
                },
                "graph": None,
            }
        ),  # type: ignore[arg-type]
    )
    # knowledge_base_ids: non-list (line 144)
    assert_raises(
        ValueError,
        transfer_resources.resolve_draft_resources,
        FakeDoc(
            {
                "application": {
                    "model_id": "m1",
                    "knowledge_base_ids": "not-a-list",
                    "interaction_config": {},
                },
                "graph": None,
            }
        ),  # type: ignore[arg-type]
    )
    # source_dataset_id_list non-str item (line 185)
    assert_raises(
        ValueError,
        transfer_resources.resolve_draft_resources,
        FakeDoc(
            {
                "application": {
                    "model_id": "m1",
                    "interaction_config": {},
                },
                "graph": {
                    "nodes": [
                        {
                            "data": {
                                "title": "KB",
                                "type": "knowledge",
                                "config": {
                                    "knowledge_base_id": "kb1",
                                    "source_dataset_id_list": [123],
                                },
                            }
                        }
                    ]
                },
            }
        ),  # type: ignore[arg-type]
        mappings=json.dumps(
            [
                {
                    "kind": "knowledge_base",
                    "source_id": "kb1",
                    "target_id": "kb2",
                }
            ]
        ),
    )


# ---------------------------------------------------------------------------
# 9. app/domain/workflows/definitions/service.py
# ---------------------------------------------------------------------------

async def test_workflow_definitions_service(
    workspace_id: str,
    admin_id: str,
    model_id: str,
    kb_id: str,
    agent_id: str,
) -> None:
    admin = User(id=admin_id, is_global_admin=True)
    async with get_session_factory()() as db:
        wf_agent = Agent(
            workspace_id=workspace_id,
            name="WF Def Coverage",
            app_type="workflow",
            model_id=model_id,
            created_by_user_id=admin_id,
        )
        wf_agent = await agent_repository.create_agent(db, wf_agent)
        await db.commit()

        # prepare_workflow_resources require_complete_graph=False with invalid graph -> 422 (lines 210-211)
        exc = await assert_raises_async(
            HTTPException,
            wf_def_service.prepare_workflow_resources(
                db, wf_agent, {"nodes": "bad"}, admin, "admin", require_complete_graph=False
            ),
        )
        assert exc.status_code == 422

        # _workflow_agent_snapshots: 404 version not found (line 97)
        graph_missing_agent = _minimal_graph(
            [
                {
                    "id": "a1",
                    "type": "agent",
                    "position": {"x": 100, "y": 0},
                    "data": {
                        "type": "agent",
                        "title": "Sub",
                        "config": {
                            "agent_id": agent_id,
                            "agent_version_id": "no-such-ver",
                            "input": "hi",
                        },
                    },
                }
            ]
        )
        exc = await assert_raises_async(
            HTTPException,
            wf_def_service._workflow_agent_snapshots(
                db, workspace_id, graph_missing_agent, admin, "admin"
            ),
        )
        assert exc.status_code == 404

        # _workflow_agent_snapshots: 409 hash mismatch (line 118), 409 bad tool payload (127-128), 422 write tool (137)
        target_agent = await agent_repository.get_agent_by_id(db, agent_id)
        assert target_agent is not None
        target_agent.published = True
        target_agent.publication_scope = "workspace"
        target_agent.published_by_user_id = admin_id
        target_agent.published_at = utc_now()
        bad_hash_ver = AgentPublicationVersion(
            workspace_id=workspace_id,
            agent_id=agent_id,
            version_number=91,
            schema_version=1,
            configuration_hash="wrong-hash",
            configuration_snapshot={},
            resource_snapshot={},
            published_by_user_id=admin_id,
        )
        bad_hash_ver = await agent_repository.create_agent_publication_version(
            db, bad_hash_ver
        )
        target_agent.current_published_version_id = bad_hash_ver.id
        await agent_repository.save_agent(db, target_agent)
        await db.commit()

        g_ver = _minimal_graph(
            [
                {
                    "id": "a1",
                    "type": "agent",
                    "position": {"x": 100, "y": 0},
                    "data": {
                        "type": "agent",
                        "title": "Sub",
                        "config": {
                            "agent_id": agent_id,
                            "agent_version_id": bad_hash_ver.id,
                            "input": "hi",
                        },
                    },
                }
            ]
        )
        exc = await assert_raises_async(
            HTTPException,
            wf_def_service._workflow_agent_snapshots(
                db, workspace_id, g_ver, admin, "admin"
            ),
        )
        assert exc.status_code == 409

        # Invalid tool payload in resource_snapshot -> 409 (lines 127-128)
        bad_tool_res = {"tools": [{"broken": True}]}
        bad_tool_hash = agent_service.agent_publication_hash({}, bad_tool_res)
        bad_tool_ver = AgentPublicationVersion(
            workspace_id=workspace_id,
            agent_id=agent_id,
            version_number=92,
            schema_version=1,
            configuration_hash=bad_tool_hash,
            configuration_snapshot={},
            resource_snapshot=bad_tool_res,
            published_by_user_id=admin_id,
        )
        bad_tool_ver = await agent_repository.create_agent_publication_version(
            db, bad_tool_ver
        )
        await db.commit()
        g_ver2 = _minimal_graph(
            [
                {
                    "id": "a1",
                    "type": "agent",
                    "position": {"x": 100, "y": 0},
                    "data": {
                        "type": "agent",
                        "title": "Sub",
                        "config": {
                            "agent_id": agent_id,
                            "agent_version_id": bad_tool_ver.id,
                            "input": "hi",
                        },
                    },
                }
            ]
        )
        exc = await assert_raises_async(
            HTTPException,
            wf_def_service._workflow_agent_snapshots(
                db, workspace_id, g_ver2, admin, "admin"
            ),
        )
        assert exc.status_code == 409

        # Write tool in agent publication -> 422 (line 137)
        write_tool = ToolSnapshot(
            schema_version=1,
            tool_id="wt1",
            version_id="wv1",
            source_id="src1",
            kind="mcp",
            function_name="write_fn",
            display_name="Write",
            description="d",
            input_schema={"type": "object"},
            output_schema=None,
            definition_hash="h" * 64,
            policy_id="pol1",
            policy_revision=1,
            bound_by_user_id=admin_id,
            approval="each_call",
            effect="external_write",
            allowed_access_sources=("console",),
            workflow_callable=True,
            parallel_safe=False,
            execution_spec={},
        )
        wt_res = {"tools": [tool_snapshot_payload(write_tool)]}
        wt_ver = AgentPublicationVersion(
            workspace_id=workspace_id,
            agent_id=agent_id,
            version_number=93,
            schema_version=1,
            configuration_hash=agent_service.agent_publication_hash({}, wt_res),
            configuration_snapshot={},
            resource_snapshot=wt_res,
            published_by_user_id=admin_id,
        )
        wt_ver = await agent_repository.create_agent_publication_version(db, wt_ver)
        await db.commit()
        g_ver3 = _minimal_graph(
            [
                {
                    "id": "a1",
                    "type": "agent",
                    "position": {"x": 100, "y": 0},
                    "data": {
                        "type": "agent",
                        "title": "Sub",
                        "config": {
                            "agent_id": agent_id,
                            "agent_version_id": wt_ver.id,
                            "input": "hi",
                        },
                    },
                }
            ]
        )
        exc = await assert_raises_async(
            HTTPException,
            wf_def_service._workflow_agent_snapshots(
                db, workspace_id, g_ver3, admin, "admin"
            ),
        )
        assert exc.status_code == 422

        # prepare_workflow_resources: legacy_refs (lines 218, 230), binding_application_id ValueError -> 409 (276-277),
        # non-callable tool -> 422 (280), direct_only tool in LLM node -> 422 (295)
        legacy_mcp_g = _minimal_graph(
            [
                {
                    "id": "m1",
                    "type": "mcp",
                    "position": {"x": 100, "y": 0},
                    "data": {
                        "type": "mcp",
                        "title": "MCP",
                        "config": {"server_id": "srv1", "tool_name": "lookup"},
                    },
                }
            ]
        )
        fake_mcp_res = SimpleNamespace(
            server=SimpleNamespace(id="srv1"),
            definition=SimpleNamespace(name="lookup"),
            function_name="lookup",
            tool_id="mt1",
            tool_version_id="mv1",
        )
        disabled_snap = ToolSnapshot(
            schema_version=1,
            tool_id="mt1",
            version_id="mv1",
            source_id="src1",
            kind="mcp",
            function_name="lookup",
            display_name="Lookup",
            description="d",
            input_schema={"type": "object"},
            output_schema=None,
            definition_hash="h" * 64,
            policy_id="pol1",
            policy_revision=1,
            bound_by_user_id=admin_id,
            approval="disabled",
            effect="pure",
            allowed_access_sources=("console",),
            workflow_callable=False,
            parallel_safe=True,
            execution_spec={},
        )

        async def fake_res_mcp(*_a, **_kw):
            return [fake_mcp_res]

        async def fake_res_tools(*_a, **_kw):
            return [disabled_snap]

        with (
            patch_attr(wf_def_service, "resolve_mcp_tools", fake_res_mcp),
            patch_attr(wf_def_service, "resolve_tool_refs_for_actor", fake_res_tools),
        ):
            exc = await assert_raises_async(
                HTTPException,
                wf_def_service.prepare_workflow_resources(
                    db, wf_agent, legacy_mcp_g, admin, "admin", require_complete_graph=False
                ),
            )
            assert exc.status_code == 422

        # binding_application_id missing snapshot -> ValueError -> 409 (lines 276-277)
        async def fake_app_snaps(*_a, **_kw):
            return []

        with (
            patch_attr(wf_def_service, "resolve_mcp_tools", fake_res_mcp),
            patch_attr(
                wf_def_service, "resolve_application_tool_snapshots", fake_app_snaps
            ),
        ):
            exc = await assert_raises_async(
                HTTPException,
                wf_def_service.prepare_workflow_resources(
                    db,
                    wf_agent,
                    legacy_mcp_g,
                    admin,
                    "admin",
                    require_complete_graph=False,
                    binding_application_id=wf_agent.id,
                ),
            )
            assert exc.status_code == 409

        # direct_only tool in LLM node -> 422 (line 295)
        direct_only_snap = ToolSnapshot(
            schema_version=1,
            tool_id="dt1",
            version_id="dv1",
            source_id="src1",
            kind="builtin",
            function_name="direct_fn",
            display_name="Direct",
            description="d",
            input_schema={"type": "object"},
            output_schema=None,
            definition_hash="h" * 64,
            policy_id="pol1",
            policy_revision=1,
            bound_by_user_id=admin_id,
            approval="auto",
            effect="pure",
            allowed_access_sources=("console",),
            workflow_callable=True,
            parallel_safe=True,
            execution_spec={"direct_only": True},
        )
        llm_direct_g = _minimal_graph(
            [
                {
                    "id": "l1",
                    "type": "llm",
                    "position": {"x": 100, "y": 0},
                    "data": {
                        "type": "llm",
                        "title": "LLM",
                        "config": {
                            "prompt": "hi",
                            "tools": [{"tool_id": "dt1", "version_id": "dv1"}],
                        },
                    },
                }
            ]
        )

        async def fake_res_direct(*_a, **_kw):
            return [direct_only_snap]

        with patch_attr(wf_def_service, "resolve_tool_refs_for_actor", fake_res_direct):
            exc = await assert_raises_async(
                HTTPException,
                wf_def_service.prepare_workflow_resources(
                    db, wf_agent, llm_direct_g, admin, "admin", require_complete_graph=False
                ),
            )
            assert exc.status_code == 422

        # validate_workflow_resource_access: shared_models_only with reranker + KB models (lines 418-419, 454)
        rr_model = RegisteredModel(
            workspace_id=workspace_id,
            name="Shared Reranker",
            provider="model_deepseek_provider",
            provider_type="deepseek",
            api_base="",
            model_type="RERANKER",
            model_name="rerank",
            status="active",
            created_by_user_id=admin_id,
        )
        db.add(rr_model)
        await db.commit()

        kb_rr_g = _minimal_graph(
            [
                {
                    "id": "k1",
                    "type": "knowledge",
                    "position": {"x": 100, "y": 0},
                    "data": {
                        "type": "knowledge",
                        "title": "KB",
                        "config": {
                            "knowledge_base_id": kb_id,
                            "query": "q",
                            "search_mode": "embedding",
                        },
                    },
                },
                {
                    "id": "r1",
                    "type": "reranker-node",
                    "position": {"x": 200, "y": 0},
                    "data": {
                        "type": "reranker-node",
                        "title": "Rerank",
                        "config": {
                            "reranker_model_id": rr_model.id,
                            "question_reference_address": ["start", "q"],
                            "reranker_reference_list": [["k1", "paragraph_list"]],
                        },
                    },
                },
            ]
        )
        await wf_def_service.validate_workflow_resource_access(
            db, wf_agent, kb_rr_g, admin, "admin", shared_models_only=True
        )


# ---------------------------------------------------------------------------
# 10. app/application/agents/tools/subagents.py
# ---------------------------------------------------------------------------

async def test_subagents_tool_gaps(
    workspace_id: str,
    admin_id: str,
    model_id: str,
    agent_id: str,
) -> None:
    admin = User(id=admin_id, is_global_admin=True)
    # subagent_tools unavailable coroutine (line 63)
    dummy_parent = AgentRun(
        application_snapshot={"interactive_tools": {"subagents": 2}}
    )
    tools = subagents_tool.subagent_tools(dummy_parent)
    await assert_raises_async(AgentRunnerError, tools[0].ainvoke({"role": "r", "task": "t"}))

    async with get_session_factory()() as db:
        now = utc_now()
        parent = AgentRun(
            workspace_id=workspace_id,
            agent_id=agent_id,
            conversation_id=new_id(),
            access_source="console",
            consumer_id=admin_id,
            requested_by_user_id=admin_id,
            execution_user_id=admin_id,
            goal="parent goal",
            status="running_v2",
            worker_task_id="wt-parent",
            lease_expires_at=now + timedelta(minutes=5),
            execution_deadline_at=now + timedelta(minutes=5),
            model_id=model_id,
            model_name="deepseek-chat",
            configuration_source="draft",
            application_snapshot={
                "runtime_protocol": "v2",
                "interactive_tools": {"subagents": 2},
                "runtime_limits": {},
            },
        )
        parent = await agent_repository.create_agent_run(db, parent)
        child = AgentRun(
            workspace_id=workspace_id,
            agent_id=agent_id,
            conversation_id=new_id(),
            parent_run_id=parent.id,
            parent_node_id="subagent-1",
            root_run_id=parent.id,
            depth=1,
            access_source="console",
            consumer_id=admin_id,
            requested_by_user_id=admin_id,
            execution_user_id=admin_id,
            goal="child goal",
            status="queued_v2",
            execution_deadline_at=now + timedelta(minutes=5),
            model_id=model_id,
            model_name="deepseek-chat",
            configuration_source="draft",
            application_snapshot={"subagent": {"version": 2, "role": "researcher"}},
        )
        child = await agent_repository.create_agent_run(db, child)
        await db.commit()

        # require_delegation_access: parent unavailable (line 133)
        orphan_child = AgentRun(
            workspace_id=workspace_id,
            agent_id=agent_id,
            conversation_id=new_id(),
            parent_run_id="missing-parent",
            root_run_id="missing-parent",
            depth=1,
            access_source="console",
            consumer_id=admin_id,
            execution_user_id=admin_id,
            goal="g",
            model_id=model_id,
            model_name="m",
            application_snapshot={"subagent": {"version": 2}},
        )
        await assert_raises_async(
            AgentRunnerError,
            subagents_tool.require_delegation_access(db, orphan_child, admin),
        )

        # require_delegation_access: public consumer inactive (line 137) & workspace changed (line 142)
        pub_parent = AgentRun(
            workspace_id=workspace_id,
            agent_id=agent_id,
            conversation_id=new_id(),
            access_source="public",
            consumer_id="missing-consumer",
            execution_user_id=admin_id,
            goal="g",
            model_id=model_id,
            model_name="m",
            application_snapshot={},
        )
        await assert_raises_async(
            AgentRunnerError,
            subagents_tool.require_delegation_access(db, pub_parent, admin),
        )
        pub_parent.consumer_id = admin_id

        async def fake_pub_ctx(*_a, **_kw):
            return SimpleNamespace(agent=SimpleNamespace(workspace_id="other-ws"))

        with patch_attr(
            subagents_tool, "get_workspace_published_agent_context", fake_pub_ctx
        ):
            await assert_raises_async(
                AgentRunnerError,
                subagents_tool.require_delegation_access(db, pub_parent, admin),
            )

        # require_delegation_access: console agent unavailable (line 150)
        bad_agent_parent = AgentRun(
            workspace_id=workspace_id,
            agent_id="missing-agent",
            conversation_id=new_id(),
            access_source="console",
            consumer_id=admin_id,
            execution_user_id=admin_id,
            goal="g",
            model_id=model_id,
            model_name="m",
            application_snapshot={},
        )
        await assert_raises_async(
            AgentRunnerError,
            subagents_tool.require_delegation_access(db, bad_agent_parent, admin),
        )

        # _wait: save_agent_run_checkpoint returns False -> AgentToolBusy (line 185)
        call = AgentToolCall(
            workspace_id=workspace_id,
            run_id=parent.id,
            turn=1,
            call_id="wait-1",
            tool_name="wait_agent",
            tool_kind="builtin",
            policy_mode="subagent",
            arguments={},
            arguments_hash=tool_arguments_hash({}),
        )
        async def false_fn(*_a, **_kw):
            return False

        with patch_attr(agent_repository, "save_agent_run_checkpoint", false_fn):
            await assert_raises_async(
                AgentToolBusy,
                subagents_tool._wait(
                    db,
                    parent,
                    call,
                    subagents_tool.WaitAgent(),
                    [child],
                ),
            )

        # _message_child: child disappears or not direct child (line 222)
        async def return_none(*_a, **_kw):
            return None

        with patch_attr(agent_repository, "get_agent_run_by_id", return_none):
            msg = await subagents_tool._message_child(
                db,
                parent,
                call,
                subagents_tool.SendMessage(agent_id=child.id, message="hi"),
                [child],
                test_settings,
            )
            assert "Select only agent_ids" in (msg or "")

    # run_subagent_tool error branches (lines 285, 294, 299, 324, 331, 368-370, 375, 384)
    # 1. Wrong worker_task_id -> AgentToolBusy (line 285)
    await assert_raises_async(
        AgentToolBusy,
        subagents_tool.run_subagent_tool(
            parent.id, "wrong-worker", 1, "c1", "wait_agent", {}, test_settings
        ),
    )

    # 2. Invalid tool name -> AgentRunnerError (line 294)
    await assert_raises_async(
        AgentRunnerError,
        subagents_tool.run_subagent_tool(
            parent.id, "wt-parent", 1, "c2", "unknown_tool", {}, test_settings
        ),
    )

    # 3. Expired deadline -> AgentRunnerError (line 299)
    async with get_session_factory()() as db:
        p = await agent_repository.get_agent_run_by_id(db, parent.id)
        assert p is not None
        p.execution_deadline_at = utc_now() - timedelta(seconds=10)
        await agent_repository.save_agent_run(db, p)
        await db.commit()
    await assert_raises_async(
        AgentRunnerError,
        subagents_tool.run_subagent_tool(
            parent.id, "wt-parent", 1, "c3", "wait_agent", {}, test_settings
        ),
    )
    async with get_session_factory()() as db:
        p = await agent_repository.get_agent_run_by_id(db, parent.id)
        assert p is not None
        p.execution_deadline_at = utc_now() + timedelta(minutes=5)
        await agent_repository.save_agent_run(db, p)
        await db.commit()

    # 4. Pre-existing call with different arguments -> AgentRunnerError (line 324)
    async with get_session_factory()() as db:
        await agent_repository.create_agent_tool_call(
            db,
            AgentToolCall(
                workspace_id=workspace_id,
                run_id=parent.id,
                turn=1,
                call_id="changed-call",
                tool_name="wait_agent",
                tool_kind="builtin",
                policy_mode="subagent",
                arguments={"agent_ids": ["x"]},
                arguments_hash=tool_arguments_hash({"agent_ids": ["x"]}),
            ),
            effect="pure",
        )
        await db.commit()
    await assert_raises_async(
        AgentRunnerError,
        subagents_tool.run_subagent_tool(
            parent.id,
            "wt-parent",
            1,
            "changed-call",
            "wait_agent",
            {"agent_ids": ["y"]},
            test_settings,
        ),
    )

    # 5. send_message with inactive execution_user -> AgentRunnerError (line 331)
    async def inactive_user(*_a, **_kw):
        return None

    with patch_attr(user_repository, "get_user_by_id", inactive_user):
        await assert_raises_async(
            AgentRunnerError,
            subagents_tool.run_subagent_tool(
                parent.id,
                "wt-parent",
                2,
                "sm-1",
                "send_message",
                {"agent_id": child.id, "message": "hi"},
                test_settings,
            ),
        )

    # 6. spawn_agent HTTPException 429 vs 500 (lines 368-370)
    async def raise_429(*_a, **_kw):
        raise HTTPException(429, "full")

    async def raise_500(*_a, **_kw):
        raise HTTPException(500, "err")

    with patch_attr(subagents_tool, "persist_queued_run", raise_429):
        res_429 = await subagents_tool.run_subagent_tool(
            parent.id,
            "wt-parent",
            3,
            "sp-429",
            "spawn_agent",
            {"role": "r", "task": "do task"},
            test_settings,
        )
        assert res_429.is_error is True and "queue is full" in res_429.content

    with patch_attr(subagents_tool, "persist_queued_run", raise_500):
        exc = await assert_raises_async(
            HTTPException,
            subagents_tool.run_subagent_tool(
                parent.id,
                "wt-parent",
                4,
                "sp-500",
                "spawn_agent",
                {"role": "r", "task": "do task"},
                test_settings,
            ),
        )
        assert exc.status_code == 500

    # 7. claim_agent_tool_call False (line 375) & save_agent_tool_call_result False (line 384)
    async def return_false(*_a, **_kw):
        return False

    with patch_attr(agent_repository, "claim_agent_tool_call", return_false):
        await assert_raises_async(
            AgentToolBusy,
            subagents_tool.run_subagent_tool(
                parent.id,
                "wt-parent",
                5,
                "sp-claim",
                "wait_agent",
                {"agent_ids": ["nonexistent"]},
                test_settings,
            ),
        )

    with patch_attr(agent_repository, "save_agent_tool_call_result", return_false):
        await assert_raises_async(
            AgentToolBusy,
            subagents_tool.run_subagent_tool(
                parent.id,
                "wt-parent",
                6,
                "sp-save",
                "wait_agent",
                {"agent_ids": ["nonexistent"]},
                test_settings,
            ),
        )
    assert SUBAGENT_TOOLS  # keep import used


# ---------------------------------------------------------------------------
# Main runner
# ---------------------------------------------------------------------------

async def setup_fixtures(workspace_id: str, admin_id: str) -> dict[str, str]:
    async with get_session_factory()() as db:
        llm = RegisteredModel(
            workspace_id=workspace_id,
            name="Coverage LLM",
            provider="model_deepseek_provider",
            provider_type="deepseek",
            api_base="http://127.0.0.1:9",
            model_type="LLM",
            model_name="deepseek-chat",
            status="active",
            created_by_user_id=admin_id,
        )
        emb = RegisteredModel(
            workspace_id=workspace_id,
            name="Coverage Emb",
            provider="model_deepseek_provider",
            provider_type="deepseek",
            api_base="http://127.0.0.1:9",
            model_type="EMBEDDING",
            model_name="emb-1",
            status="active",
            created_by_user_id=admin_id,
        )
        db.add(llm)
        db.add(emb)
        await db.flush()

        kb = KnowledgeBase(
            workspace_id=workspace_id,
            name="Coverage KB",
            description="desc",
            embedding_model_id=emb.id,
            created_by_user_id=admin_id,
        )
        kb = await kb_repository.create_knowledge_base(db, kb)

        agent = Agent(
            workspace_id=workspace_id,
            name="Coverage Agent Base",
            app_type="agent",
            model_id=llm.id,
            created_by_user_id=admin_id,
        )
        agent = await agent_repository.create_agent(db, agent)

        skill = await app_skill_service.create_agent_skill(
            db,
            workspace_id,
            AgentSkillCreateRequest(
                name="Base Skill",
                description="base",
                definition=AgentSkillDefinition(instructions="hello"),
            ),
            User(id=admin_id, is_global_admin=True),
            "admin",
        )
        await db.commit()
        return {
            "model_id": llm.id,
            "embedding_model_id": emb.id,
            "kb_id": kb.id,
            "agent_id": agent.id,
            "skill_id": skill.id,
        }


def main() -> None:
    test_agent_evaluation_and_files()
    test_workflow_contracts_schemas()
    test_workflow_resources()
    test_runtime_graph_helpers()
    test_runtime_context_helpers()
    asyncio.run(test_runtime_graph_async_paths())
    asyncio.run(test_runtime_context_async_paths())

    with test_client() as client:
        admin_token, workspace_id = activate_admin(client)
        me = client.get("/api/v1/auth/me", headers=auth_headers(admin_token))
        assert me.status_code == 200, me.text
        admin_id = me.json()["user"]["id"]

        # Create a workspace member and an outsider user
        mem_resp = client.post(
            f"/api/v1/workspaces/{workspace_id}/members/users",
            headers=auth_headers(admin_token),
            json={
                "username": "cov_member",
                "email": "cov_member@example.com",
                "name": "Cov Member",
            },
        )
        assert mem_resp.status_code == 201, mem_resp.text
        member_id = mem_resp.json()["user"]["id"]

        out_resp = client.post(
            "/api/v1/admin/users",
            headers=auth_headers(admin_token),
            json={
                "username": "cov_outsider",
                "email": "cov_outsider@example.com",
                "name": "Cov Outsider",
            },
        )
        assert out_resp.status_code == 201, out_resp.text
        out_json = out_resp.json()
        outsider_id = out_json["user"]["id"] if "user" in out_json else out_json["id"]

        fx = asyncio.run(setup_fixtures(workspace_id, admin_id))
        asyncio.run(test_tool_builder_gaps(workspace_id, admin_id))
        asyncio.run(
            test_agent_skills_services(
                workspace_id,
                admin_id,
                member_id,
                outsider_id,
                fx["kb_id"],
                fx["agent_id"],
            )
        )
        asyncio.run(
            test_transfer_resources(
                workspace_id,
                admin_id,
                fx["model_id"],
                fx["agent_id"],
                fx["skill_id"],
            )
        )
        asyncio.run(
            test_workflow_definitions_service(
                workspace_id,
                admin_id,
                fx["model_id"],
                fx["kb_id"],
                fx["agent_id"],
            )
        )
        asyncio.run(
            test_subagents_tool_gaps(
                workspace_id,
                admin_id,
                fx["model_id"],
                fx["agent_id"],
            )
        )

    print("coverage_gaps (phase 1): OK")


if __name__ == "__main__":
    main()
