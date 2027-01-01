"""Deterministic model and file port for the disposable Playwright API only."""

import asyncio
import hashlib
import json
from io import BytesIO

from pptx import Presentation
from tests.agents.agents import StreamingProvider

from app.ports.llm import ModelCompletion, ModelToolCall

FILENAME = "quarter.pptx"
CREATE = "Create the quarterly presentation"
EDIT = "Update the quarterly presentation"


class BrowserModel(StreamingProvider):
    """Use the ordinary Agent loop, tool ledger, artifact store and SSE."""

    def __init__(self, *args, **kwargs):
        super().__init__([], [])

    def next_completion(self, messages):
        self.reasoning.append([])
        for latest in reversed(messages):
            if latest.type == "tool":
                break
            if latest.type != "human":
                continue
            for prompt in (CREATE, EDIT):
                if prompt in str(latest.content):
                    call = ModelToolCall(
                        "browser-create" if prompt == CREATE else "browser-edit",
                        "bash",
                        json.dumps({"command": prompt}),
                    )
                    return ModelCompletion("", (call,), "tool_calls")
        return ModelCompletion("Completed.", (), "stop")


def presentation(previous):
    if previous:
        deck = Presentation(BytesIO(previous))
        if deck.slides[0].shapes.title.text != "Quarterly report":
            raise ValueError("Unexpected original")
        deck.slides[0].shapes.title.text = "Updated quarterly report"
    else:
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[0])
        slide.shapes.title.text = "Quarterly report"
        slide.placeholders[1].text = "Browser fixture"
    output = BytesIO()
    deck.save(output)
    return output.getvalue()


class BrowserFiles:
    """Only implement two fixture actions. Never interpret or run shell input."""

    async def execute(self, request, *, imports, **kwargs):
        action = request["command"]["command"]
        if action not in (CREATE, EDIT):
            raise ValueError("Unsupported test action")
        previous = None
        if action == EDIT:
            for batch in imports:
                for file_id, name, _ in batch.files:
                    if name == FILENAME:
                        previous = (await batch.load([file_id]))[file_id]
            if not previous:
                raise ValueError("Missing original from conversation")
        self.content = await asyncio.to_thread(presentation, previous)
        return {
            "ok": True,
            "exit_code": 0,
            "stdout": "",
            "stderr": "",
            "timed_out": False,
            "truncated": False,
            "artifacts": [
                {
                    "path": FILENAME,
                    "filename": FILENAME,
                    "relative_path": FILENAME,
                    "size_bytes": len(self.content),
                    "sha256": hashlib.sha256(self.content).hexdigest(),
                }
            ],
        }

    async def read_session_file(self, workspace_id, run_id, path, max_bytes):
        if path != FILENAME or len(self.content) > max_bytes:
            raise ValueError("Invalid fixture export")
        return self.content

    async def close_session(self, workspace_id, run_id):
        pass
