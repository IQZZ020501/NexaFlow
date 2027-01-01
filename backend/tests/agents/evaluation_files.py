"""Actual file assertions and multi-turn release gate contracts."""

import hashlib
import json
import os
from contextlib import redirect_stderr, redirect_stdout
from dataclasses import replace
from io import BytesIO, StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch
from uuid import uuid4
from zipfile import ZipFile

import tests.support  # noqa: F401
from openpyxl import Workbook, load_workbook
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from app.domain.agents.evaluation import AgentEvaluationSuite
from app.domain.agents.evaluation_files import (
    EvaluationFileExpectation,
    EvaluationFileObservation,
    evaluate_files,
)
from scripts import agent_eval
from scripts.agent_eval import (
    AgentEvaluationError,
    EvaluationBudget,
    _report,
    execute_case,
)
from scripts.agent_eval_files import delivered_files, inspect_deliverable
from scripts.agent_eval_metrics import tool_metrics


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


def check_budget():
    suite = AgentEvaluationSuite.from_dict({"cases": [{
        "id": "capped", "goal": "First", "follow_ups": [{"goal": "Next"}],
    }]})
    for limit in (11, 12):
        client = DeliveryClient()
        try:
            execute_case(
                client, suite.cases[0], workspace_id="ws", agent_id="agent",
                sample=1, poll_seconds=0.01, timeout_seconds=10, budget=EvaluationBudget(limit),
            )
        except AgentEvaluationError:
            assert len(client.calls) == 1
        else:
            raise AssertionError("Evaluation continued after the budget")
    for usage in ({}, {"model_calls": 2, "reported_model_calls": 1, "total_tokens": 10}):
        try:
            EvaluationBudget(100).charge(usage)
        except AgentEvaluationError:
            continue
        raise AssertionError("Missing usage was treated as zero")


def check_metrics_cli():
    with TemporaryDirectory() as temp:
        dataset = Path(temp) / "dataset.json"
        dataset.write_text(json.dumps({"cases": [{
            "id": "private-case", "goal": "private prompt",
            "expect": {"files": [{"path": "result.txt", "text_contains": ["content 1"]}]},
        }]}))
        arguments = [
            "agent_eval", "--workspace-id", "private-workspace", "--agent-id", "private-agent",
            "--dataset", str(dataset), "--metrics-only", "--max-runs", "1",
            "--max-reported-tokens", "15",
        ]
        client = DeliveryClient()
        with (
            patch.dict(os.environ, {"NEXAFLOW_EVAL_TOKEN": "private-token"}),
            patch("sys.argv", arguments),
            patch.object(agent_eval, "AgentEvaluationClient", return_value=client),
            redirect_stdout(StringIO()) as output,
            redirect_stderr(StringIO()) as errors,
        ):
            assert agent_eval.main() == 0
            metrics = json.loads(output.getvalue())
            assert metrics["passed"] and metrics["samples"] == metrics["executed_turns"] == 1
            assert metrics["tokens"] == 12 and metrics["file_pass_rate"] == 1
            assert metrics["error_task_pass_rate"] is None
            assert all(value is None or type(value) in (float, int, bool) for value in metrics.values())
            dataset.write_text(json.dumps({"cases": [{
                "id": "private-case", "goal": "private prompt", "follow_ups": [{"goal": "Next"}],
            }]}))
            assert agent_eval.main() == 2 and len(client.calls) == 1
            assert "private-" not in errors.getvalue()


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


def check_command_diagnostics():
    event = {"type": "tool", "tool_name": "bash", "turn": 1, "call_id": "one", "status": "succeeded"}
    diagnostic = {"exit_code": 0, "stderr": "Traceback (most recent call last):\nprivate"}
    completed = {**event, "output": diagnostic}
    metrics = tool_metrics([
        completed, completed, {**event, "call_id": "two", "output": json.dumps({
            "stdout": "usage: inspect\ninspect_deck.py: error: unrecognized arguments: --expect-cjk", "exit_code": 0,
        })},
        {**event, "call_id": "three", "output": {"exit_code": 0, "stderr": "warning"}},
        {**completed, "call_id": "four", "status": "failed"},
        {**event, "call_id": "five", "output": "plain text"},
    ])
    assert metrics["bash_calls"] == 5 and metrics["bash_diagnostics"] == 2
    assert metrics["bash_failures"] == 1 and not metrics["bash_timeouts"]
    timeout = {**event, "output": {"timed_out": True, "exit_code": 124}, "input": {"command": "private"}}
    retry = tool_metrics([timeout, {**timeout, "call_id": "retry"}])
    assert retry["bash_failures"] == retry["bash_timeouts"] == 2
    assert retry["repeated_bash_errors"] == 1
    assert "private" not in str(metrics)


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


def check_structured_delivery():
    suite = AgentEvaluationSuite.from_dict(json.loads(
        (Path(__file__).resolve().parents[3] / "docs/AGENT_EVALUATION_CASES.json").read_text()
    ))
    cases = {case.id: case for case in suite.cases}

    def check(rule, document):
        stream = BytesIO()
        document.save(stream)
        observed = inspect_deliverable(rule, "sample", stream.getvalue(), inspection_passed=True, previous_hash="older")
        return evaluate_files([rule], [observed])

    deck = Presentation()
    title, summary, trend = [deck.slides.add_slide(deck.slide_layouts[5]) for _ in range(3)]
    title.shapes.title.text = "交付跟踪"
    dimensions = (Inches(1), Inches(1), Inches(7), Inches(4))
    table = summary.shapes.add_table(3, 4, *dimensions).table
    task = cases["delivery-slides"]
    first = task.expectation.files[0]
    second = task.follow_ups[0].expectation.files[0]
    for index, row in enumerate(first.table_rows):
        for column, value in enumerate(row.cells):
            table.cell(index, column).text = value
    table.cell(2, 3).text = "未启动"
    trend.shapes.title.text = "达成率 四月 62% 五月 70% 六月 75%"
    assert check(first, deck) == ["file:1:table_row:3", "file:1:chart_series:1"]
    table.cell(2, 3).text = "进行中"
    data = CategoryChartData()
    data.categories = ["四月", "五月", "六月"]
    data.add_series("达成率", [0.62, 0.70, 0.75], number_format="0%")
    chart = trend.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, *dimensions, data).chart
    assert not check(first, deck)
    # A cached chart can look right until Edit Data reopens the stale workbook.
    book_part = chart.part.chart_workbook.xlsx_part
    original = book_part.blob
    book = load_workbook(BytesIO(original))
    book.active["B4"] = 0.99
    changed = BytesIO()
    book.save(changed)
    book_part.blob = changed.getvalue()
    assert check(first, deck) == ["file:1:chart_series:1"]
    book_part.blob = original
    assert check(second, deck) == ["file:1:table_row:3", "file:1:chart_series:1"]
    table.cell(2, 2).text = "20%"
    table.cell(2, 3).text = "已完成"
    for labels, fmt, failures in (
        (["四月", "六月", "五月"], "0%", ["file:1:chart_series:1"]),
        (["四月", "五月", "六月"], "0", ["file:1:chart_series:1"]),
        (["四月", "五月", "六月"], "0%", []),
    ):
        update = CategoryChartData()
        update.categories = labels
        update.add_series("达成率", [0.62, 0.70, 0.80], number_format=fmt)
        chart.replace_data(update)
        assert check(second, deck) == failures
    # Presentation order is authoritative, even after Office reorders slide parts.
    order = deck.slides._sldIdLst
    order.insert(0, order[-1])
    assert "file:1:page_text:1" in check(second, deck)

    word = cases["dispatch-document"].expectation.files[0]
    for counts, failures in (
        (("36", "12"), []),
        (("12", "36"), ["file:1:table_row:2", "file:1:table_row:3"]),
    ):
        rows = (("仓库", "物料", "件数"), ("南仓", "零件甲", counts[0]), ("北仓", "零件乙", counts[1]))
        body = "".join(
            "<w:tr>" + "".join(f"<w:tc><w:p><w:r><w:t>{v}</w:t></w:r></w:p></w:tc>" for v in row) + "</w:tr>"
            for row in rows
        )
        stream = BytesIO()
        with ZipFile(stream, "w") as archive:
            archive.writestr("word/document.xml", f'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>发运单 合计 48 件</w:t></w:r></w:p><w:tbl>{body}</w:tbl></w:body></w:document>')
        result = inspect_deliverable(word, "sample", stream.getvalue(), inspection_passed=True)
        assert evaluate_files([word], [result]) == failures

    pdf = PdfWriter()
    for text in ("NF-204", "REV-310"):
        page = pdf.add_blank_page(400, 400)
        font = DictionaryObject({NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"), NameObject("/BaseFont"): NameObject("/Helvetica")})
        page[NameObject("/Resources")][NameObject("/Font")] = DictionaryObject({NameObject("/F1"): font})
        content = DecodedStreamObject()
        content.set_data(f"BT /F1 14 Tf 50 200 Td ({text}) Tj ET".encode())
        page.replace_contents(content)
    stream = BytesIO()
    pdf.write(stream)
    rule = cases["handover-pdf"].expectation.files[0]
    result = inspect_deliverable(rule, "sample", stream.getvalue(), inspection_passed=True)
    assert evaluate_files([rule], [result]) == [
        "file:1:page_text:2", "file:1:page_text:4", "file:1:page_text:5",
    ]
    assert not evaluate_files([replace(rule, page_text=((1, "NF-204"), (2, "REV-310")))], [result])

    # The footer repeats the code. Its visible copy must not mask a blank primary field.
    field = replace(rule, page_text=((1, "NF-204"), (2, "REV-310")))
    pdf.pages[1].rotate(90)
    for color, failures in (("1", ["file:1:page_visibility:1"]), ("0", [])):
        pdf.pages[0]["/Contents"].set_data(
            f"BT /F1 14 Tf 50 200 Td (NF-20) Tj {color} g (4) Tj ET "
            "BT /F1 10 Tf 0 g 50 30 Td (NF-204) Tj ET".encode()
        )
        stream = BytesIO()
        pdf.write(stream)
        result = inspect_deliverable(field, "sample", stream.getvalue(), inspection_passed=True)
        assert result.page_text[0].count("NF-204") == 2
        assert evaluate_files([field], [result]) == failures

    for invalid in (
        {"table_rows": [{"cells": ["no slide"]}]},
        {"table_rows": [{"slide": 1, "cells": ["  "]}]},
        {"table_rows": [{"slide": 1, "cells": ["x" * 2001]}]},
        {"table_rows": [{"slide": 1, "cells": []}]},
        {"path": "bad.docx", "table_rows": [{"slide": 1, "cells": ["x"]}]},
        {"page_text": [{"page": True, "text": "x"}]},
        {"chart_series": [{"categories": ["x"], "values": [float("nan")]}]},
        {"chart_series": [{"categories": ["x"], "values": []}]},
        {"table_rows": [{"slide": 1, "cells": ["x"]}] * 51},
        {"path": "data.xlsx", "table_rows": [{"cells": ["x"]}]},
    ):
        try:
            EvaluationFileExpectation.from_dict({"path": "bad.pptx", **invalid})
        except ValueError:
            continue
        raise AssertionError("Invalid file rule accepted")


def main():
    check_files()
    check_structured_delivery()
    check_multiturn()
    check_budget()
    check_metrics_cli()
    check_incomplete_sample()
    check_queue_latency()
    check_command_diagnostics()
    check_quality()
    print("AGENT_FILE_EVALUATION_OK")


if __name__ == "__main__":
    main()
