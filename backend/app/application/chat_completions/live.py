"""Append-only, public answer text from the worker's short-lived event stream."""

import asyncio
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass

from app.domain.agents.runtime.graph import ModelTextStreamFilter
from app.infra.agents.live_stream import AgentLiveStreamReader
from app.infra.config.settings import Settings


@dataclass(frozen=True)
class TextDelta:
    text: str


class LiveAnswer:
    """An offset is supplied only for text eligible to become the final answer."""

    def __init__(self, settings: Settings, run_id: str) -> None:
        self.reader = AgentLiveStreamReader(settings, run_id)
        self.cursor = "0-0"
        self.epoch: str | None = None
        self.offset = 0
        self.text_filter = ModelTextStreamFilter()
        self.stopped = False

    def consume(self, epoch: str, events: list[tuple[str, dict]]) -> str:
        if self.stopped:
            return ""
        if self.epoch != epoch:
            if self.offset:
                self.stopped = True
                return ""
            self.epoch = epoch
        previous_offset = self.offset
        parts: list[str] = []
        for self.cursor, event in events:
            if event.get("stream_epoch") != epoch:
                continue
            if event.get("type") == "answer_reset":
                # A batch may already contain a retraction. Never concatenate
                # a replacement with a prefix sent in an earlier batch.
                if previous_offset:
                    self.stopped = True
                    return ""
                self.offset = 0
                self.text_filter = ModelTextStreamFilter()
                parts.clear()
                continue
            if event.get("type") != "answer_delta" or "answer_offset" not in event:
                continue
            delta = event.get("delta")
            if not isinstance(delta, str) or event["answer_offset"] != self.offset:
                # A capped Redis stream can start mid-answer. Wait for SQL.
                self.stopped = True
                return ""
            self.offset += len(delta)
            # The final parser also recognizes HTML-escaped tool markup.
            # Keep the potentially escaped suffix for the authoritative result.
            visible, escaped, _ = delta.partition("&")
            parts.append(self.text_filter.push(visible))
            if escaped:
                self.stopped = True
                break
        return "".join(parts)

    async def read_until(self, epoch: str, until: float) -> AsyncIterator[TextDelta]:
        while self.reader.available and not self.stopped:
            left = until - time.monotonic()
            if left <= 0:
                return
            entries = await self.reader.read(self.cursor, max(1, int(left * 1000)))
            # Recheck the lease before advancing the cursor on a late read.
            if not entries or time.monotonic() >= until:
                break
            text = self.consume(epoch, entries)
            if text:
                yield TextDelta(text)
        # Retain the ordinary polling cadence when Redis or a lease is unavailable.
        await asyncio.sleep(max(0, until - time.monotonic()))
