from logging.config import fileConfig

from sqlalchemy import engine_from_config, pool

from alembic import context
from app.domain.agent_skills.models import (  # noqa: F401
    AgentSkill,
    AgentSkillBinding,
    AgentSkillVersion,
)
from app.domain.agents.models import (  # noqa: F401
    Agent,
    AgentApiCredential,
    AgentKnowledgeBase,
    AgentPublicationVersion,
    AgentRun,
    AgentRunEvent,
    AgentRunSnapshot,
    AgentRunState,
)
from app.domain.announcements.models import Announcement, AnnouncementRead  # noqa: F401
from app.domain.artifacts.models import GeneratedArtifact  # noqa: F401
from app.domain.audit.models import AuditLog, AuditRetentionSettings  # noqa: F401
from app.domain.automations.models import (  # noqa: F401
    Automation,
    AutomationExecution,
)
from app.domain.email.models import EmailDelivery, PasswordResetToken  # noqa: F401
from app.domain.execution.models import (  # noqa: F401
    ExecutionPlacement,
    ExecutionSession,
)
from app.domain.governance.models import (  # noqa: F401
    ModelMinuteUsage,
    ModelUsageReservation,
    SandboxNetworkSettings,
    WorkspaceQuotaAlertPeriod,
    WorkspaceTokenMonth,
)
from app.domain.identity.enterprise.models import (  # noqa: F401
    EnterpriseIdentity,
    EnterpriseIdentityConnection,
    EnterpriseLoginState,
)
from app.domain.knowledge.models import (  # noqa: F401
    KnowledgeAsset,
    KnowledgeAttachment,
    KnowledgeBase,
    KnowledgeChunkAsset,
    KnowledgeDocument,
    KnowledgeDocumentChunk,
    KnowledgeDocumentCleanup,
    KnowledgeDocumentParentChunk,
    KnowledgeEvaluationCase,
    KnowledgeEvaluationExpectation,
    KnowledgeEvaluationResult,
    KnowledgeStorageCleanup,
    KnowledgeTask,
)
from app.domain.memories.models import (  # noqa: F401
    MemoryJob,
    MemoryPreferences,
    UserInterest,
    UserMemory,
)
from app.domain.models.registered import RegisteredModel  # noqa: F401
from app.domain.notifications.models import UserNotification  # noqa: F401
from app.domain.platform.models import (  # noqa: F401
    BootstrapState,
    PlatformSecret,
    RefreshSession,
    ResourcePermission,
    RotatedRefreshToken,
    SmtpSettings,
    Team,
    TeamMembership,
    User,
    Workspace,
    WorkspaceGovernance,
    WorkspaceInvitation,
    WorkspaceMembership,
)
from app.domain.projects.models import (  # noqa: F401
    AgentProject,
    ChatConversation,
    ChatProject,
    ProjectFileVersion,
    ProjectRunState,
)
from app.domain.resource_folders.models import ResourceFolder  # noqa: F401
from app.domain.tools.integrations.models import (  # noqa: F401
    FeishuChat,
    FeishuReply,
    IntegrationApplication,
    IntegrationAuthorization,
    IntegrationConnection,
    WeixinChannel,
)
from app.domain.tools.mcp.oauth_models import (  # noqa: F401
    McpOAuthAttempt,
    McpOAuthConnection,
    McpOAuthRevocation,
)
from app.domain.tools.mcp.task_models import McpRemoteTask  # noqa: F401
from app.domain.tools.models import (  # noqa: F401
    ApplicationToolBinding,
    McpServer,
    Tool,
    ToolInvocation,
    ToolPolicy,
    ToolSource,
    ToolVersion,
)
from app.domain.workflows.models import (  # noqa: F401
    WorkflowDefinition,
    WorkflowNodeExecution,
    WorkflowRunDetail,
    WorkflowUpload,
    WorkflowUploadStorageCleanup,
    WorkflowVersion,
)
from app.infra.config.settings import Settings
from app.infra.db.base import Base
from app.infra.observability.system_log import SystemLog  # noqa: F401

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def include_object(obj, name, type_, reflected, compare_to):
    # Alembic autogenerate does not evaluate SQLAlchemy's dialect-specific ddl_if.
    if not reflected and obj.info.get("sqlite_only"):
        return context.get_context().dialect.name == "sqlite"
    # The expression index belongs to the pg_search migration, not create_all.
    return not (
        reflected
        and type_ == "index"
        and name == "ix_knowledge_document_chunks_bm25_search"
        and obj.table.name == "knowledge_document_chunks"
        and obj.dialect_options["postgresql"]["using"] == "paradedb"
    )


def get_url() -> str:
    return Settings.from_env(require_bootstrap=False).database_url


def run_migrations_offline() -> None:
    context.configure(
        url=get_url(),
        target_metadata=target_metadata,
        transaction_per_migration=True,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = get_url()
    connectable = engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            include_object=include_object,
            transaction_per_migration=True,
        )

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
