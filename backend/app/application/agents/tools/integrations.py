"""Authorize the caller's personal account for the Agent's declared operations."""

from fastapi import HTTPException

from app.domain.agents.integrations import (
    connected_tools,
    consent_hash,
    matches_integration_selection,
)
from app.domain.agents.runtime import AgentRunnerError
from app.domain.tools.runtime import tool_snapshot_from_payload, tool_snapshot_payload
from app.entities.tools.integrations import AgentIntegrationConsent
from app.infra.db.repositories.tools import integrations

_INVALID_AUTHORIZATION = "Integration authorization request is no longer valid. Start a new task."


def can_connect(run):
    if (
        run.depth
        or run.parent_run_id
        or not run.consumer_id
        or not run.application_snapshot.get("interactive_tools", {}).get("integrations")
    ):
        return False
    if run.access_source == "public":
        return (
            run.configuration_source == "published"
            and bool(run.agent_publication_version_id)
            and run.requested_by_user_id is None
            and run.root_run_id == run.id
        )
    return (
        run.access_source == "console"
        and run.configuration_source == "draft"
        and run.execution_user_id == run.consumer_id == run.requested_by_user_id
    )


async def answer_integration(
    db, run, actor_id, question, answer, settings, *, connection_generation=None
):
    provider = question["integration"]
    contracts = run.application_snapshot["interactive_tools"].get("integrations", {})
    if actor_id != run.consumer_id:
        raise HTTPException(403, "Only the task owner can authorize this integration.")
    if not can_connect(run) or provider not in contracts:
        raise HTTPException(403, _INVALID_AUTHORIZATION)
    if answer == "cancel":
        return
    if answer != "connect":
        raise HTTPException(422, "Choose connect or cancel.")
    contract = contracts[provider]
    declared = question.get("operations")
    if declared is None and (
        run.access_source == "public"
        or provider in run.application_snapshot.get("resources", {}).get("integrations", {})
    ):
        raise HTTPException(403, _INVALID_AUTHORIZATION)
    if declared is not None and (
        not declared
        or declared != contract["operations"]
        or question.get("consumer_id") != actor_id
        or question.get("workspace_id") != run.workspace_id
    ):
        raise HTTPException(403, _INVALID_AUTHORIZATION)
    if provider != "mailbox" and not settings.execution_enabled:
        raise HTTPException(409, "The integration runtime changed. Start a new task.")
    connection = await integrations.connection(
        db, run.workspace_id, actor_id, provider, lock=True
    )
    if not connection:
        raise HTTPException(409, "Finish connecting this account before continuing.")
    if declared and connection_generation != connection.generation:
        raise HTTPException(409, "Integration connection has changed. Confirm the account again.")
    selection = run.application_snapshot["interactive_tools"].get("selected_integration")
    snapshots = [
        item for item in await connected_tools(db, connection, contract, settings=settings)
        if matches_integration_selection(item, selection)
    ]
    if not snapshots:
        raise HTTPException(409, "No authorized integration tools are available.")
    if declared:
        await integrations.save_agent_consent(
            db,
            AgentIntegrationConsent(
                connection.id,
                run.agent_id,
                consent_hash(connection, contract, run.application_snapshot_hash),
                operations=list(declared),
                configuration_hash=run.application_snapshot_hash,
            ),
        )
    run.checkpoint["harness"].setdefault("integration_grants", {})[provider] = {
        "question_id": question["id"],
        "tools": [tool_snapshot_payload(item) for item in snapshots],
    }


def effective_tools(run, snapshots):
    """Keep the immutable original Run snapshot and apply only committed answers."""
    harness = (run.checkpoint or {}).get("harness", {})
    grants = harness.get("integration_grants", {})
    selection = run.application_snapshot.get("interactive_tools", {}).get("selected_integration")
    if any(not matches_integration_selection(item, selection) for item in snapshots):
        raise AgentRunnerError("Invalid integration scope for this task.")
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
        contract = run.application_snapshot["interactive_tools"]["integrations"].get(provider)
        for payload in grant["tools"]:
            item = tool_snapshot_from_payload(payload)
            if (
                not contract
                or item.kind != "integration"
                or item.execution_spec.get("provider") != provider
                or not matches_integration_selection(item, selection)
                or item.bound_by_user_id != run.consumer_id
                or (
                    contract["operations"]
                    and item.execution_spec.get("operation") not in contract["operations"]
                )
            ):
                raise AgentRunnerError("Invalid integration grant for this task.")
            result.append(item)
    return result
