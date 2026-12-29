"""Authorized durable input for an existing Agent session execution."""

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.application.agents.runs.service import (
    enqueue_prepared_agent_run,
    get_agent_run_entity,
    require_open_chat_wait,
)
from app.application.agents.tools.builder import session_inputs_to_response
from app.application.agents.tools.integrations import answer_integration
from app.application.projects.chat import require_writable_conversation
from app.domain.agents.models import AGENT_RUN_AWAITING_INPUT_STATUSES
from app.entities.defaults import utc_now
from app.entities.identity import User
from app.entities.runs import AgentRun
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository
from app.infra.db.repositories.runs.session_inputs import enqueue_session_input
from app.schemas.agents.contracts import (
    AgentQuestion,
    AgentQuestionAnswer,
    AgentSessionInputRequest,
    AgentSessionInputResponse,
)


async def append_session_input(
    db: AsyncSession, run: AgentRun, payload: AgentSessionInputRequest
) -> AgentSessionInputResponse:
    # Only an explicit question response or tool approval can resume a Weixin turn.
    if run.application_snapshot.get("weixin_channel_id"):
        raise HTTPException(403, "Agent access denied.")
    await require_writable_conversation(db, run)
    await require_open_chat_wait(db, run)
    try:
        stored = await enqueue_session_input(
            db,
            run.workspace_id,
            run.id,
            payload.input_id,
            payload.content.strip(),
        )
    except ValueError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    await db.commit()
    if stored.id is None:
        raise RuntimeError("Persisted session input has no sequence.")
    consumed_input = next(
        (
            item
            for item in session_inputs_to_response(run)
            if item["sequence"] == stored.id
        ),
        {},
    )
    return AgentSessionInputResponse(
        sequence=stored.id,
        run_id=run.id,
        input_id=payload.input_id,
        mode="follow_up",
        content=payload.content.strip(),
        status=(
            "applied"
            if stored.id
            in (run.checkpoint or {}).get("harness", {}).get("input_ids", [])
            else "queued"
        ),
        previous_answer=consumed_input.get("previous_answer"),
        previous_answer_turn=consumed_input.get("previous_answer_turn"),
    )


async def send_agent_session_input(
    db: AsyncSession,
    workspace_id: str,
    agent_id: str,
    run_id: str,
    payload: AgentSessionInputRequest,
    actor: User,
    workspace_role: str | None,
) -> AgentSessionInputResponse:
    run = await get_agent_run_entity(
        db, workspace_id, agent_id, run_id, actor, workspace_role
    )
    return await append_session_input(db, run, payload)


async def answer_question(
    db: AsyncSession,
    run: AgentRun,
    payload: AgentQuestionAnswer,
    settings: Settings,
    *,
    actor_id: str | None = None,
) -> AgentQuestion:
    """A response binds to one invocation, even when a provider reuses call IDs."""
    await require_writable_conversation(db, run)
    current = await repository.get_agent_run_by_id(db, run.id, for_update=True)
    if (
        current is None
        or current.access_source not in {"console", "public"}
        or current.depth
    ):
        raise HTTPException(404, "Agent run not found.")
    questions = current.checkpoint.get("harness", {}).get("questions", [])
    previous = next((q for q in questions if q["id"] == payload.question_id), None)
    if previous and previous.get("answer") == payload.answer:
        return AgentQuestion.model_validate(previous)
    if (
        current.status not in AGENT_RUN_AWAITING_INPUT_STATUSES
        or not previous
        or previous is not questions[-1]
        or previous.get("answer") is not None
    ):
        raise HTTPException(409, "This question is no longer awaiting an answer.")
    await require_open_chat_wait(db, current)
    if previous.get("integration"):
        await answer_integration(
            db, current, actor_id, previous, payload.answer, settings,
            connection_generation=payload.connection_generation,
        )
    if not await repository.answer_agent_question(
        db, current.id, payload.question_id, payload.answer, utc_now(),
        tool_name="connect_integration" if previous.get("integration") else "ask_user",
    ):
        raise HTTPException(409, "This question is no longer awaiting an answer.")
    previous["answer"] = payload.answer
    if not await repository.queue_agent_run_from_input(
        db, current.id, current.checkpoint
    ):
        raise HTTPException(409, "This question is no longer awaiting an answer.")
    await repository.append_agent_run_event(
        db, current.workspace_id, current.id, {"type": "question", "question": previous}
    )
    await db.commit()
    await enqueue_prepared_agent_run(current.id, settings)
    return AgentQuestion.model_validate(previous)


__all__ = [
    "answer_question",
    "append_session_input",
    "send_agent_session_input",
]
