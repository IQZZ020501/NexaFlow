from fastapi import APIRouter

from app.api.v1.admin.audit import routes as audit
from app.api.v1.admin.governance import routes as governance
from app.api.v1.admin.smtp import routes as smtp
from app.api.v1.admin.system_logs import routes as system_logs
from app.api.v1.admin.users import routes as users
from app.api.v1.agent_skills import routes as agent_skills
from app.api.v1.agents import access as agent_access
from app.api.v1.agents import embed
from app.api.v1.agents import projects as chat_projects
from app.api.v1.agents import routes as agents
from app.api.v1.agents import speech as agent_speech
from app.api.v1.announcements import routes as announcements
from app.api.v1.artifacts import routes as artifacts
from app.api.v1.automations import routes as automations
from app.api.v1.identity import auth
from app.api.v1.identity import enterprise as enterprise_identity
from app.api.v1.knowledge import evaluation as knowledge_evaluation
from app.api.v1.knowledge import lifecycle as knowledge_lifecycle
from app.api.v1.knowledge import retrieval as knowledge_retrieval
from app.api.v1.knowledge import routes as knowledge
from app.api.v1.models import routes as models
from app.api.v1.resource_folders import routes as resource_folders
from app.api.v1.teams import routes as teams
from app.api.v1.tools import integrations, weixin
from app.api.v1.tools import mcp as mcp_servers
from app.api.v1.tools import oauth as mcp_oauth
from app.api.v1.tools import remote_tasks as mcp_tasks
from app.api.v1.tools import routes as tools
from app.api.v1.tools import sources as tool_sources
from app.api.v1.workflows import access as workflow_access
from app.api.v1.workflows import routes as workflows
from app.api.v1.workspaces import memories as workspace_memories
from app.api.v1.workspaces import routes as workspaces

api_router = APIRouter(prefix="/api/v1")

admin_router = APIRouter(prefix="/admin")
admin_router.include_router(users.router)
admin_router.include_router(audit.router)
admin_router.include_router(system_logs.router)
admin_router.include_router(governance.router)
admin_router.include_router(smtp.router)
admin_router.include_router(enterprise_identity.admin_router)
api_router.include_router(admin_router)

api_router.include_router(auth.router)
api_router.include_router(announcements.message_router)
api_router.include_router(announcements.global_admin_router)
api_router.include_router(announcements.workspace_router)
api_router.include_router(enterprise_identity.public_router)
api_router.include_router(artifacts.router)
api_router.include_router(workspaces.router)
api_router.include_router(teams.router)
api_router.include_router(knowledge.router)
api_router.include_router(knowledge_evaluation.router)
api_router.include_router(knowledge_lifecycle.router)
api_router.include_router(knowledge_retrieval.router)
api_router.include_router(models.router)
api_router.include_router(resource_folders.router)
api_router.include_router(mcp_servers.router)
api_router.include_router(weixin.router)
api_router.include_router(integrations.router)
api_router.include_router(mcp_oauth.router)
api_router.include_router(mcp_tasks.router)
api_router.include_router(tool_sources.router)
api_router.include_router(tools.router)
api_router.include_router(agent_skills.router)
api_router.include_router(agents.router)
api_router.include_router(agent_speech.router)
api_router.include_router(chat_projects.router)
api_router.include_router(workspace_memories.router)
api_router.include_router(workflows.router)
api_router.include_router(agent_access.public_router)
api_router.include_router(embed.router)
api_router.include_router(workflow_access.public_router)
api_router.include_router(automations.router)
api_router.include_router(automations.hooks_router)
