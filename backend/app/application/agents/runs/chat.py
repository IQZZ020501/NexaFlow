"""Per-message chat selections. Bind names and source IDs on the server."""

from typing import Any

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.publications.service import PublishedApplicationContext
from app.domain.agent_skills.service import resolve_application_agent_skill_snapshots
from app.domain.agents.access.permissions import require_agent_view
from app.domain.agents.runtime.capabilities import GUIDE_TOOL_NAMES
from app.domain.agents.service import accessible_agent_knowledge_bases, get_agent
from app.entities.identity.user import User
from app.entities.knowledge import KnowledgeBase
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.projects import chat
from app.schemas.agent_skills.contracts import AgentSkillDefinition
from app.schemas.agents.contracts import ChatConversationReference, ChatKnowledgeBase


async def _require_chat_access(db, workspace_id, agent_id, actor):
    agent = await get_agent(db, workspace_id, agent_id)
    await require_agent_view(db, agent, actor)
    if agent.app_type != "agent":
        raise HTTPException(409, "Run workflows through the workflow run endpoint.")


async def list_chat_knowledge_bases(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    *,
    context: PublishedApplicationContext | None = None,
) -> list[ChatKnowledgeBase]:
    if context is None:
        await _require_chat_access(db, workspace_id, agent_id, actor)
        bound = (await runs.list_binding_map(db, [agent_id]))[agent_id]
        skills = await resolve_application_agent_skill_snapshots(
            db, workspace_id, agent_id
        )
        executor = actor
    else:
        if context.publication is None:
            raise HTTPException(404, "Published agent not found.")
        bound = context.publication.knowledge_base_ids
        skills = context.publication.skill_snapshots
        executor = context.publisher
    ids = list(bound)
    for skill in skills:
        ids.extend(
            AgentSkillDefinition.model_validate(skill.definition).knowledge_base_ids
        )
    bases = await accessible_agent_knowledge_bases(
        db, workspace_id, list(dict.fromkeys(ids)), executor
    )
    if actor.id != executor.id:
        bases = await accessible_agent_knowledge_bases(
            db, workspace_id, [b.id for b in bases], actor
        )
    return [ChatKnowledgeBase(id=b.id, name=b.name) for b in bases]


async def select_chat_knowledge(
    db: AsyncSession,
    workspace_id: str,
    bases: list[KnowledgeBase],
    selected: list[str],
    consumer_id: str,
    executor_id: str,
) -> list[KnowledgeBase]:
    """Narrow only after merging direct and Skill bindings, including on resume."""
    allowed = {base.id: base for base in bases}
    if selected and consumer_id != executor_id:
        user = await users.get_user_by_id(db, consumer_id)
        visible = (
            await accessible_agent_knowledge_bases(
                db, workspace_id, [key for key in selected if key in allowed], user
            )
            if user and user.is_active
            else []
        )
        allowed = {base.id: base for base in visible}
    if len(set(selected)) != len(selected) or not set(selected) <= allowed.keys():
        raise HTTPException(422, "Selected knowledge base is unavailable.")
    return [allowed[key] for key in selected]


async def list_chat_conversations(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
) -> list[ChatConversationReference]:
    await _require_chat_access(db, workspace_id, agent_id, actor)
    scope = AgentRun(
        workspace_id=workspace_id,
        agent_id=agent_id,
        access_source="console",
        consumer_id=actor.id,
        execution_user_id=actor.id,
    )
    rows = await runs.chat_reference_candidates(db, scope)
    return [
        ChatConversationReference(conversation_id=row.conversation_id, title=row.title)
        for row in rows
    ]


async def freeze_chat_references(
    db: AsyncSession,
    run: AgentRun,
    ids: list[str],
) -> list[dict[str, Any]]:
    if (
        not 1 <= len(ids) <= 3
        or len(ids) != len(set(ids))
        or run.conversation_id in ids
        or run.access_source == "public"
        and any(key.startswith(("fs:", "wx:")) for key in ids)
    ):
        raise HTTPException(422, "Referenced conversation is unavailable.")
    titles = {}
    if run.access_source == "public":
        metadata = await chat.list_conversations(
            db, run.workspace_id, run.agent_id, run.consumer_id, ids
        )
        titles = {row.conversation_id: row.title for row in metadata if row.title}
    rows = await runs.chat_reference_candidates(db, run, ids)
    selected = {}
    for row in rows:
        entry = selected.setdefault(
            row.conversation_id,
            {
                "conversation_id": row.conversation_id,
                "title": titles.get(row.conversation_id) or row.title,
                "run_ids": [],
            },
        )
        entry["run_ids"].append(row.id)
    if len(selected) != len(ids):
        raise HTTPException(422, "Referenced conversation is unavailable.")
    return [selected[key] for key in ids]


def chat_details(run: AgentRun) -> dict[str, Any]:
    skills = {
        item["version_id"]: item["name"]
        for item in run.skill_snapshots
        if item.get("name")
        and item.get("version_id")
        and not item["version_id"].startswith("integration-")
    }
    used = []
    for event in run.events:
        if event.get("type") != "tool" or event.get("status") != "succeeded":
            continue
        name = event.get("tool_name")
        if name == "load_skill":
            output = event.get("output")
            if isinstance(output, dict) and output.get("version_id") in skills:
                used.append(skills[output["version_id"]])
        elif name in GUIDE_TOOL_NAMES and event.get("tool_kind") == "builtin":
            used.append(name)
    return {
        "knowledge_scope": run.application_snapshot.get("knowledge_scope"),
        "conversation_references": [
            {"conversation_id": ref["conversation_id"], "title": ref["title"]}
            for ref in run.application_snapshot.get("conversation_references", [])
        ],
        "used_skills": list(dict.fromkeys(used)),
    }
