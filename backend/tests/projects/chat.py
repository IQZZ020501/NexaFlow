"""Project ownership, immutable context, file isolation and lifecycle integration."""

import asyncio
import base64
from copy import deepcopy
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from tests import support
from tests.agents.agents import agent_model_server, agents_url, model_payload
from tests.projects.api import archive
from tests.projects.runtime import claim, finish
from tests.support import (
    activate_admin,
    auth_headers,
    create_active_user,
    settings,
    test_client,
)

from app.application.agents.access import service as access
from app.application.agents.runs import service
from app.application.artifacts.service import create_generated_artifact
from app.application.projects.dependencies import freeze_dependencies
from app.application.projects.runtime import project_imports
from app.application.tools.runtime.service import (
    execute_tool_invocation,
    queue_tool_invocation,
)
from app.domain.agents.models import AGENT_TOOL_UNCERTAIN_ERROR
from app.domain.tools.runtime import (
    build_tool_snapshot,
    tool_arguments_hash,
    tool_snapshot_from_payload,
    tool_snapshot_payload,
)
from app.entities.defaults import new_id, utc_now
from app.entities.tools import ToolInvocation
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.projects import repository
from app.infra.db.repositories.tools import repository as tools
from app.infra.db.session import get_session_factory
from app.ports.tools import ToolInvocationContext


async def stored_run(run_id):
    async with get_session_factory()() as db:
        return await runs.get_agent_run_by_id(db, run_id)


async def pause_after_image_timeout(run):
    # Older workers paused for approval after the image request had been sent.
    async with get_session_factory()() as db:
        tool = await tools.get_tool_by_function_name(
            db, run.workspace_id, "generate_image"
        )
        assert tool and tool.current_version_id
        source = await tools.get_tool_source(db, run.workspace_id, tool.source_id)
        version = await tools.get_tool_version(
            db, run.workspace_id, tool.current_version_id
        )
        policy = await tools.get_tool_policy(db, run.workspace_id, tool.id)
        assert source and version and policy
        snapshot = build_tool_snapshot(
            tool, source, version, policy, run.execution_user_id
        )
        arguments = {"prompt": "Project illustration"}
        invocation = await tools.create_or_get_tool_invocation(
            db,
            ToolInvocation(
                workspace_id=run.workspace_id,
                origin="agent",
                root_run_id=run.id,
                run_id=run.id,
                invocation_id="1:image",
                execution_user_id=run.execution_user_id,
                access_source=run.access_source,
                tool_id=tool.id,
                tool_version_id=tool.current_version_id,
                policy_snapshot={"tool_snapshot": tool_snapshot_payload(snapshot)},
                arguments=arguments,
                arguments_hash=tool_arguments_hash(arguments),
                idempotency_key=f"image:{run.id}",
                status="uncertain",
                outcome="uncertain",
                attempts=1,
                error_code="tool_deadline_exceeded",
                error_message="Tool invocation deadline expired.",
                finished_at=utc_now(),
            ),
        )
        assert invocation.error_message
        assert await runs.pause_agent_run(
            db, run.id, "worker", invocation.error_message
        )
        await db.commit()
        return invocation


async def recover_image_timeout(run, invocation):
    from app.tasks.maintenance.jobs import _expire_agent_chat_waits

    await _expire_agent_chat_waits()
    failed = await stored_run(run.id)
    assert failed is not None
    assert failed.status == "failed" and failed.finished_at is not None
    assert failed.last_error == AGENT_TOOL_UNCERTAIN_ERROR
    async with get_session_factory()() as db:
        assert await tools.get_tool_invocation_by_id(db, invocation.id) == invocation


async def approved_install(run, package, digest, *, expected=None):
    snapshot = next(
        tool_snapshot_from_payload(item)
        for item in run.tool_snapshots
        if item["function_name"] == "install_dependencies"
    )
    context = ToolInvocationContext(
        workspace_id=run.workspace_id,
        origin="agent",
        root_run_id=run.id,
        run_id=run.id,
        invocation_id=new_id(),
        execution_user_id=run.execution_user_id,
        access_source=run.access_source,
        deadline_at=utc_now() + timedelta(seconds=30),
        idempotency_key=new_id(),
    )
    async with get_session_factory()() as db:
        install = await queue_tool_invocation(
            db, snapshot, {"manager": "node", "packages": [package]}, context
        )
        await db.commit()
    assert install.status == "awaiting_approval"
    platform = AsyncMock()
    platform.execute.return_value = {
        "ok": True,
        "exit_code": 0,
        "environment_hash": digest,
        "environment_lock": {"node": "private installer information"},
    }

    async def execute():
        return await execute_tool_invocation(
            install.id, support.settings(), new_id(), run_worker_task_id="worker"
        )

    with patch(
        "app.application.agent_skills.dependencies.build_execution_platform",
        return_value=platform,
    ):
        pending = await execute()
        assert not pending.ok and pending.error_code == "approval_required"
        platform.execute.assert_not_awaited()
        async with get_session_factory()() as db:
            assert await tools.resolve_tool_invocation_approval(
                db,
                run.workspace_id,
                install.id,
                run.consumer_id,
                utc_now(),
                context.deadline_at,
                approve=True,
            )
            await db.commit()
        result = await execute()
        platform.execute.assert_awaited_once()
        request = platform.execute.await_args.args[0]
        assert request.get("expected_environment_hash") == expected
        if expected and digest != expected:
            assert not result.ok and "could not be reproduced" in result.error_message
            platform.close_session.assert_awaited_once_with(run.workspace_id, run.id)
        else:
            assert result.ok, result
            assert bool(result.data.get("restored")) == bool(expected)
            platform.close_session.assert_not_awaited()


async def verify_scope(run, locks):
    async with get_session_factory()() as db:
        state = await repository.get_run_state(db, run.id)
        assert not state.dependency_locks
        tree = await repository.get_project(db, state.project_id)
        assert await freeze_dependencies(db, run, tree) == locks
        for field in (
            "consumer_id",
            "execution_user_id",
            "agent_id",
            "workspace_id",
            "conversation_id",
            "parent_run_id",
        ):
            other = replace(run, **{field: new_id()})
            assert await freeze_dependencies(db, other, tree) == {}
        changed = deepcopy(run)
        changed.application_snapshot["execution_profile"]["fingerprint"] = "different"
        assert await freeze_dependencies(db, changed, tree) == {}
        changed = deepcopy(run)
        changed.application_snapshot["execution_profile"]["egress_domains"] = []
        assert await freeze_dependencies(db, changed, tree) == {}
        assert (
            await freeze_dependencies(db, replace(run, tool_snapshots=[]), tree) == {}
        )


async def sources(run):
    from app.adapters.execution.staging import import_workspace

    send = AsyncMock(return_value={"ok": True})
    await import_workspace(
        await project_imports(run), SimpleNamespace(staged_packages=[]), send
    )
    return {
        path: base64.b64decode(content)
        for call in send.await_args_list
        if call.args[0]["restore_project_files"]["role"] == "source"
        for path, content in call.args[0]["restore_project_files"]["files"].items()
    }


async def artifact(run, content=b"saved result"):
    async with get_session_factory()() as db:
        result = await create_generated_artifact(
            db,
            settings(),
            workspace_id=run.workspace_id,
            run_id=run.id,
            idempotency_key=run.id,
            artifact_format="txt",
            filename="result.txt",
            content=content,
        )
        await db.commit()
        return result.artifact_id


def main():
    with (
        patch.object(
            support,
            "settings",
            return_value=replace(
                settings(), opensandbox_egress_domains=("registry.npmjs.org",)
            ),
        ),
        test_client() as client,
        agent_model_server() as model_url,
        patch.object(access, "enqueue_prepared_agent_run", AsyncMock()),
        patch.object(service, "enqueue_prepared_agent_run", AsyncMock()),
    ):
        token, workspace_id = activate_admin(client)
        headers = auth_headers(token)
        model = client.post(
            f"/api/v1/workspaces/{workspace_id}/models",
            headers=headers,
            json=model_payload(model_url, "Project model"),
        ).json()

        def agent(name):
            response = client.post(
                agents_url(workspace_id),
                headers=headers,
                json={"name": name, "model_id": model["id"]},
            )
            assert response.status_code == 201, response.text
            agent_id = response.json()["id"]
            assert (
                client.patch(
                    agents_url(workspace_id, f"/{agent_id}"),
                    headers=headers,
                    json={"published": True},
                ).status_code
                == 200
            )
            return agent_id

        agent_id, second_agent_id = agent("Project agent"), agent("Other agent")
        base = f"/api/v1/public/agents/{agent_id}"
        other_base = f"/api/v1/public/agents/{second_agent_id}"
        other_id, other_token = create_active_user(client, token, "project-owner")
        assert (
            client.post(
                f"/api/v1/workspaces/{workspace_id}/members",
                headers=headers,
                json={"user_id": other_id, "role": "member"},
            ).status_code
            == 201
        )
        other_headers = auth_headers(other_token)

        def call(method, path, expected=200, **kwargs):
            response = getattr(client, method)(
                base + path, headers=kwargs.pop("headers", headers), **kwargs
            )
            assert response.status_code == expected, response.text
            return response.json() if response.content else None

        assert client.get(base + "/projects").status_code == 401
        assert call("get", "/projects") == {"items": []}
        call("post", "/projects", expected=422, json={"name": "   "})
        project = call(
            "post",
            "/projects",
            expected=201,
            json={"name": "Research", "instructions": "Use concise answers."},
        )
        pid = project["id"]
        path = f"/projects/{pid}"
        assert call("get", "/projects", headers=other_headers)["items"] == []
        for method, suffix, extra in [
            ("get", "/files", {}),
            ("post", "/conversations", {}),
            ("put", "", {"json": {"name": "steal"}}),
            ("delete", "", {}),
        ]:
            call(method, path + suffix, expected=404, headers=other_headers, **extra)
        assert (
            client.get(other_base + path + "/files", headers=headers).status_code == 404
        )

        files = call(
            "post",
            path + "/files",
            expected=201,
            files=[
                (
                    "files",
                    ("sources.zip", archive([("notes/a.txt", b"original source")])),
                )
            ],
        )["items"]
        source = files[0]
        download = client.get(
            base + path + f"/files/{source['id']}/content", headers=headers
        )
        assert download.status_code == 200 and download.content == b"original source"
        assert "attachment" in download.headers["content-disposition"]
        assert download.headers["x-content-type-options"] == "nosniff"
        call(
            "post",
            path + "/files",
            expected=409,
            files=[("files", ("notes/a.txt", b"overwrite"))],
        )
        call(
            "post",
            path + "/files",
            expected=422,
            files=[("files", ("bad.zip", archive([("../escape.txt", b"bad")])))],
        )
        assert len(call("get", path + "/files")["items"]) == 1

        c1 = call("post", path + "/conversations", expected=201)["conversation_id"]
        c2 = call("post", path + "/conversations", expected=201)["conversation_id"]
        listing = call("get", "/conversations")["items"]
        assert {item["conversation_id"] for item in listing} == {c1, c2}
        assert all(
            item["project_id"] == pid and item["run_count"] == 0 for item in listing
        )
        assert all(item["title"] is None and not item["pinned"] for item in listing)
        target = f"/conversations/{c1}"
        rename = {"title": "  Research notes  "}
        assert client.patch(base + target, json=rename).status_code == 401
        assert client.patch(
            other_base + target, headers=headers, json=rename
        ).status_code == 404
        call("patch", target, expected=404, headers=other_headers, json=rename)
        call("patch", "/conversations/unknown", expected=404, json=rename)
        for invalid in (
            {},
            {"title": None},
            {"title": "  "},
            {"title": "a\nb"},
            {"title": "a" * 101},
            {"title": "a", "pinned": True},
            {"pinned": "false"},
            {"pinned": True, "project_id": None},
        ):
            call("patch", target, expected=422, json=invalid)
        assert call("patch", target, json=rename) == {
            "title": "Research notes", "pinned": False
        }
        call("patch", f"/conversations/{c2}", json={"pinned": True})
        run_json = call(
            "post",
            "/runs",
            expected=201,
            json={"goal": "Read sources", "conversation_id": c1},
        )
        # A background refresh is scoped to this member's requested chats,
        # including project conversations that have no runs yet.
        selected = {"conversation_id": [c1, "unknown"]}
        assert call("patch", target, json={"pinned": True}) == {
            "title": "Research notes", "pinned": True
        }
        filtered = call("get", "/conversations", params=selected)
        assert filtered is not None
        rows = filtered["items"]
        assert [row["conversation_id"] for row in rows] == [c1]
        assert rows[0]["project_id"] == pid and rows[0]["run_count"] == 1
        assert rows[0]["title"] == "Research notes" and rows[0]["pinned"] is True
        assert rows[0]["question"] == "Read sources"
        assert call(
            "get", "/conversations", params=selected, headers=other_headers
        ) == {"items": []}
        filtered = call("get", "/conversations", params={"conversation_id": c2})
        assert filtered is not None
        rows = filtered["items"]
        assert [row["conversation_id"] for row in rows] == [c2]
        assert rows[0]["status"] == "empty"
        assert rows[0]["pinned"] is True and rows[0]["title"] is None
        call("get", "/conversations", params={"conversation_id": "x" * 37}, expected=422)
        run = asyncio.run(stored_run(run_json["id"]))
        frozen = deepcopy(run.application_snapshot["chat_project"])
        assert frozen["instructions"] == project["instructions"]
        assert asyncio.run(sources(run)) == {f"{pid}/notes/a.txt": b"original source"}
        messages = service.execution_messages(run)
        assert any("Use concise answers." in item["content"] for item in messages)
        assert not any(
            "has no uploaded or saved project files" in item["content"]
            for item in messages
        )
        call(
            "patch",
            f"/conversations/{c1}/project",
            expected=409,
            json={"project_id": None},
        )
        call("delete", path, expected=409)

        # Source replacement and instruction edits affect only later Runs.
        call("delete", path + f"/files/{source['id']}", expected=204)
        call(
            "post",
            path + "/files",
            expected=201,
            files=[("files", ("notes/a.txt", b"new source"))],
        )
        project = call(
            "put",
            path,
            json={
                "name": "Updated",
                "instructions": "New instructions",
                "archived": False,
            },
        )
        assert run.application_snapshot["chat_project"] == frozen
        assert asyncio.run(sources(run))[f"{pid}/notes/a.txt"] == b"original source"
        run = asyncio.run(claim(run.id))
        asyncio.run(approved_install(run, "demo@1.0.0", "a" * 64))
        asyncio.run(approved_install(run, "second@2.0.0", "b" * 64))
        asyncio.run(finish(run.id))
        aid = asyncio.run(artifact(run))
        call("post", path + "/artifacts", expected=201, json={"artifact_id": aid})
        assert {file["path"] for file in call("get", path + "/files")["items"]} == {
            "notes/a.txt",
            "result.txt",
        }
        # Even a project owner cannot import another user's artifact.
        foreign = call(
            "post",
            "/projects",
            expected=201,
            headers=other_headers,
            json={"name": "Other"},
        )
        call(
            "post",
            f"/projects/{foreign['id']}/artifacts",
            expected=404,
            headers=other_headers,
            json={"artifact_id": aid},
        )

        later = call(
            "post", "/runs", expected=201, json={"goal": "Next", "conversation_id": c2}
        )
        later_run = asyncio.run(stored_run(later["id"]))
        assert (
            later_run.application_snapshot["chat_project"]["instructions"]
            == "New instructions"
        )
        assert (
            later_run.application_snapshot["project"]["id"]
            != run.application_snapshot["project"]["id"]
        )
        assert later_run.application_snapshot["project"]["files"] == []
        locks = {
            "run:bash": [
                {
                    "manager": "node",
                    "packages": ["demo@1.0.0"],
                    "environment_hash": "a" * 64,
                },
                {
                    "manager": "node",
                    "packages": ["second@2.0.0"],
                    "environment_hash": "b" * 64,
                },
            ]
        }
        assert later_run.application_snapshot["project"]["dependency_locks"] == locks
        prompt = service.execution_messages(later_run)[0]["content"]
        assert "demo@1.0.0" in prompt and "fresh user approval" in prompt
        assert "a" * 64 not in prompt and "private installer information" not in prompt
        asyncio.run(verify_scope(later_run, locks))
        later_run = asyncio.run(claim(later_run.id))
        asyncio.run(
            approved_install(later_run, "demo@1.0.0", "c" * 64, expected="a" * 64)
        )
        asyncio.run(verify_scope(later_run, locks))
        asyncio.run(
            approved_install(later_run, "demo@1.0.0", "a" * 64, expected="a" * 64)
        )
        asyncio.run(finish(later_run.id))
        call("delete", f"/conversations/{c2}", expected=204)
        call("delete", f"/conversations/{c2}", expected=404)
        call("patch", f"/conversations/{c2}", expected=404, json=rename)
        assert len(call("get", path + "/files")["items"]) == 2

        call("put", path, json={**project, "archived": True})
        call("post", path + "/conversations", expected=409)
        call("post", f"/runs/{run.id}/regenerate", expected=409, json={})
        call(
            "put",
            path,
            expected=409,
            json={**project, "archived": True, "name": "Edited"},
        )
        call(
            "post",
            "/runs",
            expected=409,
            json={"goal": "archived", "conversation_id": c1},
        )
        call(
            "post",
            path + "/files",
            expected=409,
            files=[("files", ("new.txt", b"new"))],
        )
        call("put", path, json={**project, "archived": False})
        regenerated = call("post", f"/runs/{run.id}/regenerate", json={})
        regenerated_run = asyncio.run(stored_run(regenerated["id"]))
        assert regenerated_run.application_snapshot["chat_project"] == frozen
        # A partial restore in the sibling conversation kept both saved steps.
        assert (
            regenerated_run.application_snapshot["project"]["dependency_locks"] == locks
        )
        assert (
            asyncio.run(sources(regenerated_run))[f"{pid}/notes/a.txt"]
            == b"original source"
        )
        asyncio.run(claim(regenerated_run.id))
        asyncio.run(finish(regenerated_run.id))
        call("patch", f"/conversations/{c1}/project", json={"project_id": None})
        ordinary = call(
            "post",
            "/runs",
            expected=201,
            json={"goal": "ordinary", "conversation_id": c1},
        )
        ordinary_run = asyncio.run(stored_run(ordinary["id"]))
        assert "chat_project" not in ordinary_run.application_snapshot
        assert ordinary_run.application_snapshot["project"]["files"] == []
        assert "dependency_locks" not in ordinary_run.application_snapshot["project"]
        ordinary_run = asyncio.run(claim(ordinary_run.id))
        asyncio.run(approved_install(ordinary_run, "private@1.2.3", "f" * 64))
        asyncio.run(finish(ordinary_run.id))

        def start(conversation_id):
            run_id = call(
                "post",
                "/runs",
                expected=201,
                json={"goal": "Resume", "conversation_id": conversation_id},
            )["id"]
            return asyncio.run(claim(run_id))

        resumed = start(c1)
        assert resumed.application_snapshot["project"]["dependency_locks"][
            "run:bash"
        ] == [
            {
                "manager": "node",
                "packages": ["private@1.2.3"],
                "environment_hash": "f" * 64,
            }
        ]
        asyncio.run(
            approved_install(resumed, "private@1.2.3", "f" * 64, expected="f" * 64)
        )
        asyncio.run(finish(resumed.id))
        call("patch", f"/conversations/{c1}/project", json={"project_id": pid})
        # Independent conversation guests can both install. Only the first
        # update to a shared plan can replace this frozen project revision.
        c3 = call("post", path + "/conversations", expected=201)["conversation_id"]
        first, stale = start(c1), start(c3)
        for sibling in (first, stale):
            assert sibling.application_snapshot["project"]["dependency_locks"] == locks
        asyncio.run(approved_install(first, "demo@1.0.0", "a" * 64, expected="a" * 64))
        asyncio.run(
            approved_install(first, "second@2.0.0", "b" * 64, expected="b" * 64)
        )
        asyncio.run(approved_install(first, "extra@3.0.0", "d" * 64))
        asyncio.run(approved_install(stale, "other@4.0.0", "e" * 64))
        asyncio.run(finish(first.id))
        asyncio.run(finish(stale.id))
        latest = start(c1)
        assert latest.application_snapshot["project"]["dependency_locks"][
            "run:bash"
        ] == [
            *locks["run:bash"],
            {
                "manager": "node",
                "packages": ["extra@3.0.0"],
                "environment_hash": "d" * 64,
            },
        ]
        asyncio.run(finish(latest.id))
        call("delete", f"/conversations/{c3}", expected=204)
        call(
            "patch",
            f"/conversations/{c1}/project",
            expected=404,
            headers=other_headers,
            json={"project_id": foreign["id"]},
        )
        paused = start(c1)
        assert paused is not None
        invocation = asyncio.run(pause_after_image_timeout(paused))
        waiting = asyncio.run(stored_run(paused.id))
        assert waiting and waiting.status == "awaiting_approval_v2"
        call("delete", path, expected=409)
        asyncio.run(recover_image_timeout(paused, invocation))
        call("delete", path, expected=204)
        assert call("get", "/projects")["items"] == []
        conversations = call("get", "/conversations")
        assert conversations
        history = conversations["items"][0]
        assert history["conversation_id"] == c1 and history.get("project_id") is None
        assert history["pinned"] is True and history["title"] == "Research notes"
        failed = call("get", f"/runs/{paused.id}")
        assert failed and failed["status"] == "failed"
        assert asyncio.run(sources(run))[f"{pid}/notes/a.txt"] == b"original source"
        call("get", path + "/files", expected=404)
        # Deleting the published application also removes project source trees.
        response = client.delete(
            agents_url(workspace_id, f"/{agent_id}"), headers=headers
        )
        assert response.status_code == 204, response.text
    print("PUBLIC_CHAT_PROJECTS_OK")


if __name__ == "__main__":
    main()
