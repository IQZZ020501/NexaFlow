"""Select only explicit draft bindings for preview and cross-workspace remapping."""

from typing import Any

from fastapi import HTTPException
from pydantic import TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.agent_skills.service import get_visible_skill
from app.domain.agents.access.permissions import require_agent_view
from app.domain.agents.service import get_agent
from app.domain.knowledge.service import RESOURCE_TYPE, effective_permission
from app.domain.models.access import can_use_model
from app.domain.tools.catalog.service import list_tool_catalog
from app.entities.identity.user import User
from app.infra.db.repositories.knowledge import bases
from app.infra.db.repositories.models.registry import get_registered_model_by_id
from app.schemas.agents.transfer import (
    ApplicationDocument,
    ApplicationResource,
    ResourceKind,
    ResourceMapping,
)

_MAPPINGS = TypeAdapter(list[ResourceMapping])
_Key = tuple[ResourceKind, str, str | None]


async def export_resource_labels(
    db: AsyncSession,
    workspace_id: str,
    actor: User,
    workspace_role: str | None,
    resources: list[ApplicationResource],
) -> dict[str, str]:
    """Include names visible to the exporter, never resource definitions or credentials."""
    labels: dict[str, str] = {}
    knowledge = [ref.id for ref in resources if ref.kind == "knowledge_base"]
    if knowledge:
        rows = await bases.list_knowledge_bases_with_user_grants(
            db, workspace_id, knowledge, actor.id, RESOURCE_TYPE
        )
        for base, grant in rows:
            if effective_permission(base, actor, grant) in {"view", "edit"}:
                labels[f"knowledge_base:{base.id}"] = base.name
    tools = {ref.id for ref in resources if ref.kind == "tool"}
    if tools:
        for item in await list_tool_catalog(db, workspace_id, actor, workspace_role):
            if item.tool.id in tools and item.access.can_view:
                labels[f"tool:{item.tool.id}"] = item.tool.function_name
    for ref in resources:
        key = f"{ref.kind}:{ref.id}"
        try:
            if ref.kind == "skill":
                skill, _ = await get_visible_skill(
                    db, workspace_id, ref.id, actor, workspace_role
                )
                labels[key] = skill.name
            elif ref.kind == "agent":
                agent = await get_agent(db, workspace_id, ref.id)
                await require_agent_view(db, agent, actor)
                labels[key] = agent.name
            elif ref.kind in {"llm", "reranker", "stt", "stt_realtime"}:
                model = await get_registered_model_by_id(db, ref.id)
                if (
                    model
                    and model.workspace_id == workspace_id
                    and can_use_model(model, actor.id)
                ):
                    labels[key] = model.name
        except HTTPException as exc:
            # A stale binding should still be replaceable on the destination.
            if exc.status_code not in {403, 404}:
                raise
    return labels


def resolve_draft_resources(
    document: ApplicationDocument,
    mappings: str | None = None,
    model_id: str | None = None,
) -> tuple[ApplicationDocument, list[ApplicationResource]]:
    """Use the same fields for preview and import, never rewrite prompts or arguments."""
    replacements: dict[_Key, ResourceMapping] = {}
    if mappings is not None:
        for item in _MAPPINGS.validate_json(mappings):
            key = item.kind, item.source_id, item.source_version_id
            if key in replacements:
                raise ValueError("Duplicate source resource.")
            replacements[key] = item

    references: dict[_Key, ApplicationResource] = {}

    def resolve(
        kind: ResourceKind, identifier: str, version: str | None = None
    ) -> ResourceMapping | None:
        key = kind, identifier, version
        if key not in references:
            references[key] = ApplicationResource(
                kind=kind,
                id=identifier,
                version_id=version,
                label=document.resource_labels.get(f"{kind}:{identifier}")
                or node_title,
            )
        return replacements.get(key)

    def single(kind: ResourceKind, identifier: Any) -> str:
        if not isinstance(identifier, str):
            raise ValueError("Expected a resource ID.")
        mapping = resolve(kind, identifier)
        return mapping.target_id if mapping else identifier

    def versioned(kind: ResourceKind, ref: Any) -> None:
        id_field = f"{kind}_id"
        version_field = "agent_version_id" if kind == "agent" else "version_id"
        if (
            not isinstance(ref, dict)
            or not isinstance(ref.get(id_field), str)
            or not isinstance(ref.get(version_field), str)
        ):
            raise ValueError("Expected a versioned resource.")
        mapping = resolve(kind, ref[id_field], ref[version_field])
        if mapping:
            ref[id_field] = mapping.target_id
            ref[version_field] = mapping.target_version_id

    def bindings(config: dict[str, Any]) -> None:
        for field in ("tools", "skills"):
            items = config.get(field, [])
            if not isinstance(items, list):
                raise ValueError("Expected a binding list.")
            for ref in items:
                versioned("tool" if field == "tools" else "skill", ref)

    def knowledge(config: dict[str, Any]) -> None:
        if config.get("knowledge_base_id"):
            config["knowledge_base_id"] = single(
                "knowledge_base", config["knowledge_base_id"]
            )
        if "knowledge_base_ids" in config:
            ids = config["knowledge_base_ids"]
            if not isinstance(ids, list):
                raise ValueError("Expected knowledge base IDs.")
            config["knowledge_base_ids"] = [
                single("knowledge_base", item) for item in ids
            ]

    payload = document.model_dump(by_alias=True)
    node_title = None
    draft = payload["application"]
    bindings(draft)
    knowledge(draft)
    interaction = draft["interaction_config"]
    if speech := interaction.get("stt_model_id"):
        interaction["stt_model_id"] = single(
            "stt_realtime" if interaction.get("stt_type") == "REALTIME" else "stt", speech
        )
    if child := interaction.get("subagent_model_id"):
        interaction["subagent_model_id"] = (
            model_id or child if child == draft["model_id"] else single("llm", child)
        )
    for node in (payload["graph"] or {}).get("nodes", []):
        node_title = node["data"]["title"]
        kind = node["data"]["type"]
        config = node["data"]["config"]
        if kind in {"llm", "classifier"}:
            if config.get("model_id") == draft["model_id"]:
                config["model_id"] = model_id or draft["model_id"]
            elif config.get("model_id"):
                config["model_id"] = single("llm", config["model_id"])
            if kind == "llm":
                bindings(config)
        elif kind == "reranker-node" and config.get("reranker_model_id"):
            config["reranker_model_id"] = single(
                "reranker", config["reranker_model_id"]
            )
        elif kind == "knowledge":
            knowledge(config)
            # Older drafts may also cache the original dataset IDs. They
            # are not another source of bindings or a reason to modify text.
            if replacements and config.get("source_dataset_id_list"):
                cached = config["source_dataset_id_list"]
                if not isinstance(cached, list) or any(
                    not isinstance(item, str) for item in cached
                ):
                    raise ValueError("Expected dataset IDs.")
                config["source_dataset_id_list"] = [
                    replacement.target_id
                    if (replacement := replacements.get(("knowledge_base", item, None)))
                    else item
                    for item in cached
                ]
        elif kind == "agent" and config.get("agent_id"):
            versioned("agent", config)
        elif kind == "tool" and config.get("tool"):
            versioned("tool", config["tool"])

    if replacements.keys() - references.keys():
        raise ValueError("Unknown source resource.")
    if model_id is not None:
        draft["model_id"] = model_id
    if replacements or model_id is not None:
        document = ApplicationDocument.model_validate(payload)
    return document, list(references.values())
