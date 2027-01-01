"""Run-owned questions and optional visual access for interactive Agents."""

from pydantic import ValidationError

from app.application.agents.tools.integrations import can_connect
from app.domain.agents.approval import AUTOMATION_TOOLS_VERSION
from app.domain.agents.models import AGENT_RUN_RUNNING_STATUSES
from app.domain.agents.runtime import (
    AgentExecutionPaused,
    AgentRunnerError,
    AgentToolBusy,
    AgentToolResult,
    create_agent_tool,
)
from app.domain.agents.subagents import SUBAGENT_VERSION
from app.domain.knowledge.service import get_default_knowledge_model
from app.domain.models.runtime import build_model_runtime_snapshot
from app.domain.tools.integrations.service import status as integration_status
from app.entities.agents import AgentToolCall
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository
from app.infra.db.session import get_session_factory
from app.schemas.agents.contracts import (
    AgentQuestion,
    AgentQuestionPrompt,
    IntegrationPrompt,
)


async def interactive_tools_snapshot(
    db, workspace_id, user_id, *, shell, integrations=None, published_chat=False
):
    snapshot: dict[str, object] = {"ask_user": True, "subagents": SUBAGENT_VERSION}
    if user_id or published_chat:
        snapshot["automations"] = AUTOMATION_TOOLS_VERSION
    if integrations:
        snapshot["integrations"] = integrations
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
            "Ask in the user's language. Suggest up to six short choices if helpful. "
            "The UI numbers them automatically. Users can select multiple choices, "
            "write a reply, or do both. Do not request credentials, use this for "
            "tool approval, or ask about routine decisions. Call it alone."
        ),
        parameters=AgentQuestionPrompt.model_json_schema(),
        execute=unavailable,
        kind="builtin",
        policy_mode="question",
    )


def _granted_operations(run, account, snapshots):
    if account["status"] != "connected":
        return []
    return [
        item.execution_spec["operation"]
        for item in snapshots
        if item.kind == "integration"
        and item.bound_by_user_id == run.consumer_id
        and item.source_id == account["source_id"]
        and item.execution_spec["provider"] == account["provider"]
        and item.execution_spec["generation"] == account["generation"]
    ]


async def connection_tool(db, run, contracts, snapshots, settings):
    async def unavailable(_raw):
        raise AgentRunnerError("Connecting requires an interactive Run.")

    schema = IntegrationPrompt.model_json_schema()
    schema["properties"]["provider"] = {"type": "string", "enum": sorted(contracts)}
    services = []
    for provider, contract in contracts.items():
        account = await integration_status(
            db, run.workspace_id, run.consumer_id, provider, settings=settings
        )
        state = account["status"]
        operations = contract["operations"]
        if state == "connected":
            granted = _granted_operations(run, account, snapshots)
            if granted:
                state = "connected, authorized"
                operations = granted
            else:
                state = "connected, no active grant for this Run"
        detail = f" ({', '.join(operations)})" if 0 < len(operations) <= 8 else ""
        services.append(f"{provider}: {state}{detail}")
    return create_agent_tool(
        name="connect_integration",
        description=(
            "Call alone when the user's task needs missing or expired personal access. "
            f"Personal integration status for this Run: {'; '.join(services)}. "
            "Inactive or hidden tools can already be authorized. Use search_tools and "
            "activate_tools for authorized operations. Per-call approval is separate from "
            "account connection and consent. "
            "Never ask for credentials. On connect, load the matching Skill if available and "
            "activate authorized tools. Respect cancellation. Never retry uncertain writes."
        ),
        parameters=schema,
        execute=unavailable,
        kind="builtin",
        policy_mode="question",
    )


async def ask_user(
    run_id, worker_task_id, turn, call_id, arguments, *, tool_name="ask_user",
    initial_checkpoint=None, snapshots=(), settings=None,
):
    connecting = tool_name == "connect_integration"
    try:
        if connecting:
            request = IntegrationPrompt.model_validate(arguments)
            call_arguments = request.model_dump()
            fields = {"integration": request.provider, "question": request.provider}
        else:
            call_arguments = AgentQuestionPrompt.model_validate(arguments).model_dump()
            fields = call_arguments
    except ValidationError:
        return AgentToolResult(
            content="Select a supported integration."
            if connecting
            else "Supply one nonblank question and at most six distinct, nonblank choices.",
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
            or (connecting and not can_connect(run))
            or not run.application_snapshot.get("interactive_tools", {}).get("ask_user")
        ):
            raise AgentRunnerError("This Run cannot ask interactive questions.")
        if (
            connecting
            and fields["integration"]
            not in run.application_snapshot["interactive_tools"]["integrations"]
        ):
            return AgentToolResult(
                content="This integration is not available in this task. Start a new task.",
                summary="Integration unavailable.",
                is_error=True,
            )
        if connecting:
            provider = fields["integration"]
            contract = run.application_snapshot["interactive_tools"]["integrations"][provider]
            if contract["operations"] and (
                run.access_source == "public"
                or provider in run.application_snapshot.get("resources", {}).get("integrations", {})
            ):
                fields.update(
                    operations=contract["operations"],
                    workspace_id=run.workspace_id,
                    consumer_id=run.consumer_id,
                )
        checkpoint = run.checkpoint
        if initial_checkpoint is not None:
            # A composer selection opens the same consent card before the first
            # agent turn. There is no model-generated tool call to replay.
            selection = run.application_snapshot["interactive_tools"].get("selected_integration")
            if (
                not connecting
                or not selection
                or selection["provider"] != fields["integration"]
                or checkpoint
                or initial_checkpoint["turn"] != 0
                or initial_checkpoint["tool_call_count"] != 0
                or initial_checkpoint["pending_tool_calls"]
                or run.max_tool_calls < 1
            ):
                raise AgentRunnerError("Invalid initial integration request.")
            checkpoint = initial_checkpoint
            checkpoint["tool_call_count"] = 1
        elif connecting and len(checkpoint.get("pending_tool_calls", [])) != 1:
            return AgentToolResult(
                content="Call connect_integration alone.",
                summary="Invalid integration request.",
                is_error=True,
            )
        existing = await repository.get_agent_tool_call(db, run.id, turn, call_id)
        if existing is not None:
            if (
                existing.tool_name != tool_name
                or existing.arguments != call_arguments
                or existing.status != "succeeded"
            ):
                raise AgentRunnerError("Question identity changed while resuming.")
            return AgentToolResult(
                content=existing.result_content,
                summary=existing.result_summary,
                output=existing.result_output,
            )

        if connecting:
            if any(
                q.get("integration") == fields["integration"] and q.get("answer") == "cancel"
                for q in run.checkpoint.get("harness", {}).get("questions", [])
            ):
                return AgentToolResult(
                    content="The user declined this connection. Continue without it.",
                    summary="Integration declined.",
                    is_error=True,
                )
        call = AgentToolCall(
            workspace_id=run.workspace_id,
            run_id=run.id,
            turn=turn,
            call_id=call_id,
            tool_name=tool_name,
            tool_kind="builtin",
            policy_mode="question",
            arguments=call_arguments,
        )
        if connecting and snapshots:
            # A provider may have expired since the model saw the tool catalog.
            account = await integration_status(
                db, run.workspace_id, run.consumer_id, provider, settings=settings
            )
            granted = _granted_operations(run, account, snapshots)
            if granted:
                call.status = "succeeded"
                call.started_at = call.finished_at = utc_now()
                call.result_summary = "Integration already authorized."
                call.result_content = (
                    f"{provider} is already authorized for this Run: {', '.join(granted)}. "
                    "Use search_tools and activate_tools for these operations."
                )
        call = await repository.create_agent_tool_call(db, call)
        if call.status == "succeeded":
            await db.commit()
            return AgentToolResult(content=call.result_content, summary=call.result_summary)
        question = AgentQuestion.model_validate(
            {"id": call.id, "turn": turn, **fields}
        ).model_dump()
        checkpoint.setdefault("harness", {}).setdefault("questions", []).append(
            question
        )
        if not await repository.save_agent_run_checkpoint(
            db, run.id, worker_task_id, checkpoint,
            "agent" if initial_checkpoint is not None else "tool",
        ) or not await repository.pause_agent_run_for_input(db, run.id, worker_task_id):
            raise AgentToolBusy(call_id, "Agent run lease was lost.")
        await repository.append_agent_run_event(
            db, run.workspace_id, run.id, {"type": "question", "question": question}
        )
        await db.commit()
    raise QuestionPaused(call_id, "Waiting for the user's answer.")
