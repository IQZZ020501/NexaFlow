"""Explicit application module interfaces and permitted runtime dependencies.

An interface is an existing use-case facade or a capability-specific entry
point. Its __all__ lists the names available to HTTP and other modules.
Workers and bootstrap are composition roots and may assemble implementations.
"""

PUBLIC_INTERFACES = {
    "agent_skills": {
        "app.application.agent_skills",
        "app.application.agent_skills.dependencies",
        "app.application.agent_skills.execution",
        "app.application.agent_skills.packages",
        "app.application.agent_skills.scripts",
    },
    "agents": {
        "app.application.agents",
        "app.application.agents.integration",
        "app.application.agents.runs.session",
    },
    "analytics": {
        "app.application.analytics",
    },
    "announcements": {
        "app.application.announcements",
    },
    "artifacts": {
        "app.application.artifacts.service",
        "app.application.artifacts.workspace",
    },
    "audit": {
        "app.application.audit",
        "app.application.audit.system_logs",
    },
    "automations": {
        "app.application.automations",
    },
    "chat_completions": {"app.application.chat_completions"},
    "embeds": {"app.application.embeds.service"},
    "email": {
        "app.application.email.delivery",
        "app.application.email.smtp",
    },
    "governance": {
        "app.application.governance.service",
    },
    "identity": {
        "app.application.identity.enterprise",
        "app.application.identity.invitations",
        "app.application.identity.password_reset",
        "app.application.identity.service",
        "app.application.identity.sessions",
    },
    "knowledge": {
        "app.application.knowledge.documents.service",
        "app.application.knowledge.retrieval.service",
    },
    "memories": {"app.application.memories", "app.application.memories.extraction"},
    "models": {
        "app.application.models.service",
    },
    "notifications": {
        "app.application.notifications",
    },
    "projects": {
        "app.application.projects.chat",
        "app.application.projects.runtime",
        "app.application.projects.service",
    },
    "publications": {
        "app.application.publications.service",
    },
    "resource_folders": {
        "app.application.resource_folders.service",
    },
    "runs": {
        "app.application.runs.admission",
        "app.application.runs.feedback",
        "app.application.runs.leases",
        "app.application.runs.lifecycle",
    },
    "teams": {
        "app.application.teams",
    },
    "tools": {
        "app.application.tools",
        "app.application.tools.oauth",
        "app.application.tools.integrations",
        "app.application.tools.remote_task_configuration",
        "app.application.tools.runtime.service",
    },
    "uploads": {
        "app.application.uploads.service",
    },
    "weixin": {"app.application.weixin"},
    "workflows": {
        "app.application.workflows.definitions.service",
    },
    "workspaces": {
        "app.application.workspaces.service",
    },
}

MODULE_DEPENDENCIES = {
    "agent_skills": {"artifacts"},
    "agents": {
        "agent_skills",
        "artifacts",
        "governance",
        "knowledge",
        "memories",
        "projects",
        "publications",
        "runs",
        "tools",
        "uploads",
        "workspaces",
    },
    "analytics": set(),
    "announcements": {"workspaces"},
    "artifacts": {"publications", "workspaces"},
    "audit": set(),
    "automations": {
        "agents",
        "artifacts",
        "notifications",
        "runs",
        "workflows",
        "workspaces",
    },
    "chat_completions": {"agents", "memories", "runs", "workflows"},
    "embeds": {"agents", "publications", "uploads", "workflows", "workspaces"},
    "email": set(),
    "governance": set(),
    "identity": {"email"},
    "knowledge": set(),
    "memories": {"projects", "publications"},
    "models": set(),
    "notifications": {"announcements", "workspaces"},
    "projects": {"artifacts", "publications", "workspaces"},
    "publications": {"workspaces"},
    "resource_folders": set(),
    "runs": {"workspaces"},
    "teams": set(),
    "tools": {"agent_skills", "artifacts", "projects"},
    "uploads": set(),
    "weixin": {"agents", "artifacts", "publications"},
    "workflows": {
        "agent_skills",
        "agents",
        "governance",
        "publications",
        "runs",
        "tools",
        "uploads",
        "workspaces",
    },
    "workspaces": {"identity", "knowledge"},
}
