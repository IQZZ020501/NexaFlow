"""Workspace-scoped image Tool operation, using the ordinary artifact store."""

import struct
from zlib import crc32

from sqlalchemy.ext.asyncio import AsyncSession

from app.application.artifacts.service import create_generated_artifact
from app.application.tools.runtime.ownership import require_ownership
from app.domain.artifacts.services import (
    MAX_ARTIFACT_BYTES,
    artifact_filename_from_label,
)
from app.domain.models.access import can_use_model
from app.domain.models.runtime import (
    build_model_runtime_snapshot,
    require_model_runtime_snapshot,
)
from app.entities.defaults import to_app_timezone
from app.entities.models import RegisteredModel
from app.infra.config.settings import Settings
from app.infra.db.repositories.models import registry as model_repository
from app.infra.db.repositories.tools import repository as tool_repository
from app.infra.db.session import get_session_factory
from app.ports.execution import execution_scope
from app.ports.llm import (
    MODEL_REQUEST_PARAMS_META_KEY,
    ModelProviderError,
    generate_image,
    resolve_image_options,
    validate_image_configuration,
)
from app.ports.tools import (
    ToolInvocationContext,
    ToolRuntimeResult,
)


def _validate_image_model(
    model: RegisteredModel, workspace_id: str, user_id: str | None = None
) -> None:
    if (
        getattr(model, "workspace_id", None) != workspace_id
        or getattr(model, "model_type", None) != "IMAGE"
        or getattr(model, "status", None) != "active"
        or not can_use_model(model, user_id)
    ):
        raise ValueError(
            "The queued image model is no longer active in this workspace."
        )
    validate_image_configuration(
        model.provider,
        model.model_name,
        (model.meta or {}).get(MODEL_REQUEST_PARAMS_META_KEY, {}),
        model.credential_config or {"api_base": model.api_base},
    )


async def build_image_model_resource_snapshot(
    db: AsyncSession,
    workspace_id: str,
    image_model_id: str | None = None,
    *,
    user_id: str | None = None,
) -> dict[str, object]:
    if image_model_id:
        model = await model_repository.get_registered_model_by_id(db, image_model_id)
        if model is None:
            raise ValueError("The selected image model is no longer available.")
    else:
        models = await model_repository.list_active_image_models(
            db, workspace_id, user_id=user_id
        )
        if not models:
            raise ValueError(
                "Configure an active image model in this workspace first."
            )
        if len(models) != 1:
            raise ValueError("Keep exactly one image model active in this workspace.")
        model = models[0]
    _validate_image_model(model, workspace_id, user_id)
    return {"image_model": build_model_runtime_snapshot(model)}


def _png_size(content: bytes) -> str:
    """Read the fixed IHDR only, without inflating a provider-controlled raster."""
    if (
        len(content) < 33
        or not content.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
        or crc32(content[12:29]) != int.from_bytes(content[29:33], "big")
    ):
        raise ModelProviderError("Image model returned invalid image data.")
    width, height = struct.unpack_from(">II", content, 16)
    if not (0 < width < 2**31 and 0 < height < 2**31):
        raise ModelProviderError("Image model returned invalid image data.")
    return f"{width}x{height}"


async def generate_image_artifact(
    settings: Settings,
    arguments: dict[str, str],
    context: ToolInvocationContext,
    *,
    include_dimensions: bool = True,
) -> ToolRuntimeResult:
    image_model_snapshot = context.resource_snapshot.get("image_model")
    if not isinstance(image_model_snapshot, dict):
        raise ValueError("Image model configuration was not frozen for this call.")
    model_id = image_model_snapshot.get("model_id")
    if not isinstance(model_id, str) or not model_id:
        raise ValueError("Image model configuration is invalid.")
    async with get_session_factory()() as db:
        model = await model_repository.get_registered_model_by_id(db, model_id)
    if model is None:
        raise ValueError("The queued image model is no longer available.")
    _validate_image_model(
        model,
        context.workspace_id,
        context.execution_user_id if context.access_source == "console" else None,
    )
    try:
        require_model_runtime_snapshot(model, image_model_snapshot)
    except ValueError as exc:
        raise ValueError(
            "Image model configuration changed after this call was queued."
        ) from exc
    prompt = arguments["prompt"].strip()
    if not prompt or len(prompt) > 4000:
        raise ValueError("Image prompt must contain 1–4000 characters.")
    options = resolve_image_options(
        model.model_name,
        arguments.get("size"),
        arguments.get("resolution"),
        arguments.get("quality", "auto"),
        provider=model.provider,
        prompt=prompt,
    )
    if context.worker_task_id:
        async with get_session_factory()() as db:
            invocation = await require_ownership(db, context)
            await tool_repository.mark_tool_invocation_dispatch(
                db, invocation, "dispatched"
            )
            await db.commit()
    scope = execution_scope.get()
    if scope is not None:
        scope.attempt.unconfirmed = True
    content = await generate_image(settings, model, prompt, options)
    if not content or len(content) > MAX_ARTIFACT_BYTES:
        raise ModelProviderError("Generated image exceeds the 5 MiB file limit.")
    actual_size = _png_size(content)
    dimensions = (
        {"requested_size": options.size, "actual_size": actual_size}
        if include_dimensions
        else {}
    )
    # Name the artifact after the user's request instead of a fixed placeholder,
    # so the download, the preview and the answer all describe the picture. The
    # model may name it explicitly from the user's own wording; an unusable name
    # falls back to the prompt, and the builder sanitizes and truncates both.
    requested_name = arguments.get("filename")
    candidates = (
        (requested_name.strip(), prompt)
        if isinstance(requested_name, str) and requested_name.strip()
        else (prompt,)
    )
    filename = "generated-image.png"
    for candidate in candidates:
        derived = artifact_filename_from_label(
            candidate, "png", max_chars=32, fallback=""
        )
        if derived:
            filename = derived
            break
    async with get_session_factory()() as db:
        invocation = (
            await require_ownership(db, context) if context.worker_task_id else None
        )
        link = await create_generated_artifact(
            db,
            settings,
            workspace_id=context.workspace_id,
            run_id=context.run_id,
            idempotency_key=context.idempotency_key,
            artifact_format="png",
            filename=filename,
            content=content,
            invocation_id=context.invocation_id,
        )
        if invocation is not None:
            await tool_repository.mark_tool_invocation_dispatch(
                db, invocation, "completed"
            )
        await db.commit()
    if scope is not None:
        scope.attempt.unconfirmed = False
    return ToolRuntimeResult(
        ok=True,
        data={
            "artifact_id": link.artifact_id,
            "format": link.format,
            "filename": link.filename,
            "mime_type": link.media_type,
            "download_url": link.download_url,
            "preview_url": f"{link.download_url}/preview",
            "expires_at": to_app_timezone(link.expires_at).isoformat(),
            "size_bytes": link.size_bytes,
            **dimensions,
        },
        summary="Image generated.",
        error_code=None,
        error_message=None,
        outcome="confirmed",
        usage={"size_bytes": link.size_bytes},
    )
