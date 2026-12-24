"""Website embed settings for both Agent and Workflow applications."""

import asyncio
from dataclasses import replace

from tests.agents.agents import (
    MEMBER_PASSWORD,
    agent_model_server,
    create_workspace_user,
    model_payload,
)
from tests.support import activate_admin, activate_user, auth_headers, test_client

from app.application.agents import get_embed_policy
from app.entities.agents import Agent
from app.entities.defaults import new_id
from app.infra.db.repositories.agents import repository
from app.infra.db.session import get_session_factory
from app.schemas.agents.embed import EmbedSettings


async def load_agent(agent_id: str) -> Agent:
    async with get_session_factory()() as db:
        agent = await repository.get_agent_by_id(db, agent_id)
        assert agent is not None
        return agent


async def check_ordinary_writes(stale: Agent) -> None:
    async with get_session_factory()() as db:
        current = await repository.save_agent(db, stale)
        assert not get_embed_policy(current)[0].enabled
        assert get_embed_policy(current)[1] != get_embed_policy(stale)[1]
        clone = await repository.create_agent(
            db, replace(stale, id=new_id(), name=stale.name + " copy")
        )
        assert clone.embed_settings is None
        await db.rollback()


def run() -> None:
    defaults = EmbedSettings().model_dump()
    invalid = Agent(embed_settings={"enabled": True, "revision": "bad"})
    assert get_embed_policy(invalid) == (EmbedSettings(), None)
    with test_client() as client, agent_model_server() as model_base:
        token, workspace_id = activate_admin(client)
        headers = auth_headers(token)
        workspace = f"/api/v1/workspaces/{workspace_id}"
        model = client.post(
            f"{workspace}/models", headers=headers, json=model_payload(model_base)
        )
        assert model.status_code == 201, model.text
        member_id, temporary = create_workspace_user(client, token, workspace_id)
        member = auth_headers(
            activate_user(client, "agent-member", temporary, MEMBER_PASSWORD)
        )
        other = client.post(
            "/api/v1/workspaces",
            headers=headers,
            json={"name": "Other workspace", "admin_user_id": member_id},
        )
        assert other.status_code == 201, other.text
        other_id = other.json()["workspace"]["id"]
        for kind in ("agent", "workflow"):
            app = client.post(
                f"{workspace}/agents",
                headers=headers,
                json={
                    "app_type": kind,
                    "model_id": model.json()["id"],
                    "name": f"Embedded {kind}",
                },
            )
            assert app.status_code == 201, app.text
            app_id = app.json()["id"]
            url = f"{workspace}/agents/{app_id}/embed-settings"
            assert client.get(url).status_code == 401
            assert client.get(url, headers=headers).json() == defaults
            assert client.get(url, headers=member).status_code == 403
            assert client.put(url, headers=member, json=defaults).status_code == 403
            foreign_url = url.replace(workspace_id, other_id)
            assert client.get(foreign_url, headers=member).status_code == 404
            assert (
                client.put(foreign_url, headers=member, json=defaults).status_code
                == 404
            )
            for origins in (
                [],
                ["https://*.example.com"],
                ["http://example.com"],
                ["https://example.com/path"],
                ["https://example.com?"],
                ["https://user@example.com"],
                ["https://example.com:65536"],
                ["https://example.com; default-src *"],
                ["https://example.com\nhttps://elsewhere.example"],
                ["https://127.1"],
                ["https://example.com"] * 21,
            ):
                response = client.put(
                    url,
                    headers=headers,
                    json={"enabled": True, "allowed_origins": origins},
                )
                assert response.status_code == 422, (origins, response.text)
            policy = {
                "enabled": True,
                "access_mode": "anonymous",
                "allowed_origins": ["https://example.com", "http://localhost:3000"],
                "show_history": True,
                "allow_uploads": True,
            }
            saved = client.put(
                url,
                headers=headers,
                json={
                    **policy,
                    "allowed_origins": [
                        "https://EXAMPLE.com:443/",
                        *policy["allowed_origins"],
                    ],
                },
            )
            assert saved.status_code == 200, saved.text
            assert saved.json() == client.get(url, headers=headers).json() == policy
            stale = asyncio.run(load_agent(app_id))
            assert get_embed_policy(stale)[1]
            assert client.put(url, headers=headers, json=policy).json() == policy
            assert (
                asyncio.run(load_agent(app_id)).embed_settings == stale.embed_settings
            )
            assert client.put(url, headers=headers, json=defaults).json() == defaults
            asyncio.run(check_ordinary_writes(stale))

            # On the second pass this administrator still doesn't own the workflow.
            if kind == "agent":
                promoted = client.patch(
                    f"{workspace}/members/{member_id}",
                    headers=headers,
                    json={"role": "admin"},
                )
                assert promoted.status_code == 200
        logs = client.get(f"{workspace}/audit-logs", headers=headers)
        actions = [row["action"] for row in logs.json()]
        assert actions.count("agent.embed_settings.update") == 4


if __name__ == "__main__":
    run()
    print("OK: embed settings")
