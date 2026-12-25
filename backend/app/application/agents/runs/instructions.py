"""Resolve prompt variables once for the caller, never the publishing account."""

import re

from fastapi import HTTPException

from app.entities.defaults import to_app_timezone, utc_now
from app.infra.db.repositories.identity import users
from app.infra.db.repositories.workspaces.repository import get_workspace_by_id

_VARIABLE = re.compile(r"\{\{\s*([a-zA-Z][a-zA-Z0-9_]{0,31})\s*\}\}")


async def resolve_instructions(
    db, instructions: str, config: dict, workspace_id: str, user_id: str | None
) -> str:
    text = instructions
    if rules := config.get("behavior_rules"):
        text += "\n\nAdditional behavior constraints: " + rules
    names = set(_VARIABLE.findall(text))
    if not names:
        return text
    values = {v["name"]: v["value"] for v in config.get("variables", [])}
    if "username" in names:
        caller = await users.get_user_by_id(db, user_id) if user_id else None
        values["username"] = caller.username if caller else ""
    if "workspace" in names:
        workspace = await get_workspace_by_id(db, workspace_id)
        values["workspace"] = workspace.name if workspace else ""
    values["current_time"] = to_app_timezone(utc_now()).isoformat(timespec="seconds")
    # Single pass: variable values are data, never another template.
    result = _VARIABLE.sub(lambda match: values.get(match[1], match[0]), text)
    if len(result) > 16000:
        raise HTTPException(422, "Expanded Agent instructions are too long.")
    return result
