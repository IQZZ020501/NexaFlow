from dataclasses import dataclass, field
from datetime import date, datetime


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsCounts:
    members_total: int = 0
    members_active: int = 0
    active_teams: int = 0


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsPeriodUsage:
    active_users: int
    runs: int
    input_tokens: int
    output_tokens: int
    total_tokens: int
    unreported_runs: int
    succeeded: int
    terminal: int
    average_duration_ms: float | None


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsTimeBucket:
    day: date
    hour: int
    runs: int
    input_tokens: int
    output_tokens: int
    total_tokens: int


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsMemberDay:
    day: date
    user_id: str
    name: str
    runs: int
    total_tokens: int


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsApplicationUsage:
    application_id: str
    name: str
    app_type: str
    runs: int
    total_tokens: int
    succeeded: int
    terminal: int


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsTeamUsage:
    team_id: str
    name: str
    runs: int
    peak_daily_runs: int


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsRunBreakdown:
    app_type: str
    access_source: str
    status: str
    runs: int
    total_tokens: int


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsQuestionGroup:
    goal: str
    count: int
    latest_at: datetime
    latest_id: str


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsInventoryApplications:
    total: int = 0
    agents: int = 0
    workflows: int = 0
    published: int = 0
    active: int = 0


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsInventoryKnowledge:
    bases: int = 0
    documents: int = 0
    chunks: int = 0


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsInventoryTools:
    total: int = 0
    mcp: int = 0
    builtin: int = 0
    active: int = 0


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsInventory:
    applications: WorkspaceAnalyticsInventoryApplications = field(
        default_factory=WorkspaceAnalyticsInventoryApplications
    )
    knowledge: WorkspaceAnalyticsInventoryKnowledge = field(
        default_factory=WorkspaceAnalyticsInventoryKnowledge
    )
    tools: WorkspaceAnalyticsInventoryTools = field(
        default_factory=WorkspaceAnalyticsInventoryTools
    )
    models: int = 0


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsToolCallSummary:
    total: int = 0
    succeeded: int = 0
    failed: int = 0
    approved: int = 0


@dataclass(frozen=True, slots=True)
class WorkspaceAnalyticsToolUsage(WorkspaceAnalyticsToolCallSummary):
    tool_id: str = ""
    name: str = ""
    kind: str = ""
