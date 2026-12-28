from collections.abc import AsyncIterator
from typing import Any

from fastapi import HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.publications.service import (
    ExternalAccessSource,
    PublishedApplicationContext,
    get_published_workflow_context,
    get_workspace_published_workflow_context,
    is_embed_consumer,
)
from app.application.uploads.service import (
    api_uploads,
    published_interaction_config,
    resolve_public_workflow_files,
)
from app.application.workflows.runs.service import (
    create_workflow_run,
    regenerate_workflow_run_from_source,
    resolve_workflow_run_tool_approval,
    resume_workflow_form,
    stream_workflow_run,
    update_run_feedback,
    workflow_pending_form,
    workflow_run_response,
)
from app.domain.agents.approval import is_responses_run
from app.domain.agents.models import agent_run_display_status
from app.domain.agents.runtime import safe_event_value
from app.domain.applications.admission import waiting_state
from app.domain.models.errors import safe_provider_status_error
from app.entities.identity.user import User
from app.entities.runs import AgentRun
from app.entities.workflows import WorkflowRunDetail
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.projects import chat as chat_repository
from app.infra.db.repositories.workflows import repository as workflow_repository
from app.infra.security.agent_rate_limit import (
    AgentRateLimitExceeded,
    AgentRateLimitUnavailable,
    enforce_external_agent_rate_limit,
)
from app.schemas.workflows.contracts import (
    ExternalWorkflowProgressEventResponse,
    ExternalWorkflowRunCreateRequest,
    ExternalWorkflowRunListResponse,
    ExternalWorkflowRunResponse,
    PublicWorkflowConversationListResponse,
    PublicWorkflowConversationResponse,
    PublicWorkflowProfileResponse,
    WorkflowApiDocumentationResponse,
    WorkflowFormSubmitRequest,
    WorkflowGraph,
    WorkflowNodeProgressResponse,
    WorkflowRunCreateRequest,
)

# Only fixed diagnostics can be shared with callers. Arbitrary node exceptions
# can contain private configuration, rendered inputs or external service data.
_PUBLIC_FAILURES = frozenset({
    "Run queue wait deadline exceeded.",
    "Workspace monthly token quota exceeded.",
    "Workflow deadline exceeded.",
    "Workflow step limit exceeded.",
    "Workflow model token budget exceeded.",
    "Workflow model tool call limit reached.",
    "Workflow node output exceeds 256 KiB.",
    "Workflow output exceeds 256 KiB.",
    "Workflow model request failed.",
    "Workflow model request timed out.",
    "Workflow model is unavailable.",
    "Workflow reranker model is unavailable.",
    "Workflow knowledge base is unavailable.",
    "Workflow knowledge search failed.",
    "Workflow document content is unavailable.",
    "Workflow condition did not match a branch.",
    "Workflow HTTP domain is not allowed.",
    "Workflow HTTP request failed.",
    "Workflow HTTP response is invalid.",
    "Workflow HTTP response exceeds 128 KiB.",
    "Workflow HTTP write outcome is unknown.",
    "Workflow HTTP request exceeds its limit.",
    "Workflow HTTP query parameters must be scalar.",
    "Model request failed.",
    "Model response was invalid.",
    "Model context window exceeded.",
    "Agent model response timed out.",
    "Agent run timed out.",
    "Tool invocation deadline expired.",
    "Tool outcome is uncertain. Check the external service before retrying.",
})


def _public_failure(error: object, fallback: str) -> str:
    if not isinstance(error, str):
        return fallback
    if error in _PUBLIC_FAILURES:
        return error
    return safe_provider_status_error(error) or fallback


def _external_error(status_value: str, error: str | None = None) -> str | None:
    if status_value == "failed":
        return _public_failure(error, "Workflow run failed.")
    if status_value == "cancelled":
        return "Workflow run was cancelled."
    return None


def _progress_id(event: dict[str, Any]) -> str:
    return f"workflow-node-{event.get('node_id', '')}"


def _node_title(detail: Any, node_id: str) -> str | None:
    graph = getattr(detail, "graph_snapshot", None) or {}
    nodes = graph.get("nodes") if isinstance(graph, dict) else None
    if not isinstance(nodes, list):
        return None
    for node in nodes:
        if not isinstance(node, dict) or node.get("id") != node_id:
            continue
        data = node.get("data")
        title = data.get("title") if isinstance(data, dict) else None
        if isinstance(title, str) and title.strip():
            return title.strip()
    return None


async def list_workflow_node_progress(
    db: AsyncSession, detail: WorkflowRunDetail
) -> list[WorkflowNodeProgressResponse]:
    """Use the authorized run's frozen graph for historical node names."""
    nodes = await workflow_repository.list_node_progress(
        db, detail.workspace_id, detail.run_id
    )
    return [
        WorkflowNodeProgressResponse(**node, node_title=_node_title(detail, node["node_id"]))
        for node in nodes
    ]


def _safe_progress_value(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    sanitized = safe_event_value(
        value,
        max_string_chars=None,
        max_list_items=None,
    )
    return sanitized if isinstance(sanitized, dict) else {}


def _progress_result(status: str, error: object, outputs: Any) -> dict[str, Any]:
    values = _safe_progress_value(outputs)
    message = None
    if status == "failed":
        message = _public_failure(error, "Workflow node failed.")
        # Retry and error-branch events also carry the exception in outputs.
        if "error" in values:
            values["error"] = message
    return {"error": message, "outputs": values}


def _external_progress(
    execution: Any,
    detail: Any = None,
) -> ExternalWorkflowProgressEventResponse:
    node_id = str(getattr(execution, "node_id", "") or "")
    return ExternalWorkflowProgressEventResponse(
        id=execution.id,
        node_id=node_id,
        node_title=_node_title(detail, node_id) if detail is not None else None,
        node_type=execution.node_type,
        status=execution.status,
        duration_ms=execution.duration_ms,
        inputs=_safe_progress_value(getattr(execution, "inputs", {})),
        **_progress_result(
            execution.status, getattr(execution, "error", None), getattr(execution, "outputs", {})
        ),
    )


def _external_run_response(
    run: AgentRun,
    detail,
    progress: list[ExternalWorkflowProgressEventResponse] | None = None,
) -> ExternalWorkflowRunResponse:
    """
    Build an external workflow run response from run details and optional progress events.
    
    Parameters:
    	run (AgentRun): The workflow run to serialize.
    	detail: The run's input and output details.
    	progress (list[ExternalWorkflowProgressEventResponse] | None): Progress events to include.
    
    Returns:
    	ExternalWorkflowRunResponse: The serialized run status, timestamps, inputs, outputs, progress, pending form, and feedback.
    """
    display_status = agent_run_display_status(run.status)
    return ExternalWorkflowRunResponse(
        id=run.id,
        conversation_id=run.conversation_id,
        regenerated_from_run_id=run.regenerated_from_run_id,
        inputs=detail.inputs,
        outputs=detail.outputs if display_status == "succeeded" else {},
        status=display_status,
        waiting=waiting_state(run),
        error=_external_error(display_status, run.last_error),
        progress=progress or [],
        created_at=run.created_at,
        started_at=run.started_at,
        finished_at=run.finished_at,
        updated_at=run.updated_at,
        pending_form=workflow_pending_form(run),
        feedback=run.feedback,
        feedback_updated_at=run.feedback_updated_at,
    )


def _external_run_from_payload(payload: dict[str, Any]) -> ExternalWorkflowRunResponse:
    """
    Create an external workflow run response from a payload.
    
    Parameters:
        payload (dict[str, Any]): Run data containing identifiers, timestamps, status, inputs, outputs, and optional feedback or form information.
    
    Returns:
        ExternalWorkflowRunResponse: The external representation of the workflow run.
    """
    return ExternalWorkflowRunResponse(
        id=str(payload["id"]),
        conversation_id=str(payload.get("conversation_id") or ""),
        regenerated_from_run_id=payload.get("regenerated_from_run_id"),
        inputs=payload.get("inputs") or {},
        outputs=payload.get("outputs") or {},
        status=str(payload.get("status") or ""),
        waiting=payload.get("waiting"),
        error=_external_error(
            str(payload.get("status") or ""), payload.get("last_error") or payload.get("error")
        ),
        progress=[],
        created_at=payload["created_at"],
        started_at=payload.get("started_at"),
        finished_at=payload.get("finished_at"),
        updated_at=payload["updated_at"],
        pending_form=payload.get("pending_form"),
        tool_calls=payload.get("tool_calls", []),
        feedback=payload.get("feedback"),
        feedback_updated_at=payload.get("feedback_updated_at"),
    )


async def _rate_limit(settings: Settings, workflow_id: str, source: ExternalAccessSource, consumer_id: str) -> None:
    try:
        await enforce_external_agent_rate_limit(settings, workflow_id, source, consumer_id)
    except AgentRateLimitExceeded as exc:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Workflow run rate limit exceeded.",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    except AgentRateLimitUnavailable as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Workflow run service is temporarily unavailable.",
        ) from exc


async def get_public_workflow_profile(
    db: AsyncSession,
    workflow_id: str,
    user: User,
) -> PublicWorkflowProfileResponse:
    context = await get_workspace_published_workflow_context(db, workflow_id, user)
    publication = context.publication
    return PublicWorkflowProfileResponse(
        id=context.agent.id,
        name=publication.name if publication else context.agent.name,
        description=publication.description if publication else context.agent.description,
        interaction_config=published_interaction_config(context),
    )


async def get_workflow_api_documentation(
    db: AsyncSession,
    context: PublishedApplicationContext,
) -> WorkflowApiDocumentationResponse:
    return WorkflowApiDocumentationResponse(
        workflow_id=context.agent.id,
        workflow_name=(
            context.publication.name if context.publication else context.agent.name
        ),
        base_path="/v1",
        interaction_config=published_interaction_config(context),
    )


async def _external_run(
    db: AsyncSession,
    workflow_id: str,
    run_id: str,
    source: ExternalAccessSource,
    consumer_id: str,
    *,
    responses: bool = False,
) -> tuple[AgentRun, Any]:
    await get_published_workflow_context(db, workflow_id)
    run = await agent_repository.get_agent_run_by_id(db, run_id)
    if (
        run is None
        or run.agent_id != workflow_id
        or run.access_source != source
        or run.consumer_id != consumer_id
        or is_responses_run(run) != responses
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workflow run not found.")
    detail = await workflow_repository.get_run_detail(db, run_id)
    if detail is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workflow run not found.")
    return run, detail


async def create_external_workflow_run(
    db: AsyncSession,
    context: PublishedApplicationContext,
    source: ExternalAccessSource,
    consumer_id: str,
    payload: ExternalWorkflowRunCreateRequest,
    actor: User,
    settings: Settings,
    *,
    responses: dict | None = None,
    api_files: list[UploadFile] | None = None,
) -> ExternalWorkflowRunResponse:
    await _rate_limit(settings, context.agent.id, source, consumer_id)
    embedded = is_embed_consumer(source, consumer_id)
    if source == "api" and payload.file_ids and not embedded:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "API workflow runs cannot use public upload ids.",
        )
    version = await workflow_repository.get_version(
        db, context.agent.workspace_id, context.agent.id
    )
    if version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Published workflow not found.")
    async with api_uploads(db, settings, context, consumer_id, api_files) as (ids, scope):
        files = (
            await resolve_public_workflow_files(
                db,
                context,
                context.publisher.id if embedded or scope else consumer_id,
                ids or payload.file_ids,
                settings,
                embed_consumer_id=scope or (consumer_id if embedded else None),
                extract_text=any(
                    node.data.type == "document-extract-node"
                    for node in WorkflowGraph.model_validate(version.graph).nodes
                ),
            )
            if source == "public" or embedded or scope
            else []
        )
        run = await create_workflow_run(
            db,
            context.agent.workspace_id,
            context.agent.id,
            WorkflowRunCreateRequest(
                question=payload.question,
                source="published",
                version_number=version.version_number,
            ),
            actor,
            context.workspace.membership_role,
            settings,
            access_source=source,
            consumer_id=consumer_id,
            conversation_id=payload.conversation_id,
            files=files,
            responses=responses,
        )
    return ExternalWorkflowRunResponse(
        id=run.id,
        conversation_id=run.conversation_id,
        inputs=run.inputs,
        outputs=run.outputs,
        status=run.status,
        waiting=run.waiting,
        pending_form=run.pending_form,
        error=_external_error(run.status, run.last_error),
        progress=[],
        created_at=run.created_at,
        started_at=run.started_at,
        finished_at=run.finished_at,
        updated_at=run.updated_at,
    )


async def get_external_workflow_run(
    db: AsyncSession,
    workflow_id: str,
    run_id: str,
    source: ExternalAccessSource,
    consumer_id: str,
    *,
    responses: bool = False,
) -> ExternalWorkflowRunResponse:
    """
    Retrieve the current state and progress of an externally accessible workflow run.
    
    Parameters:
    	workflow_id (str): The workflow identifier.
    	run_id (str): The workflow run identifier.
    	source (ExternalAccessSource): The access source associated with the run.
    	consumer_id (str): The consumer identifier associated with the run.
    
    Returns:
    	ExternalWorkflowRunResponse: The run status, outputs, pending forms, feedback, and node progress.
    """
    run, detail = await _external_run(
        db, workflow_id, run_id, source, consumer_id, responses=responses
    )
    if responses:
        # Responses exposes only the final output or a dedicated interaction.
        return _external_run_response(run, detail)
    executions = await workflow_repository.list_node_executions(db, run.id)
    response = _external_run_response(
        run,
        detail,
        [_external_progress(execution, detail) for execution in executions],
    )
    response.tool_calls = (await workflow_run_response(db, run, detail)).tool_calls
    return response


async def resolve_external_workflow_tool_approval(
    db, workflow_id, run_id, actor, settings, *, call_id, approve
):
    run, detail = await _external_run(db, workflow_id, run_id, "public", actor.id)
    response = await resolve_workflow_run_tool_approval(
        db, run, detail, actor, settings, call_id=call_id, approve=approve
    )
    return _external_run_from_payload(response.model_dump(mode="json"))


async def cancel_external_workflow_run(db, workflow_id, run_id, source, consumer_id):
    from app.application.runs.lifecycle import (
        cancel_run_tree,
        close_cancelled_execution_sessions,
    )

    await _external_run(db, workflow_id, run_id, source, consumer_id)
    await cancel_run_tree(db, run_id)
    await db.commit()
    await close_cancelled_execution_sessions(db)
    return await get_external_workflow_run(db, workflow_id, run_id, source, consumer_id)


async def regenerate_external_workflow_run(
    db: AsyncSession,
    workflow_id: str,
    run_id: str,
    source: ExternalAccessSource,
    consumer_id: str,
    actor: User,
    settings: Settings,
) -> ExternalWorkflowRunResponse:
    """
    Regenerates a public external workflow run.
    
    Parameters:
        workflow_id (str): Identifier of the workflow.
        run_id (str): Identifier of the run to regenerate.
        source (ExternalAccessSource): Access source for the run.
        consumer_id (str): Identifier of the consumer requesting the regeneration.
        actor (User): User performing the regeneration.
        settings (Settings): Application settings used during regeneration.
    
    Returns:
        ExternalWorkflowRunResponse: The regenerated workflow run.
    """
    if source != "public":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workflow run not found.")
    await _rate_limit(settings, workflow_id, source, consumer_id)
    run, detail = await _external_run(db, workflow_id, run_id, source, consumer_id)
    regenerated = await regenerate_workflow_run_from_source(
        db, run, detail, actor, settings
    )
    return _external_run_from_payload(regenerated.model_dump(mode="json"))


async def set_external_workflow_run_feedback(
    db: AsyncSession,
    workflow_id: str,
    run_id: str,
    source: ExternalAccessSource,
    consumer_id: str,
    value: str | None,
) -> ExternalWorkflowRunResponse:
    """
    Update the feedback associated with a public external workflow run.
    
    Parameters:
        value (str | None): Feedback text, or `None` to clear the existing feedback.
    
    Returns:
        ExternalWorkflowRunResponse: The updated external workflow run.
    
    Raises:
        HTTPException: If the run is not public or cannot be found.
    """
    if source != "public":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workflow run not found.")
    run, detail = await _external_run(db, workflow_id, run_id, source, consumer_id)
    updated = await update_run_feedback(db, run, value)
    return _external_run_response(updated, detail)


async def submit_external_workflow_form(
    db: AsyncSession,
    workflow_id: str,
    run_id: str,
    source: ExternalAccessSource,
    consumer_id: str,
    payload: WorkflowFormSubmitRequest,
    settings: Settings,
    *,
    responses: bool = False,
) -> ExternalWorkflowRunResponse:
    """
    Resume an external workflow run with submitted form data.
    
    Parameters:
        payload (WorkflowFormSubmitRequest): Form data submitted for the workflow run.
    
    Returns:
        ExternalWorkflowRunResponse: The resumed workflow run.
    """
    run, detail = await _external_run(
        db, workflow_id, run_id, source, consumer_id, responses=responses
    )
    resumed = await resume_workflow_form(db, run, detail, payload, settings)
    return _external_run_from_payload(resumed.model_dump(mode="json"))


async def list_external_workflow_runs(
    db: AsyncSession,
    workflow_id: str,
    source: ExternalAccessSource,
    consumer_id: str,
    limit: int,
    offset: int,
    conversation_id: str | None = None,
) -> ExternalWorkflowRunListResponse:
    """
    List the latest external workflow runs available to a consumer.
    
    Parameters:
        workflow_id (str): Identifier of the workflow.
        source (ExternalAccessSource): External access source used to access the runs.
        consumer_id (str): Identifier of the consumer whose runs are listed.
        limit (int): Maximum number of runs to include.
        offset (int): Number of runs to skip before listing results.
        conversation_id (str | None): Optional conversation identifier used to filter runs.
    
    Returns:
        ExternalWorkflowRunListResponse: Paginated workflow runs and the total number of matching runs.
    """
    await get_published_workflow_context(db, workflow_id)
    runs = await agent_repository.list_agent_runs(
        db,
        workflow_id,
        source,
        consumer_id,
        limit,
        offset,
        conversation_id=conversation_id,
        latest_versions_only=True,
    )
    total = await agent_repository.count_agent_runs(
        db,
        workflow_id,
        access_source=source,
        consumer_id=consumer_id,
        conversation_id=conversation_id,
        latest_versions_only=True,
    )
    details = {
        item.run_id: item
        for item in await workflow_repository.list_run_details_for_external_conversations(
            db, [run.id for run in runs]
        )
    }
    executions_by_run: dict[str, list[Any]] = {}
    if runs:
        executions = await workflow_repository.list_node_executions_for_runs(
            db, [run.id for run in runs]
        )
        for execution in executions:
            executions_by_run.setdefault(execution.run_id, []).append(execution)
    items = []
    for run in runs:
        detail = details.get(run.id)
        if detail is not None:
            items.append(
                _external_run_response(
                    run,
                    detail,
                    [
                        _external_progress(execution, detail)
                        for execution in executions_by_run.get(run.id, [])
                    ],
                )
            )
            items[-1].tool_calls = (
                await workflow_run_response(db, run, detail)
            ).tool_calls
    return ExternalWorkflowRunListResponse(
        items=items, total=total, offset=offset, limit=limit
    )


async def list_public_workflow_conversations(
    db: AsyncSession,
    workflow_id: str,
    consumer_id: str,
    conversation_ids: list[str] | None = None,
) -> PublicWorkflowConversationListResponse:
    context = await get_published_workflow_context(db, workflow_id)
    conversations = await chat_repository.list_conversations(
        db, context.agent.workspace_id, workflow_id, consumer_id, conversation_ids
    )
    metadata = {item.conversation_id: item for item in conversations}
    rows = await agent_repository.list_consumer_conversations(
        db, workflow_id, "public", consumer_id, conversation_ids
    )
    details = {
        item.run_id: item
        for item in await workflow_repository.list_run_details_for_external_conversations(
            db, [row.run_id for row in rows]
        )
    }
    items = []
    for row in rows:
        detail = details.get(row.run_id)
        if detail is None:
            continue
        conversation = metadata.get(row.conversation_id)
        items.append(
            PublicWorkflowConversationResponse(
                conversation_id=row.conversation_id,
                title=conversation.title if conversation else None,
                pinned=conversation.pinned if conversation else False,
                inputs=detail.inputs,
                outputs=(
                    detail.outputs
                    if agent_run_display_status(row.status) == "succeeded"
                    else {}
                ),
                status=agent_run_display_status(row.status),
                run_count=row.run_count,
                created_at=row.created_at,
                updated_at=row.updated_at,
            )
        )
    return PublicWorkflowConversationListResponse(items=items)


async def delete_public_workflow_conversation(
    db: AsyncSession,
    workflow_id: str,
    consumer_id: str,
    conversation_id: str,
) -> None:
    await get_published_workflow_context(db, workflow_id)
    deleted, active = await agent_repository.delete_consumer_conversation(
        db, workflow_id, "public", consumer_id, conversation_id
    )
    if active:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Cannot delete a conversation while it is running.",
        )
    if not deleted:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found.")
    await chat_repository.delete_conversation(db, workflow_id, consumer_id, conversation_id)
    await db.commit()


async def stream_external_workflow_run(
    run_id: str,
    settings: Settings,
    *,
    after: int = 0,
    live_after: str = "0-0",
) -> AsyncIterator[dict[str, Any]]:
    async for event in stream_workflow_run(
        run_id,
        settings,
        after=after,
        live_after=live_after,
    ):
        event_type = event.get("type")
        if event_type == "waiting":
            from app.schemas.agents.contracts import RunWaitingResponse

            waiting = event.get("waiting")
            yield {
                "type": "waiting", "sequence": event.get("sequence"),
                "status": "queued" if event.get("status") == "queued" else "running",
                "waiting": RunWaitingResponse.model_validate(waiting).model_dump(mode="json") if waiting else None,
            }
        elif event_type == "answer_delta":
            yield {
                **{
                    key: event[key]
                    for key in ("live_sequence", "stream_epoch")
                    if key in event
                },
                "type": "answer_delta",
                "node_id": str(event.get("node_id") or ""),
                "delta": str(event.get("delta") or ""),
            }
        elif event_type in {
            "run",
            "complete",
            "error",
            "workflow_input_required",
            "approval_required",
        } and isinstance(event.get("run"), dict):
            yield {
                **{key: event[key] for key in ("type", "sequence") if key in event},
                "run": _external_run_from_payload(event["run"]).model_dump(mode="json"),
            }
        elif event_type == "workflow_node_started":
            yield {
                "type": "progress",
                "sequence": event.get("sequence", 0),
                "event": {
                    "id": _progress_id(event),
                    "node_id": str(event.get("node_id") or ""),
                    "node_title": str(event.get("node_title") or "") or None,
                    "node_type": str(event.get("node_type") or "variable"),
                    "status": "running",
                    "error": None,
                    "duration_ms": None,
                    "inputs": {},
                    "outputs": {},
                },
            }
        elif event_type == "workflow_node":
            yield {
                "type": "progress",
                "sequence": event.get("sequence", 0),
                "event": {
                    "id": _progress_id(event),
                    "node_id": str(event.get("node_id") or ""),
                    "node_title": str(event.get("node_title") or "") or None,
                    "node_type": str(event.get("node_type") or "variable"),
                    "status": event.get("status", "failed"),
                    "duration_ms": event.get("duration_ms"),
                    "inputs": _safe_progress_value(event.get("inputs")),
                    **_progress_result(
                        event.get("status", "failed"), event.get("error"), event.get("outputs")
                    ),
                },
            }
