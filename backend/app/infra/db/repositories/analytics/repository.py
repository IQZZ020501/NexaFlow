from collections.abc import AsyncIterator
from dataclasses import replace
from datetime import datetime

from sqlalchemy import Date, and_, case, extract, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.domain.agents.models import (
    AGENT_RUN_CANCELLED_STATUS,
    AGENT_RUN_FAILED_STATUS,
    AGENT_RUN_SUCCEEDED_STATUS,
)
from app.domain.agents.models import Agent as AgentOrm
from app.domain.agents.models import AgentRun as AgentRunOrm
from app.domain.agents.models import AgentRunSnapshot as AgentRunSnapshotOrm
from app.domain.agents.models import AgentRunState as AgentRunStateOrm
from app.domain.knowledge.models import KnowledgeBase as KnowledgeBaseOrm
from app.domain.knowledge.models import KnowledgeDocument as KnowledgeDocumentOrm
from app.domain.knowledge.models import (
    KnowledgeDocumentChunk as KnowledgeDocumentChunkOrm,
)
from app.domain.models.registered import RegisteredModel as RegisteredModelOrm
from app.domain.platform.models import Team as TeamOrm
from app.domain.platform.models import TeamMembership as TeamMembershipOrm
from app.domain.platform.models import User as UserOrm
from app.domain.platform.models import WorkspaceMembership as WorkspaceMembershipOrm
from app.domain.tools.models import Tool as ToolOrm
from app.domain.tools.models import ToolInvocation as ToolInvocationOrm
from app.domain.tools.models import ToolVersion as ToolVersionOrm
from app.domain.tools.runtime import (
    TOOL_INVOCATION_FAILED,
    TOOL_INVOCATION_SUCCEEDED,
    TOOL_INVOCATION_UNCERTAIN,
)
from app.domain.workflows.models import WorkflowRunDetail as WorkflowRunDetailOrm
from app.entities.analytics import (
    WorkspaceAnalyticsApplicationUsage,
    WorkspaceAnalyticsCounts,
    WorkspaceAnalyticsInventory,
    WorkspaceAnalyticsInventoryApplications,
    WorkspaceAnalyticsInventoryKnowledge,
    WorkspaceAnalyticsInventoryTools,
    WorkspaceAnalyticsMemberDay,
    WorkspaceAnalyticsPeriodUsage,
    WorkspaceAnalyticsQuestionGroup,
    WorkspaceAnalyticsRunBreakdown,
    WorkspaceAnalyticsTeamUsage,
    WorkspaceAnalyticsTimeBucket,
    WorkspaceAnalyticsToolCallSummary,
    WorkspaceAnalyticsToolUsage,
)
from app.entities.knowledge import (
    DOCUMENT_DELETED_STATUS,
    DOCUMENT_STAGED_META_KEY,
)
from app.infra.db.repositories.analytics.expressions import (
    elapsed_milliseconds,
    local_timestamp,
    usage_count,
)
from app.infra.db.repositories.tools.inventory import (
    tool_catalog_conditions,
    tool_inventory_resources,
)


async def get_workspace_analytics_counts(
    db: AsyncSession,
    workspace_id: str,
) -> WorkspaceAnalyticsCounts:
    row = (
        await db.execute(
            select(
                func.count().label("total"),
                func.sum(
                    case((UserOrm.is_active.is_(True), 1), else_=0)
                ).label("active"),
                select(func.count())
                .select_from(TeamOrm)
                .where(
                    TeamOrm.workspace_id == workspace_id,
                    TeamOrm.status == "active",
                )
                .scalar_subquery()
                .label("active_teams"),
            )
            .select_from(WorkspaceMembershipOrm)
            .join(UserOrm, UserOrm.id == WorkspaceMembershipOrm.user_id)
            .where(WorkspaceMembershipOrm.workspace_id == workspace_id)
        )
    ).one()
    return WorkspaceAnalyticsCounts(
        members_total=int(row.total or 0),
        members_active=int(row.active or 0),
        active_teams=int(row.active_teams or 0),
    )


# Agent display statuses normalize legacy queue names. Terminal values are
# stored identically on both runtimes.
_TERMINAL_STATUSES = (
    AGENT_RUN_SUCCEEDED_STATUS,
    AGENT_RUN_FAILED_STATUS,
    AGENT_RUN_CANCELLED_STATUS,
)
_MEMBER_SOURCES = ("console", "automation")


def _run_scope(workspace_id: str, start_at: datetime, end_at: datetime):
    return (
        AgentRunOrm.workspace_id == workspace_id,
        AgentRunOrm.depth == 0,
        AgentRunOrm.created_at >= start_at,
        AgentRunOrm.created_at < end_at,
    )


def _run_usage(db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime):
    usage = AgentRunStateOrm.model_usage
    workflow_usage = WorkflowRunDetailOrm.token_usage
    return (
        select(
            AgentRunOrm.id,
            AgentRunOrm.agent_id,
            AgentOrm.name.label("application_name"),
            AgentOrm.app_type,
            AgentRunOrm.requested_by_user_id.label("user_id"),
            AgentRunOrm.access_source,
            AgentRunStateOrm.status,
            AgentRunOrm.created_at,
            AgentRunStateOrm.started_at,
            AgentRunStateOrm.finished_at,
            usage_count(db, usage, "input_tokens").label("input_tokens"),
            usage_count(db, usage, "output_tokens").label("output_tokens"),
            case(
                (workflow_usage < 0, 0),
                else_=func.coalesce(workflow_usage, usage_count(db, usage, "total_tokens")),
            ).label("total_tokens"),
            (
                usage_count(db, usage, "model_calls")
                > usage_count(db, usage, "reported_model_calls")
            ).label("unreported"),
        )
        .select_from(AgentRunOrm)
        .join(
            AgentOrm,
            and_(
                AgentOrm.workspace_id == AgentRunOrm.workspace_id,
                AgentOrm.id == AgentRunOrm.agent_id,
            ),
        )
        .join(
            AgentRunStateOrm,
            and_(
                AgentRunStateOrm.workspace_id == AgentRunOrm.workspace_id,
                AgentRunStateOrm.run_id == AgentRunOrm.id,
            ),
        )
        .outerjoin(
            WorkflowRunDetailOrm,
            and_(
                WorkflowRunDetailOrm.workspace_id == AgentRunOrm.workspace_id,
                WorkflowRunDetailOrm.run_id == AgentRunOrm.id,
            ),
        )
        .where(*_run_scope(workspace_id, start_at, end_at))
        .subquery()
    )


def _member_run(run):
    return and_(run.access_source.in_(_MEMBER_SOURCES), run.user_id != "")


def _sum(quantity, label):
    return func.coalesce(func.sum(quantity), 0).label(label)


async def get_workspace_analytics_period(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> WorkspaceAnalyticsPeriodUsage:
    usage = _run_usage(db, workspace_id, start_at, end_at)
    run = usage.c
    duration = elapsed_milliseconds(db, run.started_at, run.finished_at)
    terminal = run.status.in_(_TERMINAL_STATUSES)
    row = (
        await db.execute(
            select(
                func.count(func.distinct(run.user_id))
                .filter(_member_run(run))
                .label("active_users"),
                func.count().label("runs"),
                _sum(run.input_tokens, "input_tokens"),
                _sum(run.output_tokens, "output_tokens"),
                _sum(run.total_tokens, "total_tokens"),
                func.count().filter(run.unreported).label("unreported_runs"),
                func.count().filter(run.status == AGENT_RUN_SUCCEEDED_STATUS).label("succeeded"),
                func.count().filter(terminal).label("terminal"),
                func.avg(duration)
                .filter(terminal, run.finished_at >= run.started_at)
                .label("average_duration_ms"),
            ).select_from(usage)
        )
    ).one()
    return WorkspaceAnalyticsPeriodUsage(
        active_users=row.active_users,
        runs=row.runs,
        input_tokens=int(row.input_tokens),
        output_tokens=int(row.output_tokens),
        total_tokens=int(row.total_tokens),
        unreported_runs=row.unreported_runs,
        succeeded=row.succeeded,
        terminal=row.terminal,
        average_duration_ms=(
            float(row.average_duration_ms) if row.average_duration_ms is not None else None
        ),
    )


async def list_workspace_analytics_time_buckets(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> list[WorkspaceAnalyticsTimeBucket]:
    usage = _run_usage(db, workspace_id, start_at, end_at)
    run = usage.c
    local = local_timestamp(db, run.created_at)
    day = func.date(local, type_=Date)
    hour = extract("hour", local)
    rows = await db.execute(
        select(
            day.label("day"),
            hour.label("hour"),
            func.count().label("runs"),
            _sum(run.input_tokens, "input_tokens"),
            _sum(run.output_tokens, "output_tokens"),
            _sum(run.total_tokens, "total_tokens"),
        )
        .select_from(usage)
        .group_by(day, hour)
    )
    return [
        WorkspaceAnalyticsTimeBucket(
            row.day, int(row.hour), row.runs, int(row.input_tokens),
            int(row.output_tokens), int(row.total_tokens),
        )
        for row in rows
    ]


async def list_workspace_analytics_member_days(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> list[WorkspaceAnalyticsMemberDay]:
    usage = _run_usage(db, workspace_id, start_at, end_at)
    run = usage.c
    day = func.date(local_timestamp(db, run.created_at), type_=Date)
    name = func.coalesce(func.nullif(UserOrm.name, ""), func.nullif(UserOrm.username, ""), run.user_id)
    rows = await db.execute(
        select(day, run.user_id, name, func.count(), func.sum(run.total_tokens))
        .select_from(usage)
        .outerjoin(UserOrm, UserOrm.id == run.user_id)
        .where(_member_run(run))
        .group_by(day, run.user_id, name)
        .order_by(func.min(run.created_at), run.user_id)
    )
    return [
        WorkspaceAnalyticsMemberDay(day, user_id, name, count, int(tokens))
        for day, user_id, name, count, tokens in rows
    ]


async def list_workspace_analytics_team_usage(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> list[WorkspaceAnalyticsTeamUsage]:
    usage = _run_usage(db, workspace_id, start_at, end_at)
    run = usage.c
    day = func.date(local_timestamp(db, run.created_at), type_=Date)
    daily = (
        select(
            TeamOrm.id.label("team_id"),
            TeamOrm.name,
            func.count().label("runs"),
            func.min(run.created_at).label("first_run"),
        )
        .select_from(usage)
        .join(
            TeamMembershipOrm,
            and_(
                TeamMembershipOrm.user_id == run.user_id,
                TeamMembershipOrm.workspace_id == workspace_id,
            ),
        )
        .join(
            TeamOrm,
            and_(
                TeamOrm.workspace_id == TeamMembershipOrm.workspace_id,
                TeamOrm.id == TeamMembershipOrm.team_id,
            ),
        )
        .where(_member_run(run), TeamOrm.status == "active")
        .group_by(day, TeamOrm.id, TeamOrm.name)
        .subquery()
    )
    rows = await db.execute(
        select(daily.c.team_id, daily.c.name, func.sum(daily.c.runs), func.max(daily.c.runs))
        .group_by(daily.c.team_id, daily.c.name)
        .order_by(func.min(daily.c.first_run), daily.c.team_id)
    )
    return [
        WorkspaceAnalyticsTeamUsage(team_id, name, int(runs), peak)
        for team_id, name, runs, peak in rows
    ]


async def list_workspace_analytics_application_usage(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> list[WorkspaceAnalyticsApplicationUsage]:
    usage = _run_usage(db, workspace_id, start_at, end_at)
    run = usage.c
    rows = await db.execute(
        select(
            run.agent_id,
            run.application_name,
            run.app_type,
            func.count().label("runs"),
            _sum(run.total_tokens, "total_tokens"),
            func.count().filter(run.status == AGENT_RUN_SUCCEEDED_STATUS).label("succeeded"),
            func.count().filter(run.status.in_(_TERMINAL_STATUSES)).label("terminal"),
        )
        .group_by(run.agent_id, run.application_name, run.app_type)
        .order_by(func.min(run.created_at), run.agent_id)
    )
    return [
        WorkspaceAnalyticsApplicationUsage(
            row.agent_id, row.application_name, row.app_type, row.runs,
            int(row.total_tokens), row.succeeded, row.terminal,
        )
        for row in rows
    ]


async def list_workspace_analytics_run_breakdown(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> list[WorkspaceAnalyticsRunBreakdown]:
    usage = _run_usage(db, workspace_id, start_at, end_at)
    run = usage.c
    rows = await db.execute(
        select(run.app_type, run.access_source, run.status, func.count(), func.sum(run.total_tokens))
        .group_by(run.app_type, run.access_source, run.status)
    )
    return [
        WorkspaceAnalyticsRunBreakdown(kind, source, status, count, int(tokens))
        for kind, source, status, count, tokens in rows
    ]


async def stream_workspace_analytics_question_groups(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> AsyncIterator[WorkspaceAnalyticsQuestionGroup]:
    # Keep only one row per exact goal. The domain merges spelling variants
    # using Unicode casefold, which differs from SQL lower on PostgreSQL 17.
    goal = AgentRunOrm.goal
    created_at = AgentRunOrm.created_at
    run_id = AgentRunOrm.id
    ranked = (
        select(
            goal,
            created_at,
            run_id,
            func.count().over(partition_by=goal).label("count"),
            func.row_number()
            .over(partition_by=goal, order_by=(created_at.desc(), run_id.desc()))
            .label("rank"),
        )
        .select_from(AgentRunOrm)
        .join(
            AgentRunStateOrm,
            and_(
                AgentRunStateOrm.workspace_id == AgentRunOrm.workspace_id,
                AgentRunStateOrm.run_id == AgentRunOrm.id,
            ),
        )
        .join(
            AgentOrm,
            and_(AgentOrm.id == AgentRunOrm.agent_id, AgentOrm.workspace_id == workspace_id),
        )
        .join(AgentRunSnapshotOrm, AgentRunSnapshotOrm.run_id == run_id)
        .where(
            *_run_scope(workspace_id, start_at, end_at),
            goal != "",
            AgentRunSnapshotOrm.application_snapshot["resources"]["publication_scope"]
            .as_string()
            .is_(None),
        )
        .subquery()
    )
    rows = await db.stream(
        select(ranked.c.goal, ranked.c.count, ranked.c.created_at, ranked.c.id)
        .where(ranked.c.rank == 1)
        .execution_options(yield_per=256)
    )
    try:
        async for goal, count, latest_at, latest_id in rows:
            yield WorkspaceAnalyticsQuestionGroup(goal, count, latest_at, latest_id)
    finally:
        await rows.close()


def _catalog_tool_invocations(workspace_id: str, start_at: datetime, end_at: datetime):
    # Keep history only for stable keys still listed by the workspace catalog.
    active_tool = aliased(ToolOrm)
    return (
        select(
            ToolInvocationOrm.tool_id,
            ToolInvocationOrm.status,
            ToolInvocationOrm.approved_by_user_id,
            ToolInvocationOrm.created_at,
            ToolInvocationOrm.id,
            func.coalesce(
                func.nullif(ToolVersionOrm.display_name, ""),
                func.nullif(ToolOrm.function_name, ""),
                ToolInvocationOrm.tool_id,
            ).label("tool_name"),
            func.coalesce(func.nullif(ToolOrm.kind, ""), "unknown").label("kind"),
        )
        .select_from(ToolInvocationOrm)
        .join(
            ToolOrm,
            and_(
                ToolOrm.workspace_id == ToolInvocationOrm.workspace_id,
                ToolOrm.id == ToolInvocationOrm.tool_id,
            ),
        )
        .outerjoin(
            ToolVersionOrm,
            and_(
                ToolVersionOrm.workspace_id == ToolInvocationOrm.workspace_id,
                ToolVersionOrm.id == ToolInvocationOrm.tool_version_id,
            ),
        )
        .where(
            ToolInvocationOrm.workspace_id == workspace_id,
            ToolInvocationOrm.created_at >= start_at,
            ToolInvocationOrm.created_at < end_at,
            select(active_tool.id)
            .where(
                *tool_catalog_conditions(workspace_id, tool=active_tool),
                active_tool.stable_key == ToolOrm.stable_key,
            )
            .exists(),
        )
    )


def _tool_counts(call):
    return (
        func.count().label("total"),
        func.count().filter(call.status == TOOL_INVOCATION_SUCCEEDED).label("succeeded"),
        func.count()
        .filter(call.status.in_((TOOL_INVOCATION_FAILED, TOOL_INVOCATION_UNCERTAIN)))
        .label("failed"),
        func.count(call.approved_by_user_id).label("approved"),
    )


async def list_workspace_analytics_tool_usage(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> list[WorkspaceAnalyticsToolUsage]:
    calls = _catalog_tool_invocations(workspace_id, start_at, end_at).subquery()
    call = calls.c
    # Use the earliest invocation's version label, including historic versions.
    first_name = func.first_value(call.tool_name).over(
        partition_by=call.tool_id, order_by=(call.created_at, call.id)
    )
    ranked = select(calls, first_name.label("first_name")).subquery()
    row = ranked.c
    results = await db.execute(
        select(row.tool_id, row.first_name.label("name"), row.kind, *_tool_counts(row))
        .group_by(row.tool_id, row.first_name, row.kind)
        .order_by(func.min(row.created_at), row.tool_id)
    )
    return [WorkspaceAnalyticsToolUsage(**result) for result in results.mappings()]


async def get_workspace_analytics_tool_call_summary(
    db: AsyncSession, workspace_id: str, start_at: datetime, end_at: datetime
) -> WorkspaceAnalyticsToolCallSummary:
    calls = _catalog_tool_invocations(workspace_id, start_at, end_at).subquery()
    row = (await db.execute(select(*_tool_counts(calls.c)).select_from(calls))).mappings().one()
    return WorkspaceAnalyticsToolCallSummary(**row)


async def get_workspace_analytics_inventory(
    db: AsyncSession,
    workspace_id: str,
) -> WorkspaceAnalyticsInventory:
    application_rows = (
        await db.execute(
            select(
                AgentOrm.app_type,
                AgentOrm.status,
                AgentOrm.published,
                func.count().label("total"),
            )
            .where(AgentOrm.workspace_id == workspace_id)
            .group_by(AgentOrm.app_type, AgentOrm.status, AgentOrm.published)
        )
    ).all()
    applications = WorkspaceAnalyticsInventoryApplications()
    for row in application_rows:
        total = int(row.total or 0)
        applications = replace(
            applications,
            total=applications.total + total,
            agents=applications.agents
            + (total if row.app_type == "agent" else 0),
            workflows=applications.workflows
            + (total if row.app_type == "workflow" else 0),
            published=applications.published + (total if row.published else 0),
            active=applications.active
            + (total if row.status == "active" else 0),
        )

    scalar_counts = (
        await db.execute(
            select(
                select(func.count())
                .select_from(KnowledgeBaseOrm)
                .where(KnowledgeBaseOrm.workspace_id == workspace_id)
                .scalar_subquery()
                .label("knowledge_bases"),
                select(func.count())
                .select_from(KnowledgeDocumentOrm)
                .where(
                    KnowledgeDocumentOrm.workspace_id == workspace_id,
                    KnowledgeDocumentOrm.is_active.is_(True),
                    KnowledgeDocumentOrm.status != DOCUMENT_DELETED_STATUS,
                    KnowledgeDocumentOrm.meta[DOCUMENT_STAGED_META_KEY]
                    .as_boolean()
                    .is_not(True),
                )
                .scalar_subquery()
                .label("knowledge_documents"),
                select(func.count())
                .select_from(KnowledgeDocumentChunkOrm)
                .where(KnowledgeDocumentChunkOrm.workspace_id == workspace_id)
                .scalar_subquery()
                .label("knowledge_chunks"),
                select(func.count())
                .select_from(RegisteredModelOrm)
                .where(RegisteredModelOrm.workspace_id == workspace_id)
                .scalar_subquery()
                .label("models"),
            )
        )
    ).one()

    tool_resources = tool_inventory_resources(workspace_id)
    tool_rows = (
        await db.execute(
            select(
                tool_resources.c.kind,
                tool_resources.c.status,
                func.count().label("total"),
            )
            .group_by(tool_resources.c.kind, tool_resources.c.status)
        )
    ).all()
    tools = WorkspaceAnalyticsInventoryTools()
    for row in tool_rows:
        total = int(row.total or 0)
        tools = replace(
            tools,
            total=tools.total + total,
            mcp=tools.mcp + (total if row.kind == "mcp" else 0),
            builtin=tools.builtin + (total if row.kind == "builtin" else 0),
            active=tools.active + (total if row.status == "active" else 0),
        )

    return WorkspaceAnalyticsInventory(
        applications=applications,
        knowledge=WorkspaceAnalyticsInventoryKnowledge(
            bases=int(scalar_counts.knowledge_bases or 0),
            documents=int(scalar_counts.knowledge_documents or 0),
            chunks=int(scalar_counts.knowledge_chunks or 0),
        ),
        tools=tools,
        models=int(scalar_counts.models or 0),
    )
