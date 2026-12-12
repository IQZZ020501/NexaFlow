"""Bind personal CLI tools to a single interactive Run after explicit consent."""

from fastapi import HTTPException

from app.domain.agents.runtime import AgentRunnerError
from app.domain.tools.access.bindings import build_bindable_tool_snapshot
from app.domain.tools.catalog.service import canonical_definition_hash
from app.domain.tools.integrations.catalog import OPERATIONS
from app.domain.tools.integrations.guides import integration_manifest
from app.domain.tools.integrations.service import operation_spec, status
from app.domain.tools.runtime import tool_snapshot_from_payload, tool_snapshot_payload
from app.infra.db.repositories.tools import integrations, repository


def can_connect(run):
    return (
        not run.depth
        and run.access_source == "console"
        and run.configuration_source == "draft"
        and run.execution_user_id == run.consumer_id == run.requested_by_user_id
        and bool(
            run.application_snapshot.get("interactive_tools", {}).get("integrations")
        )
    )


async def answer_integration(db, run, actor_id, question, answer, settings):
    provider = question["integration"]
    contracts = run.application_snapshot["interactive_tools"].get("integrations", {})
    if (
        not can_connect(run)
        or actor_id != run.execution_user_id
        or provider not in contracts
    ):
        raise HTTPException(403, "Only the task owner can authorize this integration.")
    if answer == "cancel":
        return
    if answer != "connect":
        raise HTTPException(422, "Choose connect or cancel.")
    contract = contracts[provider]
    if (
        not settings.execution_enabled
        or contract["digest"] != integration_manifest({})[provider]["digest"]
    ):
        raise HTTPException(409, "The integration runtime changed. Start a new task.")
    connection = await integrations.connection(
        db, run.workspace_id, actor_id, provider, lock=True
    )
    if (
        not connection
        or not connection.source_id
        or (await status(db, run.workspace_id, actor_id, provider))["status"]
        != "connected"
    ):
        raise HTTPException(409, "Finish connecting this account before continuing.")
    rows = await repository.list_tool_catalog_rows(
        db, run.workspace_id, actor_id, source_id=connection.source_id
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
        snapshot = build_bindable_tool_snapshot(tool, source, version, policy, actor_id)
        snapshots.append(tool_snapshot_payload(snapshot))
    if not snapshots:
        raise HTTPException(409, "No authorized integration tools are available.")
    run.checkpoint["harness"].setdefault("integration_grants", {})[provider] = {
        "question_id": question["id"],
        "tools": snapshots,
    }


def effective_tools(run, snapshots):
    """Keep the immutable original Run snapshot and apply only committed answers."""
    harness = (run.checkpoint or {}).get("harness", {})
    grants = harness.get("integration_grants", {})
    if not grants:
        return snapshots
    answered = {
        (q["id"], q.get("integration"))
        for q in harness.get("questions", [])
        if q.get("answer") == "connect"
    }
    result = [
        item
        for item in snapshots
        if item.kind != "integration" or item.execution_spec["provider"] not in grants
    ]
    for provider, grant in grants.items():
        if not can_connect(run) or (grant["question_id"], provider) not in answered:
            raise AgentRunnerError("Missing integration consent for this task.")
        for payload in grant["tools"]:
            item = tool_snapshot_from_payload(payload)
            if (
                item.kind != "integration"
                or item.execution_spec.get("provider") != provider
                or item.bound_by_user_id != run.execution_user_id
            ):
                raise AgentRunnerError("Invalid integration grant for this task.")
            result.append(item)
    return result
