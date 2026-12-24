"""Canonical immutable Agent publication snapshots."""

import hashlib
import json
from dataclasses import dataclass, field
from typing import Any

from app.domain.tools.runtime import (
    tool_snapshot_from_payload,
    tool_snapshot_payload,
)
from app.entities.agent_skills import AgentSkillSnapshot
from app.entities.agents import Agent
from app.entities.tools import ToolSnapshot
from app.schemas.agents.contracts import AgentInteractionConfig

AGENT_PUBLICATION_SCHEMA_VERSION = 1
# Older servers must reject owner-only versions instead of serving them
# through their workspace-wide publication resolver.
PRIVATE_PUBLICATION_SCHEMA_VERSION = 2


@dataclass(frozen=True)
class AgentPublication:
    name: str
    description: str
    instructions: str
    model_id: str
    knowledge_base_ids: list[str]
    tools: list[ToolSnapshot]
    interaction_config: dict[str, Any]
    legacy_mcp_tools: list[dict[str, str]] = field(default_factory=list)
    skill_snapshots: list[AgentSkillSnapshot] = field(default_factory=list)

    @property
    def mcp_tools(self) -> list[dict[str, str]]:
        """Temporary projection for legacy Run readers during the migration window."""
        return self.legacy_mcp_tools or [
            {
                "server_id": str(tool.execution_spec["server_id"]),
                "tool_name": str(tool.execution_spec["tool_name"]),
            }
            for tool in self.tools
            if tool.kind == "mcp"
            and "server_id" in tool.execution_spec
            and "tool_name" in tool.execution_spec
        ]


def normalized_interaction_config(value: dict[str, Any]) -> dict[str, Any]:
    return AgentInteractionConfig.model_validate(value).model_dump(mode="json")


def build_agent_configuration_snapshot(agent: Agent) -> dict[str, Any]:
    snapshot = {
        "name": agent.name,
        "description": agent.description,
        "instructions": agent.instructions,
        "model_id": agent.model_id,
        "interaction_config": normalized_interaction_config(agent.interaction_config),
    }
    if agent.image_model_id:
        # Optional selection: it is frozen only once an Agent picks an image
        # model, so Agents that rely on the workspace image model keep their
        # published configuration hash.
        snapshot["image_model_id"] = agent.image_model_id
    return snapshot


def build_agent_resource_snapshot(
    knowledge_base_ids: list[str],
    tools: list[ToolSnapshot],
    skill_snapshots: list[AgentSkillSnapshot] | None = None,
) -> dict[str, Any]:
    if len(set(knowledge_base_ids)) != len(knowledge_base_ids):
        raise ValueError("Agent knowledge base references must be unique.")
    effective_knowledge_base_ids = set(knowledge_base_ids)
    for skill in skill_snapshots or []:
        skill_knowledge_ids = skill.definition.get("knowledge_base_ids", [])
        if not isinstance(skill_knowledge_ids, list) or not all(
            isinstance(item, str) and item for item in skill_knowledge_ids
        ):
            raise ValueError("Agent Skill knowledge references are invalid.")
        effective_knowledge_base_ids.update(skill_knowledge_ids)
    normalized_knowledge_base_ids = sorted(effective_knowledge_base_ids)
    if len({tool.tool_id for tool in tools}) != len(tools):
        raise ValueError("Agent Tool references must be unique.")
    return {
        "knowledge_base_ids": normalized_knowledge_base_ids,
        "tools": [
            tool_snapshot_payload(tool)
            for tool in sorted(tools, key=lambda item: (item.tool_id, item.version_id))
        ],
        "skills": [
            {
                "schema_version": skill.schema_version,
                "skill_id": skill.skill_id,
                "version_id": skill.version_id,
                "version_number": skill.version_number,
                "name": skill.name,
                "description": skill.description,
                "definition": skill.definition,
                "definition_hash": skill.definition_hash,
                "bound_by_user_id": skill.bound_by_user_id,
            }
            for skill in sorted(
                skill_snapshots or [],
                key=lambda item: (item.skill_id, item.version_id),
            )
        ],
    }


def agent_publication_hash(
    configuration_snapshot: dict[str, Any],
    resource_snapshot: dict[str, Any],
) -> str:
    encoded = json.dumps(
        {
            "schema_version": (
                PRIVATE_PUBLICATION_SCHEMA_VERSION
                if isinstance(resource_snapshot, dict)
                and resource_snapshot.get("publication_scope") == "private"
                else AGENT_PUBLICATION_SCHEMA_VERSION
            ),
            "configuration": configuration_snapshot,
            "resources": resource_snapshot,
        },
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def publication_from_snapshots(
    configuration_snapshot: dict[str, Any],
    resource_snapshot: dict[str, Any],
) -> AgentPublication:
    try:
        tools = [
            tool_snapshot_from_payload(item)
            for item in resource_snapshot.get("tools", [])
        ]
        return AgentPublication(
            name=str(configuration_snapshot["name"]),
            description=str(configuration_snapshot.get("description", "")),
            instructions=str(configuration_snapshot["instructions"]),
            model_id=str(configuration_snapshot["model_id"]),
            knowledge_base_ids=[
                str(item) for item in resource_snapshot.get("knowledge_base_ids", [])
            ],
            tools=tools,
            interaction_config=normalized_interaction_config(
                configuration_snapshot.get("interaction_config", {})
            ),
            skill_snapshots=[
                _skill_snapshot_from_payload(item)
                for item in resource_snapshot.get("skills", [])
            ],
        )
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("Agent publication snapshot is invalid.") from exc


def _skill_snapshot_from_payload(payload: dict[str, Any]) -> AgentSkillSnapshot:
    from app.domain.agent_skills.contracts import agent_skill_snapshot_from_payload

    return agent_skill_snapshot_from_payload(payload)


__all__ = [
    "AGENT_PUBLICATION_SCHEMA_VERSION",
    "PRIVATE_PUBLICATION_SCHEMA_VERSION",
    "AgentPublication",
    "agent_publication_hash",
    "build_agent_configuration_snapshot",
    "build_agent_resource_snapshot",
    "normalized_interaction_config",
    "publication_from_snapshots",
]
