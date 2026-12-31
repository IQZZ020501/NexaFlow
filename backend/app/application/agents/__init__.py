"""Agent use-case facade.

Public entry point for the agent API: CRUD use cases from the agents domain
plus run orchestration and tool construction split into
``app.application.agents.runs.service`` and ``app.application.agents.tools.builder``.
"""

from app.application.agents.access.embed import (
    get_agent_embed_settings,
    get_embed_policy,
    update_agent_embed_settings,
)
from app.application.agents.access.service import (
    authenticate_agent_api_credential,
    cancel_external_agent_run,
    create_agent_api_credential,
    create_external_agent_run,
    delete_public_agent_conversation,
    external_run_to_response,
    get_agent_monitoring,
    get_external_agent_run,
    get_public_agent_profile,
    get_published_agent_context,
    get_workspace_published_agent_context,
    hash_agent_access_token,
    list_agent_api_credentials,
    list_agent_conversation_users,
    list_agent_logs,
    list_external_agent_run_tool_calls,
    list_external_agent_runs,
    list_public_agent_conversations,
    regenerate_external_agent_run,
    resolve_external_agent_tool_approval,
    revoke_agent_api_credential,
    rotate_agent_api_credential,
    set_external_agent_run_feedback,
    stream_external_agent_run,
)
from app.application.agents.appearance import get_agent_avatar, upload_agent_avatar
from app.application.agents.prompts import generate_agent_instructions
from app.application.agents.runs.chat import (
    list_chat_conversations,
    list_chat_knowledge_bases,
)
from app.application.agents.runs.response_approvals import (
    ResponseApproval,
    list_response_approvals,
    resolve_response_approval,
)
from app.application.agents.runs.service import (
    cancel_agent_run,
    create_agent_run,
    enqueue_prepared_agent_run,
    execution_messages,
    get_agent_run_entity,
    get_agent_run_response,
    list_agent_run_tool_calls,
    list_agent_runs,
    prepare_agent_run,
    regenerate_agent_run,
    resolve_agent_tool_approval,
    set_agent_run_feedback,
    stream_agent_run,
)
from app.application.agents.skill_drafts import generate_conversation_skill
from app.application.agents.speech import AgentSpeech, prepare_agent_speech
from app.application.agents.tools.builder import (
    KnowledgeSearchInput,
    build_knowledge_search_tool,
    build_mcp_agent_tool,
    mcp_function_name,
    run_to_response,
    safe_agent_error,
)
from app.application.uploads.service import (
    resolve_workspace_agent_files,
    upload_public_agent_files,
    upload_workspace_agent_files,
)
from app.domain.agents.access.permissions import (
    list_agent_permissions,
    require_agent_edit,
    require_agent_view,
    revoke_agent_permission,
    upsert_agent_permission,
)
from app.domain.agents.service import (
    ACTIVE_STATUS,
    accessible_agent_knowledge_bases,
    can_edit_agent,
    create_agent,
    delete_agent,
    get_agent,
    get_agent_model,
    get_agent_response,
    list_agents,
    update_agent,
)
from app.entities.identity.user import User as _User
from app.infra.db.repositories.agents import repository as _agent_repository
from app.schemas.agents.contracts import (
    AgentPublicationVersionListResponse,
    AgentPublicationVersionResponse,
)


async def list_agent_publication_versions(
    db,
    workspace_id: str,
    agent_id: str,
    actor: _User,
) -> AgentPublicationVersionListResponse:
    agent = await get_agent(db, workspace_id, agent_id)
    await require_agent_view(db, agent, actor)
    private = agent.publication_scope == "private"
    if private and not can_edit_agent(agent, actor):
        return AgentPublicationVersionListResponse(items=[])
    versions = await _agent_repository.list_agent_publication_versions(
        db, workspace_id, agent_id, private=private
    )
    return AgentPublicationVersionListResponse(
        items=[
            AgentPublicationVersionResponse(
                id=v.id,
                agent_id=v.agent_id,
                version_number=v.version_number,
                published_by_user_id=v.published_by_user_id,
                created_at=v.created_at,
            )
            for v in versions
        ]
    )

__all__ = [
    "ACTIVE_STATUS",
    "AgentSpeech",
    "prepare_agent_speech",
    "KnowledgeSearchInput",
    "ResponseApproval",
    "accessible_agent_knowledge_bases",
    "authenticate_agent_api_credential",
    "hash_agent_access_token",
    "build_knowledge_search_tool",
    "build_mcp_agent_tool",
    "can_edit_agent",
    "cancel_agent_run",
    "cancel_external_agent_run",
    "create_agent",
    "create_agent_api_credential",
    "create_agent_run",
    "create_external_agent_run",
    "delete_agent",
    "delete_public_agent_conversation",
    "enqueue_prepared_agent_run",
    "execution_messages",
    "external_run_to_response",
    "generate_agent_instructions",
    "generate_conversation_skill",
    "get_agent",
    "get_agent_avatar",
    "get_agent_embed_settings",
    "get_agent_model",
    "get_agent_monitoring",
    "get_agent_response",
    "get_agent_run_entity",
    "get_agent_run_response",
    "get_embed_policy",
    "get_external_agent_run",
    "get_public_agent_profile",
    "get_published_agent_context",
    "get_workspace_published_agent_context",
    "list_agent_api_credentials",
    "list_agent_conversation_users",
    "list_agent_logs",
    "list_agent_permissions",
    "list_agent_publication_versions",
    "list_agent_run_tool_calls",
    "list_agent_runs",
    "list_agents",
    "list_chat_conversations",
    "list_chat_knowledge_bases",
    "list_external_agent_run_tool_calls",
    "list_external_agent_runs",
    "list_public_agent_conversations",
    "list_response_approvals",
    "mcp_function_name",
    "prepare_agent_run",
    "regenerate_agent_run",
    "regenerate_external_agent_run",
    "require_agent_edit",
    "resolve_agent_tool_approval",
    "resolve_external_agent_tool_approval",
    "resolve_response_approval",
    "resolve_workspace_agent_files",
    "revoke_agent_api_credential",
    "revoke_agent_permission",
    "rotate_agent_api_credential",
    "run_to_response",
    "safe_agent_error",
    "set_agent_run_feedback",
    "set_external_agent_run_feedback",
    "stream_agent_run",
    "stream_external_agent_run",
    "update_agent",
    "update_agent_embed_settings",
    "upload_public_agent_files",
    "upload_agent_avatar",
    "upload_workspace_agent_files",
    "upsert_agent_permission",
]
