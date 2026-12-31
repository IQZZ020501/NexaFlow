"""Local, strict sequential replay of text and function calls at the model boundary."""

import hashlib
import json
import os
import re
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from langchain_core.messages import AIMessage, AIMessageChunk

from app.domain.agents.runtime.budget import RUNTIME_STATUS_MARKER
from app.domain.agents.runtime.references import REFERENCE_MARKER

MAX_BYTES = 2 * 1024 * 1024
SENSITIVE = re.compile(
    r"(?i)\b(?:sk-[a-z0-9_-]{8,}|bearer\s+\S+|(?:authorization|api[_-]?key|password|secret|token)[\s\"']*[:=]|"
    r"https?://[^/\s]+@|[\w.+-]+@[\w.-]+\.\w+|data:[\w/+.-]+;base64,)"
)


def digest(value: Any) -> str:
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
    return hashlib.sha256(data.encode()).hexdigest()


def request_digest(messages, tools, options):
    # Normalize only server-generated references and clocks. User content stays exact.
    rows = []
    for item in messages:
        if isinstance(item, dict):
            rows.append(item)
            continue
        content = item.content
        if item.additional_kwargs.get(REFERENCE_MARKER):
            content = re.sub(
                r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", "<id>", content
            )
        if item.additional_kwargs.get(RUNTIME_STATUS_MARKER):
            content = re.sub(
                r"approximately \d+ seconds", "approximately N seconds", content
            )
        rows.append(
            (
                item.type,
                content,
                getattr(item, "tool_calls", None),
                getattr(item, "tool_call_id", None),
            )
        )
    return digest([rows, tools, options])


def frame(item: AIMessage) -> dict:
    if not isinstance(item.content, str):
        raise ValueError("Only text and function-call recordings are supported.")
    result = {"content": item.content}
    if finish := item.response_metadata.get("finish_reason"):
        result["response_metadata"] = {"finish_reason": finish}
    if item.usage_metadata:
        result["usage_metadata"] = {
            key: item.usage_metadata[key]
            for key in ("input_tokens", "output_tokens", "total_tokens")
        }
    if isinstance(item, AIMessageChunk):
        if item.tool_call_chunks:
            result["tool_call_chunks"] = item.tool_call_chunks
    elif item.tool_calls:
        result["tool_calls"] = item.tool_calls
    return result


@dataclass
class ModelTape:
    model: Any = None
    calls: list[dict] = field(default_factory=list)
    consumed: list[str] = field(default_factory=list)
    tools: list = field(default_factory=list)
    failure: list[str] = field(default_factory=list)

    def bind_tools(self, tools):
        return replace(
            self,
            model=self.model.bind_tools(tools) if self.model is not None else None,
            tools=[(tool.name, tool.description, tool.args_schema) for tool in tools],
        )

    def _next(self, mode, messages, options):
        key = request_digest(messages, self.tools, options)
        index = len(self.consumed)
        if self.model is not None:
            self.calls.append({"mode": mode, "request": key, "frames": []})
        if (
            index >= len(self.calls)
            or self.calls[index]["mode"] != mode
            or self.calls[index]["request"] != key
        ):
            self.failure.append(f"Unexpected model request at call {index + 1}.")
            raise ValueError(self.failure[-1])
        self.consumed.append(key)
        return self.calls[index]["frames"]

    async def astream(self, messages, **options):
        frames = self._next("stream", messages, options)
        if self.model is not None:
            async for item in self.model.astream(messages, **options):
                frames.append(frame(item))
                yield AIMessageChunk(**frames[-1])
        else:
            for item in frames:
                yield AIMessageChunk(**item)

    async def ainvoke(self, messages, **options):
        frames = self._next("invoke", messages, options)
        if self.model is not None:
            # The synthetic registration uses DeepSeek. Do not send its private
            # thinking switch to a different OpenAI-compatible recording provider.
            options.pop("extra_body", None)
            frames.append(frame(await self.model.ainvoke(messages, **options)))
        if len(frames) != 1:
            raise ValueError("Invalid recorded completion.")
        return AIMessage(**frames[0])

    def check(self):
        if self.failure:
            raise ValueError(self.failure[0])
        if (
            not self.calls
            or len(self.consumed) != len(self.calls)
            or any(not row["frames"] for row in self.calls)
        ):
            raise ValueError("Incomplete or unused model recording.")


def save_recording(path: Path, calls: list, expected: dict, *, secret: str = ""):
    data = json.dumps(
        {"version": 1, "calls": calls, "expected": expected},
        ensure_ascii=False,
        indent=2,
    )
    # Check accumulated text and arguments too, since a token can span chunks.
    pieces = []
    for call in calls:
        pieces.append("".join(item["content"] for item in call["frames"]))
        args = {}
        for item in call["frames"]:
            for part in item.get("tool_call_chunks", []):
                args.setdefault(part.get("index"), []).append(part.get("args") or "")
        pieces.extend("".join(parts) for parts in args.values())
    if any(
        SENSITIVE.search(text) or (secret and secret in text)
        for text in (data, *pieces)
    ):
        raise ValueError("Potential private data in recording. Nothing was saved.")
    encoded = (data + "\n").encode()
    if len(encoded) > MAX_BYTES:
        raise ValueError("Recording exceeds 2 MiB.")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with os.fdopen(
        os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
    ) as output:
        output.write(encoded)


def load_recording(path: Path):
    with path.open("rb") as source:
        data = source.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Recording exceeds 2 MiB.")
    obj = json.loads(data)
    if obj["version"] != 1:
        raise ValueError("Unsupported recording version.")
    return ModelTape(calls=obj["calls"]), obj["expected"]
