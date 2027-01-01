"""Ledger-backed bash results and streamed, idempotent generated artifacts."""

import asyncio
import hashlib
from datetime import UTC

from app.application.agent_skills.execution import require_pinned_skill_access
from app.application.agent_skills.packages import inspect_import
from app.application.agent_skills.scripts import (
    installed_dependency_plans,
    restore_skill_dependencies,
)
from app.application.artifacts.service import create_generated_artifact
from app.application.artifacts.workspace import conversation_imports
from app.application.projects.runtime import project_imports, save_project_files
from app.domain.agent_skills.contracts import agent_skill_snapshot_from_payload
from app.domain.agent_skills.paths import skill_mount_name
from app.domain.agents.approval import can_use_allowed_network
from app.domain.agents.models import AGENT_RUN_RUNNING_STATUSES
from app.domain.artifacts.services import artifact_format_from_filename
from app.domain.tools.results import prepare_shell_result
from app.entities.defaults import to_app_timezone, utc_now
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.session import get_session_factory
from app.infra.execution.network import command_domains
from app.ports.execution import (
    ExecutionError,
    ExecutionNotStarted,
    build_execution_platform,
)
from app.ports.tools import ToolRuntimeResult


def _is_skill_package(filename: str, content: bytes) -> bool:
    try:
        inspect_import(filename, content)
    except Exception:
        # Recognition is optional. Malformed ZIP or YAML must not interrupt
        # delivery of an otherwise valid generated file.
        return False
    return True


async def execute_shell(settings, arguments, context, *, network=False):
    if not settings.execution_enabled:
        raise ExecutionNotStarted(
            "OpenSandbox is not configured; local execution is disabled."
        )
    if not context.run_id or context.origin not in {"agent", "workflow"}:
        raise ValueError("Command execution requires an authorized Agent Run.")
    grant = {}
    if network:
        if (
            context.origin != "agent"
            or not isinstance(context.approval_required, bool)
            or context.access_source not in {"console", "public"}
        ):
            raise ValueError("Network commands require interactive approval.")
        grant = {
            "approved_network_command": True,
            "network_domains": command_domains(settings, arguments.get("domains")),
        }
    mounts = {}
    dependencies = []
    async with get_session_factory()() as db:
        run = await runs.get_agent_run_by_id(db, context.run_id)
        if (
            not run
            or run.workspace_id != context.workspace_id
            or run.execution_user_id != context.execution_user_id
            or run.access_source != context.access_source
            or run.status not in AGENT_RUN_RUNNING_STATUSES
        ):
            raise ValueError("Command execution requires an active authorized Run.")
        if network and context.approval_required is False:
            if not can_use_allowed_network(run):
                raise ValueError("Network commands require interactive approval.")
            grant["automatic_network_approval"] = True
        if any(
            item.get("execution_spec", {}).get("builtin") == "install_dependencies"
            for item in getattr(run, "tool_snapshots", ())
        ):
            command_installs = await installed_dependency_plans(
                db, context.workspace_id, context.run_id, None
            )
            if command_installs:
                dependencies.append((None, command_installs))
        for payload in run.skill_snapshots:
            if context.origin == "workflow" and payload.get(
                "version_id"
            ) not in context.resource_snapshot.get("skill_version_ids", []):
                continue
            skill = agent_skill_snapshot_from_payload(payload)
            await require_pinned_skill_access(db, context.workspace_id, skill)
            mounts[skill_mount_name(skill.name, skill.version_id)] = (
                skill.definition.get("files", {})
            )
            dependencies.append(
                (
                    skill,
                    await installed_dependency_plans(
                        db, context.workspace_id, context.run_id, skill.version_id
                    ),
                )
            )
    seconds = arguments.get("timeout_seconds", 60)
    if type(seconds) is not int or not 1 <= seconds <= 300:
        raise ValueError("Command timeout must be between 1 and 300 seconds.")
    deadline = (
        context.deadline_at.replace(tzinfo=UTC)
        if context.deadline_at.tzinfo is None
        else context.deadline_at
    )
    seconds = min(seconds, int((deadline - utc_now()).total_seconds()) - 5)
    if seconds < 1:
        raise ValueError("Command deadline expired.")
    platform = build_execution_platform(settings)
    reset = False
    for skill, installed in dependencies:
        reset = (
            await restore_skill_dependencies(skill, installed, context, platform)
            or reset
        )
    project = bool(run.application_snapshot.get("project"))
    imports = await conversation_imports(run)
    if project:
        imports.extend(await project_imports(run))
    response = await platform.execute(
        {
            "execution_session": "agent_run",
            **grant,
            "command": {"command": arguments["command"], "timeout_seconds": seconds, **({"project": True} if project else {})},
            "skill_mounts": mounts,
        },
        timeout_seconds=seconds + 10,
        max_output_bytes=256 * 1024,
        imports=imports,
    )
    if response.get("ok") is not True or type(response.get("exit_code")) is not int:
        raise ExecutionError(
            str(response.get("error") or "Command sandbox failed.")[:1000]
        )
    artifacts = []
    manifest = response.get("artifacts", [])
    if not isinstance(manifest, list) or len(manifest) > 8:
        raise ExecutionError("Invalid command artifact manifest.")
    warnings = list(response.get("warnings", []))[:16]
    for item in manifest:
        if (
            not isinstance(item, dict)
            or any(
                not isinstance(item.get(key), str)
                for key in ("path", "relative_path", "filename", "sha256")
            )
            or type(item.get("size_bytes")) is not int
            or not 0 < item["size_bytes"] <= 5 * 1024 * 1024
        ):
            raise ExecutionError("Invalid command artifact manifest.")
        content = await platform.read_session_file(
            context.workspace_id, context.run_id, item["path"], 5 * 1024 * 1024
        )
        if len(content) != item.get("size_bytes") or hashlib.sha256(
            content
        ).hexdigest() != item.get("sha256"):
            raise ExecutionError("Command artifact content changed.")
        try:
            filename = item["filename"]
            artifact_format = artifact_format_from_filename(filename)
            key = hashlib.sha256(
                f"{context.idempotency_key}:{item['relative_path']}".encode()
            ).hexdigest()
            async with get_session_factory()() as db:
                link = await create_generated_artifact(
                    db,
                    settings,
                    workspace_id=context.workspace_id,
                    run_id=context.run_id,
                    idempotency_key=key,
                    artifact_format=artifact_format,
                    filename=filename,
                    relative_path=item["relative_path"],
                    content=content,
                    invocation_id=context.invocation_id,
                    inspection=item.get("inspection"),
                )
                await db.commit()
        except ValueError as exc:
            warnings.append(f"Output omitted: {item['relative_path']}: ValueError: {str(exc)[:200]}")
            continue
        artifacts.append(
            {
                "artifact_id": link.artifact_id,
                "filename": link.filename,
                "relative_path": link.relative_path,
                "content_hash": link.content_hash,
                "previous_artifact_id": link.previous_artifact_id,
                "inspection": link.inspection,
                "format": link.format,
                "download_url": link.download_url,
                "size_bytes": link.size_bytes,
                "expires_at": to_app_timezone(link.expires_at).isoformat(),
                "mime_type": link.media_type,
            }
        )
        if (
            context.origin == "agent"
            and context.access_source in {"console", "public"}
            and (filename.lower() == "skill.md" or filename.lower().endswith(".zip"))
            and link.content_hash == item["sha256"]
            and await asyncio.to_thread(_is_skill_package, filename, content)
        ):
            artifacts[-1]["skill_package"] = True
    data = {
        key: response.get(key)
        for key in (
            "stdout",
            "stderr",
            "exit_code",
            "timed_out",
            "truncated",
            "workspace_reset",
        )
    }
    if reset:
        data["workspace_reset"] = True
    if project:
        locks = {skill.version_id if skill else "run:bash": [{"manager": plan.manager, "packages": list(plan.packages), "environment_hash": digest} for plan, digest in installed] for skill, installed in dependencies if installed}
        data.update(await save_project_files(settings, run, context, platform, response, locks))
    data.update(artifacts=artifacts, warnings=warnings[:16])
    data, full_result = prepare_shell_result(data, context.idempotency_key)
    return ToolRuntimeResult(
        ok=True,
        data=data,
        full_result=full_result,
        summary=f"Command exited with status {response['exit_code']}.",
        error_code=None,
        error_message=None,
        outcome="confirmed",
        usage={"exit_code": response["exit_code"]},
    )
