"""Keep interactive Agents from replacing scheduled work with a reminder."""

import re
from typing import Any

from app.entities.runs import AgentRun

_AUTOMATION = re.compile(
    r"自[动動]化|定[时時](?:任[务務]|[执執]行)|\bautomations?\b", re.I
)
_RECURRING = re.compile(
    r"每(?:隔|天|日|周|週|星期|月|年|[个個]?工作日)|定期|定[时時]|"
    r"\b(?:every|daily|weekly|monthly|recurring|scheduled?)\b",
    re.I,
)
_WORK = re.compile(
    r"整理|[汇彙][总總]|[總总][结結]|[获獲]取|生成|[纪紀]要|[周週日月][報报]|"
    r"\b(?:collect|fetch|summari[sz]e|summar(?:y|ies)|reports?|minutes)\b",
    re.I,
)
_REQUEST_EVENT = re.compile(
    r"(?:安排|[预預][约約]|新建|[创創]建|添加|改期).{0,16}(?:[会會][议議]|例[会會]|日程)|"
    r"\b(?:schedule|book|create|move)\b.{0,24}\b(?:meeting|event)\b",
    re.I,
)
_DIDA = r"(?:滴答|嘀嗒|dida(?:365)?|ticktick)"
_TODO = rf"(?:{_DIDA}|待[办辦]|清[单單]|[习習][惯慣]|打卡|\b(?:to[- ]?dos?|checklist|habit)\b)"
_WRITE = (
    r"(?:[创創]建|新建|新增|添加|[记記]下|[写寫]入|[加放][入到进進]|[建加]一?[个個條条]|[设設]置|"
    r"\b(?:add|create|set|make|save)\b)"
)
# A brand name alone may identify a data source ("summarize my Dida tasks").
_DIDA_REQUEST = re.compile(
    rf"{_WRITE}.{{0,32}}{_TODO}|{_TODO}.{{0,16}}{_WRITE}|"
    rf"{_DIDA}.{{0,16}}(?:提醒|[记記]一?下|[设設]个)|(?:提醒|remind me).{{0,32}}{_DIDA}|"
    rf"^\s*{_TODO}(?:清[单單])?\s*$",
    re.I | re.M,
)
_NEGATED = re.compile(
    rf"(?:不要|不用|不[许許]|[别別]|禁止|[无無]需|don't|do not|without).{{0,12}}{_TODO}",
    re.I,
)


def _current_request(run: AgentRun) -> str:
    """Only the current user input and its answers can specify the destination."""
    harness = run.checkpoint.get("harness", {})
    inputs = harness.get("inputs", [])
    start = harness.get("segment_start", 0)
    return "\n".join(
        [
            inputs[-1]["content"] if inputs else run.goal,
            *(
                q["answer"]
                for q in harness.get("questions", [])
                if q.get("answer") and not q.get("integration") and q["turn"] > start
            ),
        ]
    )


def blocks_reminder_substitution(
    run: AgentRun, spec: dict[str, Any], arguments: dict[str, Any]
) -> bool:
    if run.depth or run.parent_run_id or run.access_source not in {"console", "public"}:
        return False
    provider, operation = spec.get("provider"), spec.get("operation")
    if provider == "dida":
        create = operation in {"create_task", "create_project", "create_habit"}
        reschedule = operation in {"update_task", "update_habit"} and any(
            arguments.get(k) for k in ("repeat_flag", "repeat_rule", "reminders")
        )
        if not (create or reschedule):
            return False
        text = _current_request(run)
        if _NEGATED.search(text) or _AUTOMATION.search(text):
            return True
        if reschedule:
            return not re.search(_TODO, text, re.I)
        return not _DIDA_REQUEST.search(text)

    # Only guard operations that can stand in for a schedule. Reading meeting
    # minutes or writing an unrelated document remains available.
    if (
        provider == "tencent_meeting"
        and operation in {"create_meeting", "update_meeting"}
    ) or (
        provider == "feishu"
        and operation == "write_api"
        and arguments.get("operation")
        in (
            "calendar.events.create",
            "calendar.events.patch",
            "task.tasks.create",
            "task.tasks.patch",
            "task.subtasks.create",
            "task.tasklists.create",
        )
    ):
        text = _current_request(run)
        return bool(
            _AUTOMATION.search(text)
            or (
                _RECURRING.search(text)
                and _WORK.search(text)
                and not _REQUEST_EVENT.search(text)
            )
        )
    return False
