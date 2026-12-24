"""Built-in search, from workspace configuration to idempotent execution."""

import asyncio
import json
from dataclasses import replace
from datetime import timedelta
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs

import httpx
from tests.support import activate_admin, auth_headers, settings, test_client

from app.adapters import searxng
from app.application.tools.runtime import service
from app.domain.agents.approval import agent_tool_requires_approval
from app.domain.tools.access.bindings import resolve_tool_refs_for_actor
from app.domain.tools.runtime import validate_tool_arguments
from app.entities.defaults import utc_now
from app.entities.tools import ToolRef
from app.infra.db.repositories.identity import users
from app.infra.db.session import get_session_factory
from app.ports.tools import ToolInvocationContext
from app.ports.web_search import WebSearchError, search_web

SEARCH = "https://search.example.org/base"
ITEM = {"url": "https://example.org/page", "title": "Example", "snippet": "A snippet"}


def test_search_catalog_and_invocation() -> None:
    configured = replace(settings(), searxng_url=SEARCH)

    async def invoke(workspace_id, detail):
        async with get_session_factory()() as db:
            actor = await users.get_active_user_by_username(db, "admin")
            ref = ToolRef(detail["id"], detail["version_id"])
            (snapshot,) = await resolve_tool_refs_for_actor(
                db, workspace_id, [ref], actor, "admin"
            )
            assert snapshot.execution_spec == {"builtin": "web_search"}
            assert agent_tool_requires_approval("always_ask", snapshot)
            assert not agent_tool_requires_approval("ask_risky", snapshot)
            for invalid in (
                {"query": ""},
                {"query": "x" * 401},
                {"query": "x", "url": SEARCH},
            ):
                try:
                    validate_tool_arguments(snapshot, invalid)
                except ValueError:
                    continue
                raise AssertionError("invalid web search input accepted")
            context = ToolInvocationContext(
                workspace_id=workspace_id,
                origin="test",
                root_run_id=None,
                run_id=None,
                invocation_id="search",
                execution_user_id=actor.id,
                access_source="console",
                deadline_at=utc_now() + timedelta(minutes=1),
                idempotency_key="search",
            )
            invocation = await service.queue_tool_invocation(
                db, snapshot, {"query": "  news "}, context
            )
            assert invocation.status == "queued" and SEARCH not in str(
                invocation.policy_snapshot
            )
            await db.commit()
        with patch.object(searxng, "search", AsyncMock(return_value=[ITEM])) as search:
            result = await service.execute_tool_invocation(
                invocation.id, configured, "worker"
            )
            assert result.ok and result.data == {"results": [ITEM]}, result
            assert (
                await service.execute_tool_invocation(
                    invocation.id, configured, "worker"
                )
                == result
            )
            search.assert_awaited_once_with(SEARCH, "news")

        async with get_session_factory()() as db:
            another = replace(
                context, invocation_id="revoked", idempotency_key="revoked"
            )
            stale = await service.queue_tool_invocation(
                db, snapshot, {"query": "news"}, another
            )
            await db.commit()
        with patch.object(searxng, "search", AsyncMock()) as search:
            result = await service.execute_tool_invocation(
                stale.id, settings(), "worker"
            )
            assert (
                not result.ok
                and result.error_message == "Web search is not configured."
            )
            search.assert_not_awaited()

    with (
        patch("tests.support.settings", return_value=configured),
        test_client() as client,
    ):
        token, workspace_id = activate_admin(client)
        url = f"/api/v1/workspaces/{workspace_id}/tools"
        catalog = client.get(url, headers=auth_headers(token)).json()
        item = next(t for t in catalog if t["function_name"] == "web_search")
        assert item["availability"] == "available"
        detail = client.get(f"{url}/{item['id']}", headers=auth_headers(token)).json()
        assert detail["workflow_callable"] and detail["effect"] == "external_read"
        assert SEARCH not in str(detail)
        asyncio.run(invoke(workspace_id, detail))


async def test_search_provider() -> None:
    for url in (
        "file:///tmp/file",
        "http://user@host",
        "https://host:invalid",
        "https://host?a=1",
    ):
        try:
            replace(settings(), searxng_url=url).validate()
        except RuntimeError as exc:
            assert "SEARXNG_URL" in str(exc)
        else:
            raise AssertionError("invalid search endpoint accepted")

    calls = []

    def respond(request):
        calls.append(request)
        assert str(request.url) == f"{SEARCH}/search" and request.method == "POST"
        args = parse_qs(request.content.decode())
        assert set(args) == {"format", "q"} and args["format"] == ["json"]
        query = args["q"][0]
        if query == "timeout":
            raise httpx.ReadTimeout("private upstream message")
        if query == "redirect":
            return httpx.Response(
                302, headers={"Location": "https://unexpected.example"}
            )
        if query == "error":
            return httpx.Response(403, text="private upstream message")
        if query == "malformed":
            payload = b"<html>"
        elif query == "large":
            payload = b" " * (512 * 1024) + b'{"results":[]}'
        elif query == "empty":
            payload = b'{"results":[]}'
        else:
            assert query == "A&B 中文"
            payload = json.dumps(
                {
                    "results": [
                        None,
                        {"url": "javascript:alert(1)"},
                        {"url": "https://user@host/page"},
                        {
                            "url": ITEM["url"],
                            "title": ITEM["title"],
                            "content": "A\x00snippet",
                        },
                        {"url": ITEM["url"]},
                        *(
                            {"url": f"https://example.org/{n}", "content": "x" * 700}
                            for n in range(10)
                        ),
                    ]
                }
            ).encode()
        return httpx.Response(200, stream=httpx.ByteStream(payload))

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with patch.object(searxng, "_client", return_value=client):
            results = await search_web(SEARCH, "A&B 中文")
            assert len(results) == 5 and results[0] == ITEM
            assert len(results[1]["snippet"]) == 500
            assert await search_web(SEARCH, "empty") == []
            for query in (" ", "timeout", "redirect", "error", "malformed", "large"):
                try:
                    await search_web(SEARCH, query)
                except WebSearchError as exc:
                    assert "private" not in str(exc) and SEARCH not in str(exc)
                else:
                    raise AssertionError(f"Unexpected success for {query}")
            assert len(calls) == 7


if __name__ == "__main__":
    test_search_catalog_and_invocation()
    asyncio.run(test_search_provider())
    print("WEB_SEARCH_OK")
