from fastapi import HTTPException
from jsonschema import Draft202012Validator
from jsonschema.exceptions import SchemaError, ValidationError

from app.domain.audit.services import record_audit_log
from app.domain.tools.catalog.service import (
    list_mcp_catalog_leaves,
    reconcile_mcp_discovery,
)
from app.domain.tools.mcp.agent_calls import (
    agent_call_options,
    default_timeout,
    eligible_for_delegation,
)
from app.domain.tools.mcp.service import get_mcp_server
from app.domain.tools.mcp.task_contract import apply_task_contracts
from app.domain.tools.runtime import build_tool_snapshot
from app.infra.db.repositories.tools import mcp as repository
from app.infra.db.repositories.tools import repository as tools
from app.infra.db.repositories.workspaces import repository as workspaces


async def configuration(db, workspace_id, server_id, actor, role):
    server = await get_mcp_server(db, workspace_id, server_id, actor, role)
    return {
        "tools": [item["name"] for item in server.tools],
        "contracts": server.long_task_contracts,
    }


async def configure(db, workspace_id, server_id, actor, role, payload):
    await workspaces.lock_workspace(db, workspace_id)
    server = await get_mcp_server(db, workspace_id, server_id, actor, role)
    if server.transport not in {"streamable_http", "sse"}:
        raise HTTPException(
            422, "Durable remote jobs require a remote HTTP MCP source."
        )
    by_name = {item["name"]: item for item in server.tools}
    for submit, contract in payload.contracts.items():
        controls = [contract.status_tool, contract.result_tool, contract.cancel_tool]
        if (
            submit not in by_name
            or any(name in payload.contracts for name in controls)
            or any(name not in by_name for name in controls)
        ):
            raise HTTPException(
                422,
                "Long-task tools must exist in the same source and use distinct operations.",
            )
        for name in controls:
            try:
                schema = (
                    by_name[name].get("input_schema")
                    or by_name[name].get("inputSchema")
                    or {}
                )
                Draft202012Validator.check_schema(schema)
                Draft202012Validator(schema).validate(
                    {
                        "request_id": "nexaflow-contract-check",
                        "task_id": "task-contract-check",
                    }
                )
                Draft202012Validator(schema).validate(
                    {"request_id": "nexaflow-contract-check", "task_id": None}
                )
            except (SchemaError, ValidationError) as exc:
                raise HTTPException(
                    422, "Control tools must accept request_id and a nullable task_id."
                ) from exc
    server.long_task_contracts = payload.model_dump()["contracts"]
    definitions = apply_task_contracts(server.tools, server.long_task_contracts)
    sources = await tools.list_mcp_tool_sources(db, workspace_id, server.id)
    if not sources:
        raise HTTPException(404, "MCP source is unavailable.")
    source = sources[0]
    await reconcile_mcp_discovery(db, server, source, definitions)
    server.tools = definitions
    await repository.save_mcp_server(db, server)
    await db.commit()
    return await configuration(db, workspace_id, server_id, actor, role)


async def _ordinary_tools(db, server, actor):
    leaves = await list_mcp_catalog_leaves(
        db, server.workspace_id, server.id, available_only=True
    )
    return [
        build_tool_snapshot(leaf.tool, leaf.source, leaf.version, leaf.policy, actor.id)
        for leaf in leaves
        if leaf.policy
        and leaf.policy.tool_version_id == leaf.version.id
        and leaf.policy.definition_hash == leaf.version.definition_hash
        and not leaf.version.execution_spec.get("long_task")
    ]


def _call_response(server, tool, settings):
    name = tool.execution_spec["tool_name"]
    saved = server.agent_call_settings.get(tool.version_id, {})
    return {
        "version_id": tool.version_id,
        "policy_revision": tool.policy_revision,
        "name": name,
        "timeout_seconds": saved.get("timeout_seconds"),
        "default_timeout_seconds": default_timeout(name)
        or min(
            settings.agent_tool_timeout_seconds, settings.mcp_request_timeout_seconds
        ),
        "can_delegate": eligible_for_delegation(tool),
        "subagent_read": agent_call_options(server, tool).get("subagent_read", False),
    }


async def agent_calls(db, workspace_id, server_id, actor, role, settings):
    server = await get_mcp_server(db, workspace_id, server_id, actor, role)
    return [
        _call_response(server, tool, settings)
        for tool in await _ordinary_tools(db, server, actor)
    ]


async def configure_agent_call(
    db, workspace_id, server_id, actor, role, settings, payload
):
    await workspaces.lock_workspace(db, workspace_id)
    server = await get_mcp_server(db, workspace_id, server_id, actor, role)
    if server.transport not in {"streamable_http", "sse"}:
        raise HTTPException(422, "MCP stdio transport is no longer supported.")
    current = {t.version_id: t for t in await _ordinary_tools(db, server, actor)}
    tool = current.get(payload.version_id)
    if not tool or tool.policy_revision != payload.policy_revision:
        raise HTTPException(409, "Tool definition changed.")
    if payload.subagent_read and not eligible_for_delegation(tool):
        raise HTTPException(
            422, "This MCP tool is not eligible for read-only delegation."
        )
    options = {}
    if payload.timeout_seconds is not None:
        options["timeout_seconds"] = payload.timeout_seconds
    if payload.subagent_read:
        options["subagent_policy_revision"] = tool.policy_revision
    saved = {k: v for k, v in server.agent_call_settings.items() if k in current}
    if options:
        saved[tool.version_id] = options
    else:
        saved.pop(tool.version_id, None)
    server.agent_call_settings = saved
    await repository.save_mcp_server(db, server)
    record_audit_log(
        db,
        actor,
        "mcp_tool.agent_call.update",
        "mcp_server",
        server.id,
        server.name,
        {"tool_id": tool.tool_id, **payload.model_dump()},
        workspace_id=workspace_id,
    )
    await db.commit()
    return _call_response(server, tool, settings)


__all__ = [
    "agent_calls",
    "configure_agent_call",
    "configuration",
    "configure",
]
