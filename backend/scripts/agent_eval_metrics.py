"""Aggregate the live evaluation's redacted, per-Run measurements."""

import json
import re
from statistics import median
from typing import Any

from app.domain.agents.evaluation import AgentEvaluationResult, AgentEvaluationSuite


def tool_metrics(events: list[Any]) -> dict[str, int]:
    """Count completed calls once. Equal requests need not mean equal results."""
    completed = {}
    for index, event in enumerate(events):
        if (
            not isinstance(event, dict)
            or event.get("type") != "tool"
            or event.get("status") not in ("succeeded", "failed")
            or not event.get("tool_name")
            or event.get("summary") == "agent.subagent"
        ):
            continue
        call_id = event.get("call_id")
        identity = (event.get("turn"), call_id) if call_id else index
        completed[identity] = event

    bash = comparable = repeats = diagnostics = failures = timeouts = repeated_failures = 0
    seen = set()
    failed_commands = set()
    for event in completed.values():
        name = event["tool_name"]
        command_issue = False
        if name in ("bash", "network_bash"):
            bash += 1
            output = event.get("output")
            if isinstance(output, str):
                try:
                    output = json.loads(output)
                except ValueError:
                    output = None
            output = output if isinstance(output, dict) else {}
            timeout = output.get("timed_out") is True
            timeouts += timeout
            command_issue = timeout or event["status"] == "failed" or output.get("exit_code") not in (0, None)
            failures += command_issue
            if not command_issue and output.get("exit_code") == 0:
                # A pipeline can hide an earlier nonzero exit. Keep this advisory
                # separate from the delivery verdict and never include raw output.
                command_issue = any(
                    isinstance(output.get(key), str) and re.search(
                        r"(?m)^(?:Traceback \(most recent call last\):|[^\n]{1,100}: error: (?:unrecognized arguments|the following arguments are required))",
                        output[key][:32768],
                    ) is not None
                    for key in ("stdout", "stderr")
                )
                diagnostics += command_issue
        arguments = event.get("input")
        if not isinstance(arguments, dict):
            continue
        signature = (name, json.dumps(arguments, sort_keys=True))
        if command_issue:
            repeated_failures += signature in failed_commands
            failed_commands.add(signature)
        comparable += 1
        repeats += signature in seen
        seen.add(signature)
    return {
        "tool_calls": len(completed),
        "bash_calls": bash,
        "bash_diagnostics": diagnostics,
        "bash_failures": failures,
        "bash_timeouts": timeouts,
        "repeated_bash_errors": repeated_failures,
        "comparable_tool_calls": comparable,
        "repeated_tool_calls": repeats,
    }


def _ratio(count: int, total: int) -> float | None:
    return round(count / total, 6) if total else None


def _score(passed: int, total: int) -> dict[str, int | float | None]:
    return {"passed": passed, "total": total, "pass_rate": _ratio(passed, total)}


def _model_usage(turns: list[dict[str, Any]]) -> dict[str, Any]:
    """Only compare token costs of Runs with usage for every model call."""
    usage = [turn["model_usage"] for turn in turns]
    complete = [
        item for item in usage
        if item.get("model_calls", 0) > 0
        and item.get("reported_model_calls") == item["model_calls"]
    ]
    summary = {}
    for key in ("model_calls", "reported_model_calls", "input_tokens", "output_tokens", "total_tokens"):
        source = complete if key.endswith("_tokens") else usage
        samples = [item[key] for item in source if key in item]
        summary[key] = {
            "samples": len(samples),
            "total": sum(samples) if samples else None,
            "median": median(samples) if samples else None,
        }
    return summary


def quality_summary(
    suite: AgentEvaluationSuite, results: list[AgentEvaluationResult]
) -> dict[str, Any]:
    turns = [turn for result in results for turn in result.turns]
    tools = {
        key: sum(turn[key] for turn in turns)
        for key in (
            "tool_calls", "bash_calls", "bash_diagnostics", "bash_failures", "bash_timeouts",
            "repeated_bash_errors", "comparable_tool_calls", "repeated_tool_calls",
        )
    }

    def latency(key: str) -> dict[str, Any]:
        samples = [turn[key] for turn in turns if turn[key] is not None]
        return {"samples": len(samples), "median": median(samples) if samples else None}

    # Include planned file turns even if the sample paused before reaching them.
    file_turns = {}
    expected_facts = 0
    expected_citations = 0
    for case in suite.cases:
        for step in (case, *case.follow_ups):
            expected_facts += case.samples * len(step.expectation.retained_facts)
            expected_citations += case.samples * len(step.expectation.citations)
            if step.expectation.files:
                file_turns[case.id] = file_turns.get(case.id, 0) + 1
    deliveries = [result for result in results if result.case_id in file_turns]
    delivered = sum(
        sum(turn["files_passed"] is True for turn in result.turns) == file_turns[result.case_id]
        and not any(failure.startswith("previous_file:") for failure in result.failures)
        for result in deliveries
    )
    retained = sum(turn["retained_facts"] for turn in turns)
    checked = sum(turn["checked_facts"] for turn in turns)
    with_errors = [
        result for result in results
        if any(turn["bash_failures"] or turn["bash_diagnostics"] for turn in result.turns)
    ]
    return {
        "executed_turns": len(turns),
        **tools,
        "tool_calls_per_turn": _ratio(tools["tool_calls"], len(turns)),
        "repeated_tool_rate": _ratio(tools["repeated_tool_calls"], tools["comparable_tool_calls"]),
        "model_usage": _model_usage(turns),
        **{
            key: latency(key) for key in (
                "duration_ms", "queue_ms", "execution_ms", "first_answer_ms", "first_file_ms"
            )
        },
        "file_delivery": _score(delivered, len(deliveries)),
        "passed_after_bash_error": _score(sum(result.passed for result in with_errors), len(with_errors)),
        "context_retention": {"expected": expected_facts, **_score(retained, checked)},
        **{
            key: _score(sum(turn[key] for turn in turns), expected_citations)
            for key in ("evidence_retrieval", "answer_claims", "citation_matches")
        },
    }
