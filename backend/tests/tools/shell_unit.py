"""Bash authorization, result mapping, deadlines and artifact identity."""

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager
from datetime import timedelta
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from zipfile import ZipFile

import tests.support  # noqa: F401
from tests.support import settings

from app.application.agents.runs.snapshots import AgentRuntimePolicy
from app.application.agents.tools.runtime import UnifiedAgentToolRuntime
from app.application.tools.runtime.adapters import shell
from app.application.tools.runtime.adapters.builtin import BuiltinToolAdapter
from app.domain.agent_skills.contracts import (
    agent_skill_definition_hash,
    agent_skill_snapshot_payload,
)
from app.domain.agent_skills.paths import skill_mount_name
from app.domain.tools.catalog.service import build_shell_tool
from app.domain.tools.runtime import build_tool_snapshot, validate_tool_output
from app.entities.agent_skills import AgentSkillSnapshot
from app.entities.defaults import utc_now
from app.entities.runs import AgentRun
from app.entities.tools import ToolSource
from app.ports.execution import (
    ExecutionBusy,
    ExecutionNotStarted,
    ExecutionOutcomeUnknown,
)
from app.ports.tools import (
    ToolAdapterBusy,
    ToolInvocationContext,
)


@asynccontextmanager
async def database():
    yield SimpleNamespace(commit=AsyncMock())


async def check():
    config = settings()
    tool, version, policy = build_shell_tool("workspace")
    assert tool.function_name == "bash" and version.execution_spec == {
        "builtin": "shell"
    }
    assert (
        policy.approval == "auto"
        and policy.effect == "pure"
        and policy.workflow_callable
        and not policy.parallel_safe
    )
    assert policy.allowed_access_sources == ["console", "public", "api"]
    budget = AgentRuntimePolicy.from_settings(config, shell=True)
    assert (budget.max_runtime_seconds, budget.max_turns, budget.max_tool_calls) == (
        900,
        36,
        64,
    )
    run = AgentRun(
        workspace_id="workspace",
        execution_user_id="user",
        status="running_v2",
        execution_deadline_at=utc_now() + timedelta(seconds=900),
    )
    runtime = UnifiedAgentToolRuntime(run, [], "worker", config, asyncio.Event())
    snapshot = build_tool_snapshot(
        tool, ToolSource(id=tool.source_id, workspace_id="workspace"),
        version, policy, "user",
    )
    assert (
        178
        <= (
            runtime._tool_deadline(snapshot, {"timeout_seconds": 120}) - utc_now()
        ).total_seconds()
        <= 180
    )
    context = ToolInvocationContext(
        workspace_id="workspace",
        origin="agent",
        root_run_id=run.id,
        run_id=run.id,
        invocation_id="call",
        execution_user_id="user",
        access_source="console",
        deadline_at=utc_now() + timedelta(seconds=180),
        idempotency_key="command-identity",
    )
    skill = AgentSkillSnapshot(
        schema_version=2,
        skill_id="skill",
        version_id="version",
        version_number=1,
        name="Unsafe /../ 名称",
        description="test",
        definition={"files": {"scripts/main.sh": "ZWNobyB0ZXN0"}},
        definition_hash="hash",
        bound_by_user_id="user",
    )
    from dataclasses import replace

    skill = replace(
        skill,
        definition_hash=agent_skill_definition_hash(
            skill.name, skill.description, skill.definition
        ),
    )
    run.skill_snapshots = [agent_skill_snapshot_payload(skill)]
    content = b"output"
    response = {
        "ok": True,
        "exit_code": 124,
        "timed_out": True,
        "stdout": "partial",
        "stderr": "",
        "truncated": False,
        "workspace_reset": True,
        "artifacts": [
            {
                "path": "/tmp/nexaflow-exports/test/0",
                "relative_path": "nested/result.txt",
                "filename": "result.txt",
                "size_bytes": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
            }
        ],
    }
    platform = SimpleNamespace(
        execute=AsyncMock(return_value=response),
        read_session_file=AsyncMock(return_value=content),
    )
    link = SimpleNamespace(
        artifact_id="artifact",
        filename="result.txt",
        relative_path="nested/result.txt",
        content_hash=hashlib.sha256(content).hexdigest(),
        previous_artifact_id=None,
        inspection={},
        format="txt",
        download_url="/api/v1/artifacts/token",
        size_bytes=len(content),
        expires_at=utc_now(),
        media_type="text/plain",
    )
    with (
        patch.object(shell, "get_session_factory", return_value=database),
        patch.object(shell.runs, "get_agent_run_by_id", AsyncMock(return_value=run)),
        patch.object(shell, "installed_dependency_plans", AsyncMock(return_value=[])),
        patch.object(shell, "require_pinned_skill_access", AsyncMock()) as access,
        patch.object(shell, "build_execution_platform", return_value=platform),
        patch.object(shell, "conversation_imports", AsyncMock(return_value=[])) as restore,
        patch.object(
            shell, "create_generated_artifact", AsyncMock(return_value=link)
        ) as create,
    ):
        result = await shell.execute_shell(
            config,
            {"command": "echo output > outputs/result.txt", "timeout_seconds": 120},
            context,
        )
        assert (
            result.ok
            and result.data["exit_code"] == 124
            and result.data["workspace_reset"]
        )
        assert result.data["artifacts"][0]["artifact_id"] == "artifact"
        restore.assert_awaited_once()
        assert create.call_args.kwargs["relative_path"] == "nested/result.txt"
        key = create.call_args.kwargs["idempotency_key"]
        assert key == hashlib.sha256(b"command-identity:nested/result.txt").hexdigest()
        assert set(platform.execute.call_args.args[0]["skill_mounts"]) == {
            skill_mount_name(skill.name, skill.version_id)
        }
        access.assert_awaited_once()
        online = replace(
            config,
            opensandbox_command_network="allowlist",
            opensandbox_command_domains=("example.org",),
        )
        request = {"command": "echo ready", "domains": ["example.org"]}
        network_tool = replace(snapshot, execution_spec={"builtin": "network_bash"})
        count = platform.execute.await_count
        for denied in (context, replace(context, approval_required=True, access_source="api")):
            failure = await BuiltinToolAdapter(online).invoke(network_tool, request, denied)
            assert not failure.ok and platform.execute.await_count == count
        approved = replace(context, approval_required=True)
        granted = await BuiltinToolAdapter(online).invoke(network_tool, request, approved)
        assert granted.ok
        assert platform.execute.call_args.args[0]["network_domains"] == ["example.org"]
        assert platform.execute.call_args.args[0]["approved_network_command"] is True
        assert "automatic_network_approval" not in platform.execute.call_args.args[0]
        automatic = replace(context, approval_required=False)
        assert not (await BuiltinToolAdapter(online).invoke(network_tool, request, automatic)).ok
        run.application_snapshot["approval_mode"] = "full_access"
        assert (await BuiltinToolAdapter(online).invoke(network_tool, request, automatic)).ok
        assert platform.execute.call_args.args[0]["automatic_network_approval"] is True
        del run.application_snapshot["approval_mode"]
        await shell.execute_shell(config, {"command": "true"}, context)
        assert "network_domains" not in platform.execute.call_args.args[0]
        assert create.call_args.kwargs["idempotency_key"] == key
        response.update(stdout='"' * 10000, stderr='\\' * 10000, exit_code=0)
        result = await shell.execute_shell(config, {"command": "verbose"}, context)
        validate_tool_output(snapshot, result.data)
        assert result.data["exit_code"] == 0
        assert result.data["artifacts"][0]["artifact_id"] == "artifact"
        assert result.data["truncated"] is True
        assert result.data["result_id"] == context.idempotency_key
        # Restoration is now part of the same guest command.
        assert platform.execute.await_args.kwargs["imports"] == []
        response["workspace_reset"] = False
        original = json.loads(result.full_result)
        assert original["stdout"] == response["stdout"]
        assert original["stderr"] == response["stderr"]
        # The hint must describe the delivered bytes, not a filename or a
        # sandbox-supplied flag. Failed inspection still delivers the file.
        markdown = b"---\nname: Research\ndescription: Reports\n---\nSummarize."
        bundle = BytesIO()
        with ZipFile(bundle, "w") as archive:
            archive.writestr("research/SKILL.md", markdown)
            archive.writestr("research/scripts/task.py", b"print(1)")
        ordinary = BytesIO()
        with ZipFile(ordinary, "w") as archive:
            archive.writestr("notes.md", markdown)
        for filename, data, expected in (
            ("SKILL.md", markdown, True),
            ("notes.md", markdown, False),
            ("SKILL.md", b"missing metadata", False),
            ("research.zip", bundle.getvalue(), True),
            ("ordinary.zip", ordinary.getvalue(), False),
            ("invalid.zip", b"bad archive", False),
        ):
            digest = hashlib.sha256(data).hexdigest()
            fields = dict(filename=filename, relative_path=filename, size_bytes=len(data))
            output = SimpleNamespace(**{**vars(link), **fields, "content_hash": digest})
            manifest = dict(
                response["artifacts"][0], **fields, sha256=digest, skill_package=True
            )
            with (
                patch.object(
                    platform, "execute", AsyncMock(return_value={
                        "ok": True, "exit_code": 0, "artifacts": [manifest],
                    }),
                ),
                patch.object(platform, "read_session_file", AsyncMock(return_value=data)),
                patch.object(shell, "create_generated_artifact", AsyncMock(return_value=output)),
            ):
                exported = await shell.execute_shell(config, {"command": "true"}, context)
            validate_tool_output(snapshot, exported.data)
            assert exported.data["artifacts"][0].get("skill_package", False) is expected
        response.update(stdout="partial", stderr="", exit_code=124)
        access.side_effect = ValueError("revoked")
        count = platform.execute.await_count
        try:
            await shell.execute_shell(config, {"command": "true"}, context)
        except ValueError as exc:
            assert str(exc) == "revoked"
        else:
            raise AssertionError("Revoked Skill was mounted")
        assert platform.execute.await_count == count
        access.side_effect = None
        platform.execute.return_value = {"ok": True, "exit_code": 3, "artifacts": []}
        result = await shell.execute_shell(config, {"command": "exit 3"}, context)
        assert result.ok and result.data["exit_code"] == 3
        platform.execute.return_value = {
            "ok": True,
            "exit_code": 0,
            "artifacts": [None],
        }
        from app.ports.execution import ExecutionError

        try:
            await shell.execute_shell(config, {"command": "true"}, context)
        except ExecutionError:
            pass
        else:
            raise AssertionError("Malformed artifact manifest was accepted")
    with patch.object(
        shell, "execute_shell", AsyncMock(side_effect=ExecutionBusy("full"))
    ):
        try:
            await BuiltinToolAdapter(config).invoke(snapshot, {}, context)
        except ToolAdapterBusy:
            pass
        else:
            raise AssertionError("Busy capacity failed the Tool instead of requeueing")
    for error, expected in (
        (ExecutionOutcomeUnknown("reply lost after dispatch"), "uncertain"),
        (ExecutionNotStarted("staging failed"), "confirmed"),
    ):
        with patch.object(shell, "execute_shell", AsyncMock(side_effect=error)):
            result = await BuiltinToolAdapter(config).invoke(snapshot, {}, context)
        assert not result.ok and result.outcome == expected
    try:
        await shell.execute_shell(
            config, {"command": "true"}, SimpleNamespace(run_id=None)
        )
    except ValueError:
        pass
    else:
        raise AssertionError("Command ran without a Run")

    # Dependency restoration and Skill access revocation errors surface cleanly
    # as confirmed tool failures instead of uncaught exceptions.
    from fastapi import HTTPException

    from app.application.agent_skills import dependencies, scripts
    from app.infra.sandbox.client import WorkflowSandboxError
    from app.ports.execution import ExecutionScope, execution_scope

    installer = replace(snapshot, execution_spec={"builtin": "install_dependencies"})
    registry = replace(config, opensandbox_egress_domains=("registry.npmjs.org",))
    assert dependencies.package_install_enabled(registry)
    assert not dependencies.package_install_enabled(
        replace(config, opensandbox_egress_domains=("pypi.org",))
    )
    packages = {"manager": "node", "packages": ["is-number@7.0.0"]}
    installed = {"ok": True, "exit_code": 0, "stdout": "", "stderr": "",
                 "environment_hash": "a" * 64, "environment_lock": {"node": "7.0.0"}}
    executor = SimpleNamespace(execute=AsyncMock(return_value=installed))
    with patch.object(dependencies, "build_execution_platform", return_value=executor):
        adapter = BuiltinToolAdapter(registry)
        assert not (await adapter.invoke(installer, packages, context)).ok
        assert not (await adapter.invoke(installer, {**packages, "version_id": "x"}, approved)).ok
        executor.execute.assert_not_awaited()
        success = await adapter.invoke(installer, packages, approved)
        assert success.ok and success.data["environment_hash"] == "a" * 64
        plan = executor.execute.await_args.args[0]
        assert plan["files"] == {}
        assert plan["network_domains"] == ["registry.npmjs.org"]
        assert "--ignore-scripts" in plan["shell"]["command"]
        assert plan["skill_environment"] == dependencies.skill_environment_id("run:bash")

    with patch.object(
        shell,
        "execute_shell",
        AsyncMock(side_effect=WorkflowSandboxError("Pinned Skill dependency environment could not be reproduced.")),
    ):
        dep_fail = await BuiltinToolAdapter(config).invoke(snapshot, {}, context)
    assert not dep_fail.ok and dep_fail.outcome == "confirmed"
    assert dep_fail.error_code == "shell_failed"
    assert "could not be reproduced" in (dep_fail.error_message or "")

    for module, fn_name, builtin_name, code in (
        (shell, "execute_shell", "shell", "shell_failed"),
        (scripts, "execute_skill_script", "skill_script", "skill_script_failed"),
        (
            dependencies,
            "execute_skill_dependency_install",
            "skill_dependency_install",
            "skill_dependency_install_failed",
        ),
    ):
        with patch.object(
            module,
            fn_name,
            AsyncMock(
                side_effect=HTTPException(409, "Skill execution access is no longer valid.")
            ),
        ):
            revoked = await BuiltinToolAdapter(config).invoke(
                SimpleNamespace(execution_spec={"builtin": builtin_name}), {}, context
            )
        assert not revoked.ok and revoked.outcome == "confirmed", (builtin_name, revoked)
        assert revoked.error_code == code
        assert revoked.error_message == "Skill execution access is no longer valid."

    # Repeated dependency install plans deduplicate to latest order/hash.
    from app.domain.tools.catalog.service import build_skill_dependency_installer_tool

    installer_tool, _, _ = build_skill_dependency_installer_tool("workspace")
    invocations = [
        # list_tool_invocations returns newest-first
        SimpleNamespace(
            tool_id=installer_tool.id,
            status="succeeded",
            arguments={
                "version_id": "v1",
                "manager": "python",
                "packages": ["alpha==1.0.0"],
            },
            result_data={"environment_hash": "2" * 64},
        ),
        SimpleNamespace(
            tool_id=installer_tool.id,
            status="succeeded",
            arguments={
                "version_id": "v1",
                "manager": "python",
                "packages": ["beta==1.0.0"],
            },
            result_data={"environment_hash": "2" * 64},
        ),
        SimpleNamespace(
            tool_id=installer_tool.id,
            status="succeeded",
            arguments={
                "version_id": "v1",
                "manager": "python",
                "packages": ["alpha==1.0.0"],
            },
            result_data={"environment_hash": "1" * 64},
        ),
    ]
    with patch.object(
        scripts.tool_repository,
        "list_tool_invocations",
        AsyncMock(return_value=invocations),
    ):
        deduped = await scripts.installed_dependency_plans(
            SimpleNamespace(), "workspace", "run-1", "v1"
        )
    assert [(plan.packages, digest) for plan, digest in deduped] == [
        (("beta==1.0.0",), "2" * 64),
        (("alpha==1.0.0",), "2" * 64),
    ], deduped

    # ExecutionOutcomeUnknown during dependency replay converts to ExecutionNotStarted
    # and clears unconfirmed so bash/skill_script is not marked uncertain before start.
    exec_scope = ExecutionScope("workspace", "call-1", "run-1")
    exec_scope.attempt.unconfirmed = True
    token = execution_scope.set(exec_scope)
    try:
        failing_platform = SimpleNamespace(
            execute=AsyncMock(side_effect=ExecutionOutcomeUnknown("lost during pip")),
            close_session=AsyncMock(),
        )
        try:
            await scripts.restore_skill_dependencies(
                skill, deduped[:1], context, failing_platform
            )
        except ExecutionNotStarted as exc:
            assert "restoration failed before execution" in str(exc)
            assert exec_scope.attempt.unconfirmed is False
        else:
            raise AssertionError("Dependency replay unknown outcome was not downgraded")
    finally:
        execution_scope.reset(token)


async def check_html_export_for_chat_sources():
    content = b"<!doctype html><html><body>Preview</body></html>"
    response = {
        "ok": True,
        "exit_code": 0,
        "artifacts": [
            {
                "path": "/tmp/nexaflow-exports/page/0",
                "relative_path": "page.html",
                "filename": "page.html",
                "size_bytes": len(content),
                "sha256": hashlib.sha256(content).hexdigest(),
            }
        ],
    }
    link = SimpleNamespace(
        artifact_id="html-artifact",
        filename="page.html",
        relative_path="page.html",
        content_hash=hashlib.sha256(content).hexdigest(),
        previous_artifact_id=None,
        inspection={},
        format="html",
        download_url="/api/v1/artifacts/html-artifact",
        size_bytes=len(content),
        expires_at=utc_now(),
        media_type="text/html",
    )
    platform = SimpleNamespace(
        execute=AsyncMock(return_value=response),
        read_session_file=AsyncMock(return_value=content),
    )
    for source in ("console", "public"):
        run = AgentRun(
            workspace_id="workspace",
            execution_user_id="user",
            access_source=source,
            status="running_v2",
            execution_deadline_at=utc_now() + timedelta(seconds=900),
        )
        context = ToolInvocationContext(
            workspace_id="workspace",
            origin="agent",
            root_run_id=run.id,
            run_id=run.id,
            invocation_id="html-call",
            execution_user_id="user",
            access_source=source,
            deadline_at=utc_now() + timedelta(seconds=120),
            idempotency_key=f"html-{source}",
        )
        with (
            patch.object(shell, "get_session_factory", return_value=database),
            patch.object(
                shell.runs, "get_agent_run_by_id", AsyncMock(return_value=run)
            ),
            patch.object(shell, "build_execution_platform", return_value=platform),
            patch.object(shell, "conversation_imports", AsyncMock(return_value=[])),
            patch.object(
                shell, "create_generated_artifact", AsyncMock(return_value=link)
            ) as create,
        ):
            result = await BuiltinToolAdapter(settings()).invoke(
                SimpleNamespace(execution_spec={"builtin": "shell"}),
                {
                    "command": "printf '%s' '<html>Preview</html>' > /workspace/outputs/page.html"
                },
                context,
            )
        assert result.ok, (source, result.error_message)
        assert result.data["artifacts"][0]["filename"] == "page.html"
        assert result.data["artifacts"][0]["mime_type"] == "text/html"
        assert result.data["artifacts"][0]["download_url"] == link.download_url
        assert create.await_args.kwargs["content"] == content
        assert create.await_args.kwargs["run_id"] == run.id
        assert platform.execute.await_args.args[0]["skill_mounts"] == {}


def main():
    asyncio.run(check())
    asyncio.run(check_html_export_for_chat_sources())
    print("SHELL_UNIT_OK")


if __name__ == "__main__":
    main()
