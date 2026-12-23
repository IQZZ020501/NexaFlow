import asyncio
from datetime import UTC, date, datetime, timedelta
from unittest.mock import AsyncMock, patch

from sqlalchemy import select
from tests.support import (
    RESEARCH_PASSWORD,
    activate_admin,
    activate_user,
    auth_headers,
    create_active_user,
    settings,
    test_client,
)

from app.domain.agents.models import (
    Agent,
    AgentKnowledgeBase,
    AgentRunSnapshot,
    AgentRunState,
)
from app.domain.agents.models import (
    AgentRun as AgentRunOrm,
)
from app.domain.analytics.services import resolve_analytics_period
from app.domain.audit.models import AuditLog
from app.domain.knowledge.models import (
    KnowledgeBase,
    KnowledgeDocument,
    KnowledgeDocumentChunk,
    KnowledgeStorageCleanup,
    KnowledgeTask,
)
from app.domain.knowledge.service import knowledge_object_storage
from app.domain.knowledge.storage import cleanup as knowledge_cleanup
from app.domain.models.registered import RegisteredModel
from app.domain.platform.models import ResourcePermission
from app.domain.tools.models import (
    McpServer,
    Tool,
    ToolInvocation,
    ToolSource,
    ToolVersion,
)
from app.domain.workflows.models import WorkflowDefinition, WorkflowRunDetail
from app.entities.defaults import new_id
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.session import get_session_factory
from app.infra.storage import object_storage as object_storage_module


def members_url(workspace_id: str, suffix: str = "") -> str:
    return f"/api/v1/workspaces/{workspace_id}/members{suffix}"


def knowledge_url(workspace_id: str, suffix: str = "") -> str:
    return f"/api/v1/workspaces/{workspace_id}/knowledge-bases{suffix}"


def teams_url(workspace_id: str, suffix: str = "") -> str:
    return f"/api/v1/workspaces/{workspace_id}/teams{suffix}"


def exercise_announcements(client, admin_token: str, workspace_id: str) -> None:
    headers = auth_headers(admin_token)
    member_id, member_token = create_active_user(
        client,
        admin_token,
        "announcement-member",
    )
    added = client.post(
        members_url(workspace_id),
        headers=headers,
        json={"user_id": member_id, "role": "member"},
    )
    assert added.status_code == 201, added.text

    live_publisher = AsyncMock()
    with patch(
        "app.application.announcements.service."
        "build_announcement_live_stream_publisher",
        return_value=live_publisher,
    ):
        global_expiration = datetime.now(UTC) + timedelta(hours=1)
        global_created = client.post(
            "/api/v1/admin/announcements",
            headers=headers,
            json={
                "title": "Global notice",
                "body": "Global body",
                "expires_at": global_expiration.isoformat(),
            },
        )
        assert global_created.status_code == 201, global_created.text
        global_id = global_created.json()["id"]

        workspace_created = client.post(
            f"/api/v1/workspaces/{workspace_id}/announcements",
            headers=headers,
            json={"title": "Workspace notice", "body": "Workspace body"},
        )
        assert workspace_created.status_code == 201, workspace_created.text
        workspace_id_notice = workspace_created.json()["id"]

        draft_messages = client.get(
            f"/api/v1/messages?workspace_id={workspace_id}",
            headers=auth_headers(member_token),
        )
        assert draft_messages.status_code == 200, draft_messages.text
        assert draft_messages.json() == []

        for path in (
            f"/api/v1/admin/announcements/{global_id}/publish",
            (
                f"/api/v1/workspaces/{workspace_id}/announcements/"
                f"{workspace_id_notice}/publish"
            ),
        ):
            published = client.post(path, headers=headers)
            assert published.status_code == 200, published.text
        assert live_publisher.publish.await_count == 2
        assert live_publisher.close.await_count == 2

        global_messages = client.get(
            "/api/v1/messages",
            headers=auth_headers(member_token),
        )
        assert global_messages.status_code == 200, global_messages.text
        assert [item["id"] for item in global_messages.json()] == [global_id]

        messages = client.get(
            f"/api/v1/messages?workspace_id={workspace_id}",
            headers=auth_headers(member_token),
        )
        assert messages.status_code == 200, messages.text
        assert {item["id"] for item in messages.json()} == {
            global_id,
            workspace_id_notice,
        }
        unread = client.get(
            f"/api/v1/messages/unread-count?workspace_id={workspace_id}",
            headers=auth_headers(member_token),
        )
        assert unread.json() == {
            "count": 2,
            "next_expiration_at": global_created.json()["expires_at"],
        }, unread.text

        marked = client.post(
            f"/api/v1/messages/{global_id}/read?workspace_id={workspace_id}",
            headers=auth_headers(member_token),
        )
        assert marked.status_code == 204, marked.text
        read_all = client.post(
            f"/api/v1/messages/read-all?workspace_id={workspace_id}",
            headers=auth_headers(member_token),
        )
        assert read_all.status_code == 204, read_all.text
        unread = client.get(
            f"/api/v1/messages/unread-count?workspace_id={workspace_id}",
            headers=auth_headers(member_token),
        )
        assert unread.json() == {
            "count": 0,
            "next_expiration_at": global_created.json()["expires_at"],
        }, unread.text

        for path, payload in (
            (f"/api/v1/admin/announcements/{global_id}", {"title": None}),
            (
                (
                    f"/api/v1/workspaces/{workspace_id}/announcements/"
                    f"{workspace_id_notice}"
                ),
                {"body": None},
            ),
        ):
            invalid_update = client.patch(path, headers=headers, json=payload)
            assert invalid_update.status_code == 422, invalid_update.text

        updated = client.patch(
            f"/api/v1/admin/announcements/{global_id}",
            headers=headers,
            json={"title": "Updated global notice"},
        )
        assert updated.status_code == 200, updated.text
        archived = client.post(
            f"/api/v1/workspaces/{workspace_id}/announcements/"
            f"{workspace_id_notice}/archive",
            headers=headers,
        )
        assert archived.status_code == 200, archived.text
        assert live_publisher.publish.await_count == 4
        assert live_publisher.close.await_count == 4

        cannot_delete_published = client.delete(
            f"/api/v1/admin/announcements/{global_id}",
            headers=headers,
        )
        assert cannot_delete_published.status_code == 409, cannot_delete_published.text

        deleted_workspace = client.delete(
            f"/api/v1/workspaces/{workspace_id}/announcements/{workspace_id_notice}",
            headers=headers,
        )
        assert deleted_workspace.status_code == 204, deleted_workspace.text
        remaining_workspace_announcements = client.get(
            f"/api/v1/workspaces/{workspace_id}/announcements",
            headers=headers,
        )
        assert remaining_workspace_announcements.status_code == 200, (
            remaining_workspace_announcements.text
        )
        assert workspace_id_notice not in {
            item["id"] for item in remaining_workspace_announcements.json()
        }

        denied_global = client.get(
            "/api/v1/admin/announcements",
            headers=auth_headers(member_token),
        )
        assert denied_global.status_code == 403, denied_global.text
        denied_workspace = client.post(
            f"/api/v1/workspaces/{workspace_id}/announcements",
            headers=auth_headers(member_token),
            json={"title": "Denied", "body": "Denied"},
        )
        assert denied_workspace.status_code == 403, denied_workspace.text


async def seed_member_model(workspace_id: str, actor_id: str) -> str:
    async with get_session_factory()() as db:
        model = RegisteredModel(
            workspace_id=workspace_id,
            name="成员模型",
            provider="model_custom_provider",
            provider_type="openai_compatible",
            api_base="https://models.example.com/v1",
            credential_config={},
            credential_secret_hints={},
            model_type="LLM",
            model_name="research-member-model",
            status="active",
            meta={},
            created_by_user_id=actor_id,
        )
        db.add(model)
        await db.commit()
        await db.refresh(model)
        return model.id


async def assert_workspace_cascade_deleted(
    workspace_id: str,
    knowledge_base_id: str,
    model_id: str,
    agent_id: str,
    agent_run_id: str,
    mcp_server_id: str,
) -> None:
    async with get_session_factory()() as db:
        assert await db.get(KnowledgeBase, knowledge_base_id) is None
        assert await db.get(RegisteredModel, model_id) is None
        assert await db.get(Agent, agent_id) is None
        assert await db.get(AgentRunOrm, agent_run_id) is None
        assert await db.get(AgentRunState, agent_run_id) is None
        assert await db.get(AgentRunSnapshot, agent_run_id) is None
        assert await db.get(McpServer, mcp_server_id) is None
        for model in (AgentKnowledgeBase, ToolSource):
            rows = await db.scalars(
                select(model).where(model.workspace_id == workspace_id)
            )
            assert rows.all() == []
        grants = await db.execute(
            select(ResourcePermission).where(
                ResourcePermission.workspace_id == workspace_id
            )
        )
        assert grants.scalars().all() == []


async def seed_workspace_dependencies(
    workspace_id: str,
    knowledge_base_id: str,
    actor_id: str,
) -> tuple[str, str, str, str, str]:
    async with get_session_factory()() as db:
        model = RegisteredModel(
            workspace_id=workspace_id,
            name="Cascade Model",
            provider="openai",
            provider_type="openai_compatible",
            api_base="https://models.example.com/v1",
            credential_config={},
            credential_secret_hints={},
            model_type="LLM",
            model_name="cascade-model",
            status="active",
            meta={},
            created_by_user_id=actor_id,
        )
        mcp_server = McpServer(
            workspace_id=workspace_id,
            name="Cascade MCP",
            url="https://tools.example.com/mcp",
            tools=[],
            status="active",
            created_by_user_id=actor_id,
        )
        db.add_all([model, mcp_server])
        await db.flush()
        db.add(
            ToolSource(
                workspace_id=workspace_id,
                mcp_server_id=mcp_server.id,
                kind="mcp",
                name=mcp_server.name,
                status="active",
                created_by_user_id=actor_id,
            )
        )

        agent = Agent(
            workspace_id=workspace_id,
            name="Cascade Agent",
            description="",
            instructions="Use workspace resources.",
            model_id=model.id,
            status="active",
            created_by_user_id=actor_id,
        )
        db.add(agent)
        await db.flush()

        agent_run_id = new_id()
        agent_run = AgentRun(
            id=agent_run_id,
            workspace_id=workspace_id,
            agent_id=agent.id,
            requested_by_user_id=actor_id,
            execution_user_id=actor_id,
            access_source="console",
            consumer_id=actor_id,
            root_run_id=agent_run_id,
            goal="Verify cascade",
            instructions=agent.instructions,
            knowledge_base_ids=[knowledge_base_id],
            mcp_tools=[
                {"server_id": mcp_server.id, "tool_name": "lookup"}
            ],
            model_id=model.id,
            model_name=model.name,
            status="succeeded",
        )
        task = KnowledgeTask(
            workspace_id=workspace_id,
            knowledge_base_id=knowledge_base_id,
            task_type="rebuild_index",
            status="queued",
            options={},
            created_by_user_id=actor_id,
        )
        db.add_all(
            [
                AgentKnowledgeBase(
                    workspace_id=workspace_id,
                    agent_id=agent.id,
                    knowledge_base_id=knowledge_base_id,
                ),
                task,
            ]
        )
        await agent_repository.create_agent_run(db, agent_run)
        await db.commit()
        return model.id, agent.id, agent_run.id, mcp_server.id, task.id


async def fail_knowledge_task(task_id: str) -> None:
    async with get_session_factory()() as db:
        task = await db.get(KnowledgeTask, task_id)
        assert task is not None
        task.status = "failed"
        task.last_error = "Test task stopped."
        await db.commit()


async def get_storage_cleanup(knowledge_base_id: str) -> KnowledgeStorageCleanup:
    async with get_session_factory()() as db:
        cleanup = await db.scalar(
            select(KnowledgeStorageCleanup).where(
                KnowledgeStorageCleanup.knowledge_base_id == knowledge_base_id
            )
        )
        assert cleanup is not None
        return cleanup


async def assert_storage_cleanup_finished(cleanup_id: str) -> None:
    async with get_session_factory()() as db:
        assert await db.get(KnowledgeStorageCleanup, cleanup_id) is None


def _analytics_run(
    *,
    workspace_id: str,
    agent_id: str,
    user_id: str,
    access_source: str,
    status: str,
    goal: str,
    created_at: datetime,
    duration_seconds: int,
    model_usage: dict,
) -> AgentRun:
    run_id = new_id()
    requested_by_user_id = user_id if access_source == "console" else None
    return AgentRun(
        id=run_id,
        workspace_id=workspace_id,
        agent_id=agent_id,
        requested_by_user_id=requested_by_user_id,
        execution_user_id=user_id,
        access_source=access_source,
        consumer_id=requested_by_user_id or f"{access_source}-consumer",
        root_run_id=run_id,
        goal=goal,
        instructions="Answer the question.",
        model_id="analytics-model",
        model_name="Analytics Model",
        status=status,
        model_usage=model_usage,
        started_at=created_at,
        finished_at=created_at + timedelta(seconds=duration_seconds),
        created_at=created_at,
        updated_at=created_at + timedelta(seconds=duration_seconds),
    )


def _analytics_tool_call(
    *,
    workspace_id: str,
    tool: Tool | None,
    user_id: str,
    run_id: str,
    status: str,
    approved: bool,
    created_at: datetime,
) -> ToolInvocation:
    """Build a settled tool invocation used by the analytics tool-usage assertions."""
    return ToolInvocation(
        id=new_id(),
        workspace_id=workspace_id,
        origin="agent",
        root_run_id=run_id,
        run_id=run_id,
        invocation_id=new_id(),
        execution_user_id=user_id,
        access_source="console",
        tool_id=tool.id if tool is not None else None,
        tool_version_id=tool.current_version_id if tool is not None else None,
        arguments={},
        arguments_hash="a" * 64,
        policy_snapshot={},
        idempotency_key=new_id(),
        status=status,
        approved_by_user_id=user_id if approved else None,
        approved_at=created_at if approved else None,
        result_summary="",
        created_at=created_at,
    )


async def seed_workspace_analytics(
    workspace_id: str,
    other_workspace_id: str,
    global_admin_id: str,
    workspace_admin_id: str,
    team_admin_id: str,
) -> None:
    """
    Populate two workspaces with analytics test data, including models, agents, workflows, runs, and workflow details.
    
    Parameters:
    	workspace_id (str): Identifier of the primary workspace.
    	other_workspace_id (str): Identifier of a separate workspace used to verify isolation.
    	global_admin_id (str): Identifier of the global administrator who creates shared resources and runs.
    	workspace_admin_id (str): Identifier of the workspace administrator used for analytics runs.
    	team_admin_id (str): Identifier of the team administrator used for analytics runs.
    """
    async with get_session_factory()() as db:
        model = RegisteredModel(
            id="analytics-model",
            workspace_id=workspace_id,
            name="Analytics Model",
            provider="openai",
            provider_type="openai_compatible",
            api_base="https://models.example.com/v1",
            credential_config={},
            credential_secret_hints={},
            model_type="LLM",
            model_name="analytics-model",
            status="active",
            meta={},
            created_by_user_id=global_admin_id,
        )
        other_model = RegisteredModel(
            id="analytics-other-model",
            workspace_id=other_workspace_id,
            name="Other Analytics Model",
            provider="openai",
            provider_type="openai_compatible",
            api_base="https://models.example.com/v1",
            credential_config={},
            credential_secret_hints={},
            model_type="LLM",
            model_name="analytics-other-model",
            status="active",
            meta={},
            created_by_user_id=global_admin_id,
        )
        db.add_all([model, other_model])
        await db.flush()
        agent = Agent(
            workspace_id=workspace_id,
            name="Support Agent",
            app_type="agent",
            description="",
            instructions="Answer support questions.",
            model_id=model.id,
            status="active",
            created_by_user_id=global_admin_id,
        )
        workflow = Agent(
            workspace_id=workspace_id,
            name="Release Workflow",
            app_type="workflow",
            description="",
            instructions="Run release tasks.",
            model_id=model.id,
            status="active",
            created_by_user_id=global_admin_id,
        )
        other_agent = Agent(
            workspace_id=other_workspace_id,
            name="Other Workspace Agent",
            app_type="agent",
            description="",
            instructions="Stay isolated.",
            model_id=other_model.id,
            status="active",
            created_by_user_id=global_admin_id,
        )
        db.add_all([agent, workflow, other_agent])
        await db.flush()
        definition = WorkflowDefinition(
            workspace_id=workspace_id,
            agent_id=workflow.id,
            revision=1,
            graph={},
            graph_hash="analytics-graph",
            updated_by_user_id=global_admin_id,
        )
        db.add(definition)
        await db.flush()

        current_start = datetime(2026, 8, 1, tzinfo=UTC)
        previous = _analytics_run(
            workspace_id=workspace_id,
            agent_id=agent.id,
            user_id=global_admin_id,
            access_source="console",
            status="succeeded",
            goal="Previous period question",
            created_at=current_start - timedelta(days=2),
            duration_seconds=10,
            model_usage={
                "model_calls": 1,
                "reported_model_calls": 1,
                "input_tokens": 30,
                "output_tokens": 20,
                "total_tokens": 50,
            },
        )
        first = _analytics_run(
            workspace_id=workspace_id,
            agent_id=agent.id,
            user_id=global_admin_id,
            access_source="console",
            status="succeeded",
            goal="  How   do I deploy? ",
            created_at=current_start + timedelta(days=1),
            duration_seconds=10,
            model_usage={
                "model_calls": 1,
                "reported_model_calls": 1,
                "input_tokens": 100,
                "output_tokens": 50,
                "total_tokens": 150,
            },
        )
        unreported = _analytics_run(
            workspace_id=workspace_id,
            agent_id=agent.id,
            user_id=team_admin_id,
            access_source="console",
            status="failed",
            goal="how do i DEPLOY?",
            created_at=current_start + timedelta(days=2),
            duration_seconds=20,
            model_usage={
                "model_calls": 1,
                "reported_model_calls": 0,
                "input_tokens": 0,
                "output_tokens": 0,
                "total_tokens": 0,
            },
        )
        public = _analytics_run(
            workspace_id=workspace_id,
            agent_id=agent.id,
            user_id=workspace_admin_id,
            access_source="public",
            status="succeeded",
            goal="How do I deploy?",
            created_at=current_start + timedelta(days=3),
            duration_seconds=5,
            model_usage={
                "model_calls": 1,
                "reported_model_calls": 1,
                "input_tokens": 30,
                "output_tokens": 20,
                "total_tokens": 50,
            },
        )
        workflow_run = _analytics_run(
            workspace_id=workspace_id,
            agent_id=workflow.id,
            user_id=workspace_admin_id,
            access_source="api",
            status="cancelled",
            goal="Run release workflow",
            created_at=current_start + timedelta(days=4, hours=23),
            duration_seconds=15,
            model_usage={
                "model_calls": 1,
                "reported_model_calls": 1,
                "input_tokens": 10,
                "output_tokens": 5,
                "total_tokens": 15,
            },
        )
        child_id = new_id()
        child = AgentRun(
            id=child_id,
            workspace_id=workspace_id,
            agent_id=agent.id,
            requested_by_user_id=global_admin_id,
            execution_user_id=global_admin_id,
            access_source="console",
            consumer_id=global_admin_id,
            root_run_id=first.id,
            parent_run_id=first.id,
            parent_node_id="child-agent",
            depth=1,
            goal="Child run must not count",
            instructions="",
            model_id=model.id,
            model_name=model.name,
            conversation_id=first.conversation_id,
            status="succeeded",
            model_usage={"total_tokens": 1000},
            started_at=current_start + timedelta(days=2, hours=23),
            finished_at=current_start + timedelta(days=2, hours=23, seconds=1),
            created_at=current_start + timedelta(days=2, hours=23),
            updated_at=current_start + timedelta(days=2, hours=23, seconds=1),
        )
        other = _analytics_run(
            workspace_id=other_workspace_id,
            agent_id=other_agent.id,
            user_id=global_admin_id,
            access_source="console",
            status="succeeded",
            goal="How do I deploy?",
            created_at=current_start + timedelta(days=3),
            duration_seconds=1,
            model_usage={
                "model_calls": 1,
                "reported_model_calls": 1,
                "input_tokens": 500,
                "output_tokens": 499,
                "total_tokens": 999,
            },
        )
        other.model_id = other_model.id
        other.model_name = other_model.name
        boundary_end = _analytics_run(
            workspace_id=workspace_id,
            agent_id=agent.id,
            user_id=global_admin_id,
            access_source="console",
            status="succeeded",
            goal="End boundary must be excluded",
            created_at=current_start + timedelta(days=7),
            duration_seconds=1,
            model_usage={"total_tokens": 777},
        )
        boundary_before_previous = _analytics_run(
            workspace_id=workspace_id,
            agent_id=agent.id,
            user_id=global_admin_id,
            access_source="console",
            status="succeeded",
            goal="Before previous boundary must be excluded",
            created_at=current_start - timedelta(days=8),
            duration_seconds=1,
            model_usage={"total_tokens": 888},
        )
        for run in (
            previous,
            first,
            unreported,
            public,
            workflow_run,
            child,
            other,
            boundary_end,
            boundary_before_previous,
        ):
            await agent_repository.create_agent_run(db, run)
        db.add(
            WorkflowRunDetail(
                workspace_id=workspace_id,
                run_id=workflow_run.id,
                definition_id=definition.id,
                definition_revision=1,
                source="draft",
                graph_hash=definition.graph_hash,
                graph_snapshot={},
                resource_snapshot={},
                resource_hash="analytics-resources",
                inputs={},
                outputs={},
                max_steps=10,
                max_model_tokens=1000,
                deadline_at=workflow_run.created_at + timedelta(minutes=5),
                step_count=1,
                token_usage=80,
                created_at=workflow_run.created_at,
                updated_at=workflow_run.finished_at or workflow_run.created_at,
            )
        )
        analytics_knowledge = KnowledgeBase(
            id="analytics-knowledge-kb",
            workspace_id=workspace_id,
            name="Analytics Knowledge KB",
            created_by_user_id=global_admin_id,
        )
        db.add(analytics_knowledge)
        await db.flush()
        tool_source = ToolSource(
            id="analytics-tool-source",
            workspace_id=workspace_id,
            kind="builtin",
            name="Builtin",
            status="active",
        )
        tool = Tool(
            id="analytics-tool",
            workspace_id=workspace_id,
            source_id=tool_source.id,
            kind="builtin",
            stable_key="analytics_probe",
            function_name="analytics_probe",
            status="active",
            availability="available",
        )
        tool_version = ToolVersion(
            id="analytics-tool-version",
            workspace_id=workspace_id,
            tool_id=tool.id,
            revision=1,
            display_name="Current time",
            description="",
            input_schema={"type": "object", "additionalProperties": False},
            output_schema={"type": "object", "additionalProperties": False},
            execution_spec={"builtin": "current_time"},
            definition_hash="1" * 64,
        )
        archived_tool_source = ToolSource(
            id="analytics-archived-tool-source",
            workspace_id=workspace_id,
            kind="python",
            name="Archived Python",
            status="active",
        )
        other_tool_source = ToolSource(
            id="analytics-other-tool-source",
            workspace_id=other_workspace_id,
            kind="builtin",
            name="Builtin",
            status="active",
        )
        archived_tool = Tool(
            id="analytics-archived-tool",
            workspace_id=workspace_id,
            source_id=archived_tool_source.id,
            kind="python",
            stable_key="analytics_archived_probe",
            function_name="analytics_archived_probe",
            status="archived",
            availability="unavailable",
        )
        other_tool = Tool(
            id="analytics-other-tool",
            workspace_id=other_workspace_id,
            source_id=other_tool_source.id,
            kind="builtin",
            stable_key="analytics_other_probe",
            function_name="analytics_other_probe",
            status="active",
            availability="available",
        )
        other_tool_version = ToolVersion(
            id="analytics-other-tool-version",
            workspace_id=other_workspace_id,
            tool_id=other_tool.id,
            revision=1,
            display_name="Other current time",
            description="",
            input_schema={"type": "object", "additionalProperties": False},
            output_schema={"type": "object", "additionalProperties": False},
            execution_spec={"builtin": "current_time"},
            definition_hash="2" * 64,
        )
        # Tools, versions, and invocations reference each other by key only, so
        # each level is flushed before the next one is inserted.
        db.add_all([tool_source, archived_tool_source, other_tool_source])
        await db.flush()
        db.add_all([tool, archived_tool, other_tool])
        await db.flush()
        archived_tool_version = ToolVersion(
            id="analytics-archived-tool-version",
            workspace_id=workspace_id,
            tool_id=archived_tool.id,
            revision=1,
            display_name="Archived probe",
            description="",
            input_schema={"type": "object", "additionalProperties": False},
            output_schema={"type": "object", "additionalProperties": False},
            execution_spec={"builtin": "current_time"},
            definition_hash="3" * 64,
        )
        db.add_all([tool_version, archived_tool_version, other_tool_version])
        await db.flush()
        archived_tool.current_version_id = archived_tool_version.id
        # The current version is a foreign key, so it is linked after insert.
        tool.current_version_id = tool_version.id
        other_tool.current_version_id = other_tool_version.id
        await db.flush()
        knowledge_document = KnowledgeDocument(
            id="analytics-document",
            workspace_id=workspace_id,
            knowledge_base_id=analytics_knowledge.id,
            filename="analytics.md",
            size_bytes=128,
            storage_path="analytics/analytics.md",
            status="active",
            created_by_user_id=global_admin_id,
        )
        deleted_document = KnowledgeDocument(
            id="analytics-deleted-document",
            workspace_id=workspace_id,
            knowledge_base_id=analytics_knowledge.id,
            filename="deleted.md",
            size_bytes=64,
            storage_path="analytics/deleted.md",
            status="deleted",
            is_active=True,
            created_by_user_id=global_admin_id,
        )
        staged_document = KnowledgeDocument(
            id="analytics-staged-document",
            workspace_id=workspace_id,
            knowledge_base_id=analytics_knowledge.id,
            filename="staged.md",
            size_bytes=64,
            storage_path="analytics/staged.md",
            status="uploaded",
            is_active=True,
            meta={"staged": True},
            created_by_user_id=global_admin_id,
        )
        db.add_all([knowledge_document, deleted_document, staged_document])
        await db.flush()
        db.add_all(
            [
                KnowledgeDocumentChunk(
                    id="analytics-chunk-1",
                    workspace_id=workspace_id,
                    knowledge_base_id=analytics_knowledge.id,
                    document_id=knowledge_document.id,
                    chunk_index=0,
                    content="Analytics chunk one",
                    char_count=18,
                    token_count=5,
                    status="indexed",
                ),
                KnowledgeDocumentChunk(
                    id="analytics-chunk-2",
                    workspace_id=workspace_id,
                    knowledge_base_id=analytics_knowledge.id,
                    document_id=knowledge_document.id,
                    chunk_index=1,
                    content="Analytics chunk two",
                    char_count=18,
                    token_count=5,
                    status="indexed",
                ),
            ]
        )
        await db.flush()
        db.add_all(
            [
                _analytics_tool_call(
                    workspace_id=workspace_id,
                    tool=tool,
                    user_id=global_admin_id,
                    run_id=first.id,
                    status="succeeded",
                    approved=True,
                    created_at=current_start + timedelta(days=1),
                ),
                _analytics_tool_call(
                    workspace_id=workspace_id,
                    tool=tool,
                    user_id=global_admin_id,
                    run_id=first.id,
                    status="succeeded",
                    approved=False,
                    created_at=current_start + timedelta(days=1, hours=1),
                ),
                _analytics_tool_call(
                    workspace_id=workspace_id,
                    tool=tool,
                    user_id=global_admin_id,
                    run_id=first.id,
                    status="failed",
                    approved=False,
                    created_at=current_start + timedelta(days=2),
                ),
                _analytics_tool_call(
                    workspace_id=workspace_id,
                    tool=tool,
                    user_id=global_admin_id,
                    run_id=first.id,
                    status="uncertain",
                    approved=False,
                    created_at=current_start + timedelta(days=2, hours=1),
                ),
                _analytics_tool_call(
                    workspace_id=workspace_id,
                    tool=tool,
                    user_id=global_admin_id,
                    run_id=first.id,
                    status="succeeded",
                    approved=False,
                    created_at=current_start - timedelta(days=2),
                ),
                _analytics_tool_call(
                    workspace_id=other_workspace_id,
                    tool=other_tool,
                    user_id=global_admin_id,
                    run_id=other.id,
                    status="succeeded",
                    approved=False,
                    created_at=current_start + timedelta(days=1),
                ),
                # Archived tools no longer exist on the tools page.
                _analytics_tool_call(
                    workspace_id=workspace_id,
                    tool=archived_tool,
                    user_id=global_admin_id,
                    run_id=first.id,
                    status="succeeded",
                    approved=False,
                    created_at=current_start + timedelta(days=1),
                ),
                # Agent-internal ledger entries must not count as tool usage.
                _analytics_tool_call(
                    workspace_id=workspace_id,
                    tool=None,
                    user_id=global_admin_id,
                    run_id=first.id,
                    status="succeeded",
                    approved=False,
                    created_at=current_start + timedelta(days=1),
                ),
            ]
        )
        await db.commit()


async def get_analytics_audit_details(workspace_id: str) -> dict:
    async with get_session_factory()() as db:
        log = await db.scalar(
            select(AuditLog)
            .where(
                AuditLog.workspace_id == workspace_id,
                AuditLog.action == "workspace.analytics.view",
            )
            .order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
        )
        assert log is not None
        return log.details


async def seed_inventory_mcp_source(
    workspace_id: str,
    actor_id: str,
    name: str,
    status: str,
    child_count: int,
) -> None:
    async with get_session_factory()() as db:
        server = None
        if status != "archived":
            server = McpServer(
                workspace_id=workspace_id,
                name=name,
                url="https://tools.example.com/mcp",
                status=status,
                tools=[{"name": f"child_{index}"} for index in range(child_count)],
                created_by_user_id=actor_id,
            )
            db.add(server)
            await db.flush()
        source = ToolSource(
            workspace_id=workspace_id,
            mcp_server_id=server.id if server else None,
            kind="mcp",
            name=name,
            status=status,
            created_by_user_id=actor_id,
        )
        db.add(source)
        await db.flush()
        db.add_all(
            Tool(
                workspace_id=workspace_id,
                source_id=source.id,
                kind="mcp",
                stable_key=f"child_{index}",
                function_name=f"mcp_{source.id}_{index}",
                status=status,
                created_by_user_id=actor_id,
            )
            for index in range(child_count)
        )
        await db.commit()


def exercise_workspace_analytics() -> None:
    """
    Exercise workspace analytics authorization, aggregation, date-range handling, and audit logging.
    """
    period = resolve_analytics_period(date(2026, 8, 1), date(2026, 8, 8))
    assert period.start_at == datetime(2026, 7, 31, 16, tzinfo=UTC)
    assert period.end_at == datetime(2026, 8, 7, 16, tzinfo=UTC)

    with test_client() as client:
        admin_token, workspace_id = activate_admin(client)
        admin_me = client.get(
            "/api/v1/auth/me", headers=auth_headers(admin_token)
        ).json()
        global_admin_id = admin_me["user"]["id"]
        workspace_admin_id, workspace_admin_token = create_active_user(
            client, admin_token, "analytics-workspace-admin"
        )
        team_admin_id, team_admin_token = create_active_user(
            client, admin_token, "analytics-team-admin"
        )
        member_id, member_token = create_active_user(
            client, admin_token, "analytics-member"
        )
        disabled_id, _ = create_active_user(
            client, admin_token, "analytics-disabled"
        )
        outsider_id, outsider_token = create_active_user(
            client, admin_token, "analytics-outsider"
        )
        for user_id, role in (
            (workspace_admin_id, "admin"),
            (team_admin_id, "member"),
            (member_id, "member"),
            (disabled_id, "member"),
        ):
            added = client.post(
                members_url(workspace_id),
                headers=auth_headers(admin_token),
                json={"user_id": user_id, "role": role},
            )
            assert added.status_code == 201, added.text
        disabled = client.patch(
            f"/api/v1/admin/users/{disabled_id}",
            headers=auth_headers(admin_token),
            json={"is_active": False},
        )
        assert disabled.status_code == 200, disabled.text

        active_team = client.post(
            teams_url(workspace_id),
            headers=auth_headers(admin_token),
            json={"name": "Analytics Team", "admin_user_id": team_admin_id},
        )
        assert active_team.status_code == 201, active_team.text
        active_team_id = active_team.json()["id"]
        archived_team = client.post(
            teams_url(workspace_id),
            headers=auth_headers(admin_token),
            json={"name": "Archived Analytics Team", "admin_user_id": workspace_admin_id},
        )
        assert archived_team.status_code == 201, archived_team.text
        archived = client.patch(
            teams_url(workspace_id, f"/{archived_team.json()['id']}"),
            headers=auth_headers(admin_token),
            json={"status": "archived"},
        )
        assert archived.status_code == 200, archived.text

        other_workspace = client.post(
            "/api/v1/workspaces",
            headers=auth_headers(admin_token),
            json={"name": "Other Analytics Workspace", "admin_user_id": outsider_id},
        )
        assert other_workspace.status_code == 201, other_workspace.text
        other_workspace_id = other_workspace.json()["workspace"]["id"]
        asyncio.run(
            seed_workspace_analytics(
                workspace_id,
                other_workspace_id,
                global_admin_id,
                workspace_admin_id,
                team_admin_id,
            )
        )

        analytics_url = (
            f"/api/v1/workspaces/{workspace_id}/analytics"
            "?from=2026-08-01&to=2026-08-08"
        )
        denied_member = client.get(
            analytics_url, headers=auth_headers(member_token)
        )
        assert denied_member.status_code == 403, denied_member.text
        denied_team_admin = client.get(
            analytics_url, headers=auth_headers(team_admin_token)
        )
        assert denied_team_admin.status_code == 403, denied_team_admin.text
        hidden_workspace = client.get(
            analytics_url, headers=auth_headers(outsider_token)
        )
        assert hidden_workspace.status_code == 404, hidden_workspace.text

        workspace_admin_response = client.get(
            analytics_url, headers=auth_headers(workspace_admin_token)
        )
        assert workspace_admin_response.status_code == 200, workspace_admin_response.text
        response = client.get(analytics_url, headers=auth_headers(admin_token))
        assert response.status_code == 200, response.text
        payload = response.json()
        analytics_agent_id = next(
            item["application_id"]
            for item in payload["rankings"]["applications"]
            if item["app_type"] == "agent"
        )
        with patch(
            "app.application.agents.access.service.utc_now",
            return_value=datetime(2026, 8, 7, 12, tzinfo=UTC),
        ):
            monitoring = client.get(
                f"/api/v1/workspaces/{workspace_id}/agents/{analytics_agent_id}/monitoring?days=7",
                headers=auth_headers(admin_token),
            )
        assert monitoring.status_code == 200, monitoring.text
        monitor_payload = monitoring.json()
        # Only top-level runs count. The summary run count also includes boundary_end.
        assert monitor_payload["summary"] == {
            "active_users": 3,
            "conversations": 3,
            "runs": 4,
            "succeeded": 2,
            "failed": 1,
            "total_tokens": 200,
        }
        days = monitor_payload["daily"]
        assert [day["runs"] for day in days] == [0, 1, 1, 1, 0, 0, 0]
        assert days[3]["total_tokens"] == 50
        assert sum(day["active_users"] for day in days) == 3
        summary = payload["summary"]
        assert summary["members"] == {"total": 5, "active": 4}
        assert summary["active_teams"] == 1
        assert summary["active_users"] == {
            "value": 2,
            "previous_value": 1,
            "change_percent": 100.0,
        }
        assert summary["runs"] == {
            "value": 4,
            "previous_value": 1,
            "change_percent": 300.0,
        }
        assert summary["tokens"] == {
            "input": 140,
            "output": 75,
            "application_total": 280,
            "total": 280,
            "unreported_runs": 1,
            "previous_total": 50,
            "change_percent": 460.0,
        }
        assert summary["success_rate"] == {
            "value": 0.5,
            "previous_value": 1.0,
            "change_percent": -50.0,
        }
        assert summary["average_duration_ms"] == {
            "value": 12500.0,
            "previous_value": 10000.0,
            "change_percent": 25.0,
        }
        inventory = payload["inventory"]
        assert inventory["applications"] == {
            "total": 2,
            "agents": 1,
            "workflows": 1,
            "published": 0,
            "active": 2,
        }
        assert inventory["knowledge"] == {"bases": 1, "documents": 1, "chunks": 2}
        assert inventory["models"] == 1
        tools_inventory = inventory["tools"]
        # The workspace system catalog is materialized per workspace, so only the
        # composed shape and the isolation of the injected probe tool are asserted.
        assert tools_inventory["mcp"] == 0
        assert (
            tools_inventory["total"]
            == tools_inventory["builtin"]
            + tools_inventory["mcp"]
        )
        # Archived probes and internal runtime capabilities are outside the catalog.
        assert tools_inventory["active"] == tools_inventory["total"]
        assert tools_inventory["builtin"] >= 2
        governance_inventory = client.get(
            f"/api/v1/workspaces/{workspace_id}/inventory",
            headers=auth_headers(admin_token),
        )
        assert governance_inventory.status_code == 200, governance_inventory.text
        assert governance_inventory.json()["tools_total"] == tools_inventory["total"]
        catalog = client.get(
            f"/api/v1/workspaces/{workspace_id}/tools",
            headers=auth_headers(admin_token),
        )
        assert catalog.status_code == 200, catalog.text
        regular_tools = [
            item for item in catalog.json() if item["function_name"] != "generate_image"
        ]
        assert len(regular_tools) == tools_inventory["total"]

        for target_workspace_id, name, status, child_count in (
            (workspace_id, "Inventory active MCP", "active", 4),
            (workspace_id, "Inventory disabled MCP", "disabled", 4),
            (workspace_id, "Inventory archived MCP", "archived", 2),
            (other_workspace_id, "Inventory other MCP", "active", 3),
        ):
            asyncio.run(
                seed_inventory_mcp_source(
                    target_workspace_id, global_admin_id, name, status, child_count
                )
            )
        for expected_mcp, expected_active in ((2, 1), (3, 2)):
            if expected_mcp == 3:
                asyncio.run(
                    seed_inventory_mcp_source(
                        workspace_id, global_admin_id, "Inventory empty MCP", "active", 0
                    )
                )
            with_mcp = client.get(analytics_url, headers=auth_headers(admin_token))
            assert with_mcp.status_code == 200, with_mcp.text
            assert with_mcp.json()["inventory"]["tools"] == {
                **tools_inventory,
                "total": tools_inventory["total"] + expected_mcp,
                "mcp": expected_mcp,
                "active": tools_inventory["active"] + expected_active,
            }
            governance_with_mcp = client.get(
                f"/api/v1/workspaces/{workspace_id}/inventory",
                headers=auth_headers(admin_token),
            )
            assert governance_with_mcp.status_code == 200, governance_with_mcp.text
            assert (
                governance_with_mcp.json()["tools_total"]
                == tools_inventory["total"] + expected_mcp
            )
        mcp_catalog = client.get(
            f"/api/v1/workspaces/{workspace_id}/tools",
            headers=auth_headers(admin_token),
        )
        assert mcp_catalog.status_code == 200, mcp_catalog.text
        assert sum(item["kind"] == "mcp" for item in mcp_catalog.json()) == 8

        assert payload["tool_usage"] == {
            "calls": {
                "value": 4,
                "previous_value": 1,
                "change_percent": 300.0,
            },
            "failed": 2,
            "success_rate": {
                "value": 0.5,
                "previous_value": 1.0,
                "change_percent": -50.0,
            },
            "approval_required": 1,
            "top_tools": [
                {
                    "tool_id": "analytics-tool",
                    "name": "Current time",
                    "kind": "builtin",
                    "calls": 4,
                    "failed": 2,
                    "success_rate": 0.5,
                }
            ],
        }
        trend_by_date = {item["date"]: item for item in payload["trends"]}
        assert len(trend_by_date) == 7
        assert trend_by_date["2026-08-06"] == {
            "date": "2026-08-06",
            "runs": 1,
            "input_tokens": 10,
            "output_tokens": 5,
            "application_tokens": 80,
            "total_tokens": 80,
        }
        assert trend_by_date["2026-08-03"] == {
            "date": "2026-08-03",
            "runs": 1,
            "input_tokens": 0,
            "output_tokens": 0,
            "application_tokens": 0,
            "total_tokens": 0,
        }
        assert len(payload["hourly_runs"]) == 24
        assert [item["hour"] for item in payload["hourly_runs"]] == list(range(24))
        hourly_by_hour = {item["hour"]: item["runs"] for item in payload["hourly_runs"]}
        assert hourly_by_hour[8] == 3
        assert hourly_by_hour[7] == 1
        assert sum(hourly_by_hour.values()) == 4
        assert {
            item["key"]: item["count"]
            for item in payload["distributions"]["run_types"]
        } == {"agent": 3, "workflow": 1}
        assert {
            item["key"]: item["count"]
            for item in payload["distributions"]["access_sources"]
        } == {"console": 2, "public": 1, "api": 1}
        assert {
            item["key"]: item["count"]
            for item in payload["distributions"]["statuses"]
        } == {"succeeded": 2, "failed": 1, "cancelled": 1}
        assert payload["rankings"]["users"][0] == {
            "user_id": global_admin_id,
            "name": "NexaFlow Admin",
            "run_count": 1,
            "total_tokens": 150,
        }
        assert len(payload["member_trends"]) == 2
        assert payload["member_trends"][0]["user_id"] == global_admin_id
        assert payload["member_trends"][0]["total_runs"] == 1
        assert payload["member_trends"][0]["total_tokens"] == 150
        assert len(payload["member_trends"][0]["daily"]) == len(payload["trends"])
        assert payload["member_trends"][1]["user_id"] == team_admin_id
        assert payload["member_trends"][1]["total_runs"] == 1
        assert payload["member_trends"][1]["total_tokens"] == 0
        assert len(payload["member_trends"][1]["daily"]) == len(payload["trends"])
        assert payload["rankings"]["applications"][0]["name"] == "Support Agent"
        assert payload["rankings"]["applications"][0]["total_tokens"] == 200
        assert payload["rankings"]["applications"][1]["total_tokens"] == 80
        assert payload["rankings"]["anonymous"] == {
            "run_count": 2,
            "total_tokens": 130,
        }
        assert payload["rankings"]["teams"] == [
            {
                "team_id": active_team_id,
                "name": "Analytics Team",
                "peak_daily_runs": 1,
                "run_count": 1,
            }
        ]
        assert payload["frequent_questions"] == [
            {
                "question": "How do I deploy?",
                "count": 3,
                "latest_at": "2026-08-04T08:00:00+08:00",
            }
        ]
        assert payload["metadata"] == {
            "workspace_id": workspace_id,
            "timezone": "Asia/Shanghai",
            "from_date": "2026-08-01",
            "to_date": "2026-08-08",
            "previous_from_date": "2026-07-25",
            "previous_to_date": "2026-08-01",
            "end_exclusive": True,
            "generated_at": payload["metadata"]["generated_at"],
        }
        details = asyncio.run(get_analytics_audit_details(workspace_id))
        assert details == {
            "from_date": "2026-08-01",
            "to_date": "2026-08-08",
            "timezone": "Asia/Shanghai",
            "interval_days": 7,
        }
        assert "How do I deploy?" not in str(details)

        invalid_range = client.get(
            f"/api/v1/workspaces/{workspace_id}/analytics"
            "?from=2026-08-08&to=2026-08-08",
            headers=auth_headers(admin_token),
        )
        assert invalid_range.status_code == 422, invalid_range.text


def exercise_member_resource_permissions() -> None:
    with test_client() as client:
        admin_token, workspace_id = activate_admin(client)
        headers = auth_headers(admin_token)
        admin_id = client.get("/api/v1/auth/me", headers=headers).json()["user"]["id"]
        member_id, member_token = create_active_user(client, admin_token, "permissions-member")
        other_id, other_token = create_active_user(client, admin_token, "permissions-admin")
        for user_id, role in ((member_id, "member"), (other_id, "admin")):
            added = client.post(
                members_url(workspace_id), headers=headers,
                json={"user_id": user_id, "role": role},
            )
            assert added.status_code == 201, added.text
        other_workspace = client.post(
            "/api/v1/workspaces", headers=headers,
            json={"name": "Other", "admin_user_id": other_id},
        ).json()["workspace"]["id"]
        foreign = client.post(
            knowledge_url(other_workspace), headers=headers, json={"name": "Foreign"}
        ).json()["id"]
        shared = client.post(
            knowledge_url(workspace_id), headers=auth_headers(other_token), json={"name": "Shared"}
        ).json()["id"]
        shared_access = client.put(
            knowledge_url(workspace_id, f"/{shared}/permissions/{member_id}"),
            headers=auth_headers(other_token), json={"permission": "view"},
        )
        assert shared_access.status_code == 200, shared_access.text
        model_id = asyncio.run(seed_member_model(workspace_id, admin_id))
        endpoint = members_url(workspace_id, f"/{member_id}/resource-permissions/query")
        for kind, path, fields, permission in (
            ("agent", f"/api/v1/workspaces/{workspace_id}/agents", {"model_id": model_id}, "view"),
            ("knowledge_base", knowledge_url(workspace_id), {}, "edit"),
        ):
            owned = client.post(
                path, headers=headers, json={"name": "Owned", **fields}
            ).json()["id"]
            granted = client.put(
                f"{path}/{owned}/permissions/{member_id}", headers=headers,
                json={"permission": permission},
            )
            assert granted.status_code == 200, granted.text
            query = {"resource_type": kind, "resource_ids": [owned, foreign, shared, "deleted"]}
            result = client.post(endpoint, headers=headers, json=query)
            assert result.status_code == 200, result.text
            assert result.json() == {owned: permission}
            ungranted = client.post(
                members_url(workspace_id, f"/{other_id}/resource-permissions/query"),
                headers=headers, json=query,
            )
            assert ungranted.json() == {owned: None}
            denied = client.post(endpoint, headers=auth_headers(member_token), json=query)
            assert denied.status_code == 403, denied.text
        missing = client.post(
            members_url(workspace_id, "/missing/resource-permissions/query"),
            headers=headers, json={"resource_type": "agent", "resource_ids": ["a"]},
        )
        assert missing.status_code == 404 and missing.json()["detail"] == "Workspace member not found."
        for kind, ids in (("tool", ["a"]), ("agent", []), ("agent", ["a"] * 201)):
            invalid = client.post(
                endpoint, headers=headers, json={"resource_type": kind, "resource_ids": ids}
            )
            assert invalid.status_code == 422, invalid.text


def main() -> None:
    exercise_member_resource_permissions()
    exercise_workspace_analytics()
    with test_client() as client:
        admin_token, default_workspace_id = activate_admin(client)
        exercise_announcements(client, admin_token, default_workspace_id)

        workspaces = client.get("/api/v1/workspaces", headers=auth_headers(admin_token))
        assert workspaces.status_code == 200, workspaces.text
        assert [item["name"] for item in workspaces.json()] == ["Test Workspace"]

        default_workspace = client.get(
            f"/api/v1/workspaces/{default_workspace_id}",
            headers=auth_headers(admin_token),
        )
        assert default_workspace.status_code == 200, default_workspace.text
        assert default_workspace.json()["is_default"] is False

        missing_admin = client.post(
            "/api/v1/workspaces",
            headers=auth_headers(admin_token),
            json={
                "name": "Missing Admin Workspace",
                "admin_user_id": "missing-user",
            },
        )
        assert missing_admin.status_code == 404, missing_admin.text

        inactive_admin_id, _ = create_active_user(
            client,
            admin_token,
            "inactive-admin",
        )
        disabled_admin = client.patch(
            f"/api/v1/admin/users/{inactive_admin_id}",
            headers=auth_headers(admin_token),
            json={"is_active": False},
        )
        assert disabled_admin.status_code == 200, disabled_admin.text
        inactive_admin = client.post(
            "/api/v1/workspaces",
            headers=auth_headers(admin_token),
            json={
                "name": "Inactive Admin Workspace",
                "admin_user_id": inactive_admin_id,
            },
        )
        assert inactive_admin.status_code == 400, inactive_admin.text

        research_admin_id, research_token = create_active_user(
            client,
            admin_token,
            "research-admin",
        )
        users_before = client.get(
            "/api/v1/admin/users",
            headers=auth_headers(admin_token),
        ).json()

        created = client.post(
            "/api/v1/workspaces",
            headers=auth_headers(admin_token),
            json={
                "name": "Research Workspace",
                "description": "研究工作空间",
                "admin_user_id": research_admin_id,
            },
        )
        assert created.status_code == 201, created.text
        payload = created.json()
        research_workspace_id = payload["workspace"]["id"]
        assert payload["admin_user"]["id"] == research_admin_id
        assert payload["workspace"]["description"] == "研究工作空间"
        users_after = client.get(
            "/api/v1/admin/users",
            headers=auth_headers(admin_token),
        ).json()
        assert [user["id"] for user in users_after] == [
            user["id"] for user in users_before
        ]

        denied_default = client.get(
            f"/api/v1/workspaces/{default_workspace_id}",
            headers=auth_headers(research_token),
        )
        assert denied_default.status_code == 404, denied_default.text

        research_workspace = client.get(
            f"/api/v1/workspaces/{research_workspace_id}",
            headers=auth_headers(research_token),
        )
        assert research_workspace.status_code == 200, research_workspace.text
        assert research_workspace.json()["description"] == "研究工作空间"

        members_super = client.get(
            members_url(research_workspace_id),
            headers=auth_headers(admin_token),
        )
        assert members_super.status_code == 200, members_super.text

        members = client.get(
            members_url(research_workspace_id),
            headers=auth_headers(research_token),
        )
        assert members.status_code == 200, members.text
        assert [(item["user"]["username"], item["role"]) for item in members.json()] == [
            ("research-admin", "admin")
        ]
        assert members.json()[0]["user"]["id"] == research_admin_id

        global_users_denied = client.get("/api/v1/admin/users", headers=auth_headers(research_token))
        assert global_users_denied.status_code == 403, global_users_denied.text

        created_workspace_user = client.post(
            members_url(research_workspace_id, "/users"),
            headers=auth_headers(research_token),
            json={
                "username": "research-member",
                "email": "research-member@example.com",
                "name": "Research Member",
            },
        )
        assert created_workspace_user.status_code == 201, created_workspace_user.text
        workspace_user_payload = created_workspace_user.json()
        assert workspace_user_payload["user"]["is_global_admin"] is False
        user_workspace = workspace_user_payload["user"]["workspaces"][0]
        assert user_workspace["id"] == research_workspace_id
        assert user_workspace["name"] == "Research Workspace"
        assert user_workspace["is_default"] is False
        assert user_workspace["role"] == "member"

        # Knowledge bases and applications are user-scoped: only the owner and
        # explicitly granted users see them, not other members or admins.
        research_member_token = activate_user(
            client,
            "research-member",
            workspace_user_payload["initial_password"],
            RESEARCH_PASSWORD,
        )
        member_model_id = asyncio.run(
            seed_member_model(
                research_workspace_id,
                workspace_user_payload["user"]["id"],
            )
        )
        member_knowledge = client.post(
            knowledge_url(research_workspace_id),
            headers=auth_headers(research_member_token),
            json={"name": "成员私有知识库", "description": ""},
        )
        assert member_knowledge.status_code == 201, member_knowledge.text
        member_agent = client.post(
            f"/api/v1/workspaces/{research_workspace_id}/agents",
            headers=auth_headers(research_member_token),
            json={
                "name": "成员私有应用",
                "app_type": "agent",
                "model_id": member_model_id,
            },
        )
        assert member_agent.status_code == 201, member_agent.text
        admin_knowledge = client.post(
            knowledge_url(research_workspace_id),
            headers=auth_headers(research_token),
            json={"name": "管理员私有知识库", "description": ""},
        )
        assert admin_knowledge.status_code == 201, admin_knowledge.text

        super_admin_id = client.get(
            "/api/v1/auth/me",
            headers=auth_headers(admin_token),
        ).json()["user"]["id"]
        super_joined = client.post(
            members_url(research_workspace_id),
            headers=auth_headers(research_token),
            json={"user_id": super_admin_id, "role": "member"},
        )
        assert super_joined.status_code == 201, super_joined.text

        # A platform admin keeps workspace-admin authority even with a member row.
        super_governance = client.get(
            f"/api/v1/workspaces/{research_workspace_id}/governance",
            headers=auth_headers(admin_token),
        )
        assert super_governance.status_code == 200, super_governance.text

        member_knowledge_list = client.get(
            knowledge_url(research_workspace_id),
            headers=auth_headers(research_member_token),
        )
        assert member_knowledge_list.status_code == 200, member_knowledge_list.text
        assert {item["name"] for item in member_knowledge_list.json()} == {
            "成员私有知识库"
        }

        super_knowledge_list = client.get(
            knowledge_url(research_workspace_id),
            headers=auth_headers(admin_token),
        )
        assert super_knowledge_list.status_code == 200, super_knowledge_list.text
        assert super_knowledge_list.json() == []
        super_knowledge_detail = client.get(
            knowledge_url(
                research_workspace_id,
                f"/{member_knowledge.json()['id']}",
            ),
            headers=auth_headers(admin_token),
        )
        assert super_knowledge_detail.status_code == 403, super_knowledge_detail.text

        super_agent_list = client.get(
            f"/api/v1/workspaces/{research_workspace_id}/agents",
            headers=auth_headers(admin_token),
        )
        assert super_agent_list.status_code == 200, super_agent_list.text
        assert super_agent_list.json() == []
        super_agent_detail = client.get(
            f"/api/v1/workspaces/{research_workspace_id}/agents/"
            f"{member_agent.json()['id']}",
            headers=auth_headers(admin_token),
        )
        assert super_agent_detail.status_code == 403, super_agent_detail.text

        # An explicit grant is the only sharing path.
        shared = client.put(
            knowledge_url(
                research_workspace_id,
                f"/{member_knowledge.json()['id']}/permissions/"
                f"{super_admin_id}",
            ),
            headers=auth_headers(research_member_token),
            json={"permission": "view"},
        )
        assert shared.status_code == 200, shared.text
        shared_list = client.get(
            knowledge_url(research_workspace_id),
            headers=auth_headers(admin_token),
        )
        assert shared_list.status_code == 200, shared_list.text
        assert [
            (item["name"], item["permission"]) for item in shared_list.json()
        ] == [("成员私有知识库", "view")]

        # Drop the membership again so the member-management assertions below
        # keep their original "system admin is not a member" precondition.
        super_left = client.delete(
            members_url(research_workspace_id, f"/{super_admin_id}"),
            headers=auth_headers(research_token),
        )
        assert super_left.status_code == 204, super_left.text

        # Inactive workspace admins must not satisfy the last-admin check.
        inactive_admin_res = client.post(
            "/api/v1/admin/users",
            headers=auth_headers(admin_token),
            json={
                "username": "inactive-ws-admin",
                "email": "inactive-ws-admin@example.com",
                "name": "Inactive WS Admin",
            },
        )
        assert inactive_admin_res.status_code == 201, inactive_admin_res.text
        inactive_admin_id = inactive_admin_res.json()["user"]["id"]
        added_inactive_admin = client.post(
            members_url(research_workspace_id),
            headers=auth_headers(admin_token),
            json={"user_id": inactive_admin_id, "role": "admin"},
        )
        assert added_inactive_admin.status_code == 201, added_inactive_admin.text
        assert (
            client.patch(
                f"/api/v1/admin/users/{inactive_admin_id}",
                headers=auth_headers(admin_token),
                json={"is_active": False},
            ).status_code
            == 200
        )
        demote_only_active_admin = client.patch(
            members_url(research_workspace_id, f"/{research_admin_id}"),
            headers=auth_headers(admin_token),
            json={"role": "member"},
        )
        assert demote_only_active_admin.status_code == 400, demote_only_active_admin.text
        removed_inactive_admin = client.delete(
            members_url(research_workspace_id, f"/{inactive_admin_id}"),
            headers=auth_headers(admin_token),
        )
        assert removed_inactive_admin.status_code == 204, removed_inactive_admin.text

        disable_last_admin = client.patch(
            f"/api/v1/admin/users/{research_admin_id}",
            headers=auth_headers(admin_token),
            json={"is_active": False},
        )
        assert disable_last_admin.status_code == 400, disable_last_admin.text

        delete_last_admin_user = client.delete(
            f"/api/v1/admin/users/{research_admin_id}",
            headers=auth_headers(admin_token),
        )
        assert delete_last_admin_user.status_code == 400, delete_last_admin_user.text

        created_member_user = client.post(
            "/api/v1/admin/users",
            headers=auth_headers(admin_token),
            json={
                "username": "workspace-member",
                "email": "workspace-member@example.com",
                "name": "Workspace Member",
            },
        )
        assert created_member_user.status_code == 201, created_member_user.text
        member_user_id = created_member_user.json()["user"]["id"]

        invalid_owner_role = client.post(
            members_url(research_workspace_id),
            headers=auth_headers(research_token),
            json={"user_id": member_user_id, "role": "owner"},
        )
        assert invalid_owner_role.status_code == 422, invalid_owner_role.text

        add_admin_denied = client.post(
            members_url(research_workspace_id),
            headers=auth_headers(research_token),
            json={"user_id": member_user_id, "role": "admin"},
        )
        assert add_admin_denied.status_code == 403, add_admin_denied.text

        added_member = client.post(
            members_url(research_workspace_id),
            headers=auth_headers(research_token),
            json={"user_id": member_user_id, "role": "member"},
        )
        assert added_member.status_code == 201, added_member.text
        assert added_member.json()["role"] == "member"

        duplicate_member = client.post(
            members_url(research_workspace_id),
            headers=auth_headers(research_token),
            json={"user_id": member_user_id, "role": "member"},
        )
        assert duplicate_member.status_code == 409, duplicate_member.text

        promoted_member = client.patch(
            members_url(research_workspace_id, f"/{member_user_id}"),
            headers=auth_headers(admin_token),
            json={"role": "admin"},
        )
        assert promoted_member.status_code == 200, promoted_member.text
        assert promoted_member.json()["role"] == "admin"

        demote_admin_denied = client.patch(
            members_url(research_workspace_id, f"/{member_user_id}"),
            headers=auth_headers(research_token),
            json={"role": "member"},
        )
        assert demote_admin_denied.status_code == 403, demote_admin_denied.text

        updated_member = client.patch(
            members_url(research_workspace_id, f"/{member_user_id}"),
            headers=auth_headers(admin_token),
            json={"role": "member"},
        )
        assert updated_member.status_code == 200, updated_member.text
        assert updated_member.json()["role"] == "member"

        demote_last_admin = client.patch(
            members_url(research_workspace_id, f"/{research_admin_id}"),
            headers=auth_headers(admin_token),
            json={"role": "member"},
        )
        assert demote_last_admin.status_code == 400, demote_last_admin.text

        removed_member = client.delete(
            members_url(research_workspace_id, f"/{member_user_id}"),
            headers=auth_headers(research_token),
        )
        assert removed_member.status_code == 204, removed_member.text

        remove_last_admin = client.delete(
            members_url(research_workspace_id, f"/{research_admin_id}"),
            headers=auth_headers(admin_token),
        )
        assert remove_last_admin.status_code == 400, remove_last_admin.text

        workspace_admin_update_denied = client.patch(
            f"/api/v1/workspaces/{research_workspace_id}",
            headers=auth_headers(research_token),
            json={"name": "Research Lab", "description": "研究实验室"},
        )
        assert workspace_admin_update_denied.status_code == 403, workspace_admin_update_denied.text

        updated = client.patch(
            f"/api/v1/workspaces/{research_workspace_id}",
            headers=auth_headers(admin_token),
            json={"name": "Research Lab", "description": "研究实验室"},
        )
        assert updated.status_code == 200, updated.text
        assert updated.json()["description"] == "研究实验室"

        archived = client.patch(
            f"/api/v1/workspaces/{research_workspace_id}",
            headers=auth_headers(admin_token),
            json={"status": "archived"},
        )
        assert archived.status_code == 200, archived.text
        assert archived.json()["status"] == "archived"

        restored = client.patch(
            f"/api/v1/workspaces/{research_workspace_id}",
            headers=auth_headers(admin_token),
            json={"status": "active"},
        )
        assert restored.status_code == 200, restored.text
        assert restored.json()["status"] == "active"

        workspace_audit_super = client.get(
            f"/api/v1/workspaces/{research_workspace_id}/audit-logs",
            headers=auth_headers(admin_token),
        )
        assert workspace_audit_super.status_code == 200, workspace_audit_super.text

        workspace_audit = client.get(
            f"/api/v1/workspaces/{research_workspace_id}/audit-logs",
            headers=auth_headers(research_token),
        )
        assert workspace_audit.status_code == 200, workspace_audit.text
        workspace_audit_logs = workspace_audit.json()
        assert int(workspace_audit.headers["x-total-count"]) == len(workspace_audit_logs)
        assert workspace_audit_logs
        assert all(
            item["workspace_id"] == research_workspace_id
            for item in workspace_audit_logs
        )

        delete_initial = client.delete(
            f"/api/v1/workspaces/{default_workspace_id}",
            headers=auth_headers(admin_token),
        )
        assert delete_initial.status_code == 204, delete_initial.text

        deleted = client.delete(
            f"/api/v1/workspaces/{research_workspace_id}",
            headers=auth_headers(admin_token),
        )
        assert deleted.status_code == 204, deleted.text

        missing = client.get(
            f"/api/v1/workspaces/{research_workspace_id}",
            headers=auth_headers(admin_token),
        )
        assert missing.status_code == 404, missing.text

        # Regression: removing a member must clean up their resource grants
        # (previously hit a foreign-key violation and returned 500).
        cascade_workspace = client.post(
            "/api/v1/workspaces",
            headers=auth_headers(admin_token),
            json={"name": "Cascade Workspace", "admin_user_id": research_admin_id},
        )
        assert cascade_workspace.status_code == 201, cascade_workspace.text
        cascade_workspace_id = cascade_workspace.json()["workspace"]["id"]

        cascade_kb = client.post(
            knowledge_url(cascade_workspace_id),
            headers=auth_headers(research_token),
            json={"name": "Cascade KB"},
        )
        assert cascade_kb.status_code == 201, cascade_kb.text
        cascade_kb_id = cascade_kb.json()["id"]

        cascade_member_id, _ = create_active_user(
            client,
            admin_token,
            "cascade-member",
        )
        added_grant_member = client.post(
            members_url(cascade_workspace_id),
            headers=auth_headers(research_token),
            json={"user_id": cascade_member_id, "role": "member"},
        )
        assert added_grant_member.status_code == 201, added_grant_member.text

        granted = client.put(
            knowledge_url(
                cascade_workspace_id,
                f"/{cascade_kb_id}/permissions/{cascade_member_id}",
            ),
            headers=auth_headers(research_token),
            json={"permission": "view"},
        )
        assert granted.status_code == 200, granted.text

        removed_grant_member = client.delete(
            members_url(cascade_workspace_id, f"/{cascade_member_id}"),
            headers=auth_headers(research_token),
        )
        assert removed_grant_member.status_code == 204, removed_grant_member.text

        permissions = client.get(
            knowledge_url(cascade_workspace_id, f"/{cascade_kb_id}/permissions"),
            headers=auth_headers(research_token),
        )
        assert permissions.status_code == 200, permissions.text
        assert permissions.json() == []

        model_id, agent_id, agent_run_id, mcp_server_id, task_id = asyncio.run(
            seed_workspace_dependencies(
                cascade_workspace_id,
                cascade_kb_id,
                research_admin_id,
            )
        )

        # A queued/running knowledge task must stop the delete before any
        # database or external-storage state is removed.
        task_blocked_delete = client.delete(
            f"/api/v1/workspaces/{cascade_workspace_id}",
            headers=auth_headers(admin_token),
        )
        assert task_blocked_delete.status_code == 409, task_blocked_delete.text
        cascade_still_exists = client.get(
            f"/api/v1/workspaces/{cascade_workspace_id}",
            headers=auth_headers(admin_token),
        )
        assert cascade_still_exists.status_code == 200, cascade_still_exists.text
        asyncio.run(fail_knowledge_task(task_id))

        storage = knowledge_object_storage(settings())
        retry_object_key = f"{cascade_workspace_id}/{cascade_kb_id}/retry.txt"
        storage.put_bytes(retry_object_key, b"retry cleanup")
        retry_object_path = storage.path(retry_object_key)

        def fail_storage_cleanup(path) -> None:
            raise OSError("storage unavailable")

        original_rmtree = object_storage_module.shutil.rmtree
        object_storage_module.shutil.rmtree = fail_storage_cleanup
        try:
            # Regression: every workspace-owned graph is removed under real
            # FK enforcement, while external cleanup failure remains retryable.
            cascade_delete = client.delete(
                f"/api/v1/workspaces/{cascade_workspace_id}",
                headers=auth_headers(admin_token),
            )
        finally:
            object_storage_module.shutil.rmtree = original_rmtree
        assert cascade_delete.status_code == 204, cascade_delete.text
        cleanup = asyncio.run(get_storage_cleanup(cascade_kb_id))
        assert cleanup.attempts == 1
        assert cleanup.last_error == "OSError: storage unavailable"
        assert retry_object_path.is_file()

        async def retry_when_due():
            from unittest.mock import patch

            due_at = cleanup.next_attempt_at.replace(
                tzinfo=cleanup.next_attempt_at.tzinfo or UTC
            )
            with patch.object(knowledge_cleanup, "utc_now", return_value=due_at):
                await knowledge_cleanup.run_knowledge_storage_cleanup(cleanup.id, settings())

        asyncio.run(retry_when_due())
        asyncio.run(assert_storage_cleanup_finished(cleanup.id))
        assert not retry_object_path.exists()

        cascade_missing = client.get(
            f"/api/v1/workspaces/{cascade_workspace_id}",
            headers=auth_headers(admin_token),
        )
        assert cascade_missing.status_code == 404, cascade_missing.text

        cascade_kb_missing = client.get(
            knowledge_url(cascade_workspace_id, f"/{cascade_kb_id}"),
            headers=auth_headers(research_token),
        )
        assert cascade_kb_missing.status_code == 404, cascade_kb_missing.text

        asyncio.run(
            assert_workspace_cascade_deleted(
                cascade_workspace_id,
                cascade_kb_id,
                model_id,
                agent_id,
                agent_run_id,
                mcp_server_id,
            )
        )

        audit_logs = client.get("/api/v1/admin/audit-logs", headers=auth_headers(admin_token))
        assert audit_logs.status_code == 200, audit_logs.text
        logs = audit_logs.json()
        actions = [item["action"] for item in logs]
        assert "workspace.archive" in actions
        assert "workspace.delete" in actions
        assert "workspace.member.add" in actions
        assert "workspace.member.update" in actions
        assert "workspace.member.remove" in actions
        assert all(
            item["workspace_id"] == research_workspace_id
            for item in logs
            if item["resource_type"] == "workspace"
            and item["resource_id"] == research_workspace_id
        )


if __name__ == "__main__":
    main()
