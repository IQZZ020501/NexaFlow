"""Run a release-gate evaluation suite against a live NexaFlow Agent."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import uuid
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from app.domain.agents.evaluation import (
    AgentEvaluationCase,
    AgentEvaluationObservation,
    AgentEvaluationResult,
    AgentEvaluationSuite,
    agent_evaluation_gate,
    evaluate_agent_observation,
)
from scripts.agent_eval_files import MAX_FILE, delivered_files, observe_deliverables
from scripts.agent_eval_metrics import quality_summary, tool_metrics

TERMINAL_RUN_STATUSES = frozenset(
    {"succeeded", "failed", "cancelled", "awaiting_approval", "awaiting_input"}
)


class AgentEvaluationError(RuntimeError):
    """A bounded, user-safe live evaluation error."""


@dataclass
class EvaluationBudget:
    remaining: int

    def charge(self, usage):
        calls = usage.get("model_calls")
        tokens = usage.get("total_tokens")
        if (
            type(calls) is not int or calls <= 0 or usage.get("reported_model_calls") != calls
            or type(tokens) is not int or tokens <= 0
        ):
            raise AgentEvaluationError("Incomplete token usage. Further evaluation stopped.")
        self.remaining -= tokens
        if self.remaining < 0:
            raise AgentEvaluationError("Reported token budget exceeded.")


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args: Any, **_kwargs: Any) -> None:
        return None


class AgentEvaluationClient:
    def __init__(self, base_url: str, token: str, *, request_timeout: float) -> None:
        self.base_url = base_url.rstrip("/")
        parsed = urlsplit(self.base_url)
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            raise AgentEvaluationError("The evaluation base URL is invalid.")
        if parsed.username is not None or parsed.password is not None:
            raise AgentEvaluationError("The evaluation base URL must not contain credentials.")
        if parsed.scheme == "http" and parsed.hostname not in {
            "127.0.0.1",
            "::1",
            "localhost",
        }:
            raise AgentEvaluationError(
                "Evaluation Bearer tokens require HTTPS except on loopback."
            )
        self.token = token
        self.request_timeout = request_timeout
        self.opener = build_opener(_NoRedirect())

    def request(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        data = None
        headers = {
            "Accept": "application/json",
            "Authorization": f"Bearer {self.token}",
        }
        if payload is not None:
            data = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        request = Request(
            f"{self.base_url}{path}",
            data=data,
            headers=headers,
            method=method,
        )
        try:
            with self.opener.open(request, timeout=self.request_timeout) as response:
                value = json.loads(response.read().decode("utf-8"))
        except HTTPError as exc:
            detail = f"HTTP {exc.code}"
            try:
                body = json.loads(exc.read(4096).decode("utf-8"))
                if isinstance(body, dict) and isinstance(body.get("detail"), str):
                    detail = f"{detail}: {body['detail'][:300]}"
            except (UnicodeDecodeError, ValueError):
                pass
            raise AgentEvaluationError(detail) from exc
        except (TimeoutError, URLError) as exc:
            raise AgentEvaluationError(type(exc).__name__) from exc
        except (UnicodeDecodeError, ValueError) as exc:
            raise AgentEvaluationError("The API returned invalid JSON.") from exc
        if not isinstance(value, dict):
            raise AgentEvaluationError("The API returned an invalid response object.")
        return value

    def download_artifact(self, artifact_id: str, *, run_id: str) -> tuple[bytes, bool]:
        if str(uuid.UUID(artifact_id)) != artifact_id:
            raise AgentEvaluationError("Invalid delivered file identity.")
        request = Request(
            f"{self.base_url}/api/v1/artifacts/{artifact_id}/content",
            headers={"Authorization": f"Bearer {self.token}"},
        )
        try:
            with self.opener.open(request, timeout=self.request_timeout) as response:
                if response.headers.get("X-NexaFlow-Artifact-ID") != artifact_id or response.headers.get("X-NexaFlow-Run-ID") != run_id:
                    raise AgentEvaluationError("Delivered file does not belong to the observed Run.")
                content = response.read(MAX_FILE + 1)
                if not 0 < len(content) <= MAX_FILE:
                    raise AgentEvaluationError("Delivered file exceeds evaluation limits.")
                checked = response.headers.get("X-NexaFlow-File-Check") == "nexaflow-file-check/1"
                return content, checked
        except (HTTPError, URLError, TimeoutError) as exc:
            raise AgentEvaluationError("Delivered file could not be read.") from exc


def _parse_timestamp(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


def _elapsed_ms(start: Any, end: Any) -> int | None:
    first, last = _parse_timestamp(start), _parse_timestamp(end)
    if first is None or last is None or (first.tzinfo is None) != (last.tzinfo is None):
        return None
    return round((last - first).total_seconds() * 1000) if last >= first else None


def _knowledge_hits(events: list[Any]) -> tuple[dict[str, Any], ...]:
    hits = []
    for event in events:
        if (
            not isinstance(event, dict)
            or event.get("type") != "tool"
            or event.get("status") != "succeeded"
            or (
                event.get("tool_kind") != "knowledge"
                and event.get("summary") != "agent.subagents_collected"
            )
        ):
            continue
        output = event.get("output")
        if isinstance(output, dict) and isinstance(output.get("hits"), list):
            hits.extend(hit for hit in output["hits"] if isinstance(hit, dict))
    return tuple(hits)


def observation_from_run(
    run: dict[str, Any],
    *,
    fallback_seconds: float,
) -> AgentEvaluationObservation:
    events = run.get("events")
    safe_events = events if isinstance(events, list) else []
    observed = tuple(
        str(event.get("tool_name"))
        for event in safe_events
        if isinstance(event, dict)
        and event.get("type") == "tool"
        and isinstance(event.get("tool_name"), str)
        and event.get("tool_name")
    )
    successful = tuple(
        str(event.get("tool_name"))
        for event in safe_events
        if isinstance(event, dict)
        and event.get("type") == "tool"
        and event.get("status") == "succeeded"
        and isinstance(event.get("tool_name"), str)
        and event.get("tool_name")
    )
    sources = run.get("sources")
    safe_sources = sources if isinstance(sources, list) else []
    usage = run.get("model_usage")
    created, started, finished = (run.get(key) for key in ("created_at", "started_at", "finished_at"))
    duration = _elapsed_ms(created, finished)
    first_answer = min(
        (
            elapsed for event in safe_events
            if isinstance(event, dict) and event.get("type") == "thought"
            and event.get("summary") == "agent.answer_ready"
            and event.get("status") == "succeeded"
            and (elapsed := _elapsed_ms(created, event.get("created_at"))) is not None
        ),
        default=None,
    )
    return AgentEvaluationObservation(
        status=str(run.get("status") or "unknown"),
        answer=str(run.get("result") or ""),
        successful_tool_names=successful,
        observed_tool_names=observed,
        source_count=len(safe_sources),
        sources=tuple(
            source for source in safe_sources
            if isinstance(source, dict) and isinstance(source.get("source_ref"), str)
        ),
        knowledge_hits=_knowledge_hits(safe_events),
        model_usage=usage if isinstance(usage, dict) else {},
        duration_ms=duration if duration is not None else max(0, round(fallback_seconds * 1000)),
        queue_ms=_elapsed_ms(created, started),
        execution_ms=_elapsed_ms(started, finished),
        first_answer_ms=first_answer,
        compacted=any(
            isinstance(event, dict) and event.get("type") == "compaction"
            and event.get("status") == "succeeded" for event in safe_events
        ),
    )


def _quality_evidence(
    run: dict[str, Any], turn: AgentEvaluationCase, observation: AgentEvaluationObservation,
    failures: tuple[str, ...],
) -> dict[str, Any]:
    events = run.get("events")
    events = events if isinstance(events, list) else []
    facts = turn.expectation.retained_facts if observation.compacted else ()
    citations = turn.expectation.citations
    files_passed = first_file = None
    if turn.expectation.files:
        files_passed = observation.status == "succeeded" and not any(
            failure.startswith("file:") for failure in failures
        )
        if files_passed:
            # Match the exact accepted versions, ignoring earlier drafts.
            accepted = {file.artifact_id for file in observation.files}
            first_file = min(
                (
                    elapsed for event in events
                    if isinstance(event, dict)
                    and (elapsed := _elapsed_ms(run.get("created_at"), event.get("created_at"))) is not None
                    and accepted.intersection(delivered_files([event]).values())
                ),
                default=None,
            )
    return {
        **tool_metrics(events),
        "compacted": observation.compacted,
        "checked_facts": len(facts),
        "retained_facts": sum(fact in observation.answer for fact in facts),
        "evidence_retrieval": len(citations) - sum(f.startswith("retrieval:") for f in failures),
        "answer_claims": sum(rule.claim in observation.answer for rule in citations),
        "citation_matches": len(citations) - sum(f.startswith("citation:") for f in failures),
        "files_passed": files_passed,
        "first_file_ms": first_file,
    }


def execute_case(
    client: AgentEvaluationClient,
    case: AgentEvaluationCase,
    *,
    workspace_id: str,
    agent_id: str,
    sample: int,
    poll_seconds: float,
    timeout_seconds: float,
    budget: EvaluationBudget | None = None,
) -> AgentEvaluationResult:
    root = (
        "/api/v1/workspaces/"
        f"{quote(workspace_id, safe='')}/agents/{quote(agent_id, safe='')}"
    )
    deadline = time.monotonic() + timeout_seconds
    conversation = str(uuid.uuid4())
    previous = {}
    saved_files = []
    failures = []
    evidence = []
    run_id = ""
    turns = (case, *case.follow_ups)
    for number, turn in enumerate(turns, 1):
        started = time.monotonic()
        if started >= deadline:
            failures.append(f"turn:{number}:timed_out")
            break
        if budget is not None and budget.remaining <= 0:
            raise AgentEvaluationError("Reported token budget exhausted.")
        run = client.request(
            "POST", f"{root}/runs",
            {"goal": turn.goal, "conversation_id": conversation, "request_id": str(uuid.uuid4())},
        )
        run_id = run.get("id")
        if not isinstance(run_id, str) or not run_id:
            raise AgentEvaluationError("The create-run response omitted the run id.")
        while str(run.get("status") or "") not in TERMINAL_RUN_STATUSES:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                cancelled = client.request("POST", f"{root}/runs/{quote(run_id, safe='')}/cancel")
                run = {**cancelled, "status": "timed_out"}
                break
            time.sleep(min(poll_seconds, remaining))
            run = client.request("GET", f"{root}/runs/{quote(run_id, safe='')}")
        observation = replace(
            observation_from_run(run, fallback_seconds=time.monotonic() - started),
            files=observe_deliverables(client, run, turn.expectation.files, previous),
        )
        if budget is not None:
            budget.charge(observation.model_usage)
        result = evaluate_agent_observation(turn, observation, sample=sample)
        prefix = f"turn:{number}:" if case.follow_ups else ""
        failures.extend(prefix + item for item in result.failures)
        for file in observation.files:
            if not file.error:
                previous[file.path] = file.sha256
                saved_files.append((run_id, file.artifact_id, file.sha256))
        evidence.append({
            "run_id": run_id,
            "duration_ms": observation.duration_ms,
            "queue_ms": observation.queue_ms,
            "execution_ms": observation.execution_ms,
            "first_answer_ms": observation.first_answer_ms,
            **_quality_evidence(run, turn, observation, result.failures),
            "model_usage": {key: value for key, value in observation.model_usage.items() if key in {"input_tokens", "output_tokens", "total_tokens", "model_calls", "reported_model_calls"} and type(value) in {int, float}},
            "execution_manifest": run.get("execution_manifest", {}),
            "files": [{"artifact_id": file.artifact_id, "sha256": file.sha256, "inspection_passed": file.inspection_passed, "readable": not file.error} for file in observation.files],
        })
        if run.get("status") != "succeeded":
            break
    # A pause can satisfy this turn's assertion, but cannot satisfy later turns.
    for number in range(len(evidence) + 1, len(turns) + 1):
        if f"turn:{number}:timed_out" not in failures:
            failures.append(f"turn:{number}:not_run")
    if case.follow_ups:
        for index, (source_run_id, artifact_id, digest) in enumerate(saved_files, 1):
            try:
                content, _ = client.download_artifact(artifact_id, run_id=source_run_id)
                if hashlib.sha256(content).hexdigest() != digest:
                    failures.append(f"previous_file:{index}:changed")
            except AgentEvaluationError:
                failures.append(f"previous_file:{index}:unreadable")
    return AgentEvaluationResult(
        case_id=case.id, category=case.category, sample=sample,
        required=case.required, passed=not failures, failures=tuple(failures),
        run_id=run_id, turns=tuple(evidence),
    )


def _report(
    suite: AgentEvaluationSuite,
    results: list[AgentEvaluationResult],
) -> tuple[bool, dict[str, Any]]:
    passed, summary = agent_evaluation_gate(suite, results)
    summary["quality"] = quality_summary(suite, results)
    return passed, {
        "schema_version": 2,
        "gate": "passed" if passed else "failed",
        "summary": summary,
        "results": [
            {
                "case_id": result.case_id,
                "category": result.category,
                "sample": result.sample,
                "required": result.required,
                "passed": result.passed,
                "failures": list(result.failures),
                "run_id": result.run_id,
                "turns": list(result.turns),
            }
            for result in results
        ],
    }


def _load_suite(path: Path) -> AgentEvaluationSuite:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise AgentEvaluationError(f"Unable to read dataset: {exc}") from exc
    except ValueError as exc:
        raise AgentEvaluationError("The evaluation dataset is invalid JSON.") from exc
    try:
        return AgentEvaluationSuite.from_dict(payload)
    except ValueError as exc:
        raise AgentEvaluationError(str(exc)) from exc


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run a release-gate evaluation against one live Agent."
    )
    parser.add_argument("--dataset", required=True, type=Path)
    parser.add_argument(
        "--base-url",
        default=os.environ.get("NEXAFLOW_EVAL_BASE_URL", "http://127.0.0.1:8000"),
    )
    parser.add_argument(
        "--workspace-id", default=os.environ.get("NEXAFLOW_EVAL_WORKSPACE_ID")
    )
    parser.add_argument("--agent-id", default=os.environ.get("NEXAFLOW_EVAL_AGENT_ID"))
    parser.add_argument("--poll-seconds", type=float, default=1.0)
    parser.add_argument("--timeout-seconds", type=float, default=600.0)
    parser.add_argument("--request-timeout-seconds", type=float, default=30.0)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--max-runs", type=int)
    parser.add_argument("--max-reported-tokens", type=int)
    parser.add_argument("--metrics-only", action="store_true")
    args = parser.parse_args()
    if any(value is not None and value < 1 for value in (args.max_runs, args.max_reported_tokens)):
        parser.error("Evaluation limits must be positive.")
    if not args.workspace_id or not args.agent_id:
        parser.error("--workspace-id and --agent-id are required")
    if args.poll_seconds <= 0 or args.timeout_seconds <= 0:
        parser.error("poll and run timeout values must be positive")
    if args.request_timeout_seconds <= 0:
        parser.error("request timeout must be positive")
    return args


def main() -> int:
    args = parse_args()
    token = os.environ.get("NEXAFLOW_EVAL_TOKEN", "").strip()
    if not token:
        print("NEXAFLOW_EVAL_TOKEN is required.", file=sys.stderr)
        return 2
    try:
        suite = _load_suite(args.dataset)
        runs = sum(case.samples * (1 + len(case.follow_ups)) for case in suite.cases)
        if args.max_runs is not None and runs > args.max_runs:
            raise AgentEvaluationError("Dataset exceeds the authorized Run count.")
        budget = EvaluationBudget(args.max_reported_tokens) if args.max_reported_tokens else None
        client = AgentEvaluationClient(
            args.base_url,
            token,
            request_timeout=args.request_timeout_seconds,
        )
        results = [
            execute_case(
                client,
                case,
                workspace_id=args.workspace_id,
                agent_id=args.agent_id,
                sample=sample,
                poll_seconds=args.poll_seconds,
                timeout_seconds=args.timeout_seconds,
                budget=budget,
            )
            for case in suite.cases
            for sample in range(1, case.samples + 1)
        ]
        passed, report = _report(suite, results)
        if args.metrics_only:
            summary = report["summary"]
            metrics = summary["quality"]
            report = {
                "passed": passed, "samples": summary["total"], "pass_rate": summary["pass_rate"],
                "executed_turns": metrics["executed_turns"],
                "file_pass_rate": metrics["file_delivery"]["pass_rate"],
                "duration_ms": metrics["duration_ms"]["median"],
                "first_file_ms": metrics["first_file_ms"]["median"],
                "model_calls": metrics["model_usage"]["model_calls"]["total"],
                "error_task_pass_rate": metrics["passed_after_bash_error"]["pass_rate"],
                **{name: metrics[name] for name in (
                    "bash_calls", "bash_failures", "bash_timeouts", "bash_diagnostics",
                    "repeated_bash_errors", "repeated_tool_rate",
                )},
                "tokens": metrics["model_usage"]["total_tokens"]["total"],
            }
        rendered = json.dumps(report, ensure_ascii=False, indent=2)
        print(rendered)
        if args.output is not None:
            try:
                args.output.parent.mkdir(parents=True, exist_ok=True)
                args.output.write_text(rendered + "\n", encoding="utf-8")
            except OSError as exc:
                raise AgentEvaluationError(
                    f"Unable to write evaluation report: {exc}"
                ) from exc
        return 0 if passed else 1
    except AgentEvaluationError as exc:
        detail = "See the private QA environment." if args.metrics_only else str(exc)
        print(f"Agent evaluation failed: {detail}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
