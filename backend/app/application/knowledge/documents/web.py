"""Explicit web imports share the regular parse and version-switch workflow."""

import asyncio
import hashlib
from pathlib import PurePosixPath
from urllib.parse import unquote, urlsplit

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.knowledge.bases.permissions import require_knowledge_base_permission
from app.domain.knowledge.documents.service import (
    folder_paths,
    knowledge_object_storage,
    prepare_knowledge_documents,
)
from app.domain.knowledge.tasks.orchestration import (
    parse_task_options,
    queue_knowledge_task,
)
from app.entities.defaults import new_id
from app.entities.identity.user import User
from app.entities.knowledge import TASK_PARSE, KnowledgeAttachment, KnowledgeBase
from app.infra.config.settings import Settings
from app.infra.db.repositories.knowledge import documents as files
from app.infra.db.repositories.knowledge import repository as repo
from app.ports.knowledge_web import fetch_public_page
from app.schemas.knowledge.contracts import (
    KnowledgeDocumentCreateRequest,
    KnowledgeWebSyncRequest,
    KnowledgeWebSyncResponse,
)


def _filename(host: str, url: str) -> str:
    slug = unquote(PurePosixPath(urlsplit(url).path).name)
    label = "".join(c for c in slug if c.isalnum() or c in "._-")[:40]
    return (
        "-".join(
            filter(
                None, (host[:60], label, hashlib.sha256(url.encode()).hexdigest()[:12])
            )
        )
        + ".md"
    )


async def sync_web_page(
    db: AsyncSession,
    base: KnowledgeBase,
    actor: User,
    settings: Settings,
    payload: KnowledgeWebSyncRequest,
) -> tuple[KnowledgeWebSyncResponse, str | None]:
    await require_knowledge_base_permission(db, base, actor, {"edit"})
    folder_paths(payload.folder)
    await db.rollback()
    try:
        host, text = await fetch_public_page(payload.url)
    except ValueError as exc:
        raise HTTPException(422, "Cannot read public knowledge page.") from exc

    locked = await repo.lock_knowledge_base(db, base)
    if not locked or locked.workspace_id != base.workspace_id:
        raise HTTPException(404, "Knowledge base not found.")
    await require_knowledge_base_permission(db, locked, actor, {"edit"})
    content = text.encode()
    digest = hashlib.sha256(content).hexdigest()
    existing = await files.source_documents(db, locked, payload.url, payload.folder)
    for item in existing:
        if item.meta.get("replaces_document_id") and item.status not in {
            "index_failed",
            "parse_failed",
        }:
            raise HTTPException(409, "Knowledge task is already running.")
    target = next((item for item in existing if item.is_active), None)
    if (
        target
        and target.meta.get("content_hash") == digest
        and target.status == "indexed"
    ):
        return KnowledgeWebSyncResponse(document_id=target.id, changed=False), None
    name = target.filename if target else _filename(host, payload.url)
    if not target and await files.document_name_exists(
        db, locked, name, payload.folder
    ):
        raise HTTPException(409, "Target document already exists.")
    key = new_id()
    path = f"{locked.workspace_id}/{locked.id}/attachments/{key}/{name}"
    await repo.create_knowledge_attachment(
        db,
        KnowledgeAttachment(
            id=key,
            workspace_id=locked.workspace_id,
            knowledge_base_id=locked.id,
            filename=name,
            content_type="text/markdown",
            size_bytes=len(content),
            content_hash=digest,
            object_key=path,
            status="available",
            created_by_user_id=actor.id,
        ),
    )
    request = KnowledgeDocumentCreateRequest(
        attachment_ids=[key],
        quick_import=True,
        staged=False,
        folders={key: payload.folder},
        replacements={key: target.id} if target else {},
    )
    (document,) = await prepare_knowledge_documents(db, locked, request, actor)
    document.meta = {**document.meta, "source_url": payload.url}
    await repo.save_knowledge_document(db, document)
    task = await queue_knowledge_task(
        db, locked, document, TASK_PARSE, actor, parse_task_options()
    )
    storage = knowledge_object_storage(settings)
    await asyncio.to_thread(storage.put_bytes, path, content)
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        await asyncio.to_thread(storage.delete, path)
        raise
    return KnowledgeWebSyncResponse(document_id=document.id, changed=True), task.id
