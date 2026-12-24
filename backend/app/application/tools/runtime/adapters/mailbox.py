"""Owner-only mailbox dispatch, with files scoped to the active conversation."""

import hashlib
import mimetypes
from pathlib import PurePosixPath

from app.application.artifacts.service import create_generated_artifact
from app.application.tools.runtime.ownership import require_ownership
from app.domain.agents.access.permissions import private_run_allowed
from app.domain.agents.models import AGENT_RUN_RUNNING_STATUSES
from app.domain.artifacts.services import (
    MAX_ARTIFACT_BYTES,
    artifact_format_from_filename,
)
from app.domain.tools.integrations.mailbox import allowed
from app.domain.tools.integrations.mailbox_catalog import MAILBOX_REVISION
from app.entities.defaults import to_app_timezone
from app.infra.db.repositories.agents import repository as runs
from app.infra.db.repositories.artifacts import repository as artifacts
from app.infra.db.session import get_session_factory
from app.ports import integrations
from app.ports.integrations import IntegrationProviderError


async def _attachments(db, run, references):
    # Never accept a local path, URL, or bytes supplied by a tool caller.
    ids = [item["artifact_id"] for item in references]
    files = {
        item_id: (PurePosixPath(path).name, size)
        for item_id, path, size in await artifacts.list_conversation_files(db, run)
    }
    if (
        any(
            files.get(item["artifact_id"]) != (item["filename"], item["size_bytes"])
            for item in references
        )
        or sum(files[item][1] for item in ids) > MAX_ARTIFACT_BYTES
    ):
        raise IntegrationProviderError(
            "Mailbox attachment is unavailable or too large."
        )
    contents = await artifacts.conversation_file_contents(db, run, ids)
    result = []
    for item in ids:
        filename, size = files[item]
        if not size or len(contents.get(item, b"")) != size:
            raise IntegrationProviderError(
                "Mailbox attachment is unavailable or too large."
            )
        result.append(
            {
                "filename": filename,
                "content": contents[item],
                "content_type": mimetypes.guess_type(filename)[0]
                or "application/octet-stream",
            }
        )
    return result


async def _save_attachment(settings, context, payload):
    try:
        filename = payload["filename"]
        file_format = artifact_format_from_filename(filename)
        key = hashlib.sha256(f"mailbox:{context.idempotency_key}".encode()).hexdigest()
        async with get_session_factory()() as db:
            await require_ownership(db, context)
            link = await create_generated_artifact(
                db,
                settings,
                workspace_id=context.workspace_id,
                run_id=context.run_id,
                idempotency_key=key,
                artifact_format=file_format,
                filename=filename,
                relative_path=f"mailbox/{key[:16]}/{filename}",
                content=payload["content"],
                invocation_id=context.invocation_id,
            )
            await db.commit()
    except ValueError:
        raise IntegrationProviderError(
            "Mailbox attachment is invalid or too large."
        ) from None
    return {
        "artifacts": [
            {
                "artifact_id": link.artifact_id,
                "filename": link.filename,
                "relative_path": link.relative_path,
                "content_hash": link.content_hash,
                "format": link.format,
                "mime_type": link.media_type,
                "download_url": link.download_url,
                "size_bytes": link.size_bytes,
                "expires_at": to_app_timezone(link.expires_at).isoformat(),
            }
        ]
    }


async def invoke_mailbox(
    settings, snapshot, arguments, context, account, check_connection
):
    spec = snapshot.execution_spec
    if (
        spec.get("mailbox_revision") != MAILBOX_REVISION
        or context.origin != "agent"
        or context.access_source not in {"console", "automation", "public"}
        or not context.run_id
        or snapshot.bound_by_user_id != context.execution_user_id
        or (
            snapshot.effect == "external_write"
            and context.approval_required is not True
        )
    ):
        raise IntegrationProviderError("Mailbox access requires the account owner.")
    args = dict(arguments)
    attachments = args.pop("attachments", [])
    async with get_session_factory()() as db:
        run = await runs.get_agent_run_by_id(db, context.run_id)
        if (
            not run
            or run.workspace_id != context.workspace_id
            or run.access_source != context.access_source
            or run.status not in AGENT_RUN_RUNNING_STATUSES
            or run.parent_run_id
            or run.depth
            or run.execution_user_id != context.execution_user_id
            or run.consumer_id != run.execution_user_id
        ):
            raise IntegrationProviderError("Mailbox access requires the account owner.")
        if (
            run.access_source == "public"
            or run.application_snapshot.get("resources", {}).get("publication_scope") == "private"
        ):
            if not await private_run_allowed(db, run):
                raise IntegrationProviderError("Mailbox access requires the account owner.")
        elif run.requested_by_user_id != run.execution_user_id:
            raise IntegrationProviderError("Mailbox access requires the account owner.")
        if not await allowed(db, account):
            raise IntegrationProviderError("Mailbox server is not allowed.")
        if attachments:
            args["attachments"] = await _attachments(db, run, attachments)
    await check_connection()
    result = await integrations.call_mailbox(account, spec["operation"], args)
    if spec["operation"] == "download_attachment":
        await check_connection()
        return await _save_attachment(settings, context, result)
    return result
