import re
from collections import Counter
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agents.models import agent_run_display_status
from app.domain.audit.services import record_audit_log
from app.entities.analytics import (
    WorkspaceAnalyticsApplicationUsage,
    WorkspaceAnalyticsInventory,
    WorkspaceAnalyticsMemberDay,
    WorkspaceAnalyticsQuestionGroup,
    WorkspaceAnalyticsRunBreakdown,
    WorkspaceAnalyticsTeamUsage,
    WorkspaceAnalyticsTimeBucket,
    WorkspaceAnalyticsToolCallSummary,
)
from app.entities.analytics import (
    WorkspaceAnalyticsToolUsage as ToolUsageTotals,
)
from app.entities.defaults import APP_TIMEZONE, APP_TIMEZONE_NAME, utc_now
from app.entities.identity.user import User
from app.entities.workspaces.models import Workspace
from app.infra.db.repositories.analytics import repository as analytics_repository
from app.schemas.analytics import (
    AnalyticsCountComparison,
    AnalyticsRatioComparison,
    WorkspaceAnalyticsAnonymousUsage,
    WorkspaceAnalyticsApplicationRankingItem,
    WorkspaceAnalyticsDistributionItem,
    WorkspaceAnalyticsDistributions,
    WorkspaceAnalyticsFrequentQuestion,
    WorkspaceAnalyticsHourlyPoint,
    WorkspaceAnalyticsInventoryApplications,
    WorkspaceAnalyticsInventoryKnowledge,
    WorkspaceAnalyticsInventoryResponse,
    WorkspaceAnalyticsInventoryTools,
    WorkspaceAnalyticsMemberSummary,
    WorkspaceAnalyticsMemberTrendPoint,
    WorkspaceAnalyticsMemberTrendSeries,
    WorkspaceAnalyticsMetadata,
    WorkspaceAnalyticsRankings,
    WorkspaceAnalyticsResponse,
    WorkspaceAnalyticsSummary,
    WorkspaceAnalyticsTeamRankingItem,
    WorkspaceAnalyticsTokenSummary,
    WorkspaceAnalyticsToolRankingItem,
    WorkspaceAnalyticsToolUsage,
    WorkspaceAnalyticsTrendPoint,
    WorkspaceAnalyticsUserRankingItem,
)

ANALYTICS_TIMEZONE = APP_TIMEZONE_NAME
DEFAULT_ANALYTICS_DAYS = 30
MAX_ANALYTICS_DAYS = 366
FREQUENT_QUESTION_MIN_COUNT = 3
FREQUENT_QUESTION_LIMIT = 20
TOOL_RANKING_LIMIT = 8
FREQUENT_QUESTION_MAX_LENGTH = 200
MEMBER_TREND_LIMIT = 20


@dataclass(frozen=True)
class AnalyticsPeriod:
    from_date: date
    to_date: date
    previous_from_date: date
    previous_to_date: date

    @property
    def start_at(self) -> datetime:
        return datetime.combine(
            self.from_date, time.min, tzinfo=APP_TIMEZONE
        ).astimezone(UTC)

    @property
    def end_at(self) -> datetime:
        return datetime.combine(
            self.to_date, time.min, tzinfo=APP_TIMEZONE
        ).astimezone(UTC)

    @property
    def previous_start_at(self) -> datetime:
        return datetime.combine(
            self.previous_from_date, time.min, tzinfo=APP_TIMEZONE
        ).astimezone(UTC)


@dataclass
class _MemberUsage:
    user_id: str
    name: str
    runs: int = 0
    total_tokens: int = 0
    daily: dict[date, WorkspaceAnalyticsMemberDay] = field(default_factory=dict)


def resolve_analytics_period(
    from_date: date | None,
    to_date: date | None,
    *,
    today: date | None = None,
) -> AnalyticsPeriod:
    if (from_date is None) != (to_date is None):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Analytics from and to dates must be provided together.",
        )
    if from_date is None or to_date is None:
        current_to = (
            today or utc_now().astimezone(APP_TIMEZONE).date()
        ) + timedelta(days=1)
        current_from = current_to - timedelta(days=DEFAULT_ANALYTICS_DAYS)
    else:
        current_from = from_date
        current_to = to_date

    days = (current_to - current_from).days
    if days <= 0:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Analytics to date must be later than from date.",
        )
    if days > MAX_ANALYTICS_DAYS:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            f"Analytics date range cannot exceed {MAX_ANALYTICS_DAYS} days.",
        )
    return AnalyticsPeriod(
        from_date=current_from,
        to_date=current_to,
        previous_from_date=current_from - timedelta(days=days),
        previous_to_date=current_from,
    )


def normalize_frequent_question(value: str) -> tuple[str, str]:
    representative = re.sub(r"\s+", " ", value).strip()
    return representative.casefold(), representative


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def _success_rate(succeeded: int, terminal: int) -> float | None:
    return succeeded / terminal if terminal else None


def _change_percent(current: float | None, previous: float | None) -> float | None:
    if current is None or previous is None:
        return None
    if previous == 0:
        return 0.0 if current == 0 else None
    return round((current - previous) / previous * 100, 1)


def _count_comparison(current: int, previous: int) -> AnalyticsCountComparison:
    return AnalyticsCountComparison(
        value=current,
        previous_value=previous,
        change_percent=_change_percent(current, previous),
    )


def _ratio_comparison(
    current: float | None,
    previous: float | None,
) -> AnalyticsRatioComparison:
    return AnalyticsRatioComparison(
        value=round(current, 4) if current is not None else None,
        previous_value=round(previous, 4) if previous is not None else None,
        change_percent=_change_percent(current, previous),
    )


def _distribution(counter: Counter[str]) -> list[WorkspaceAnalyticsDistributionItem]:
    return [
        WorkspaceAnalyticsDistributionItem(key=key, count=count)
        for key, count in sorted(counter.items(), key=lambda item: (-item[1], item[0]))
    ]


def _build_time_trends(
    buckets: list[WorkspaceAnalyticsTimeBucket],
    period: AnalyticsPeriod,
) -> tuple[list[WorkspaceAnalyticsTrendPoint], list[WorkspaceAnalyticsHourlyPoint]]:
    daily = {
        period.from_date + timedelta(days=index): WorkspaceAnalyticsTrendPoint(
            date=period.from_date + timedelta(days=index),
            runs=0,
            input_tokens=0,
            output_tokens=0,
            application_tokens=0,
            total_tokens=0,
        )
        for index in range((period.to_date - period.from_date).days)
    }
    hourly = [0] * 24
    for bucket in buckets:
        point = daily[bucket.day]
        point.runs += bucket.runs
        point.input_tokens += bucket.input_tokens
        point.output_tokens += bucket.output_tokens
        point.application_tokens += bucket.total_tokens
        point.total_tokens += bucket.total_tokens
        hourly[bucket.hour] += bucket.runs
    return list(daily.values()), [
        WorkspaceAnalyticsHourlyPoint(hour=hour, runs=count)
        for hour, count in enumerate(hourly)
    ]


def _collect_member_usage(days: list[WorkspaceAnalyticsMemberDay]) -> list[_MemberUsage]:
    members: dict[str, _MemberUsage] = {}
    for day in days:
        member = members.setdefault(day.user_id, _MemberUsage(day.user_id, day.name))
        member.runs += day.runs
        member.total_tokens += day.total_tokens
        member.daily[day.day] = day
    return list(members.values())


def _build_member_trends(
    members: list[_MemberUsage],
    period: AnalyticsPeriod,
) -> list[WorkspaceAnalyticsMemberTrendSeries]:
    days = [
        period.from_date + timedelta(days=index)
        for index in range((period.to_date - period.from_date).days)
    ]
    ranked = sorted(
        members, key=lambda item: (-item.runs, -item.total_tokens, item.name.casefold(), item.user_id)
    )[:MEMBER_TREND_LIMIT]
    return [
        WorkspaceAnalyticsMemberTrendSeries(
            user_id=member.user_id,
            name=member.name,
            total_runs=member.runs,
            total_tokens=member.total_tokens,
            daily=[
                WorkspaceAnalyticsMemberTrendPoint(
                    date=day,
                    runs=member.daily[day].runs if day in member.daily else 0,
                    total_tokens=member.daily[day].total_tokens if day in member.daily else 0,
                )
                for day in days
            ],
        )
        for member in ranked
    ]


def _build_distributions(
    breakdown: list[WorkspaceAnalyticsRunBreakdown],
) -> WorkspaceAnalyticsDistributions:
    kinds: Counter[str] = Counter()
    sources: Counter[str] = Counter()
    statuses: Counter[str] = Counter()
    for item in breakdown:
        kinds[item.app_type] += item.runs
        sources[item.access_source] += item.runs
        statuses[agent_run_display_status(item.status)] += item.runs
    return WorkspaceAnalyticsDistributions(
        run_types=_distribution(kinds),
        access_sources=_distribution(sources),
        statuses=_distribution(statuses),
    )


def _build_rankings(
    members: list[_MemberUsage],
    applications: list[WorkspaceAnalyticsApplicationUsage],
    teams: list[WorkspaceAnalyticsTeamUsage],
    breakdown: list[WorkspaceAnalyticsRunBreakdown],
) -> WorkspaceAnalyticsRankings:
    top_members = sorted(
        members, key=lambda item: (-item.total_tokens, -item.runs, item.name.casefold())
    )[:10]
    top_applications = sorted(
        applications, key=lambda item: (-item.total_tokens, -item.runs, item.name.casefold())
    )[:10]
    top_teams = sorted(
        teams, key=lambda item: (-item.peak_daily_runs, -item.runs, item.name.casefold())
    )[:10]
    anonymous = [item for item in breakdown if item.access_source in {"public", "api"}]
    return WorkspaceAnalyticsRankings(
        users=[
            WorkspaceAnalyticsUserRankingItem(
                user_id=item.user_id,
                name=item.name,
                run_count=item.runs,
                total_tokens=item.total_tokens,
            )
            for item in top_members
        ],
        applications=[
            WorkspaceAnalyticsApplicationRankingItem(
                application_id=item.application_id,
                name=item.name,
                app_type=item.app_type,
                run_count=item.runs,
                total_tokens=item.total_tokens,
                success_rate=_success_rate(item.succeeded, item.terminal),
            )
            for item in top_applications
        ],
        anonymous=WorkspaceAnalyticsAnonymousUsage(
            run_count=sum(item.runs for item in anonymous),
            total_tokens=sum(item.total_tokens for item in anonymous),
        ),
        teams=[
            WorkspaceAnalyticsTeamRankingItem(
                team_id=item.team_id,
                name=item.name,
                peak_daily_runs=item.peak_daily_runs,
                run_count=item.runs,
            )
            for item in top_teams
        ],
    )


def _inventory_response(
    inventory: WorkspaceAnalyticsInventory,
) -> WorkspaceAnalyticsInventoryResponse:
    """Map the inventory snapshot onto its response contract.

    Parameters:
        inventory (WorkspaceAnalyticsInventory): Workspace-scoped resource counts.

    Returns:
        WorkspaceAnalyticsInventoryResponse: Applications, knowledge, tools, and model counts.
    """
    return WorkspaceAnalyticsInventoryResponse(
        applications=WorkspaceAnalyticsInventoryApplications(
            total=inventory.applications.total,
            agents=inventory.applications.agents,
            workflows=inventory.applications.workflows,
            published=inventory.applications.published,
            active=inventory.applications.active,
        ),
        knowledge=WorkspaceAnalyticsInventoryKnowledge(
            bases=inventory.knowledge.bases,
            documents=inventory.knowledge.documents,
            chunks=inventory.knowledge.chunks,
        ),
        tools=WorkspaceAnalyticsInventoryTools(
            total=inventory.tools.total,
            mcp=inventory.tools.mcp,
            builtin=inventory.tools.builtin,
            active=inventory.tools.active,
        ),
        models=inventory.models,
    )


def _build_tool_usage(
    tools: list[ToolUsageTotals],
    previous: WorkspaceAnalyticsToolCallSummary,
) -> WorkspaceAnalyticsToolUsage:
    succeeded = sum(item.succeeded for item in tools)
    failed = sum(item.failed for item in tools)
    top_tools = sorted(
        tools, key=lambda item: (-item.total, -item.failed, item.name.casefold())
    )[:TOOL_RANKING_LIMIT]
    return WorkspaceAnalyticsToolUsage(
        calls=_count_comparison(sum(item.total for item in tools), previous.total),
        failed=failed,
        success_rate=_ratio_comparison(
            _success_rate(succeeded, succeeded + failed),
            _success_rate(previous.succeeded, previous.succeeded + previous.failed),
        ),
        approval_required=sum(item.approved for item in tools),
        top_tools=[
            WorkspaceAnalyticsToolRankingItem(
                tool_id=item.tool_id,
                name=item.name,
                kind=item.kind,
                calls=item.total,
                failed=item.failed,
                success_rate=_success_rate(item.succeeded, item.succeeded + item.failed),
            )
            for item in top_tools
        ],
    )


async def _build_frequent_questions(
    groups: AsyncIterator[WorkspaceAnalyticsQuestionGroup],
) -> list[WorkspaceAnalyticsFrequentQuestion]:
    counts: Counter[str] = Counter()
    latest: dict[str, tuple[datetime, str, str]] = {}
    async for group in groups:
        normalized, representative = normalize_frequent_question(group.goal)
        if not normalized:
            continue
        counts[normalized] += group.count
        variant = (_utc(group.latest_at), group.latest_id, representative)
        if normalized not in latest or variant > latest[normalized]:
            latest[normalized] = variant

    items = [
        WorkspaceAnalyticsFrequentQuestion(
            question=(
                question
                if len(question) <= FREQUENT_QUESTION_MAX_LENGTH
                else f"{question[: FREQUENT_QUESTION_MAX_LENGTH - 1]}…"
            ),
            count=counts[normalized],
            latest_at=latest_at,
        )
        for normalized, (latest_at, _, question) in latest.items()
        if counts[normalized] >= FREQUENT_QUESTION_MIN_COUNT
    ]
    return sorted(
        items,
        key=lambda item: (-item.count, -item.latest_at.timestamp(), item.question.casefold()),
    )[:FREQUENT_QUESTION_LIMIT]


async def get_workspace_analytics(
    db: AsyncSession,
    workspace: Workspace,
    actor: User,
    from_date: date | None,
    to_date: date | None,
) -> WorkspaceAnalyticsResponse:
    """
    Build workspace usage analytics for a specified date range and record the viewing event.
    
    Parameters:
        actor (User): User responsible for viewing the analytics.
        from_date (date | None): Inclusive start date of the analytics period.
        to_date (date | None): Exclusive end date of the analytics period.
    
    Returns:
        WorkspaceAnalyticsResponse: Aggregated workspace metrics, trends, distributions,
        rankings, frequent questions, and period metadata.
    """
    period = resolve_analytics_period(from_date, to_date)
    counts = await analytics_repository.get_workspace_analytics_counts(db, workspace.id)
    inventory = await analytics_repository.get_workspace_analytics_inventory(
        db,
        workspace.id,
    )
    current_scope = (db, workspace.id, period.start_at, period.end_at)
    previous_scope = (db, workspace.id, period.previous_start_at, period.start_at)
    current = await analytics_repository.get_workspace_analytics_period(*current_scope)
    previous = await analytics_repository.get_workspace_analytics_period(*previous_scope)
    trends, hourly_runs = _build_time_trends(
        await analytics_repository.list_workspace_analytics_time_buckets(*current_scope),
        period,
    )
    members = _collect_member_usage(
        await analytics_repository.list_workspace_analytics_member_days(*current_scope)
    )
    teams = await analytics_repository.list_workspace_analytics_team_usage(*current_scope)
    applications = await analytics_repository.list_workspace_analytics_application_usage(*current_scope)
    breakdown = await analytics_repository.list_workspace_analytics_run_breakdown(*current_scope)
    tools = await analytics_repository.list_workspace_analytics_tool_usage(*current_scope)
    previous_tools = await analytics_repository.get_workspace_analytics_tool_call_summary(*previous_scope)
    questions = await _build_frequent_questions(
        analytics_repository.stream_workspace_analytics_question_groups(*current_scope)
    )

    response = WorkspaceAnalyticsResponse(
        summary=WorkspaceAnalyticsSummary(
            members=WorkspaceAnalyticsMemberSummary(
                total=counts.members_total,
                active=counts.members_active,
            ),
            active_teams=counts.active_teams,
            active_users=_count_comparison(
                current.active_users,
                previous.active_users,
            ),
            runs=_count_comparison(current.runs, previous.runs),
            tokens=WorkspaceAnalyticsTokenSummary(
                input=current.input_tokens,
                output=current.output_tokens,
                application_total=current.total_tokens,
                total=current.total_tokens,
                unreported_runs=current.unreported_runs,
                previous_total=previous.total_tokens,
                change_percent=_change_percent(
                    current.total_tokens,
                    previous.total_tokens,
                ),
            ),
            success_rate=_ratio_comparison(
                _success_rate(current.succeeded, current.terminal),
                _success_rate(previous.succeeded, previous.terminal),
            ),
            average_duration_ms=_ratio_comparison(
                current.average_duration_ms,
                previous.average_duration_ms,
            ),
        ),
        inventory=_inventory_response(inventory),
        tool_usage=_build_tool_usage(tools, previous_tools),
        trends=trends,
        hourly_runs=hourly_runs,
        member_trends=_build_member_trends(members, period),
        distributions=_build_distributions(breakdown),
        rankings=_build_rankings(members, applications, teams, breakdown),
        frequent_questions=questions,
        metadata=WorkspaceAnalyticsMetadata(
            workspace_id=workspace.id,
            timezone=ANALYTICS_TIMEZONE,
            from_date=period.from_date,
            to_date=period.to_date,
            previous_from_date=period.previous_from_date,
            previous_to_date=period.previous_to_date,
            end_exclusive=True,
            generated_at=utc_now(),
        ),
    )
    record_audit_log(
        db,
        actor,
        "workspace.analytics.view",
        "workspace_analytics",
        workspace.id,
        workspace.name,
        {
            "from_date": period.from_date.isoformat(),
            "to_date": period.to_date.isoformat(),
            "timezone": ANALYTICS_TIMEZONE,
            "interval_days": (period.to_date - period.from_date).days,
        },
        workspace_id=workspace.id,
    )
    await db.commit()
    return response


__all__ = [
    "get_workspace_analytics",
    "normalize_frequent_question",
    "resolve_analytics_period",
]
