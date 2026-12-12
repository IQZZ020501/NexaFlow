"""Bounded, per-guest staging for immutable packages and saved files."""

import asyncio
import base64
import hashlib
import json
import re
from pathlib import PurePosixPath

from opensandbox.models import WriteEntry

from app.ports.execution import (
    ExecutionBusy,
    ExecutionError,
    ExecutionNotStarted,
    WorkspaceImport,
)

MAX_BATCH_BYTES = 5 * 1024 * 1024
MAX_BATCH_FILES = 64


class WorkspaceImportRejected(ExecutionNotStarted):
    """A confirmed import rejection leaves earlier guest edits usable."""


def _project_prefix(project_id, role):
    if (
        not isinstance(project_id, str)
        or not 1 <= len(project_id) <= 36
        or role not in ("source", "work")
    ):
        raise WorkspaceImportRejected("Invalid project file restoration.")
    return f"project:{project_id}:{role}:"


def prepare_restore(request, staged):
    """Also handle individual restore requests from existing callers."""
    project = request.get("restore_project_files")
    files = request.get("restore_files")
    if project is None and files is None:
        return request, set()
    if project is not None:
        if files is not None or not isinstance(project, dict):
            raise WorkspaceImportRejected("Invalid project file restoration.")
        prefix = _project_prefix(project.get("project_id"), project.get("role"))
        files = project.get("files")
    else:
        prefix = "workspace:"
    if not isinstance(files, dict) or not all(
        isinstance(path, str) and isinstance(data, str) for path, data in files.items()
    ):
        raise WorkspaceImportRejected("Invalid workspace files.")
    pending = {
        path: data for path, data in files.items() if prefix + path not in staged
    }
    if not pending:
        return None, set()
    keys = {prefix + path for path in pending}
    if project is not None:
        return {**request, "restore_project_files": {**project, "files": pending}}, keys
    return {**request, "restore_files": pending}, keys


def _batches(plan: WorkspaceImport, staged):
    prefix = (
        "workspace:"
        if plan.project_id is None and plan.role is None
        else _project_prefix(plan.project_id, plan.role)
    )
    batch = []
    total = 0
    for identity, path, size in plan.files:
        if not 0 <= size <= MAX_BATCH_BYTES or (not plan.role and not size):
            raise WorkspaceImportRejected("Invalid workspace file size.")
        if prefix + path in staged:
            continue
        if len(batch) == MAX_BATCH_FILES or total + size > MAX_BATCH_BYTES:
            yield batch
            batch, total = [], 0
        batch.append((identity, path, size))
        total += size
    if batch:
        yield batch


def _encode(batch, blobs):
    files = {}
    for identity, path, size in batch:
        content = blobs.get(identity)
        if content is None or len(content) != size:
            raise WorkspaceImportRejected("Workspace file is missing or changed.")
        files[path] = base64.b64encode(content).decode("ascii")
    return files


async def import_workspace(imports, record, send):
    """Run under the same guest lease as the command, including after a rebuild."""
    staged = set(record.staged_packages)
    for plan in imports:
        for batch in _batches(plan, staged):
            try:
                blobs = await plan.load([item[0] for item in batch])
            except ExecutionBusy:
                raise
            except Exception as exc:
                raise WorkspaceImportRejected(
                    "Workspace files could not be loaded."
                ) from exc
            files = await asyncio.to_thread(_encode, batch, blobs)
            if plan.role:
                request = {
                    "restore_project_files": {
                        "project_id": plan.project_id,
                        "role": plan.role,
                        "files": files,
                    }
                }
            else:
                request = {"restore_files": files}
            try:
                response = await send(request)
            except ExecutionError as exc:
                if isinstance(exc, ExecutionNotStarted):
                    raise
                raise ExecutionNotStarted(
                    "File restoration failed before command execution."
                ) from exc
            if response.get("ok") is not True:
                detail = str(response.get("error") or "").strip()[:300]
                raise WorkspaceImportRejected(
                    f"Workspace file could not be restored: {detail}"
                )


def _package_root(request) -> str:
    environment = request.get("skill_environment")
    if environment is not None and (
        not isinstance(environment, str)
        or re.fullmatch(r"[a-f0-9]{32}", environment) is None
    ):
        raise ExecutionNotStarted("Invalid Skill environment.")
    return (
        f"/tmp/nexaflow-skill/{environment}"
        if environment is not None
        else "/tmp/nexaflow-skill"
    )


def _package_files(request) -> dict:
    files = request.get("files", {})
    if not isinstance(files, dict):
        raise ExecutionNotStarted("Invalid execution package.")
    for name in files:
        if (
            not isinstance(name, str)
            or PurePosixPath(name).is_absolute()
            or any(part in {"", ".", ".."} for part in name.split("/"))
            or "\\" in name
            or ":" in name
        ):
            raise ExecutionNotStarted("Invalid execution package path.")
    return files


def _package_key(package_root: str, files: dict) -> str:
    """Identity of a package: its root plus a digest of its content.

    Computed from the encoded payload so an already staged package can be
    recognized without decoding it again.
    """
    digest = hashlib.sha256(
        json.dumps(files, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return f"{package_root}:{digest}"


def _package_entries(package_root: str, files: dict) -> list[WriteEntry]:
    entries = []
    for name, encoded in files.items():
        try:
            data = base64.b64decode(encoded, validate=True)
        except (TypeError, ValueError) as exc:
            raise ExecutionNotStarted("Invalid execution package content.") from exc
        entries.append(
            WriteEntry(
                path=f"{package_root}/{name}",
                data=data,
                mode=444,
                owner="root",
                group="root",
            )
        )
    return entries


def prepare_package(request, staged):
    package_root = _package_root(request)
    files = _package_files(request)
    package_key = _package_key(package_root, files)
    entries = []
    package_pending = False
    if staged is None or package_key not in staged:
        # Decode only what still has to be written. A reused session
        # already holds these bytes in the guest.
        entries = _package_entries(package_root, files)
        package_pending = bool(entries)
    mounted = request.get("skill_mounts", {})
    if not isinstance(mounted, dict):
        raise ExecutionNotStarted("Invalid Skill mounts.")
    for name, mount_files in mounted.items():
        if not isinstance(name, str) or not re.fullmatch(
            r"[a-z0-9][a-z0-9-]{0,63}", name
        ):
            raise ExecutionNotStarted("Invalid Skill mount name.")
        mount_files = _package_files({"files": mount_files})
        mount_root = _package_root({})
        mount_key = f"/skills/{name}:{_package_key(mount_root, mount_files)}"
        if staged is not None and mount_key in staged:
            continue
        entries.extend(
            WriteEntry(
                path=entry.path.replace("/tmp/nexaflow-skill/", f"/skills/{name}/", 1),
                data=entry.data,
                mode=444,
                owner="root",
                group="root",
            )
            for entry in _package_entries(mount_root, mount_files)
        )
        if staged is not None:
            staged.add(mount_key)
    # Package contents are staged as root-owned files; job.py only needs
    # their names, so a reused session does not upload them again.
    job_request = {**request, "files": dict.fromkeys(files, "")} if files else request
    job_request = {
        key: value for key, value in job_request.items() if key != "skill_mounts"
    }
    return job_request, entries, package_key if package_pending else None
