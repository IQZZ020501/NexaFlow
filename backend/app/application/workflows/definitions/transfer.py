"""Round-trip Agent and Workflow drafts through their normal creation transaction."""

import asyncio

from fastapi import HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.workflows.definitions.transfer_resources import (
    export_resource_labels,
    resolve_draft_resources,
)
from app.domain.agent_skills.contracts import agent_skill_snapshot_from_payload
from app.domain.agent_skills.service import list_agent_skill_ref_map
from app.domain.agents.access.permissions import require_agent_edit
from app.domain.agents.access.publications import build_agent_configuration_snapshot
from app.domain.agents.service import create_agent, get_agent, is_agent_implicit_tool
from app.domain.applications.definitions import (
    PreparedWorkflowDraft,
    default_workflow_graph,
)
from app.domain.workflows.definitions.service import (
    prepare_workflow_resources,
    validate_workflow_resource_access,
)
from app.entities.agents import Agent
from app.entities.identity.user import User
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.platform import secrets as secret_repository
from app.infra.db.repositories.tools import repository as tools_repository
from app.infra.db.repositories.workflows import repository as workflow_repository
from app.infra.runtime.validation import normalize_name
from app.infra.security.application_file import (
    LegacyFileKeyError,
    is_legacy_application_file,
    pack_application_file,
    unpack_application_file,
)
from app.schemas.agents.contracts import AgentResponse
from app.schemas.agents.transfer import (
    ApplicationDocument,
    ApplicationDraft,
    ApplicationImportPreview,
)
from app.schemas.workflows.contracts import WorkflowGraph

_MAX_FILE_BYTES = 8 * 1024 * 1024
_INVALID_FILE = "Invalid or damaged NexaFlow application file."
_INVALID_MAPPING = "Invalid application resource mapping."


def _check_size(data: bytes) -> None:
    if len(data) > _MAX_FILE_BYTES:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE, "Application file exceeds 8 MiB."
        )


async def export_application(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    workspace_role: str | None,
) -> bytes:
    draft = await _read_draft(db, workspace_id, agent_id, actor)
    try:
        _, resources = resolve_draft_resources(draft)
    except ValueError:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, _INVALID_MAPPING
        ) from None
    draft.resource_labels = await export_resource_labels(
        db, workspace_id, actor, workspace_role, resources
    )
    data = await asyncio.to_thread(
        lambda: pack_application_file(draft.model_dump_json(by_alias=True).encode())
    )
    _check_size(data)
    return data


async def _read_file(db: AsyncSession, file: UploadFile) -> ApplicationDocument:
    if not (file.filename or "").lower().endswith(".nf"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, _INVALID_FILE)
    data = await file.read(_MAX_FILE_BYTES + 1)
    _check_size(data)
    legacy_key = None
    if is_legacy_application_file(data):
        stored = await secret_repository.get(db, "nf_file_encryption_key")
        legacy_key = stored.value if stored else None
    try:
        return await asyncio.to_thread(
            lambda: ApplicationDocument.model_validate_json(
                unpack_application_file(data, legacy_key=legacy_key)
            )
        )
    except LegacyFileKeyError:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "This encrypted file must be re-exported from the original deployment.",
        ) from None
    except ValueError:
        # Do not echo draft content from schema validation errors.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, _INVALID_FILE
        ) from None


async def preview_application_import(
    db: AsyncSession, file: UploadFile
) -> ApplicationImportPreview:
    document = await _read_file(db, file)
    try:
        _, resources = resolve_draft_resources(document)
    except ValueError:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, _INVALID_FILE
        ) from None
    draft = document.application
    return ApplicationImportPreview(
        name=draft.name,
        app_type=draft.app_type,
        model_id=draft.model_id,
        image_model_id=draft.image_model_id,
        resources=resources,
    )


async def import_application(
    db: AsyncSession,
    workspace_id: str,
    file: UploadFile,
    actor: User,
    workspace_role: str | None,
    *,
    name: str | None = None,
    model_id: str | None = None,
    image_model_id: str | None = None,
    resource_mappings: str | None = None,
) -> AgentResponse:
    document = await _read_file(db, file)
    try:
        document, _ = resolve_draft_resources(document, resource_mappings, model_id)
    except ValueError:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            _INVALID_MAPPING if resource_mappings is not None else _INVALID_FILE,
        ) from None
    draft = document.application
    if name is not None:
        draft.name = name
    if image_model_id is not None:
        draft.image_model_id = image_model_id or None
    return await _create_draft(db, workspace_id, document, actor, workspace_role)


async def _read_draft(
    db: AsyncSession, workspace_id: str, agent_id: str, actor: User
) -> ApplicationDocument:
    agent = await get_agent(db, workspace_id, agent_id)
    require_agent_edit(agent, actor)
    # Read IDs directly. The list view omits inactive bindings and aggregates
    # publication state, neither of which should affect the saved draft.
    bindings = await agent_repository.list_binding_map(db, [agent_id])
    config = {
        **build_agent_configuration_snapshot(agent),
        "app_type": agent.app_type,
        "knowledge_base_ids": bindings[agent_id],
    }
    # Object references are scoped to the original Agent, including for clones.
    config["interaction_config"].get("appearance", {}).pop("avatar_key", None)
    graph = None
    if agent.app_type == "workflow":
        definition = await workflow_repository.get_definition(
            db, workspace_id, agent_id
        )
        graph = (
            WorkflowGraph.model_validate(definition.graph)
            if definition
            else default_workflow_graph()
        )
        for node in graph.nodes:
            if node.data.type == "llm":
                node.data.config.pop("capability_tools", None)
    else:
        tools = await tools_repository.list_application_tool_reference_map(
            db, [agent_id]
        )
        skills = await list_agent_skill_ref_map(db, workspace_id, [agent_id])
        config.update(
            {
                "tools": [
                    ref
                    for ref in tools[agent_id]
                    if not is_agent_implicit_tool(workspace_id, ref.tool_id)
                ],
                "skills": skills[agent_id],
                "integrations": [
                    {"provider": provider, "operations": names}
                    for provider, names in agent.integration_operations.items()
                ],
            }
        )
    draft = ApplicationDraft.model_validate(config, from_attributes=True)
    return ApplicationDocument(
        format="nexaflow.application",
        version=1,
        application=draft,
        graph=graph,
    )


async def _create_draft(
    db: AsyncSession,
    workspace_id: str,
    document: ApplicationDocument,
    actor: User,
    workspace_role: str | None,
    *,
    saved_draft: bool = False,
) -> AgentResponse:
    draft = document.application
    graph = document.graph
    prepared = None
    if graph is not None:
        target = Agent(
            workspace_id=workspace_id, model_id=draft.model_id, app_type="workflow"
        )
        empty = (
            len(graph.nodes) == 1
            and graph.nodes[0].data.type == "start"
            and not graph.edges
        )
        try:
            # A local copy may contain unconnected nodes under active editing.
            # Imported files must be runnable graphs or a blank canvas.
            if saved_draft:
                await validate_workflow_resource_access(
                    db, target, graph, actor, workspace_role
                )
            canonical, tools, resources, _ = await prepare_workflow_resources(
                db,
                target,
                graph,
                actor,
                workspace_role,
                require_complete_graph=not (saved_draft or empty),
            )
            prepared = PreparedWorkflowDraft(
                graph=canonical,
                tools=tools,
                skills=[
                    agent_skill_snapshot_from_payload(item)
                    for item in resources.get("skills", [])
                ],
            )
        except ValueError as exc:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid workflow configuration."
            ) from exc
    return await create_agent(
        db, workspace_id, draft, actor, workspace_role, workflow_draft=prepared
    )


async def clone_application(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    workspace_role: str | None,
    name: str | None = None,
) -> AgentResponse:
    document = await _read_draft(db, workspace_id, agent_id, actor)
    base = normalize_name(name) if name else f"{document.application.name[:115]} copy"
    candidate = base
    number = 2
    while await agent_repository.agent_name_exists(db, workspace_id, candidate):
        suffix = f" {number}"
        candidate = base[: 120 - len(suffix)] + suffix
        number += 1
    document.application.name = candidate
    return await _create_draft(
        db, workspace_id, document, actor, workspace_role, saved_draft=True
    )
