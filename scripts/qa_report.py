"""Publish only allowlisted numeric summaries and an offline report with recent history."""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import tempfile
from pathlib import Path

LIVE = {
    "samples": "任务数",
    "executed_turns": "执行轮次",
    "pass_rate": "任务通过率",
    "file_pass_rate": "文件交付通过率",
    "duration_ms": "每轮耗时中位数 (ms)",
    "first_file_ms": "首份合格文件中位耗时 (ms)",
    "model_calls": "模型调用次数",
    "tokens": "已报告 Token",
    "bash_calls": "命令执行次数",
    "bash_failures": "命令失败次数",
    "bash_timeouts": "其中超时次数",
    "bash_diagnostics": "退出码为 0 但含报错的次数",
    "repeated_bash_errors": "相同命令重复异常次数",
    "error_task_pass_rate": "出现命令异常的任务通过率",
    "repeated_tool_rate": "重复工具请求比例",
}
FIELDS = {
    **LIVE,
    "load_p95_8": "8 个请求 P95 (s)",
    "load_p95_32": "32 个请求 P95 (s)",
    "load_p95": "100 个请求 P95 (s)",
    "availability": "可用率",
    "checks": "站点检查次数",
    "burst_p95": "每小时压测最慢 P95 (s)",
    "visual": "四类文件最大变化比例",
}
RATIOS = {
    "pass_rate",
    "file_pass_rate",
    "availability",
    "visual",
    "error_task_pass_rate",
    "repeated_tool_rate",
}


def sanitize(data):
    record = {}
    for name in FIELDS:
        value = data.get(name)
        if (
            type(value) in (int, float)
            and 0 <= value <= (1 if name in RATIOS else 1e15)
            and math.isfinite(value)
        ):
            record[name] = value
    record["run"] = int(data["run"])
    record["ok"] = data.get("ok") is True
    return record


def collect(directory, run, ok):
    def read(name, default):
        path = directory / f"{name}.json"
        return json.loads(path.read_text()) if path.is_file() else default

    live, health = read("live", {}), read("health", {})
    result = {key: live.get(key) for key in LIVE}
    for key in ("availability", "checks"):
        result[key] = health.get(key)
    for item in read("load", []):
        count = item["requests"]
        result["load_p95" if count == 100 else f"load_p95_{count}"] = item["p95_seconds"]
    if bursts := read("bursts", []):
        result["burst_p95"] = max(item["p95_seconds"] for item in bursts)
    visual = read("visual", {})
    if len(visual) == 4 and all("changed_fraction" in item for item in visual.values()):
        result["visual"] = max(item["changed_fraction"] for item in visual.values())
    return sanitize({**result, "run": run, "ok": ok})


def history(run):
    # Never execute or embed HTML from a downloaded artifact.
    previous = subprocess.check_output(
        [
            "gh",
            "run",
            "list",
            "--workflow",
            "quality.yml",
            "--branch",
            "main",
            "--limit",
            "25",
            "--json",
            "databaseId,status",
        ],
        text=True,
        timeout=30,
    )
    for item in json.loads(previous):
        number = int(item["databaseId"])
        if number >= run or item["status"] != "completed":
            continue
        with tempfile.TemporaryDirectory() as directory:
            fetch = subprocess.run(
                [
                    "gh",
                    "run",
                    "download",
                    str(number),
                    "-n",
                    "quality-report",
                    "-D",
                    directory,
                ],
                capture_output=True,
                check=False,
                timeout=45,
            )
            path = Path(directory) / "metrics.json"
            if fetch.returncode or not path.is_file() or path.stat().st_size > 4096:
                continue
            old = sanitize(json.loads(path.read_text()))
            if old["run"] == number:
                yield old


def display(name, value):
    if value is None:
        return "—"
    return f"{value:.2%}" if name in RATIOS else f"{value:,.2f}".removesuffix(".00")


def write_report(output, current, prior):
    output.mkdir(parents=True, exist_ok=True)
    current = sanitize(current)
    (output / "metrics.json").write_text(json.dumps(current, allow_nan=False))
    rows = [current, *(sanitize(item) for item in prior)]
    columns = "".join(
        f"""<th>{row["run"] or "本地"} · {"通过" if row["ok"] else "未通过"}</th>""" for row in rows
    )
    body = []
    for name, title in FIELDS.items():
        cells = []
        for index, row in enumerate(rows):
            value = row.get(name)
            baseline = next((r[name] for r in rows[index + 1 :] if name in r), None)
            delta = ""
            if baseline is not None and value is not None:
                amount = value - baseline
                delta = f"{amount * 100:+.2f} pp" if name in RATIOS else f"{amount:+.2f}"
            cells.append(f"<td>{display(name, value)}<small>{delta}</small></td>")
        body.append(f'<tr><th scope="row">{title}</th>{"".join(cells)}</tr>')
    guidance = (
        "第一列数据为本次执行。小字为相对前一次有效记录的变化，pp 表示百分点。"
        if len(rows) > 1
        else "当前仅有一次记录，尚无法比较趋势。"
    )
    (output / "index.html").write_text(
        f"""<!doctype html><html lang="zh-Hans"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>NexaFlow 质量趋势</title><style>
body{{font:15px system-ui;color:#132843;background:#f4f7fb;margin:4vw auto;max-width:1080px;padding:0 16px}}
section{{overflow:auto;max-height:70vh}}table{{background:white;border-spacing:0;min-width:100%}}
td,th{{padding:10px 16px;text-align:right;white-space:nowrap;border-bottom:1px solid #ccd7e5;font-variant-numeric:tabular-nums}}
tr th:first-child{{text-align:left;position:sticky;left:0;white-space:normal;min-width:140px}}
tbody th{{background:white}}thead th{{background:#183c56;color:white;position:sticky;top:0;z-index:1}}
thead th:first-child{{z-index:2}}tbody td:first-of-type{{background:#e1f5ef}}
small{{display:block;color:#526585;margin-top:5px}}
</style><h1>NexaFlow 质量趋势</h1>
<p>{guidance}缺测项显示为 —。</p>
<section><table><thead><tr><th>指标</th>{columns}</tr></thead>
<tbody>{"".join(body)}</tbody></table></section>
<p>任务与文件来自真实模型。压测使用本地模拟模型。可用率仅覆盖本次观测时段。</p></html>""",
        encoding="utf-8",
    )
    if summary := os.getenv("GITHUB_STEP_SUMMARY"):
        with Path(summary).open("a") as stream:
            print("## 质量报告\n\n|指标|结果|\n|---|---:|", file=stream)
            for name, title in FIELDS.items():
                print(f"|{title}|{display(name, current.get(name))}|", file=stream)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--history", action="store_true")
    args = parser.parse_args()
    run_id = int(os.getenv("GITHUB_RUN_ID", "0"))
    if args.input.is_file():
        record = sanitize(json.loads(args.input.read_text()))
        if record["run"] != run_id:
            parser.error("Report belongs to another run")
    else:
        record = collect(args.input, run_id, os.getenv("QUALITY_STATUS") == "success")
    write_report(args.output, record, history(run_id) if args.history else ())
