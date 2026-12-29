"""Immutable, Agent-scoped thumbnails. Only the opaque ID travels in snapshots."""

import asyncio
from base64 import b64encode
from datetime import UTC, datetime, timedelta
from io import BytesIO
from typing import Any

from fastapi import HTTPException
from PIL import Image, ImageOps
from sqlalchemy.ext.asyncio import AsyncSession

from app.entities.agents import Agent
from app.entities.defaults import new_id, utc_now
from app.entities.workflows import WorkflowUploadStorageCleanup
from app.infra.config.settings import Settings
from app.infra.db.repositories.agents import repository as agents
from app.infra.db.repositories.workflows import repository as uploads
from app.infra.storage.object_storage import (
    ObjectStorage,
    ObjectStorageError,
    create_object_storage,
)

MAX_AVATAR_BYTES = 2 * 1024 * 1024


def _path(workspace_id: str, agent_id: str, key: str) -> str:
    return f"agent-avatars/{workspace_id}/{agent_id}/{key}.webp"


def _storage(settings: Settings) -> ObjectStorage:
    if settings.knowledge_storage_dir is None:
        raise ObjectStorageError("Missing object storage directory.")
    return create_object_storage(settings.knowledge_storage_dir, settings=settings)


def _thumbnail(content: bytes) -> bytes:
    try:
        with Image.open(BytesIO(content), formats=["JPEG", "PNG", "WEBP"]) as image:
            if image.width * image.height > 16_000_000 or getattr(
                image, "is_animated", False
            ):
                raise ValueError
            image.load()
            square = ImageOps.fit(
                ImageOps.exif_transpose(image).convert("RGBA"),
                (160, 160),
                Image.Resampling.LANCZOS,
            )
            square.info.clear()
            output = BytesIO()
            square.save(output, "WEBP", quality=88)
            return output.getvalue()
    except (
        Image.DecompressionBombError,
        OSError,
        ValueError,
        SyntaxError,
        OverflowError,
    ) as exc:
        raise HTTPException(422, "Invalid Agent avatar.") from exc


def _data_url(data: bytes) -> str:
    return "data:image/webp;base64," + b64encode(data).decode("ascii")


async def stage_avatar(
    db: AsyncSession, agent: Agent, user_id: str, settings: Settings, content: bytes
) -> tuple[str, str]:
    if len(content) > MAX_AVATAR_BYTES:
        raise HTTPException(413, "Agent avatar is too large.")
    data = await asyncio.to_thread(_thumbnail, content)
    key = new_id()
    path = _path(agent.workspace_id, agent.id, key)
    # Abandoned edits expire through the same durable sweep as other uploads.
    await uploads.create_upload_cleanup(
        db,
        WorkflowUploadStorageCleanup(
            id=key,
            workspace_id=agent.workspace_id,
            uploaded_by_user_id=user_id,
            object_key=path,
            size_bytes=len(data),
            next_attempt_at=utc_now() + timedelta(hours=24),
        ),
    )
    await db.commit()
    try:
        await asyncio.to_thread(lambda: _storage(settings).put_bytes(path, data))
    except (OSError, ObjectStorageError) as exc:
        raise HTTPException(503, "Agent avatar storage unavailable.") from exc
    return key, _data_url(data)


async def avatar_data(
    agent: Agent, config: dict[str, Any], settings: Settings
) -> str | None:
    key = config.get("appearance", {}).get("avatar_key")
    if not key:
        return None
    try:
        path = _path(agent.workspace_id, agent.id, key)
        data = await asyncio.to_thread(
            lambda: _storage(settings).read_bytes(path, 256 * 1024)
        )
    except (OSError, ObjectStorageError):
        # A missing thumbnail must never make a published chat unavailable.
        return None
    return _data_url(data)


def _expired(deadline: datetime) -> bool:
    # SQLite returns naive UTC timestamps. An aware timestamp already represents an instant.
    if deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=UTC)
    return deadline <= utc_now()


async def change_avatar(
    db: AsyncSession, agent: Agent, user_id: str, config: dict[str, Any]
) -> None:
    """Called with the Agent locked, in the draft save transaction."""
    old = agent.interaction_config.get("appearance", {}).get("avatar_key")
    new = config.get("appearance", {}).get("avatar_key")
    if old == new:
        return
    if new:
        pending = await uploads.lock_upload_cleanup(db, new)
        if (
            pending is None
            or pending.uploaded_by_user_id != user_id
            or pending.object_key != _path(agent.workspace_id, agent.id, new)
            or _expired(pending.next_attempt_at)
        ):
            raise HTTPException(422, "Agent avatar upload expired.")
        await uploads.delete_upload_cleanup(db, new)
    if old:
        pinned = await agents.agent_avatar_refs(
            db, agent.workspace_id, agent.id, published_only=True
        )
        if (agent.created_by_user_id, agent.id, old) not in pinned:
            await _retire(
                db, agent.workspace_id, agent.created_by_user_id, agent.id, old
            )


async def _retire(
    db: AsyncSession, workspace_id: str, owner: str, agent_id: str, key: str
) -> None:
    await uploads.create_upload_cleanup(
        db,
        WorkflowUploadStorageCleanup(
            workspace_id=workspace_id,
            uploaded_by_user_id=owner,
            object_key=_path(workspace_id, agent_id, key),
        ),
    )


async def retire_agent_avatars(
    db: AsyncSession, workspace_id: str, agent_id: str | None = None
) -> None:
    for owner, application, key in await agents.agent_avatar_refs(
        db, workspace_id, agent_id
    ):
        await _retire(db, workspace_id, owner, application, key)
