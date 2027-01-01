"""Chat scope, source locators, explicit references and public response privacy."""

import asyncio
import json
from dataclasses import replace
from unittest.mock import patch

from tests.agents.agents import (
    StreamingProvider,
    agent_model_server,
    agents_url,
    create_workspace_user,
    knowledge_url,
    model_payload,
)
from tests.support import (
    activate_admin,
    activate_user,
    auth_headers,
    run_stream_events,
    test_client,
)

from app.application.agents.access.service import external_run_to_response
from app.application.agents.runs.chat import chat_details
from app.application.agents.runs.history import (
    read_conversation_history,
    read_referenced_conversation,
    search_conversation_history,
)
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.session import get_session_factory
from app.ports.llm import ModelCompletion, ModelToolCall


def check_skills():
    loaded = {
        "type": "tool",
        "tool_kind": "builtin",
        "status": "succeeded",
        "tool_name": "load_skill",
        "output": {"version_id": "v1", "name": "spoofed"},
    }
    run = AgentRun(
        skill_snapshots=[
            {"version_id": "v1", "name": "Review", "definition": {"secret": "hidden"}}
        ],
        events=[
            loaded,
            loaded,
            {**loaded, "output": {"version_id": "integration-x"}},
            {**loaded, "tool_name": "pdf_skill"},
            {**loaded, "tool_name": "documents_skill", "status": "failed"},
            {**loaded, "tool_name": "pptx_skill", "tool_kind": "mcp"},
        ],
    )
    details = chat_details(run)
    assert details["used_skills"] == ["Review", "pdf_skill"]
    assert "hidden" not in str(details)
    assert external_run_to_response(run).used_skills == details["used_skills"]


async def check_history(first, current, linked, kb_id):
    async with get_session_factory()() as db:
        original, run, target = [
            await runs.get_agent_run_by_id(db, item["id"])
            for item in (first, current, linked)
        ]
        assert original.knowledge_base_ids == [kb_id]
        assert run.knowledge_base_ids == target.knowledge_base_ids == []
        assert original.application_snapshot_hash == run.application_snapshot_hash
        assert await runs.private_conversation_run_ids(db, [target.id]) == {target.id}
    result = await search_conversation_history(run, "编号🌱", 0)
    (hit,) = result.output["matches"]
    assert hit["field"] == "goal" and hit["run_id"] == original.id
    assert hit["offset"] == len("工单💡 ")
    assert hit["excerpt"] == original.goal[hit["excerpt_start"] : hit["excerpt_end"]]
    assert hit["role"] == "user"
    assert not (
        await search_conversation_history(run, "编号🌱", 0, "assistant")
    ).output["matches"]
    read = await read_conversation_history(
        run, hit["run_id"], hit["field"], hit["offset"], hit["limit"]
    )
    assert read.output["content"] == "编号🌱" and read.output["next_offset"]
    assert not (await search_conversation_history(target, "编号🌱", 0)).output[
        "matches"
    ]
    assert (
        await read_conversation_history(target, original.id, "goal", 0, 20)
    ).is_error
    recent = await read_referenced_conversation(target, 0, 0, 0, 4000)
    assert json.loads(json.loads(recent.content)["content"])["user"] == [
        current["goal"]
    ]
    earlier = await read_referenced_conversation(target, 0, 1, 0, 4000)
    assert "编号🌱" in earlier.content and "编号🌱" not in str(earlier.output)
    assert (await read_referenced_conversation(target, 0, 2, 0, 4000)).is_error
    for key in (
        "consumer_id",
        "workspace_id",
        "agent_id",
        "execution_user_id",
        "access_source",
    ):
        changed = {key: "public" if key == "access_source" else "other"}
        assert not (
            await search_conversation_history(replace(run, **changed), "编号🌱", 0)
        ).output["matches"]
        assert (
            await read_referenced_conversation(
                replace(target, **changed), 0, 0, 0, 4000
            )
        ).is_error


def main():
    check_skills()
    with test_client() as client, agent_model_server() as url:
        token, workspace = activate_admin(client)
        headers = auth_headers(token)

        def post(path, body, status=201):
            response = client.post(path, headers=headers, json=body)
            assert response.status_code == status, response.text
            return response.json()

        model = post(f"/api/v1/workspaces/{workspace}/models", model_payload(url))
        bases = [
            post(knowledge_url(workspace), {"name": name, "description": "Test"})
            for name in ["First", "Second"]
        ]
        ids = [base["id"] for base in bases]
        agent = post(
            agents_url(workspace),
            {
                "name": "Chat",
                "model_id": model["id"],
                "knowledge_base_ids": ids,
            },
        )
        base = agents_url(workspace, "/" + agent["id"])
        public = "/api/v1/public/agents/" + agent["id"]
        published = client.patch(
            base,
            headers=headers,
            json={"published": True, "publication_scope": "workspace"},
        )
        published.raise_for_status()
        for root in (base, public):
            options = client.get(root + "/chat-knowledge-bases", headers=headers)
            assert {b["id"] for b in options.json()} == set(ids), options.text
            for invalid in (
                {"knowledge_base_ids": ["unknown"]},
                {"knowledge_base_ids": ids * 2},
                {"conversation_references": ["missing"]},
                {"conversation_references": ["a"] * 4},
            ):
                post(root + "/runs", {"goal": "blocked", **invalid}, 422)

        path = base + "/runs"
        first = post(
            path,
            {
                "goal": "工单💡 编号🌱 10",
                "conversation_id": "source",
                "knowledge_base_ids": ids[:1],
            },
        )
        assert first["knowledge_scope"] == [{"id": ids[0], "name": "First"}]
        assert first["status"] == "succeeded", first
        body = {
            "goal": "Search",
            "conversation_id": "source",
            "knowledge_base_ids": [],
            "request_id": "same",
        }
        model = StreamingProvider(
            [
                ModelCompletion(
                    content="",
                    tool_calls=(
                        ModelToolCall(
                            "find", "read_conversation_history", '{"query":"编号🌱"}'
                        ),
                    ),
                    finish_reason="tool_calls",
                ),
                ModelCompletion(content="Found.", tool_calls=(), finish_reason="stop"),
            ],
            [[], []],
        )
        with patch(
            "app.application.agents.runs.executor.build_chat_model", return_value=model
        ):
            current = post(path, body)
        assert current["knowledge_scope"] == [] and current["status"] == "succeeded", (
            current
        )
        assert any(
            "工单💡" in str(m.content) and m.type == "tool" for m in model.requests[-1]
        )
        assert post(path, body)["id"] == current["id"]
        post(path, {**body, "knowledge_base_ids": ids}, 409)
        selected = {
            "goal": "Compare",
            "conversation_id": "new",
            "conversation_references": ["source"],
            "knowledge_base_ids": [],
        }
        post(path, {**selected, "conversation_id": "source"}, 422)
        post(public + "/runs", selected, 422)
        reader = StreamingProvider(
            [
                ModelCompletion(
                    "",
                    (
                        ModelToolCall(
                            "link",
                            "read_referenced_conversation",
                            '{"index":0,"turn":1}',
                        ),
                    ),
                    "tool_calls",
                ),
                ModelCompletion("Referenced.", (), "stop"),
            ],
            [[], []],
        )
        with patch(
            "app.application.agents.runs.executor.build_chat_model", return_value=reader
        ):
            linked = post(path, selected)
        assert any(
            m.type == "tool" and "编号🌱" in m.content for m in reader.requests[-1]
        )
        assert "编号🌱" not in str(linked["events"])
        expected = [{"conversation_id": "source", "title": "Search"}]
        assert linked["conversation_references"] == expected, linked
        assert (
            expected[0]
            in client.get(base + "/chat-conversations", headers=headers).json()
        )
        follow_up = post(path, {"goal": "Next", "conversation_id": "new"})
        assert (
            "conversation_references" not in follow_up
            and "knowledge_scope" not in follow_up
        )
        assert not any(
            t.get("tool_name") == "read_referenced_conversation"
            for t in follow_up["events"]
        )
        post(
            path,
            {
                "goal": "Later message",
                "conversation_id": "source",
                "knowledge_base_ids": [],
            },
        )
        asyncio.run(check_history(first, current, linked, ids[0]))
        post(
            public + "/runs",
            {"goal": "Public", "conversation_id": "source", "knowledge_base_ids": []},
        )
        result = post(public + "/runs", selected)
        assert result["conversation_references"] == [
            {"conversation_id": "source", "title": "Public"}
        ]
        events = run_stream_events(
            client.get(public + "/runs/" + result["id"] + "/stream", headers=headers)
        )
        assert (
            events[-1]["run"]["conversation_references"]
            == result["conversation_references"]
        )
        assert events[-1]["run"]["knowledge_scope"] == []
        assert "run_ids" not in str(events)
        regenerated = post(public + "/runs/" + result["id"] + "/regenerate", {}, 200)
        assert regenerated["knowledge_scope"] == []
        assert regenerated["conversation_references"] == result["conversation_references"]
        _, initial = create_workspace_user(client, token, workspace)
        member = auth_headers(
            activate_user(client, "agent-member", initial, "MemberPass12345.")
        )
        assert client.get(public + "/chat-knowledge-bases", headers=member).json() == []
        for request in (selected, {"goal": "Private", "knowledge_base_ids": ids}):
            denied = client.post(public + "/runs", headers=member, json=request)
            assert denied.status_code == 422, denied.text
        deleted = client.delete(public + "/conversations/source", headers=headers)
        assert deleted.status_code == 204, deleted.text
        post(public + "/runs/" + regenerated["id"] + "/regenerate", {}, 422)
        post(public + "/runs", selected, 422)
    print("AGENT_CHAT_OK")


if __name__ == "__main__":
    main()
