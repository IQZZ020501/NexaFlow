"""Run-owned questions and optional visual access for interactive Agents."""

from pydantic import ValidationError

from app.domain.agents.models import AGENT_RUN_RUNNING_STATUSES
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    create_agent_tool,
)
from app.domain.knowledge.service import get_default_knowledge_model
from app.domain.models.runtime import build_model_runtime_snapshot
from app.entities.agents import AgentToolCall
from app.infra.db.repositories.agents import repository
from app.infra.db.session import get_session_factory
from app.schemas.agents.contracts import AgentQuestion, AgentQuestionPrompt


async def interactive_tools_snapshot(db, workspace_id, user_id, *, shell):
    snapshot: dict[str, object] = {"ask_user": True}
    if shell:
        snapshot["view_image"] = True
        vision = await get_default_knowledge_model(
            db, workspace_id, "VISION", user_id=user_id
        )
        if vision:
            snapshot["vision"] = build_model_runtime_snapshot(vision)
    return snapshot


class QuestionPaused(AgentExecutionPaused):
    """The question and waiting checkpoint were committed atomically."""


def question_tool():
    async def unavailable(_raw):
        raise AgentRunnerError("Questions require a durable interactive Run.")

    return create_agent_tool(
        name="ask_user",
        description=(
            "Pause for one essential clarification only if the answer would materially "
            "change the result and cannot be inferred from available information. "
            "Ask in the user's language. Optionally suggest up to six short choices. "
            "Free text is always available. Do not request credentials, use this for "
            "tool approval, or ask about routine decisions. Call it alone."
        ),
        parameters=AgentQuestionPrompt.model_json_schema(),
        execute=unavailable,
        kind="builtin",
        policy_mode="question",
    )


async def ask_user(run_id, worker_task_id, turn, call_id, arguments):
    try:
        prompt = AgentQuestionPrompt.model_validate(arguments)
    except ValidationError:
        return AgentToolResult(
            content="Supply one nonblank question and at most six distinct, nonblank choices.",
            summary="Invalid question.",
            is_error=True,
        )

    async with get_session_factory()() as db:
        run = await repository.get_agent_run_by_id(db, run_id, for_update=True)
        if (
            not run
            or run.status not in AGENT_RUN_RUNNING_STATUSES
            or run.worker_task_id != worker_task_id
        ):
            raise AgentToolBusy(call_id, "Agent run lease was lost.")
        if (
            run.access_source not in {"console", "public"}
            or run.depth
            or not run.application_snapshot.get("interactive_tools", {}).get("ask_user")
        ):
            raise AgentRunnerError("This Run cannot ask interactive questions.")
        existing = await repository.get_agent_tool_call(db, run.id, turn, call_id)
        if existing is not None:
            if (
                existing.tool_name != "ask_user"
                or existing.arguments != prompt.model_dump()
                or existing.status != "succeeded"
            ):
                raise AgentRunnerError("Question identity changed while resuming.")
            return AgentToolResult(
                content=existing.result_content,
                summary=existing.result_summary,
                output=existing.result_output,
            )

        call = await repository.create_agent_tool_call(
            db,
            AgentToolCall(
                workspace_id=run.workspace_id,
                run_id=run.id,
                turn=turn,
                call_id=call_id,
                tool_name="ask_user",
                tool_kind="builtin",
                policy_mode="question",
                arguments=prompt.model_dump(),
            ),
        )
        question = AgentQuestion(
            id=call.id, turn=turn, **prompt.model_dump()
        ).model_dump()
        checkpoint = run.checkpoint
        checkpoint.setdefault("harness", {}).setdefault("questions", []).append(
            question
        )
        if not await repository.save_agent_run_checkpoint(
            db, run.id, worker_task_id, checkpoint, "tool"
        ) or not await repository.pause_agent_run_for_input(db, run.id, worker_task_id):
            raise AgentToolBusy(call_id, "Agent run lease was lost.")
        await repository.append_agent_run_event(
            db, run.workspace_id, run.id, {"type": "question", "question": question}
        )
        await db.commit()
    raise QuestionPaused(call_id, "Waiting for the user's answer.")
