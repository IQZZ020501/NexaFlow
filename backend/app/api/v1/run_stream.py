"""SSE transport for console and published Agent and Workflow runs."""

import json
from collections.abc import AsyncIterator
from typing import Any

from fastapi.sse import EventSourceResponse, format_sse_event

# Returning a response keeps access checks before the stream starts. Declaring
# EventSourceResponse as response_class would make FastAPI expect a generator.
RUN_STREAM_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {"content": {"text/event-stream": {}}}
}


def run_stream_response(events: AsyncIterator[dict[str, Any]]) -> EventSourceResponse:
    async def frames() -> AsyncIterator[bytes]:
        async for event in events:
            # Durable and live cursors advance independently in the JSON payload.
            yield format_sse_event(
                event=event["type"],
                data_str=json.dumps(event, ensure_ascii=False, separators=(",", ":")),
            )

    return EventSourceResponse(
        frames(),
        # Next.js compression can hold small events until the stream closes.
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )
