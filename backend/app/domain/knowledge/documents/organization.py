"""Folder paths are labels, never object storage paths."""

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.audit.services import record_audit_log
from app.domain.knowledge.bases.permissions import require_knowledge_base_permission
from app.domain.knowledge.documents.service import ensure_folders
from app.domain.knowledge.tasks.orchestration import get_conflicting_open_task
from app.entities.identity.user import User
from app.entities.knowledge import TASK_INDEX, KnowledgeBase, KnowledgeDocument
from app.entities.knowledge.models import DOCUMENT_TRASHED_STATUS
from app.infra.db.repositories.knowledge import documents as files
from app.infra.db.repositories.knowledge import repository as repo
from app.schemas.knowledge.contracts import DocumentOrganizationRequest


async def activate_version(
    db: AsyncSession, base: KnowledgeBase, document: KnowledgeDocument
) -> None:
    group = document.meta.get("version_group")
    if not group:
        return
    if (
        document.status != "indexed"
        or document.meta.get("indexed_model_id", base.embedding_model_id)
        != base.embedding_model_id
    ):
        raise HTTPException(409, "Knowledge embedding models differ.")
    for other in await files.active_versions(db, base, group):
        if other.id != document.id:
            if await get_conflicting_open_task(db, base, TASK_INDEX, other.id):
                raise HTTPException(409, "Knowledge task is already running.")
            other.is_active = False
            await repo.save_knowledge_document(db, other)


async def organize_documents(
    db: AsyncSession,
    base: KnowledgeBase,
    actor: User,
    request: DocumentOrganizationRequest,
) -> None:
    locked = await repo.lock_knowledge_base(db, base)
    if not locked or locked.workspace_id != base.workspace_id:
        raise HTTPException(404, "Knowledge base not found.")
    await require_knowledge_base_permission(db, locked, actor, {"edit"})
    action, folder = request.action, request.folder
    if action == "create_folder" and folder:
        await ensure_folders(db, locked, {folder})
    elif action == "remove_folder" and folder:
        if any(path.startswith(folder + "/") for path in locked.document_folders) or (
            await files.folder_has_documents(db, locked, folder)
        ):
            raise HTTPException(409, "Folder is not empty.")
        locked.document_folders = [
            path for path in locked.document_folders if path != folder
        ]
        await repo.save_knowledge_base(db, locked)
    elif action in {"move", "trash", "restore", "rollback"} and request.document_ids:
        if action == "move" and folder and folder not in locked.document_folders:
            raise HTTPException(404, "Folder not found.")
        if action == "rollback" and len(request.document_ids) != 1:
            raise HTTPException(422, "Invalid document selection.")
        for document_id in dict.fromkeys(request.document_ids):
            document = await repo.get_knowledge_document_by_id(db, document_id)
            if (
                not document
                or document.knowledge_base_id != locked.id
                or document.workspace_id != locked.workspace_id
                or document.meta.get("staged")
                or document.status == "deleted"
                or (document.status == DOCUMENT_TRASHED_STATUS) != (action == "restore")
            ):
                raise HTTPException(404, "Knowledge document not found.")
            if await get_conflicting_open_task(db, locked, TASK_INDEX, document_id):
                raise HTTPException(409, "Knowledge task is already running.")
            meta = dict(document.meta)
            if action == "trash":
                meta["trash_status"] = document.status
                meta["trash_active"] = document.is_active
                document.status = DOCUMENT_TRASHED_STATUS
                document.is_active = False
            elif action == "restore":
                document.status = meta.pop("trash_status")
                document.is_active = meta.pop(
                    "trash_active"
                ) and not await files.document_name_exists(
                    db,
                    locked,
                    document.filename,
                    meta.get("folder", ""),
                    active_only=True,
                )
                if document.is_active and meta.get("version_group"):
                    document.is_active = not await files.active_versions(
                        db, locked, meta["version_group"]
                    )
                await ensure_folders(db, locked, {meta.get("folder", "")})
            elif action == "move":
                if meta.get("folder", "") == folder:
                    continue
                if await files.document_name_exists(
                    db, locked, document.filename, folder
                ):
                    raise HTTPException(409, "Target document already exists.")
                meta["folder"] = folder
            else:
                if not meta.get("version_group") or meta.get("replaces_document_id"):
                    raise HTTPException(409, "Replacement target is unavailable.")
                await activate_version(db, locked, document)
                document.is_active = True
            document.meta = meta
            await repo.save_knowledge_document(db, document)
    else:
        raise HTTPException(422, "Invalid document selection.")
    record_audit_log(
        db,
        actor,
        f"knowledge_document.{action}",
        "knowledge_base",
        locked.id,
        locked.name,
        request.model_dump(),
        workspace_id=locked.workspace_id,
    )
    await db.commit()
