"""Exercise the authenticated draft preview against real, isolated chat Runs."""

import json
from unittest.mock import AsyncMock, patch

from langchain_core.messages import AIMessage
from tests.agents.agents import StreamingProvider

from app.entities.defaults import new_id
from app.ports.llm import ModelCompletion


def assert_skill_drafts(client, workspace, base, agent_id, owner, member, drive):
    conversation = new_id()
    public = f"/api/v1/public/agents/{agent_id}"
    skill_path = f"/api/v1/workspaces/{workspace}/agent-skills"
    text = {
        "name": "Meeting summary",
        "description": "For meeting notes.",
        "instructions": "List owners and milestones as a table.",
    }

    def reply(path, headers, question, answer):
        response = client.post(
            f"{path}/runs",
            headers=headers,
            json={"goal": question, "conversation_id": conversation},
        )
        assert response.status_code == 201, response.text
        identity = response.json()["id"]
        url = f"{path}/runs/{identity}/skill-draft"
        assert client.post(url, headers=headers).status_code == 409
        model = StreamingProvider([ModelCompletion(answer, (), "stop")], [["hidden"]])
        assert drive(identity, model) == "finished"
        return url

    async def generate(messages):
        data = json.loads(messages[-1]["content"])
        seen.append(data)
        return AIMessage(content=json.dumps(text))

    seen = []
    with patch("app.application.agents.skill_drafts.build_chat_model") as builder:
        builder.return_value.ainvoke = AsyncMock(side_effect=generate)
        console = reply(base, owner, "Console only", "Internal notes")
        reply(public, member, "Summarize\nname@example.test", "Names\n12345678")
        selected = reply(public, member, "Make a table", "Done\n/api/v1/artifacts/file")
        reply(public, member, "Future request", "Future reply")
        assert client.post(console, headers=member).status_code == 404
        assert client.post(selected, headers=owner).status_code == 404
        assert (
            client.post(selected.replace(public, base), headers=member).status_code
            == 404
        )
        assert not builder.called

        before = client.get(skill_path, headers=member).json()
        response = client.post(selected, headers=member)
        assert response.status_code == 200, response.text
        assert response.json() == {"workspace_id": workspace, **text}
        assert seen[-1] == [
            {"request": "Summarize", "follow_up": "", "answer": "Names"},
            {"request": "Make a table", "follow_up": "", "answer": "Done"},
        ], seen
        assert client.get(skill_path, headers=member).json() == before
        response = client.post(console, headers=owner)
        assert response.status_code == 200, response.text
        assert len(seen[-1]) == 1 and seen[-1][0]["request"] == "Console only"

        for bad in ({"files": {"code.py": "invalid"}}, {"name": "user@example.test"}):
            builder.return_value.ainvoke = AsyncMock(
                return_value=AIMessage(content=json.dumps({**text, **bad}))
            )
            assert client.post(selected, headers=member).status_code == 502
        assert client.get(skill_path, headers=member).json() == before
