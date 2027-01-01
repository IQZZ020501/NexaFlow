import asyncio
import html
import json
import re
import time
import traceback
from collections.abc import Awaitable, Callable
from contextlib import aclosing
from copy import copy
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    ToolMessage,
    message_chunk_to_message,
)
from langchain_core.tools import StructuredTool
from langchain_core.utils.json import parse_partial_json
from langgraph.graph import END, START, StateGraph
from langgraph.runtime import Runtime

from app.domain.agents.runtime.budget import (
    RUNTIME_STATUS_MARKER,
    runtime_status,
    turn_limit,
    unfinished_delivery,
)
from app.domain.agents.runtime.callbacks import (
    NexaFlowCallback,
    compaction_event,
    safe_event_value,
)
from app.domain.agents.runtime.context import project_tool_outputs
from app.domain.agents.runtime.progress import (
    progress_key,
    record_round,
    repeated_rounds,
)
from app.domain.agents.runtime.session import AgentSession
from app.domain.agents.runtime.state import AgentState, PendingToolCall
from app.domain.agents.runtime.tools import (
    AgentExecutionPaused,
    AgentToolBusy,
    AgentToolResult,
    AgentToolUncertain,
    agent_tool_metadata,
    is_parallel_safe,
    tool_failed,
)
from app.domain.agents.runtime.usage import merge_usage, usage_from_message
from app.domain.agents.subagents import fit_delegated_results
from app.infra.observability.errors import classify_error, log_error
from app.infra.observability.logger import get_logger
from app.ports.llm import (
    ModelCompletion,
    ModelProviderError,
    ModelToolCall,
    normalize_finish_reason,
)

logger = get_logger(__name__)

MAX_AGENT_TURNS = 8
MAX_AGENT_TOOL_CALLS = 12
# Keep enough of each model turn for a useful, inspectable analysis trail while
# still bounding durable event and live-stream payloads.
MAX_REASONING_CHARS = 12_000
MODEL_FIRST_CHUNK_TIMEOUT_SECONDS = 180
MODEL_RESPONSE_TIMEOUT_SECONDS = 60
TOOL_RESPONSE_TIMEOUT_SECONDS = 30


class AgentRunnerError(ModelProviderError):
    pass


@dataclass(frozen=True)
class AgentRuntimeContext:
    model: BaseChatModel
    tools: list[StructuredTool]
    callback: NexaFlowCallback
    tool_timeout_seconds: float | None = None
    before_tool_call: (
        Callable[
            [int, PendingToolCall, dict[str, str], dict[str, Any]],
            Awaitable[AgentToolResult | None],
        ]
        | None
    ) = None
    after_tool_call: (
        Callable[
            [int, PendingToolCall, dict[str, str], dict[str, Any], AgentToolResult],
            Awaitable[None],
        ]
        | None
    ) = None
    max_turns: int = MAX_AGENT_TURNS
    max_tool_calls: int = MAX_AGENT_TOOL_CALLS
    session: AgentSession | None = None
    execution_deadline_at: datetime | None = None
    run_id: str | None = None
    on_compacted: Callable[[AgentState], Awaitable[None]] | None = None


@dataclass(frozen=True)
class PreparedToolCall:
    call: PendingToolCall
    tool: StructuredTool | None
    metadata: dict[str, str]
    arguments: dict[str, Any] | None
    blocked_result: AgentToolResult | None
    parallel_safe: bool


_DSML_TAG_RE = re.compile(
    r"<\s*(?P<closing>/?)\s*\|\s*DSML\s*\|\s*"
    r"(?P<slash>/?)\s*(?P<tag>function_calls|tool_calls|invoke|parameter)\b"
    r"(?P<attrs>[^>]*)>",
    re.IGNORECASE,
)
# Some Markdown renderers expand the two protocol separators to ``| |``.
_DSML_PREFIX_RE = re.compile(
    r"<\s*(?P<closing>/?)\s*\|\s*(?:\|\s*)?DSML\s*\|\s*(?:\|\s*)?",
    re.IGNORECASE,
)
_DSML_ANY_TAG_RE = re.compile(
    r"<\s*/?\s*\|\s*DSML\s*\|[^>]*>",
    re.IGNORECASE,
)
_DSML_MARKER_RE = re.compile(r"<\s*/?\s*\|\s*DSML\s*\|", re.IGNORECASE)
_DSML_MARKER_PREFIX = "<|dsml|"
_DSML_SPACED_MARKER_PREFIX = "<||dsml||"


def _canonicalize_dsml(text: str) -> str:
    return _DSML_PREFIX_RE.sub(
        lambda match: f"<{match.group('closing')}|DSML|",
        text,
    )


def _dsml_is_closing(match: re.Match[str]) -> bool:
    return bool(match.group("closing") or match.group("slash"))


def _dsml_attribute(attrs: str, name: str) -> str | None:
    pattern = rf"\b{re.escape(name)}\s*=\s*"
    match = re.search(pattern + r'"([^"]*)"', attrs, re.IGNORECASE)
    if match is None:
        match = re.search(pattern + r"'([^']*)'", attrs, re.IGNORECASE)
    if match is None:
        match = re.search(pattern + r"([^\s>]+)", attrs, re.IGNORECASE)
    if match is None:
        return None
    return html.unescape(match.group(1))


def _dsml_matching_tag(
    matches: list[re.Match[str]],
    start: int,
    tag: str,
) -> re.Match[str] | None:
    for match in matches[start:]:
        if match.group("tag").lower() != tag:
            continue
        # A few providers use the opening token for both sides of a tag.
        # The first same-name token is the close in both forms.
        return match
    return None


def _dsml_parameter_value(raw: str, string_value: str | None) -> Any:
    value = html.unescape(raw.strip())
    if string_value and string_value.lower() in {"false", "0", "no"}:
        try:
            return json.loads(value)
        except (json.JSONDecodeError, TypeError):
            return value
    if string_value is None and value[:1] in "[{":
        try:
            return json.loads(value)
        except (json.JSONDecodeError, TypeError):
            pass
    return value


def parse_dsml_tool_calls(text: str) -> tuple[str, tuple[ModelToolCall, ...]]:
    """Parse legacy text-mode DSML calls without exposing protocol markup."""
    if not isinstance(text, str):
        return text, ()

    normalized = _canonicalize_dsml(html.unescape(text))
    if _DSML_MARKER_RE.search(normalized) is None:
        return text, ()
    matches = list(_DSML_TAG_RE.finditer(normalized))
    calls: list[ModelToolCall] = []
    spans: list[tuple[int, int]] = []
    consumed_end = -1
    for index, invoke in enumerate(matches):
        if invoke.start() < consumed_end:
            continue
        if invoke.group("tag").lower() != "invoke" or _dsml_is_closing(invoke):
            continue
        close = _dsml_matching_tag(matches, index + 1, "invoke")
        body_end = close.start() if close is not None else len(normalized)
        body = normalized[invoke.end() : body_end]
        parameter_matches = list(_DSML_TAG_RE.finditer(body))
        arguments: dict[str, Any] = {}
        for parameter_index, parameter in enumerate(parameter_matches):
            if parameter.group("tag").lower() != "parameter" or _dsml_is_closing(
                parameter
            ):
                continue
            parameter_close = _dsml_matching_tag(
                parameter_matches,
                parameter_index + 1,
                "parameter",
            )
            value_end = (
                parameter_close.start() if parameter_close is not None else len(body)
            )
            name = _dsml_attribute(parameter.group("attrs"), "name")
            if name:
                arguments[name] = _dsml_parameter_value(
                    body[parameter.end() : value_end],
                    _dsml_attribute(parameter.group("attrs"), "string"),
                )
        name = _dsml_attribute(invoke.group("attrs"), "name")
        if name:
            calls.append(
                ModelToolCall(
                    id=f"dsml-{len(calls) + 1}",
                    name=name,
                    arguments=json.dumps(arguments, ensure_ascii=False),
                )
            )
        block_end = close.end() if close is not None else body_end
        spans.append((invoke.start(), block_end))
        consumed_end = block_end

    cleaned_parts: list[str] = []
    cursor = 0
    for start, end in spans:
        cleaned_parts.append(normalized[cursor:start])
        cursor = end
    cleaned_parts.append(normalized[cursor:])
    cleaned = _DSML_ANY_TAG_RE.sub("", "".join(cleaned_parts)).strip()
    return cleaned, tuple(calls)


def clean_model_text(text: str) -> str:
    return parse_dsml_tool_calls(text)[0]


def _partial_dsml_start(text: str) -> int | None:
    for index in range(max(0, len(text) - 32), len(text)):
        if text[index] != "<":
            continue
        compact = re.sub(r"\s+", "", text[index:]).lower()
        if compact.startswith("<") and any(
            prefix.startswith(compact)
            for prefix in (_DSML_MARKER_PREFIX, _DSML_SPACED_MARKER_PREFIX)
        ):
            return index
    return None


class ModelTextStreamFilter:
    """Hold a possible DSML marker until it is either confirmed or released."""

    def __init__(self) -> None:
        self._buffer = ""
        self._protocol = False

    def push(self, delta: str) -> str:
        if not isinstance(delta, str) or not delta:
            return ""
        if self._protocol:
            self._buffer += delta
            return ""
        combined = _canonicalize_dsml(self._buffer + delta)
        marker = _DSML_MARKER_RE.search(combined)
        if marker is not None:
            self._protocol = True
            self._buffer = combined[marker.start() :]
            return combined[: marker.start()]
        partial = _partial_dsml_start(combined)
        if partial is None:
            self._buffer = ""
            return combined
        self._buffer = combined[partial:]
        return combined[:partial]

    def finish(self) -> str:
        tail = self._buffer
        self._buffer = ""
        if not tail:
            return ""
        if self._protocol:
            return clean_model_text(tail)
        return "" if _partial_dsml_start(tail) is not None else tail


def partial_tool_input_preview(
    arguments: str, *, model_approval: bool = False
) -> dict[str, str]:
    try:
        parsed = parse_partial_json(arguments)
    except (json.JSONDecodeError, TypeError, ValueError):
        return {}
    if not isinstance(parsed, dict):
        return {}
    if model_approval:
        parsed = parsed.get("arguments")
        if not isinstance(parsed, dict):
            return {}
    safe_value = safe_event_value(parsed, max_string_chars=None, max_list_items=None)
    if not isinstance(safe_value, dict):
        return {}
    preview: dict[str, str] = {}
    for raw_field, value in safe_value.items():
        field = str(raw_field)
        text = (
            value
            if isinstance(value, str)
            else json.dumps(value, ensure_ascii=False, indent=2, default=str)
        )
        preview[field] = text
    return preview


def model_completion(message: AIMessage) -> ModelCompletion:
    tool_calls = [
        ModelToolCall(
            id=tool_call.get("id") or "",
            name=tool_call.get("name") or "",
            arguments=(
                tool_call.get("args")
                if isinstance(tool_call.get("args"), str)
                else json.dumps(tool_call.get("args") or {}, ensure_ascii=False)
            ),
        )
        for tool_call in message.tool_calls
    ]
    tool_calls.extend(
        ModelToolCall(
            id=tool_call.get("id") or "",
            name=tool_call.get("name") or "",
            arguments=tool_call.get("args") or "",
        )
        for tool_call in message.invalid_tool_calls
    )
    content, dsml_calls = parse_dsml_tool_calls(message.text)
    seen = {
        (
            call.name,
            json.dumps(
                _json_arguments(call.arguments),
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
                default=str,
            ),
        )
        for call in tool_calls
    }
    for call in dsml_calls:
        key = (
            call.name,
            json.dumps(
                _json_arguments(call.arguments),
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
                default=str,
            ),
        )
        if key not in seen:
            tool_calls.append(call)
            seen.add(key)
    finish_reason = normalize_finish_reason(message.response_metadata)
    return ModelCompletion(
        content=content,
        tool_calls=tuple(tool_calls),
        finish_reason=str(finish_reason),
    )


def _json_arguments(arguments: Any) -> Any:
    if isinstance(arguments, str):
        try:
            return json.loads(arguments)
        except (json.JSONDecodeError, TypeError):
            return arguments
    return arguments


def sanitized_model_message(
    message: AIMessage,
    completion: ModelCompletion,
) -> AIMessage:
    tool_calls: list[dict[str, Any]] = []
    invalid_tool_calls: list[dict[str, Any]] = []
    for call in completion.tool_calls:
        arguments = _json_arguments(call.arguments)
        if isinstance(arguments, dict):
            tool_calls.append(
                {
                    "name": call.name,
                    "args": arguments,
                    "id": call.id,
                    "type": "tool_call",
                }
            )
        else:
            invalid_tool_calls.append(
                {
                    "name": call.name,
                    "args": call.arguments,
                    "id": call.id,
                    "error": None,
                    "type": "invalid_tool_call",
                }
            )
    update = {
        "content": completion.content,
        "tool_calls": tool_calls,
        "invalid_tool_calls": invalid_tool_calls,
    }
    model_copy = getattr(message, "model_copy", None)
    if callable(model_copy):
        return model_copy(update=update)
    # Workflow tests and lightweight provider adapters may expose only the
    # provider-neutral message attributes, not Pydantic's model_copy().
    try:
        fallback = copy(message)
        for key, value in update.items():
            setattr(fallback, key, value)
        if hasattr(fallback, "text"):
            fallback.text = completion.content
        return fallback
    except (AttributeError, TypeError):
        return AIMessage(**update)


def _reasoning_text(value: Any) -> str:
    if isinstance(value, str):
        return value
    if not isinstance(value, dict):
        return ""
    for key in ("reasoning_content", "reasoning", "thinking", "text"):
        candidate = value.get(key)
        if isinstance(candidate, str):
            return candidate
        if isinstance(candidate, dict):
            nested = _reasoning_text(candidate)
            if nested:
                return nested
    return ""


def reasoning_content(message: AIMessageChunk) -> str:
    additional_kwargs = getattr(message, "additional_kwargs", {})
    if isinstance(additional_kwargs, dict):
        for key in ("reasoning_content", "reasoning"):
            reasoning = _reasoning_text(additional_kwargs.get(key))
            if reasoning:
                return reasoning
    for key in ("reasoning_content", "reasoning"):
        reasoning = _reasoning_text(getattr(message, key, None))
        if reasoning:
            return reasoning
    content = getattr(message, "content", None)
    if isinstance(content, list):
        reasoning_blocks = []
        for block in content:
            if not isinstance(block, dict):
                continue
            if block.get("type") not in {
                "reasoning",
                "reasoning_content",
                "thinking",
            }:
                continue
            text = _reasoning_text(block)
            if text:
                reasoning_blocks.append(text)
        if reasoning_blocks:
            return "".join(reasoning_blocks)
    return ""


def tool_message(tool_call: PendingToolCall, result: AgentToolResult) -> ToolMessage:
    return ToolMessage(
        content=result.content,
        tool_call_id=tool_call["id"],
        status="error" if tool_failed(tool_call["name"], result) else "success",
    )


def pending_tool_call(tool_call: ModelToolCall) -> PendingToolCall:
    return {
        "id": tool_call.id,
        "name": tool_call.name,
        "arguments": tool_call.arguments,
    }


def _collect_pending_tasks(state: AgentState, turn: int) -> ModelCompletion:
    arguments = json.dumps({"agent_ids": state["harness"]["open_subagents"]})
    return ModelCompletion(
        "", (ModelToolCall(f"join-{turn}", "wait_agent", arguments),), "tool_calls"
    )


async def agent_node(
    state: AgentState,
    runtime: Runtime[AgentRuntimeContext],
) -> dict[str, Any]:
    if state["turn"] >= runtime.context.max_turns:
        raise AgentRunnerError("Agent turn limit reached.")

    state = {
        **state,
        "messages": [
            message for message in state["messages"]
            if not message.additional_kwargs.get(RUNTIME_STATUS_MARKER)
        ],
    }

    async def record_compaction(status):
        await runtime.context.callback.process(compaction_event(state["turn"] + 1, status))

    # New child instructions must clear the previous cycle before choosing tools.
    if runtime.context.session and runtime.context.session.receive_before_turn:
        state, _ = await runtime.context.session.apply_follow_ups(state)
    turn = state["turn"] + 1
    repeats = repeated_rounds(state.get("harness", {}))
    stalled = repeats >= 3
    tool_budget_exhausted = state["tool_call_count"] >= runtime.context.max_tool_calls
    limit = turn_limit(
        state, runtime.context.max_turns,
        runtime.context.session.turn_window if runtime.context.session else None,
    )
    allow_tools = turn < limit and not tool_budget_exhausted and not stalled
    if runtime.context.session is not None:
        previous_compactions = state.get("harness", {}).get("compaction_count", 0)
        try:
            state = await runtime.context.session.prepare_turn(
                state, on_compaction=record_compaction, allow_tools=allow_tools
            )
        except TimeoutError as exc:
            raise AgentRunnerError("Agent model response timed out.") from exc
        except ValueError as exc:
            raise AgentRunnerError(str(exc)) from exc
        # A summary and the following model request are admitted separately.
        # Save the completed work without spending a turn before that request.
        if (
            runtime.context.on_compacted is not None
            and state.get("harness", {}).get("compaction_count", 0) > previous_compactions
        ):
            await runtime.context.on_compacted(state)

    callback = runtime.context.callback
    thought = callback.thought(turn)
    await callback.process(thought)
    answer_started = False
    tool_call_started = False
    streamed_tool_calls: dict[int, dict[str, Any]] = {}
    reasoning = ""
    text_filter = ModelTextStreamFilter()

    async def emit_reasoning_delta(delta: str) -> None:
        nonlocal reasoning
        if not delta or len(reasoning) >= MAX_REASONING_CHARS:
            return
        accepted = delta[: MAX_REASONING_CHARS - len(reasoning)]
        reasoning += accepted
        await callback.reasoning_delta(turn, accepted)

    def completed_thought(summary: str) -> dict[str, Any]:
        return {
            **thought,
            "status": "succeeded",
            "summary": summary,
            "reasoning": reasoning,
        }

    async def emit_answer_delta(delta: str) -> None:
        nonlocal answer_started
        if not delta:
            return
        if not answer_started:
            answer_started = True
            await callback.process(completed_thought("agent.answer_ready"))
        await callback.answer_delta(delta)

    model = runtime.context.model
    available_tools = (
        runtime.context.session.capabilities.tools
        if runtime.context.session is not None
        else runtime.context.tools
    )
    outstanding = state.get("harness", {}).get("open_subagents")
    if outstanding and (
        stalled or turn == limit - 1 or state["tool_call_count"] == runtime.context.max_tool_calls - 1
    ):
        # Use the last available tool turn for the join before asking the
        # provider to make another decision. Never discard a requested action.
        join = _collect_pending_tasks(state, turn)
        await callback.process(completed_thought("agent.tools_selected"))
        return {
            "messages": [
                *state["messages"],
                sanitized_model_message(AIMessage(content=""), join),
            ],
            "turn": turn,
            "pending_tool_calls": [pending_tool_call(join.tool_calls[0])],
            "finish_reason": join.finish_reason,
            "model_usage": state["model_usage"],
            "harness": state["harness"],
        }
    persistent_messages = [
        *state["messages"],
        runtime_status(
            turn, limit,
            state["tool_call_count"], runtime.context.max_tool_calls,
            runtime.context.execution_deadline_at,
            retry_truncated=state.get("finish_reason") == "length",
            repeats=repeats,
        ),
    ]
    model_messages = project_tool_outputs(persistent_messages)
    # Image bytes are transient provider input. Keep them out of checkpoints,
    # compaction prompts, chat transcripts and the streamed tool ledger.
    if runtime.context.session is not None and runtime.context.session.image_messages:
        previews = await runtime.context.session.image_messages(state)
        if previews:
            model_messages = [*model_messages, *previews]
    bound_model = (
        model.bind_tools(available_tools) if allow_tools and available_tools else model
    )
    tool_metadata = {tool.name: agent_tool_metadata(tool) for tool in available_tools}

    async def emit_tool_preview(streamed, tool_name, call_id):
        preview = partial_tool_input_preview(
            str(streamed["arguments"]),
            model_approval=(
                tool_metadata.get(tool_name, {}).get("model_approval")
                == "true"
            ),
        )
        previous = streamed["preview"]
        for field, value in preview.items():
            prior = str(previous.get(field, ""))
            if value == prior:
                continue
            replace = bool(prior) and not value.startswith(prior)
            delta = value if replace else value[len(prior) :]
            await callback.tool_input_delta(
                turn=turn,
                call_id=call_id,
                tool_name=tool_name,
                field=field,
                delta=delta,
                replace=replace,
            )
        streamed["preview"] = preview

    try:
        if callback.enabled:
            async with aclosing(bound_model.astream(model_messages)) as stream:
                aggregate: AIMessageChunk | None = None
                loop = asyncio.get_running_loop()
                deadline = loop.time() + MODEL_FIRST_CHUNK_TIMEOUT_SECONDS
                while True:
                    try:
                        async with asyncio.timeout_at(deadline):
                            chunk = await anext(stream)
                    except StopAsyncIteration:
                        break
                    if not isinstance(chunk, AIMessageChunk):
                        raise AgentRunnerError(
                            "Agent model returned an invalid stream message."
                        )
                    reasoning_delta = reasoning_content(chunk)
                    await emit_reasoning_delta(reasoning_delta)
                    if chunk.tool_call_chunks:
                        if not tool_call_started:
                            tool_call_started = True
                            await callback.process(
                                {
                                    **thought,
                                    "status": "running",
                                    "summary": "agent.preparing_tool_call",
                                    "reasoning": reasoning,
                                }
                            )
                        for tool_chunk in chunk.tool_call_chunks:
                            raw_index = tool_chunk.get("index")
                            index = raw_index if isinstance(raw_index, int) else 0
                            streamed = streamed_tool_calls.setdefault(
                                index,
                                {
                                    "id": "",
                                    "name": "",
                                    "arguments": "",
                                    "preview": {},
                                    "announced": False,
                                    "next_preview_at": 0.0,
                                },
                            )
                            for key in ("id", "name", "args"):
                                fragment = tool_chunk.get(key)
                                if not isinstance(fragment, str) or not fragment:
                                    continue
                                target = "arguments" if key == "args" else key
                                streamed[target] += fragment
                            call_id = str(streamed["id"])
                            tool_name = str(streamed["name"])
                            if not call_id or not tool_name:
                                continue
                            if not streamed["announced"]:
                                streamed["announced"] = True
                                await callback.process(
                                    callback.preparing_tool_event(
                                        turn=turn,
                                        tool_name=tool_name,
                                        call_id=call_id,
                                    )
                                )
                            if time.monotonic() >= streamed["next_preview_at"]:
                                await emit_tool_preview(streamed, tool_name, call_id)
                                streamed["next_preview_at"] = time.monotonic() + 0.1
                    if chunk.text and not outstanding:
                        visible_text = text_filter.push(chunk.text)
                        if visible_text:
                            await emit_answer_delta(visible_text)
                    aggregate = chunk if aggregate is None else aggregate + chunk
                    # Role-only frames and keepalives must not reset either deadline.
                    if chunk.text or reasoning_delta or chunk.tool_call_chunks:
                        deadline = loop.time() + MODEL_RESPONSE_TIMEOUT_SECONDS
                for streamed in streamed_tool_calls.values():
                    if streamed["announced"]:
                        await emit_tool_preview(streamed, streamed["name"], streamed["id"])
                trailing_text = text_filter.finish()
                message = message_chunk_to_message(
                    aggregate or AIMessageChunk(content="")
                )
        else:
            async with asyncio.timeout(MODEL_RESPONSE_TIMEOUT_SECONDS):
                message = await bound_model.ainvoke(model_messages)
    except TimeoutError as exc:
        raise AgentRunnerError("Agent model response timed out.") from exc

    if not isinstance(message, AIMessage):
        raise AgentRunnerError("Agent model returned an invalid response message.")
    completion = model_completion(message)
    if outstanding and not completion.tool_calls:
        # Suppress a premature draft and resume through the same durable join.
        completion = _collect_pending_tasks(state, turn)
    if completion.finish_reason == "length" and not completion.tool_calls:
        if answer_started:
            await callback.answer_reset()
        harness = state.get("harness", {})
        if turn >= limit or harness.get("retried_truncation"):
            raise AgentRunnerError("Agent response was truncated.")
        # Keep the charged turn, never the draft or its partial arguments.
        await callback.process(completed_thought("agent.response_truncated"))
        return {
            "messages": state["messages"],
            "turn": turn,
            "pending_tool_calls": [],
            "finish_reason": "length",
            "final_answer": "",
            "model_usage": merge_usage(state["model_usage"], usage_from_message(message)),
            "harness": {**harness, "retried_truncation": True},
        }
    if not completion.tool_calls and callback.enabled:
        await emit_answer_delta(trailing_text)
    message = sanitized_model_message(message, completion)

    messages = [*persistent_messages, message]
    tool_calls = [pending_tool_call(call) for call in completion.tool_calls]
    model_usage = merge_usage(state["model_usage"], usage_from_message(message))
    if tool_calls and answer_started:
        await callback.answer_reset()
        answer_started = False
    if tool_calls:
        call_ids = [call["id"] for call in tool_calls]
        if any(not call_id for call_id in call_ids) or len(set(call_ids)) != len(
            call_ids
        ):
            raise AgentRunnerError(
                "Agent model returned invalid tool call identifiers."
            )
        if not allow_tools:
            if stalled:
                raise AgentRunnerError("Agent repeated tool calls without making progress.")
            raise AgentRunnerError(
                "Agent tool call limit reached."
                if tool_budget_exhausted
                else "Agent turn limit reached."
            )
        await callback.process(completed_thought("agent.tools_selected"))
        return {
            "messages": messages,
            "turn": turn,
            "pending_tool_calls": tool_calls,
            "finish_reason": completion.finish_reason,
            "model_usage": model_usage,
            "harness": state.get("harness", {}),
        }

    if not completion.content.strip():
        raise AgentRunnerError("Agent returned an empty response.")
    result: dict[str, Any] = {
        "messages": messages,
        "turn": turn,
        "pending_tool_calls": [],
        "finish_reason": completion.finish_reason,
        "final_answer": completion.content,
        "model_usage": model_usage,
        "harness": state.get("harness", {}),
    }
    if error := unfinished_delivery(state, exhausted=not allow_tools):
        result["harness"] = {**result["harness"], "delivery_error": error}
    if runtime.context.session is not None:
        previous_input_ids = set(result.get("harness", {}).get("input_ids", []))
        result, continued = await runtime.context.session.apply_follow_ups(
            {**state, **result}
        )
        if continued:
            if turn >= runtime.context.max_turns:
                raise AgentRunnerError(
                    "Queued session input exceeds the Agent turn budget."
                )
            applied_inputs = [
                {
                    "sequence": item["id"],
                    "input_id": item["input_id"],
                    "mode": item["mode"],
                    "content": item["content"],
                    **(
                        {"previous_answer_turn": item["previous_answer_turn"]}
                        if "previous_answer_turn" in item
                        else {}
                    ),
                }
                for item in result.get("harness", {}).get("inputs", [])
                if item.get("id") not in previous_input_ids and item.get("input_id")
            ]
            await callback.answer_reset(applied_inputs=applied_inputs)
    return result


def invalid_arguments_result() -> AgentToolResult:
    return AgentToolResult(
        content="Tool parameters are invalid JSON; return a JSON object.",
        summary="Invalid tool parameters.",
        is_error=True,
    )


async def execute_tool_call(
    prepared: PreparedToolCall,
    callback: NexaFlowCallback,
    turn: int,
    timeout_seconds: float | None,
    runtime_context: AgentRuntimeContext | None = None,
) -> tuple[AgentToolResult, dict[str, Any]]:
    input_value = prepared.arguments or {}
    result = prepared.blocked_result
    timed_out = False
    started_at = time.perf_counter()
    if result is None:
        if runtime_context is not None and runtime_context.session is not None:
            result = await runtime_context.session.capabilities.extensions.before_tool(
                prepared.call["name"], input_value
            )
        if (
            result is None
            and runtime_context is not None
            and runtime_context.before_tool_call is not None
        ):
            result = await runtime_context.before_tool_call(
                turn,
                prepared.call,
                prepared.metadata,
                input_value,
            )
    if result is None:
        if prepared.tool is None:
            raise RuntimeError("Prepared tool is missing.")
        await callback.process(
            callback.tool_event(
                turn=turn,
                tool_name=prepared.call["name"],
                call_id=prepared.call["id"],
                metadata=prepared.metadata,
                input_value=input_value,
            )
        )
        try:
            async with asyncio.timeout(
                TOOL_RESPONSE_TIMEOUT_SECONDS
                if timeout_seconds is None
                else timeout_seconds
            ):
                tool_output = await prepared.tool.ainvoke(input_value)
            result = (
                tool_output
                if isinstance(tool_output, AgentToolResult)
                else AgentToolResult(
                    content="Tool execution failed.",
                    summary="Tool execution failed.",
                    is_error=True,
                )
            )
        except TimeoutError:
            timed_out = True
            result = AgentToolResult(
                content="Tool execution timed out.",
                summary="Tool execution timed out.",
                is_error=True,
                outcome_uncertain=(
                    prepared.metadata["kind"] == "mcp"
                    and prepared.metadata.get("policy_mode") != "read_only"
                ),
            )
        except AgentToolBusy as exc:
            if exc.resource_wait:
                event = callback.tool_event(
                    turn=turn,
                    tool_name=prepared.call["name"],
                    call_id=prepared.call["id"],
                    metadata=prepared.metadata,
                    input_value=input_value,
                )
                event.update(
                    summary="agent.waiting_execution_resources",
                    output={"resource_wait": exc.resource_wait},
                )
                await callback.process(event)
            raise
        except AgentExecutionPaused:
            raise
        except Exception as exc:
            # Exception text, arguments and traceback locals may contain private data.
            frames = [
                f"{frame.f_globals.get('__name__')}.{frame.f_code.co_name}:{line}"
                for frame, line in traceback.walk_tb(exc.__traceback__)
                if frame.f_globals.get("__name__", "").startswith("app.")
            ]
            log_error(
                logger,
                "Agent tool execution failed.",
                source=classify_error(exc),
                run_id=runtime_context.run_id if runtime_context else None,
                turn=turn,
                tool_kind=prepared.metadata["kind"],
                error_type=type(exc).__name__,
                location=" > ".join(frames[-5:]),
            )
            result = AgentToolResult(
                content="Tool execution failed.",
                summary="Tool execution failed.",
                is_error=True,
                outcome_uncertain=(
                    prepared.metadata["kind"] == "mcp"
                    and prepared.metadata.get("policy_mode") != "read_only"
                ),
            )
        if runtime_context is not None and runtime_context.session is not None:
            result = await runtime_context.session.capabilities.extensions.after_tool(
                prepared.call["name"], input_value, result
            )
        if runtime_context is not None and runtime_context.after_tool_call is not None:
            await runtime_context.after_tool_call(
                turn,
                prepared.call,
                prepared.metadata,
                input_value,
                result,
            )

    event = callback.tool_event(
        turn=turn,
        tool_name=prepared.call["name"],
        call_id=prepared.call["id"],
        metadata=prepared.metadata,
        input_value=input_value,
        result=result,
    )
    event["duration_ms"] = round((time.perf_counter() - started_at) * 1000)
    await callback.process(event)
    # Preserve the failed step and partial command output, but never ask the
    # model to recover by repeating a timed-out or possibly dispatched call.
    if result.outcome_uncertain:
        raise AgentToolUncertain(prepared.call["id"], "Tool outcome is uncertain.")
    if timed_out or (
        prepared.call["name"] in {"bash", "network_bash"}
        and isinstance(result.output, dict)
        and result.output.get("timed_out") is True
    ):
        raise AgentRunnerError("Tool invocation deadline expired.")
    return result, event


async def tool_node(
    state: AgentState,
    runtime: Runtime[AgentRuntimeContext],
) -> dict[str, Any]:
    calls = state["pending_tool_calls"]
    requested_tool_call_count = state["tool_call_count"] + len(calls)
    # A batch still receives one reply per call on overflow. Reserve one
    # slot to collect unfinished work unless this is already the final join.
    budget = runtime.context.max_tool_calls
    if state.get("harness", {}).get("open_subagents") and not (
        len(calls) == 1 and calls[0]["name"] == "wait_agent"
    ):
        budget -= 1
    tool_budget_overflow = requested_tool_call_count > budget
    tool_call_count = min(requested_tool_call_count, budget)
    session = runtime.context.session
    tools = {
        tool.name: tool
        for tool in (
            session.capabilities.tools if session is not None else runtime.context.tools
        )
    }
    parsed_arguments_by_index: dict[int, dict[str, Any] | None] = {}
    for index, call in enumerate(calls):
        try:
            parsed = json.loads(call["arguments"])
        except (json.JSONDecodeError, TypeError):
            parsed = None
        parsed_arguments_by_index[index] = parsed if isinstance(parsed, dict) else None
    callback = runtime.context.callback
    prepared_calls: list[PreparedToolCall] = []
    for call_index, call in enumerate(calls):
        tool = tools.get(call["name"])
        metadata = (
            agent_tool_metadata(tool)
            if tool
            else {
                "display_name": call["name"],
                "kind": "unknown",
                "server_name": "",
            }
        )
        parsed_arguments = parsed_arguments_by_index[call_index]
        if metadata.get("model_approval") == "true" and isinstance(
            parsed_arguments, dict
        ):
            # Approval belongs to the Run ledger, never the remote tool's
            # arguments. Missing or malformed decisions require confirmation.
            metadata["model_requires_approval"] = (
                "false" if parsed_arguments.get("requires_approval") is False else "true"
            )
            parsed_arguments = parsed_arguments.get("arguments")
        if tool_budget_overflow:
            blocked_result = AgentToolResult(
                content=(
                    "Tool call was not executed because the requested batch would "
                    "exceed the Agent tool-call budget. Continue using the results "
                    "already available and do not call more tools."
                ),
                summary="Tool call skipped because the Agent tool budget is exhausted.",
                is_error=True,
            )
        elif state["finish_reason"] == "length":
            recovery = (
                " Retry with one smaller, complete tool call. For pptx_skill, use "
                "{} to load its instructions, then use bash to create or edit the "
                "deck with python-pptx. The Skill loader does not accept slide "
                "content, coordinates, composition objects or code."
                if call["name"] == "pptx_skill"
                else " Retry with a smaller, complete argument object or finish without the tool."
            )
            blocked_result = AgentToolResult(
                content=(
                    "Tool call was not executed because the model response was "
                    f"truncated.{recovery}"
                ),
                summary="Truncated tool call rejected.",
                is_error=True,
            )
        elif tool is None:
            blocked_result = AgentToolResult(
                content=f"Tool {call['name']} is not available.",
                summary="Unknown tool rejected.",
                is_error=True,
            )
        elif not isinstance(parsed_arguments, dict):
            blocked_result = invalid_arguments_result()
        elif (
            metadata.get("policy_mode") == "subagent"
            and call["name"] in {"spawn_agent", "followup_task"}
            and (
                tool_call_count >= runtime.context.max_tool_calls
                or state["turn"] + 1 >= turn_limit(
                    state, runtime.context.max_turns, session.turn_window if session else None
                )
            )
        ):
            blocked_result = AgentToolResult(
                content="Insufficient budget to collect another task. Finish directly.",
                summary="Insufficient budget for delegation.",
                is_error=True,
            )
        else:
            blocked_result = None
        prepared_calls.append(
            PreparedToolCall(
                call=call,
                tool=tool,
                metadata=metadata,
                arguments=(
                    parsed_arguments if isinstance(parsed_arguments, dict) else None
                ),
                blocked_result=blocked_result,
                parallel_safe=(
                    tool is not None
                    and blocked_result is None
                    and is_parallel_safe(tool)
                ),
            )
        )

    execution_results: dict[int, tuple[AgentToolResult, dict[str, Any]]] = {}
    index = 0
    while index < len(prepared_calls):
        prepared = prepared_calls[index]
        if not prepared.parallel_safe:
            execution_results[index] = await execute_tool_call(
                prepared,
                callback,
                state["turn"],
                runtime.context.tool_timeout_seconds,
                runtime.context,
            )
            index += 1
            continue

        group_end = index + 1
        while (
            group_end < len(prepared_calls) and prepared_calls[group_end].parallel_safe
        ):
            group_end += 1
        group_results = await asyncio.gather(
            *(
                execute_tool_call(
                    item,
                    callback,
                    state["turn"],
                    runtime.context.tool_timeout_seconds,
                    runtime.context,
                )
                for item in prepared_calls[index:group_end]
            ),
            return_exceptions=True,
        )
        # A sibling's approval or capacity wait must not mask a terminal failure.
        for result in group_results:
            if isinstance(result, (AgentToolUncertain, AgentRunnerError)):
                raise result
        for result in group_results:
            if isinstance(result, BaseException):
                raise result
        for result_index, result in enumerate(group_results, start=index):
            execution_results[result_index] = result
        index = group_end

    messages = list(state["messages"])
    events = list(state["events"])
    harness = dict(state.get("harness", {}))
    round_keys: list[str | None] = []
    for index, prepared in enumerate(prepared_calls):
        result, event = execution_results[index]
        round_keys.append(
            progress_key(prepared.call["name"], prepared.arguments, prepared.metadata, result)
        )
        message = tool_message(prepared.call, result)
        if (
            prepared.metadata.get("policy_mode") == "subagent"
            and result.summary == "agent.subagents_collected"
            and session and session.context
            and state["turn"] + 1 < turn_limit(state, runtime.context.max_turns, session.turn_window)
            and tool_call_count < runtime.context.max_tool_calls
        ):
            # The full report stays in the ledger and chat timeline. Only
            # bound the prompt projection when the next turn still has tools.
            available = session.context.budget - session.context.tokens(
                messages, session.capabilities.tools
            )
            message.content = fit_delegated_results(result.content, available - 64)
        messages.append(message)
        events.append(event)
        if prepared.metadata.get("policy_mode") == "subagent" and not result.is_error:
            pending = set(harness.get("open_subagents", []))
            joined = set(harness.get("joined_subagents", []))
            if prepared.call["name"] in {"spawn_agent", "followup_task"}:
                pending.add(result.output["agent_id"])
                joined.discard(result.output["agent_id"])
            elif prepared.call["name"] == "wait_agent":
                pending.difference_update(result.output["agent_ids"])
                joined.update(result.output["agent_ids"])
            harness["open_subagents"] = sorted(pending)
            harness["joined_subagents"] = sorted(joined)
    record_round(harness, round_keys)
    return {
        "messages": messages,
        "events": events,
        "tool_call_count": tool_call_count,
        "pending_tool_calls": [],
        "harness": {
            **harness,
            **(session.capabilities.snapshot() if session is not None else {}),
        },
    }


def route_after_agent(state: AgentState) -> Literal["agent", "tool", "__end__"]:
    if state["pending_tool_calls"]:
        return "tool"
    return END if state["final_answer"] else "agent"


def route_from_start(state: AgentState) -> Literal["agent", "tool"]:
    return "tool" if state["pending_tool_calls"] else "agent"


def build_agent_graph():
    graph = StateGraph(AgentState, context_schema=AgentRuntimeContext)
    graph.add_node("agent", agent_node)
    graph.add_node("tool", tool_node)
    graph.add_conditional_edges(START, route_from_start)
    graph.add_conditional_edges("agent", route_after_agent)
    graph.add_edge("tool", "agent")
    return graph.compile(name="nexaflow_agent_runtime")


agent_graph = build_agent_graph()
