"""Prepare owner-visible approvals and apply them in the Run's tool transaction."""

from datetime import datetime, timedelta

from fastapi import HTTPException

from app.application.automations import service
from app.application.workspaces.service import build_workspace_context
from app.domain.agents.approval import can_manage_automations
from app.domain.agents.service import agent_publication_from_version
from app.domain.automations import canonical_payload_hash, validate_trigger_config
from app.domain.tools.runtime import is_mailbox_tool
from app.entities.agents import AgentPublicationVersion
from app.entities.defaults import to_app_timezone, utc_now
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.identity import users
from app.schemas.automations import (
    AutomationCreateRequest,
    AutomationInputConfig,
    AutomationResponse,
    AutomationUpdateRequest,
)


def _summary(item: AutomationResponse) -> dict:
    """Never send webhook credentials, saved prompts or execution bodies to the model."""
    return {
        "id": item.id,
        "name": item.name,
        "status": item.status,
        "target_app_name": item.target_app_name,
        "target_version_number": item.target_version_number,
        **(
            {"publication_scope": item.publication_scope}
            if item.publication_scope
            else {}
        ),
        **({"is_personal_mailbox": True} if item.is_personal_mailbox else {}),
        "trigger_type": item.trigger_type,
        "trigger_config": item.trigger_config,
        "next_run_at": to_app_timezone(item.next_run_at).isoformat()
        if item.next_run_at
        else None,
        "url": f"/app/automations/{item.id}",
    }


def _check_time(arguments):
    if arguments.get("trigger_type") == "once":
        run_at = datetime.fromisoformat(arguments["trigger_config"]["run_at"])
        if run_at <= utc_now():
            raise ValueError(
                "The scheduled time has passed. Request a new future time."
            )


def _changes(arguments):
    changes = {k: arguments[k] for k in ("name", "prompt") if k in arguments}
    kind = arguments.get("trigger_type")
    fields = {
        k: arguments[k]
        for k in ("run_at", "delay_minutes", "hour", "minute", "weekdays")
        if k in arguments
    }
    if not kind and not fields and changes:
        return changes
    if kind == "once" and set(fields) == {"delay_minutes"}:
        fields = {"run_at": utc_now() + timedelta(minutes=fields["delay_minutes"])}
    expected = {
        "once": {"run_at"},
        "daily": {"hour", "minute"},
        "weekly": {"hour", "minute", "weekdays"},
    }
    if not kind or set(fields) != expected[kind]:
        raise ValueError("Supply one complete schedule or change the name or prompt.")
    try:
        config = validate_trigger_config(kind, fields)
    except (ValueError, OverflowError) as exc:
        raise ValueError("Invalid automation schedule.") from exc
    changes.update(trigger_type=kind, trigger_config=config)
    _check_time(changes)
    return changes


def _uses_mailbox(version: AgentPublicationVersion) -> bool:
    """Check the pinned tools, even when the draft has since changed."""
    if "mailbox" in version.resource_snapshot.get("integrations", {}):
        return True
    if version.resource_snapshot.get("publication_scope") != "private":
        return False
    publication = agent_publication_from_version(version, allow_private=True)
    return any(is_mailbox_tool(tool) for tool in publication.tools)


async def _preview(db, run, actor, name, arguments, settings=None):
    if name == "create_automation":
        changes = _changes(arguments)
        binding = await service._resolve_target_binding(
            db, run.workspace_id, run.agent_id, actor,
            publication_version_id=run.agent_publication_version_id,
        )
        agent, version, _, number = binding
        if not version:
            raise ValueError("Publish this Agent before scheduling it.")
        if version.resource_snapshot.get("personal_mailbox") is True:
            return {
                **changes,
                "target_app_name": agent.name,
                "is_personal_mailbox": True,
                "mailbox_hash": version.configuration_hash,
                "approval_mode": "ask_risky",
            }
        grants = await service._schedule_grants(db, version, actor, changes["trigger_type"], settings)
        return {
            **changes,
            "target_app_name": agent.name,
            "publication_version_id": version.id,
            **({"integration_hash": canonical_payload_hash(grants)} if grants else {}),
            "target_version_number": number,
            **({"uses_mailbox": True} if _uses_mailbox(version) else {}),
            "publication_scope": version.resource_snapshot.get(
                "publication_scope", "workspace"
            ),
            "approval_mode": "ask_risky",
        }

    item = await service.get_automation_detail(
        db, run.workspace_id, arguments["automation_id"], actor
    )
    preview = {
        "automation_id": item.id,
        "current_name": item.name,
        "target_app_name": item.target_app_name,
        "target_version_number": item.target_version_number,
        **({"is_personal_mailbox": True} if item.is_personal_mailbox else {}),
        "updated_at": to_app_timezone(item.updated_at).isoformat(),
        "status": item.status,
    }
    if name == "update_automation":
        changes = _changes(arguments)
        if item.trigger_type == "webhook" and changes.keys() - {"name"}:
            raise ValueError(
                "Edit webhook configuration on the automation details page."
            )
        if "prompt" in changes and item.input_config.mode != "text":
            raise ValueError("Edit structured input on the automation details page.")
        preview.update(changes)
    if name == "delete_automation":
        await service._require_idle_automation(db, item.id)
    if item.status == "completed" and name in {"pause_automation", "resume_automation"}:
        raise ValueError(
            "Completed one-time automation cannot be resumed without rescheduling."
        )
    if item.publication_version_id and (
        item.publication_scope == "private" or item.has_personal_integrations
    ):
        version = await agent_repository.get_agent_publication_version(
            db, run.workspace_id, item.publication_version_id, include_private=True
        )
        if not version or (item.publication_scope == "private" and version.published_by_user_id != actor.id):
            raise HTTPException(404, "Published agent version not found.")
        if _uses_mailbox(version):
            preview["uses_mailbox"] = True
    return preview


async def _apply(db, run, actor, name, args, settings):
    workspace = run.workspace_id
    _check_time(args)
    values = {
        key: args[key]
        for key in ("name", "trigger_type", "trigger_config")
        if key in args
    }
    if "prompt" in args:
        values["input_config"] = AutomationInputConfig(text=args["prompt"])
    if name == "create_automation":
        payload = AutomationCreateRequest(
            **values,
            target_app_id=run.agent_id,
            publication_version_id=args.get("publication_version_id"),
            approval_mode=args["approval_mode"],
        )
        return _summary(
            await service.create_automation(
                db, workspace, payload, actor, settings, commit=False,
                expected_mailbox_hash=args.get("mailbox_hash"),
                expected_integration_hash=args.get("integration_hash"),
            )
        )

    identity = args["automation_id"]
    item = await service._load_owned_automation(
        db, workspace, identity, actor, lock=True
    )
    if (
        to_app_timezone(item.updated_at).isoformat() != args["updated_at"]
        or item.status != args["status"]
    ):
        raise ValueError(
            "This automation changed after review. Refresh the list and request new approval."
        )
    if name == "delete_automation":
        await service.delete_automation(db, workspace, identity, actor, commit=False)
        return {"id": identity, "name": item.name, "deleted": True}
    if name == "pause_automation":
        result = await service.pause_automation(
            db, workspace, identity, actor, commit=False
        )
    elif name == "resume_automation":
        result = await service.resume_automation(
            db, workspace, identity, actor, settings, commit=False
        )
    elif name == "update_automation":
        result = await service.update_automation(
            db,
            workspace,
            identity,
            AutomationUpdateRequest(**values),
            actor,
            settings,
            commit=False,
        )
    else:
        raise ValueError("Unsupported automation operation.")
    return _summary(result)


async def dispatch_automation_tool(db, run, name, arguments, settings, *, preview):
    """The caller owns the transaction, including the invocation outcome."""
    if not can_manage_automations(run):
        raise HTTPException(
            403, "Automation management requires a signed-in chat."
        )
    actor = await users.get_user_by_id(db, run.consumer_id)
    if not actor or not actor.is_active:
        raise HTTPException(403, "Automation owner unavailable.")
    await build_workspace_context(db, actor, run.workspace_id)
    if name == "list_automations":
        page = await service.list_automations(
            db, run.workspace_id, actor, limit=20, offset=arguments["offset"]
        )
        return {
            "items": [_summary(item) for item in page.items],
            "total": page.total,
            "offset": page.offset,
        }
    if preview:
        return await _preview(db, run, actor, name, arguments, settings)
    return await _apply(db, run, actor, name, arguments, settings)
