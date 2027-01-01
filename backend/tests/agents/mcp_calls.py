"""Published Agent MCP calls use frozen timeouts and explicit delegation consent."""

import asyncio
from dataclasses import replace
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from tests.agents.agents import agent_model_server, agents_url, model_payload
from tests.agents.interactive import _call, _current
from tests.agents.subagents import _answer, _children, _provider, _spawn
from tests.support import activate_admin, auth_headers, create_active_user, test_client
from tests.support import settings as test_settings

from app.application.agents.runs.executor import run_durable_agent_run
from app.application.agents.tools.builder import build_unified_agent_tool
from app.application.agents.tools.runtime import UnifiedAgentToolRuntime
from app.domain.agents.models import AGENT_TOOL_UNCERTAIN_ERROR
from app.domain.tools.runtime import tool_snapshot_from_payload
from app.entities.defaults import utc_now
from app.infra.db.repositories.agents import repository as runs_repository
from app.infra.db.repositories.tools import repository
from app.infra.db.session import get_session_factory
from app.ports.mcp import McpCallResult


async def _entry(workspace_id, run_id):
    async with get_session_factory()() as db:
        (item,) = await repository.list_tool_invocations(db, workspace_id, run_id)
        return item


async def _store_old_error(run):
    async with get_session_factory()() as db:
        old = replace(
            run,
            last_error=AGENT_TOOL_UNCERTAIN_ERROR,
            events=[
                {
                    **event,
                    "summary": AGENT_TOOL_UNCERTAIN_ERROR,
                    "output": AGENT_TOOL_UNCERTAIN_ERROR,
                }
                if event.get("status") == "failed"
                else event
                for event in run.events
            ],
        )
        await runs_repository.save_agent_run(db, old)
        await db.commit()


def _definition(name):
    return {
        "name": name,
        "description": "Remote description",
        "annotations": {"readOnlyHint": True, "destructiveHint": False},
        "input_schema": {"type": "object", "properties": {"input": {"type": "string"}}},
    }


def assert_mcp_calls():
    discovery = SimpleNamespace(
        tools=[
            _definition("tavily_research"),
            _definition("tavily_search"),
            {**_definition("other"), "annotations": {"destructiveHint": True}},
        ]
    )
    settings = replace(test_settings(), agent_tool_timeout_seconds=2)

    async def simulate(_connection, config, name, arguments, **kwargs):
        assert arguments == {"input": "synthetic"}
        # Leave time for the invocation ledger under coverage. The intentional
        # cancellation must land in the simulated transport, not SQLite I/O.
        if config.mcp_request_timeout_seconds == 30:
            await asyncio.sleep(4)
        return McpCallResult([{"type": "text", "text": "Local result"}])

    with (
        test_client() as client,
        agent_model_server() as model_url,
        patch(
            "app.domain.tools.mcp.service.discover_mcp_tools",
            new=AsyncMock(return_value=discovery),
        ),
        patch(
            "app.application.agents.runs.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.tools.subagents.enqueue_agent_run", new=AsyncMock()
        ),
        patch(
            "app.application.agents.access.service.enqueue_prepared_agent_run",
            new=AsyncMock(),
        ),
        patch(
            "app.application.agents.access.service.enforce_external_agent_rate_limit",
            new=AsyncMock(),
        ),
        patch(
            "app.application.tools.runtime.adapters.mcp.resolved_mcp_server_connection",
            new=AsyncMock(),
        ),
        patch(
            "app.application.tools.runtime.adapters.mcp.call_mcp_tool",
            new=AsyncMock(side_effect=simulate),
        ) as remote,
    ):
        token, workspace = activate_admin(client)
        headers = auth_headers(token)
        root = f"/api/v1/workspaces/{workspace}"

        def post(path, payload):
            response = client.post(path, json=payload, headers=headers)
            assert response.status_code in (200, 201), response.text
            return response.json()

        server = post(
            root + "/mcp-servers",
            {"name": "Research", "url": "https://tools.example.com/mcp"},
        )
        base = root + "/mcp-servers/" + server["id"]
        tools = {
            item["display_name"]: item
            for item in client.get(root + "/tools", headers=headers).json()
            if item["display_name"] in {"tavily_research", "tavily_search", "other"}
        }
        model = post(root + "/models", model_payload(model_url))
        agent = post(
            agents_url(workspace),
            {
                "name": "Research",
                "model_id": model["id"],
                "tools": [
                    {"tool_id": item["id"], "version_id": item["current_version_id"]}
                    for item in tools.values()
                ],
            },
        )
        client.patch(
            agents_url(workspace, "/" + agent["id"]),
            headers=headers,
            json={"published": True},
        ).raise_for_status()
        runs = "/api/v1/public/agents/" + agent["id"] + "/runs"

        def start(mode="full_access"):
            return post(runs, {"goal": "Local research", "approval_mode": mode})["id"]

        def drive(identity, provider):
            with patch(
                "app.application.agents.runs.executor.build_chat_model",
                return_value=provider,
            ):
                asyncio.run(run_durable_agent_run(identity, settings, "local-worker"))
            current = asyncio.run(_current(identity))
            assert current is not None
            return current

        def transport_timeout():
            latest = remote.await_args
            assert latest is not None
            return latest.args[1].mcp_request_timeout_seconds

        def request(name):
            return _provider(
                _call(tools[name]["function_name"], {"input": "synthetic"}),
                _answer("Done"),
            )

        research = drive(start(), request("tavily_research"))
        assert research.status == "succeeded", research.last_error
        assert transport_timeout() == 180
        assert settings.mcp_request_timeout_seconds == 30
        entry = asyncio.run(_entry(workspace, research.id))
        assert 179 < entry.policy_snapshot["execution_timeout_seconds"] <= 180
        search = drive(start(), request("tavily_search"))
        assert search.status == "failed" and search.last_error
        assert "tavily_search" in search.last_error
        assert "timed out" in search.last_error and "uncertain" in search.last_error
        assert "synthetic" not in search.last_error
        assert (
            client.get(f"{runs}/{search.id}", headers=headers).json()["error"]
            == search.last_error
        )
        entry = asyncio.run(_entry(workspace, search.id))
        assert (entry.status, entry.error_code, entry.attempts) == (
            "uncertain",
            "tool_deadline_exceeded",
            1,
        )
        drive(search.id, request("tavily_search"))
        assert remote.await_count == 2
        assert transport_timeout() == 30
        assert any(
            "tavily_search timed out" in e.get("summary", "") for e in search.events
        )
        # Old workers only stored the generic message. Both history and detail
        # can use the invocation error code without rewriting the stored Run.
        asyncio.run(_store_old_error(search))
        detail = client.get(f"{runs}/{search.id}", headers=headers).json()
        assert detail["error"] == search.last_error
        assert any(e["output"] == search.last_error for e in detail["progress"])
        history = client.get(runs, headers=headers).json()["items"]
        assert (
            next(r["error"] for r in history if r["id"] == search.id)
            == search.last_error
        )
        original = asyncio.run(_current(search.id))
        assert original and original.last_error == AGENT_TOOL_UNCERTAIN_ERROR

        descriptions = {
            s.display_name: build_unified_agent_tool(s).description
            for s in map(tool_snapshot_from_payload, research.tool_snapshots)
            if s.kind == "mcp"
        }
        assert "ordinary web searches" in descriptions["tavily_search"]
        assert "explicit deep research" in descriptions["tavily_research"]
        assert descriptions["other"] == "Remote description"

        endpoint = base + "/agent-calls"

        def configuration():
            response = client.get(endpoint, headers=headers)
            assert response.status_code == 200, response.text
            return {item["name"]: item for item in response.json()}

        initial = configuration()
        option = initial["tavily_search"]
        assert initial["tavily_research"]["default_timeout_seconds"] == 180
        assert option["can_delegate"] and not option["subagent_read"]

        def update(name="tavily_search", timeout: object = 240, grant=False, **changes):
            return client.put(
                endpoint,
                headers=headers,
                json={
                    "version_id": initial[name]["version_id"],
                    "policy_revision": initial[name]["policy_revision"],
                    "timeout_seconds": timeout,
                    "subagent_read": grant,
                    **changes,
                },
            )

        for invalid in (0, 301, 3.5, True):
            assert update(timeout=invalid).status_code == 422
        assert update("other", grant=True).status_code == 422
        assert update(policy_revision=99).status_code == 409
        other_id, other_token = create_active_user(client, token, "mcp-other")
        post(root + "/members", {"user_id": other_id, "role": "admin"})
        assert (
            client.get(endpoint, headers=auth_headers(other_token)).status_code == 404
        )
        response = update()
        assert response.status_code == 200 and response.json()["timeout_seconds"] == 240
        assert (
            client.put(
                endpoint,
                headers=auth_headers(other_token),
                json={
                    "version_id": option["version_id"],
                    "policy_revision": option["policy_revision"],
                    "timeout_seconds": 300,
                    "subagent_read": True,
                },
            ).status_code
            == 404
        )

        # Changing settings cannot change a pending approval or extend the Run.
        provider = request("tavily_search")
        paused = drive(start("always_ask"), provider)
        assert paused.status == "awaiting_approval_v2", paused.last_error
        pending = asyncio.run(_entry(workspace, paused.id))
        assert pending.policy_snapshot["resource_snapshot"] == {
            "mcp_timeout_seconds": 240
        }
        assert update(timeout=180, grant=True).status_code == 200
        client.post(
            f"{runs}/{paused.id}/tool-calls/same-id/approve",
            headers=headers,
        ).raise_for_status()
        approved = asyncio.run(_entry(workspace, paused.id))
        remaining = (
            datetime.fromisoformat(approved.policy_snapshot["deadline_at"]) - utc_now()
        )
        assert 230 < remaining.total_seconds() <= 240
        assert drive(paused.id, provider).status == "succeeded"
        assert transport_timeout() == 240
        short = replace(paused, execution_deadline_at=utc_now() + timedelta(seconds=10))
        runtime = UnifiedAgentToolRuntime(short, [], "test", settings, asyncio.Event())
        snapshot = tool_snapshot_from_payload(pending.policy_snapshot["tool_snapshot"])
        assert runtime._tool_deadline(snapshot) == short.execution_deadline_at

        def spawn(mode):
            parent = drive(start(mode), _provider(_spawn(1), _call("wait_agent", {})))
            assert parent.status == "awaiting_child_v2", parent.last_error
            (child,) = asyncio.run(_children(parent))
            return child

        for mode in ("always_ask", "ask_risky"):
            assert not spawn(mode).tool_snapshots
        child = spawn("full_access")
        (selected,) = child.tool_snapshots
        assert selected["version_id"] == option["version_id"]
        assert selected["effect"] == "unknown" and selected["approval"] == "each_call"
        assert "api" not in selected["allowed_access_sources"]
        assert drive(child.id, request("tavily_search")).status == "succeeded"
        assert transport_timeout() == 180
        blocked = spawn("full_access")
        before = remote.await_count
        assert update(timeout=None).status_code == 200
        drive(blocked.id, request("tavily_search"))
        assert (
            asyncio.run(_entry(workspace, blocked.id)).error_code
            == "tool_access_revoked"
        )
        assert remote.await_count == before
        assert not spawn("full_access").tool_snapshots
        assert update(grant=True).status_code == 200
        client.post(base + "/refresh", headers=headers).raise_for_status()
        assert configuration()["tavily_search"]["subagent_read"]
        removed = discovery.tools.pop(1)
        client.post(base + "/refresh", headers=headers).raise_for_status()
        discovery.tools.insert(1, removed)
        client.post(base + "/refresh", headers=headers).raise_for_status()
        restored = configuration()["tavily_search"]
        assert restored["version_id"] == option["version_id"]
        assert not restored["subagent_read"]
        assert update(grant=True).status_code == 200
        discovery.tools[1]["description"] = "New upstream definition"
        client.post(base + "/refresh", headers=headers).raise_for_status()
        updated = configuration()["tavily_search"]
        assert updated["version_id"] != option["version_id"]
        assert not updated["subagent_read"] and updated["timeout_seconds"] is None
        assert update(grant=True).status_code == 409


if __name__ == "__main__":
    assert_mcp_calls()
    print("AGENT_MCP_CALLS_OK")
