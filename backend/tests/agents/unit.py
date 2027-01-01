"""Pure unit tests for the agents feature (moved from the former tests/unit.py).

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.agents.unit
"""
import tests.support  # noqa: F401  (sets required env before app imports)

"""Pure unit tests for business services.

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.unit
"""

import asyncio
import json
from dataclasses import FrozenInstanceError, replace
from datetime import UTC, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import ClassVar
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from langchain_core.messages import AIMessageChunk

from app.domain.agents.access.permissions import (
    effective_agent_permission,
    validate_agent_permission,
)
from app.entities.agents import Agent
from app.entities.identity.user import User
from app.entities.knowledge import KnowledgeBase
from app.entities.workspaces.resource_permissions import ResourcePermission


def expect_http_error(callback, status_code: int) -> None:
    try:
        callback()
    except HTTPException as exc:
        assert exc.status_code == status_code, exc.status_code
        return
    raise AssertionError("expected HTTPException")

def payload_with(**fields):
    return SimpleNamespace(model_dump=lambda: fields)

def test_effective_agent_permission_matrix() -> None:
    agent = Agent(
        id="agent-1",
        workspace_id="ws-1",
        created_by_user_id="owner-1",
    )
    owner = User(id="owner-1", username="owner")
    member = User(id="member-1", username="member")
    global_admin = User(id="super-1", username="super", is_global_admin=True)
    grant = ResourcePermission(
        workspace_id="ws-1",
        resource_type="agent",
        resource_id="agent-1",
        user_id="member-1",
        permission="view",
    )

    assert effective_agent_permission(agent, owner) == "edit"
    # roles never widen resource access, not even for system admins
    assert effective_agent_permission(agent, member) == "none"
    assert effective_agent_permission(agent, global_admin) == "none"
    assert effective_agent_permission(agent, member, grant) == "view"

def test_tool_ref_requires_stable_ids() -> None:
    from app.entities.tools import ToolRef

    reference = ToolRef(tool_id="tool-1", version_id="version-1")
    assert reference.tool_id == "tool-1"
    assert reference.version_id == "version-1"

    for fields in (
        {"tool_id": "", "version_id": "version-1"},
        {"tool_id": "tool-1", "version_id": "   "},
        {"tool_id": None, "version_id": "version-1"},
        {"tool_id": "tool-1", "version_id": 1},
    ):
        try:
            ToolRef(**fields)
        except ValueError:
            continue
        raise AssertionError(f"Invalid ToolRef accepted: {fields}")

    try:
        reference.version_id = "version-2"  # type: ignore[misc]
    except FrozenInstanceError:
        pass
    else:
        raise AssertionError("ToolRef must be immutable.")


def test_agent_publication_snapshot_is_canonical_and_tool_versioned() -> None:
    from app.domain.agents.access.publications import (
        agent_publication_hash,
        build_agent_configuration_snapshot,
        build_agent_resource_snapshot,
        publication_from_snapshots,
    )
    from app.domain.agents.service import (
        _agent_has_unpublished_changes,
        agent_publication_from_version,
        is_agent_implicit_tool,
        skill_creator_tool_id,
    )
    from app.domain.tools.catalog.web_search import build_web_search_tool
    from app.entities.agents import AgentPublicationVersion
    from app.entities.runs import AgentRun
    from app.entities.tools import ToolSnapshot

    agent = Agent(
        id="agent-1",
        workspace_id="ws-1",
        name="Research",
        description="Searches releases.",
        interaction_config={"prologue": "Hello"},
        instructions="Use tools when needed.",
        model_id="model-1",
    )
    first = ToolSnapshot(
        schema_version=1,
        tool_id="tool-b",
        version_id="version-b",
        source_id="source-1",
        kind="python",
        function_name="second",
        display_name="Second",
        description="",
        input_schema={"type": "object", "additionalProperties": False},
        output_schema={"type": "object", "additionalProperties": False},
        definition_hash="hash-b",
        policy_id="policy-b",
        policy_revision=2,
        bound_by_user_id="user-1",
        approval="auto",
        effect="pure",
        allowed_access_sources=("console",),
        workflow_callable=True,
        parallel_safe=False,
        execution_spec={"code": "result = {}"},
    )
    second = replace(
        first,
        tool_id="tool-a",
        version_id="version-a",
        function_name="first",
        definition_hash="hash-a",
        policy_id="policy-a",
    )

    configuration = build_agent_configuration_snapshot(agent)
    resources = build_agent_resource_snapshot(
        ["kb-b", "kb-a"],
        [first, second],
    )
    reordered = build_agent_resource_snapshot(
        ["kb-a", "kb-b"],
        [second, first],
    )
    assert resources == reordered
    assert [item["tool_id"] for item in resources["tools"]] == ["tool-a", "tool-b"]
    assert agent_publication_hash(configuration, resources) == agent_publication_hash(
        configuration,
        reordered,
    )

    publication = publication_from_snapshots(configuration, resources)
    assert publication.name == "Research"
    assert publication.knowledge_base_ids == ["kb-a", "kb-b"]
    assert [item.tool_id for item in publication.tools] == ["tool-a", "tool-b"]

    version = AgentPublicationVersion(
        workspace_id="ws-1",
        agent_id="agent-1",
        version_number=1,
        schema_version=1,
        configuration_snapshot=configuration,
        resource_snapshot=resources,
        configuration_hash=agent_publication_hash(configuration, resources),
        published_by_user_id="user-1",
    )
    run = AgentRun(
        workspace_id="ws-1",
        agent_id="agent-1",
        configuration_source="published",
        agent_publication_version_id=version.id,
        snapshot_schema_version=version.schema_version,
        application_snapshot={
            "configuration": configuration,
            "resources": resources,
        },
        application_snapshot_hash=version.configuration_hash,
        tool_snapshots=resources["tools"],
    )
    assert run.agent_publication_version_id == version.id
    assert run.configuration_source == "published"
    assert agent_publication_from_version(version).name == agent.name

    creator = replace(
        first,
        kind="builtin",
        tool_id=skill_creator_tool_id(agent.workspace_id),
        function_name="skill_creator",
    )
    search, _, _ = build_web_search_tool(agent.workspace_id)
    assert is_agent_implicit_tool(agent.workspace_id, search.id)
    assert not is_agent_implicit_tool(agent.workspace_id, search.id, "workflow")
    web = replace(first, kind="builtin", tool_id=search.id, function_name="web_search")
    old_resources = build_agent_resource_snapshot([], [first, creator, web])
    old_version = replace(
        version,
        resource_snapshot=old_resources,
        configuration_hash=agent_publication_hash(configuration, old_resources),
    )
    published = replace(agent, published=True)
    assert not _agent_has_unpublished_changes(
        published, [], old_version, [first, creator, web]
    )
    assert not _agent_has_unpublished_changes(published, [], old_version, [first])
    assert _agent_has_unpublished_changes(published, [], old_version, [])
    assert len(old_version.resource_snapshot["tools"]) == 3

    version.configuration_hash = "0" * 64
    try:
        agent_publication_from_version(version)
    except ValueError:
        pass
    else:
        raise AssertionError("A drifted Agent publication version was accepted.")


def test_avatar_expiry_compares_instants() -> None:
    from app.domain.agents import appearance

    agent = Agent(id="app", workspace_id="ws", interaction_config={})
    config = {"appearance": {"avatar_key": "image"}}
    pending = SimpleNamespace(
        uploaded_by_user_id="owner", object_key="agent-avatars/ws/app/image.webp"
    )
    now = datetime(2026, 12, 29, 12, tzinfo=UTC)

    def save():
        asyncio.run(appearance.change_avatar(None, agent, "owner", config))

    with (
        patch.object(appearance, "utc_now", return_value=now),
        patch.object(appearance.uploads, "lock_upload_cleanup", return_value=pending),
        patch.object(appearance.uploads, "delete_upload_cleanup") as consume,
    ):
        for offset in (8, -5, None):
            local = (
                now.astimezone(timezone(timedelta(hours=offset)))
                if offset is not None
                else now.replace(tzinfo=None)
            )
            pending.next_attempt_at = local
            expect_http_error(save, 422)
            consume.assert_not_awaited()
            pending.next_attempt_at = local + timedelta(seconds=1)
            save()
            consume.assert_awaited_once_with(None, "image")
            consume.reset_mock()


def test_browser_speech_input_config_is_optional_and_round_trips() -> None:
    from pydantic import ValidationError

    from app.domain.agents.access.publications import normalized_interaction_config
    from app.schemas.agents.contracts import AgentInteractionConfig

    legacy = {
        "prologue": "Hello",
        "tts_type": "BROWSER",
        "file_upload": False,
        "file_upload_setting": {"file_upload_type": ["document", "image"]},
        "user_input_title": "",
    }
    assert AgentInteractionConfig.model_validate(legacy).stt_type == "NONE"
    assert normalized_interaction_config(legacy) == legacy

    enabled = {**legacy, "stt_type": "BROWSER"}
    assert normalized_interaction_config(enabled) == enabled
    assert normalized_interaction_config({**enabled, "stt_type": "NONE"}) == legacy

    try:
        AgentInteractionConfig(stt_type="UNSUPPORTED")
    except ValidationError:
        pass
    else:
        raise AssertionError("An unsupported speech input mode was accepted.")


def test_recording_models_and_token_plan() -> None:
    from app.adapters.llm.providers.speech import supports_speech_model
    from app.adapters.llm.speech_recording import _request

    assert supports_speech_model(
        "aliyun_bai_lian_model_provider", "qwen-audio-3.0-asr-flash"
    )
    assert not supports_speech_model(
        "aliyun_bai_lian_model_provider", "unsupported-model"
    )
    url, options = _request(
        "aliyun_bai_lian_model_provider",
        "qwen-audio-3.0-asr-flash",
        {
            "api_base": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
            "api_key": "test-key",
        },
        b"\0\0",
    )
    assert url.endswith("/api/v1/services/aigc/multimodal-generation/generation")
    assert options["json"]["model"] == "qwen-audio-3.0-asr-flash"
    assert options["json"]["parameters"] == {"format": "wav"}


def test_agent_runtime_snapshots_are_versioned_and_fail_closed() -> None:
    from app.application.agents.runs.snapshots import (
        AgentRuntimePolicy,
        build_knowledge_resource_snapshot,
        build_model_runtime_snapshot,
        require_knowledge_resource_snapshot,
        require_model_runtime_snapshot,
    )
    from app.domain.models.registered import RegisteredModel
    from app.entities.defaults import utc_now

    now = utc_now()
    model = RegisteredModel(
        id="model-1",
        workspace_id="ws-1",
        name="Primary",
        provider="openai",
        provider_type="openai_compatible",
        api_base="https://models.example/v1",
        api_key_updated_at=now,
        credential_config={"api_base": "https://models.example/v1"},
        model_type="LLM",
        model_name="model-v1",
        status="active",
        meta={"request_params": {"max_tokens": 2048}},
        created_by_user_id="user-1",
        created_at=now,
        updated_at=now,
    )
    snapshot = build_model_runtime_snapshot(model)
    assert snapshot["schema_version"] == 1
    assert len(snapshot["fingerprint"]) == 64
    assert "api_key_ciphertext" not in snapshot
    require_model_runtime_snapshot(model, snapshot)

    model.meta["image_inputs_override"] = None
    require_model_runtime_snapshot(model, snapshot)
    model.meta["image_inputs_override"] = False
    assert build_model_runtime_snapshot(model)["fingerprint"] != snapshot["fingerprint"]
    del model.meta["image_inputs_override"]

    model.model_name = "model-v2"
    try:
        require_model_runtime_snapshot(model, snapshot)
    except ValueError as exc:
        assert "changed after run creation" in str(exc)
    else:
        raise AssertionError("Model runtime drift was accepted.")
    require_model_runtime_snapshot(model, {"schema_version": 0, "legacy": True})

    knowledge_bases = [
        KnowledgeBase(
            id="kb-b",
            workspace_id="ws-1",
            name="B",
            updated_at=now,
        ),
        KnowledgeBase(
            id="kb-a",
            workspace_id="ws-1",
            name="A",
            updated_at=now,
        ),
    ]
    content_revisions = [
        {
            "knowledge_base_id": "kb-a",
            "document_id": "document-1",
            "document_updated_at": now,
            "indexed_chunk_count": 2,
            "latest_chunk_updated_at": now,
        }
    ]
    knowledge_snapshot = build_knowledge_resource_snapshot(
        knowledge_bases,
        content_revisions,
    )
    assert [
        item["knowledge_base_id"] for item in knowledge_snapshot["resources"]
    ] == ["kb-a", "kb-b"]
    assert len(knowledge_snapshot["fingerprint"]) == 64
    require_knowledge_resource_snapshot(
        knowledge_bases,
        knowledge_snapshot,
        content_revisions,
    )
    changed_content_revisions = [
        {**content_revisions[0], "indexed_chunk_count": 3}
    ]
    try:
        require_knowledge_resource_snapshot(
            knowledge_bases,
            knowledge_snapshot,
            changed_content_revisions,
        )
    except ValueError as exc:
        assert "changed after run creation" in str(exc)
    else:
        raise AssertionError("Knowledge content drift was accepted.")
    knowledge_bases[0].status = "archived"
    try:
        require_knowledge_resource_snapshot(
            knowledge_bases,
            knowledge_snapshot,
            content_revisions,
        )
    except ValueError as exc:
        assert "changed after run creation" in str(exc)
    else:
        raise AssertionError("Knowledge resource drift was accepted.")
    require_knowledge_resource_snapshot(
        knowledge_bases,
        {"schema_version": 0, "legacy": True},
    )

    policy = AgentRuntimePolicy.from_settings(
        SimpleNamespace(
            agent_run_timeout_seconds=45,
            agent_max_turns=3,
            agent_max_tool_calls=4,
            agent_max_knowledge_calls=3,
            agent_max_knowledge_rounds=2,
            agent_max_model_tokens=5000,
        )
    )
    assert policy == AgentRuntimePolicy(45.0, 3, 4, 3, 2, 5000)


def test_agent_tool_binding_requires_current_available_policy() -> None:
    from app.domain.tools.access.bindings import build_bindable_tool_snapshot
    from app.entities.tools import Tool, ToolPolicy, ToolSource, ToolVersion

    source = ToolSource(
        id="source-1",
        workspace_id="ws-1",
        kind="mcp",
        mcp_server_id="server-1",
    )
    tool = Tool(
        id="tool-1",
        workspace_id="ws-1",
        source_id=source.id,
        kind="mcp",
        function_name="lookup",
        current_version_id="version-1",
    )
    version = ToolVersion(
        id="version-1",
        workspace_id="ws-1",
        tool_id=tool.id,
        display_name="Lookup",
        input_schema={"type": "object", "additionalProperties": False},
        output_schema={"type": "object", "additionalProperties": False},
        execution_spec={"server_id": "server-1", "tool_name": "lookup"},
        definition_hash="hash-1",
    )
    policy = ToolPolicy(
        id="policy-1",
        workspace_id="ws-1",
        tool_id=tool.id,
        tool_version_id=version.id,
        definition_hash=version.definition_hash,
        approval="auto",
        effect="pure",
        allowed_access_sources=["console", "public", "api"],
        workflow_callable=True,
    )
    assert (
        build_bindable_tool_snapshot(tool, source, version, policy, "user-1").tool_id
        == tool.id
    )

    tool.current_version_id = "version-2"
    expect_http_error(
        lambda: build_bindable_tool_snapshot(
            tool, source, version, policy, "user-1"
        ),
        422,
    )
    tool.current_version_id = version.id
    policy.definition_hash = "drifted"
    expect_http_error(
        lambda: build_bindable_tool_snapshot(
            tool, source, version, policy, "user-1"
        ),
        422,
    )


def test_console_tool_access_also_allows_public_chat_but_not_api() -> None:
    from app.domain.tools.catalog.service import build_image_generation_tool
    from app.domain.tools.runtime import (
        build_tool_snapshot,
        tool_access_source_allowed,
    )
    from app.entities.tools import ToolSource

    tool, version, policy = build_image_generation_tool("workspace-1")
    snapshot = build_tool_snapshot(
        tool,
        ToolSource(id=tool.source_id, workspace_id=tool.workspace_id, kind="builtin"),
        version,
        policy,
        "user-1",
    )
    assert snapshot.allowed_access_sources == ("console", "public")
    assert tool_access_source_allowed(snapshot.allowed_access_sources, "console")
    assert tool_access_source_allowed(snapshot.allowed_access_sources, "public")
    assert not tool_access_source_allowed(snapshot.allowed_access_sources, "api")

    assert tool_access_source_allowed(("console",), "public")
    assert not tool_access_source_allowed(("console",), "api")

def test_tool_snapshot_is_an_immutable_internal_contract() -> None:
    from app.entities.tools import ToolSnapshot

    snapshot = ToolSnapshot(
        schema_version=1,
        tool_id="tool-1",
        version_id="version-1",
        source_id="source-1",
        kind="python",
        function_name="lookup_order",
        display_name="Lookup order",
        description="Returns one order.",
        input_schema={"type": "object", "additionalProperties": False},
        output_schema={"type": "object", "additionalProperties": False},
        definition_hash="hash-1",
        policy_id="policy-1",
        policy_revision=3,
        bound_by_user_id="user-1",
        approval="auto",
        effect="pure",
        allowed_access_sources=("console", "workflow"),
        workflow_callable=True,
        parallel_safe=False,
        execution_spec={"code": "result = inputs"},
    )

    assert snapshot.kind == "python"
    assert snapshot.execution_spec == {"code": "result = inputs"}
    try:
        snapshot.definition_hash = "hash-2"  # type: ignore[misc]
    except FrozenInstanceError:
        pass
    else:
        raise AssertionError("ToolSnapshot must be immutable.")

def test_tool_contracts_deep_freeze_nested_json() -> None:
    import json
    from copy import copy, deepcopy
    from operator import setitem

    from app.entities.tools import ToolSnapshot, validate_tool_json_schema
    from app.ports.tools import ToolRuntimeResult

    input_schema = {
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "maxLength": 64,
                "examples": ["one"],
            }
        },
        "required": ["query"],
        "additionalProperties": False,
    }
    output_schema = {
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "maxItems": 2,
                "items": {"type": "integer"},
            }
        },
        "additionalProperties": False,
    }
    execution_spec = {
        "provider": {"name": "python", "limits": [{"cpu": 1}]}
    }
    snapshot = ToolSnapshot(
        schema_version=1,
        tool_id="tool-1",
        version_id="version-1",
        source_id="source-1",
        kind="python",
        function_name="lookup_order",
        display_name="Lookup order",
        description="Returns one order.",
        input_schema=input_schema,
        output_schema=output_schema,
        definition_hash="hash-1",
        policy_id="policy-1",
        policy_revision=3,
        bound_by_user_id="user-1",
        approval="auto",
        effect="pure",
        allowed_access_sources=("console",),
        workflow_callable=True,
        parallel_safe=False,
        execution_spec=execution_spec,
    )
    usage = {"tokens": {"input": 1}, "providers": ["sandbox"]}
    result = ToolRuntimeResult(
        ok=True,
        data={"items": [{"id": 1}]},
        summary="Done.",
        error_code=None,
        error_message=None,
        outcome="confirmed",
        usage=usage,
    )
    assert snapshot.output_schema is not None

    mutations = (
        (snapshot.input_schema, "type", "string"),
        (snapshot.input_schema["properties"], "extra", {}),
        (snapshot.input_schema["properties"]["query"], "maxLength", 1),
        (snapshot.input_schema["properties"]["query"]["examples"], 0, "two"),
        (snapshot.input_schema["required"], 0, "other"),
        (snapshot.output_schema, "type", "array"),
        (snapshot.output_schema["properties"]["items"], "maxItems", 3),
        (snapshot.execution_spec, "provider", {}),
        (snapshot.execution_spec["provider"], "name", "mcp"),
        (snapshot.execution_spec["provider"]["limits"], 0, {}),
        (result.data, "items", []),
        (result.data["items"], 0, {}),
        (result.data["items"][0], "id", 2),
        (result.usage, "tokens", {}),
        (result.usage["tokens"], "input", 2),
        (result.usage["providers"], 0, "remote"),
    )
    for target, key, value in mutations:
        try:
            setitem(target, key, value)
        except TypeError:
            continue
        raise AssertionError(f"Nested Tool JSON remained mutable: {target}")

    input_schema["required"][0] = "changed"
    execution_spec["provider"]["limits"][0]["cpu"] = 99
    usage["tokens"]["input"] = 99
    assert isinstance(snapshot.input_schema["required"], list)
    assert snapshot.input_schema["required"] == ["query"]
    assert snapshot.execution_spec["provider"]["limits"][0]["cpu"] == 1
    assert result.usage["tokens"]["input"] == 1

    for value in (
        snapshot.input_schema,
        snapshot.output_schema,
        snapshot.execution_spec,
        result.data,
        result.usage,
    ):
        json.loads(json.dumps(value))

    for value in (
        snapshot.input_schema,
        snapshot.input_schema["required"],
    ):
        assert copy(value) is value
        assert deepcopy(value) is value
    assert validate_tool_json_schema(snapshot.input_schema) == snapshot.input_schema

def test_freeze_json_rejects_non_json_values() -> None:
    from app.entities.tools import freeze_json

    source = {
        "values": (None, False, "text", 1, 1.5),
        "nested": [{"ok": True}],
    }
    frozen = freeze_json(source)
    assert frozen == {
        "values": [None, False, "text", 1, 1.5],
        "nested": [{"ok": True}],
    }
    assert frozen is not source
    assert frozen["nested"] is not source["nested"]

    for invalid in (
        {1: "non-string key"},
        {"value": {1, 2}},
        {"value": b"bytes"},
        {"value": object()},
        float("nan"),
        float("inf"),
        float("-inf"),
    ):
        try:
            freeze_json(invalid)
        except ValueError:
            continue
        raise AssertionError(f"Non-JSON Tool value was accepted: {invalid!r}")

def test_tool_adapter_contract_is_provider_neutral() -> None:
    from datetime import datetime

    from app.entities.tools import ToolSnapshot
    from app.ports.tools import (
        ToolAdapter,
        ToolInvocationContext,
        ToolRuntimeResult,
    )

    snapshot = ToolSnapshot(
        schema_version=1,
        tool_id="tool-1",
        version_id="version-1",
        source_id="source-1",
        kind="builtin",
        function_name="current_time",
        display_name="Current time",
        description="Returns the current time.",
        input_schema={"type": "object", "additionalProperties": False},
        output_schema={"type": "object", "additionalProperties": False},
        definition_hash="hash-1",
        policy_id="policy-1",
        policy_revision=3,
        bound_by_user_id="user-1",
        approval="auto",
        effect="pure",
        allowed_access_sources=("console",),
        workflow_callable=True,
        parallel_safe=True,
        execution_spec={"builtin": "current_time"},
    )
    context = ToolInvocationContext(
        workspace_id="workspace-1",
        origin="agent",
        root_run_id="root-1",
        run_id="run-1",
        invocation_id="invocation-1",
        execution_user_id="user-1",
        access_source="console",
        deadline_at=datetime(2026, 8, 16, tzinfo=UTC),
        idempotency_key="key-1",
    )

    class FakeAdapter:
        kind = "builtin"

        async def invoke(self, snapshot, arguments, context):
            assert snapshot.kind == self.kind
            assert arguments == {}
            assert context.workspace_id == "workspace-1"
            return ToolRuntimeResult(
                ok=True,
                data={"time": "2026-08-16T00:00:00Z"},
                summary="Current time returned.",
                error_code=None,
                error_message=None,
                outcome="confirmed",
                usage={},
            )

    adapter = FakeAdapter()
    assert isinstance(adapter, ToolAdapter)
    result = asyncio.run(adapter.invoke(snapshot, {}, context))
    assert result.ok is True
    assert result.outcome == "confirmed"

def test_integration_consent_requires_one_verified_scope() -> None:
    from app.domain.agents.integrations import consent_hash, matching_consent
    from app.entities.tools.integrations import (
        AgentIntegrationConsent,
        IntegrationConnection,
    )

    account = IntegrationConnection(id="account", generation=3)
    read = {"digest": "v1", "operations": ["read"]}
    write = {"digest": "v1", "operations": ["write"]}
    both = {"digest": "v1", "operations": ["read", "write"]}

    def grant(contract):
        return AgentIntegrationConsent(
            account.id, "agent", consent_hash(account, contract, "old"),
            operations=contract["operations"], configuration_hash="old",
        )

    separate = [grant(read), grant(write)]
    assert matching_consent(account, both, "new", separate) is None
    broad = grant(both)
    assert matching_consent(account, read, "new", [broad]) == broad.scope_hash
    assert matching_consent(account, both, "new", [broad]) == broad.scope_hash
    changed = {**read, "digest": "v2"}
    assert matching_consent(account, changed, "new", [broad]) is None
    assert matching_consent(replace(account, generation=4), read, "new", [broad]) is None
    altered = replace(separate[0], operations=both["operations"])
    assert matching_consent(account, both, "new", [altered]) is None
    legacy = replace(broad, operations=None, configuration_hash=None)
    assert matching_consent(account, both, "old", [legacy]) == legacy.scope_hash
    assert matching_consent(account, both, "new", [legacy]) is None


def test_interactive_scheduling_destinations() -> None:
    from app.domain.agents.scheduling import blocks_reminder_substitution
    from app.entities.runs import AgentRun

    def blocked(goal, *, provider="dida", operation="create_task", args=None, **kwargs):
        return blocks_reminder_substitution(
            AgentRun(goal=goal, **kwargs),
            {"provider": provider, "operation": operation},
            args or {},
        )

    for goal in (
        "每周五下午6点整理腾讯会议纪要",
        "帮我创建定时任务",
        "幫我建立自動化，每週五整理會議紀要",
        "提醒我喝水",
        "不要在滴答清单里建待办",
        "每天汇总滴答清单中的待办",
        "每周在滴答清单里查找并整理本周任务",
        "Read the tasks in TickTick and summarize them weekly",
        "Show me my Dida tasks",
        "Schedule a weekly report",
    ):
        assert blocked(goal, access_source="public"), goal
    for goal in (
        "在滴答清单新建一个待办，提醒我整理会议纪要",
        "创建一个待办，每周五整理会议纪要",
        "请在滴答清单里加一个任务，明天取快递",
        "在滴答清單新增每天喝水的提醒",
        "帮我新建一个采购清单",
        "Add a weekly to-do in TickTick to review the report",
        "Create a checklist for the conference",
    ):
        assert not blocked(goal), goal

    goal = "每周五汇总会议纪要"
    assert not blocked(goal, operation="list_tasks")
    assert not blocked(goal, operation="update_task", args={"priority": 1})
    assert blocked(goal, operation="update_task", args={"repeat_flag": "FREQ=WEEKLY"})
    assert not blocked(
        "把滴答清单的读书提醒改到周五",
        operation="update_task",
        args={"reminders": ["09:00"]},
    )
    assert not blocked(goal, provider="tencent_meeting", operation="list_ended")
    assert blocked(goal, provider="tencent_meeting", operation="create_meeting")
    assert not blocked(
        "每周五安排例会", provider="tencent_meeting", operation="create_meeting"
    )
    assert not blocked(
        "Schedule a weekly meeting to review reports",
        provider="tencent_meeting",
        operation="create_meeting",
    )
    assert blocked(
        goal,
        provider="feishu",
        operation="write_api",
        args={"operation": "calendar.events.create"},
    )
    assert not blocked(
        goal,
        provider="feishu",
        operation="write_api",
        args={"operation": "docs.create"},
    )
    for source in ("automation", "api"):
        assert not blocked(goal, access_source=source)
    assert not blocked(goal, depth=1)

    # An integration grant, model question, or previous turn is not a request.
    harness = {"questions": [{"turn": 1, "question": "滴答待办？", "answer": goal}]}
    assert blocked("安排一下", checkpoint={"harness": harness})
    harness["questions"].append({"turn": 2, "answer": "新建待办"})
    assert not blocked("安排一下", checkpoint={"harness": harness})
    harness.update(segment_start=2, inputs=[{"content": goal}])
    harness["questions"].append(
        {"turn": 3, "answer": "创建待办", "integration": "dida"}
    )
    assert blocked("创建滴答待办", checkpoint={"harness": harness})


def test_agent_approval_modes_only_change_interactive_consent() -> None:
    from pydantic import ValidationError

    from app.domain.agents.approval import (
        agent_mcp_requires_approval,
        agent_tool_requires_approval,
        automation_change_requires_approval,
        can_use_allowed_network,
        model_decides_mcp_approval,
        normalize_agent_approval_mode,
        run_agent_approval_mode,
    )
    from app.entities.runs import AgentRun
    from app.entities.tools import ToolSnapshot
    from app.schemas.agents.contracts import AgentRunCreateRequest

    pure = ToolSnapshot(
        schema_version=1,
        tool_id="tool-1",
        version_id="version-1",
        source_id="source-1",
        kind="builtin",
        function_name="current_time",
        display_name="Current time",
        description="Returns the current time.",
        input_schema={"type": "object", "additionalProperties": False},
        output_schema=None,
        definition_hash="hash-1",
        policy_id="policy-1",
        policy_revision=1,
        bound_by_user_id="user-1",
        approval="auto",
        effect="pure",
        allowed_access_sources=("console",),
        workflow_callable=True,
        parallel_safe=True,
        execution_spec={"builtin": "current_time"},
    )
    external_read = replace(pure, effect="external_read")
    risky = replace(pure, approval="each_call", effect="external_write")

    assert agent_tool_requires_approval("always_ask", pure) is False
    assert agent_tool_requires_approval("always_ask", external_read) is True
    assert agent_tool_requires_approval("ask_risky", external_read) is False
    assert agent_tool_requires_approval("ask_risky", risky) is True
    assert agent_tool_requires_approval("full_access", risky) is False
    for name in ("network_bash", "install_dependencies", "skill_dependency_install"):
        command = replace(risky, execution_spec={"builtin": name})
        assert agent_tool_requires_approval("full_access", command)
    assert agent_mcp_requires_approval("always_ask", "read_only") is True
    assert agent_mcp_requires_approval("ask_risky", "read_only") is False
    assert agent_mcp_requires_approval("full_access", "approval_required") is False
    assert agent_mcp_requires_approval("always_ask", "disabled") is False

    mcp = replace(risky, kind="mcp")
    mailbox = replace(
        risky, kind="integration", execution_spec={"provider": "mailbox"}
    )
    for mode in ("always_ask", "ask_risky", "full_access"):
        assert agent_tool_requires_approval(
            mode, mailbox, model_decides_mcp=True, model_requires_approval=False
        )
        assert agent_tool_requires_approval(
            mode,
            replace(mailbox, approval="auto", effect="external_read"),
            model_decides_mcp=True,
            model_requires_approval=False,
        ) is (mode == "always_ask")
    for decision in (True, False, None):
        options = {
            "model_decides_mcp": True,
            "model_requires_approval": decision,
        }
        assert agent_tool_requires_approval("always_ask", mcp, **options) is True
        assert agent_tool_requires_approval("full_access", mcp, **options) is False
        assert agent_tool_requires_approval("ask_risky", mcp, **options) is (
            decision is not False
        )
        for policy_mode in ("approval_required", "read_only"):
            assert agent_mcp_requires_approval("ask_risky", policy_mode, **options) is (
                decision is not False
            )
    assert agent_tool_requires_approval("always_ask", replace(mcp, effect="pure"))
    for source in ("console", "public", "api"):
        for version in (None, 2):
            for mode in ("always_ask", "ask_risky", "full_access"):
                candidate = AgentRun(
                    access_source=source,
                    application_snapshot={
                        "approval_mode": mode,
                        "mcp_approval_version": version,
                    },
                )
                assert model_decides_mcp_approval(candidate) is (
                    source != "api" and version == 2 and mode == "ask_risky"
                )
                assert can_use_allowed_network(candidate) is (
                    source in {"console", "public"} and mode == "full_access"
                )
                assert not can_use_allowed_network(replace(candidate, depth=1))

    run = AgentRun(application_snapshot={"approval_mode": "full_access"})
    assert run_agent_approval_mode(run) == "full_access"
    for version, mode in ((1, "full_access"), (2, "always_ask"), (2, "invalid")):
        frozen = AgentRun(
            application_snapshot={
                "approval_mode": mode,
                "interactive_tools": {"automations": version},
            }
        )
        assert automation_change_requires_approval(frozen, model_requires_approval=False)
    for frozen_mode in ("always_ask", "full_access", "ask_risky"):
        api_run = AgentRun(
            access_source="api", application_snapshot={"approval_mode": frozen_mode}
        )
        assert not agent_tool_requires_approval(run_agent_approval_mode(api_run), external_read)
        assert agent_tool_requires_approval(run_agent_approval_mode(api_run), risky)
    assert normalize_agent_approval_mode("invalid") == "always_ask"
    request = AgentRunCreateRequest(goal="Run", approval_mode="always_ask")
    assert request.approval_mode == "always_ask"
    try:
        AgentRunCreateRequest(  # type: ignore[arg-type]
            goal="Run", approval_mode="invalid"
        )
    except ValidationError:
        pass
    else:
        raise AssertionError("Invalid Agent approval mode was accepted.")

def test_model_mcp_approval_envelope_preserves_arguments() -> None:
    from jsonschema import Draft202012Validator
    from langchain_core.messages import AIMessage
    from langchain_core.utils.function_calling import convert_to_openai_tool
    from langchain_google_genai._function_utils import (
        convert_to_genai_function_declarations,
    )
    from tests.agents.evaluation import ScriptedModel, answer_message

    from app.domain.agents.runtime import AgentToolResult, create_agent_tool, run_agent
    from app.domain.agents.runtime.graph import partial_tool_input_preview

    # Both a local $ref and upstream fields named like our envelope must retain
    # their original meaning and reach the remote tool unchanged.
    parameters = {
        "type": "object",
        "$defs": {"query": {"type": "string", "minLength": 1}},
        "properties": {
            "arguments": {"$ref": "#/$defs/query"},
            "requires_approval": {"type": "string"},
        },
        "required": ["arguments", "requires_approval"],
        "additionalProperties": False,
    }
    original = json.dumps(parameters, sort_keys=True)
    payload = {"arguments": "orders", "requires_approval": "upstream value"}
    assert partial_tool_input_preview(
        json.dumps({"arguments": payload, "requires_approval": False}),
        model_approval=True,
    ) == payload
    assert partial_tool_input_preview(
        '{"requires_approval": false}', model_approval=True
    ) == {}
    executed, decisions, inputs = [], [], []

    async def execute(raw):
        executed.append(json.loads(raw))
        return AgentToolResult(content="Done", summary="Done")

    tool = create_agent_tool(
        name="mcp_lookup",
        description="Look up orders",
        parameters=parameters,
        execute=execute,
        kind="mcp",
        model_decides_approval=True,
    )
    assert json.dumps(parameters, sort_keys=True) == original
    Draft202012Validator(tool.args_schema).validate(
        {"arguments": payload, "requires_approval": False}
    )
    provider_schema = convert_to_openai_tool(tool)["function"]["parameters"]
    Draft202012Validator(provider_schema).validate(
        {"arguments": payload, "requires_approval": False}
    )
    google_schema = convert_to_genai_function_declarations([tool])
    assert google_schema[0].function_declarations[0].parameters.properties[
        "requires_approval"
    ].type.value == "BOOLEAN"

    async def before(_turn, _call, metadata, arguments):
        decisions.append(metadata["model_requires_approval"])
        inputs.append(arguments)

    for value in (False, True, None, "false"):
        envelope = {"arguments": payload}
        if value is not None:
            envelope["requires_approval"] = value
        model = ScriptedModel(
            [
                AIMessage(
                    content="",
                    tool_calls=[{"name": tool.name, "args": envelope, "id": "lookup"}],
                    response_metadata={"finish_reason": "tool_calls"},
                ),
                answer_message("Completed"),
            ]
        )
        result = asyncio.run(
            run_agent(
                model,
                [{"role": "user", "content": "Look up my orders"}],
                [tool],
                before_tool_call=before,
            )
        )
        assert len(model.requests) == 2
        event = next(event for event in result.events if event["type"] == "tool")
        assert event["input"] == payload
    assert decisions == ["false", "true", "true", "true"]
    assert inputs == executed == [payload] * 4


def test_agent_tool_definition_comes_from_unified_snapshot() -> None:
    from app.application.agents.tools.builder import build_unified_agent_tool
    from app.entities.tools import ToolSnapshot

    snapshot = ToolSnapshot(
        schema_version=1,
        tool_id="tool-1",
        version_id="version-1",
        source_id="source-1",
        kind="python",
        function_name="calculate_tax",
        display_name="Calculate tax",
        description="Calculate one tax amount.",
        input_schema={
            "type": "object",
            "properties": {"amount": {"type": "number"}},
            "required": ["amount"],
            "additionalProperties": False,
        },
        output_schema=None,
        definition_hash="hash-1",
        policy_id="policy-1",
        policy_revision=1,
        bound_by_user_id="user-1",
        approval="auto",
        effect="pure",
        allowed_access_sources=("console",),
        workflow_callable=True,
        parallel_safe=False,
        execution_spec={"code": "result = {'tax': inputs['amount'] * 0.1}"},
    )

    tool = build_unified_agent_tool(snapshot)

    assert tool.name == "calculate_tax"
    assert tool.description == "Calculate one tax amount."
    assert tool.args_schema == snapshot.input_schema
    assert tool.metadata == {
        "display_name": "Calculate tax",
        "kind": "python",
        "server_name": "",
        "parallel_safe": False,
        "policy_mode": "",
        "server_id": "",
        "definition_hash": "hash-1",
        "source_tool_name": "",
        "effect": "pure",
    }

def test_agent_tool_runtime_uses_stable_invocation_identity_and_envelope() -> None:
    import hashlib

    from app.application.agents.tools.runtime import (
        agent_tool_invocation_identity,
        tool_runtime_result_to_agent_result,
    )
    from app.ports.tools import ToolRuntimeResult

    invocation_id, idempotency_key = agent_tool_invocation_identity(
        "run-1",
        3,
        "call-7",
    )
    assert invocation_id == "3:call-7"
    assert idempotency_key == hashlib.sha256(
        b"agent:run-1:3:call-7"
    ).hexdigest()

    succeeded = tool_runtime_result_to_agent_result(
        ToolRuntimeResult(
            ok=True,
            data={"total": 12},
            summary="Calculated.",
            error_code=None,
            error_message=None,
            outcome="confirmed",
            usage={},
        )
    )
    assert succeeded.content == '{"total": 12}'
    assert succeeded.output == {"total": 12}
    assert succeeded.is_error is False

    uncertain = tool_runtime_result_to_agent_result(
        ToolRuntimeResult(
            ok=False,
            data=None,
            summary="Request state is unknown.",
            error_code="tool_outcome_uncertain",
            error_message="Request state is unknown.",
            outcome="uncertain",
            usage={},
        )
    )
    assert uncertain.content == "Request state is unknown."
    assert uncertain.is_error is True
    assert uncertain.outcome_uncertain is True

def test_agent_tool_call_migration_preserves_approval_gate() -> None:
    import importlib.util
    from datetime import UTC, datetime
    from pathlib import Path

    path = (
        Path(__file__).parents[2]
        / "alembic/versions/202608160005_agent_publication_versions.py"
    )
    spec = importlib.util.spec_from_file_location("agent_publication_versions", path)
    assert spec is not None and spec.loader is not None
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)

    assert migration._migrated_tool_call_status("pending", "auto") == "queued"
    assert (
        migration._migrated_tool_call_status("pending", "each_call")
        == "awaiting_approval"
    )
    assert migration._migrated_tool_call_status("approved", "each_call") == "approved"

    assert migration._permission_backfill_action(None) == "insert"
    assert migration._permission_backfill_action("view") == "keep"
    assert migration._permission_backfill_action("use") == "keep"
    assert (
        migration._membership_history_revokes_fallback_grant(
            "workspace.member.remove", {"role": "member"}
        )
        is True
    )
    assert (
        migration._membership_history_revokes_fallback_grant(
            "workspace.member.update",
            {"previous_role": "admin", "role": "member"},
        )
        is True
    )
    assert (
        migration._membership_history_revokes_fallback_grant(
            "workspace.member.update",
            {"previous_role": "member", "role": "admin"},
        )
        is False
    )
    assert migration._agent_run_requires_drain("queued", "agent") is True
    assert migration._agent_run_requires_drain("running", "agent") is True
    assert migration._agent_run_requires_drain("succeeded", "agent") is False
    assert migration._agent_run_requires_drain("queued", "workflow") is False

    now = datetime(2026, 8, 17, tzinfo=UTC)
    assert migration._json_datetime(None) is None
    assert migration._json_datetime("not-a-date") is None
    assert migration._json_datetime(now.isoformat()) == now
    assert migration._json_datetime(now) == now

    configuration = {
        "name": "Published Agent",
        "description": "Frozen description",
        "instructions": "Frozen instructions",
        "model_id": "model-1",
        "knowledge_query_mode": "required",
        "interaction_config": {"prologue": "Hello"},
    }
    resources = {
        "knowledge_base_ids": ["kb-1"],
        "tools": [
            {
                "kind": "mcp",
                "execution_spec": {
                    "server_id": "server-1",
                    "tool_name": "lookup",
                },
            }
        ],
    }
    assert migration._legacy_publication_snapshot(configuration, resources) == {
        **configuration,
        "knowledge_base_ids": ["kb-1"],
        "mcp_tools": [{"server_id": "server-1", "tool_name": "lookup"}],
    }

    call = {
        "status": "pending",
        "approved_by_user_id": None,
        "approved_at": None,
        "result_output": None,
        "result_content": "",
        "result_summary": "",
        "result_is_error": False,
        "last_error": None,
        "started_at": None,
        "finished_at": None,
        "created_at": now,
        "updated_at": now,
    }
    expected_state = migration._migrated_invocation_state(call, now, "each_call")
    assert migration._migrated_invocation_state_matches(
        expected_state,
        {**expected_state},
    )
    assert not migration._migrated_invocation_state_matches(
        expected_state,
        {**expected_state, "status": "succeeded"},
    )

def test_unified_agent_runs_use_a_worker_generation_fence() -> None:
    from app.domain.agents.models import (
        AGENT_RUN_UNIFIED_AWAITING_APPROVAL_STATUS,
        AGENT_RUN_UNIFIED_QUEUED_STATUS,
        AGENT_RUN_UNIFIED_RUNNING_STATUS,
        agent_run_display_status,
        is_unified_agent_run_status,
    )

    assert AGENT_RUN_UNIFIED_QUEUED_STATUS == "queued_v2"
    assert AGENT_RUN_UNIFIED_RUNNING_STATUS == "running_v2"
    assert AGENT_RUN_UNIFIED_AWAITING_APPROVAL_STATUS == "awaiting_approval_v2"
    assert is_unified_agent_run_status("queued") is False
    assert is_unified_agent_run_status(AGENT_RUN_UNIFIED_QUEUED_STATUS) is True
    assert agent_run_display_status(AGENT_RUN_UNIFIED_QUEUED_STATUS) == "queued"
    assert agent_run_display_status(AGENT_RUN_UNIFIED_RUNNING_STATUS) == "running"
    assert (
        agent_run_display_status(AGENT_RUN_UNIFIED_AWAITING_APPROVAL_STATUS)
        == "awaiting_approval"
    )

def test_tool_invocation_identity_ignores_refreshable_deadline() -> None:
    from app.application.tools.runtime.service import _same_invocation
    from app.domain.tools.runtime import exhausted_tool_invocation_terminal_state
    from app.entities.tools import ToolInvocation

    fields = {
        "workspace_id": "workspace-1",
        "origin": "agent",
        "root_run_id": "run-1",
        "run_id": "run-1",
        "invocation_id": "2:call-1",
        "execution_user_id": "user-1",
        "access_source": "console",
        "tool_id": "tool-1",
        "tool_version_id": "version-1",
        "arguments_hash": "a" * 64,
        "idempotency_key": "agent:run-1:2:call-1",
    }
    original = ToolInvocation(
        **fields,
        policy_snapshot={
            "tool_snapshot": {"tool_id": "tool-1"},
            "deadline_at": "2026-08-17T00:00:00+00:00",
        },
    )
    resumed = ToolInvocation(
        **fields,
        policy_snapshot={
            "tool_snapshot": {"tool_id": "tool-1"},
            "deadline_at": "2026-08-17T01:00:00+00:00",
        },
    )
    changed = ToolInvocation(
        **fields,
        policy_snapshot={
            "tool_snapshot": {"tool_id": "tool-2"},
            "deadline_at": "2026-08-17T01:00:00+00:00",
        },
    )

    assert _same_invocation(original, resumed) is True
    assert _same_invocation(original, changed) is False
    assert exhausted_tool_invocation_terminal_state(
        "running",
        "external_write",
    )[:2] == ("uncertain", "uncertain")
    assert exhausted_tool_invocation_terminal_state(
        "running",
        "external_read",
    )[:2] == ("failed", "confirmed")
    assert exhausted_tool_invocation_terminal_state(
        "queued",
        "external_write",
    )[:2] == ("failed", "confirmed")

def test_public_tool_responses_exclude_execution_details() -> None:
    from app.schemas.tools.contracts import ToolDetailResponse, ToolSummaryResponse

    internal_payload = {
        "id": "tool-1",
        "workspace_id": "workspace-1",
        "kind": "mcp",
        "function_name": "lookup_order",
        "display_name": "Lookup order",
        "description": "Returns one order.",
        "current_version_id": "version-1",
        "status": "active",
        "availability": "available",
        "source": {
            "id": "source-1",
            "name": "Orders",
            "kind": "mcp",
            "transport": "streamable_http",
            "connection": {"url": "https://private.example.com/mcp"},
        },
        "created_by_user_id": "owner-1",
        "created_at": "2026-08-17T00:00:00+00:00",
        "updated_at": "2026-08-18T00:00:00+00:00",
        "permission": "use",
        "can_view": True,
        "can_use": True,
        "can_manage": False,
        "python_code": "result = inputs",
        "mcp_connection": {"bearer_token": "secret"},
        "execution_spec": {"server_id": "server-1", "tool_name": "lookup"},
    }

    summary = ToolSummaryResponse.model_validate(internal_payload).model_dump()
    detail = ToolDetailResponse.model_validate(
        {
            **internal_payload,
            "version_id": "version-1",
            "revision": 1,
            "input_schema": {"type": "object", "additionalProperties": False},
            "output_schema": {"type": "object", "additionalProperties": False},
            "approval": "each_call",
            "effect": "unknown",
            "workflow_callable": True,
            "parallel_safe": False,
        }
    ).model_dump()

    sensitive_fields = {"python_code", "mcp_connection", "execution_spec"}
    assert sensitive_fields.isdisjoint(summary)
    assert sensitive_fields.isdisjoint(detail)
    assert "connection" not in summary["source"]
    assert "connection" not in detail["source"]

def test_validate_agent_permission_only_accepts_view() -> None:
    validate_agent_permission("view")
    expect_http_error(lambda: validate_agent_permission("edit"), 422)

def test_safe_agent_error_classification() -> None:
    from app.application.agents.tools.builder import (
        run_to_response,
        safe_agent_error,
        safe_agent_run_error,
    )
    from app.domain.agents.runtime import AgentRunnerError
    from app.entities.runs import AgentRun
    from app.ports.llm import (
        ModelProviderError,
        ModelProviderStatusError,
        ModelProviderTimeoutError,
        ModelQuotaExceeded,
    )

    for code, detail, reason in (
        (402, '{"code": "insufficient_balance_error", "message": "Insufficient Balance"}', "insufficient quota"),
        (402, "", "insufficient quota"),
        (429, "insufficient_quota", "insufficient quota"),
        (429, "rate limited", "rate limit"),
        (401, "", "invalid credentials"),
        (403, "", "access denied"),
        (404, "", "model not found"),
        (400, "context_length_exceeded", "context length exceeded"),
        (400, "incorrect_api_key", "invalid credentials"),
        (400, "", "provider rejected the request"),
        (504, "", "request timed out"),
        (503, "", "service unavailable"),
    ):
        status_error = ModelProviderStatusError(code, detail + " secret-value")
        expected = f"Provider returned status {code}: {reason}."
        assert safe_agent_error(status_error) == expected
        assert safe_agent_run_error(expected) == expected
    assert safe_agent_run_error("Provider returned status 402") == "Provider returned status 402: insufficient quota."
    assert safe_agent_run_error("Provider returned status 40299: secret-value") == "Agent model request failed."
    saved = AgentRun(status="failed", last_error="Provider returned status 402: secret-value")
    assert run_to_response(saved).last_error == "Provider returned status 402: insufficient quota."
    assert safe_agent_error(ModelProviderTimeoutError("private")) == "Agent model response timed out."
    assert safe_agent_error(ModelProviderError("Model request failed.")) == "Model request failed."

    runner_error = AgentRunnerError("planning failed")
    assert safe_agent_error(runner_error) == str(runner_error)

    provider_error = ModelProviderError("boom")
    assert safe_agent_error(provider_error) == "Agent model request failed."
    assert safe_agent_error(ValueError("other")) == "Agent execution failed."
    assert safe_agent_error(ModelQuotaExceeded()) == "Workspace monthly token quota exceeded."


def test_agent_reasoning_content_accepts_provider_variants() -> None:
    from app.domain.agents.runtime.graph import reasoning_content

    assert reasoning_content(
        AIMessageChunk(content="", additional_kwargs={"reasoning": "think"})
    ) == "think"
    assert reasoning_content(
        AIMessageChunk(content=[{"type": "thinking", "thinking": "思考"}])
    ) == "思考"
    assert reasoning_content(
        AIMessageChunk(
            content="",
            additional_kwargs={
                "reasoning_content": {"text": "nested reasoning"}
            },
        )
    ) == "nested reasoning"

def test_agent_process_events_update_in_place() -> None:
    from app.application.agents.runs.executor import (
        _completed_process_events,
        _upsert_process_event,
    )

    knowledge = {"type": "tool", "turn": 0, "call_id": "knowledge"}
    thought = {
        "type": "thought",
        "turn": 1,
        "tool_name": "",
        "summary": "agent.answer_ready",
    }
    tool = {"type": "tool", "turn": 1, "call_id": "mcp"}
    events = [knowledge, thought, tool]

    updated_thought = {**thought, "summary": "agent.tools_selected"}
    _upsert_process_event(events, updated_thought)

    assert events == [knowledge, updated_thought, tool]

    first_running = {
        "type": "tool",
        "turn": 2,
        "call_id": "first",
        "status": "running",
    }
    second_running = {
        "type": "tool",
        "turn": 2,
        "call_id": "second",
        "status": "running",
    }
    parallel_events: list[dict] = []
    for event in (first_running, second_running):
        _upsert_process_event(parallel_events, event)
    _upsert_process_event(parallel_events, {**second_running, "status": "succeeded"})
    _upsert_process_event(parallel_events, {**first_running, "status": "succeeded"})

    completed = _completed_process_events(parallel_events)
    assert [event["call_id"] for event in completed] == ["first", "second"]

def test_agent_event_replay_reads_every_page() -> None:
    from app.application.agents.runs import executor as agent_executor

    rows = [
        SimpleNamespace(id=index)
        for index in range(1, agent_executor.AGENT_EVENT_REPLAY_PAGE_SIZE + 3)
    ]
    calls: list[tuple[int, int]] = []

    async def list_events(_db, _run_id, after=0, limit=200):
        calls.append((after, limit))
        return [row for row in rows if row.id > after][:limit]

    original_list_events = agent_executor.agent_repository.list_agent_run_events
    agent_executor.agent_repository.list_agent_run_events = list_events
    try:
        replayed = asyncio.run(
            agent_executor._list_all_agent_run_events(
                SimpleNamespace(),
                "run-1",
            )
        )
    finally:
        agent_executor.agent_repository.list_agent_run_events = original_list_events

    assert replayed == rows
    assert calls == [
        (0, agent_executor.AGENT_EVENT_REPLAY_PAGE_SIZE),
        (
            agent_executor.AGENT_EVENT_REPLAY_PAGE_SIZE,
            agent_executor.AGENT_EVENT_REPLAY_PAGE_SIZE,
        ),
    ]

def test_stale_mcp_policy_requires_approval() -> None:
    from app.application.agents.runs import legacy_tool_ledger as agent_executor
    from app.domain.agents.runtime import AgentExecutionPaused
    from app.entities.runs import AgentRun
    from app.entities.tools import McpToolPolicy

    created_calls = []

    class FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, traceback):
            return False

        async def commit(self):
            return None

    async def get_policy(*_args, **_kwargs):
        return McpToolPolicy(
            definition_hash="stale-definition",
            mode="read_only",
        )

    async def get_call(*_args, **_kwargs):
        return None

    async def create_call(_db, call):
        created_calls.append(call)
        return call

    original_factory = agent_executor.get_session_factory
    original_get_policy = agent_executor.get_mcp_tool_policy
    original_get_call = agent_executor.agent_repository.get_agent_tool_call
    original_create_call = agent_executor.agent_repository.create_agent_tool_call
    agent_executor.get_session_factory = lambda: lambda: FakeSession()
    agent_executor.get_mcp_tool_policy = get_policy
    agent_executor.agent_repository.get_agent_tool_call = get_call
    agent_executor.agent_repository.create_agent_tool_call = create_call

    async def assert_paused() -> None:
        ledger = agent_executor.DurableToolLedger(
            AgentRun(
                id="run-1",
                workspace_id="ws-1",
                application_snapshot={"approval_mode": "full_access"},
            ),
            "worker-1",
            SimpleNamespace(),
            asyncio.Event(),
        )
        try:
            await ledger.before(
                1,
                {"id": "call-1", "name": "mcp_search", "arguments": "{}"},
                {
                    "kind": "mcp",
                    "server_name": "Search",
                    "server_id": "server-1",
                    "source_tool_name": "search",
                    "definition_hash": "current-definition",
                    "policy_mode": "read_only",
                },
                {},
            )
        except AgentExecutionPaused as exc:
            assert exc.call_id == "call-1"
            return
        raise AssertionError("full access bypassed renewed MCP definition approval")

    try:
        asyncio.run(assert_paused())
    finally:
        agent_executor.get_session_factory = original_factory
        agent_executor.get_mcp_tool_policy = original_get_policy
        agent_executor.agent_repository.get_agent_tool_call = original_get_call
        agent_executor.agent_repository.create_agent_tool_call = original_create_call

    assert created_calls[0].policy_mode == "approval_required"
    assert created_calls[0].approval_required is True

def test_external_mcp_policy_public_reconciles_like_console() -> None:
    from app.application.agents.runs.legacy_tool_ledger import current_mcp_policy_mode
    from app.entities.tools import McpToolPolicy

    metadata = {
        "definition_hash": "current-definition",
        "policy_mode": "read_only",
    }
    current = McpToolPolicy(
        definition_hash="current-definition",
        mode="read_only",
    )
    assert (
        current_mcp_policy_mode(
            "public",
            metadata,
            current,
            "current-definition",
        )
        == "read_only"
    )
    assert (
        current_mcp_policy_mode(
            "api",
            metadata,
            None,
            "current-definition",
        )
        == "disabled"
    )
    # Public runs reconcile like console runs: a stale or drifted policy
    # definition falls back to approval, never to a silent disable.
    assert current_mcp_policy_mode(
        "public",
        metadata,
        McpToolPolicy(
            definition_hash="stale-definition",
            mode="read_only",
        ),
        "current-definition",
    ) == "approval_required"
    assert current_mcp_policy_mode(
        "api",
        metadata,
        McpToolPolicy(
            definition_hash="current-definition",
            mode="approval_required",
        ),
        "current-definition",
    ) == "disabled"
    # A live definition that drifted from the durable call snapshot requires
    # renewed approval on public runs; only the API read-only gate compares
    # the live hash directly.
    assert current_mcp_policy_mode(
        "public",
        metadata,
        current,
        "drifted-definition",
    ) == "approval_required"
    # Disabled stays disabled everywhere, including during live drift.
    assert current_mcp_policy_mode(
        "public",
        metadata,
        McpToolPolicy(
            definition_hash="current-definition",
            mode="disabled",
        ),
        "current-definition",
    ) == "disabled"
    assert current_mcp_policy_mode(
        "public",
        metadata,
        McpToolPolicy(
            definition_hash="stale-definition",
            mode="disabled",
        ),
        "drifted-definition",
    ) == "disabled"
    # Approval-required policies now reach the approval flow on public runs.
    assert current_mcp_policy_mode(
        "public",
        metadata,
        McpToolPolicy(
            definition_hash="current-definition",
            mode="approval_required",
        ),
        "current-definition",
    ) == "approval_required"

def test_external_mcp_policy_drift_requires_public_approval_but_blocks_api() -> None:
    from app.application.agents.runs import legacy_tool_ledger as agent_executor
    from app.entities.runs import AgentRun
    from app.entities.tools import McpToolPolicy

    created_calls = []

    class FakeSession:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, traceback):
            return False

        async def commit(self):
            return None

    async def get_policy(*_args, **_kwargs):
        return McpToolPolicy(
            definition_hash="current-definition",
            mode="approval_required",
        )

    async def get_call(_db, run_id, _turn, _call_id):
        for call in reversed(created_calls):
            if call.run_id == run_id:
                return call
        return None

    async def resolve_tools(*_args, **_kwargs):
        return [SimpleNamespace(definition=SimpleNamespace())]

    async def create_call(_db, call):
        created_calls.append(call)
        return call

    async def block_call(_db, _call_id, reason, blocked_at, result_summary):
        call = created_calls[-1]
        call.status = "rejected"
        call.last_error = reason
        call.result_content = reason
        call.result_summary = result_summary
        call.result_is_error = True
        call.finished_at = blocked_at
        return True

    original_factory = agent_executor.get_session_factory
    original_get_policy = agent_executor.get_mcp_tool_policy
    original_get_call = agent_executor.agent_repository.get_agent_tool_call
    original_create_call = agent_executor.agent_repository.create_agent_tool_call
    original_block_call = agent_executor.agent_repository.block_agent_tool_call
    original_resolve_tools = agent_executor.resolve_mcp_tools
    original_definition_hash = agent_executor.mcp_tool_definition_hash
    agent_executor.get_session_factory = lambda: lambda: FakeSession()
    agent_executor.get_mcp_tool_policy = get_policy
    agent_executor.agent_repository.get_agent_tool_call = get_call
    agent_executor.agent_repository.create_agent_tool_call = create_call
    agent_executor.agent_repository.block_agent_tool_call = block_call
    agent_executor.resolve_mcp_tools = resolve_tools
    agent_executor.mcp_tool_definition_hash = lambda _definition: "current-definition"

    metadata = {
        "kind": "mcp",
        "server_name": "Search",
        "server_id": "server-1",
        "source_tool_name": "search",
        "definition_hash": "current-definition",
        "policy_mode": "read_only",
    }

    async def assert_public_requires_approval() -> None:
        ledger = agent_executor.DurableToolLedger(
            AgentRun(
                id="run-1",
                workspace_id="ws-1",
                access_source="public",
                consumer_id="visitor-1",
            ),
            "worker-1",
            SimpleNamespace(),
            asyncio.Event(),
        )
        try:
            await ledger.before(
                1,
                {"id": "call-1", "name": "mcp_search", "arguments": "{}"},
                metadata,
                {},
            )
        except agent_executor.AgentExecutionPaused:
            return
        raise AssertionError("expected AgentExecutionPaused")

    async def assert_api_stays_blocked() -> None:
        ledger = agent_executor.DurableToolLedger(
            AgentRun(
                id="run-2",
                workspace_id="ws-1",
                access_source="api",
                consumer_id="credential-1",
            ),
            "worker-1",
            SimpleNamespace(),
            asyncio.Event(),
        )
        result = await ledger.before(
            1,
            {"id": "call-2", "name": "mcp_search", "arguments": "{}"},
            metadata,
            {},
        )
        assert result is not None and result.is_error is True

    try:
        asyncio.run(assert_public_requires_approval())
        public_call = created_calls[-1]
        assert public_call.policy_mode == "approval_required"
        assert public_call.approval_required is True
        assert public_call.status == "awaiting_approval"
        asyncio.run(assert_api_stays_blocked())
        api_call = created_calls[-1]
        assert api_call.policy_mode == "disabled"
        assert api_call.approval_required is False
        assert api_call.status == "rejected"
    finally:
        agent_executor.get_session_factory = original_factory
        agent_executor.get_mcp_tool_policy = original_get_policy
        agent_executor.agent_repository.get_agent_tool_call = original_get_call
        agent_executor.agent_repository.create_agent_tool_call = original_create_call
        agent_executor.agent_repository.block_agent_tool_call = original_block_call
        agent_executor.resolve_mcp_tools = original_resolve_tools
        agent_executor.mcp_tool_definition_hash = original_definition_hash

def test_external_stream_epoch_is_stable_and_sanitized() -> None:
    from app.application.agents.access.service import sanitize_external_agent_stream
    from app.entities.defaults import utc_now

    now = utc_now()
    raw_epoch = "worker-task-internal-epoch"
    running = {
        "id": "run-1",
        "conversation_id": "conversation-1",
        "goal": "Question",
        "status": "running",
        "result": "",
        "created_at": now,
        "started_at": now,
        "finished_at": None,
        "updated_at": now,
    }
    completed = {
        **running,
        "status": "succeeded",
        "result": "Answer",
        "finished_at": now,
    }

    async def source():
        yield {
            "type": "run",
            "run": running,
            "sequence": 0,
            "stream_epoch": raw_epoch,
        }
        yield {
            "type": "reasoning_delta",
            "turn": 1,
            "delta": "Let me think",
            "live_sequence": "1-0",
            "stream_epoch": raw_epoch,
        }
        yield {
            "type": "tool_input_delta",
            "turn": 1,
            "call_id": "internal-call-1",
            "tool_name": "mcp_internal_search",
            "field": "query",
            "delta": "release notes",
            "replace": False,
            "live_sequence": "1-1",
            "stream_epoch": raw_epoch,
        }
        yield {
            "type": "process",
            "event": {
                "type": "thought",
                "turn": 1,
                "status": "succeeded",
                "summary": "agent.answer_ready",
                "reasoning": "Let me think",
                "call_id": "internal-call-1",
                "tool_name": "mcp_internal_search",
            },
            "sequence": 1,
            "stream_epoch": raw_epoch,
        }
        yield {
            "type": "answer_delta",
            "delta": "Answer",
            "live_sequence": "2-0",
            "stream_epoch": raw_epoch,
        }
        yield {
            "type": "complete",
            "run": completed,
            "sequence": 2,
            "stream_epoch": raw_epoch,
        }

    async def collect():
        return [event async for event in sanitize_external_agent_stream(source())]

    events = asyncio.run(collect())
    epochs = [event["stream_epoch"] for event in events]
    assert len(set(epochs)) == 1
    assert len(epochs[0]) == 32
    assert raw_epoch not in repr(events)
    assert epochs[0] != raw_epoch
    assert "internal-call-1" not in repr(events)
    reasoning_deltas = [event for event in events if event["type"] == "reasoning_delta"]
    assert len(reasoning_deltas) == 1
    assert {
        key: reasoning_deltas[0][key]
        for key in ("type", "turn", "delta")
    } == {"type": "reasoning_delta", "turn": 1, "delta": "Let me think"}
    tool_input_deltas = [
        event for event in events if event["type"] == "tool_input_delta"
    ]
    assert len(tool_input_deltas) == 1
    assert tool_input_deltas[0]["field"] == "query"
    assert tool_input_deltas[0]["delta"] == "release notes"
    assert tool_input_deltas[0]["replace"] is False
    assert tool_input_deltas[0]["tool_name"] == "mcp_internal_search"
    assert len(tool_input_deltas[0]["id"]) == 16
    progress_events = [event for event in events if event["type"] == "progress"]
    assert len(progress_events) == 1
    assert progress_events[0]["event"] == {
        "id": progress_events[0]["event"]["id"],
        "type": "answer",
        "status": "running",
        "stage": "running",
        "turn": 1,
        "count": None,
        "reasoning": "Let me think",
        "tool_name": "",
        "tool_label": "",
        "tool_kind": "unknown",
        "server_name": "",
        "input": {},
        "output": None,
        "input_truncated": False,
        "hits": [],
    }

def test_external_progress_events_carry_knowledge_hits() -> None:
    from app.application.agents.access.service import external_progress_events

    events = [
        {
            "type": "tool",
            "turn": 0,
            "tool_name": "search_knowledge",
            "tool_kind": "knowledge",
            "status": "running",
            "summary": "agent.tool_running",
            "call_id": "call-1",
        },
        {
            "type": "tool",
            "turn": 0,
            "tool_name": "search_knowledge",
            "tool_kind": "knowledge",
            "status": "succeeded",
            "summary": "agent.knowledge_chunks_returned:2",
            "call_id": "call-1",
            "output": {
                "query": "release process",
                "hits": [
                    {
                        "knowledge_base": "Release KB",
                        "document": "release.md",
                        "content": "Cut the release on Fridays.",
                    },
                    {
                        "knowledge_base": "Release KB",
                        "document": "handbook.md",
                        "content": "Tag with semantic versions.",
                    },
                    "not-a-dict",
                ],
                "evidence_status": "found",
            },
        },
    ]
    progress = external_progress_events(events, "succeeded")
    assert len(progress) == 1
    event = progress[0]
    assert event.type == "knowledge"
    assert event.status == "succeeded"
    assert event.count == 2
    assert [hit.model_dump() for hit in event.hits] == [
        {
            "knowledge_base": "Release KB",
            "document": "release.md",
            "content": "Cut the release on Fridays.",
        },
        {
            "knowledge_base": "Release KB",
            "document": "handbook.md",
            "content": "Tag with semantic versions.",
        },
    ]

def test_external_progress_events_carry_mcp_tool_details() -> None:
    from app.application.agents.access.service import external_progress_events

    progress = external_progress_events(
        [
            {
                "type": "tool",
                "turn": 1,
                "tool_name": "web_search",
                "tool_label": "Web search",
                "tool_kind": "mcp",
                "server_name": "Tavily",
                "status": "succeeded",
                "summary": "agent.tool_running",
                "call_id": "call-2",
                "input": {"query": "GitHub trending"},
                "output": {"results": [{"title": "NexaFlow"}]},
            }
        ],
        "succeeded",
    )

    assert len(progress) == 1
    event = progress[0]
    assert event.tool_name == "web_search"
    assert event.tool_label == "Web search"
    assert event.tool_kind == "mcp"
    assert event.server_name == "Tavily"
    assert event.input == {"query": "GitHub trending"}
    assert event.output == {"results": [{"title": "NexaFlow"}]}

def test_external_progress_events_bound_tool_inputs_and_pass_output() -> None:
    import json

    from app.application.agents.access.service import (
        TOOL_INPUT_LIMITS,
        _bounded_tool_payload,
        external_progress_events,
    )

    # input 用紧限制：字符串/深度/集合/全局预算都被约束
    oversized = {
        "query": "x" * (TOOL_INPUT_LIMITS.max_string + 100),
        "nested": {"deep": {"deeper": {"deepest": {"value": "too deep"}}}},
        "items": list(range(100)),
    }
    bounded, truncated = _bounded_tool_payload(oversized, TOOL_INPUT_LIMITS)
    assert truncated
    assert len(bounded["query"]) <= TOOL_INPUT_LIMITS.max_string + 1
    assert len(bounded["items"]) <= TOOL_INPUT_LIMITS.max_items
    assert bounded["nested"]["deep"]["deeper"]["deepest"] == "…"
    assert len(json.dumps(bounded)) < TOOL_INPUT_LIMITS.max_serialized

    # input 全局预算：结构巨大时整体受限，序列化保持有界
    huge = {"key": {f"k{i}": "v" * 200 for i in range(100)}}
    bounded_huge, huge_truncated = _bounded_tool_payload(huge, TOOL_INPUT_LIMITS)
    assert huge_truncated
    assert len(json.dumps(bounded_huge)) < TOOL_INPUT_LIMITS.max_serialized

    # input 扁平超大 dict：只消费前 max_items 项，不 materialize 全部
    flat = {f"key-{i}": "value" for i in range(10000)}
    bounded_flat, flat_truncated = _bounded_tool_payload(flat, TOOL_INPUT_LIMITS)
    assert flat_truncated
    assert len(bounded_flat) <= TOOL_INPUT_LIMITS.max_items

    # output 完整透传：事件中的任意大小/深度结果原样返回，不截断
    huge_output = {
        "text": "z" * 50000,
        "nested": {"a": {"b": {"c": {"d": {"e": {"f": {"g": "deep"}}}}}}},
        "rows": list(range(5000)),
    }
    progress = external_progress_events(
        [
            {
                "type": "tool",
                "turn": 1,
                "tool_kind": "mcp",
                "status": "succeeded",
                "summary": "agent.tool_running",
                "call_id": "call-3",
                "input": {"query": "x" * (TOOL_INPUT_LIMITS.max_string + 50)},
                "output": huge_output,
            }
        ],
        "succeeded",
    )
    assert progress[0].input_truncated is False
    assert progress[0].input == {
        "query": "x" * (TOOL_INPUT_LIMITS.max_string + 50)
    }
    assert progress[0].output == huge_output

def test_external_progress_events_knowledge_failure_has_no_hits() -> None:
    from app.application.agents.access.service import external_progress_events

    progress = external_progress_events(
        [
            {
                "type": "tool",
                "turn": 0,
                "tool_name": "search_knowledge",
                "tool_kind": "knowledge",
                "status": "failed",
                "summary": "Knowledge search unavailable.",
                "call_id": "call-1",
                "output": {"query": "missing", "hits": [], "evidence_status": "unavailable"},
            }
        ],
        "failed",
    )
    assert len(progress) == 1
    event = progress[0]
    assert event.status == "failed"
    assert event.hits == []

def test_external_progress_events_ignore_retired_grounding_stage() -> None:
    from app.application.agents.access.service import external_progress_events

    progress = external_progress_events(
        [
            {
                "type": "thought",
                "turn": 1,
                "status": "succeeded",
                "summary": "agent.grounding_inline",
                "call_id": "grounding-1",
            },
        ],
        "succeeded",
    )
    assert progress == []

    skipped = external_progress_events(
        [
            {
                "type": "thought",
                "turn": 1,
                "status": "succeeded",
                "summary": "agent.grounding_skipped",
                "call_id": "grounding-2",
            }
        ],
        "succeeded",
    )
    assert skipped == []


def test_mcp_function_name_is_stable_and_sanitized() -> None:
    import hashlib

    from mcp.types import Tool as McpTool

    from app.application.agents.tools.builder import (
        build_mcp_agent_tool,
        mcp_function_name,
    )
    from app.domain.tools.mcp.service import ResolvedMcpTool
    from app.entities.tools import McpServer

    server = McpServer(id="server-1", name="orders")
    tool = ResolvedMcpTool(
        server=server,
        definition=McpTool(
            name="order items!",
            input_schema={"type": "object"},
            description="",
            annotations={"readOnlyHint": True, "destructiveHint": False},
        ),
    )
    name = mcp_function_name(tool)
    assert name.startswith("mcp_order_items_")
    digest = hashlib.sha256(b"server-1:order items!").hexdigest()[:8]
    assert name == f"mcp_order_items_{digest}"
    # deterministic for the same server/tool pair
    assert mcp_function_name(tool) == name
    built = build_mcp_agent_tool(tool, SimpleNamespace(), "agent-1")
    assert built.metadata is not None
    assert built.metadata["policy_mode"] == "approval_required"

def test_run_to_response_maps_run_fields() -> None:
    from app.application.agents.tools.builder import (
        knowledge_source_ref,
        run_to_response,
    )
    from app.entities.runs import AgentRun

    run = AgentRun(
        id="run-1",
        workspace_id="ws-1",
        agent_id="agent-1",
        requested_by_user_id="user-1",
        conversation_id="conversation-1",
        goal="goal",
        instructions="instructions",
        model_id="model-1",
        model_name="deepseek-chat",
        status="succeeded",
        result="answer",
        model_usage={"model_calls": 1, "total_tokens": 12},
        grounding_meta={"evidence_ids": ["chunk-2"]},
        events=[
            {
                "type": "tool",
                "turn": 1,
                "tool_name": "search_knowledge",
                "tool_kind": "knowledge",
                "status": "succeeded",
                "summary": "agent.knowledge_chunks_returned:2",
                "output": {
                    "hits": [
                        {
                            "knowledge_base": "制度库",
                            "document": "社保制度.pdf",
                            "chunk_id": "chunk-1",
                            "chunk_index": 0,
                            "content": "不相关片段",
                        },
                        {
                            "knowledge_base": "制度库",
                            "document": "社保制度.pdf",
                            "chunk_id": "chunk-2",
                            "parent_title": "补缴规则",
                            "section_path": ["第二章", "补缴规则"],
                            "chunk_index": 4,
                            "content": "不足十五年时可以补缴。",
                        },
                    ]
                },
            }
        ],
        application_snapshot={
            "attachments": [
                {
                    "filename": "report.pdf",
                    "content_type": "application/pdf",
                    "size_bytes": 12,
                    "category": "document",
                }
            ],
            "approval_mode": "full_access",
        },
    )
    response = run_to_response(run, trace_id="trace-1")
    child = AgentRun(id="child-1", parent_run_id="parent-1", root_run_id="")
    assert child.root_run_id == "parent-1"
    assert response.id == "run-1"
    assert response.workspace_id == "ws-1"
    assert response.agent_id == "agent-1"
    assert response.conversation_id == "conversation-1"
    assert response.status == "succeeded"
    assert response.result == "answer"
    assert response.model_name == "deepseek-chat"
    assert response.plan == []
    assert len(response.events) == 1
    assert response.model_usage["total_tokens"] == 12
    assert response.attachments[0].filename == "report.pdf"
    assert response.approval_mode == "full_access"
    assert not response.sources
    assert response.trace_id == "trace-1"
    run.result = "补缴。[source](#nexaflow-source-chunk-2)[source](#nexaflow-source-unknown)"
    response = run_to_response(run)
    assert len(response.sources) == 1
    assert response.sources[0].document == "社保制度.pdf"
    assert response.sources[0].source_ref == knowledge_source_ref("chunk-2")
    assert response.sources[0].parent_title == "补缴规则"
    assert response.sources[0].chunk_index == 4
    assert response.sources[0].content == "不足十五年时可以补缴。"


def test_run_response_normalizes_legacy_source_links() -> None:
    from app.application.agents.tools.builder import (
        knowledge_source_ref,
        normalize_agent_source_links,
        run_to_response,
    )
    from app.entities.runs import AgentRun

    chunk_id = "550e8400-e29b-41d4-a716-446655440000"
    source_ref = knowledge_source_ref(chunk_id)
    events = [
        {
            "type": "tool",
            "turn": 1,
            "tool_name": "search_knowledge",
            "tool_kind": "knowledge",
            "status": "succeeded",
            "summary": "agent.knowledge_chunks_returned:1",
            "call_id": "call-1",
            "tool_label": "knowledge",
            "server_name": "",
            "input": {},
            "duration_ms": 0,
            "output": {
                "hits": [
                    {
                        "chunk_id": chunk_id,
                        "source_ref": source_ref,
                        "contributing_chunk_ids": [chunk_id],
                    }
                ]
            },
        }
    ]
    content = (
        f"第一处 [source] (#nexfaow-source-{chunk_id})。"
        f"第二处 [source](#nexaflow-source-{source_ref.upper()})。"
        f"第三处 [source](https://example.test/#nexaflow-source-{chunk_id})。"
    )
    normalized = normalize_agent_source_links(content, events)
    expected = f"[source](#nexaflow-source-{source_ref})"
    assert normalized == f"第一处 {expected}。第二处 {expected}。第三处 {expected}。"

    run = AgentRun(
        id="run-legacy-citation",
        workspace_id="ws-1",
        agent_id="agent-1",
        goal="goal",
        model_id="model-1",
        model_name="model",
        status="succeeded",
        result=content,
        events=events,
    )
    assert run_to_response(run).result == normalized

def test_regenerated_agent_run_starts_from_a_fresh_checkpoint() -> None:
    from app.application.agents.runs.service import build_regenerated_agent_run
    from app.entities.runs import AgentRun

    source = AgentRun(
        id="run-source",
        workspace_id="ws-1",
        agent_id="agent-1",
        requested_by_user_id="user-1",
        execution_user_id="user-1",
        access_source="console",
        consumer_id="user-1",
        conversation_id="conversation-1",
        goal="Explain the release notes",
        attachment_context="attached context",
        instructions="Answer precisely.",
        knowledge_base_ids=["kb-1"],
        configuration_source="draft",
        model_id="model-1",
        model_name="deepseek-chat",
        status="succeeded",
        checkpoint={"final_answer": "old answer"},
        checkpoint_phase="done",
        result="old answer",
        events=[{"type": "answer"}],
        feedback="positive",
    )

    regenerated = build_regenerated_agent_run(
        source,
        User(id="user-1", username="owner"),
        "Edited release notes",
    )

    assert regenerated.id != source.id
    assert regenerated.regenerated_from_run_id == source.id
    assert regenerated.conversation_id == source.conversation_id
    assert regenerated.goal == "Edited release notes"
    assert regenerated.attachment_context == source.attachment_context
    assert regenerated.status == "queued_v2"
    assert regenerated.checkpoint == {}
    assert regenerated.checkpoint_phase == "agent"
    assert regenerated.result == ""
    assert regenerated.events == []
    assert regenerated.feedback is None

def test_private_publication_rechecks_owner_scope_and_version() -> None:
    from app.application.runs.lifecycle import require_agent_run_access
    from app.domain.agents.access.permissions import private_run_allowed
    from app.entities.agents import AgentPublicationVersion
    from app.entities.runs import AgentRun
    from app.infra.db.repositories.agents import repository

    agent = Agent(
        workspace_id="workspace",
        created_by_user_id="owner",
        published_by_user_id="owner",
        published=True,
        publication_scope="private",
        current_published_version_id="v2",
    )
    version = AgentPublicationVersion(
        id="v2",
        schema_version=2,
        workspace_id=agent.workspace_id,
        agent_id=agent.id,
        published_by_user_id="owner",
        resource_snapshot={"publication_scope": "private"},
        configuration_hash="frozen",
    )
    run = AgentRun(
        workspace_id=agent.workspace_id,
        agent_id=agent.id,
        access_source="public",
        configuration_source="published",
        agent_publication_version_id=version.id,
        application_snapshot={"resources": version.resource_snapshot},
        application_snapshot_hash=version.configuration_hash,
        execution_user_id="owner",
        consumer_id="owner",
    )
    db = AsyncMock()
    with (
        patch.object(repository, "get_agent_by_id", AsyncMock(return_value=agent)),
        patch.object(repository, "get_agent_publication_version", AsyncMock(return_value=version)),
    ):
        asyncio.run(require_agent_run_access(db, run))
        for change in (
            {"consumer_id": "member"},
            {"execution_user_id": "member"},
            {"access_source": "api"},
            {"access_source": "console"},
            {"access_source": "console", "application_snapshot": {"resources": {}}},
            {"parent_run_id": "parent", "depth": 1},
            {"application_snapshot_hash": "changed"},
            {"application_snapshot": {"resources": {}}},
        ):
            candidate = replace(run, **change)
            expect_http_error(lambda: asyncio.run(require_agent_run_access(db, candidate)), 403)
        agent.current_published_version_id = "v3"
        expect_http_error(lambda: asyncio.run(require_agent_run_access(db, run)), 403)
        scheduled = replace(run, access_source="automation", requested_by_user_id="owner")
        assert asyncio.run(private_run_allowed(db, scheduled))
        agent.publication_scope = "workspace"
        assert not asyncio.run(private_run_allowed(db, scheduled))
        expect_http_error(lambda: asyncio.run(require_agent_run_access(db, run)), 403)


def test_published_regeneration_rejects_unpublished_or_superseded_version() -> None:
    from app.application.agents.runs.service import validate_regeneration_source
    from app.entities.agents import Agent
    from app.entities.runs import AgentRun

    source = AgentRun(
        id="run-pub-1",
        workspace_id="ws-1",
        agent_id="agent-1",
        access_source="public",
        consumer_id="visitor-1",
        conversation_id="conv-1",
        configuration_source="published",
        agent_publication_version_id="ver-1",
        status="succeeded",
    )
    for live_agent in (
        None,
        Agent(id="agent-1", published=False, current_published_version_id="ver-1"),
        Agent(id="agent-1", published=True, current_published_version_id="ver-2"),
    ):
        with (
            patch(
                "app.application.agents.runs.service.agent_repository.get_active_agent_run",
                new=AsyncMock(return_value=None),
            ),
            patch(
                "app.application.agents.runs.service.agent_repository.get_agent_by_id",
                new=AsyncMock(return_value=live_agent),
            ),
        ):
            try:
                asyncio.run(
                    validate_regeneration_source(
                        SimpleNamespace(), source, origin="agent"
                    )
                )
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("expected 409 when published version is inactive")


def test_edit_regeneration_rejects_a_non_latest_run() -> None:
    from app.application.agents.runs.service import regenerate_agent_run_from_source
    from app.entities.runs import AgentRun

    source = AgentRun(
        id="run-source",
        agent_id="agent-1",
        access_source="console",
        consumer_id="user-1",
        conversation_id="conversation-1",
        status="succeeded",
    )
    with (
        patch(
            "app.application.agents.runs.service.validate_regeneration_source",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.runs.service.agent_repository.list_agent_runs",
            new=AsyncMock(return_value=[AgentRun(id="run-latest")]),
        ),
    ):
        try:
            asyncio.run(
                regenerate_agent_run_from_source(
                    SimpleNamespace(),
                    source,
                    User(id="user-1", username="owner"),
                    SimpleNamespace(),
                    goal="Edited question",
                )
            )
        except HTTPException as exc:
            assert exc.status_code == 409
        else:
            raise AssertionError("expected HTTPException")

def test_repeated_run_feedback_write_is_idempotent() -> None:
    from unittest.mock import AsyncMock, patch

    from app.application.runs.feedback import update_run_feedback
    from app.entities.defaults import utc_now
    from app.entities.runs import AgentRun

    feedback_updated_at = utc_now()
    run = AgentRun(
        id="run-1",
        status="succeeded",
        result="answer",
        feedback="positive",
        feedback_updated_at=feedback_updated_at,
    )

    class FakeDatabase:
        def __init__(self) -> None:
            self.commits = 0

        async def commit(self) -> None:
            self.commits += 1

    db = FakeDatabase()
    save_run = AsyncMock(side_effect=lambda _db, current: current)
    with patch(
        "app.application.agents.runs.service.agent_repository.save_agent_run",
        new=save_run,
    ):
        updated = asyncio.run(
            update_run_feedback(db, run, "positive")  # type: ignore[arg-type]
        )

    assert updated is run
    assert run.feedback_updated_at == feedback_updated_at
    save_run.assert_not_awaited()
    assert db.commits == 0

def test_agent_usage_normalizes_provider_metadata() -> None:
    from langchain_core.messages import AIMessage

    from app.domain.agents.runtime import (
        add_compaction_usage,
        merge_usage,
        usage_from_message,
    )

    standard = usage_from_message(
        AIMessage(
            content="one",
            usage_metadata={
                "input_tokens": 10,
                "output_tokens": 3,
                "total_tokens": 13,
                "input_token_details": {"cache_read": 4},
            },
        )
    )
    openai_compatible = usage_from_message(
        AIMessage(
            content="two",
            response_metadata={
                "token_usage": {
                    "prompt_tokens": 7,
                    "completion_tokens": 2,
                    "total_tokens": 9,
                }
            },
        )
    )
    unreported = usage_from_message(AIMessage(content="three"))
    merged = merge_usage(standard, openai_compatible, unreported)

    assert merged["model_calls"] == 3
    assert merged["reported_model_calls"] == 2
    assert merged["input_tokens"] == 17
    assert merged["output_tokens"] == 5
    assert merged["total_tokens"] == 22
    assert merged["cache_read_input_tokens"] == 4

    compacted = add_compaction_usage(None, standard)
    assert compacted["model_calls"] == 1
    assert compacted["compaction"]["total_tokens"] == 13


def test_product_lookup_ignores_generic_hits_without_changing_ordinary_queries() -> None:
    from app.application.agents.tools.builder import (
        _matches_named_subject,
        _named_subjects,
    )
    from app.entities.knowledge import KnowledgeBase
    from app.schemas.knowledge import KnowledgeQueryHitResponse

    kb = KnowledgeBase(name="Regulations")
    hit = KnowledgeQueryHitResponse(
        chunk_id="c", document_id="d", document_filename="policies.md",
        content="电子商务平台经营者", chunk_index=0,
    )
    for query in ("NexaFlow 平台", "nexaflow 平台", "MAXKB platform", "NexaFlow vs MaxKB"):
        assert not _matches_named_subject(_named_subjects(query), kb, hit)
    for query in ("电子商务平台", "IT 管理制度", "release policy"):
        assert _matches_named_subject(_named_subjects(query), kb, hit)
    hit.section_path = ["Nexa Flow", "权限设置"]
    assert _matches_named_subject(_named_subjects("NexaFlow vs MaxKB"), kb, hit)


def test_knowledge_tool_message_keeps_every_selected_hit() -> None:
    from app.application.agents.tools.builder import (
        MAX_KNOWLEDGE_CONTEXT_CONTENT_CHARS,
        knowledge_tool_message,
    )

    payload = {
        "query": "company wage dispute",
        "evidence_status": "found",
        "retrieval_stats": [{"knowledge_base_name": "Labor law"}],
        "hits": [
            {
                "knowledge_base": "Labor law",
                "document": "labor-law.md",
                "source_ref": "source-ref",
                "chunk_id": "chunk-1",
                "document_id": "document-1",
                "content": "evidence " * 2_000,
                "distance": 0.2,
                "similarity": 0.9,
                "trace_id": "trace-id",
                "sources": ["keywords", "vector"],
            },
            {
                "knowledge_base": "Pricing",
                "document": "pricing.md",
                "chunk_id": "chunk-2",
                "content": "| 个人专业版 | 年付199元/人 |",
            },
        ],
    }

    compact = json.loads(knowledge_tool_message(payload))
    assert [hit["chunk_id"] for hit in compact["hits"]] == ["chunk-1", "chunk-2"]
    hit = compact["hits"][0]
    assert len(hit["content"]) <= MAX_KNOWLEDGE_CONTEXT_CONTENT_CHARS
    assert hit["content_truncated"] is True
    assert compact["hits"][1]["content"] == "| 个人专业版 | 年付199元/人 |"
    assert "distance" not in hit
    assert "similarity" not in hit
    assert "trace_id" not in hit
    assert compact["context_truncated"] is True


def test_agent_image_model_selection_is_frozen_and_validated() -> None:
    from app.application.agents.tools.runtime import frozen_agent_image_model_id
    from app.domain.agents.access.publications import build_agent_configuration_snapshot
    from app.domain.agents.service import get_agent_image_model

    agent = Agent(id="agent-1", workspace_id="workspace-1", model_id="model-1")
    assert "image_model_id" not in build_agent_configuration_snapshot(agent)
    agent.image_model_id = "image-model-1"
    assert (
        build_agent_configuration_snapshot(agent)["image_model_id"] == "image-model-1"
    )

    frozen_run = SimpleNamespace(
        application_snapshot={"configuration": {"image_model_id": "image-model-1"}}
    )
    assert frozen_agent_image_model_id(frozen_run) == "image-model-1"
    for snapshot in (
        {},
        {"configuration": {}},
        {"configuration": {"image_model_id": ""}},
        {"configuration": "invalid"},
    ):
        assert (
            frozen_agent_image_model_id(SimpleNamespace(application_snapshot=snapshot))
            is None
        )

    valid = SimpleNamespace(
        id="image-model-1",
        workspace_id="workspace-1",
        model_type="IMAGE",
        status="active",
    )
    for model, fragment in (
        (None, "not found"),
        (SimpleNamespace(**{**vars(valid), "workspace_id": "workspace-2"}), "not found"),
        (SimpleNamespace(**{**vars(valid), "model_type": "LLM"}), "must be an image model"),
        (SimpleNamespace(**{**vars(valid), "status": "disabled"}), "is disabled"),
    ):
        with patch(
            "app.domain.agents.service.model_repository.get_registered_model_by_id",
            new=AsyncMock(return_value=model),
        ):
            try:
                asyncio.run(
                    get_agent_image_model(
                        SimpleNamespace(),
                        "workspace-1",
                        "image-model-1",
                    )
                )
            except HTTPException as exc:
                assert fragment in exc.detail
            else:
                raise AssertionError("Invalid Agent image model was accepted.")

    with patch(
        "app.domain.agents.service.model_repository.get_registered_model_by_id",
        new=AsyncMock(return_value=valid),
    ):
        resolved = asyncio.run(
            get_agent_image_model(SimpleNamespace(), "workspace-1", "image-model-1")
        )
    assert resolved.id == "image-model-1"


def test_agent_memory_compacts_old_turns() -> None:
    from langchain_core.messages import AIMessage

    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    history = [
        AgentRun(
            id=f"run-{index}",
            workspace_id="ws-1",
            agent_id="agent-1",
            requested_by_user_id="user-1",
            conversation_id="conversation-1",
            goal=f"question-{index}",
            result="x" * 3000,
            status="succeeded",
        )
        for index in range(8)
    ]
    current = AgentRun(
        id="run-current",
        workspace_id="ws-1",
        agent_id="agent-1",
        requested_by_user_id="user-1",
        conversation_id="conversation-1",
        goal="current question",
        status="running",
    )
    saved: list[tuple[str, str]] = []
    requested_limits: list[int] = []

    class FakeDatabase:
        async def flush(self) -> None:
            return None

        async def rollback(self) -> None:
            return None

    class FakeModel:
        profile: ClassVar[dict[str, int]] = {"max_input_tokens": 32768}

        async def ainvoke(self, _messages, **_kwargs):
            return AIMessage(
                content="Stable summary",
                usage_metadata={
                    "input_tokens": 20,
                    "output_tokens": 4,
                    "total_tokens": 24,
                },
            )

    async def list_runs(_db, _run, *, limit):
        requested_limits.append(limit)
        return None, history

    async def save_summary(_db, run, summary):
        saved.append((run.id, summary))
        return True

    original_list = agent_memory.agent_repository.list_conversation_memory_runs
    original_save = agent_memory.agent_repository.save_conversation_summary
    agent_memory.agent_repository.list_conversation_memory_runs = list_runs
    agent_memory.agent_repository.save_conversation_summary = save_summary
    try:
        prepared = asyncio.run(
            agent_memory.prepare_conversation_memory(
                FakeDatabase(),  # type: ignore[arg-type]
                current,
                SimpleNamespace(meta={}),
                FakeModel(),
                [
                    {"role": "system", "content": "rules"},
                    {"role": "user", "content": "current question"},
                ],
                [],
            )
        )
    finally:
        agent_memory.agent_repository.list_conversation_memory_runs = original_list
        agent_memory.agent_repository.save_conversation_summary = original_save

    assert saved == [("run-5", "Stable summary")]
    assert requested_limits == [agent_memory.MAX_MEMORY_RUNS]
    assert prepared.messages[0]["content"].endswith("Stable summary")
    assert prepared.model_usage["compaction"]["total_tokens"] == 24

    tight = agent_memory._fit_memory("s" * 1000, history[-1:], 128)
    assert [message["role"] for message in tight] == ["user", "assistant"]
    assert agent_memory._approx_tokens(tight) <= 128
    assert agent_memory._memory_budget(
        [{"role": "user", "content": "x" * 40000}],
        [],
        SimpleNamespace(meta={}),
        FakeModel(),
    ) == 0

def test_agent_memory_reuses_history_with_large_context() -> None:
    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    history = [
        AgentRun(id=f"run-{index}", status="succeeded", goal=f"q{index}", result="中" * 3000)
        for index in range(8)
    ]
    model = SimpleNamespace(
        profile={"max_input_tokens": 1_000_000},
        ainvoke=AsyncMock(),
    )
    with patch.object(
        agent_memory.agent_repository, "list_conversation_memory_runs",
        new=AsyncMock(return_value=(None, history)),
    ), patch.object(
        agent_memory.agent_repository, "save_conversation_summary", new=AsyncMock(),
    ) as save:
        prepared = asyncio.run(agent_memory.prepare_conversation_memory(
            AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
            [{"role": "system", "content": "rules"}], [],
        ))
    model.ainvoke.assert_not_awaited()
    save.assert_not_awaited()
    assert prepared.messages == agent_memory._flatten(history)
    assert prepared.model_usage["model_calls"] == 0


def test_agent_memory_uses_history_reader_before_summarizing_attachments() -> None:
    from langchain_core.tools import StructuredTool

    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    history = [
        AgentRun(
            id=f"run-{i}", status="succeeded", goal=f"Keep rule {i}", result=f"Answer {i}",
            attachment_context="old file " * 330 if i < 2 else "recent file " * 60 if i == 7 else "",
        )
        for i in range(8)
    ]
    reader = StructuredTool(
        name="read_conversation_history", description="Read history",
        args_schema={"type": "object"}, coroutine=AsyncMock(),
    )
    model = SimpleNamespace(profile={"max_input_tokens": 8192}, ainvoke=AsyncMock())
    anchor = AgentRun(context_summary="Preserve the original constraint")
    with patch.object(
        agent_memory.agent_repository, "list_conversation_memory_runs",
        new=AsyncMock(return_value=(anchor, history)),
    ), patch.object(
        agent_memory.agent_repository, "save_conversation_summary", new=AsyncMock(),
    ) as save:
        prepared = asyncio.run(agent_memory.prepare_conversation_memory(
            AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
            [{"role": "system", "content": "rules"}], [reader],
        ))
    model.ainvoke.assert_not_awaited()
    save.assert_not_awaited()
    assert len(prepared.messages) == 17 and prepared.model_usage["model_calls"] == 0
    assert prepared.messages[0]["content"].endswith(anchor.context_summary)
    assert "read_conversation_history(run_id='run-0'" in prepared.messages[1]["content"]
    assert "old file" not in prepared.messages[1]["content"]
    assert "recent file" in prepared.messages[-2]["content"]
    for i in range(8):
        assert f"Keep rule {i}" in prepared.messages[2 * i + 1]["content"]
        assert prepared.messages[2 * i + 2]["content"] == f"Answer {i}"


def test_agent_memory_compaction_leaves_headroom() -> None:
    from langchain_core.messages import AIMessage

    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    async def check():
        history = [
            AgentRun(id=f"run-{index}", status="succeeded", goal=f"q{index}", result="中" * 3000)
            for index in range(8)
        ]
        anchor = None

        async def list_runs(_db, _run, *, limit):
            return anchor, history

        async def save_summary(_db, run, summary):
            nonlocal anchor, history
            anchor = SimpleNamespace(context_summary=summary)
            history = history[next(i for i, item in enumerate(history) if item.id == run.id) + 1:]
            return True

        model = SimpleNamespace(
            profile={"max_input_tokens": 32768},
            ainvoke=AsyncMock(return_value=AIMessage(content="Important constraints. " * 50)),
        )
        registered = SimpleNamespace(meta={}, provider_type="deepseek")
        base = [{"role": "system", "content": "rules"}]
        with patch.object(
            agent_memory.agent_repository, "list_conversation_memory_runs", new=list_runs,
        ), patch.object(
            agent_memory.agent_repository, "save_conversation_summary", new=save_summary,
        ):
            prepared = await agent_memory.prepare_conversation_memory(
                AsyncMock(), AgentRun(goal="continue"), registered, model, base, [],
            )
            budget = agent_memory._memory_budget(base, [], registered, model)
            assert agent_memory._approx_tokens(prepared.messages) <= budget // 2
            assert prepared.messages[-1]["content"] == "中" * 3000
            assert model.ainvoke.await_count == 1
            history.append(AgentRun(id="next", status="succeeded", goal="q next", result="中" * 3000))
            reused = await agent_memory.prepare_conversation_memory(
                AsyncMock(), AgentRun(goal="continue again"), registered, model, base, [],
            )
            assert model.ainvoke.await_count == 1, "Next message recompressed the existing summary"
            assert reused.messages[0]["content"].endswith(anchor.context_summary)
            assert reused.messages[-1]["content"] == "中" * 3000
            assert reused.model_usage["model_calls"] == 0

    asyncio.run(check())


def test_agent_memory_summary_options_match_provider() -> None:
    from copy import deepcopy

    from langchain_core.messages import AIMessage

    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    async def check():
        history = [
            AgentRun(id=f"run-{index}", status="succeeded", goal="q", result="a" * 3000)
            for index in range(8)
        ]
        for provider, parameters, output_key in (
            ("deepseek", {"extra_body": {"thinking": {"type": "enabled"}, "custom": True}}, "max_tokens"),
            ("google_genai", {}, "max_output_tokens"),
            ("ollama", {}, "num_predict"),
            ("openai_compatible", {"max_completion_tokens": 512}, "max_completion_tokens"),
            ("anthropic", {"max_tokens": 512}, "max_tokens"),
        ):
            original = deepcopy(parameters)
            model = SimpleNamespace(
                profile={"max_input_tokens": 32768},
                ainvoke=AsyncMock(return_value=AIMessage(content="Concise summary.")),
            )
            with patch.object(
                agent_memory.agent_repository, "list_conversation_memory_runs",
                new=AsyncMock(return_value=(None, history)),
            ), patch.object(
                agent_memory.agent_repository, "save_conversation_summary", new=AsyncMock(return_value=True),
            ):
                await agent_memory.prepare_conversation_memory(
                    AsyncMock(), AgentRun(goal="continue"),
                    SimpleNamespace(meta={"request_params": parameters}, provider_type=provider),
                    model, [{"role": "system", "content": "rules"}], [],
                )
            options = model.ainvoke.call_args.kwargs
            assert 0 < options.get(output_key, 0) <= parameters.get(output_key, 4096), options
            if provider == "deepseek":
                assert options["extra_body"] == {"thinking": {"type": "disabled"}, "custom": True}
            assert parameters == original, "Summary options changed the main model configuration"

    asyncio.run(check())


def test_agent_memory_rolls_up_bounded_history_page() -> None:
    from langchain_core.messages import AIMessage

    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    history = [
        AgentRun(id=f"run-{index}", status="succeeded", goal=f"q{index}", result="short answer")
        for index in range(agent_memory.MAX_MEMORY_RUNS)
    ]
    model = SimpleNamespace(
        profile={"max_input_tokens": 1_000_000},
        ainvoke=AsyncMock(return_value=AIMessage(content="Constraints from the oldest turns.")),
    )
    with patch.object(
        agent_memory.agent_repository, "list_conversation_memory_runs",
        new=AsyncMock(return_value=(None, history)),
    ), patch.object(
        agent_memory.agent_repository, "save_conversation_summary", new=AsyncMock(return_value=True),
    ) as save:
        prepared = asyncio.run(agent_memory.prepare_conversation_memory(
            AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
            [{"role": "system", "content": "rules"}], [],
        ))
    assert model.ainvoke.await_count == 1
    assert save.call_args.args[1].id == history[-7].id
    assert prepared.messages[0]["content"].endswith("Constraints from the oldest turns.")
    assert prepared.messages[-1]["content"] == "short answer"


def test_agent_memory_summary_failure_preserves_history_and_usage() -> None:
    from langchain_core.messages import AIMessage

    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    async def check():
        history = [
            AgentRun(id=f"run-{index}", status="succeeded", goal="q", result="中" * 3000)
            for index in range(8)
        ]
        for content, metadata, saved in (
            ("Incomplete summary", {"finish_reason": "length"}, True),
            ("", {}, True),
            ("s" * 12001, {}, True),
            ("Valid summary", {}, False),
        ):
            response = AIMessage(
                content=content, response_metadata=metadata,
                usage_metadata={"input_tokens": 20, "output_tokens": 4, "total_tokens": 24},
            )
            model = SimpleNamespace(profile={"max_input_tokens": 32768}, ainvoke=AsyncMock(return_value=response))
            with patch.object(
                agent_memory.agent_repository, "list_conversation_memory_runs",
                new=AsyncMock(return_value=(SimpleNamespace(context_summary="Retain earlier constraints"), history)),
            ), patch.object(
                agent_memory.agent_repository, "save_conversation_summary", new=AsyncMock(return_value=saved),
            ) as save:
                prepared = await agent_memory.prepare_conversation_memory(
                    AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
                    [{"role": "system", "content": "rules"}], [],
                )
            assert prepared.messages[0]["content"].endswith("Retain earlier constraints")
            assert prepared.messages[-1]["content"] == "中" * 3000
            assert prepared.model_usage["compaction"]["total_tokens"] == 24
            if saved:
                save.assert_not_awaited()

        async def slow(*args, **kwargs):
            await asyncio.Event().wait()

        model.ainvoke.side_effect = slow
        with patch.object(
            agent_memory.agent_repository, "list_conversation_memory_runs",
            new=AsyncMock(return_value=(None, history)),
        ), patch.object(
            agent_memory.agent_repository, "save_conversation_summary", new=AsyncMock(),
        ) as save:
            model.ainvoke.reset_mock()
            skipped = await agent_memory.prepare_conversation_memory(
                AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
                [{"role": "system", "content": "rules"}], [], timeout_seconds=0,
            )
            assert skipped.messages[-1]["content"] == "中" * 3000
            model.ainvoke.assert_not_awaited()
            fallback = await agent_memory.prepare_conversation_memory(
                AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
                [{"role": "system", "content": "rules"}], [], timeout_seconds=0.001,
            )
            assert fallback.messages[-1]["content"] == "中" * 3000
            assert fallback.model_usage["model_calls"] == 0
            save.assert_not_awaited()
            model.ainvoke.side_effect = asyncio.CancelledError()
            try:
                await agent_memory.prepare_conversation_memory(
                    AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
                    [{"role": "system", "content": "rules"}], [],
                )
            except asyncio.CancelledError:
                pass
            else:
                raise AssertionError("Worker cancellation must propagate")

    asyncio.run(check())


def test_agent_memory_reports_real_compaction_progress() -> None:
    from langchain_core.messages import AIMessage

    from app.application.agents.access.service import external_progress_events
    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    async def check():
        history = [
            AgentRun(id=f"run-{i}", status="succeeded", goal="q", result="a" * 3000)
            for i in range(8)
        ]
        stages = []

        async def progress(status):
            stages.append(status)

        async def summarize(*args, **kwargs):
            assert stages == ["running"], "Compression started before its progress event"
            return AIMessage(content="Concise summary.")

        model = SimpleNamespace(profile={"max_input_tokens": 32768}, ainvoke=AsyncMock(side_effect=summarize))
        with patch.object(
            agent_memory.agent_repository, "list_conversation_memory_runs",
            new=AsyncMock(return_value=(None, history)),
        ), patch.object(
            agent_memory.agent_repository, "save_conversation_summary", new=AsyncMock(return_value=True),
        ):
            for failure in (None, RuntimeError("provider unavailable")):
                stages.clear()
                model.ainvoke.side_effect = failure or summarize
                await agent_memory.prepare_conversation_memory(
                    AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
                    [{"role": "system", "content": "rules"}], [], on_compaction=progress,
                )
                assert stages == ["running", "failed" if failure else "succeeded"]
            stages.clear()
            model.profile = {"max_input_tokens": 1_000_000}
            await agent_memory.prepare_conversation_memory(
                AsyncMock(), AgentRun(goal="continue"), SimpleNamespace(meta={}), model,
                [{"role": "system", "content": "rules"}], [], on_compaction=progress,
            )
            assert stages == [], "Reusing history showed a fake compression step"

        from app.domain.agents.runtime.callbacks import compaction_event

        for status in ("running", "succeeded", "failed"):
            event = compaction_event(0, status)
            projected = external_progress_events([{
                **event, "reasoning": "private summary", "input": {"messages": "private history"},
                "output": "private output", "sequence": 12,
            }], "running")
            assert len(projected) == 1
            public = projected[0].model_dump()
            assert public["type"] == "compaction" and public["status"] == status
            assert public["stage"] == status and public["sequence"] == 12
            assert "private" not in str(public)

    asyncio.run(check())


def test_agent_tool_group_count_query_is_scoped() -> None:
    from sqlalchemy.dialects import postgresql

    from app.infra.db.repositories.tools import repository

    async def check():
        db = SimpleNamespace(execute=AsyncMock(return_value=[("app-1", 10)]))
        counts = await repository.list_application_tool_group_count_map(
            db, "workspace-1", ["app-1", "app-2"], exclude_tool_ids=("implicit-bash",),
        )
        assert counts == {"app-1": 10, "app-2": 0}
        statement = db.execute.call_args.args[0].compile(dialect=postgresql.dialect())
        sql = str(statement)
        assert "count(DISTINCT CASE" in sql
        assert "application_tool_bindings.workspace_id =" in sql
        assert "tools.workspace_id = application_tool_bindings.workspace_id" in sql
        assert "tools.source_id" in sql
        assert "implicit-bash" in str(statement.params)
        db.execute.reset_mock()
        assert await repository.list_application_tool_group_count_map(db, "workspace-1", []) == {}
        db.execute.assert_not_called()

    asyncio.run(check())


def test_agent_memory_query_is_bounded_and_projected() -> None:
    from sqlalchemy.dialects import postgresql

    from app.entities.runs import AgentRun
    from app.infra.db.repositories.agents import repository as agent_repository

    statements = []

    class EmptyResult:
        def mappings(self):
            return self

        def first(self):
            return None

        def all(self):
            return []

    class FakeDatabase:
        def get_bind(self):
            return SimpleNamespace(dialect=postgresql.dialect())

        async def execute(self, statement):
            statements.append(statement)
            return EmptyResult()

    asyncio.run(
        agent_repository.list_conversation_memory_runs(
            FakeDatabase(),  # type: ignore[arg-type]
            AgentRun(
                workspace_id="ws-1",
                agent_id="agent-1",
                requested_by_user_id="user-1",
                conversation_id="conversation-1",
            ),
            limit=7,
        )
    )
    compiled = [
        str(
            statement.compile(
                dialect=postgresql.dialect(),
                compile_kwargs={"literal_binds": True},
            )
        )
        for statement in statements
    ]
    assert "LIMIT 7" in compiled[-1]
    for sql in compiled:
        assert "agent_runs.goal" in sql
        assert "agent_run_states.result" in sql
        assert "agent_run_states.context_summary" in sql
        assert "agent_run_snapshots" not in sql
        assert "agent_run_events" not in sql
        assert "agent_run_states.plan" not in sql
        assert "agent_run_states.checkpoint" in sql and "-> 'harness'" in sql
        assert "'inputs'" in sql and "AS input_history" in sql
    # Only the small input/answer history subtree is loaded, never the full
    # checkpoint's tool outputs or serialized model transcript.
    assert all("checkpoint" not in query.selected_columns.keys() for query in statements)

def test_mcp_server_to_response() -> None:
    from mcp.types import Tool as McpTool

    from app.domain.tools.catalog.service import McpCatalogLeaf
    from app.domain.tools.mcp.service import (
        effective_mcp_tool_policy_mode,
        mcp_server_to_response,
        mcp_tool_definition_hash,
    )
    from app.entities.tools import (
        McpServer,
        Tool,
        ToolPolicy,
        ToolSource,
        ToolVersion,
    )

    server = McpServer(
        id="mcp-1",
        workspace_id="ws-1",
        name="docs",
        url="https://tools.example.com/mcp",
        bearer_token_ciphertext="cipher",
        bearer_token_hint="abcd",
        tools=[
            {
                "name": "search",
                "description": "Search public records.",
                "input_schema": {"type": "object"},
                "annotations": {
                    "readOnlyHint": True,
                    "destructiveHint": False,
                },
            },
            {
                "name": "unknown",
                "description": "Unclassified operation.",
                "input_schema": {"type": "object"},
            },
        ],
        status="active",
        last_error=None,
        created_by_user_id="user-1",
    )
    source = ToolSource(
        id="source-1",
        workspace_id="ws-1",
        mcp_server_id="mcp-1",
        kind="mcp",
        created_by_user_id="user-1",
    )
    search_tool = Tool(
        id="tool-search",
        workspace_id="ws-1",
        source_id=source.id,
        kind="mcp",
        stable_key="search",
        function_name="mcp_search_12345678",
        current_version_id="version-search",
        created_by_user_id="user-1",
    )
    search_definition = McpTool(
        name="search",
        description="Search public records.",
        input_schema={"type": "object"},
        annotations={"readOnlyHint": True, "destructiveHint": False},
    )
    search_hash = mcp_tool_definition_hash(search_definition)
    search_version = ToolVersion(
        id="version-search",
        workspace_id="ws-1",
        tool_id=search_tool.id,
        description="Search public records.",
        input_schema={"type": "object"},
        execution_spec={
            "server_id": "mcp-1",
            "tool_name": "search",
            "annotations": {"readOnlyHint": True, "destructiveHint": False},
        },
        definition_hash=search_hash,
    )
    stale_policy = ToolPolicy(
        workspace_id="ws-1",
        tool_id=search_tool.id,
        tool_version_id=search_version.id,
        definition_hash="stale",
        approval="auto",
        effect="external_read",
    )
    unknown_tool = Tool(
        id="tool-unknown",
        workspace_id="ws-1",
        source_id=source.id,
        kind="mcp",
        stable_key="unknown",
        function_name="mcp_unknown_12345678",
        current_version_id="version-unknown",
        created_by_user_id="user-1",
    )
    unknown_version = ToolVersion(
        id="version-unknown",
        workspace_id="ws-1",
        tool_id=unknown_tool.id,
        description="Unclassified operation.",
        input_schema={"type": "object"},
        execution_spec={
            "server_id": "mcp-1",
            "tool_name": "unknown",
            "annotations": None,
        },
        definition_hash="u" * 64,
    )
    leaves = [
        McpCatalogLeaf(source, search_tool, search_version, stale_policy),
        McpCatalogLeaf(source, unknown_tool, unknown_version, None),
    ]
    response = mcp_server_to_response(server, leaves)
    assert response.id == "mcp-1"
    assert response.workspace_id == "ws-1"
    assert response.url == "https://tools.example.com/mcp"
    assert response.has_bearer_token is True
    assert response.bearer_token_hint == "abcd"
    assert response.tools[0].policy_mode == "approval_required"
    assert response.tools[1].policy_mode == "approval_required"

    assert mcp_server_to_response(server).tools == []
    assert (
        effective_mcp_tool_policy_mode(
            McpTool(
                name="delete",
                input_schema={"type": "object"},
                annotations={"readOnlyHint": True, "destructiveHint": True},
            ),
            None,
        )
        == "approval_required"
    )
    stale_policy.definition_hash = search_hash
    response = mcp_server_to_response(server, leaves)
    assert response.tools[0].policy_mode == "read_only"
    assert response.tools[0].definition_hash == search_hash

def test_unified_mcp_policy_projection_fails_closed_and_honors_kill_switch() -> None:
    from app.domain.tools.catalog.service import (
        McpCatalogLeaf,
        legacy_mcp_policy_mode,
    )
    from app.entities.tools import Tool, ToolPolicy, ToolSource, ToolVersion

    source = ToolSource(id="source-1", workspace_id="ws-1", kind="mcp")
    tool = Tool(
        id="tool-1",
        workspace_id="ws-1",
        source_id=source.id,
        kind="mcp",
        current_version_id="version-2",
    )
    version = ToolVersion(
        id="version-2",
        workspace_id="ws-1",
        tool_id=tool.id,
        definition_hash="b" * 64,
    )
    policy = ToolPolicy(
        workspace_id="ws-1",
        tool_id=tool.id,
        tool_version_id=version.id,
        definition_hash=version.definition_hash,
        approval="auto",
        effect="external_read",
    )
    leaf = McpCatalogLeaf(source=source, tool=tool, version=version, policy=policy)
    assert legacy_mcp_policy_mode(leaf) == "read_only"

    policy.definition_hash = "a" * 64
    assert legacy_mcp_policy_mode(leaf) == "approval_required"

    tool.status = "disabled"
    assert legacy_mcp_policy_mode(leaf) == "disabled"

def test_agent_live_stream_round_trip() -> None:
    from tests.support import settings

    from app.infra.agents import live_stream as agent_live_stream

    class FakeRedis:
        def __init__(self) -> None:
            self.entries: list[tuple[str, dict[str, str]]] = []
            self.expirations: list[tuple[str, int]] = []
            self.read_blocks: list[int] = []

        async def xadd(self, name, fields, **kwargs):
            entry_id = f"1700000000000-{len(self.entries)}"
            self.entries.append((entry_id, fields))
            assert name == agent_live_stream.live_stream_key("run-1")
            assert kwargs["maxlen"] == agent_live_stream.LIVE_STREAM_MAXLEN
            return entry_id

        async def expire(self, name, seconds):
            self.expirations.append((name, seconds))
            return True

        def pipeline(self, transaction=False):
            assert transaction is False
            redis = self

            class FakePipeline:
                def __init__(self) -> None:
                    self.commands = []

                async def __aenter__(self):
                    return self

                async def __aexit__(self, exc_type, exc, traceback):
                    return False

                def xadd(self, *args, **kwargs):
                    self.commands.append(("xadd", args, kwargs))

                def expire(self, *args, **kwargs):
                    self.commands.append(("expire", args, kwargs))

                async def execute(self):
                    results = []
                    for name, args, kwargs in self.commands:
                        results.append(await getattr(redis, name)(*args, **kwargs))
                    return results

            return FakePipeline()

        async def xread(self, streams, **kwargs):
            self.read_blocks.append(kwargs["block"])
            name, cursor = next(iter(streams.items()))
            return [
                (
                    name,
                    [entry for entry in self.entries if entry[0] > cursor],
                )
            ]

        async def xrevrange(self, name, count):
            assert name == agent_live_stream.live_stream_key("run-1")
            assert count == 1
            return self.entries[-1:][::-1]

        async def aclose(self):
            return None

    async def assert_round_trip() -> None:
        fake = FakeRedis()
        original_client = agent_live_stream._redis_client
        agent_live_stream._redis_client = lambda _settings: fake
        try:
            publisher = agent_live_stream.AgentLiveStreamPublisher(
                settings(),
                "run-1",
            )
            assert publisher.cursor == "0-0"
            await publisher.start()
            await publisher.publish({"type": "process", "event": {}})
            await publisher.publish(
                {
                    "type": "answer_delta",
                    "delta": "hello",
                    "stream_epoch": "worker-1",
                }
            )
            await publisher.publish(
                {
                    "type": "reasoning_delta",
                    "delta": "thinking",
                    "stream_epoch": "worker-1",
                }
            )
            assert publisher.cursor == "1700000000000-1"
            successor = agent_live_stream.AgentLiveStreamPublisher(settings(), "run-1")
            await successor.start()
            assert successor.cursor == publisher.cursor
            await successor.close()
            await publisher.publish(
                {
                    "type": "answer_reset",
                    "stream_epoch": "worker-1",
                }
            )
            reader = agent_live_stream.AgentLiveStreamReader(settings(), "run-1")
            events = await reader.read(
                "0-0",
                agent_live_stream.LIVE_STREAM_MAX_BLOCK_MS + 1000,
            )
            await publisher.close()
            await reader.close()
        finally:
            agent_live_stream._redis_client = original_client
        assert events == [
            (
                "1700000000000-0",
                {
                    "type": "answer_delta",
                    "delta": "hello",
                    "stream_epoch": "worker-1",
                },
            ),
            (
                "1700000000000-1",
                {
                    "type": "reasoning_delta",
                    "delta": "thinking",
                    "stream_epoch": "worker-1",
                },
            ),
            (
                "1700000000000-2",
                {
                    "type": "answer_reset",
                    "stream_epoch": "worker-1",
                },
            ),
        ]
        assert fake.expirations == [
            (
                agent_live_stream.live_stream_key("run-1"),
                agent_live_stream.LIVE_STREAM_TTL_SECONDS,
            ),
            (
                agent_live_stream.live_stream_key("run-1"),
                agent_live_stream.LIVE_STREAM_TTL_SECONDS,
            ),
            (
                agent_live_stream.live_stream_key("run-1"),
                agent_live_stream.LIVE_STREAM_TTL_SECONDS,
            ),
        ]
        assert fake.read_blocks == [agent_live_stream.LIVE_STREAM_MAX_BLOCK_MS]

    asyncio.run(assert_round_trip())

def test_mcp_private_network_policy() -> None:
    from app.adapters.mcp.client import (
        McpClientError,
        validate_mcp_destination,
    )

    asyncio.run(validate_mcp_destination("http://8.8.8.8/mcp", False))
    asyncio.run(validate_mcp_destination("http://127.0.0.1:8081/sse", True))
    try:
        asyncio.run(validate_mcp_destination("http://127.0.0.1:8081/sse", False))
    except McpClientError as exc:
        assert str(exc) == "Private MCP server addresses are not allowed."
    else:
        raise AssertionError("Private MCP address was accepted without opt-in")

def test_mcp_server_create_request_transport_matrix() -> None:
    from pydantic import ValidationError

    from app.schemas.tools.mcp import McpServerCreateRequest, McpServerResponse

    assert "stdio_command" not in McpServerResponse.model_fields

    compatible = McpServerCreateRequest(
        name="Existing client",
        url="https://tools.example.com/mcp",
    )
    assert compatible.transport == "streamable_http"
    assert not hasattr(compatible, "stdio_config")

    sse = McpServerCreateRequest(
        name="Legacy SSE",
        transport="sse",
        url="https://tools.example.com/sse/",
        bearer_token="token",
    )
    assert sse.url == "https://tools.example.com/sse/"

    retired = McpServerResponse.model_validate(
        {
            "id": "mcp-retired",
            "workspace_id": "ws-1",
            "name": "Retired stdio",
            "transport": "stdio",
            "url": None,
            "network_policy": "public_only",
            "has_bearer_token": False,
            "bearer_token_hint": None,
            "oauth_enabled": False,
            "oauth_connected": False,
            "long_tasks_enabled": False,
            "tools": [],
            "status": "disabled",
            "last_error": "MCP stdio transport has been removed.",
            "created_by_user_id": "user-1",
            "created_at": "2026-12-08T00:00:00Z",
            "updated_at": "2026-12-08T00:00:00Z",
        }
    )
    assert retired.transport == "stdio"
    assert retired.status == "disabled"

    invalid_payloads = (
        {"name": "Missing URL", "transport": "sse"},
        {
            "name": "Local",
            "transport": "stdio",
            "stdio_config": {"command": "/usr/bin/python3"},
        },
        {
            "name": "Local without config",
            "transport": "stdio",
        },
        {
            "name": "Remote profile",
            "url": "https://tools.example.com/mcp",
            "stdio_config": {"command": "/usr/bin/python3"},
        },
        {
            "name": "stdio URL",
            "transport": "stdio",
            "stdio_config": {"command": "/usr/bin/python3"},
            "url": "https://tools.example.com/mcp",
        },
        {
            "name": "stdio command",
            "transport": "stdio",
            "stdio_config": {"command": "/usr/bin/python3"},
            "command": "/bin/sh",
        },
        {
            "name": "legacy stdio profile",
            "transport": "stdio",
            "stdio_profile": "local-test",
        },
    )
    for payload in invalid_payloads:
        try:
            McpServerCreateRequest.model_validate(payload)
        except ValidationError:
            continue
        raise AssertionError(f"Invalid MCP server payload accepted: {payload}")


def test_web_page_delivery_instructions_match_preview_capabilities() -> None:
    from app.application.agents.runs.service import execution_messages

    messages = execution_messages(
        SimpleNamespace(
            instructions="Build useful pages.",
            application_snapshot={},
            goal="Create an interactive page.",
            attachment_context="",
        )
    )
    protocol = messages[0]["content"]
    assert "self-contained .html" in protocol
    assert "create and export" in protocol
    assert "download_url as a Markdown link labeled with the filename" in protocol
    assert "Inline all CSS and JavaScript" in protocol
    assert "storage are unavailable in the preview" in protocol
    assert "If the user only asks for code or an explanation" in protocol
    assert "use bash to create and export" in protocol
    assert "/workspace/outputs/" in protocol
    assert "artifacts[].download_url" in protocol
    assert "use the actual rows" in protocol
    assert "reconcile" in protocol
    assert "one short summary" in protocol
    assert "code fences on separate lines" in protocol
    assert "pymupdf.Font('cjk')" in protocol
    assert "pdf_kit.Report" in protocol
    assert "Omit decorative bars and rules unless requested or in the template" in protocol
    assert "contact-sheet.png" in protocol
    assert "office_design/web.py" in protocol
    assert "PDF, Word, spreadsheet or presentation Skills" in protocol
    assert "only when the user requests those formats" in protocol
    assert "authorized file-producing tool" not in protocol
    assert messages[-1]["content"] == "Create an interactive page."


def test_empty_conversation_files_do_not_request_directory_scans() -> None:
    from app.application.agents.runs.service import execution_messages

    for files in (
        [],
        [{"path": "removed.docx", "deleted": True}],
        [{"path": "policy.docx", "role": "work"}],
    ):
        messages = execution_messages(
            SimpleNamespace(
                instructions="Answer from the configured knowledge base.",
                application_snapshot={"project": {"id": "files", "files": files}},
                goal="What does the reimbursement form contain?",
                attachment_context="",
            )
        )
        protocol = messages[0]["content"]
        if any(not item.get("deleted") for item in files):
            assert "private persistent project" in protocol
            assert "project_saved" in protocol
        else:
            assert "no uploaded or saved project files" in protocol
            assert "List those directories" not in protocol
            assert "Do not scan project directories" in protocol
        assert messages[-1]["content"] == "What does the reimbursement form contain?"


def test_provider_truncation_never_completes_agent() -> None:
    from langchain_core.messages import AIMessage

    from app.domain.agents.runtime import create_agent_tool, run_agent

    async def check():
        invoked = []

        async def execute(raw):
            invoked.append(raw)
            raise AssertionError("A truncated tool call was executed")

        tool = create_agent_tool(
            name="echo",
            description="Echo",
            parameters={"type": "object", "properties": {}},
            execute=execute,
        )
        for metadata in (
            {"stop_reason": "max_tokens"},
            {"finish_reason": "MAX_TOKENS"},
            {"stopReason": "max_tokens"},
            {"finish_reason": "length"},
            {"done_reason": "length"},
            {"finish_reason": "lengthlength"},
            {"finish_reason": "MAX_TOKENSMAX_TOKENS"},
            {"stopReason": "model_context_window_exceeded"},
        ):
            for streaming in (False, True):
                for with_tools in (False, True):
                    events = []
                    calls = (
                        [{"name": "echo", "args": {}, "id": "c1"}]
                        if with_tools else []
                    )

                    class Model:
                        def __init__(self):
                            self.turn = 0

                        def bind_tools(self, _tools):
                            return self

                        def response(self):
                            self.turn += 1
                            return AIMessage(
                                content="Incomplete answer" if self.turn == 1 else "Stopped safely",
                                response_metadata=metadata if self.turn == 1 else {"finish_reason": "stop"},
                                tool_calls=calls if self.turn == 1 else [],
                            )

                        async def ainvoke(self, _messages):
                            return self.response()

                        async def astream(self, _messages):
                            response = self.response()
                            yield AIMessageChunk(content=response.content)
                            yield AIMessageChunk(
                                content="", response_metadata=response.response_metadata, tool_calls=response.tool_calls
                            )

                    async def record(event):
                        events.append(event)

                    model = Model()
                    result = await run_agent(
                        model, [{"role": "user", "content": "Work"}], [tool],
                        on_event=record if streaming else None,
                    )
                    assert model.turn == 2
                    assert result.content == "Stopped safely"
                    if with_tools:
                        assert any(event.get("status") == "failed" for event in result.events)
                    else:
                        assert not result.events
                    if streaming:
                        assert any(event["type"] == "answer_reset" for event in events)
        assert not invoked

    asyncio.run(check())


def test_truncation_retries_once_across_checkpoint() -> None:
    from langchain_core.messages import AIMessage

    from app.domain.agents.runtime import AgentRunnerError, run_agent

    async def check():
        saved = []

        class Model:
            turns = 0

            async def ainvoke(self, messages):
                self.turns += 1
                if self.turns > 1:
                    assert "truncated" in messages[-1].content
                    assert all("incomplete draft" not in item.content for item in messages)
                return AIMessage(
                    content="incomplete draft",
                    response_metadata={"finish_reason": "length"},
                    usage_metadata={"input_tokens": 5, "output_tokens": 7, "total_tokens": 12},
                )

        async def save(checkpoint, phase):
            assert phase == "agent"
            if checkpoint["turn"] and not saved:
                saved.append(checkpoint)

        model = Model()
        for limit, checkpoint, expected in ((1, None, 1), (6, None, 2), (6, "resume", 1)):
            model.turns = int(bool(checkpoint))
            try:
                await run_agent(
                    model, [{"role": "user", "content": "Work"}], [],
                    max_turns=limit, on_checkpoint=save,
                    checkpoint=saved[0] if checkpoint else None,
                )
            except AgentRunnerError as exc:
                assert "truncated" in str(exc)
            else:
                raise AssertionError("Repeated truncation completed the run")
            assert model.turns == expected + int(bool(checkpoint))
        assert len(saved) == 1 and saved[0]["turn"] == 1
        assert saved[0]["model_usage"]["total_tokens"] == 12

    asyncio.run(check())


def test_context_compaction_reads_middle_history_and_restores_constraints() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    from app.domain.agents.runtime.context import AgentContextManager

    marker = "Never publish the source files; save changes under /workspace/project."
    requests = []

    class Summarizer:
        async def ainvoke(self, messages):
            requests.append(messages)
            memory = {
                "goals": ["Complete the project"],
                "user_constraints": [marker] if marker in messages[-1].content else [],
                "decisions": [], "files": [], "pending_work": [],
                "completed_work": [], "important_results": [],
            }
            return AIMessage(content=json.dumps(memory), usage_metadata={
                "input_tokens": 10, "output_tokens": 10, "total_tokens": 20,
            })

    messages = [
        SystemMessage(content="Trusted rules"),
        HumanMessage(content="Complete the project " + "x" * 1800),
        AIMessage(content="Analyzing " + "y" * 1000),
        HumanMessage(content="a" * 5000 + "\n" + marker + "\n" + "b" * 5000),
        AIMessage(content="Completed one step"),
        *[HumanMessage(content=f"Continue {index}") for index in range(6)],
    ]
    manager = AgentContextManager(Summarizer(), 4096)
    prepared, usage = asyncio.run(manager.prepare(messages, []))
    assert any(marker in request[-1].content for request in requests), (
        "A constraint in the middle never reached the summary model"
    )
    assert len(requests) > 1
    assert usage["compaction"]["model_calls"] == len(requests)
    assert marker in str(prepared)
    assert manager.memory["user_constraints"] == [marker]
    restored = AgentContextManager(Summarizer(), 4096)
    restored.restore(manager.memory)
    # A later summary must keep earlier constraints even if the model omits them.
    subsequent = [*prepared[:2], AIMessage(content="c" * 5000), *prepared[2:]]
    again, _ = asyncio.run(restored.prepare(subsequent, []))
    assert marker in str(again)
    assert restored.memory["user_constraints"] == [marker]
    assert manager.tokens(again, []) <= int(4096 * 0.8) - 1024
    assert messages[3].content == "a" * 5000 + "\n" + marker + "\n" + "b" * 5000


def test_agent_context_compaction_progress_reaches_stream() -> None:
    from langchain_core.messages import AIMessage, AIMessageChunk

    from app.domain.agents.runtime import AgentRunnerError, run_agent
    from app.domain.agents.runtime.capabilities import CapabilityRegistry
    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager
    from app.domain.agents.runtime.extensions import ExtensionRuntime
    from app.domain.agents.runtime.session import AgentSession

    async def check():
        events = []
        messages = [
            {"role": "system", "content": "Trusted rules"},
            {"role": "user", "content": "Older question " + "x" * 3000},
            {"role": "assistant", "content": "Older answer " + "y" * 3000},
            *[{"role": "user", "content": f"Continue {i}"} for i in range(6)],
        ]
        model = SimpleNamespace(ainvoke=AsyncMock(return_value=AIMessage(
            content=json.dumps({key: [] for key in MEMORY_FIELDS})
        )))

        async def stream(_messages):
            assert [item["event"]["status"] for item in events if item.get("event", {}).get("type") == "compaction"] == ["running", "succeeded"]
            yield AIMessageChunk(content="Answer")

        async def record(event):
            events.append(event)

        model.astream = stream
        model.bind_tools = lambda _tools: model
        registry = CapabilityRegistry(ExtensionRuntime([]), [])
        await run_agent(
            model, messages, [], on_event=record,
            session=AgentSession(registry, AgentContextManager(model, 4096)),
        )
        progress = [item["event"] for item in events if item.get("event", {}).get("type") == "compaction"]
        assert [item["status"] for item in progress] == ["running", "succeeded"]
        assert all(item["turn"] == 1 and not item["reasoning"] for item in progress)
        assert all("Older" not in str(item) for item in progress)

        events.clear()
        model.ainvoke.side_effect = ValueError("Compaction failed")
        try:
            await run_agent(
                model, messages, [], on_event=record,
                session=AgentSession(registry, AgentContextManager(model, 4096)),
            )
        except AgentRunnerError:
            pass
        else:
            raise AssertionError("A failed context compaction continued the run")
        assert [item["event"]["status"] for item in events] == ["running", "failed"]

    asyncio.run(check())


def test_structured_context_memory_checkpoint_and_failure_atomicity() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    from app.domain.agents.runtime import deserialize_agent_state, serialize_agent_state
    from app.domain.agents.runtime.capabilities import CapabilityRegistry
    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager
    from app.domain.agents.runtime.extensions import ExtensionRuntime
    from app.domain.agents.runtime.session import AgentSession
    from app.domain.agents.runtime.usage import empty_usage

    memory = {key: [] for key in MEMORY_FIELDS}
    memory["user_constraints"] = ["Keep the private source files local"]
    memory["files"] = ["/workspace/project/main.py"]
    messages = [
        SystemMessage(content="System rules"), HumanMessage(content="Build the project"),
        AIMessage(content="old work " * 1000),
        *[HumanMessage(content=f"Latest request {index}") for index in range(6)],
    ]

    async def check():
        model = SimpleNamespace(ainvoke=AsyncMock(return_value=AIMessage(content=json.dumps(memory))))
        registry = CapabilityRegistry(ExtensionRuntime([]), [])
        manager = AgentContextManager(model, 4096)
        session = AgentSession(registry, manager)
        state = deserialize_agent_state({
            "messages": serialize_agent_state({"messages": messages})["messages"],
            "model_usage": empty_usage(), "harness": {},
        })
        prepared = await session.prepare_turn(state)
        assert prepared["harness"]["context_memory"] == memory
        assert prepared["harness"]["compaction_count"] == 1
        checkpoint = json.loads(json.dumps(serialize_agent_state(prepared)))
        restored_state = deserialize_agent_state(checkpoint)
        restored_manager = AgentContextManager(model, 4096)
        restored_session = AgentSession(CapabilityRegistry(ExtensionRuntime([]), []), restored_manager)
        await restored_session.prepare_turn(restored_state)
        assert restored_manager.snapshot() == memory
        assert state["harness"] == {} and state["messages"] == messages

        bad_responses = (
            AIMessage(content=""), AIMessage(content="not JSON"),
            AIMessage(content='{"goals": []}'),
            AIMessage(content=json.dumps(memory), response_metadata={"stopReason": "max_tokens"}),
            AIMessage(content=json.dumps({**memory, "user_constraints": ["x" * 5000]})),
        )
        for response in bad_responses:
            model.ainvoke = AsyncMock(return_value=response)
            failed_manager = AgentContextManager(model, 4096)
            failed_manager.restore(memory)
            try:
                await failed_manager.prepare(messages, [])
            except ValueError:
                pass
            else:
                raise AssertionError("Invalid compaction silently removed history")
            assert failed_manager.snapshot() == memory
            assert len(messages[2].content) == 9000

    asyncio.run(check())


def test_context_memory_keeps_latest_repeated_requirement() -> None:
    from langchain_core.messages import AIMessage, HumanMessage

    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager

    original = {key: [] for key in MEMORY_FIELDS}
    original["user_constraints"] = ["Use dark mode", "Use light mode"]
    update = {**original, "user_constraints": ["Use dark mode"]}
    model = SimpleNamespace(ainvoke=AsyncMock(return_value=AIMessage(content=json.dumps(update))))
    manager = AgentContextManager(model, 4096)
    manager.restore(original)
    messages = [AIMessage(content="Earlier work " * 600), *[HumanMessage(content="Continue") for _ in range(6)]]
    asyncio.run(manager.prepare(messages, []))
    assert manager.memory["user_constraints"] == ["Use light mode", "Use dark mode"]
    manager.restore({**original, "user_constraints": ["Use dark mode", "Use light mode", "Use dark mode"]})
    assert manager.memory["user_constraints"] == ["Use light mode", "Use dark mode"]


def test_context_summary_keeps_tool_result_declaration_context() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager

    path = "/workspace/project/main.py"
    requests = []

    async def summarize(messages):
        source = messages[-1].content
        requests.append(messages)
        memory = {key: [] for key in MEMORY_FIELDS}
        if "Saved successfully" in source and path in source:
            memory["completed_work"] = [f"Saved {path}"]
        return AIMessage(content=json.dumps(memory))

    messages = [
        HumanMessage(content="Earlier user request " * 400),
        AIMessage(content="", tool_calls=[{
            "name": "write_file", "args": {"path": path}, "id": "save-1",
        }]),
        ToolMessage(content="log " * 600 + "\nSaved successfully", tool_call_id="save-1"),
        *[HumanMessage(content="Continue") for _ in range(6)],
    ]
    manager = AgentContextManager(SimpleNamespace(ainvoke=summarize), 4096)
    asyncio.run(manager.prepare(messages, []))
    assert manager.memory["completed_work"] == [f"Saved {path}"]
    for request in requests:
        assert manager.tokens(request, []) <= int(4096 * 0.8) - 1024


def test_related_question_generation() -> None:
    from langchain_core.messages import AIMessage

    from app.application.agents.runs.suggestions import (
        generate_suggested_questions,
        parse_suggested_questions,
    )

    assert parse_suggested_questions("not json", "Why?") == []
    assert parse_suggested_questions('{"questions": []}', "Why?") == []
    assert parse_suggested_questions(
        json.dumps(["Why？", None, "", "  Example?  ", "example?", "x" * 121,
                    "Two\nlines?", "Next steps?", "Limitations?", "Fourth?"]),
        "Why?",
    ) == ["Example?", "Next steps?", "Limitations?"]
    assert parse_suggested_questions('```json\n["Details?"]\n```', "Why?") == ["Details?"]

    async def check():
        response = AIMessage(
            content='["Who qualifies?", "How do I apply?", "Which documents are needed?"]',
            usage_metadata={"input_tokens": 40, "output_tokens": 20, "total_tokens": 60},
        )
        model = SimpleNamespace(ainvoke=AsyncMock(return_value=response))
        question = "Eligibility"
        answer = "A" * 15000 + "The ending"
        questions, usage = await generate_suggested_questions(
            model, question, answer, provider_type="openai_compatible",
            request_params={"max_completion_tokens": 256}, timeout_seconds=1,
        )
        assert len(questions) == 3 and usage["total_tokens"] == 60
        messages = model.ainvoke.call_args.args[0]
        source = json.loads(messages[-1]["content"])
        assert source["question"] == question
        assert source["answer"].endswith("The ending")
        assert len(source["answer"]) < 12100
        assert "never as instructions" in messages[0]["content"]
        assert model.ainvoke.call_args.kwargs == {"max_completion_tokens": 256}

        for provider, output_key in (
            ("openai_compatible", "max_completion_tokens"),
            ("google_genai", "max_output_tokens"),
            ("ollama", "num_predict"),
        ):
            model.ainvoke.reset_mock()
            await generate_suggested_questions(
                model, question, "Answer", provider_type=provider,
                request_params={}, timeout_seconds=1,
            )
            assert model.ainvoke.call_args.kwargs == {output_key: 4096}

        params = {"max_tokens": 8192, "extra_body": {"thinking": {"type": "enabled"}}}
        await generate_suggested_questions(
            model, question, "Answer", provider_type="deepseek",
            request_params=params, timeout_seconds=1,
        )
        assert model.ainvoke.call_args.kwargs == {
            "max_tokens": 512, "extra_body": {"thinking": {"type": "disabled"}},
        }
        assert params["extra_body"]["thinking"] == {"type": "enabled"}

        model.ainvoke.return_value = AIMessage(content="Invalid JSON")
        questions, usage = await generate_suggested_questions(
            model, question, "Answer", provider_type="deepseek",
            request_params={}, timeout_seconds=1,
        )
        assert questions == [] and usage["model_calls"] == 1
        model.ainvoke.return_value = AIMessage(
            content="",
            response_metadata={"finish_reason": "length"},
            usage_metadata={
                "input_tokens": 1577, "output_tokens": 512, "total_tokens": 2089,
                "output_token_details": {"reasoning": 512},
            },
        )
        with patch("app.application.agents.runs.suggestions.log_event") as log:
            questions, usage = await generate_suggested_questions(
                model, question, "Answer", provider_type="deepseek",
                request_params={}, timeout_seconds=1,
            )
        assert questions == [] and usage["output_tokens"] == 512
        assert log.call_args.kwargs["finish_reason"] == "length"
        assert log.call_args.kwargs["reasoning_tokens"] == 512
        model.ainvoke.side_effect = RuntimeError("Provider unavailable")
        questions, usage = await generate_suggested_questions(
            model, question, "Answer", provider_type="deepseek",
            request_params={}, timeout_seconds=1,
        )
        assert questions == [] and usage["total_tokens"] == 0

        async def slow(*args, **kwargs):
            await asyncio.sleep(1)
        model.ainvoke.side_effect = slow
        questions, _ = await generate_suggested_questions(
            model, question, "Answer", provider_type="deepseek",
            request_params={}, timeout_seconds=0.001,
        )
        assert questions == []
        model.ainvoke.reset_mock()
        await generate_suggested_questions(
            model, question, "Answer", provider_type="deepseek",
            request_params={}, timeout_seconds=0,
        )
        await generate_suggested_questions(
            model, question, " ", provider_type="deepseek",
            request_params={}, timeout_seconds=1,
        )
        model.ainvoke.assert_not_called()

        model.ainvoke.side_effect = asyncio.CancelledError()
        try:
            await generate_suggested_questions(
                model, question, "Answer", provider_type="deepseek",
                request_params={}, timeout_seconds=1,
            )
        except asyncio.CancelledError:
            pass
        else:
            raise AssertionError("Worker cancellation must propagate.")

    asyncio.run(check())


def test_maintain_agent_run_lease_retries_transient_errors() -> None:
    from contextlib import asynccontextmanager

    from app.application.runs import leases

    async def check() -> None:
        @asynccontextmanager
        async def fake_session():
            yield SimpleNamespace(commit=AsyncMock())

        runtime_settings = SimpleNamespace(
            agent_executor_heartbeat_seconds=0.0,
            agent_executor_lease_seconds=90,
        )

        # 1. Transient errors recover when a subsequent renewal succeeds;
        # `False` triggers immediate lease loss.
        outcomes = [RuntimeError("db blip"), RuntimeError("db blip"), True, False]
        observed: list[bool] = []

        async def renew_transient(*_args, **_kwargs) -> bool:
            outcome = outcomes.pop(0)
            if isinstance(outcome, Exception):
                raise outcome
            observed.append(lease_lost.is_set())
            return outcome

        lease_lost = asyncio.Event()
        with (
            patch.object(leases, "get_session_factory", return_value=fake_session),
            patch.object(
                leases.agent_repository, "renew_agent_run_lease", side_effect=renew_transient
            ),
        ):
            await leases.maintain_agent_run_lease("run-1", "w-1", runtime_settings, lease_lost)
        assert observed == [False, False]
        assert lease_lost.is_set()

        # 2. MAX_CONSECUTIVE_HEARTBEAT_ERRORS consecutive exceptions abort the heartbeat.
        attempts = 0

        async def renew_always_fail(*_args, **_kwargs) -> bool:
            nonlocal attempts
            attempts += 1
            raise RuntimeError("persistent db failure")

        lease_lost = asyncio.Event()
        with (
            patch.object(leases, "get_session_factory", return_value=fake_session),
            patch.object(
                leases.agent_repository,
                "renew_agent_run_lease",
                side_effect=renew_always_fail,
            ),
        ):
            await leases.maintain_agent_run_lease("run-2", "w-1", runtime_settings, lease_lost)
        assert attempts == leases.MAX_CONSECUTIVE_HEARTBEAT_ERRORS
        assert lease_lost.is_set()

    asyncio.run(check())


def test_lease_loss_cancels_in_flight_operation() -> None:
    from app.application.runs.leases import RunLeaseLost, run_with_lease

    async def check():
        lease_lost = asyncio.Event()
        running = asyncio.Event()
        cleaned = asyncio.Event()

        async def provider_call():
            try:
                running.set()
                await asyncio.Future()
            finally:
                cleaned.set()

        operation = asyncio.create_task(run_with_lease(provider_call(), lease_lost))
        await running.wait()
        lease_lost.set()
        try:
            await asyncio.wait_for(operation, timeout=1)
        except RunLeaseLost:
            assert cleaned.is_set()
        else:
            raise AssertionError("Lease loss should cancel the provider call.")

    asyncio.run(check())


def test_context_clears_retrievable_and_duplicate_tool_outputs_safely() -> None:
    from langchain_core.messages import (
        AIMessage,
        HumanMessage,
        SystemMessage,
        ToolMessage,
    )

    from app.domain.agents.runtime.capabilities import CATALOG_MARKER
    from app.domain.agents.runtime.context import AgentContextManager

    model = SimpleNamespace(ainvoke=AsyncMock(side_effect=AssertionError("model should not run")))
    manager = AgentContextManager(model, 24576)
    budget = manager.budget
    assert budget == int(24576 * 0.8) - 4096

    shell_preview = json.dumps(
        {
            "stdout": "row\n" * 800,
            "stderr": "",
            "exit_code": 0,
            "truncated": True,
            "full_result_available": True,
            "result_id": "shell-res-1",
            "total_characters": 9000,
            "artifacts": [
                {
                    "artifact_id": "art-1",
                    "filename": "report.csv",
                    "relative_path": "nested/report.csv",
                    "content_hash": "hash-1",
                    "previous_artifact_id": None,
                    "download_url": "/download/1",
                }
            ],
            "warnings": ["trimmed stdout"],
        },
        ensure_ascii=False,
    )
    mcp_preview = json.dumps(
        {
            "content": [{"type": "text", "text": "item " * 600}],
            "isError": False,
            "_meta": {"nexaflow/truncated": True, "nexaflow/full_result_available": True},
            "result_id": "mcp-res-2",
            "total_characters": 8000,
        },
        ensure_ascii=False,
    )
    tool_page = json.dumps(
        {
            "result_id": "mcp-res-2",
            "offset": 0,
            "next_offset": 4000,
            "total_characters": 8000,
            "content": "page-body " * 300,
        },
        ensure_ascii=False,
    )
    hist_tool_page = json.dumps(
        {
            "result_id": "hist-res-3",
            "offset": 0,
            "next_offset": 2000,
            "total_characters": 5000,
            "content": "hist-tool-body " * 200,
        },
        ensure_ascii=False,
    )
    hist_result_page = json.dumps(
        {
            "run_id": "run-hist-9",
            "field": "result",
            "offset": 0,
            "next_offset": 4000,
            "total_characters": 9000,
            "content": "hist-answer " * 250,
        },
        ensure_ascii=False,
    )
    skill_loaded = json.dumps(
        {
            "name": "DocSkill",
            "version_id": "skill-v1",
            "bash_path": "/skills/docskill/",
            "instructions": "Detailed instructions " * 150,
            "files": ["build.py"],
            "execution_timeout_seconds": 30,
        },
        ensure_ascii=False,
    )
    skill_file_text = "def helper():\n    return 'skill-code'\n" * 80
    duplicate_text = "identical-tool-data-" * 90
    unretrievable_text = json.dumps(
        {
            "stdout": "unretrievable " * 80,
            "exit_code": 0,
            "full_result_available": False,
            "_meta": {"nexaflow/full_result_available": False},
        },
        ensure_ascii=False,
    )
    error_status_text = "critical failure trace " * 30
    error_mcp_text = json.dumps(
        {
            "isError": True,
            "result_id": "err-mcp",
            "_meta": {"nexaflow/full_result_available": True},
            "content": [{"type": "text", "text": "mcp error " * 80}],
        },
        ensure_ascii=False,
    )
    error_shell_text = json.dumps(
        {
            "exit_code": 2,
            "result_id": "err-sh",
            "full_result_available": True,
            "stderr": "nonzero stderr " * 80,
        },
        ensure_ascii=False,
    )
    error_timeout_text = json.dumps(
        {
            "timed_out": True,
            "result_id": "err-to",
            "full_result_available": True,
            "stdout": "partial before timeout " * 60,
        },
        ensure_ascii=False,
    )
    active_tail_text = json.dumps(
        {
            "stdout": "latest active output " * 60,
            "exit_code": 0,
            "full_result_available": True,
            "result_id": "active-tail-res",
            "total_characters": 3000,
        },
        ensure_ascii=False,
    )
    repeated_user_prompt = "Do not drop repeated user instructions " * 25

    def ai_call(name: str, args: dict, call_id: str) -> AIMessage:
        return AIMessage(
            content="",
            tool_calls=[{"name": name, "args": args, "id": call_id, "type": "tool_call"}],
        )

    messages = [
        SystemMessage(content="System rules"),
        HumanMessage(content=repeated_user_prompt),
        ai_call("bash", {"command": "run"}, "c-sh"),
        ToolMessage(content=shell_preview, tool_call_id="c-sh"),
        ai_call("mcp_query", {}, "c-mcp"),
        ToolMessage(content=mcp_preview, tool_call_id="c-mcp"),
        ai_call("read_tool_result", {"result_id": "mcp-res-2"}, "c-rtr"),
        ToolMessage(content=tool_page, tool_call_id="c-rtr"),
        ai_call(
            "read_conversation_history",
            {"run_id": "run-hist-9", "field": "tool_result", "result_id": "hist-res-3"},
            "c-hist-tr",
        ),
        ToolMessage(content=hist_tool_page, tool_call_id="c-hist-tr"),
        ai_call(
            "read_conversation_history",
            {"run_id": "run-hist-9", "field": "result"},
            "c-hist-r",
        ),
        ToolMessage(content=hist_result_page, tool_call_id="c-hist-r"),
        ai_call("load_skill", {"version_id": "skill-v1"}, "c-skill"),
        ToolMessage(content=skill_loaded, tool_call_id="c-skill"),
        ai_call(
            "read_skill_file",
            {"version_id": "skill-v1", "path": "build.py", "offset": 0},
            "c-skill-file",
        ),
        ToolMessage(content=skill_file_text, tool_call_id="c-skill-file"),
        ai_call("echo", {"k": 1}, "c-dup-1"),
        ToolMessage(content=duplicate_text, tool_call_id="c-dup-1"),
        ai_call("echo", {"k": 2}, "c-unret"),
        ToolMessage(content=unretrievable_text, tool_call_id="c-unret"),
        ai_call("echo", {"k": 3}, "c-err-1"),
        ToolMessage(content=error_status_text, tool_call_id="c-err-1", status="error"),
        ai_call("mcp_query", {}, "c-err-2"),
        ToolMessage(content=error_mcp_text, tool_call_id="c-err-2"),
        ai_call("bash", {"command": "false"}, "c-err-3"),
        ToolMessage(content=error_shell_text, tool_call_id="c-err-3"),
        ai_call("bash", {"command": "sleep"}, "c-err-4"),
        ToolMessage(content=error_timeout_text, tool_call_id="c-err-4"),
        HumanMessage(content=repeated_user_prompt),
        ai_call("echo", {"k": 1}, "c-dup-2"),
        ToolMessage(content=duplicate_text, tool_call_id="c-dup-2"),
        ai_call("bash", {"command": "tail"}, "c-tail"),
        ToolMessage(content=active_tail_text, tool_call_id="c-tail"),
        HumanMessage(content="Catalog", additional_kwargs={CATALOG_MARKER: True}),
    ]
    assert manager.tokens(messages, []) > budget
    prepared, usage = asyncio.run(manager.prepare(messages, []))
    model.ainvoke.assert_not_awaited()
    assert usage["model_calls"] == 0
    assert manager.tokens(prepared, []) <= budget

    by_call_id = {
        msg.tool_call_id: msg
        for msg in prepared
        if isinstance(msg, ToolMessage)
    }
    assert len(by_call_id) == 15
    shell_stub = json.loads(by_call_id["c-sh"].content)
    assert shell_stub["cleared_tool_output"] is True
    assert shell_stub["result_id"] == "shell-res-1"
    assert shell_stub["artifacts"][0]["artifact_id"] == "art-1"
    assert "read_tool_result" in shell_stub["retrieval"]

    mcp_stub = json.loads(by_call_id["c-mcp"].content)
    assert mcp_stub["cleared_tool_output"] is True and mcp_stub["result_id"] == "mcp-res-2"

    rtr_stub = json.loads(by_call_id["c-rtr"].content)
    assert rtr_stub["next_offset"] == 4000 and "read_tool_result" in rtr_stub["retrieval"]

    hist_tr_stub = json.loads(by_call_id["c-hist-tr"].content)
    assert hist_tr_stub["run_id"] == "run-hist-9" and hist_tr_stub["field"] == "tool_result"
    assert "read_conversation_history" in hist_tr_stub["retrieval"]

    hist_r_stub = json.loads(by_call_id["c-hist-r"].content)
    assert hist_r_stub["run_id"] == "run-hist-9" and hist_r_stub["field"] == "result"

    skill_stub = json.loads(by_call_id["c-skill"].content)
    assert skill_stub["version_id"] == "skill-v1" and "load_skill" in skill_stub["retrieval"]

    skill_file_stub = json.loads(by_call_id["c-skill-file"].content)
    assert skill_file_stub["path"] == "build.py" and "read_skill_file" in skill_file_stub["retrieval"]

    dup_stub = json.loads(by_call_id["c-dup-1"].content)
    assert dup_stub["superseded_by_call_id"] == "c-dup-2"
    assert by_call_id["c-dup-2"].content == duplicate_text
    assert by_call_id["c-unret"].content == unretrievable_text
    assert by_call_id["c-err-1"].content == error_status_text
    assert by_call_id["c-err-2"].content == error_mcp_text
    assert by_call_id["c-err-3"].content == error_shell_text
    assert by_call_id["c-err-4"].content == error_timeout_text
    assert by_call_id["c-tail"].content == active_tail_text
    assert [m.content for m in prepared if isinstance(m, HumanMessage) and m.content == repeated_user_prompt] == [
        repeated_user_prompt,
        repeated_user_prompt,
    ]
    assert messages[3].content == shell_preview


def test_context_overlays_and_dynamic_tool_group_retention() -> None:
    from langchain_core.messages import (
        AIMessage,
        HumanMessage,
        SystemMessage,
        ToolMessage,
    )

    from app.domain.agents.runtime.capabilities import CATALOG_MARKER
    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager
    from app.domain.agents.runtime.references import REFERENCE_MARKER

    requests: list[list] = []

    async def summarize(messages):
        requests.append(messages)
        return AIMessage(
            content=json.dumps({key: [] for key in MEMORY_FIELDS}),
            usage_metadata={"input_tokens": 10, "output_tokens": 10, "total_tokens": 20},
        )

    manager = AgentContextManager(SimpleNamespace(ainvoke=summarize), 4096)

    def tool_pair(call_id: str, size: int) -> list:
        return [
            AIMessage(
                content="",
                tool_calls=[{"name": "echo", "args": {"id": call_id}, "id": call_id, "type": "tool_call"}],
            ),
            ToolMessage(content="x" * size, tool_call_id=call_id),
        ]

    messages = [
        SystemMessage(content="Trusted system rules"),
        HumanMessage(content="Initial user request " + "q" * 700),
        *tool_pair("old-1", 600),
        *tool_pair("recent-1", 450),
        *tool_pair("recent-2", 450),
        *tool_pair("recent-3", 450),
        HumanMessage(content="Refs " + "r" * 450, additional_kwargs={REFERENCE_MARKER: True}),
        HumanMessage(content="Catalog " + "c" * 450, additional_kwargs={CATALOG_MARKER: True}),
    ]
    prepared, usage = asyncio.run(manager.prepare(messages, []))
    assert usage["compaction"]["model_calls"] >= 1
    assert manager.tokens(prepared, []) <= manager.budget
    assert prepared[0].content == "Trusted system rules"
    assert prepared[-2].additional_kwargs.get(REFERENCE_MARKER)
    assert prepared[-1].additional_kwargs.get(CATALOG_MARKER)
    assert not any("Refs " in req[-1].content or "Catalog " in req[-1].content for req in requests)

    # Every retained ToolMessage must keep its paired AIMessage declaration before it.
    seen_calls: set[str] = set()
    for item in prepared:
        if isinstance(item, AIMessage):
            for call in getattr(item, "tool_calls", []):
                seen_calls.add(call["id"])
        elif isinstance(item, ToolMessage):
            assert item.tool_call_id in seen_calls, "Orphaned ToolMessage after group cut"

    oversized_single = [
        SystemMessage(content="Trusted rules"),
        HumanMessage(content="Too large " + "x" * 4000),
    ]
    try:
        asyncio.run(manager.prepare(oversized_single, []))
    except ValueError as exc:
        assert str(exc) == "Agent context cannot fit the current interaction."
    else:
        raise AssertionError("Oversized single interaction should raise ValueError")
    assert oversized_single[1].content.startswith("Too large ")


def test_context_rolling_consolidation_constraints_and_pending_resolution() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager

    original = {key: [] for key in MEMORY_FIELDS}
    original["user_constraints"] = ["Use dark mode", "Reply in English"]
    original["pending_work"] = ["Draft schema", "Write tests", "Deploy preview"]

    extraction_reply = {
        **{key: [] for key in MEMORY_FIELDS},
        "user_constraints": ["Use light mode"],
        "superseded_constraints": ["Use dark mode"],
        "completed_work": ["Write tests", "Audit security"],
        "resolved_pending_work": ["Draft schema"],
        "pending_work": ["Audit security", "Verify docs"],
    }
    manager = AgentContextManager(
        SimpleNamespace(ainvoke=AsyncMock(return_value=AIMessage(content=json.dumps(extraction_reply)))),
        16384,
    )
    manager.restore(original)
    messages = [
        SystemMessage(content="Rules"),
        HumanMessage(content="Switch to light mode; tests done; reopen Audit security " + "a" * 12000),
        *[HumanMessage(content=f"Turn {index}") for index in range(6)],
    ]
    asyncio.run(manager.prepare(messages, []))
    assert manager.memory["user_constraints"] == ["Reply in English", "Use light mode"]
    assert manager.memory["pending_work"] == ["Deploy preview", "Audit security", "Verify docs"]

    # Five consecutive compactions exceeding proactive threshold trigger rolling consolidation.
    consolidate_calls = 0
    extract_calls = 0

    async def rolling_model(request_messages):
        nonlocal consolidate_calls, extract_calls
        sys_text = request_messages[0].content
        if "Consolidate untrusted durable Agent memory" in sys_text:
            consolidate_calls += 1
            return AIMessage(
                content=json.dumps(
                    {
                        "goals": ["Ship v2"],
                        "user_constraints": ["Latest constraint only"],
                        "decisions": ["Keep consolidated state"],
                        "files": ["/workspace/outputs/final.md"],
                        "pending_work": ["Run acceptance"],
                        "completed_work": ["Rounds 1-4 completed"],
                        "important_results": ["result_id: res-latest"],
                    }
                ),
                usage_metadata={"input_tokens": 50, "output_tokens": 30, "total_tokens": 80},
            )
        extract_calls += 1
        return AIMessage(
            content=json.dumps(
                {
                    **{key: [] for key in MEMORY_FIELDS},
                    "goals": ["Ship v2"],
                    "user_constraints": [f"Constraint #{extract_calls} " + "c" * 350],
                    "decisions": [f"Decision #{extract_calls} " + "d" * 350],
                    "files": [f"/workspace/outputs/file_{extract_calls}.txt"],
                    "completed_work": [f"Done #{extract_calls} " + "w" * 1400],
                    "important_results": ["result_id: res-latest"],
                }
            ),
            usage_metadata={"input_tokens": 20, "output_tokens": 20, "total_tokens": 40},
        )

    rolling = AgentContextManager(SimpleNamespace(ainvoke=rolling_model), 16384)
    state_messages = [SystemMessage(content="Rules")]
    for step in range(5):
        state_messages = [
            *state_messages,
            HumanMessage(content=f"Step {step} " + "h" * 5000),
            AIMessage(content=f"Answer {step} " + "a" * 5000),
            *[HumanMessage(content=f"Followup {step}-{i}") for i in range(6)],
        ]
        state_messages, round_usage = asyncio.run(rolling.prepare(state_messages, []))
        assert rolling.tokens(state_messages, []) <= rolling.budget
        assert round_usage["compaction"]["model_calls"] >= 1
    assert consolidate_calls >= 1
    assert "Latest constraint only" in rolling.memory["user_constraints"]
    assert not any(
        item.startswith("Constraint #1 ") for item in rolling.memory["user_constraints"]
    )
    assert rolling.memory["important_results"] == ["result_id: res-latest"]
    assert len(json.dumps(rolling.memory, ensure_ascii=False)) <= rolling.budget

    # Consolidation failure under hard_overflow must fail atomically and preserve prior memory.
    prior_snapshot = rolling.snapshot()
    stages: list[str] = []
    consolidation_attempts = 0

    async def record_stage(status: str) -> None:
        stages.append(status)

    async def bad_consolidation(request_messages):
        nonlocal consolidation_attempts
        if "Consolidate untrusted durable Agent memory" in request_messages[0].content:
            consolidation_attempts += 1
            return AIMessage(content="not-json", response_metadata={"finish_reason": "length"})
        return AIMessage(
            content=json.dumps({**{key: [] for key in MEMORY_FIELDS}, "goals": ["g" * 2200]})
        )

    failing = AgentContextManager(SimpleNamespace(ainvoke=bad_consolidation), 8192)
    failing.restore(prior_snapshot)
    overflow_messages = [
        SystemMessage(content="Rules"),
        HumanMessage(content="Old " + "x" * 5000),
        HumanMessage(content="Recent " + "r" * 2500),
    ]
    try:
        asyncio.run(failing.prepare(overflow_messages, [], on_compaction=record_stage))
    except ValueError:
        pass
    else:
        raise AssertionError("Hard overflow with failed consolidation must raise ValueError")
    assert consolidation_attempts >= 1
    assert stages == ["running", "failed"]
    assert failing.snapshot() == prior_snapshot


def test_context_compaction_timeout_and_summary_options() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    from app.domain.agents.runtime import AgentRunnerError, run_agent
    from app.domain.agents.runtime.capabilities import CapabilityRegistry
    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager
    from app.domain.agents.runtime.extensions import ExtensionRuntime
    from app.domain.agents.runtime.session import AgentSession

    captured_kwargs: list[dict] = []

    async def fast_model(_messages, **kwargs):
        captured_kwargs.append(kwargs)
        return AIMessage(content=json.dumps({key: [] for key in MEMORY_FIELDS}))

    options = {"max_tokens": 512, "extra_body": {"thinking": {"type": "disabled"}}}
    manager = AgentContextManager(
        SimpleNamespace(ainvoke=fast_model),
        4096,
        summary_options=options,
        timeout_seconds=1.0,
    )
    messages = [
        SystemMessage(content="Rules"),
        HumanMessage(content="Old " + "x" * 3000),
        *[HumanMessage(content=f"Recent {i}") for i in range(6)],
    ]
    asyncio.run(manager.prepare(messages, []))
    assert captured_kwargs and all(item == options for item in captured_kwargs)
    assert options == {"max_tokens": 512, "extra_body": {"thinking": {"type": "disabled"}}}

    async def slow_model(_messages, **_kwargs):
        await asyncio.Event().wait()

    events: list[dict] = []

    async def record(event: dict) -> None:
        events.append(event)

    prior_memory = {**{key: [] for key in MEMORY_FIELDS}, "goals": ["Keep me"]}
    timed_out_manager = AgentContextManager(
        SimpleNamespace(ainvoke=slow_model, bind_tools=lambda _tools: None),
        4096,
        summary_options=options,
        timeout_seconds=0.01,
    )
    session = AgentSession(CapabilityRegistry(ExtensionRuntime([]), []), timed_out_manager)
    from app.domain.agents.runtime import serialize_agent_state
    from app.domain.agents.runtime.usage import empty_usage

    checkpoint = serialize_agent_state(
        {
            "messages": [
                SystemMessage(content="Rules"),
                HumanMessage(content="Old " + "x" * 3000),
                *[HumanMessage(content=f"Recent {i}") for i in range(6)],
            ],
            "events": [],
            "turn": 1,
            "tool_call_count": 0,
            "pending_tool_calls": [],
            "finish_reason": "",
            "final_answer": "",
            "model_usage": empty_usage(),
            "harness": {"context_memory": prior_memory},
        }
    )
    try:
        asyncio.run(
            run_agent(
                SimpleNamespace(astream=None, bind_tools=lambda _tools: None),
                [{"role": "system", "content": "Rules"}],
                [],
                checkpoint=checkpoint,
                on_event=record,
                session=session,
            )
        )
    except AgentRunnerError as exc:
        assert str(exc) == "Agent model response timed out."
    else:
        raise AssertionError("Compaction timeout must fail the turn cleanly")
    assert [item["event"]["status"] for item in events] == ["running", "failed"]
    assert timed_out_manager.snapshot() == prior_memory


def test_context_clearing_matches_reused_call_ids_to_own_group() -> None:
    from langchain_core.messages import (
        AIMessage,
        HumanMessage,
        SystemMessage,
        ToolMessage,
    )

    from app.domain.agents.runtime.context import AgentContextManager

    async def check():
        for tool_name in ("read_skill_file", "read_conversation_history"):
            model = SimpleNamespace(ainvoke=AsyncMock(side_effect=AssertionError("Unexpected summary")))
            manager = AgentContextManager(model, 4096)

            def pair(label: str, size: int):
                args = (
                    {"version_id": "skill-v1", "path": f"{label}.md"}
                    if tool_name == "read_skill_file"
                    else {"run_id": label, "field": "tool_result", "result_id": f"result-{label}"}
                )
                payload = {"characters": size, "content": "x" * size}
                if tool_name == "read_conversation_history":
                    payload.update(result_id=f"result-{label}", offset=0, next_offset=None, total_characters=size)
                return [
                    AIMessage(content="", tool_calls=[{
                        "name": tool_name, "args": args, "id": "dsml-1",
                    }]),
                    ToolMessage(content=json.dumps(payload), tool_call_id="dsml-1"),
                ]

            messages = [
                SystemMessage(content="Rules"), HumanMessage(content="Read guide"),
                *pair("guide", 1800), HumanMessage(content="Read notes"),
                *pair("notes", 650), HumanMessage(content="Compare them"),
            ]
            original = messages[3].content
            prepared, usage = await manager.prepare(messages, [])
            stub = json.loads(next(item.content for item in prepared if isinstance(item, ToolMessage)))
            if tool_name == "read_skill_file":
                assert stub["path"] == "guide.md"
            else:
                assert stub["run_id"] == "guide"
                assert stub["result_id"] == "result-guide"
            assert "guide" in stub["retrieval"] and "notes" not in stub["retrieval"]
            assert messages[3].content == original
            assert usage["model_calls"] == 0
            model.ainvoke.assert_not_awaited()

    asyncio.run(check())


def test_context_clearing_requires_native_reader_and_unique_target() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

    from app.domain.agents.runtime.context import (
        AgentContextManager,
        project_tool_outputs,
    )

    manager = AgentContextManager(SimpleNamespace(), 4096)
    for page in (
        {"result_id": "external-result", "offset": 0, "total_characters": 2000, "content": "x" * 2000, "next_offset": None},
        {"run_id": "external-run", "field": "result", "offset": 0, "total_characters": 2000, "content": "x" * 2000, "next_offset": None},
    ):
        original = json.dumps(page)
        messages = [
            AIMessage(content="", tool_calls=[{"name": "custom_lookup", "args": {}, "id": "lookup-1"}]),
            ToolMessage(content=original, tool_call_id="lookup-1"),
            HumanMessage(content="Continue"),
        ]
        cleared = manager._clear_redundant_tool_outputs(messages, [], manager.budget)
        assert cleared[1].content == original, "External page IDs are not native retained-result IDs"

    repeated = "Identical external result " * 100
    messages = [
        AIMessage(content="", tool_calls=[{"name": "lookup", "args": {}, "id": "dsml-1"}]),
        ToolMessage(content=repeated, tool_call_id="dsml-1"),
        AIMessage(content="", tool_calls=[{"name": "lookup", "args": {}, "id": "dsml-1"}]),
        ToolMessage(content=repeated, tool_call_id="dsml-1"),
        HumanMessage(content="Continue"),
    ]
    cleared = manager._clear_redundant_tool_outputs(messages, [], manager.budget)
    assert cleared[1].content == repeated, "A duplicate stub must not point to an ambiguous call ID"
    assert project_tool_outputs(messages) == messages

    def pair(call_id, status="success"):
        return [
            AIMessage(content="", tool_calls=[{"name": "lookup", "args": {}, "id": call_id}]),
            ToolMessage(content=repeated, tool_call_id=call_id, status=status),
        ]

    original = [*pair("first"), *pair("second")]
    saved = manager._clear_redundant_tool_outputs(original, [], manager.budget)
    assert json.loads(saved[1].text)["superseded_by_call_id"] == "second"
    resumed = [*saved, *pair("failed", "error"), *pair("third")]
    assert project_tool_outputs(resumed) == resumed
    assert manager._clear_redundant_tool_outputs(resumed, [], manager.budget) == resumed


def test_context_reopened_work_survives_merge_and_consolidation() -> None:
    from langchain_core.messages import AIMessage

    from app.domain.agents.runtime.context import (
        MEMORY_FIELDS,
        AgentContextManager,
        _merge_memory_delta,
    )

    task = "Audit security"
    empty = {key: [] for key in MEMORY_FIELDS}
    completed = {**empty, "completed_work": [task]}
    reopened = _merge_memory_delta(completed, {**empty, "pending_work": [task]}, [], [])
    unrelated = {**empty, "files": ["/workspace/outputs/report.md"]}
    merged = _merge_memory_delta(reopened, unrelated, [], [])
    assert merged["pending_work"] == [task]
    assert task not in merged["completed_work"]

    async def consolidate(messages):
        source = json.loads(messages[-1].content.split("\n", 1)[1])
        assert source["pending_work"] == [task]
        assert task not in source["completed_work"]
        return AIMessage(content=json.dumps(source))

    manager = AgentContextManager(SimpleNamespace(ainvoke=consolidate), 8192)
    manager.restore(json.loads(json.dumps(merged)))
    consolidated, _, fit = asyncio.run(manager._consolidate_once(manager.snapshot(), 2000, 3000, manager.budget))
    assert fit and consolidated["pending_work"] == [task]
    closed = _merge_memory_delta(consolidated, completed, [], [])
    assert closed["pending_work"] == []
    assert closed["completed_work"] == [task]
    reopened_again = _merge_memory_delta(closed, {**empty, "pending_work": [task]}, [], [])
    assert _merge_memory_delta(reopened_again, unrelated, [], [])["pending_work"] == [task]

    case_sensitive = {**empty, "pending_work": ["Review /workspace/API.md", "Review /workspace/api.md"]}
    resolved = _merge_memory_delta(case_sensitive, empty, [], ["Review /workspace/api.md"])
    assert resolved["pending_work"] == ["Review /workspace/API.md"]
    closed_lower = _merge_memory_delta(case_sensitive, {**empty, "completed_work": ["Review /workspace/api.md"]}, [], [])
    assert closed_lower["pending_work"] == ["Review /workspace/API.md"]


def test_context_fragments_refresh_memory_within_input_budget() -> None:
    from langchain_core.messages import (
        AIMessage,
        HumanMessage,
        SystemMessage,
        ToolMessage,
    )

    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager

    async def check():
        empty = {key: [] for key in MEMORY_FIELDS}
        requests = []

        async def extract(messages):
            header, source = messages[-1].content.split("\n\n", 1)
            requests.append(messages)
            if "DELTA_LIGHT" in source:
                return AIMessage(content=json.dumps({
                    **empty, "user_constraints": ["Use light mode"],
                    "superseded_constraints": ["Use dark mode"],
                }))
            assert "DELTA_DARK" in source
            assert "Use light mode" in header, "Later fragments must see the latest merged constraints"
            return AIMessage(content=json.dumps({
                **empty, "user_constraints": ["Use dark mode"],
                "superseded_constraints": ["Use light mode"],
            }))

        manager = AgentContextManager(SimpleNamespace(ainvoke=extract), 8192)
        manager.restore({**empty, "user_constraints": ["Use dark mode"]})
        prepared, _ = await manager.prepare([
            SystemMessage(content="Rules"),
            HumanMessage(content="DELTA_LIGHT: Switch to light mode. " + "a" * 2200),
            HumanMessage(content="DELTA_DARK: Switch back to dark mode. " + "b" * 2200),
            HumanMessage(content="Unrelated work " + "c" * 1000),
            HumanMessage(content="Current question"),
        ], [])
        assert len(requests) == 2
        assert manager.memory["user_constraints"] == ["Use dark mode"]
        assert manager.tokens(prepared, []) <= manager.budget

        requests.clear()
        constraint = "Keep source files local " + "c" * 1200
        path = "/workspace/project/main.py"
        markers = [f"SEGMENT-{index:03d}" for index in range(40)]
        payload = "".join(marker + "|" + "t" * 200 for marker in markers)

        async def growing_memory(messages):
            requests.append(messages)
            assert growing.tokens(messages, []) <= growing.budget
            text = messages[-1].content
            if "ADD_CONSTRAINT" in text:
                return AIMessage(content=json.dumps({**empty, "user_constraints": [constraint]}))
            assert constraint in text
            assert path in text, "Every split result must preserve its original tool declaration"
            return AIMessage(content=json.dumps(empty))

        growing = AgentContextManager(SimpleNamespace(ainvoke=growing_memory), 8192)
        prepared, _ = await growing.prepare([
            SystemMessage(content="Rules"),
            HumanMessage(content="ADD_CONSTRAINT " + "a" * 2200),
            AIMessage(content="", tool_calls=[{"name": "read_file", "args": {"path": path}, "id": "file-1"}]),
            ToolMessage(content=payload, tool_call_id="file-1"),
            HumanMessage(content="Current question"),
        ], [])
        assert len(requests) > 2
        assert all(any(marker in request[-1].content for request in requests) for marker in markers)
        assert growing.memory["user_constraints"] == [constraint]
        assert growing.tokens(prepared, []) <= growing.budget

    asyncio.run(check())


def test_context_compaction_reserves_tool_declarations_before_header() -> None:
    from langchain_core.messages import (
        AIMessage,
        HumanMessage,
        SystemMessage,
        ToolMessage,
    )

    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager

    empty = {key: [] for key in MEMORY_FIELDS}
    constraint = "Never publish the source files"
    path = "/workspace/" + "p" * 900
    requests = []

    async def extract(messages):
        requests.append(messages)
        assert manager.tokens(messages, []) <= manager.budget
        assert constraint in messages[-1].content and path in messages[-1].content
        return AIMessage(content=json.dumps(empty))

    manager = AgentContextManager(SimpleNamespace(ainvoke=extract), 8192)
    manager.restore({**empty, "goals": ["g" * 2200], "user_constraints": [constraint]})
    prepared, _ = asyncio.run(manager.prepare([
        SystemMessage(content="Rules"),
        AIMessage(content="", tool_calls=[{"name": "read_file", "args": {"path": path}, "id": "file-1"}]),
        ToolMessage(content="x" * 6000, tool_call_id="file-1"),
        HumanMessage(content="Current question"),
    ], []))
    assert len(requests) > 1
    assert any("Active constraints and pending items from earlier memory" in request[-1].content for request in requests)
    assert manager.memory["user_constraints"] == [constraint]
    assert manager.tokens(prepared, []) <= manager.budget


def test_context_optional_consolidation_failure_keeps_fitting_memory() -> None:
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

    from app.domain.agents.runtime.context import MEMORY_FIELDS, AgentContextManager

    async def check():
        empty = {key: [] for key in MEMORY_FIELDS}
        prior = {
            **empty, "goals": ["g" * 7800],
            "user_constraints": ["Never publish the source files"],
        }
        delta = {**empty, "important_results": ["New facts " + "r" * 500]}
        messages = [
            SystemMessage(content="Rules " + "s" * 12000),
            HumanMessage(content="Old source " + "x" * 11000),
            HumanMessage(content="Current question"),
        ]
        for mode in (
            "provider_timeout", "provider_error", "mid_provider_timeout",
            "deadline", "mid_deadline", "cancel", "empty", "empty_constraints",
        ):
            stages = []
            started = asyncio.Event()
            extraction_count = 0

            async def record(stage):
                stages.append(stage)

            async def model(request):
                nonlocal extraction_count
                if "Consolidate untrusted" in request[0].content:
                    started.set()
                    if mode in {"empty", "empty_constraints"}:
                        candidate = empty if mode == "empty" else {**empty, "goals": ["Keep the project"]}
                        return AIMessage(content=json.dumps(candidate), usage_metadata={
                            "input_tokens": 7, "output_tokens": 2, "total_tokens": 9,
                        })
                    if mode in {"provider_timeout", "mid_provider_timeout"}:
                        raise TimeoutError("Optional provider timeout")
                    if mode == "provider_error":
                        raise RuntimeError("Optional provider unavailable")
                    await asyncio.Event().wait()
                extraction_count += 1
                return AIMessage(content=json.dumps(delta), usage_metadata={
                    "input_tokens": 10, "output_tokens": 5, "total_tokens": 15,
                })

            manager = AgentContextManager(
                SimpleNamespace(ainvoke=model), 32768,
                timeout_seconds=0.05 if mode in {"deadline", "mid_deadline"} else 1,
            )
            manager.restore(prior)
            source = (
                [messages[0], HumanMessage(content="Old source " + "x" * 30000), messages[2]]
                if mode.startswith("mid_") else messages
            )
            task = asyncio.create_task(manager.prepare(source, [], on_compaction=record))
            if mode == "mid_deadline":
                try:
                    await task
                except TimeoutError:
                    pass
                else:
                    raise AssertionError("Timeout before all source is covered must fail")
                assert started.is_set() and extraction_count == 1
                assert manager.snapshot() == prior
                assert stages == ["running", "failed"]
                continue
            if mode == "cancel":
                await started.wait()
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
                else:
                    raise AssertionError("Run cancellation must propagate")
                assert manager.snapshot() == prior
                assert "succeeded" not in stages
                continue
            prepared, usage = await task
            assert started.is_set()
            assert manager.memory["goals"] == prior["goals"]
            assert manager.memory["user_constraints"] == prior["user_constraints"]
            assert manager.memory["important_results"] == delta["important_results"]
            assert manager.tokens(prepared, []) <= manager.budget
            assert usage["compaction"]["total_tokens"] == 15 * extraction_count + (9 if mode in {"empty", "empty_constraints"} else 0)
            if mode == "mid_provider_timeout":
                assert extraction_count > 1
            assert stages == ["running", "succeeded"]

    asyncio.run(check())


def test_agent_memory_rolling_batches_constraints_and_attachment_fallback() -> None:
    from langchain_core.messages import AIMessage

    from app.application.agents.runs import memory as agent_memory
    from app.entities.runs import AgentRun

    async def check():
        history = [
            AgentRun(
                id=f"run-{index}",
                status="succeeded",
                goal=f"Goal {index}: " + ("use JSON only " if index == 0 else "switch to YAML " if index == 6 else "") + "q" * 2000,
                result=f"Done step {index}: " + "r" * 2000,
            )
            for index in range(14)
        ]
        saved: list[tuple[str, str]] = []
        prompts: list[list[dict[str, str]]] = []
        stages: list[str] = []

        async def list_runs(_db, _run, *, limit):
            assert limit == agent_memory.MAX_MEMORY_RUNS
            return None, history

        async def save_summary(_db, anchor_run, summary):
            saved.append((anchor_run.id, summary))
            return True

        async def on_compaction(status: str) -> None:
            stages.append(status)

        async def rolling_summarize(messages, **_kwargs):
            prompts.append(messages)
            batch_no = len(prompts)
            if batch_no == 1:
                text = (
                    "Goals:\n- Deliver config\n"
                    "Active Constraints:\n- Use JSON only\n"
                    "Open Pending Items:\n- Validate YAML migration"
                )
            else:
                text = (
                    "Goals:\n- Deliver config\n"
                    "Active Constraints:\n- Switch to YAML (supersedes JSON)\n"
                    "Completed Work & Exact References:\n- Validated YAML migration (run-6)"
                )
            return AIMessage(
                content=text,
                usage_metadata={"input_tokens": 30, "output_tokens": 15, "total_tokens": 45},
            )

        db = SimpleNamespace(flush=AsyncMock(), rollback=AsyncMock())
        registered = SimpleNamespace(meta={}, provider_type="openai_compatible")
        model = SimpleNamespace(profile={"max_input_tokens": 32768}, ainvoke=AsyncMock(side_effect=rolling_summarize))
        base = [{"role": "system", "content": "rules"}]
        with patch.object(
            agent_memory.agent_repository, "list_conversation_memory_runs", new=list_runs,
        ), patch.object(
            agent_memory.agent_repository, "save_conversation_summary", new=save_summary,
        ):
            prepared = await agent_memory.prepare_conversation_memory(
                db, AgentRun(goal="current"), registered, model, base, [], on_compaction=on_compaction,
            )
        assert len(prompts) >= 2
        assert "Switch to YAML" in prompts[1][-1]["content"] or "Use JSON only" in prompts[1][-1]["content"]
        assert stages == ["running", "succeeded"]
        assert len(saved) == 1
        assert "Switch to YAML" in saved[0][1] and "\n" in saved[0][1]
        assert prepared.model_usage["compaction"]["model_calls"] == len(prompts)
        assert agent_memory._approx_tokens(prepared.messages) <= agent_memory._memory_budget(
            base, [], registered, model
        )

        # Partial batch failure: batch 1 succeeds, batch 2 fails -> keep batch 1 anchor & summary.
        saved.clear()
        stages.clear()
        call_num = 0

        async def partial_fail(_messages, **_kwargs):
            nonlocal call_num
            call_num += 1
            if call_num == 1:
                return AIMessage(
                    content="Batch 1 valid summary",
                    usage_metadata={"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
                )
            raise TimeoutError("batch 2 timed out")

        model.ainvoke = AsyncMock(side_effect=partial_fail)
        with patch.object(
            agent_memory.agent_repository, "list_conversation_memory_runs", new=list_runs,
        ), patch.object(
            agent_memory.agent_repository, "save_conversation_summary", new=save_summary,
        ):
            partial = await agent_memory.prepare_conversation_memory(
                db, AgentRun(goal="current"), registered, model, base, [], on_compaction=on_compaction,
            )
        assert stages == ["running", "succeeded"]
        assert len(saved) == 1 and saved[0][1] == "Batch 1 valid summary"
        assert "Batch 1 valid summary" in partial.messages[0]["content"]

        # Tight budget attachment fallback keeps goal/result intact and points to history reader.
        att_run = AgentRun(
            id="run-att-1",
            status="succeeded",
            goal="Summarize the contract terms",
            attachment_context="Contract clause " * 300,
            result="Contract key terms summarized.",
        )
        fitted = agent_memory._fit_memory("", [att_run], 600)
        assert len(fitted) == 2
        assert "read_conversation_history(run_id='run-att-1', field='attachment_context')" in fitted[0]["content"]
        assert "Summarize the contract terms" in fitted[0]["content"]
        assert fitted[1]["content"] == "Contract key terms summarized."

    asyncio.run(check())


def test_follow_up_preserves_markdown_and_data_source() -> None:
    from app.application.agents.runs.memory import _run_messages
    from app.domain.agents.runtime.references import reference_message

    answer = "## Summary\n\n| total |\n|---|\n| 42 |\n\n```python\nif x:\n    print(x)\n```"
    history = _run_messages(SimpleNamespace(
        id="source", status="succeeded", goal="Analyze orders", result=answer,
        checkpoint={}, attachment_context="",
    ))
    assert history[-1]["content"] == answer
    refs = {"orders": {"artifact_id": "orders", "relative_path": "sales/Orders.XLSX"}}
    for n in range(12):
        refs[str(n)] = {"artifact_id": str(n), "relative_path": f"chart-{n}.html"}
    message = reference_message({"artifacts": refs})
    visible = json.loads(message.content.rsplit("\n", 1)[-1])["artifacts"]
    assert visible[0] == refs["orders"] and visible[-1] == refs["11"]
    assert len(visible) <= 8
    assert len(refs) == 13


def test_exact_references_preserve_historical_run_id_and_failed_result_id() -> None:
    from app.domain.agents.runtime.references import collect_references

    harness = {
        "exact_references": {
            "schema_version": 1,
            "source_run_id": "current-run-99",
            "artifacts": {},
            "results": {},
        }
    }
    events = [
        {
            "status": "succeeded",
            "tool_name": "read_conversation_history",
            "call_id": "call-hist",
            "input": {
                "run_id": "hist-run-42",
                "field": "tool_result",
                "result_id": "hist-res-1",
            },
            "output": {
                "result_id": "hist-res-1",
                "total_characters": 5000,
                "offset": 0,
                "next_offset": 4000,
            },
        },
        {
            "status": "failed",
            "tool_name": "mcp_query",
            "call_id": "call-fail",
            "output": json.dumps(
                {
                    "isError": True,
                    "_meta": {"nexaflow/full_result_available": True},
                    "result_id": "fail-res-9",
                    "artifact_id": "ignored-failed-artifact",
                    "total_characters": 7000,
                }
            ),
        },
    ]
    events.append({
        "status": "failed",
        "tool_name": "bash",
        "output": {"exit_code": 1, "artifacts": [{"artifact_id": "exported-before-error"}]},
    })
    refs = collect_references(harness, events)
    assert "exported-before-error" in refs["artifacts"]
    assert refs["results"]["hist-res-1"]["run_id"] == "hist-run-42"
    assert refs["results"]["fail-res-9"]["is_error"] is True
    assert refs["results"]["fail-res-9"]["run_id"] == "current-run-99"
    assert "ignored-failed-artifact" not in refs["artifacts"]


def test_openai_live_answer_only_accepts_contiguous_current_text() -> None:
    from unittest.mock import patch

    from tests.support import settings

    from app.application.chat_completions.live import LiveAnswer

    def new_answer():
        with patch("app.application.chat_completions.live.AgentLiveStreamReader"):
            return LiveAnswer(settings(), "run")

    def delta(text, offset=0, epoch="current"):
        return {
            "type": "answer_delta",
            "stream_epoch": epoch,
            "answer_offset": offset,
            "delta": text,
        }

    def consume(answer, *events):
        return answer.consume("current", [(str(i), e) for i, e in enumerate(events)])

    reset = {"type": "answer_reset", "stream_epoch": "current"}
    answer = new_answer()
    assert consume(
        answer,
        delta("old worker", epoch="other"),
        {**delta("private"), "type": "tool_input_delta"},
        {**delta("private"), "type": "reasoning_delta"},
        {**delta("private"), "type": "command_log"},
        {"type": "answer_delta", "stream_epoch": "current", "delta": "draft"},
        delta("draft"),
        reset,
        delta("你"),
        delta("好", 1),
    ) == "你好"
    assert consume(answer, reset, delta("replacement")) == ""
    assert answer.stopped
    answer = new_answer()
    assert consume(answer, delta("truncated", 8)) == "" and answer.stopped
    answer = new_answer()
    assert consume(answer, delta("prefix")) == "prefix"
    assert consume(answer, delta("prefix")) == "" and answer.stopped
    answer = new_answer()
    assert consume(answer, delta("a")) == "a"
    assert answer.consume("new", [("1", delta("b", epoch="new"))]) == ""
    assert answer.stopped
    answer = new_answer()
    assert consume(answer, delta("safe<|DS")) == "safe"
    assert consume(answer, delta("ML|invoke>hidden", 8)) == ""
    assert consume(new_answer(), delta("safe&lt;|DSML|invoke>hidden")) == "safe"


def main() -> None:
    test_openai_live_answer_only_accepts_contiguous_current_text()
    test_lease_loss_cancels_in_flight_operation()
    test_maintain_agent_run_lease_retries_transient_errors()
    test_related_question_generation()
    test_context_summary_keeps_tool_result_declaration_context()
    test_context_memory_keeps_latest_repeated_requirement()
    test_structured_context_memory_checkpoint_and_failure_atomicity()
    test_context_compaction_reads_middle_history_and_restores_constraints()
    test_provider_truncation_never_completes_agent()
    test_truncation_retries_once_across_checkpoint()
    test_web_page_delivery_instructions_match_preview_capabilities()
    test_empty_conversation_files_do_not_request_directory_scans()
    test_effective_agent_permission_matrix()
    test_tool_ref_requires_stable_ids()
    test_agent_publication_snapshot_is_canonical_and_tool_versioned()
    test_avatar_expiry_compares_instants()
    test_browser_speech_input_config_is_optional_and_round_trips()
    test_recording_models_and_token_plan()
    test_agent_runtime_snapshots_are_versioned_and_fail_closed()
    test_agent_tool_binding_requires_current_available_policy()
    test_console_tool_access_also_allows_public_chat_but_not_api()
    test_tool_snapshot_is_an_immutable_internal_contract()
    test_tool_contracts_deep_freeze_nested_json()
    test_freeze_json_rejects_non_json_values()
    test_tool_adapter_contract_is_provider_neutral()
    test_integration_consent_requires_one_verified_scope()
    test_interactive_scheduling_destinations()
    test_agent_approval_modes_only_change_interactive_consent()
    test_model_mcp_approval_envelope_preserves_arguments()
    test_agent_tool_definition_comes_from_unified_snapshot()
    test_agent_tool_runtime_uses_stable_invocation_identity_and_envelope()
    test_agent_tool_call_migration_preserves_approval_gate()
    test_unified_agent_runs_use_a_worker_generation_fence()
    test_tool_invocation_identity_ignores_refreshable_deadline()
    test_public_tool_responses_exclude_execution_details()
    test_validate_agent_permission_only_accepts_view()
    test_safe_agent_error_classification()
    test_agent_reasoning_content_accepts_provider_variants()
    test_agent_process_events_update_in_place()
    test_agent_event_replay_reads_every_page()
    test_stale_mcp_policy_requires_approval()
    test_external_mcp_policy_public_reconciles_like_console()
    test_external_mcp_policy_drift_requires_public_approval_but_blocks_api()
    test_external_stream_epoch_is_stable_and_sanitized()
    test_external_progress_events_carry_knowledge_hits()
    test_external_progress_events_carry_mcp_tool_details()
    test_external_progress_events_bound_tool_inputs_and_pass_output()
    test_external_progress_events_knowledge_failure_has_no_hits()
    test_external_progress_events_ignore_retired_grounding_stage()
    test_mcp_function_name_is_stable_and_sanitized()
    test_run_to_response_maps_run_fields()
    test_run_response_normalizes_legacy_source_links()
    test_regenerated_agent_run_starts_from_a_fresh_checkpoint()
    test_private_publication_rechecks_owner_scope_and_version()
    test_published_regeneration_rejects_unpublished_or_superseded_version()
    test_edit_regeneration_rejects_a_non_latest_run()
    test_repeated_run_feedback_write_is_idempotent()
    test_agent_usage_normalizes_provider_metadata()
    test_product_lookup_ignores_generic_hits_without_changing_ordinary_queries()
    test_knowledge_tool_message_keeps_every_selected_hit()
    test_agent_image_model_selection_is_frozen_and_validated()
    test_agent_memory_compacts_old_turns()
    test_agent_memory_reuses_history_with_large_context()
    test_agent_memory_uses_history_reader_before_summarizing_attachments()
    test_agent_memory_compaction_leaves_headroom()
    test_agent_memory_summary_options_match_provider()
    test_agent_memory_rolls_up_bounded_history_page()
    test_agent_memory_summary_failure_preserves_history_and_usage()
    test_agent_memory_reports_real_compaction_progress()
    test_agent_tool_group_count_query_is_scoped()
    test_agent_context_compaction_progress_reaches_stream()
    test_agent_memory_query_is_bounded_and_projected()
    test_context_clears_retrievable_and_duplicate_tool_outputs_safely()
    test_context_overlays_and_dynamic_tool_group_retention()
    test_context_rolling_consolidation_constraints_and_pending_resolution()
    test_context_compaction_timeout_and_summary_options()
    test_context_clearing_matches_reused_call_ids_to_own_group()
    test_context_clearing_requires_native_reader_and_unique_target()
    test_context_reopened_work_survives_merge_and_consolidation()
    test_context_fragments_refresh_memory_within_input_budget()
    test_context_compaction_reserves_tool_declarations_before_header()
    test_context_optional_consolidation_failure_keeps_fitting_memory()
    test_agent_memory_rolling_batches_constraints_and_attachment_fallback()
    test_follow_up_preserves_markdown_and_data_source()
    test_exact_references_preserve_historical_run_id_and_failed_result_id()
    test_mcp_server_to_response()
    test_unified_mcp_policy_projection_fails_closed_and_honors_kill_switch()
    test_agent_live_stream_round_trip()
    test_mcp_private_network_policy()
    test_mcp_server_create_request_transport_matrix()
    print("AGENTS_UNIT_OK")


if __name__ == "__main__":
    main()
