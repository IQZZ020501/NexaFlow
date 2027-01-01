"""Workspace Agents must never borrow another member's connected account."""

import asyncio
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.util import load_python_file
from tests.agents.agents import StreamingProvider
from tests.agents.interactive import _call, _current, _drive
from tests.agents.transfer import upload
from tests.automations.api import _seed_model
from tests.support import activate_admin, auth_headers, create_active_user, test_client
from tests.tools.mailbox import ACCOUNT, OUTGOING

from app.application.agents.tools.integrations import effective_tools
from app.entities.defaults import utc_now
from app.infra.db.repositories.analytics.repository import (
    stream_workspace_analytics_question_groups,
)
from app.infra.db.session import get_session_factory
from app.ports.llm import ModelCompletion


def model(*calls):
    return StreamingProvider(list(calls), [[] for _ in calls])


def assert_consent_scope_migration():
    migration = load_python_file(
        Path(__file__).parents[2] / "alembic/versions",
        "202701010001_agent_consent_scope_key.py",
    )
    engine = sa.create_engine("sqlite://")
    with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
        db.exec_driver_sql("PRAGMA foreign_keys = ON")
        for table in ("integration_connections", "agents"):
            db.exec_driver_sql(f"CREATE TABLE {table} (id TEXT PRIMARY KEY)")
            db.exec_driver_sql(f"INSERT INTO {table} VALUES ('one')")
        db.exec_driver_sql(
            "CREATE TABLE agent_integration_consents ("
            "connection_id TEXT NOT NULL, agent_id TEXT NOT NULL, scope_hash TEXT NOT NULL, "
            "PRIMARY KEY (connection_id, agent_id), "
            "FOREIGN KEY (connection_id) REFERENCES integration_connections(id) ON DELETE CASCADE, "
            "FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE)"
        )
        db.exec_driver_sql(
            "CREATE INDEX ix_agent_integration_consents_agent_id ON agent_integration_consents (agent_id)"
        )
        insert = "INSERT INTO agent_integration_consents VALUES ('one', 'one', ?)"
        db.exec_driver_sql(insert, ("original",))
        migration.upgrade()
        db.exec_driver_sql(insert, ("revised",))
        version = db.exec_driver_sql("PRAGMA schema_version").scalar()
        migration.upgrade()
        migration.downgrade()
        assert db.exec_driver_sql("PRAGMA schema_version").scalar() == version
        table = "agent_integration_consents"
        inspector = sa.inspect(db)
        assert inspector.get_pk_constraint(table)["constrained_columns"] == [
            "connection_id",
            "agent_id",
            "scope_hash",
        ]
        assert inspector.get_indexes(table)[0]["column_names"] == ["agent_id"]
        assert len(inspector.get_foreign_keys(table)) == 2
        assert db.exec_driver_sql(
            "SELECT scope_hash FROM agent_integration_consents ORDER BY scope_hash"
        ).scalars().all() == ["original", "revised"]
        db.exec_driver_sql("DELETE FROM integration_connections")
        assert not db.exec_driver_sql(
            "SELECT 1 FROM agent_integration_consents"
        ).first()
    engine.dispose()


def assert_consent_operations_migration():
    import json
    from types import SimpleNamespace

    from app.domain.agents.integrations import consent_hash

    versions = Path(__file__).parents[2] / "alembic/versions"
    initial = load_python_file(versions, "202612270001_agent_integration_consent.py")
    migration = load_python_file(versions, "202701010002_agent_consent_operations.py")
    engine = sa.create_engine("sqlite://")
    with engine.begin() as db, Operations.context(MigrationContext.configure(db)):
        execute = db.exec_driver_sql
        execute("PRAGMA foreign_keys = ON")
        execute("CREATE TABLE agents (id TEXT PRIMARY KEY)")
        execute("CREATE TABLE automations (id TEXT PRIMARY KEY)")
        execute(
            "CREATE TABLE integration_connections (id TEXT PRIMARY KEY, workspace_id TEXT, "
            "user_id TEXT, provider TEXT, generation INTEGER)"
        )
        execute(
            "CREATE TABLE agent_publication_versions (agent_id TEXT, workspace_id TEXT, "
            "configuration_hash TEXT, resource_snapshot JSON)"
        )
        execute(
            "CREATE TABLE agent_runs (id TEXT PRIMARY KEY, agent_id TEXT, workspace_id TEXT, "
            "consumer_id TEXT, access_source TEXT, depth INTEGER)"
        )
        execute(
            "CREATE TABLE agent_run_snapshots (run_id TEXT, agent_id TEXT, workspace_id TEXT, "
            "application_snapshot_hash TEXT, application_snapshot JSON)"
        )
        initial.upgrade()
        execute("INSERT INTO agents (id) VALUES ('agent')")
        execute(
            "INSERT INTO integration_connections VALUES ('c', 'ws', 'me', 'github', 2)"
        )
        published = {"digest": "v1", "operations": ["list_repos"]}
        draft = {"digest": "v1", "operations": ["list_issues"]}
        execute(
            "INSERT INTO agent_publication_versions VALUES ('agent', 'ws', 'pub', ?)",
            (json.dumps({"integrations": {"github": published}}),),
        )
        snapshot = json.dumps(
            {"interactive_tools": {"integrations": {"github": draft}}}
        )
        for owner in ("me", "other"):
            execute(
                "INSERT INTO agent_runs VALUES (?, 'agent', 'ws', ?, 'console', 0)",
                (owner, owner),
            )
            execute(
                "INSERT INTO agent_run_snapshots VALUES (?, 'agent', 'ws', ?, ?)",
                (owner, owner, snapshot),
            )

        def grant(contract, configuration, generation=2):
            connection = SimpleNamespace(id="c", generation=generation)
            scope = consent_hash(connection, contract, configuration)
            execute(
                "INSERT INTO agent_integration_consents VALUES ('c', 'agent', ?)",
                (scope,),
            )
            return scope

        expected = {
            grant(published, "pub"): ("pub", published["operations"]),
            grant(draft, "me"): ("me", draft["operations"]),
            grant(draft, "other"): (None, None),
            grant(published, "deleted"): (None, None),
            grant(published, "pub", generation=1): (None, None),
        }
        migration.upgrade()
        rows = execute(
            "SELECT scope_hash, configuration_hash, operations FROM agent_integration_consents"
        )
        assert {
            scope: (config, json.loads(ops) if ops else None)
            for scope, config, ops in rows
        } == expected
        migration.downgrade()
        assert set(
            execute("SELECT scope_hash FROM agent_integration_consents").scalars()
        ) == set(expected)
        execute("DELETE FROM agents")
        assert not execute("SELECT 1 FROM agent_integration_consents").first()
    engine.dispose()


def drive_with_status(identity, stream, expected):
    with patch.object(stream, "bind_tools", wraps=stream.bind_tools) as bind:
        result = _drive(identity, stream)
    tools = bind.call_args_list[0].args[0]
    description = next(t.description for t in tools if t.name == "connect_integration")
    assert f"mailbox: {expected}" in description, description
    assert ACCOUNT["password"] not in description and "@" not in description
    return result


async def shared_questions(workspace):
    async with get_session_factory()() as db:
        start = utc_now() - timedelta(days=1)
        return [
            item.goal
            async for item in stream_workspace_analytics_question_groups(
                db, workspace, start, start + timedelta(days=2)
            )
        ]


def assert_personal_integrations():
    with (
        test_client() as client,
        patch("app.application.agents.access.service.enqueue_prepared_agent_run"),
        patch("app.application.agents.runs.session.enqueue_prepared_agent_run"),
        patch("app.application.agents.runs.service.enqueue_prepared_agent_run"),
        patch("app.adapters.llm.network.public_addresses", return_value=("8.8.8.8",)),
        patch("app.ports.integrations.verify_mailbox"),
        patch(
            "app.ports.integrations.call_mailbox", return_value={"text": "Confidential"}
        ) as mail,
    ):
        token, workspace = activate_admin(client)
        admin = auth_headers(token)
        base = f"/api/v1/workspaces/{workspace}"
        mailbox = base + "/integrations/mailbox/connect"
        catalog = client.get(base + "/integrations/catalog", headers=admin)
        catalog.raise_for_status()
        assert len(catalog.json()) == 6 and "connection_id" not in catalog.text
        operations = ["list_emails", "send_email"]
        selected = [{"provider": "mailbox", "operations": operations}]
        payload = {
            "name": "Shared inbox helper",
            "model_id": _seed_model(client, token, workspace),
            "integrations": selected,
        }
        for bad in ([], ["unknown"], ["send_email", "send_email"]):
            invalid = {
                **payload,
                "integrations": [{"provider": "mailbox", "operations": bad}],
            }
            assert (
                client.post(base + "/agents", headers=admin, json=invalid).status_code
                == 422
            )
        agent = client.post(base + "/agents", headers=admin, json=payload)
        agent.raise_for_status()
        assert agent.json()["tool_group_count"] == 1
        agent_id = agent.json()["id"]
        url = f"{base}/agents/{agent_id}"
        chat = f"/api/v1/public/agents/{agent_id}/runs"
        published = client.patch(url, headers=admin, json={"published": True})
        published.raise_for_status()
        assert published.json()["integrations"] == selected
        assert published.json()["has_published_integrations"]
        assert not published.json()["has_unpublished_changes"]
        assert not published.json()["tools"]
        webhook = client.post(
            base + "/automations",
            headers=admin,
            json={
                "name": "External trigger",
                "target_app_id": agent_id,
                "trigger_type": "webhook",
                "trigger_config": {},
                "input_config": {"mode": "text", "text": "Read inbox"},
            },
        )
        assert webhook.status_code == 422 and "integrations" in webhook.text
        done = ModelCompletion("Confidential reply", (), "stop")
        connect = _call("connect_integration", {"provider": "mailbox"})
        first_conversation = None

        def start(headers, **values):
            response = client.post(
                chat,
                headers=headers,
                json={
                    "goal": "Private mailbox request",
                    "approval_mode": "full_access",
                    **values,
                },
            )
            response.raise_for_status()
            return response.json()["id"]

        def finish(identity, provider):
            assert _drive(identity, provider) == "finished"
            run = asyncio.run(_current(identity))
            assert run.status == "succeeded", run.last_error

        for name in ("first", "second"):
            user_id, member_token = create_active_user(client, token, name + "-user")
            headers = auth_headers(member_token)
            client.post(
                base + "/members",
                headers=admin,
                json={"user_id": user_id, "role": "member"},
            ).raise_for_status()
            identity = start(headers)
            before = asyncio.run(_current(identity))
            assert before.execution_user_id != user_id == before.consumer_id
            assert not any(
                item["kind"] == "integration" for item in before.tool_snapshots
            )
            assert "connection_id" not in str(before.application_snapshot)
            assert drive_with_status(identity, model(connect), "disconnected") == "awaiting_input"
            endpoint = f"{chat}/{identity}"
            (question,) = client.get(endpoint, headers=headers).json()["questions"]
            assert (
                question["operations"] == operations
                and question["consumer_id"] == user_id
            )
            assert question["workspace_id"] == workspace
            answer = {"answer": "connect", "question_id": question["id"]}
            assert (
                client.post(
                    endpoint + "/answers", headers=admin, json=answer
                ).status_code
                == 404
            )
            email = name + "@example.com"
            connected = client.post(
                mailbox, headers=headers, json={**ACCOUNT, "email": email}
            )
            connected.raise_for_status()
            generation = connected.json()["generation"]
            assert (
                client.post(
                    endpoint + "/answers",
                    headers=headers,
                    json={**answer, "connection_generation": generation - 1},
                ).status_code
                == 409
            )
            client.post(
                endpoint + "/answers",
                headers=headers,
                json={**answer, "connection_generation": generation},
            ).raise_for_status()
            resumed = asyncio.run(_current(identity))
            assert ACCOUNT["password"] not in str(resumed.checkpoint)
            granted = effective_tools(resumed, [])
            assert {item.bound_by_user_id for item in granted} == {user_id}
            by_name = {
                item.execution_spec["operation"]: item.function_name for item in granted
            }
            assert set(by_name) == set(operations)
            read, write = by_name["list_emails"], by_name["send_email"]
            stream = model(
                _call("activate_tools", {"names": [read]}),
                _call(read, {}),
                _call("activate_tools", {"names": [write]}),
                _call(write, OUTGOING),
                done,
            )
            assert drive_with_status(identity, stream, "connected, authorized") == "awaiting_approval"
            assert (
                mail.await_args.args[0]["email"] == email
                and mail.await_args.args[1] == "list_emails"
            )
            calls = endpoint + "/tool-calls"
            pending = client.get(calls, headers=headers).json()[-1]
            assert (
                pending["approval_required"]
                and pending["arguments"]["to"] == OUTGOING["to"]
            )
            approval = f"{calls}/{pending['call_id']}/approve"
            assert client.post(approval, headers=admin).status_code == 404
            client.post(approval, headers=headers).raise_for_status()
            finish(identity, stream)
            assert (
                mail.await_args.args[0]["email"] == email
                and mail.await_args.args[1] == "send_email"
            )
            again = start(headers)
            saved = asyncio.run(_current(again))
            assert {
                t["bound_by_user_id"]
                for t in saved.tool_snapshots
                if t["kind"] == "integration"
            } == {user_id}
            finish(again, model(done))
            if first_conversation is None:
                first_conversation = before.conversation_id
                first_user = headers
                client.post(mailbox, headers=headers, json=ACCOUNT).raise_for_status()
                rebound = start(headers)
                assert not any(
                    t["kind"] == "integration"
                    for t in asyncio.run(_current(rebound)).tool_snapshots
                )
                assert drive_with_status(
                    rebound, model(connect), "connected, no active grant"
                ) == "awaiting_input"
                endpoint = f"{chat}/{rebound}"
                (prompt,) = client.get(endpoint, headers=headers).json()["questions"]
                client.post(
                    endpoint + "/answers",
                    headers=headers,
                    json={"question_id": prompt["id"], "answer": "cancel"},
                ).raise_for_status()
                finish(rebound, model(done))
            else:
                assert client.get(endpoint, headers=first_user).status_code == 404
        assert mail.await_count == 4
        profile = client.get(chat.removesuffix("/runs") + "/profile", headers=headers)
        profile.raise_for_status()
        assert profile.json()["integrations"] == selected
        assert profile.json()["workspace_id"] == workspace
        assert "connection_id" not in profile.text and email not in profile.text
        choice = {"provider": "mailbox", "operation": "list_emails"}
        for invalid_choice in (
            {"provider": "github"},
            {**choice, "operation": "move_email"},
            {**choice, "user_id": user_id},
        ):
            for target, actor in ((chat, headers), (url + "/runs", admin)):
                assert (
                    client.post(
                        target,
                        headers=actor,
                        json={"goal": "Check account", "integration": invalid_choice},
                    ).status_code
                    == 422
                )

        # A saved consent is narrowed to the requested tool for this message only.
        values = {"integration": choice, "request_id": "selected-inbox"}
        identity = start(headers, **values)
        assert start(headers, **values) == identity
        assert (
            client.post(
                chat,
                headers=headers,
                json={
                    **values,
                    "goal": "Private mailbox request",
                    "approval_mode": "full_access",
                    "integration": {"provider": "mailbox"},
                },
            ).status_code
            == 409
        )
        narrowed = asyncio.run(_current(identity))
        assert narrowed.goal == "Private mailbox request"
        assert narrowed.application_snapshot_hash == saved.application_snapshot_hash
        interactive = narrowed.application_snapshot["interactive_tools"]
        assert interactive["selected_integration"] == choice
        assert interactive["integrations"]["mailbox"]["operations"] == operations
        assert [
            t["function_name"]
            for t in narrowed.tool_snapshots
            if t["kind"] == "integration"
        ] == [read]
        stream = model(_call(read, {}), done)
        finish(identity, stream)
        assert mail.await_count == 5
        assert "list_emails" in stream.requests[0][0].content
        for options in ({"integration": {"provider": "mailbox"}}, {}):
            next_id = start(
                headers, conversation_id=narrowed.conversation_id, **options
            )
            following = asyncio.run(_current(next_id))
            assert {
                t["function_name"]
                for t in following.tool_snapshots
                if t["kind"] == "integration"
            } == {read, write}
            finish(next_id, model(done))

        # A portable draft retains the selected operations but grants no access.
        exported = client.get(url + "/export", headers=admin)
        exported.raise_for_status()
        assert b"connection_id" not in exported.content
        assert b"integration_grants" not in exported.content
        imported = client.post(
            base + "/agents/import",
            headers=admin,
            files=upload(exported.content),
            data={"name": "Copied inbox helper"},
        )
        imported.raise_for_status()
        assert imported.json()["integrations"] == selected
        assert not imported.json()["tools"] and not imported.json()["published"]
        copy_url = f"{base}/agents/{imported.json()['id']}"
        client.patch(
            copy_url, headers=admin, json={"published": True}
        ).raise_for_status()
        copy = client.post(
            f"/api/v1/public/agents/{imported.json()['id']}/runs",
            headers=headers,
            json={"goal": "Read mailbox using a new Agent", "integration": choice},
        )
        copy.raise_for_status()
        copy_id = copy.json()["id"]
        assert not any(
            tool["kind"] == "integration"
            for tool in asyncio.run(_current(copy_id)).tool_snapshots
        )
        # No model request or tool execution until the user consents. The
        # card lists the reusable grant. Only the chosen read can run now.
        before_consent = model()
        history = asyncio.run(_current(again))
        with (
            patch("app.application.agents.runs.memory.MAX_MEMORY_RUNS", 2),
            patch("app.application.agents.runs.memory.RECENT_MEMORY_RUNS", 1),
            patch(
                "app.application.agents.runs.memory.agent_repository.list_conversation_memory_runs",
                return_value=(None, [history, history]),
            ),
            patch.object(before_consent, "ainvoke", return_value=done) as summarize,
        ):
            assert _drive(copy_id, before_consent) == "awaiting_input"
            summarize.assert_not_awaited()
        assert not before_consent.requests
        waiting = asyncio.run(_current(copy_id))
        assert history.goal in str(waiting.checkpoint["messages"])
        assert waiting.checkpoint["turn"] == 0
        assert waiting.checkpoint["tool_call_count"] == 1
        (question,) = waiting.checkpoint["harness"]["questions"]
        assert question["operations"] == operations
        client.post(
            f"/api/v1/public/agents/{imported.json()['id']}/runs/{copy_id}/answers",
            headers=headers,
            json={
                "question_id": question["id"],
                "answer": "connect",
                "connection_generation": generation,
            },
        ).raise_for_status()
        resumed = asyncio.run(_current(copy_id))
        assert [t.function_name for t in effective_tools(resumed, [])] == [read]
        stream = model(_call(read, {}), done)
        assert _drive(copy_id, stream) == "awaiting_approval"
        copy_calls = (
            f"/api/v1/public/agents/{imported.json()['id']}/runs/{copy_id}/tool-calls"
        )
        pending = client.get(copy_calls, headers=headers).json()[-1]
        assert pending["approval_required"] and mail.await_count == 5
        client.post(
            f"{copy_calls}/{pending['call_id']}/approve", headers=headers
        ).raise_for_status()
        finish(copy_id, stream)
        assert mail.await_count == 6 and mail.await_args.args[0]["email"] == email
        follow = client.post(
            f"/api/v1/public/agents/{imported.json()['id']}/runs",
            headers=headers,
            json={
                "goal": "Another message",
                "conversation_id": resumed.conversation_id,
            },
        )
        follow.raise_for_status()
        reused = asyncio.run(_current(follow.json()["id"]))
        assert {
            t["function_name"]
            for t in reused.tool_snapshots
            if t["kind"] == "integration"
        } == {read, write}
        finish(reused.id, model(done))
        client.patch(
            url,
            headers=admin,
            json={
                "published": True,
                "instructions": "Only list mail.",
                "integrations": [{"provider": "mailbox", "operations": ["list_emails"]}],
            },
        ).raise_for_status()
        reduced = asyncio.run(_current(start(headers, integration=choice)))
        assert reduced.application_snapshot_hash != saved.application_snapshot_hash
        assert [
            tool["function_name"] for tool in reduced.tool_snapshots
            if tool["kind"] == "integration"
        ] == [read]
        finish(reduced.id, model(done))
        expanded = [{"provider": "mailbox", "operations": [*operations, "move_email"]}]
        client.patch(
            url, headers=admin, json={"integrations": expanded, "published": True}
        ).raise_for_status()
        widened = start(headers)
        assert not any(
            t["kind"] == "integration"
            for t in asyncio.run(_current(widened)).tool_snapshots
        )
        finish(widened, model(done))
        client.patch(
            url, headers=admin, json={"integrations": [], "published": True}
        ).raise_for_status()
        followup = start(
            first_user, conversation_id=first_conversation, goal="Repeat prior answer"
        )
        assert (
            "integrations"
            not in asyncio.run(_current(followup)).application_snapshot[
                "interactive_tools"
            ]
        )
        finish(followup, model(done))
        logs = client.get(url + "/logs", headers=admin).json()["items"]
        assert logs and all(
            not item["question"] and not item["result"] for item in logs
        )
        assert not asyncio.run(shared_questions(workspace))

        # The console uses the same prompt and respects a skipped authorization.
        client.patch(
            copy_url,
            headers=admin,
            json={
                "integrations": [
                    *selected,
                    {"provider": "dida", "operations": ["list_projects"]},
                ]
            },
        ).raise_for_status()
        request = client.post(
            copy_url + "/runs",
            headers=admin,
            json={"goal": "Check inbox", "integration": {"provider": "mailbox"}},
        )
        request.raise_for_status()
        draft_id = request.json()["id"]
        assert _drive(draft_id, model()) == "awaiting_input"
        pending = asyncio.run(_current(draft_id))
        assert set(
            pending.application_snapshot["interactive_tools"]["integrations"]
        ) == {"mailbox"}
        (question,) = pending.checkpoint["harness"]["questions"]
        client.post(
            f"{copy_url}/runs/{draft_id}/answers",
            headers=admin,
            json={"question_id": question["id"], "answer": "cancel"},
        ).raise_for_status()
        stream = model(done)
        finish(draft_id, stream)
        assert "declined" in stream.requests[0][0].content and mail.await_count == 6
        assert not effective_tools(asyncio.run(_current(draft_id)), [])


if __name__ == "__main__":
    assert_consent_scope_migration()
    assert_consent_operations_migration()
    assert_personal_integrations()
