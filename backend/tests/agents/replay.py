"""Record a synthetic chat locally or replay it through FastAPI and the durable worker."""

import argparse
import asyncio
import os
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from urllib.parse import urlsplit

from tests.agents.agents import (
    StreamingProvider,
    agent_model_server,
    agents_url,
    model_payload,
)
from tests.agents.model_tape import ModelTape, digest, load_recording, save_recording
from tests.support import (
    activate_admin,
    auth_headers,
    run_stream_events,
    settings,
    test_client,
)

from app.ports.llm import ModelCompletion, ModelToolCall

DEFAULT_GOAL = "Search earlier messages for 'launch' and summarize the result."
GOLDEN = Path(__file__).with_name("fixtures") / "history.json"


class LocalStream:
    """Loopback substitute for Redis. Keep actual SSE framing and durable events."""

    available = True

    def __init__(self):
        self.events = []
        self.cursor = "0-0"

    async def start(self):
        pass

    async def publish(self, event):
        self.cursor = f"{len(self.events) + 1}-0"
        self.events.append((self.cursor, event))

    async def read(self, after, block_ms):
        return self.events[int((after or "0-0").split("-")[0]) :]

    async def close(self):
        pass


def exercise(tape: ModelTape, goal: str) -> dict:
    stream = LocalStream()
    with (
        TemporaryDirectory() as root,
        patch.dict(
            os.environ, {"KNOWLEDGE_STORAGE_DIR": root, "OPENSANDBOX_API_KEY": ""}
        ),
        patch(
            "tests.support.settings", return_value=replace(settings(), searxng_url="")
        ),
        patch(
            "app.application.agents.tools.interactive.interactive_tools_snapshot",
            return_value={},
        ),
        patch(
            "app.application.agents.runs.executor.AgentLiveStreamPublisher",
            return_value=stream,
        ),
        patch(
            "app.application.agents.runs.service.AgentLiveStreamReader",
            return_value=stream,
        ),
        test_client() as client,
        agent_model_server() as probe,
    ):
        token, workspace = activate_admin(client)
        headers = auth_headers(token)

        def post(path, payload):
            response = client.post(path, json=payload, headers=headers)
            response.raise_for_status()
            return response.json()

        model = post(f"/api/v1/workspaces/{workspace}/models", model_payload(probe))
        agent = post(agents_url(workspace), {"name": "Replay", "model_id": model["id"]})
        base = agents_url(workspace, "/" + agent["id"] + "/runs")
        with patch(
            "app.application.agents.runs.executor.build_chat_model", return_value=tape
        ):
            result = post(base, {"goal": goal, "use_memory": False})
        tape.check()
        if result["status"] != "succeeded":
            raise ValueError("The isolated chat did not finish successfully.")
        events = run_stream_events(
            client.get(base + "/" + result["id"] + "/stream", headers=headers)
        )
        if (
            events[-1]["type"] != "complete"
            or events[-1]["run"]["result"] != result["result"]
        ):
            raise ValueError("Unexpected SSE completion.")
        shape = []
        for event in events:
            detail = event.get("event", {})
            shape.append(
                [
                    event["type"],
                    detail.get("type"),
                    detail.get("tool_name"),
                    detail.get("status"),
                ]
            )
        return {
            "events": shape,
            "answer": digest(result["result"]),
            "deltas": digest(
                [event["delta"] for event in events if event["type"] == "answer_delta"]
            ),
            "suggestions": digest(result.get("suggested_questions", [])),
        }


def replay(path, goal):
    tape, expected = load_recording(path)
    observed = exercise(tape, goal)
    if observed != expected:
        raise ValueError(
            "SSE sequence, answer or suggestions diverged from the recording."
        )


def record(path, goal):
    from langchain_openai import ChatOpenAI

    if path.exists():
        raise FileExistsError("Choose a new recording file.")
    url = os.environ["NEXAFLOW_RECORD_BASE_URL"]
    parsed = urlsplit(url)
    if (
        not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or not (
            parsed.scheme == "https"
            or parsed.scheme == "http"
            and parsed.hostname in {"localhost", "127.0.0.1", "::1"}
        )
    ):
        raise ValueError("Recording requires HTTPS or a loopback model.")
    key = os.environ["NEXAFLOW_RECORD_API_KEY"]
    name = os.environ["NEXAFLOW_RECORD_MODEL"]
    # Reasoning messages are deliberately excluded from the recording. V4's
    # thinking mode requires replaying those messages on further tool turns.
    body = (
        {"thinking": {"type": "disabled"}}
        if name.split("/")[-1].startswith("deepseek-v4")
        else None
    )
    tape = ModelTape(
        ChatOpenAI(
            base_url=url,
            api_key=key,
            model=name,
            extra_body=body,
            max_retries=0,
            timeout=45,
            temperature=0,
        )
    )
    expected = exercise(tape, goal)
    save_recording(path, tape.calls, expected, secret=key)
    replay(path, goal)


def round_trip(path):
    class DemoModel(StreamingProvider):
        async def ainvoke(self, messages, **options):
            return await super().ainvoke(messages)

    model = DemoModel(
        [
            ModelCompletion(
                "",
                (
                    ModelToolCall(
                        "find", "read_conversation_history", '{"query":"launch"}'
                    ),
                ),
                "tool_calls",
            ),
            ModelCompletion("No earlier launch messages.", (), "stop"),
            ModelCompletion('["What should I include?"]', (), "stop"),
        ],
        [[], []],
        tool_argument_chunk_size=8,
    )
    tape = ModelTape(model)
    expected = exercise(tape, DEFAULT_GOAL)
    assert any(
        row[2] == "read_conversation_history" and row[-1] == "succeeded"
        for row in expected["events"]
    )
    assert any(row[0] == "answer_delta" for row in expected["events"])
    save_recording(path, tape.calls, expected)
    replay(path, DEFAULT_GOAL)


def check_recording_guards(directory: Path):
    checks = TestCase()
    path = directory / "rejected.json"
    for pieces in (
        ["sk-example", "12345678"],
        ["local-", "test-key"],
        ["token", "=private"],
    ):
        with checks.assertRaises(ValueError):
            save_recording(
                path,
                [{"frames": [{"content": text} for text in pieces]}],
                {},
                secret="local-test-key",
            )
        assert not path.exists()
    tape, expected = load_recording(GOLDEN)
    with checks.assertRaisesRegex(ValueError, "unused"):
        tape.check()
    with checks.assertRaisesRegex(ValueError, "Unexpected model request"):
        asyncio.run(tape.ainvoke([{"role": "user", "content": "Unrecorded"}]))
    save_recording(path, tape.calls, expected)
    assert path.stat().st_mode & 0o077 == 0 or os.name == "nt"
    with checks.assertRaises(FileExistsError):
        save_recording(path, tape.calls, expected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--record",
        type=Path,
        help="Make live model calls. Only use synthetic test data.",
    )
    mode.add_argument(
        "--replay", type=Path, help="Verify a recording without a provider."
    )
    parser.add_argument("--goal", default=DEFAULT_GOAL)
    args = parser.parse_args()
    if args.record:
        record(args.record, args.goal)
    elif args.replay:
        replay(args.replay, args.goal)
    else:
        with TemporaryDirectory() as root:
            check_recording_guards(Path(root))
            round_trip(Path(root) / "chat.json")
        replay(GOLDEN, DEFAULT_GOAL)
    print("AGENT_REPLAY_OK")


if __name__ == "__main__":
    main()
