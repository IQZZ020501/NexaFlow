"""Personal integration scopes are portable. Account grants never are."""

from fastapi import HTTPException

from app.domain.tools.access.bindings import build_bindable_tool_snapshot
from app.domain.tools.catalog.service import canonical_definition_hash
from app.domain.tools.integrations.catalog import OPERATIONS
from app.domain.tools.integrations.guides import integration_manifest
from app.domain.tools.integrations.service import operation_spec, status
from app.entities.tools import ToolSnapshot
from app.entities.tools.integrations import (
    AgentIntegrationConsent,
    IntegrationConnection,
)
from app.infra.db.repositories.tools import integrations, repository
from app.schemas.agents.contracts import AgentIntegration


def selected_operations(
    selections: list[AgentIntegration], app_type: str
) -> dict[str, list[str]]:
    result = {}
    for item in selections:
        names = {operation["name"] for operation in OPERATIONS[item.provider]}
        if (
            app_type != "agent"
            or item.provider in result
            or len(set(item.operations)) != len(item.operations)
            or not set(item.operations) <= names
        ):
            raise HTTPException(422, "Invalid Agent integration operations.")
        result[item.provider] = sorted(item.operations)
    return result


def integration_operations(
    configured, tools: list[ToolSnapshot]
) -> dict[str, list[str]]:
    """Read old bindings as operation names without inheriting account IDs."""
    result = {provider: set(names) for provider, names in configured.items()}
    for tool in tools:
        if tool.kind == "integration":
            spec = tool.execution_spec
            if spec["provider"] not in configured:
                result.setdefault(spec["provider"], set()).add(spec["operation"])
    return {provider: sorted(names) for provider, names in result.items()}


def matches_integration_selection(
    tool: ToolSnapshot, selection: dict[str, str] | None
) -> bool:
    """A message can narrow personal tools without changing the saved consent."""
    if not selection or tool.kind != "integration":
        return True
    spec = tool.execution_spec
    return spec.get("provider") == selection["provider"] and (
        "operation" not in selection or spec.get("operation") == selection["operation"]
    )


def publication_resources(resources, configured, *, keep_owner_tools=False):
    """A shared publication pins operation definitions, never personal Tool versions."""
    operations = dict(configured)
    if not keep_owner_tools:
        for tool in resources["tools"]:
            if tool["kind"] == "integration":
                spec = tool["execution_spec"]
                if spec["provider"] not in configured:
                    operations.setdefault(spec["provider"], []).append(
                        spec["operation"]
                    )
        resources["tools"] = [
            t for t in resources["tools"] if t["kind"] != "integration"
        ]
    if operations:
        resources["integrations"] = integration_manifest(operations)
    return resources


def consent_hash(connection, contract, configuration_hash) -> str:
    return canonical_definition_hash(
        {
            "connection_id": connection.id,
            "generation": connection.generation,
            "contract": contract,
            "configuration_hash": configuration_hash,
        }
    )


def matching_consent(
    connection: IntegrationConnection,
    contract: dict,
    configuration_hash: str,
    consents: list[AgentIntegrationConsent],
) -> str | None:
    """Verify one original grant without combining separately approved scopes."""
    exact = consent_hash(connection, contract, configuration_hash)
    if any(item.scope_hash == exact for item in consents):
        # Older records without a recoverable operation list remain exact-only.
        return exact
    requested = set(contract["operations"])
    for item in consents:
        if not item.configuration_hash or not isinstance(item.operations, list):
            continue
        if not all(isinstance(op, str) for op in item.operations):
            continue
        if not requested.issubset(item.operations):
            continue
        # Reconstruct the approved scope using the current connection generation
        # and definition digest. Only the Agent's unrelated settings may differ.
        original = {**contract, "operations": item.operations}
        if consent_hash(connection, original, item.configuration_hash) == item.scope_hash:
            return item.scope_hash
    return None


async def connected_tools(db, connection, contract, *, settings=None):
    """Resolve only current, enabled operations belonging to this member's account."""
    provider = connection.provider
    workspace_id = connection.workspace_id
    actor_id = connection.user_id
    if (
        not connection.source_id
        or (await status(db, workspace_id, actor_id, provider, settings=settings))[
            "status"
        ]
        != "connected"
    ):
        raise HTTPException(409, "Finish connecting this account before continuing.")
    if contract["digest"] != integration_manifest({provider: []})[provider]["digest"]:
        raise HTTPException(409, "The integration runtime changed. Start a new task.")
    rows = await repository.list_tool_catalog_rows(
        db, workspace_id, actor_id, source_id=connection.source_id
    )
    operations = {item["name"]: item for item in OPERATIONS[provider]}
    snapshots = []
    for tool, source, version, policy, _grant in rows:
        if (
            not version
            or not policy
            or policy.approval == "disabled"
            or "console" not in policy.allowed_access_sources
            or tool.kind != "integration"
            or source.kind != "integration"
            or tool.created_by_user_id != actor_id
            or source.created_by_user_id != actor_id
            or (
                contract["operations"] and tool.stable_key not in contract["operations"]
            )
        ):
            continue
        spec = version.execution_spec
        operation = operations.get(tool.stable_key)
        if (
            not operation
            or spec != operation_spec(connection, tool.stable_key)
            or version.input_schema != operation["input_schema"]
            or version.description != operation["description"]
            or version.definition_hash
            != canonical_definition_hash(
                {"operation": operation, "execution_spec": spec}
            )
        ):
            raise HTTPException(409, "Sync the integration tools before continuing.")
        snapshots.append(
            build_bindable_tool_snapshot(tool, source, version, policy, actor_id)
        )
    if not snapshots:
        raise HTTPException(409, "No authorized integration tools are available.")
    return snapshots


async def authorized_integrations(
    db,
    workspace_id,
    agent_id,
    user_id,
    contracts,
    configuration_hash,
    *,
    pins=None,
    settings=None,
):
    """A schedule may only reuse the exact consents held when it was configured."""
    snapshots = []
    grants = {}
    for provider, contract in contracts.items():
        if not contract["operations"] or (pins is not None and provider not in pins):
            continue
        connection = await integrations.connection(db, workspace_id, user_id, provider)
        if not connection:
            continue
        consents = await integrations.list_agent_consents(
            db, connection.id, agent_id,
            scope_hash=pins[provider] if pins is not None else None,
        )
        scope_hash = matching_consent(connection, contract, configuration_hash, consents)
        if not scope_hash:
            continue
        try:
            tools = await connected_tools(db, connection, contract, settings=settings)
        except HTTPException as exc:
            if exc.status_code not in {409, 422}:
                raise
            # Missing or stale accounts can reconnect without blocking ordinary chat.
            continue
        snapshots.extend(tools)
        grants[provider] = scope_hash
    if pins is not None and grants != pins:
        raise HTTPException(
            409, "Integration connection has changed. Confirm the account again."
        )
    return snapshots, grants
