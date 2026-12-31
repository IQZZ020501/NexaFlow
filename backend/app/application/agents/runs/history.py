"""Bounded reads of original conversation sources under the frozen Run identity."""

import json
from typing import Any

from app.domain.agents.history import is_interactive_chat
from app.domain.agents.runtime.tools import AgentToolResult
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.artifacts import repository as artifacts
from app.infra.db.session import get_session_factory


def same_conversation(current: AgentRun, source: AgentRun | None) -> bool:
    return source is not None and all(
        getattr(current, field) == getattr(source, field)
        for field in (
            "workspace_id",
            "agent_id",
            "access_source",
            "consumer_id",
            "execution_user_id",
            "conversation_id",
        )
    )


async def conversation_references(run: AgentRun) -> dict[str, Any]:
    async with get_session_factory()() as db:
        files = await artifacts.list_conversation_files(db, run)
    return {
        "schema_version": 1,
        "source_run_id": run.id,
        "artifacts": {
            id: {"artifact_id": id, "relative_path": path, "size_bytes": size}
            for id, path, size in files
        },
        "results": {},
        **({"project": {"id": run.application_snapshot["project"]["id"], "revision": run.application_snapshot["project"]["revision"], "source_root": "/project/sources", "work_root": "/workspace/project", "output_root": "/workspace/outputs"}} if run.application_snapshot.get("project") else {}),
    }


def _follow_ups(inputs: list[dict] | None) -> str:
    return "\n".join(item["content"] for item in inputs or [] if item.get("content"))


async def read_conversation_history(
    run: AgentRun,
    source_run_id: str | None,
    field: str,
    offset: int,
    limit: int,
    result_id: str | None = None,
) -> AgentToolResult:
    if (
        field
        not in {
            "goal",
            "result",
            "attachment_context",
            "inputs",
            "follow_ups",
            "references",
            "tool_result",
        }
        or type(offset) is not int
        or offset < 0
        or type(limit) is not int
        or not 1 <= limit <= 12000
    ):
        raise ValueError("Invalid conversation source read range.")
    if field == "tool_result" and (
        not source_run_id
        or not isinstance(result_id, str)
        or not 1 <= len(result_id) <= 255
    ):
        raise ValueError("A source Run and result identity are required.")
    async with get_session_factory()() as db:
        if source_run_id is None:
            sources = await runs.list_conversation_source_runs(
                db, run, offset=offset, limit=min(limit, 20)
            )
            files = await artifacts.list_conversation_files(db, run)
            page = {
                "runs": sources,
                "artifacts": [
                    {"artifact_id": id, "relative_path": path, "size_bytes": size}
                    for id, path, size in files[offset : offset + min(limit, 20)]
                ],
                "next_artifact_offset": offset + min(limit, 20)
                if offset + min(limit, 20) < len(files)
                else None,
                "next_offset": offset + len(sources)
                if len(sources) == min(limit, 20)
                else None,
            }
        else:
            source = await runs.get_agent_run_by_id(db, source_run_id)
            if source is None or not same_conversation(run, source) or not (
                source.id == run.id
                or source.status == "succeeded"
                or (
                    source.status == "failed"
                    and field in {"goal", "result"}
                    and is_interactive_chat(run)
                    and is_interactive_chat(source)
                    and not source.regenerated_from_run_id
                )
            ):
                return AgentToolResult(
                    content="Conversation source is unavailable.",
                    summary="Conversation source unavailable.",
                    is_error=True,
                )
            if field == "tool_result":
                from app.application.agents.tools.results import read_run_tool_result

                return await read_run_tool_result(source, result_id, offset, limit)
            if field == "inputs":
                value = json.dumps(
                    source.checkpoint.get("harness", {}).get("inputs", []),
                    ensure_ascii=False,
                )
            elif field == "follow_ups":
                value = _follow_ups(source.checkpoint.get("harness", {}).get("inputs"))
            elif field == "references":
                value = json.dumps(
                    source.checkpoint.get("harness", {}).get("exact_references", {}),
                    ensure_ascii=False,
                )
            else:
                value = getattr(source, field) or ""
            page = {
                "run_id": source.id,
                "status": source.status,
                "field": field,
                "content": value[offset : offset + limit],
                "offset": offset,
                "total_characters": len(value),
                "next_offset": offset + limit if offset + limit < len(value) else None,
            }
    return AgentToolResult(
        content=json.dumps(page, ensure_ascii=False),
        summary="Original conversation source read.",
        output=page,
    )


async def search_conversation_history(
    run: AgentRun, query: str, offset: int, role: str | None = None
) -> AgentToolResult:
    """Return exact locations in the same Unicode strings as the range reader."""
    if (
        not is_interactive_chat(run)
        or role not in {None, "user", "assistant"}
        or not query.strip()
        or len(query) > 160
        or not 0 <= offset <= 2**31 - 1
    ):
        raise ValueError("Invalid history search.")
    async with get_session_factory()() as db:
        rows = await runs.chat_source_turns(db, run, offset=offset, limit=21)
    hits = []
    scanned = 0
    for row in rows[:20]:
        scanned += 1
        fields = {}
        if role != "assistant":
            fields["goal"] = row.goal
            if row.status == "succeeded" and row.inputs:
                fields["follow_ups"] = _follow_ups(row.inputs)
        if role != "user":
            fields["result"] = row.result or ""
        for field, value in fields.items():
            start = value.find(query)
            if start < 0:
                continue
            left = max(0, start - 80)
            hits.append(
                {
                    "run_id": row.id,
                    "field": field,
                    "role": "assistant" if field == "result" else "user",
                    "status": row.status,
                    "offset": start,
                    "limit": len(query),
                    "excerpt": value[left : start + len(query) + 80],
                    "excerpt_start": left,
                    "excerpt_end": min(len(value), start + len(query) + 80),
                }
            )
        if len(hits) >= 8:
            break
    page = {
        "matches": hits,
        "next_offset": offset + scanned if scanned < len(rows) else None,
    }
    return AgentToolResult(
        content=json.dumps(page, ensure_ascii=False),
        summary="Conversation history searched.",
        output=page,
    )


async def read_referenced_conversation(
    run: AgentRun,
    index: int,
    turn: int,
    offset: int,
    limit: int,
) -> AgentToolResult:
    """Read a user-selected message pair without opening the other Run's tools or files."""
    from app.domain.agents.runtime.graph import clean_model_text

    refs = run.application_snapshot.get("conversation_references", [])
    if (
        not is_interactive_chat(run)
        or not 0 <= index < len(refs)
        or not 0 <= turn < 20
        or not 0 <= offset <= 2**31 - 1
        or not 1 <= limit <= 12000
    ):
        raise ValueError("Invalid conversation reference range.")
    ref = refs[index]
    ids = ref["run_ids"]
    async with get_session_factory()() as db:
        rows = await runs.chat_source_turns(
            db,
            run,
            offset=0,
            limit=1,
            reference={**ref, "run_ids": ids[turn : turn + 1]},
        )
    if not rows:
        return AgentToolResult(
            content="Referenced conversation is unavailable.",
            summary="Referenced conversation unavailable.",
            is_error=True,
        )
    row = rows[0]
    questions = [
        row.goal,
        *(item["content"] for item in row.inputs or [] if item.get("content")),
    ]
    value = json.dumps(
        {"user": questions, "assistant": clean_model_text(row.result or "")},
        ensure_ascii=False,
    )
    page = {
        "title": ref["title"],
        "index": index,
        "turn": turn,
        "next_turn": turn + 1 if turn + 1 < len(ids) else None,
        "offset": offset,
        "content": value[offset : offset + limit],
        "next_offset": offset + limit if offset + limit < len(value) else None,
    }
    # The process event only needs a locator. Avoid duplicating another chat in logs.
    return AgentToolResult(
        content=json.dumps(page, ensure_ascii=False),
        summary="Selected conversation read.",
        output={"index": index, "turn": turn, "offset": offset},
    )
