import hashlib
import json
import secrets
from collections.abc import AsyncIterator
from dataclasses import asdict, dataclass, fields
from datetime import UTC, datetime, time, timedelta
from itertools import islice
from typing import Any, Literal

from fastapi import HTTPException, UploadFile, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents.runs.service import (
    cancel_run_tree,
    enqueue_prepared_agent_run,
    list_canonical_agent_run_tool_calls,
    prepare_agent_run,
    regenerate_agent_run_from_source,
    resolve_agent_run_tool_approval,
    stream_agent_run,
    tool_call_to_response,
    update_run_feedback,
    with_mcp_timeout_details,
)
from app.application.agents.tools.builder import (
    knowledge_sources_from_events,
    normalize_agent_source_links,
    safe_agent_run_error,
    session_inputs_to_response,
)
from app.application.publications.service import (
    ExternalAccessSource,
    PublishedApplicationContext,
    get_published_agent_context,
    get_published_application_context,
    get_workspace_published_agent_context,
    is_embed_consumer,
)
from app.application.uploads.service import (
    api_uploads,
    resolve_public_agent_files,
)
from app.domain.agents.access.permissions import require_agent_edit, require_agent_ops
from app.domain.agents.appearance import avatar_data
from app.domain.agents.approval import (
    DEFAULT_AGENT_APPROVAL_MODE,
    AgentApprovalMode,
    is_responses_run,
    normalize_agent_approval_mode,
)
from app.domain.agents.integrations import integration_operations
from app.domain.agents.models import agent_run_display_status
from app.domain.agents.runtime.callbacks import safe_event_value
from app.domain.agents.runtime.graph import ModelTextStreamFilter, clean_model_text
from app.domain.agents.service import (
    get_agent,
)
from app.domain.agents.subagents import SUBAGENT_TOOLS
from app.domain.audit.services import record_audit_log
from app.entities.agents import (
    Agent,
    AgentApiCredential,
    AgentMonitoringTotals,
)
from app.entities.defaults import APP_TIMEZONE, utc_now
from app.entities.identity.user import User
from app.entities.runs import (
    AgentRun,
)
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agent_repository
from app.infra.db.repositories.identity import users as user_repository
from app.infra.db.repositories.models import registry as model_repository
from app.infra.runtime.validation import normalize_name
from app.infra.security.agent_rate_limit import (
    AgentRateLimitExceeded,
    AgentRateLimitUnavailable,
    enforce_external_agent_rate_limit,
)
from app.schemas.agents.contracts import (
    AgentApiCredentialCreateResponse,
    AgentApiCredentialListResponse,
    AgentApiCredentialResponse,
    AgentConversationUserListResponse,
    AgentConversationUserResponse,
    AgentIntegration,
    AgentIntegrationSelection,
    AgentLogListResponse,
    AgentLogResponse,
    AgentMonitoringDailyResponse,
    AgentMonitoringResponse,
    AgentMonitoringValues,
    AgentToolCallResponse,
    ExternalAgentKnowledgeHitResponse,
    ExternalAgentProgressEventResponse,
    ExternalAgentRunListResponse,
    ExternalAgentRunResponse,
    PublicAgentConversationListResponse,
    PublicAgentConversationResponse,
    PublicAgentProfileResponse,
)


def hash_agent_access_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def create_agent_api_token() -> str:
    return f"nxf_{secrets.token_urlsafe(36)}"


def _credential_to_response(
    credential: AgentApiCredential,
) -> AgentApiCredentialResponse:
    return AgentApiCredentialResponse(
        id=credential.id,
        workspace_id=credential.workspace_id,
        agent_id=credential.agent_id,
        name=credential.name,
        hint=credential.hint,
        created_by_user_id=credential.created_by_user_id,
        last_used_at=credential.last_used_at,
        revoked_at=credential.revoked_at,
        created_at=credential.created_at,
    )


def _external_progress_id(event: dict[str, Any], suffix: str = "") -> str:
    identity = ":".join(
        (
            str(event.get("type") or ""),
            str(event.get("turn") or 0),
            str(event.get("call_id") or event.get("tool_name") or ""),
            suffix,
        )
    )
    return hashlib.sha256(f"external-progress:{identity}".encode()).hexdigest()[:16]


TOOL_PAYLOAD_ELLIPSIS = "…"


@dataclass(frozen=True)
class ToolPayloadLimits:
    max_string: int
    max_depth: int
    max_items: int
    max_total_items: int
    max_total_chars: int
    max_serialized: int


# 调用输入由运行时保留完整内容；敏感字段仍在事件生成时脱敏。
# 调用结果（output）完整透传，不做截断。
TOOL_INPUT_LIMITS = ToolPayloadLimits(
    max_string=500,
    max_depth=4,
    max_items=25,
    max_total_items=200,
    max_total_chars=4000,
    max_serialized=4000,
)


def _limit_tool_payload(
    value: object,
    depth: int,
    budget: list[int],
    limits: ToolPayloadLimits,
) -> tuple[object, bool]:
    """递归限制工具载荷，返回 (受限副本, 是否截断)。

    budget = [剩余元素数, 剩余字符数]，遍历途中耗尽即截断，
    避免 materialize 超大容器或保留超限结构。
    """
    if depth >= limits.max_depth:
        return TOOL_PAYLOAD_ELLIPSIS, True
    if budget[0] <= 0 or budget[1] <= 0:
        return TOOL_PAYLOAD_ELLIPSIS, True
    if isinstance(value, dict):
        limited_mapping: dict[str, object] = {}
        truncated = False
        for key, item in islice(value.items(), limits.max_items):
            if budget[0] <= 0 or budget[1] <= 0:
                truncated = True
                break
            budget[0] -= 1
            safe_key = key if isinstance(key, str) else str(key)
            if len(safe_key) > limits.max_string:
                safe_key = safe_key[: limits.max_string] + TOOL_PAYLOAD_ELLIPSIS
                truncated = True
            budget[1] -= len(safe_key)
            limited_mapping[safe_key], item_truncated = _limit_tool_payload(
                item, depth + 1, budget, limits
            )
            truncated = truncated or item_truncated
        if len(value) > len(limited_mapping):
            truncated = True
        return limited_mapping, truncated
    if isinstance(value, list):
        limited_sequence: list[object] = []
        truncated = False
        for item in islice(value, limits.max_items):
            if budget[0] <= 0 or budget[1] <= 0:
                truncated = True
                break
            budget[0] -= 1
            limited_item, item_truncated = _limit_tool_payload(
                item, depth + 1, budget, limits
            )
            limited_sequence.append(limited_item)
            truncated = truncated or item_truncated
        if len(value) > len(limited_sequence):
            truncated = True
        return limited_sequence, truncated
    if isinstance(value, str):
        budget[1] -= min(len(value), limits.max_string)
        if len(value) > limits.max_string:
            return value[: limits.max_string] + TOOL_PAYLOAD_ELLIPSIS, True
        return value, False
    if value is None or isinstance(value, (bool, int, float)):
        budget[1] -= len(str(value))
        return value, False
    text = str(value)
    budget[1] -= min(len(text), limits.max_string)
    if len(text) > limits.max_string:
        return text[: limits.max_string] + TOOL_PAYLOAD_ELLIPSIS, True
    return text, False


def _bounded_tool_payload(
    value: object,
    limits: ToolPayloadLimits,
) -> tuple[object, bool]:
    """按给定限制约束工具载荷，保证元素数与序列化大小都有界。"""
    budget = [limits.max_total_items, limits.max_total_chars]
    limited, truncated = _limit_tool_payload(value, 0, budget, limits)
    serialized = json.dumps(limited, ensure_ascii=False, default=str)
    if len(serialized) > limits.max_serialized:
        # 结构截断后仍超限：整体替换为截断标记，避免嵌入原始序列化文本
        # 导致再序列化时引号转义膨胀。
        return {"truncated": True}, True
    return limited, truncated


def external_progress_events(
    events: list[dict[str, Any]],
    run_status: str,
) -> list[ExternalAgentProgressEventResponse]:
    progress: list[ExternalAgentProgressEventResponse] = []

    def upsert(item: ExternalAgentProgressEventResponse) -> None:
        for index, current in enumerate(progress):
            if current.id == item.id:
                progress[index] = item
                return
        progress.append(item)

    for event in events:
        event_type = event.get("type")
        status_value = event.get("status")
        if status_value not in {"running", "succeeded", "failed"}:
            continue
        event_status: Literal["running", "succeeded", "failed"] = status_value
        if run_status == "cancelled" and event_status == "running":
            event_status = "failed"
        turn = max(0, int(event.get("turn") or 0))
        summary = str(event.get("summary") or "")
        stream_metadata: dict[str, Any] = {}
        _copy_external_stream_metadata(event, stream_metadata)

        if event_type == "compaction":
            upsert(ExternalAgentProgressEventResponse(
                **stream_metadata, id=_external_progress_id(event),
                type="compaction", status=event_status, stage=event_status, turn=turn,
            ))
            continue
        if event_type == "environment" and summary == "agent.workspace_reset":
            upsert(ExternalAgentProgressEventResponse(
                **stream_metadata, id=_external_progress_id(event, "environment"),
                type="environment", status="succeeded", stage="completed", turn=turn,
            ))
            continue
        if event_type == "thought":
            if summary == "agent.answer_ready":
                answer_status: Literal["running", "succeeded", "failed"] = (
                    "succeeded"
                    if run_status == "succeeded"
                    else "failed"
                    if run_status in {"failed", "cancelled"}
                    else "running"
                )
                upsert(
                    ExternalAgentProgressEventResponse(
                        **stream_metadata,
                        id=_external_progress_id(event, "answer"),
                        type="answer",
                        status=answer_status,
                        stage=answer_status,
                        turn=turn,
                        reasoning=str(event.get("reasoning") or ""),
                        created_at=event.get("created_at"),
                    )
                )
            elif summary in {
                "agent.analyzing",
                "agent.preparing_tool_call",
                "agent.reviewing_tool_results",
                "agent.tools_selected",
            }:
                stage = {
                    "agent.analyzing": "analyzing",
                    "agent.preparing_tool_call": "preparing",
                    "agent.reviewing_tool_results": "reviewing",
                    "agent.tools_selected": "completed",
                }[summary]
                upsert(
                    ExternalAgentProgressEventResponse(
                        **stream_metadata,
                        id=_external_progress_id(event, "analysis"),
                        type="analysis",
                        status=event_status,
                        stage=stage,
                        turn=turn,
                        reasoning=str(event.get("reasoning") or ""),
                    )
                )
            continue

        if event_type != "tool":
            continue
        progress_type: Literal["knowledge", "tool"] = (
            "knowledge" if event.get("tool_kind") == "knowledge" else "tool"
        )
        tool_kind = str(event.get("tool_kind") or "unknown")
        if tool_kind not in {"knowledge", "builtin", "mcp", "integration", "unknown"}:
            tool_kind = "unknown"
        raw_input = event.get("input")
        count = None
        if progress_type == "knowledge" and summary.startswith(
            "agent.knowledge_chunks_returned:"
        ):
            try:
                count = max(0, int(summary.rsplit(":", 1)[1]))
            except ValueError:
                count = None
        hits: list[ExternalAgentKnowledgeHitResponse] = []
        if progress_type == "knowledge":
            output = event.get("output")
            if isinstance(output, dict) and isinstance(output.get("hits"), list):
                for raw_hit in output["hits"]:
                    if not isinstance(raw_hit, dict):
                        continue
                    hits.append(
                        ExternalAgentKnowledgeHitResponse(
                            knowledge_base=str(raw_hit.get("knowledge_base") or ""),
                            document=str(raw_hit.get("document") or ""),
                            content=str(raw_hit.get("content") or ""),
                        )
                    )
        progress_id = _external_progress_id(event, "tool")
        output = None if progress_type == "knowledge" else event.get("output")
        if tool_kind == "builtin" and event.get("tool_name") in SUBAGENT_TOOLS:
            # The public timeline uses its existing opaque progress key. A
            # delegated prompt and internal Run IDs stay in the private ledger.
            raw_input = {}
            output = (
                {**output, "agent_id": progress_id}
                if summary == "agent.subagent" and isinstance(output, dict)
                else None
            )
        bounded_input = (
            safe_event_value(raw_input, max_string_chars=None, max_list_items=None)
            if isinstance(raw_input, dict)
            else {}
        )
        upsert(
            ExternalAgentProgressEventResponse(
                **stream_metadata,
                id=progress_id,
                type=progress_type,
                status=event_status,
                stage=(
                    "preparing"
                    if summary == "agent.preparing_tool_call"
                    else "waiting_resources"
                    if summary == "agent.waiting_execution_resources"
                    else event_status
                ),
                turn=turn,
                count=count,
                tool_name=str(event.get("tool_name") or ""),
                tool_label=str(event.get("tool_label") or ""),
                tool_kind=tool_kind,
                server_name=str(event.get("server_name") or ""),
                input=bounded_input,
                output=output,
                input_truncated=False,
                hits=hits,
            )
        )
    return progress


def external_run_to_response(run: AgentRun | dict[str, Any]) -> ExternalAgentRunResponse:
    """
    Convert an agent run into its external response representation.
    
    Parameters:
    	run (AgentRun | dict[str, Any]): The agent run entity or mapping to convert.
    
    Returns:
    	ExternalAgentRunResponse: The external run response, including status, result, progress, timestamps, feedback, and regeneration information.
    """
    from app.application.agents.runs.chat import chat_details
    from app.domain.applications.admission import waiting_state

    # Keep large snapshots, checkpoints and event histories shared.
    value = run if isinstance(run, dict) else {
        field.name: getattr(run, field.name) for field in fields(run)
    }
    snapshot = value.get("application_snapshot")
    attachments = value.get("attachments")
    if attachments is None and isinstance(snapshot, dict):
        attachments = snapshot.get("attachments")
    run_status = agent_run_display_status(str(value.get("status") or ""))
    generic_error = None
    if run_status == "failed":
        generic_error = safe_agent_run_error(
            str(value.get("last_error") or "Agent run failed.")
        )
    elif run_status == "cancelled":
        generic_error = "Agent run was cancelled."
    events = value.get("events") or []
    result = normalize_agent_source_links(clean_model_text(str(value.get("result") or "")), events)
    session_inputs = session_inputs_to_response(value)
    details = (
        {key: value[key] for key in ("knowledge_scope", "conversation_references", "used_skills") if key in value}
        if isinstance(run, dict) else chat_details(run)
    )
    return ExternalAgentRunResponse(
        **details,
        id=str(value["id"]),
        conversation_id=str(value["conversation_id"]),
        regenerated_from_run_id=(
            str(value["regenerated_from_run_id"])
            if value.get("regenerated_from_run_id")
            else None
        ),
        question=str(value.get("goal") or value.get("question") or ""),
        questions=value.get("questions")
        or (value.get("checkpoint") or {}).get("harness", {}).get("questions", []),
        session_inputs=session_inputs,
        attachments=attachments or [],
        approval_mode=normalize_agent_approval_mode(
            value.get("approval_mode")
            or (
                snapshot.get("approval_mode")
                if isinstance(snapshot, dict)
                else None
            )
        ),
        status=run_status,
        waiting=value.get("waiting") or waiting_state(value),
        result=result,
        sources=knowledge_sources_from_events(events, result, session_inputs),
        suggested_questions=(
            value.get("suggested_questions", []) if run_status == "succeeded" else []
        ),
        error=generic_error,
        progress=external_progress_events(events, run_status),
        created_at=value["created_at"],
        started_at=value.get("started_at"),
        finished_at=value.get("finished_at"),
        updated_at=value["updated_at"],
        feedback=value.get("feedback"),
        feedback_updated_at=value.get("feedback_updated_at"),
    )


async def sanitize_external_agent_stream(
    events: AsyncIterator[dict[str, Any]],
) -> AsyncIterator[dict[str, Any]]:
    streamed_tool_inputs: dict[str, dict[str, str]] = {}
    text_filter = ModelTextStreamFilter()
    async for event in events:
        event_type = event.get("type")
        if event_type == "answer_delta":
            delta = text_filter.push(str(event.get("delta") or ""))
            if not delta:
                continue
            sanitized = {
                "type": "answer_delta",
                "delta": delta,
            }
            _copy_external_stream_metadata(event, sanitized)
            yield sanitized
        elif event_type == "answer_reset":
            text_filter = ModelTextStreamFilter()
            sanitized = {"type": "answer_reset"}
            applied_inputs = event.get("applied_inputs")
            if isinstance(applied_inputs, list):
                sanitized["applied_inputs"] = [
                    {
                        "sequence": item["sequence"],
                        "input_id": item["input_id"][:200],
                        "mode": "follow_up",
                        "content": item["content"][:4000],
                        **(
                            {"previous_answer_turn": item["previous_answer_turn"]}
                            if isinstance(item.get("previous_answer_turn"), int)
                            else {}
                        ),
                    }
                    for item in applied_inputs[:32]
                    if isinstance(item, dict)
                    and isinstance(item.get("sequence"), int)
                    and isinstance(item.get("input_id"), str)
                    and isinstance(item.get("content"), str)
                ]
            _copy_external_stream_metadata(event, sanitized)
            yield sanitized
        elif event_type == "reasoning_delta":
            sanitized = {
                "type": "reasoning_delta",
                "turn": max(0, int(event.get("turn") or 0)),
                "delta": str(event.get("delta") or ""),
            }
            _copy_external_stream_metadata(event, sanitized)
            yield sanitized
        elif event_type == "tool_input_delta":
            if event.get("tool_name") in SUBAGENT_TOOLS:
                continue
            progress_id = _external_progress_id(
                {
                    "type": "tool",
                    "turn": event.get("turn"),
                    "call_id": event.get("call_id"),
                },
                "tool",
            )
            field = str(event.get("field") or "")
            if not field:
                continue
            inputs = streamed_tool_inputs.setdefault(progress_id, {})
            previous = inputs.get(field, "")
            raw_delta = str(event.get("delta") or "")
            candidate = raw_delta if event.get("replace") else previous + raw_delta
            safe_candidate = safe_event_value(
                {field: candidate}, max_string_chars=None, max_list_items=None
            )[field]
            candidate = (
                safe_candidate
                if isinstance(safe_candidate, str)
                else str(safe_candidate)
            )
            inputs[field] = candidate
            replace = not candidate.startswith(previous)
            delta = candidate if replace else candidate[len(previous) :]
            sanitized = {
                "type": "tool_input_delta",
                "id": progress_id,
                "turn": max(0, int(event.get("turn") or 0)),
                "tool_name": str(event.get("tool_name") or "")[:200],
                "field": field,
                "delta": delta,
                "replace": replace,
                "input_truncated": False,
            }
            _copy_external_stream_metadata(event, sanitized)
            yield sanitized
        elif event_type == "process" and isinstance(event.get("event"), dict):
            for progress_event in external_progress_events(
                [event["event"]], "running"
            ):
                sanitized = {
                    "type": "progress",
                    "event": progress_event.model_dump(
                        mode="json", exclude={"created_at"}
                    ),
                }
                _copy_external_stream_metadata(event, sanitized)
                yield sanitized
        elif event_type == "waiting":
            from app.schemas.agents.contracts import RunWaitingResponse

            waiting = event.get("waiting")
            yield {
                "type": "waiting", "sequence": event.get("sequence"),
                "status": "queued" if event.get("status") == "queued" else "running",
                "waiting": RunWaitingResponse.model_validate(waiting).model_dump(mode="json") if waiting else None,
            }
        elif event_type == "question":
            from app.schemas.agents.contracts import AgentQuestion

            question = AgentQuestion.model_validate(event["question"])
            yield {
                "type": "question",
                "sequence": event.get("sequence"),
                "question": question.model_dump(),
            }
        elif event_type == "approval_required":
            sanitized = {
                "type": "approval_required",
                "call_id": str(event.get("call_id") or ""),
                "reason": str(event.get("reason") or ""),
            }
            _copy_external_stream_metadata(event, sanitized)
            yield sanitized
        elif event_type in {"run", "recovering", "complete", "error"} and isinstance(
            event.get("run"), dict
        ):
            if event_type in {"complete", "error"}:
                trailing = text_filter.finish()
                if trailing:
                    trailing_event = {"type": "answer_delta", "delta": trailing}
                    _copy_external_stream_metadata(event, trailing_event)
                    yield trailing_event
            sanitized = {
                "type": event_type,
                "run": external_run_to_response(event["run"]).model_dump(mode="json"),
            }
            _copy_external_stream_metadata(event, sanitized)
            yield sanitized


def _copy_external_stream_metadata(
    event: dict[str, Any],
    sanitized: dict[str, Any],
) -> None:
    for key in ("sequence", "live_sequence"):
        if key in event:
            sanitized[key] = event[key]
    raw_epoch = event.get("stream_epoch")
    if isinstance(raw_epoch, str) and raw_epoch:
        sanitized["stream_epoch"] = hashlib.sha256(
            f"external-stream:{raw_epoch}".encode()
        ).hexdigest()[:32]


async def get_public_agent_profile(
    db: AsyncSession,
    agent_id: str,
    user: User,
    settings: Settings | None = None,
) -> PublicAgentProfileResponse:
    context = await get_workspace_published_agent_context(db, agent_id, user)
    if context.publication is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Published agent not found.")
    version = context.publication_version
    contracts = version.resource_snapshot.get("integrations", {}) if version else {}
    operations = integration_operations(
        {provider: contract["operations"] for provider, contract in contracts.items()},
        context.publication.tools,
    )
    integrations = [
        AgentIntegration.model_validate({"provider": provider, "operations": names})
        for provider, names in operations.items()
        if names
    ]
    return PublicAgentProfileResponse(
        id=context.agent.id,
        avatar_data=await avatar_data(
            context.agent, context.publication.interaction_config, settings
        ) if settings else None,
        name=context.publication.name,
        description=context.publication.description,
        # A member can open a shared chat while another workspace is selected.
        workspace_id=context.agent.workspace_id,
        integrations=integrations,
        model_name=await model_repository.get_visible_llm_name(
            db,
            context.agent.workspace_id,
            context.publication.model_id,
            user_id=user.id if context.agent.publication_scope == "private" else None,
        ),
        interaction_config={
            **context.publication.interaction_config,
            "tts_type": "NONE",
            "stt_type": (
                context.publication.interaction_config.get("stt_type", "NONE")
                if context.publication.interaction_config.get("stt_model_id") else "NONE"
            ),
        },
    )


async def list_agent_api_credentials(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    workspace_role: str | None,
) -> AgentApiCredentialListResponse:
    agent = await get_agent(db, workspace_id, agent_id)
    _require_agent_credential_manager(agent, actor, workspace_role)
    credentials = await agent_repository.list_agent_api_credentials(db, agent.id)
    return AgentApiCredentialListResponse(
        items=[_credential_to_response(item) for item in credentials]
    )


def _require_agent_credential_manager(
    agent: Agent,
    actor: User,
    workspace_role: str | None,
) -> None:
    """Agent API keys belong to the agent owner; admins cannot mint them for others.

    The management UI already gates this on ``workspace admin && agent.can_edit``;
    the server must enforce the ownership half so a workspace admin cannot obtain
    a token that runs another member's agent.
    """
    if workspace_role != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Workspace admin required.")
    require_agent_edit(agent, actor)
    if agent.publication_scope == "private":
        raise HTTPException(403, "Private agents do not support external access.")


async def _new_agent_api_credential(
    db: AsyncSession,
    agent: Agent,
    name: str,
    actor: User,
) -> tuple[AgentApiCredential, str]:
    token = create_agent_api_token()
    credential = AgentApiCredential(
        workspace_id=agent.workspace_id,
        agent_id=agent.id,
        name=normalize_name(name),
        token_hash=hash_agent_access_token(token),
        hint=f"{token[:8]}...{token[-4:]}",
        created_by_user_id=actor.id,
    )
    return await agent_repository.create_agent_api_credential(db, credential), token


async def create_agent_api_credential(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    name: str,
    actor: User,
    workspace_role: str | None,
) -> AgentApiCredentialCreateResponse:
    agent = await get_agent(db, workspace_id, agent_id)
    _require_agent_credential_manager(agent, actor, workspace_role)
    try:
        credential, token = await _new_agent_api_credential(db, agent, name, actor)
        record_audit_log(
            db,
            actor,
            "agent.api_credential.create",
            "agent_api_credential",
            credential.id,
            credential.name,
            {"agent_id": agent.id},
            workspace_id=workspace_id,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "API credential could not be created.",
        ) from exc
    return AgentApiCredentialCreateResponse(
        credential=_credential_to_response(credential), token=token
    )


async def revoke_agent_api_credential(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    credential_id: str,
    actor: User,
    workspace_role: str | None,
) -> None:
    agent = await get_agent(db, workspace_id, agent_id)
    _require_agent_credential_manager(agent, actor, workspace_role)
    credential = await agent_repository.get_agent_api_credential_by_id(
        db, credential_id
    )
    if credential is None or credential.agent_id != agent.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "API credential not found.")
    if credential.revoked_at is None:
        await agent_repository.revoke_agent_api_credential(
            db, credential.id, utc_now()
        )
        record_audit_log(
            db,
            actor,
            "agent.api_credential.revoke",
            "agent_api_credential",
            credential.id,
            credential.name,
            {"agent_id": agent.id},
            workspace_id=workspace_id,
        )
        await db.commit()


async def rotate_agent_api_credential(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    credential_id: str,
    actor: User,
    workspace_role: str | None,
) -> AgentApiCredentialCreateResponse:
    agent = await get_agent(db, workspace_id, agent_id)
    _require_agent_credential_manager(agent, actor, workspace_role)
    previous = await agent_repository.get_agent_api_credential_by_id(
        db, credential_id
    )
    if previous is None or previous.agent_id != agent.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "API credential not found.")
    if previous.revoked_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "API credential is revoked.")
    try:
        token = create_agent_api_token()
        hint = f"{token[:8]}...{token[-4:]}"
        rotated = await agent_repository.rotate_agent_api_credential(
            db,
            previous.id,
            previous.token_hash,
            hash_agent_access_token(token),
            hint,
        )
        if not rotated:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "API credential is no longer active.",
            )
        previous.token_hash = hash_agent_access_token(token)
        previous.hint = hint
        record_audit_log(
            db,
            actor,
            "agent.api_credential.rotate",
            "agent_api_credential",
            previous.id,
            previous.name,
            {"agent_id": agent.id},
            workspace_id=workspace_id,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "API credential could not be rotated.",
        ) from exc
    return AgentApiCredentialCreateResponse(
        credential=_credential_to_response(previous), token=token
    )


async def authenticate_agent_api_credential(
    db: AsyncSession,
    agent_id: str | None,
    token: str,
    application_type: Literal["agent", "workflow"] | None = "agent",
) -> tuple[PublishedApplicationContext, AgentApiCredential]:
    if not token.startswith("nxf_"):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API credential.")
    credential = await agent_repository.get_agent_api_credential_by_hash(
        db, hash_agent_access_token(token)
    )
    if credential is None or (agent_id is not None and credential.agent_id != agent_id):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API credential.")
    agent_id = credential.agent_id
    if application_type is None:
        # Shared endpoints resolve the type only after verifying the key.
        agent = await agent_repository.get_agent_by_id(db, agent_id)
        if agent is None or agent.app_type not in {"agent", "workflow"}:
            raise HTTPException(404, "Published application not found.")
        application_type = "workflow" if agent.app_type == "workflow" else "agent"
    try:
        context = await get_published_application_context(
            db, agent_id, application_type
        )
    except HTTPException as exc:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            f"Published {application_type} not found.",
        ) from exc
    if credential.workspace_id != context.agent.workspace_id:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid API credential.")
    now = utc_now()
    last_used_at = credential.last_used_at
    if last_used_at is not None and last_used_at.tzinfo is None:
        last_used_at = last_used_at.replace(tzinfo=UTC)
    if last_used_at is None or (now - last_used_at).total_seconds() >= 60:
        if not await agent_repository.mark_agent_api_credential_used(
            db, credential.id, now
        ):
            raise HTTPException(
                status.HTTP_401_UNAUTHORIZED, "Invalid API credential."
            )
        await db.commit()
        credential.last_used_at = now
    return context, credential


async def _enforce_rate_limit(
    settings: Settings,
    agent_id: str,
    access_source: ExternalAccessSource,
    consumer_id: str,
) -> None:
    try:
        await enforce_external_agent_rate_limit(
            settings, agent_id, access_source, consumer_id
        )
    except AgentRateLimitExceeded as exc:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Agent run rate limit exceeded.",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    except AgentRateLimitUnavailable as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Agent run service is temporarily unavailable.",
        ) from exc


async def create_external_agent_run(
    db: AsyncSession,
    context: PublishedApplicationContext,
    access_source: ExternalAccessSource,
    consumer_id: str,
    goal: str,
    settings: Settings,
    conversation_id: str | None = None,
    file_ids: list[str] | None = None,
    approval_mode: AgentApprovalMode = DEFAULT_AGENT_APPROVAL_MODE,
    request_id: str | None = None,
    use_memory: bool = True,
    from_suggestion: bool = False,
    *,
    integration: AgentIntegrationSelection | None = None,
    selected_knowledge_ids: list[str] | None = None,
    reference_ids: list[str] | None = None,
    responses: dict | None = None,
    api_files: list[UploadFile] | None = None,
    api_memory: dict | None = None,
    weixin_channel_id: str | None = None,
) -> ExternalAgentRunResponse:
    from app.application.agents.runs.requests import replay_run_request

    previous, fingerprint = await replay_run_request(
        db,
        context.agent.workspace_id,
        context.agent.id,
        context.publisher,
        access_source,
        consumer_id,
        request_id,
        {
            "goal": goal,
            "conversation_id": conversation_id,
            "file_ids": file_ids or [],
            **({"integration": integration.model_dump(exclude_none=True)} if integration else {}),
            **({"knowledge_base_ids": selected_knowledge_ids} if selected_knowledge_ids is not None else {}),
            **({"conversation_references": reference_ids} if reference_ids else {}),
            **({"use_memory": False} if not use_memory else {}),
            **({"weixin_channel_id": weixin_channel_id} if weixin_channel_id else {}),
            **({"from_suggestion": True} if from_suggestion else {}),
            **({"responses": responses} if responses else {}),
            "approval_mode": DEFAULT_AGENT_APPROVAL_MODE
            if access_source == "api"
            else approval_mode,
            **({"api_memory": api_memory} if api_memory else {}),
        },
    )
    if previous is not None:
        return external_run_to_response(previous)
    await _enforce_rate_limit(settings, context.agent.id, access_source, consumer_id)
    if context.publication is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Published agent not found.")
    embedded = is_embed_consumer(access_source, consumer_id)
    if file_ids and access_source != "public" and not embedded:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            "Agent API runs do not accept public upload ids.",
        )
    async with api_uploads(db, settings, context, consumer_id, api_files) as (ids, scope):
        attachment_context = ""
        input_files = []
        attachments: list[dict[str, Any]] = []
        if file_ids or ids:
            attachment_context, attachments, input_files = await resolve_public_agent_files(
                db,
                context,
                context.publisher.id if embedded or scope else consumer_id,
                ids or file_ids or [],
                settings,
                embed_consumer_id=scope or (consumer_id if embedded else None),
            )
        run, _ = await prepare_agent_run(
            db,
            context.agent.workspace_id,
            context.agent.id,
            goal,
            context.publisher,
            context.workspace.membership_role,
            conversation_id=conversation_id,
            access_source=access_source,
            consumer_id=consumer_id,
            publication=context.publication,
            publication_version=context.publication_version,
            attachment_context=attachment_context,
            attachments=attachments,
            input_files=input_files,
            settings=settings,
            approval_mode=approval_mode,
            request_id=request_id,
            use_memory=use_memory,
            from_suggestion=from_suggestion,
            integration=integration,
            selected_knowledge_ids=selected_knowledge_ids,
            reference_ids=reference_ids,
            request_hash=fingerprint,
            responses=responses,
            api_memory=api_memory,
            weixin_channel_id=weixin_channel_id,
        )
    await enqueue_prepared_agent_run(
        run.id,
        settings,
        unified=run.configuration_source in {"draft", "published"},
    )
    current = await agent_repository.refresh_agent_run(db, run)
    return external_run_to_response(current)


async def get_external_agent_run(
    db: AsyncSession,
    agent_id: str,
    run_id: str,
    access_source: ExternalAccessSource,
    consumer_id: str,
    *,
    responses: bool = False,
) -> AgentRun:
    """
    Retrieve an externally accessible agent run for the specified consumer.
    
    Parameters:
        agent_id (str): Identifier of the agent associated with the run.
        run_id (str): Identifier of the run to retrieve.
        access_source (ExternalAccessSource): Source through which the run was accessed.
        consumer_id (str): Identifier of the consumer who owns the run.
    
    Returns:
        AgentRun: The matching agent run.
    
    Raises:
        HTTPException: If the run does not exist or does not match the agent, access source, or consumer.
    """
    await get_published_agent_context(
        db, agent_id, chat_user_id=consumer_id if access_source == "public" else None
    )
    run = await agent_repository.get_agent_run_by_id(db, run_id, include_events=True)
    if (
        run is None
        or run.parent_run_id is not None
        or run.agent_id != agent_id
        or run.access_source != access_source
        or run.consumer_id != consumer_id
        or is_responses_run(run) != responses
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent run not found.")
    if access_source == "public":
        (run,) = await with_mcp_timeout_details(db, [run])
    return run


async def cancel_external_agent_run(
    db: AsyncSession,
    agent_id: str,
    run_id: str,
    access_source: ExternalAccessSource,
    consumer_id: str,
) -> ExternalAgentRunResponse:
    """Cancel an externally accessible public run owned by the consumer."""
    if access_source != "public" and not is_embed_consumer(access_source, consumer_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent run not found.")
    run = await get_external_agent_run(
        db,
        agent_id,
        run_id,
        access_source,
        consumer_id,
    )
    if not await cancel_run_tree(db, run.id):
        raise HTTPException(status.HTTP_409_CONFLICT, "Agent run is already finished.")
    await db.commit()
    from app.application.runs.lifecycle import close_cancelled_execution_sessions
    await close_cancelled_execution_sessions(db)
    current = await agent_repository.get_agent_run_by_id(db, run.id, include_events=True)
    if current is None:
        raise HTTPException(404, "Agent run not found.")
    return external_run_to_response(current)


async def regenerate_external_agent_run(
    db: AsyncSession,
    context: PublishedApplicationContext,
    run_id: str,
    access_source: ExternalAccessSource,
    consumer_id: str,
    settings: Settings,
    goal: str | None = None,
    request_id: str | None = None,
) -> ExternalAgentRunResponse:
    """
    Regenerate a publicly accessible agent run from its source run.
    
    Parameters:
        context (PublishedApplicationContext): The published agent context used to authorize regeneration.
        run_id (str): The identifier of the source run.
        access_source (ExternalAccessSource): The access channel for the run.
        consumer_id (str): The external consumer requesting regeneration.
        settings (Settings): Application settings required for run regeneration.
    
    Returns:
        ExternalAgentRunResponse: The regenerated run represented for external access.
    """
    if access_source != "public":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent run not found.")
    await _enforce_rate_limit(
        settings,
        context.agent.id,
        access_source,
        consumer_id,
    )
    source = await get_external_agent_run(
        db,
        context.agent.id,
        run_id,
        access_source,
        consumer_id,
    )
    from app.application.projects.chat import require_writable_conversation

    await require_writable_conversation(db, source)
    regenerated = await regenerate_agent_run_from_source(
        db,
        source,
        context.publisher,
        settings,
        goal=goal,
        request_id=request_id,
    )
    return external_run_to_response(regenerated)


async def set_external_agent_run_feedback(
    db: AsyncSession,
    agent_id: str,
    run_id: str,
    access_source: ExternalAccessSource,
    consumer_id: str,
    value: str | None,
) -> ExternalAgentRunResponse:
    """
    Update feedback for an externally accessible agent run.
    
    Parameters:
        agent_id (str): Identifier of the agent that owns the run.
        run_id (str): Identifier of the run.
        access_source (ExternalAccessSource): Source through which the run was accessed.
        consumer_id (str): Identifier of the external consumer.
        value (str | None): Feedback value, or `None` to clear the feedback.
    
    Returns:
        ExternalAgentRunResponse: The updated external run.
    
    Raises:
        HTTPException: If the run was not accessed publicly or cannot be found.
    """
    if access_source != "public":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Agent run not found.")
    source = await get_external_agent_run(
        db,
        agent_id,
        run_id,
        access_source,
        consumer_id,
    )
    updated = await update_run_feedback(db, source, value)
    return external_run_to_response(updated)


async def list_external_agent_run_tool_calls(
    db: AsyncSession,
    agent_id: str,
    run_id: str,
    access_source: ExternalAccessSource,
    consumer_id: str,
) -> list[AgentToolCallResponse]:
    """
    List tool calls associated with an externally accessible agent run.
    
    Parameters:
        access_source (ExternalAccessSource): The source through which the run was accessed.
        consumer_id (str): The consumer identity authorized to access the run.
    
    Returns:
        list[AgentToolCallResponse]: Tool calls for the run.
    """
    run = await get_external_agent_run(db, agent_id, run_id, access_source, consumer_id)
    if run.configuration_source in {"draft", "published"}:
        calls = await list_canonical_agent_run_tool_calls(db, run)
        return [
            call.model_copy(update={"arguments": {}})
            if call.tool_kind == "builtin" and call.tool_name in SUBAGENT_TOOLS
            else call
            for call in calls
        ]
    return [
        tool_call_to_response(call)
        for call in await agent_repository.list_agent_tool_calls(db, run_id)
    ]


async def resolve_external_agent_tool_approval(
    db: AsyncSession,
    agent_id: str,
    run_id: str,
    call_id: str,
    access_source: ExternalAccessSource,
    user: User,
    settings: Settings,
    *,
    approve: bool,
) -> ExternalAgentRunResponse:
    run = await get_external_agent_run(db, agent_id, run_id, access_source, user.id)
    run = await resolve_agent_run_tool_approval(
        db,
        run,
        call_id,
        user,
        settings,
        approve=approve,
    )
    return external_run_to_response(run)


async def list_external_agent_runs(
    db: AsyncSession,
    agent_id: str,
    access_source: ExternalAccessSource,
    consumer_id: str,
    limit: int,
    offset: int,
    conversation_id: str | None = None,
) -> ExternalAgentRunListResponse:
    """
    List the latest external runs for a published agent.
    
    Parameters:
        access_source (ExternalAccessSource): Source through which the runs were accessed.
        consumer_id (str): Consumer identity whose runs should be listed.
        conversation_id (str | None): Optional conversation used to filter the runs.
    
    Returns:
        ExternalAgentRunListResponse: Paginated external runs and their total count.
    """
    await get_published_agent_context(
        db, agent_id, chat_user_id=consumer_id if access_source == "public" else None
    )
    runs = await agent_repository.list_agent_runs(
        db,
        agent_id,
        access_source,
        consumer_id,
        limit,
        offset,
        conversation_id=conversation_id,
        latest_versions_only=True,
    )
    total = await agent_repository.count_agent_runs(
        db,
        agent_id,
        access_source=access_source,
        consumer_id=consumer_id,
        conversation_id=conversation_id,
        latest_versions_only=True,
    )
    if access_source == "public":
        runs = await with_mcp_timeout_details(db, runs)
    return ExternalAgentRunListResponse(
        items=[external_run_to_response(run) for run in runs],
        total=total,
        offset=offset,
        limit=limit,
    )


async def list_public_agent_conversations(
    db: AsyncSession,
    agent_id: str,
    consumer_id: str,
    conversation_ids: list[str] | None = None,
) -> PublicAgentConversationListResponse:
    from app.infra.db.repositories.projects import chat as chat_repository

    context = await get_published_agent_context(db, agent_id, chat_user_id=consumer_id)
    memberships = await chat_repository.list_conversations(
        db, context.agent.workspace_id, agent_id, consumer_id, conversation_ids
    )
    metadata = {item.conversation_id: item for item in memberships}
    rows = await agent_repository.list_consumer_conversations(
        db, agent_id, "public", consumer_id, conversation_ids
    )
    items = []
    for row in rows:
        conversation = metadata.pop(row.conversation_id, None)
        items.append(
            PublicAgentConversationResponse(
                conversation_id=row.conversation_id,
                project_id=conversation.project_id if conversation else None,
                title=conversation.title if conversation else None,
                pinned=conversation.pinned if conversation else False,
                question=row.goal,
                status=row.status,
                result=clean_model_text(str(row.result or "")),
                run_count=row.run_count,
                created_at=row.created_at,
                updated_at=row.updated_at,
            )
        )
    # Conversations created in a project may not have any runs yet.
    items.extend(
        PublicAgentConversationResponse(
            conversation_id=item.conversation_id,
            project_id=item.project_id,
            title=item.title,
            pinned=item.pinned,
            question="",
            status="empty",
            result="",
            run_count=0,
            created_at=item.created_at,
            updated_at=item.created_at,
        )
        for item in metadata.values()
    )
    items.sort(key=lambda item: item.updated_at.isoformat(), reverse=True)
    return PublicAgentConversationListResponse(items=items)


async def delete_public_agent_conversation(
    db: AsyncSession,
    agent_id: str,
    consumer_id: str,
    conversation_id: str,
) -> None:
    from app.infra.db.repositories.projects import chat as chat_repository

    await get_published_agent_context(db, agent_id, chat_user_id=consumer_id)
    deleted, active = await agent_repository.delete_consumer_conversation(
        db, agent_id, "public", consumer_id, conversation_id
    )
    if active:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "Cannot delete a conversation while it is running.",
        )
    # Under the same application lock as metadata changes, also remove empty chats.
    removed_metadata = await chat_repository.delete_conversation(
        db, agent_id, consumer_id, conversation_id
    )
    if not deleted and not removed_metadata:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Conversation not found.")
    await db.commit()


async def stream_external_agent_run(
    db: AsyncSession,
    context: PublishedApplicationContext,
    run: AgentRun,
    settings: Settings,
    *,
    after: int = 0,
    live_after: str = "0-0",
) -> AsyncIterator[dict[str, Any]]:
    async for event in sanitize_external_agent_stream(
        stream_agent_run(
            db,
            run,
            None,
            context.publisher,
            context.workspace.membership_role,
            settings,
            after=after,
            live_after=live_after,
        )
    ):
        yield event


async def _consumer_display_names(
    db: AsyncSession,
    rows: list[tuple[str, str]],
) -> dict[tuple[str, str], str]:
    api_ids = [consumer_id for source, consumer_id in rows if source == "api"]
    user_ids = [
        consumer_id
        for source, consumer_id in rows
        if source in {"console", "public", "automation"}
    ]
    api_names = {
        credential.id: credential.name
        for credential in await agent_repository.list_agent_api_credentials_by_ids(
            db, api_ids
        )
    }
    user_names = {
        user.id: (user.name or user.username)
        for user in await user_repository.list_users_by_ids(db, user_ids)
    }
    names: dict[tuple[str, str], str] = {}
    for source, consumer_id in rows:
        if source == "public":
            user_name = user_names.get(consumer_id)
            names[(source, consumer_id)] = user_name or f"Visitor {consumer_id[:8]}"
        elif is_embed_consumer(source, consumer_id):
            names[(source, consumer_id)] = f"Embed {consumer_id[6:14]}"
        elif source == "api":
            credential_name = api_names.get(consumer_id)
            names[(source, consumer_id)] = (
                f"API Key: {credential_name}"
                if credential_name is not None
                else "API Key"
            )
        else:
            user_name = user_names.get(consumer_id)
            names[(source, consumer_id)] = user_name or "Former user"
    return names


async def list_agent_logs(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    workspace_role: str | None,
    limit: int,
    offset: int,
) -> AgentLogListResponse:
    """
    List paginated execution logs for an agent.
    
    Parameters:
        workspace_id (str): Workspace containing the agent.
        agent_id (str): Agent whose logs are requested.
        actor (User): User requesting the logs.
        workspace_role (str | None): Actor's role in the workspace.
    
    Returns:
        AgentLogListResponse: Paginated agent logs with execution details, consumer display names, feedback, and total count.
    """
    agent = await get_agent(db, workspace_id, agent_id)
    require_agent_ops(agent, actor, workspace_role)
    runs = await agent_repository.list_agent_runs_for_management(
        db, workspace_id, agent_id, limit, offset
    )
    total = await agent_repository.count_agent_runs(db, agent_id)
    display_names = await _consumer_display_names(
        db,
        [
            (run.access_source, run.consumer_id)
            for run in runs
        ],
    )
    sensitive = await agent_repository.private_conversation_run_ids(
        db, [run.id for run in runs if actor.id != run.consumer_id]
    )
    items = []
    for run in runs:
        display_name = display_names[(run.access_source, run.consumer_id)]
        # Redaction follows the frozen version even after a scope change.
        private_content = run.id in sensitive or (
            actor.id != run.consumer_id and any(t.get("kind") == "integration" for t in run.tool_snapshots)
        )
        items.append(
            AgentLogResponse(
                id=run.id,
                conversation_id=run.conversation_id,
                access_source=run.access_source,
                consumer_id=run.consumer_id,
                display_name=display_name,
                requested_by_user_id=run.requested_by_user_id,
                execution_user_id=run.execution_user_id,
                question="" if private_content else run.goal,
                status=agent_run_display_status(run.status),
                result="" if private_content else clean_model_text(str(run.result or "")),
                last_error=(
                    safe_agent_run_error(run.last_error)
                    if run.last_error and not private_content else None
                ),
                model_usage=run.model_usage,
                feedback=run.feedback,
                feedback_updated_at=run.feedback_updated_at,
                created_at=run.created_at,
                started_at=run.started_at,
                finished_at=run.finished_at,
                updated_at=run.updated_at,
            )
        )
    return AgentLogListResponse(items=items, total=total, offset=offset, limit=limit)


async def list_agent_conversation_users(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    workspace_role: str | None,
    limit: int,
    offset: int,
) -> AgentConversationUserListResponse:
    agent = await get_agent(db, workspace_id, agent_id)
    require_agent_ops(agent, actor, workspace_role)
    rows, total = await agent_repository.list_agent_consumer_stats(
        db, workspace_id, agent_id, limit, offset
    )
    display_names = await _consumer_display_names(
        db,
        [
            (row.access_source, row.consumer_id)
            for row in rows
        ],
    )
    items = [
        AgentConversationUserResponse(
            consumer_id=row.consumer_id,
            access_source=row.access_source,
            display_name=display_names[(row.access_source, row.consumer_id)],
            first_seen_at=row.first_seen_at,
            last_seen_at=row.last_seen_at,
            conversation_count=row.conversation_count,
            run_count=row.run_count,
        )
        for row in rows
    ]
    return AgentConversationUserListResponse(
        items=items, total=total, offset=offset, limit=limit
    )


async def get_agent_monitoring(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    actor: User,
    workspace_role: str | None,
    days: int,
) -> AgentMonitoringResponse:
    if days not in {7, 30, 90}:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Monitoring days must be 7, 30, or 90.",
        )
    agent = await get_agent(db, workspace_id, agent_id)
    require_agent_ops(agent, actor, workspace_role)
    today = utc_now().astimezone(APP_TIMEZONE).date()
    first_day = today - timedelta(days=days - 1)
    since = datetime.combine(
        first_day, time.min, tzinfo=APP_TIMEZONE
    ).astimezone(UTC)
    until = datetime.combine(
        today + timedelta(days=1), time.min, tzinfo=APP_TIMEZONE
    ).astimezone(UTC)
    summary, daily = await agent_repository.get_agent_monitoring_totals(
        db, workspace_id, agent_id, since, until
    )
    empty = AgentMonitoringTotals()
    days_in_period = (first_day + timedelta(days=index) for index in range(days))
    return AgentMonitoringResponse(
        days=days,
        summary=AgentMonitoringValues(**asdict(summary)),
        daily=[
            AgentMonitoringDailyResponse(
                date=day, **asdict(daily.get(day, empty))
            )
            for day in days_in_period
        ],
    )
