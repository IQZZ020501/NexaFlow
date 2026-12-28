"""Exercise the real personal mailbox routes and ledger with no external mail traffic."""

import asyncio
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from cryptography.fernet import InvalidToken
from tests import support
from tests.support import activate_admin, auth_headers, create_active_user, test_client
from tests.tools.integrations import saved_snapshot

from app.application.agents.tools.runtime import UnifiedAgentToolRuntime
from app.application.tools.runtime.integration_access import integration_run
from app.application.tools.runtime.service import (
    execute_tool_invocation,
    preflight_tool_snapshot,
    queue_tool_invocation,
)
from app.domain.models.registered import RegisteredModel
from app.domain.tools.integrations import service
from app.domain.tools.integrations.guides import integration_manifest
from app.domain.tools.integrations.mailbox_catalog import MAILBOX_OPERATIONS
from app.domain.tools.runtime import tool_snapshot_payload
from app.entities.agents import Agent, AgentPublicationVersion
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.artifacts import repository as artifacts
from app.infra.db.repositories.tools import integrations, repository
from app.infra.db.session import get_session_factory
from app.infra.security.agent_rate_limit import AuthRateLimitExceeded
from app.ports import integrations as provider
from app.ports.tools import ToolInvocationContext

ACCOUNT = {
    "email": "test@example.com",
    "password": "private-test-auth-code",
    "imap_host": "imap.example.com",
    "smtp_host": "smtp.example.com",
    "smtp_port": 465,
}
MESSAGE = {"message_id": "140:12"}
OUTGOING = {"to": "receiver@example.com", "subject": "Report", "body": "Notes"}


async def connection(workspace, user):
    async with get_session_factory()() as db:
        return await integrations.connection(db, workspace, user, "mailbox")


async def seed_run(workspace, user, snapshots):
    async with get_session_factory()() as db:
        model = RegisteredModel(
            workspace_id=workspace,
            name="Mailbox test model",
            provider="model_custom_provider",
            provider_type="openai_compatible",
            api_base="",
            model_type="LLM",
            model_name="test",
            status="active",
            created_by_user_id=user,
        )
        db.add(model)
        await db.flush()
        agent = Agent(
            workspace_id=workspace,
            name="Inbox",
            model_id=model.id,
            created_by_user_id=user,
        )
        await runs.save_agent(db, agent)
        run = AgentRun(
            workspace_id=workspace,
            agent_id=agent.id,
            requested_by_user_id=user,
            worker_task_id="worker",
            status="running",
            lease_expires_at=utc_now() + timedelta(seconds=120),
            tool_snapshots=[tool_snapshot_payload(item) for item in snapshots],
        )
        await runs.save_agent_run(db, run)
        await db.commit()
        return run


async def preflight(
    snapshot, workspace_id, user_id, *, source="console", origin="agent", consumer=None
):
    async with get_session_factory()() as db:
        return await preflight_tool_snapshot(
            db,
            snapshot,
            origin=origin,
            workspace_id=workspace_id,
            access_source=source,
            execution_user_id=user_id,
            consumer_id=consumer,
        )


async def queue(snapshot, run, args):
    key = str(uuid4())
    context = ToolInvocationContext(
        workspace_id=run.workspace_id,
        run_id=run.id,
        root_run_id=run.id,
        origin="agent",
        access_source=run.access_source,
        execution_user_id=run.consumer_id,
        invocation_id=key,
        idempotency_key=key,
        deadline_at=utc_now() + timedelta(seconds=30),
        approval_required=False,
    )
    async with get_session_factory()() as db:
        invocation = await queue_tool_invocation(db, snapshot, args, context)
        await db.commit()
    assert ACCOUNT["password"] not in str(invocation)
    return invocation


async def approve(invocation, actor_id):
    async with get_session_factory()() as db:
        assert await repository.resolve_tool_invocation_approval(
            db,
            invocation.workspace_id,
            invocation.id,
            actor_id,
            utc_now(),
            utc_now() + timedelta(seconds=30),
            approve=True,
        )
        await db.commit()


async def exercise_shared_dispatch(seed, tools, publisher, settings):
    """The publisher owns the Agent but has no mailbox installed."""
    user = seed.consumer_id
    read = tools["read_email"]
    send = tools["send_email"]
    scope = {
        "mailbox": {"operations": ["download_attachment", "read_email", "send_email"]}
    }
    assert not await preflight(
        read, seed.workspace_id, publisher, source="public", consumer=user
    )
    assert await preflight(
        read, seed.workspace_id, user, source="public", consumer=publisher
    )
    async with get_session_factory()() as db:
        original = await runs.get_agent_by_id(db, seed.agent_id)
        agent = Agent(
            workspace_id=seed.workspace_id,
            name="Shared inbox assistant",
            model_id=original.model_id,
            created_by_user_id=publisher,
        )
        await runs.save_agent(db, agent)
        version = await runs.create_agent_publication_version(
            db,
            AgentPublicationVersion(
                workspace_id=seed.workspace_id,
                agent_id=agent.id,
                resource_snapshot={"integrations": scope},
                published_by_user_id=publisher,
            ),
        )
        agent.published_by_user_id = publisher
        agent.current_published_version_id = version.id
        agent.published = True
        agent.published_at = utc_now()
        await runs.save_agent(db, agent)
        question = {"id": "consent", "integration": "mailbox", "answer": "connect"}
        grant = {"question_id": "consent", "tools": seed.tool_snapshots}
        run = replace(
            seed,
            agent_id=agent.id,
            id=str(uuid4()),
            root_run_id="",
            access_source="public",
            status="running_v2",
            requested_by_user_id=None,
            execution_user_id=publisher,
            configuration_source="published",
            agent_publication_version_id=version.id,
            application_snapshot={
                "interactive_tools": {"integrations": scope},
                "resources": version.resource_snapshot,
                "approval_mode": "full_access",
            },
            tool_snapshots=[],
            checkpoint={
                "harness": {
                    "questions": [question],
                    "integration_grants": {"mailbox": grant},
                }
            },
        )
        await runs.save_agent_run(db, run)
        await db.commit()

    async def execute(invocation):
        return await execute_tool_invocation(
            invocation.id, settings, str(uuid4()), run_worker_task_id="worker"
        )

    with patch.object(provider, "call_mailbox", return_value={"ok": True}) as call:
        runtime = UnifiedAgentToolRuntime(
            run, [read], "worker", settings, asyncio.Event()
        )
        result = await runtime.before(
            1, {"id": "read", "name": read.function_name}, {}, MESSAGE
        )
        assert not result.is_error, result
        call.assert_awaited_once_with(ACCOUNT, "read_email", MESSAGE)
        call.reset_mock()
        assert not (await execute(await queue(tools["list_folders"], run, {}))).ok
        pending = await queue(send, run, OUTGOING)
        await approve(pending, publisher)
        assert (await execute(pending)).error_code == "approval_required"
        call.assert_not_awaited()
        pending = await queue(send, run, OUTGOING)
        await approve(pending, user)
        assert (await execute(pending)).ok
        call.assert_awaited_once_with(ACCOUNT, "send_email", OUTGOING)
        call.return_value = {"filename": "private.txt", "content": b"member data"}
        result = await execute(
            await queue(
                tools["download_attachment"], run, {**MESSAGE, "attachment_id": "1"}
            )
        )
        assert result.ok, result
        artifact_id = result.data["artifacts"][0]["artifact_id"]
        async with get_session_factory()() as db:
            assert await artifacts.conversation_file_contents(
                db, run, [artifact_id]
            ) == {
                artifact_id: b"member data",
            }
            assert not await artifacts.conversation_file_contents(
                db, replace(run, consumer_id=publisher), [artifact_id]
            )

    # Even an otherwise valid snapshot must be in a committed, matching grant.
    async with get_session_factory()() as db:
        question["answer"] = "cancel"
        await runs.save_agent_run(db, run)
        await db.commit()
        assert not await integration_run(db, pending, send)


async def exercise_ledger(workspace, user, other, source_id, settings):
    tools = {
        op["name"]: await saved_snapshot(workspace, user, source_id, op["name"])
        for op in MAILBOX_OPERATIONS
    }
    assert len(tools) == 10 and ACCOUNT["email"] not in str(tools)
    read = tools["read_email"]
    assert not await preflight(read, workspace, user)
    assert not await preflight(read, workspace, user, source="automation")
    assert await preflight(read, workspace, other)
    assert await preflight(read, workspace, user, origin="test")
    assert await preflight(read, workspace, user, origin="workflow")
    for source in ("public", "api"):
        assert await preflight(read, workspace, user, source=source)
    run = await seed_run(workspace, user, tools.values())
    await exercise_shared_dispatch(run, tools, other, settings)

    async def execute(invocation):
        return await execute_tool_invocation(
            invocation.id, settings, str(uuid4()), run_worker_task_id="worker"
        )

    with patch.object(provider, "call_mailbox", AsyncMock()) as call:
        call.return_value = {"body": "summary source"}
        item = await queue(read, run, MESSAGE)
        result = await execute(item)
        assert result.ok and result.data["structuredContent"] == call.return_value, (
            result
        )
        call.assert_awaited_once_with(ACCOUNT, "read_email", MESSAGE)
        assert ACCOUNT["password"] not in str(result)
        assert (await execute(item)).ok and call.await_count == 1

        call.return_value = {
            "content": b"private note",
            "filename": "note.txt",
            "content_type": "text/plain",
        }
        result = await execute(
            await queue(
                tools["download_attachment"], run, {**MESSAGE, "attachment_id": "1"}
            )
        )
        assert result.ok and "private note" not in str(result), result
        artifact = result.data["artifacts"][0]
        assert artifact["filename"] == "note.txt" and artifact["size_bytes"] == 12
        reference = {
            key: artifact[key] for key in ("artifact_id", "filename", "size_bytes")
        }
        files = {"attachments": [reference]}
        call.reset_mock()
        send = tools["send_email"]
        args = {**OUTGOING, **files}
        pending = await queue(send, run, args)
        assert pending.status == "awaiting_approval"
        assert (await execute(pending)).error_code == "approval_required"
        await approve(pending, other)
        assert (await execute(pending)).error_code == "approval_required"
        call.assert_not_awaited()

        for change in (
            {"artifact_id": str(uuid4())},
            {"filename": "other.txt"},
            {"size_bytes": 1},
        ):
            foreign = await queue(
                send, run, {**OUTGOING, "attachments": [{**reference, **change}]}
            )
            await approve(foreign, user)
            assert not (await execute(foreign)).ok
        call.assert_not_awaited()

        call.return_value = {"sent": True}
        pending = await queue(send, run, args)
        await approve(pending, user)
        sent = await execute(pending)
        assert sent.ok, sent
        assert call.await_args.args[2] == {
            **OUTGOING,
            "attachments": [
                {
                    "content": b"private note",
                    "filename": "note.txt",
                    "content_type": "text/plain",
                }
            ],
        }
        assert (await execute(pending)).ok and call.await_count == 1
        call.side_effect = provider.IntegrationProviderError(
            "Mailbox operation failed.", uncertain=True
        )
        pending = await queue(send, run, OUTGOING)
        await approve(pending, user)
        assert (await execute(pending)).outcome == "uncertain"
        assert (await execute(pending)).outcome == "uncertain" and call.await_count == 2
        with patch(
            "app.application.tools.runtime.adapters.mailbox.allowed",
            AsyncMock(return_value=False),
        ):
            denied = await execute(await queue(read, run, MESSAGE))
            assert denied.error_message == "Mailbox server is not allowed."
            assert call.await_count == 2
        call.side_effect = provider.IntegrationProviderError(
            "Mailbox authentication failed.", unauthorized=True
        )
        assert not (await execute(await queue(read, run, MESSAGE))).ok
        assert (await connection(workspace, user)).status == "reauthorization_required"
    return read


def main():
    settings = replace(support.settings(), opensandbox_api_key="", opensandbox_hosts=())
    with (
        patch.object(support, "settings", return_value=settings),
        patch.object(provider, "install_cli", AsyncMock()) as installer,
        patch.object(provider, "verify_mailbox", AsyncMock()) as verify,
        test_client() as client,
    ):
        token, workspace = activate_admin(client)
        admin = auth_headers(token)
        other_id = client.get("/api/v1/auth/me", headers=admin).json()["user"]["id"]
        user, token = create_active_user(client, token, "mailbox-owner")
        owner = auth_headers(token)
        assert (
            client.post(
                f"/api/v1/workspaces/{workspace}/members",
                headers=admin,
                json={"user_id": user, "role": "member"},
            ).status_code
            == 201
        )
        root = f"/api/v1/workspaces/{workspace}/integrations"
        base = root + "/mailbox"

        def connect(payload=ACCOUNT):
            response = client.post(base + "/connect", headers=owner, json=payload)
            assert ACCOUNT["password"] not in response.text, response.text
            return response

        assert "mailbox" not in integration_manifest({})
        assert client.post(base + "/authorize", headers=owner).status_code == 422
        for bad in [
            {"password": ACCOUNT["password"]},
            {**ACCOUNT, "smtp_port": 25},
            {**ACCOUNT, "imap_host": "127.0.0.1"},
            {**ACCOUNT, "smtp_host": "*.example.com"},
            {**ACCOUNT, "email": "invalid"},
            {**ACCOUNT, "password": ACCOUNT["password"] + "\r\n"},
            {**ACCOUNT, "password": ACCOUNT["password"] * 40},
        ]:
            assert connect(bad).status_code == 422
        with patch(
            "app.domain.tools.integrations.mailbox.enforce_auth_ip_rate_limit",
            side_effect=AuthRateLimitExceeded(19),
        ):
            limited = connect()
            assert limited.status_code == 429 and limited.headers["Retry-After"] == "19"
        verify.assert_not_awaited()
        response = connect()
        assert response.status_code == 200, response.text
        verify.assert_awaited_once_with(ACCOUNT)
        assert response.json()["mailbox_email"] == ACCOUNT["email"]
        assert (
            response.json()["status"] == "connected" and response.json()["configured"]
        )
        assert ACCOUNT["email"] not in client.get(root, headers=admin).text
        assert ACCOUNT["email"] in client.get(root, headers=owner).text
        # An unreadable mailbox grant must not prevent access to other integrations.
        with patch.object(service, "unseal", side_effect=InvalidToken):
            available = client.get(root, headers=owner).json()
            mailbox = next(item for item in available if item["provider"] == "mailbox")
            assert mailbox["status"] == "reauthorization_required"
            assert "mailbox_email" not in mailbox and len(available) > 1
        assert client.post(base + "/sync", headers=owner).json() == response.json()
        catalog = f"/api/v1/workspaces/{workspace}/tools"
        installed = [
            tool
            for tool in client.get(catalog, headers=owner).json()
            if tool["source"]["id"] == response.json()["source_id"]
        ]
        assert len(installed) == 10
        assert all(
            t["allowed_access_sources"] == ["console", "automation"] for t in installed
        )
        assert (
            response.json()["source_id"] not in client.get(catalog, headers=admin).text
        )
        first = asyncio.run(connection(workspace, user))
        assert ACCOUNT["password"] not in first.secrets_ciphertext
        assert service.unseal(first.secrets_ciphertext, settings) == ACCOUNT
        for reason, unauthorized, detail in (
            ("imap_authentication", True, "Mailbox IMAP authentication failed."),
            ("smtp_authentication", True, "Mailbox SMTP authentication failed."),
            (None, True, "Mailbox authentication failed."),
            ("connection", False, "Mailbox connection failed."),
            ("timeout", False, "Mailbox verification timed out."),
            ("tls_verification", False, "Mailbox TLS verification failed."),
            ("unknown", False, "Mailbox verification failed."),
        ):
            verify.side_effect = provider.IntegrationProviderError(
                ACCOUNT["password"], reason=reason, unauthorized=unauthorized
            )
            failed = connect()
            assert failed.status_code == 422 and failed.json()["detail"] == detail
        assert asyncio.run(connection(workspace, user)) == first
        verify.side_effect = provider.IntegrationProviderError(
            "denied", reason="server_denied"
        )
        assert connect().status_code == 403
        read = asyncio.run(
            exercise_ledger(workspace, user, other_id, first.source_id, settings)
        )
        verify.side_effect = None
        assert connect().status_code == 200
        assert asyncio.run(preflight(read, workspace, user))
        synced = asyncio.run(
            saved_snapshot(workspace, user, first.source_id, "read_email")
        )
        assert synced.version_id != read.version_id
        assert not asyncio.run(preflight(synced, workspace, user))

        async def revoke_during_verification(_account):
            async with get_session_factory()() as db:
                actor = SimpleNamespace(id=user)
                await service.uninstall(db, workspace, actor, "mailbox")

        verify.side_effect = revoke_during_verification
        assert connect().status_code == 409
        revoked = asyncio.run(connection(workspace, user))
        assert revoked.status == "disconnected" and not revoked.secrets_ciphertext
        assert asyncio.run(preflight(synced, workspace, user))
        assert client.post(base + "/sync", headers=owner).status_code == 409
        assert client.delete(base, headers=owner).json()["configured"] is True
        installer.assert_not_awaited()
    print("Mailbox verification, isolation, attachment and ledger checks passed.")


if __name__ == "__main__":
    main()
