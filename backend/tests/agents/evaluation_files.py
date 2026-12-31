"""Actual file assertions and multi-turn release gate contracts."""

import hashlib
from dataclasses import replace
from io import BytesIO
from unittest.mock import Mock
from uuid import uuid4
from zipfile import ZipFile

import tests.support  # noqa: F401
from openpyxl import Workbook

from app.domain.agents.evaluation import AgentEvaluationSuite
from app.domain.agents.evaluation_files import (
    EvaluationFileExpectation,
    EvaluationFileObservation,
    evaluate_files,
)
from scripts.agent_eval import _report, execute_case
from scripts.agent_eval_files import delivered_files, inspect_deliverable


def check_files():
    workbook = Workbook()
    workbook.active.title = "Data"
    workbook.active.append(["产品", "数量"])
    workbook.active.append(["甲", 12])
    data = BytesIO()
    workbook.save(data)
    expected = EvaluationFileExpectation.from_dict({"path": "data.xlsx", "cells": {"Data!B2": 12}, "text_contains": ["产品", "甲"]})
    observed = inspect_deliverable(expected, str(uuid4()), data.getvalue(), inspection_passed=True)
    assert not evaluate_files([expected], [observed])
    assert evaluate_files([replace(expected, cells={"Data!B2": 13})], [observed]) == ["file:1:cell:1"]
    assert evaluate_files([replace(expected, cells={"Data!B2": False})], [replace(observed, cells={"Data!B2": 0})]) == ["file:1:cell:1"]
    for path, address in (("../bad.xlsx", "Data!B2"), ("data.xlsx", "Data!ZZZ1"), ("data.xlsx", "Data!A1048577")):
        try:
            EvaluationFileExpectation.from_dict({"path": path, "cells": {address: 12}})
        except ValueError:
            pass
        else:
            raise AssertionError("Unsafe path or cell accepted.")
    doc = BytesIO()
    with ZipFile(doc, "w") as archive:
        archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>中文</w:t></w:r><w:r><w:t>报告</w:t></w:r></w:p></w:body></w:document>')
    expected = EvaluationFileExpectation.from_dict({"path": "report.docx", "text_contains": ["中文报告"]})
    assert not evaluate_files([expected], [inspect_deliverable(expected, str(uuid4()), doc.getvalue(), inspection_passed=True)])
    assert evaluate_files([expected], [EvaluationFileObservation(path=expected.path, error=True)]) == ["file:1:unreadable"]
    assert evaluate_files([expected], []) == ["file:1:missing"]


class DeliveryClient:
    def __init__(self, *, corrupt_old=False):
        self.calls = []
        self.files = {}
        self.corrupt_old = corrupt_old

    def request(self, method, path, payload=None):
        assert method == "POST" and path.endswith("/runs")
        self.calls.append(payload)
        run_id, artifact_id = str(uuid4()), str(uuid4())
        number = len(self.calls)
        self.files[artifact_id] = (run_id, f"private file content {number}".encode())
        return {
            "id": run_id, "status": "succeeded", "result": "done",
            "created_at": "2026-12-01T10:00:00Z",
            "model_usage": {"model_calls": 1, "reported_model_calls": 1, "total_tokens": 12},
            "execution_manifest": {"schema_version": 1, "model": {"fingerprint": "fixed"}},
            "events": [{"type": "tool", "tool_name": "bash", "status": "succeeded",
                        "created_at": "2026-12-01T10:00:01Z",
                        "output": {"artifacts": [{"artifact_id": artifact_id, "relative_path": "result.txt"}]}}],
        }

    def download_artifact(self, artifact_id, *, run_id):
        source_run, content = self.files[artifact_id]
        assert source_run == run_id
        if self.corrupt_old and len(self.files) == 3 and artifact_id == next(iter(self.files)):
            content = b"changed after delivery"
        return content, True


def check_multiturn():
    suite = AgentEvaluationSuite.from_dict({"cases": [{
        "id": "three-turn-edit", "goal": "private user goal",
        "expect": {"files": [{"path": "result.txt", "text_contains": ["content 1"]}]},
        "follow_ups": [
            {"goal": "edit", "expect": {"files": [{"path": "result.txt", "text_contains": ["content 2"], "changed": True}]}},
            {"goal": "edit again", "expect": {"files": [{"path": "result.txt", "text_contains": ["content 3"], "changed": True}]}},
        ],
    }]})
    client = DeliveryClient()
    result = execute_case(client, suite.cases[0], workspace_id="ws", agent_id="agent", sample=1, poll_seconds=0.01, timeout_seconds=10)
    assert result.passed, result.failures
    assert len(result.turns) == 3
    assert len({call["conversation_id"] for call in client.calls}) == 1
    assert len({call["request_id"] for call in client.calls}) == 3
    assert len({file["sha256"] for turn in result.turns for file in turn["files"]}) == 3
    passed, report = _report(suite, [result])
    assert passed and report["schema_version"] == 2
    quality = report["summary"]["quality"]
    assert quality["file_delivery"] == {"passed": 1, "total": 1, "pass_rate": 1}
    assert quality["first_file_ms"] == {"samples": 3, "median": 1000}
    assert quality["first_answer_ms"] == {"samples": 0, "median": None}
    assert quality["bash_calls"] == 3
    assert "private user goal" not in str(report) and "private file content" not in str(report)
    bad = execute_case(DeliveryClient(corrupt_old=True), suite.cases[0], workspace_id="ws", agent_id="agent", sample=1, poll_seconds=0.01, timeout_seconds=10)
    assert not bad.passed and "previous_file:1:changed" in bad.failures
    assert _report(suite, [bad])[1]["summary"]["quality"]["file_delivery"]["passed"] == 0
    artifact_id = str(uuid4())
    assert not delivered_files([{"type": "tool", "status": "failed", "output": {"artifact_id": artifact_id, "filename": "bad.txt"}}])
    assert hashlib.sha256(b"private file content 1").hexdigest() == result.turns[0]["files"][0]["sha256"]


def check_incomplete_sample():
    suite = AgentEvaluationSuite.from_dict({"cases": [{
        "id": "paused", "goal": "Ask", "expect": {"status": "awaiting_input"},
        "follow_ups": [{"goal": "Deliver", "expect": {"files": [{"path": "summary.txt"}]}}],
    }]})
    client = Mock()
    client.request.return_value = {"id": "paused", "status": "awaiting_input"}
    result = execute_case(
        client, suite.cases[0], workspace_id="ws", agent_id="agent",
        sample=1, poll_seconds=0.01, timeout_seconds=10,
    )
    assert not _report(suite, [result])[0]
    assert result.failures == ("turn:2:not_run",)
    assert len(result.turns) == client.request.call_count == 1
    quality = _report(suite, [result])[1]["summary"]["quality"]
    assert quality["file_delivery"]["pass_rate"] == 0
    assert quality["repeated_tool_rate"] is None


def check_queue_latency():
    suite = AgentEvaluationSuite.from_dict({"cases": [{
        "id": "latency", "goal": "Reply", "expect": {"max_duration_ms": 2000},
    }]})
    client = Mock()
    client.request.return_value = {
        "id": "delayed", "status": "succeeded", "result": "Done",
        "created_at": "2026-12-01T10:00:00Z",
        "started_at": "2026-12-01T10:01:00Z",
        "finished_at": "2026-12-01T10:01:01Z",
        "events": [{"type": "thought", "summary": "agent.answer_ready",
                    "status": "succeeded", "created_at": "2026-12-01T10:01:00.500Z"}],
    }
    result = execute_case(
        client, suite.cases[0], workspace_id="ws", agent_id="agent",
        sample=1, poll_seconds=0.01, timeout_seconds=10,
    )
    assert result.failures == ("duration_ms:61000",)
    (turn,) = result.turns
    assert turn["queue_ms"] == 60000 and turn["execution_ms"] == 1000
    assert turn["first_answer_ms"] == 60500
    quality = _report(suite, [result])[1]["summary"]["quality"]
    assert quality["first_answer_ms"]["median"] == 60500
    assert quality["queue_ms"] == {"samples": 1, "median": 60000}
    assert quality["duration_ms"]["median"] == 61000
    assert quality["execution_ms"]["median"] == 1000
    assert quality["model_usage"]["total_tokens"]["total"] is None


def check_quality():
    suite = AgentEvaluationSuite.from_dict({"cases": [{
        "id": "recall", "goal": "Recall both details", "samples": 3,
        "expect": {"retained_facts": ["private code", "private name"]},
    }]})
    call = {
        "type": "tool", "tool_name": "lookup", "turn": 1, "call_id": "a",
        "status": "succeeded", "input": {"value": "private argument", "page": 1},
    }
    client = Mock()
    results = []
    for sample, (compaction, answer) in enumerate((
        ("succeeded", "private code private name"),
        ("succeeded", "private code"),
        ("failed", "private code private name"),
    ), 1):
        client.request.return_value = {
            "id": str(sample), "status": "succeeded", "result": answer,
            "model_usage": {
                "model_calls": 2, "reported_model_calls": 2 if sample == 1 else 1,
                "input_tokens": 70, "output_tokens": 10, "total_tokens": 80,
            } if sample != 3 else {},
            "events": [
                {**call, "status": "running"}, call, dict(call),
                {**call, "turn": 2, "status": "failed",
                 "input": {"page": 1, "value": "private argument"}},
                {**call, "turn": 2, "call_id": "b", "input": {"page": 2}},
                {"type": "compaction", "status": compaction},
            ],
        }
        results.append(execute_case(
            client, suite.cases[0], workspace_id="ws", agent_id="agent",
            sample=sample, poll_seconds=0.01, timeout_seconds=10,
        ))
    assert results[0].passed
    assert results[1].failures == ("retained_fact_missing:2",)
    assert results[2].failures == ("compaction:not_observed",)
    passed, report = _report(suite, results)
    assert not passed and "private" not in str(report)
    quality = report["summary"]["quality"]
    usage = quality["model_usage"]
    assert usage["model_calls"] == {"samples": 2, "total": 4, "median": 2}
    assert usage["reported_model_calls"]["total"] == 3
    assert usage["input_tokens"] == {"samples": 1, "total": 70, "median": 70}
    assert usage["output_tokens"]["total"] == 10
    assert usage["total_tokens"]["total"] == 80
    assert quality["tool_calls"] == 9 and quality["tool_calls_per_turn"] == 3
    assert quality["repeated_tool_calls"] == 3 and quality["repeated_tool_rate"] == 0.333333
    assert quality["file_delivery"]["pass_rate"] is None
    assert quality["context_retention"] == {
        "expected": 6, "passed": 3, "total": 4, "pass_rate": 0.75,
    }


def main():
    check_files()
    check_multiturn()
    check_incomplete_sample()
    check_queue_latency()
    check_quality()
    print("AGENT_FILE_EVALUATION_OK")


if __name__ == "__main__":
    main()
