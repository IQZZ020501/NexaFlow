"""Pure unit tests for the tools feature (moved from the former tests/unit.py).

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.tools.unit
"""
import tests.support  # noqa: F401  (sets required env before app imports)

"""Pure unit tests for business services.

No database, no HTTP client, no network: repositories and capability ports
are mocked or monkeypatched so each unit is tested in isolation. Run from
``backend/`` with:

    uv run python -m tests.unit
"""

import asyncio
import base64
import json
from dataclasses import replace
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from zlib import crc32

from fastapi import HTTPException

from app.entities.identity.user import User
from app.entities.workspaces.resource_permissions import ResourcePermission
from app.ports.llm import resolve_image_options

PIXEL_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def expect_http_error(callback, status_code: int) -> None:
    try:
        callback()
    except HTTPException as exc:
        assert exc.status_code == status_code, exc.status_code
        return
    raise AssertionError("expected HTTPException")

def payload_with(**fields):
    return SimpleNamespace(model_dump=lambda: fields)

def test_builtin_tool_summary_accepts_system_owner() -> None:
    from app.schemas.tools.contracts import ToolSummaryResponse

    summary = ToolSummaryResponse.model_validate(
        {
            "id": "tool-current-time",
            "workspace_id": "workspace-1",
            "kind": "builtin",
            "function_name": "current_time",
            "display_name": "Current time",
            "description": "Returns the current time.",
            "current_version_id": "version-1",
            "status": "active",
            "availability": "available",
            "source": {
                "id": "source-builtin",
                "name": "Builtins",
                "kind": "builtin",
            },
            "created_by_user_id": None,
            "created_at": "2026-08-17T00:00:00+00:00",
            "updated_at": "2026-08-18T00:00:00+00:00",
            "permission": None,
            "can_view": True,
            "can_use": True,
            "can_manage": False,
        }
    )

    assert summary.created_by_user_id is None
    assert summary.updated_at > summary.created_at


def test_tool_summary_projects_effective_public_access_and_mcp_policy() -> None:
    from app.application.tools.management.service import _summary_response
    from app.domain.tools.access.permissions import ToolAccess
    from app.domain.tools.catalog.service import (
        ToolCatalogItem,
        build_image_generation_tool,
    )
    from app.entities.tools import ToolSource

    tool, version, policy = build_image_generation_tool("workspace-1")
    policy.allowed_access_sources = ["console"]
    summary = _summary_response(
        ToolCatalogItem(
            tool=tool,
            source=ToolSource(
                id=tool.source_id,
                workspace_id=tool.workspace_id,
                kind="builtin",
                name="Built-in",
            ),
            version=version,
            policy=policy,
            access=ToolAccess(can_view=True, can_use=True, can_manage=False),
            permission=None,
        )
    )

    assert summary.allowed_access_sources == ["console", "public", "automation"]
    assert summary.policy_mode is None


def test_image_generation_is_a_bounded_approval_backed_builtin() -> None:
    from app.domain.tools.catalog.service import build_image_generation_tool
    from app.domain.tools.runtime import build_tool_snapshot, validate_tool_arguments
    from app.entities.tools import ToolSource

    tool, version, policy = build_image_generation_tool("workspace-1")
    assert tool.function_name == "generate_image"
    assert version.execution_spec == {"builtin": "image_generation"}
    assert policy.approval == "each_call"
    assert policy.effect == "external_write"
    assert policy.workflow_callable is False
    snapshot = build_tool_snapshot(
        tool,
        ToolSource(id=tool.source_id, workspace_id=tool.workspace_id, kind="builtin"),
        version,
        policy,
        "user-1",
    )
    validate_tool_arguments(
        snapshot, {"prompt": "A watercolor mountain", "size": "square"}
    )
    validate_tool_arguments(
        snapshot,
        {"prompt": "A watercolor mountain", "size": "landscape", "resolution": "4K"},
    )
    for size in ("auto", "1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"):
        validate_tool_arguments(
            snapshot,
            {"prompt": "A mountain", "size": size, "resolution": "auto", "quality": "high"},
        )
    for arguments in (
        {"prompt": ""},
        {"prompt": "hello", "size": "gigantic"},
        {"prompt": "hello", "quality": "ultra"},
        {"prompt": "hello", "resolution": "8K"},
        {"prompt": "hello", "n": 2},
    ):
        try:
            validate_tool_arguments(snapshot, arguments)
        except ValueError:
            continue
        raise AssertionError("Invalid image arguments were accepted.")


def test_image_options_respect_provider_limits() -> None:
    model = "gpt-image-2.6-flare"
    for ratio in ("1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"):
        x, y = map(int, ratio.split(":"))
        previous = 0
        for tier in ("1K", "2K", "4K"):
            options = resolve_image_options(model, ratio, tier)
            w, h = map(int, options.size.split("x"))
            assert w * y == h * x
            assert w % 16 == h % 16 == 0 and max(w, h) <= 3840
            assert 655_360 <= w * h <= 8_294_400
            assert previous < w * h
            previous = w * h
    assert resolve_image_options(model).size == "1024x1024"
    assert resolve_image_options(model, "auto").size == "auto"
    assert resolve_image_options(model, resolution="auto").size == "auto"
    assert resolve_image_options(model, "auto", "2K").size == "2048x2048"
    assert resolve_image_options(model, "portrait", "auto").size == "1024x1536"
    assert resolve_image_options(model, "9:16", "4K").size == "2160x3840"
    assert resolve_image_options("gpt-image-1", "landscape").size == "1536x1024"
    assert resolve_image_options("dall-e-2", "auto").size == "1024x1024"
    assert resolve_image_options("dall-e-3", "portrait").size == "1024x1792"
    assert resolve_image_options("dall-e-3", "landscape", quality="high").quality == "hd"
    assert resolve_image_options("dall-e-3", quality="medium").quality == "standard"
    for name, size, tier, quality in (
        ("gpt-image-1.5", "landscape", "2K", "auto"),
        ("gpt-image-1-mini", "16:9", "1K", "low"),
        ("dall-e-3", "portrait", "4K", "auto"),
        ("dall-e-3", "square", "1K", "low"),
        ("dall-e-2", "portrait", "1K", "medium"),
        ("dall-e-2", "1:1", "1K", "high"),
        (model, "bad", "1K", "low"),
        (model, "auto", "8K", "low"),
        (model, "auto", "1K", "ultra"),
    ):
        try:
            resolve_image_options(name, size, tier, quality)
        except ValueError:
            continue
        raise AssertionError((name, size, tier, quality))


def test_image_dimensions_reject_invalid_png_headers() -> None:
    from app.application.tools.runtime.adapters.image_generation import _png_size
    from app.ports.llm import ModelProviderError

    zero_width = PIXEL_PNG[:16] + bytes(4) + PIXEL_PNG[20:29]
    zero_width += crc32(zero_width[12:]).to_bytes(4, "big") + PIXEL_PNG[33:]
    for invalid in (
        PIXEL_PNG[:24],
        PIXEL_PNG[:29] + bytes(4) + PIXEL_PNG[33:],
        zero_width,
    ):
        try:
            _png_size(invalid)
        except ModelProviderError:
            continue
        raise AssertionError("Invalid image dimensions were accepted.")


def test_image_tool_queue_freezes_its_model_configuration() -> None:
    from app.application.tools.runtime.adapters import image_generation
    from app.application.tools.runtime.service import queue_tool_invocation
    from app.domain.tools.catalog.service import build_image_generation_tool
    from app.domain.tools.runtime import build_tool_snapshot
    from app.entities.tools import ToolSource
    from app.infra.db.repositories.tools import repository as tool_repository
    from app.ports.tools import ToolInvocationContext

    tool, version, policy = build_image_generation_tool("workspace-1")
    snapshot = build_tool_snapshot(
        tool,
        ToolSource(id=tool.source_id, workspace_id=tool.workspace_id, kind="builtin"),
        version,
        policy,
        "user-1",
    )
    context = ToolInvocationContext(
        workspace_id="workspace-1",
        origin="agent",
        root_run_id="run-1",
        run_id="run-1",
        invocation_id="call-1",
        execution_user_id="user-1",
        access_source="console",
        deadline_at=datetime.now(UTC),
        idempotency_key="image-key",
    )
    preapproved_context = replace(
        context,
        invocation_id="call-2",
        idempotency_key="image-key-preapproved",
        approval_required=False,
    )
    db = SimpleNamespace()
    resource_snapshot = {
        "image_model": {
            "schema_version": 1,
            "model_id": "image-model-1",
            "fingerprint": "a" * 64,
        }
    }

    async def keep_candidate(_db, candidate):
        return candidate

    with (
        patch.object(
            image_generation,
            "build_image_model_resource_snapshot",
            new=AsyncMock(return_value=resource_snapshot),
        ) as freeze_model,
        patch.object(
            tool_repository,
            "create_or_get_tool_invocation",
            new=AsyncMock(side_effect=keep_candidate),
        ),
        patch.object(
            tool_repository,
            "refresh_tool_invocation_deadline",
            new=AsyncMock(return_value=None),
        ),
    ):
        invocation = asyncio.run(
            queue_tool_invocation(
                db,
                snapshot,
                {"prompt": "A mountain"},
                context,
            )
        )
        preapproved = asyncio.run(
            queue_tool_invocation(
                db,
                snapshot,
                {"prompt": "A mountain"},
                preapproved_context,
            )
        )

    assert freeze_model.await_count == 2
    assert invocation.policy_snapshot["resource_snapshot"] == resource_snapshot
    assert invocation.policy_snapshot["approval_required"] is True
    assert invocation.status == "awaiting_approval"
    assert preapproved.policy_snapshot["approval_required"] is False
    assert preapproved.status == "queued"


class _ImageResponseContext:
    status_code = 200

    def __init__(self, generate, arguments):
        self.generate = generate
        self.arguments = arguments

    async def __aenter__(self):
        self.result = await self.generate(**self.arguments)
        return self

    async def iter_bytes(self):
        yield json.dumps({"data": [vars(item) for item in self.result.data]}).encode()

    async def close(self):
        pass


def test_image_provider_decodes_only_embedded_png() -> None:
    from app.adapters.llm import image as image_adapter
    from app.ports.llm import ModelProviderError

    png = image_adapter.PNG_SIGNATURE + b"test-image"
    model = SimpleNamespace(provider="model_openai_provider", model_name="gpt-image-2.6-flare")
    settings = SimpleNamespace(model_request_timeout_seconds=60)
    generated = SimpleNamespace(
        data=[SimpleNamespace(b64_json=base64.b64encode(png).decode())]
    )
    images = SimpleNamespace(generate=AsyncMock(return_value=generated))
    images.with_streaming_response = SimpleNamespace(
        generate=lambda **arguments: _ImageResponseContext(images.generate, arguments)
    )

    class FakeClient:
        def __init__(self, **options):
            assert options == {
                "api_key": "test-key",
                "base_url": "https://api.openai.com/v1",
                "timeout": 300,
                "max_retries": 0,
            }
            self.images = images

        async def close(self):
            return None

    with (
        patch.object(
            image_adapter,
            "_registered_model_credentials",
            return_value={
                "api_key": "test-key",
                "api_base": "https://api.openai.com/v1",
            },
        ),
        patch.object(image_adapter, "AsyncOpenAI", FakeClient),
    ):
        assert (
            asyncio.run(
                image_adapter.generate_registered_image(
                    model, settings, "A mountain",
                    resolve_image_options(model.model_name, "16:9", "2K", "high"),
                )
            )
            == png
        )
        images.generate.assert_awaited_once_with(
            model="gpt-image-2.6-flare",
            prompt="A mountain",
            size="2048x1152",
            quality="high",
            output_format="png",
            n=1,
        )
        images.generate.return_value = SimpleNamespace(
            data=[SimpleNamespace(b64_json=base64.b64encode(b"not an image").decode())]
        )
        try:
            asyncio.run(
                image_adapter.generate_registered_image(
                    model, settings, "A mountain", resolve_image_options(model.model_name)
                )
            )
        except ModelProviderError:
            pass
        else:
            raise AssertionError("Non-PNG provider output was accepted.")


def test_image_tool_scopes_model_and_stores_one_artifact() -> None:
    from app.application.agents.runs.snapshots import build_model_runtime_snapshot
    from app.application.tools.runtime.adapters import image_generation
    from app.ports.tools import ToolInvocationContext

    model = SimpleNamespace(
        id="image-model-1",
        workspace_id="workspace-1",
        provider="model_openai_provider",
        provider_type="openai_compatible",
        model_type="IMAGE",
        model_name="gpt-image-1",
        api_base="https://compatible.invalid/v1",
        credential_config={"api_base": "https://compatible.invalid/v1"},
        api_key_updated_at=None,
        status="active",
        meta={},
    )
    context = ToolInvocationContext(
        workspace_id="workspace-1",
        origin="agent",
        root_run_id="run-1",
        run_id="run-1",
        invocation_id="call-1",
        execution_user_id="user-1",
        access_source="console",
        deadline_at=datetime.now(UTC),
        idempotency_key="image-key",
        resource_snapshot={"image_model": build_model_runtime_snapshot(model)},
    )
    db = SimpleNamespace(commit=AsyncMock())

    class Session:
        async def __aenter__(self):
            return db

        async def __aexit__(self, *_args):
            return None

    link = SimpleNamespace(
        artifact_id="file-1",
        format="png",
        filename="generated-image.png",
        media_type="image/png",
        download_url="/api/v1/artifacts/signed",
        expires_at=datetime.now(UTC),
        size_bytes=12,
    )
    with (
        patch.object(image_generation, "get_session_factory", return_value=Session),
        patch.object(
            image_generation.model_repository,
            "list_active_image_models",
            new=AsyncMock(return_value=[model]),
        ) as lookup,
        patch.object(
            image_generation.model_repository,
            "get_registered_model_by_id",
            new=AsyncMock(return_value=model),
        ) as get_model,
        patch.object(
            image_generation, "generate_image", new=AsyncMock(return_value=PIXEL_PNG)
        ) as provider,
        patch.object(
            image_generation,
            "create_generated_artifact",
            new=AsyncMock(return_value=link),
        ) as store,
    ):
        result = asyncio.run(
            image_generation.generate_image_artifact(
                SimpleNamespace(), {"prompt": "  A mountain at dawn。第二句  "}, context
            )
        )
        get_model.assert_awaited_once_with(db, "image-model-1")
        provider.assert_awaited_once_with(
            SimpleNamespace(), model, "A mountain at dawn。第二句",
            resolve_image_options(model.model_name),
        )
        assert result.data["requested_size"] == "1024x1024"
        assert result.data["actual_size"] == "1x1"
        assert store.await_args.kwargs["workspace_id"] == "workspace-1"
        assert store.await_args.kwargs["idempotency_key"] == "image-key"
        assert store.await_args.kwargs["filename"] == "A mountain at dawn.png"
        assert result.data["preview_url"] == "/api/v1/artifacts/signed/preview"
        assert result.ok is True

        with patch.object(image_generation, "require_ownership", AsyncMock()) as ownership:
            try:
                asyncio.run(
                    image_generation.generate_image_artifact(
                        SimpleNamespace(),
                        {"prompt": "A mountain", "size": "16:9", "resolution": "4K"},
                        replace(context, worker_task_id="worker"),
                    )
                )
            except ValueError as exc:
                assert "only supports 1K" in str(exc)
            else:
                raise AssertionError("Dispatched an unsupported image size.")
            ownership.assert_not_awaited()
            provider.assert_awaited_once()
            store.assert_awaited_once()

        model.model_name = "gpt-image-2"
        try:
            asyncio.run(
                image_generation.generate_image_artifact(
                    SimpleNamespace(), {"prompt": "A mountain"}, context
                )
            )
        except ValueError as exc:
            assert "changed after this call was queued" in str(exc)
        else:
            raise AssertionError("A drifted image model was accepted.")

        lookup.return_value = []
        try:
            asyncio.run(
                image_generation.build_image_model_resource_snapshot(db, "workspace-1")
            )
        except ValueError as exc:
            assert "Configure an active" in str(exc)
        else:
            raise AssertionError("Missing image model was accepted.")
        lookup.return_value = [model, model]
        try:
            asyncio.run(
                image_generation.build_image_model_resource_snapshot(db, "workspace-1")
            )
        except ValueError as exc:
            assert "exactly one" in str(exc)
        else:
            raise AssertionError("Ambiguous image models were accepted.")
        provider.assert_awaited_once()


def test_image_provider_updates_configured_resolution_extension() -> None:
    from app.adapters.llm import image as image_adapter

    png = image_adapter.PNG_SIGNATURE + b"test-image"
    model = SimpleNamespace(
        provider="model_custom_provider",
        model_name="custom-image",
        meta={
            "request_params": {
                "quality": "high",
                "extra_body": {"image_size": "1K", "aspect_ratio": "16:9"},
            }
        },
    )
    settings = SimpleNamespace(model_request_timeout_seconds=60)
    generated = SimpleNamespace(
        data=[SimpleNamespace(b64_json=base64.b64encode(png).decode())]
    )
    images = SimpleNamespace(generate=AsyncMock(return_value=generated))
    images.with_streaming_response = SimpleNamespace(
        generate=lambda **arguments: _ImageResponseContext(images.generate, arguments)
    )

    class FakeClient:
        def __init__(self, **_options):
            self.images = images

        async def close(self):
            return None

    with (
        patch.object(
            image_adapter,
            "_registered_model_credentials",
            return_value={
                "api_key": "test-key",
                "api_base": "https://images.example.test/v1",
            },
        ),
        patch.object(image_adapter, "AsyncOpenAI", FakeClient),
    ):
        assert (
            asyncio.run(
                image_adapter.generate_registered_image(
                    model, settings, "A mountain",
                    resolve_image_options(model.model_name, "16:9", "4K"),
                )
            )
            == png
        )

    images.generate.assert_awaited_once_with(
        model="custom-image",
        prompt="A mountain",
        size="3840x2160",
        quality="high",
        extra_body={"image_size": "4K", "aspect_ratio": "16:9"},
        response_format="b64_json",
        n=1,
    )


def test_image_tool_honours_the_selected_model() -> None:
    from app.application.agents.runs.snapshots import build_model_runtime_snapshot
    from app.application.tools.runtime.adapters import image_generation

    def image_model(**overrides) -> SimpleNamespace:
        return SimpleNamespace(
            **{
                "id": "image-model-2",
                "workspace_id": "workspace-1",
                "provider": "model_openai_provider",
                "provider_type": "openai_compatible",
                "model_type": "IMAGE",
                "model_name": "gpt-image-2.6-sunburst",
                "api_base": "https://api.openai.com/v1",
                "credential_config": {"api_base": "https://api.openai.com/v1"},
                "api_key_updated_at": None,
                "status": "active",
                "meta": {},
                **overrides,
            }
        )

    db = SimpleNamespace()
    selected = image_model()
    listing = AsyncMock(return_value=[selected])
    lookup = AsyncMock(return_value=selected)
    with (
        patch.object(
            image_generation.model_repository,
            "list_active_image_models",
            new=listing,
        ),
        patch.object(
            image_generation.model_repository,
            "get_registered_model_by_id",
            new=lookup,
        ),
    ):
        snapshot = asyncio.run(
            image_generation.build_image_model_resource_snapshot(
                db,
                "workspace-1",
                selected.id,
            )
        )
        assert snapshot == {"image_model": build_model_runtime_snapshot(selected)}
        lookup.assert_awaited_once_with(db, "image-model-2")
        # A selected model is never resolved through the workspace fallback.
        listing.assert_not_awaited()

        # Selections that can no longer be used fail closed.
        for model, fragment in (
            (None, "no longer available"),
            (image_model(workspace_id="workspace-2"), "no longer active"),
            (image_model(status="disabled"), "no longer active"),
            (image_model(model_type="LLM"), "no longer active"),
        ):
            lookup.reset_mock(return_value=True)
            lookup.return_value = model
            try:
                asyncio.run(
                    image_generation.build_image_model_resource_snapshot(
                        db,
                        "workspace-1",
                        "image-model-2",
                    )
                )
            except ValueError as exc:
                assert fragment in str(exc)
            else:
                raise AssertionError("An unusable image model selection was accepted.")


def test_artifact_filename_follows_the_request() -> None:
    from app.domain.artifacts.services import artifact_filename_from_label

    assert (
        artifact_filename_from_label("夏日海边   白衣少女", "png")
        == "夏日海边 白衣少女.png"
    )
    # Reserved characters and control characters become single spaces.
    assert artifact_filename_from_label('报 表<>"|* 名', "png") == "报 表 名.png"
    assert artifact_filename_from_label("a\x01b\tc", "png") == "a b c.png"
    assert artifact_filename_from_label("a\nb", "png") == "a.png"
    # Path separators cannot escape into a directory or a fake extension.
    assert artifact_filename_from_label("../../etc/passwd", "png") == "generated-image.png"
    assert artifact_filename_from_label("etc/passwd", "png") == "etc passwd.png"
    assert artifact_filename_from_label("name.pdf", "png") == "name.png"
    assert artifact_filename_from_label("time: 08:30", "png") == "08 30.png"
    # A caption stops at its first clause, so an instruction prefix does not
    # become part of the filename.
    assert (
        artifact_filename_from_label("画一张：一位年轻女孩站在夏日海边，身穿白色连衣裙", "png")
        == "一位年轻女孩站在夏日海边.png"
    )
    assert (
        artifact_filename_from_label("A livestream studio, wide shot", "png")
        == "A livestream studio.png"
    )
    # The label is truncated, and an unusable label falls back to the default.
    assert artifact_filename_from_label("x" * 100, "png", max_chars=10) == "xxxxxxxxxx.png"
    assert (
        artifact_filename_from_label("A modern studio at dawn", "png", max_chars=12)
        == "A modern.png"
    )
    assert artifact_filename_from_label("...", "png") == "generated-image.png"
    assert artifact_filename_from_label("", "png") == "generated-image.png"


def test_image_tool_names_the_image_from_the_model_or_the_prompt() -> None:
    from app.application.agents.runs.snapshots import build_model_runtime_snapshot
    from app.application.tools.runtime.adapters import image_generation
    from app.ports.tools import ToolInvocationContext

    model = SimpleNamespace(
        id="image-model-1",
        workspace_id="workspace-1",
        provider="model_openai_provider",
        provider_type="openai_compatible",
        model_type="IMAGE",
        model_name="gpt-image-2.6-flare",
        api_base="https://api.openai.com/v1",
        credential_config={"api_base": "https://api.openai.com/v1"},
        api_key_updated_at=None,
        status="active",
        meta={},
    )
    context = ToolInvocationContext(
        workspace_id="workspace-1",
        origin="agent",
        root_run_id="run-1",
        run_id="run-1",
        invocation_id="call-1",
        execution_user_id="user-1",
        access_source="console",
        deadline_at=datetime.now(UTC),
        idempotency_key="image-key",
        resource_snapshot={"image_model": build_model_runtime_snapshot(model)},
    )
    db = SimpleNamespace(commit=AsyncMock())

    class Session:
        async def __aenter__(self):
            return db

        async def __aexit__(self, *_args):
            return None

    link = SimpleNamespace(
        artifact_id="83ccbf9c-7c17-4d78-a46d-637bb88ef48e",
        format="png",
        filename="",
        media_type="image/png",
        download_url="/api/v1/artifacts/83ccbf9c-7c17-4d78-a46d-637bb88ef48e",
        expires_at=datetime.now(UTC),
        size_bytes=12,
    )
    store = AsyncMock(return_value=link)
    with (
        patch.object(image_generation, "get_session_factory", return_value=Session),
        patch.object(
            image_generation.model_repository,
            "get_registered_model_by_id",
            new=AsyncMock(return_value=model),
        ),
        patch.object(
            image_generation, "generate_image", new=AsyncMock(return_value=PIXEL_PNG)
        ),
        patch.object(image_generation, "create_generated_artifact", new=store),
    ):
        # The model names the file from the user's own wording when it can.
        for arguments, expected in (
            (
                {"prompt": "细节极长的扩写提示词，包含大量描述与补充说明", "filename": "夏日海边白衣少女"},
                "夏日海边白衣少女.png",
            ),
            # An unusable name falls back to the request wording instead of failing.
            ({"prompt": "A mountain at dawn。第二句", "filename": "///"}, "A mountain at dawn.png"),
            # Older pinned Tool versions send no name at all.
            ({"prompt": "A mountain at dawn。第二句"}, "A mountain at dawn.png"),
        ):
            store.reset_mock()
            asyncio.run(
                image_generation.generate_image_artifact(
                    SimpleNamespace(), arguments, context
                )
            )
            assert store.await_args.kwargs["filename"] == expected
            assert store.await_args.kwargs["artifact_format"] == "png"


def test_tool_ref_schema_requires_canonical_ids() -> None:
    from pydantic import ValidationError

    from app.schemas.tools.contracts import ToolRefSchema

    reference = ToolRefSchema(tool_id=" tool-1 ", version_id=" version-1 ")
    assert reference.model_dump() == {
        "tool_id": "tool-1",
        "version_id": "version-1",
    }

    for payload in (
        {"tool_id": "", "version_id": "version-1"},
        {"tool_id": "tool-1", "version_id": "   "},
        {"tool_id": "tool-1", "version_id": "version-1", "server_id": "old"},
    ):
        try:
            ToolRefSchema.model_validate(payload)
        except ValidationError:
            continue
        raise AssertionError(f"Invalid HTTP ToolRef accepted: {payload}")

def test_effective_tool_access_matrix() -> None:
    from app.entities.tools import ToolAccess, effective_tool_access

    full_access = ToolAccess(can_view=True, can_use=True, can_manage=True)
    assert effective_tool_access(is_owner=True, is_workspace_admin=False, grant=None) == full_access
    assert (
        effective_tool_access(
            is_owner=False,
            is_workspace_admin=True,
            grant=None,
        )
        == full_access
    )
    assert effective_tool_access(
        is_owner=False,
        is_workspace_admin=False,
        grant="use",
    ) == ToolAccess(can_view=True, can_use=True, can_manage=False)
    assert effective_tool_access(
        is_owner=False,
        is_workspace_admin=False,
        grant="view",
    ) == ToolAccess(can_view=True, can_use=False, can_manage=False)
    assert effective_tool_access(
        is_owner=False,
        is_workspace_admin=False,
        grant=None,
    ) == ToolAccess(can_view=False, can_use=False, can_manage=False)


def test_automation_tool_context_preserves_run_identity() -> None:
    from app.application.tools.runtime.service import (
        _load_invocation_contract,
        _validate_context,
        queue_tool_invocation,
    )
    from app.domain.tools.catalog.service import build_shell_tool
    from app.domain.tools.runtime import build_tool_snapshot, tool_access_source_allowed
    from app.entities.tools import ToolSource
    from app.infra.db.repositories.tools import repository
    from app.ports.tools import ToolInvocationContext

    tool, version, policy = build_shell_tool("workspace-1")
    snapshot = build_tool_snapshot(
        tool,
        ToolSource(id=tool.source_id, workspace_id="workspace-1", kind="builtin"),
        version,
        policy,
        "publisher-1",
    )

    async def keep_candidate(_db, candidate):
        return candidate

    for origin in ("agent", "workflow"):
        context = ToolInvocationContext(
            workspace_id="workspace-1",
            origin=origin,
            root_run_id="root-1",
            run_id="run-1",
            invocation_id="call-1",
            execution_user_id="publisher-1",
            access_source="automation",
            deadline_at=datetime.now(UTC),
            idempotency_key="automation-" + origin,
            approval_required=True,
        )
        with (
            patch.object(
                repository,
                "create_or_get_tool_invocation",
                AsyncMock(side_effect=keep_candidate),
            ),
            patch.object(repository, "refresh_tool_invocation_deadline", AsyncMock()),
        ):
            invocation = asyncio.run(
                queue_tool_invocation(None, snapshot, {"command": "true"}, context)
            )
        assert invocation.status == "awaiting_approval"
        restored_snapshot, restored_context = _load_invocation_contract(invocation)
        assert restored_snapshot == snapshot
        assert restored_context == context

        for invalid in (
            replace(context, access_source="ssh"),
            replace(context, run_id=None),
            replace(context, root_run_id=None),
        ):
            try:
                _validate_context(invalid)
            except ValueError:
                continue
            raise AssertionError("Invalid Tool context was accepted.")
    assert tool_access_source_allowed(["console"], "automation")
    assert not tool_access_source_allowed(["api"], "automation")
    assert not tool_access_source_allowed([], "automation")


def test_tool_authorization_applies_builtin_and_grant_rules() -> None:
    from app.application.tools import evaluate_tool_authorization
    from app.entities.tools import Tool, ToolAccess

    member = User(id="member-1")
    builtin = Tool(id="builtin-1", kind="builtin")
    builtin_authorization = evaluate_tool_authorization(
        builtin,
        member,
        "member",
        None,
    )
    assert builtin_authorization.access == ToolAccess(
        can_view=True,
        can_use=True,
        can_manage=False,
    )
    assert builtin_authorization.permission == "use"
    system_python = Tool(id="time-1", kind="python")
    system_python_authorization = evaluate_tool_authorization(
        system_python,
        member,
        "member",
        None,
    )
    assert system_python_authorization.access == ToolAccess(
        can_view=False,
        can_use=False,
        can_manage=False,
    )
    assert system_python_authorization.permission is None

    outside_workspace = evaluate_tool_authorization(
        builtin,
        member,
        None,
        None,
    )
    assert outside_workspace.access == ToolAccess(
        can_view=False,
        can_use=False,
        can_manage=False,
    )
    assert outside_workspace.permission is None

    global_admin = User(id="global-admin-1", is_global_admin=True)
    private_tool = Tool(
        id="private-1",
        kind="mcp",
        status="disabled",
        availability="unavailable",
        created_by_user_id="owner-1",
    )
    admin_authorization = evaluate_tool_authorization(
        private_tool,
        global_admin,
        "member",
        None,
    )
    # Workspace roles no longer widen tool access: only the owner or a grant.
    assert admin_authorization.access == ToolAccess(
        can_view=False,
        can_use=False,
        can_manage=False,
    )
    assert admin_authorization.permission is None

    former_owner = User(id="owner-1")
    former_owner_authorization = evaluate_tool_authorization(
        private_tool,
        former_owner,
        None,
        None,
    )
    assert former_owner_authorization.access == ToolAccess(False, False, False)
    assert former_owner_authorization.permission is None

    stale_grant_authorization = evaluate_tool_authorization(
        private_tool,
        member,
        None,
        ResourcePermission(permission="use", user_id=member.id),
    )
    assert stale_grant_authorization.access == ToolAccess(False, False, False)
    assert stale_grant_authorization.permission is None

    inactive_owner = User(id="owner-1", is_active=False)
    inactive_authorization = evaluate_tool_authorization(
        private_tool,
        inactive_owner,
        "member",
        None,
    )
    assert inactive_authorization.access == ToolAccess(False, False, False)
    assert inactive_authorization.permission is None

def test_tool_schema_validation_closes_objects() -> None:
    from app.entities.tools import validate_tool_json_schema

    schema = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "maxLength": 200},
            "options": {
                "type": "object",
                "properties": {"limit": {"type": "integer"}},
            },
        },
        "required": ["query"],
    }

    restricted = validate_tool_json_schema(schema)

    assert restricted["additionalProperties"] is False
    assert restricted["properties"]["options"]["additionalProperties"] is False
    assert "additionalProperties" not in schema

    for invalid in (
        {"type": "string", "maxLength": 20},
        {"type": "object", "additionalProperties": True},
    ):
        try:
            validate_tool_json_schema(invalid)
        except ValueError:
            continue
        raise AssertionError(f"Unsafe Tool schema accepted: {invalid}")

def test_tool_schema_validation_enforces_limits() -> None:
    from app.entities.tools import (
        MAX_TOOL_ARRAY_ITEMS,
        MAX_TOOL_SCHEMA_BYTES,
        MAX_TOOL_SCHEMA_DEPTH,
        MAX_TOOL_SCHEMA_PROPERTIES,
        MAX_TOOL_STRING_LENGTH,
        validate_tool_json_schema,
    )

    nested: dict[str, object] = {"type": "integer"}
    for index in range(MAX_TOOL_SCHEMA_DEPTH):
        nested = {
            "type": "object",
            "properties": {f"level_{index}": nested},
        }

    invalid_schemas = (
        {
            "type": "object",
            "properties": {"remote": {"$ref": "https://example.com/schema"}},
        },
        {
            "type": "object",
            "$defs": {"value": {"type": "integer"}},
            "properties": {"local": {"$ref": "#/$defs/value"}},
        },
        {
            "type": "object",
            "description": "x" * MAX_TOOL_SCHEMA_BYTES,
        },
        {
            "type": "object",
            "properties": {
                f"field_{index}": {"type": "integer"}
                for index in range(MAX_TOOL_SCHEMA_PROPERTIES + 1)
            },
        },
        nested,
        {
            "type": "object",
            "properties": {
                "items": {"type": "array", "items": {"type": "integer"}}
            },
        },
        {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array",
                    "items": {"type": "integer"},
                    "maxItems": MAX_TOOL_ARRAY_ITEMS + 1,
                }
            },
        },
        {
            "type": "object",
            "properties": {"value": {"type": "string"}},
        },
        {
            "type": "object",
            "properties": {
                "value": {
                    "type": "string",
                    "maxLength": MAX_TOOL_STRING_LENGTH + 1,
                }
            },
        },
        {
            "type": "object",
            "properties": {
                "value": {
                    "type": "string",
                    "maxLength": 64,
                    "pattern": "^(a+)+$",
                }
            },
        },
    )
    for schema in invalid_schemas:
        try:
            validate_tool_json_schema(schema)
        except ValueError:
            continue
        raise AssertionError(f"Over-broad Tool schema accepted: {schema}")

def test_tool_schema_rejects_defs_depth_bypass() -> None:
    from app.entities.tools import (
        MAX_TOOL_SCHEMA_DEPTH,
        validate_tool_json_schema,
    )

    hidden_depth: dict[str, object] = {"type": "integer"}
    for index in range(MAX_TOOL_SCHEMA_DEPTH):
        hidden_depth = {
            "type": "object",
            "properties": {f"level_{index}": hidden_depth},
        }
    schema = {"type": "object", "$defs": {"hidden": hidden_depth}}
    try:
        validate_tool_json_schema(schema)
    except ValueError:
        return
    raise AssertionError("$defs bypassed the Tool schema depth limit.")

def test_tool_schema_rejects_legacy_definitions_property_bypass() -> None:
    from app.entities.tools import (
        MAX_TOOL_SCHEMA_PROPERTIES,
        validate_tool_json_schema,
    )

    schema = {
        "type": "object",
        "definitions": {
            "hidden": {
                "type": "object",
                "properties": {
                    f"field_{index}": {"type": "integer"}
                    for index in range(MAX_TOOL_SCHEMA_PROPERTIES + 1)
                },
            }
        },
    }
    try:
        validate_tool_json_schema(schema)
    except ValueError:
        return
    raise AssertionError("definitions bypassed the Tool schema property limit.")


def test_artifact_tool_accepts_sandbox_sized_content() -> None:
    from app.domain.tools.catalog.service import build_artifact_tool

    _tool, version, _policy = build_artifact_tool("workspace-1")
    assert version.input_schema["properties"]["content"]["maxLength"] == 262144

def test_documents_skill_formal_legal_contract_is_versioned() -> None:
    from app.domain.tools.catalog.service import build_skill_artifact_tool

    tool, version, _policy = build_skill_artifact_tool("workspace-1", "documents")
    rebuilt = build_skill_artifact_tool("workspace-1", "documents")[1]
    assert version.input_schema["properties"] == {}
    assert version.execution_spec["builtin"] == "skill_guide"
    assert "python-docx" in version.execution_spec["instructions"]
    assert "styles" in version.execution_spec["instructions"]
    assert tool.current_version_id == version.id == rebuilt.id
    assert version.definition_hash == rebuilt.definition_hash


def test_documents_skill_reference_input_uses_bounded_large_payload_limit() -> None:
    from types import SimpleNamespace

    from app.domain.tools.runtime import (
        MAX_DOCUMENT_TOOL_INPUT_BYTES,
        MAX_TOOL_INPUT_BYTES,
        tool_input_size_limit,
        validate_tool_arguments,
    )

    snapshot = SimpleNamespace(
        function_name="documents_skill",
        input_schema={
            "type": "object",
            "properties": {"reference_docx_base64": {"type": "string"}},
        },
    )
    assert tool_input_size_limit(snapshot) == MAX_DOCUMENT_TOOL_INPUT_BYTES
    validate_tool_arguments(
        snapshot,
        {"reference_docx_base64": "x" * (MAX_TOOL_INPUT_BYTES + 1)},
    )

    ordinary_snapshot = SimpleNamespace(
        function_name="custom_tool",
        input_schema={"type": "object", "properties": {}},
    )
    assert tool_input_size_limit(ordinary_snapshot) == MAX_TOOL_INPUT_BYTES


def test_builtin_skill_guides_are_frozen_and_read_only() -> None:
    from tests.support import settings

    from app.application.tools.runtime.adapters import builtin
    from app.domain.tools.catalog import service as catalog
    from app.domain.tools.runtime import (
        normalize_tool_arguments,
        validate_tool_arguments,
    )

    adapter = builtin.BuiltinToolAdapter(settings())
    for name, *_ in catalog.BUILTIN_SKILL_DEFINITIONS:
        _tool, version, policy = catalog.build_skill_artifact_tool("workspace-1", name)
        snapshot = SimpleNamespace(
            function_name=_tool.function_name, input_schema=version.input_schema,
            execution_spec=version.execution_spec,
        )
        assert version.input_schema == {"type": "object", "properties": {}, "additionalProperties": False}
        assert version.execution_spec["builtin"] == "skill_guide"
        assert version.execution_spec["skill"] == name
        assert len(version.execution_spec["instructions"].encode()) <= 16_000
        assert policy.workflow_callable is True
        validate_tool_arguments(snapshot, {})
        assert normalize_tool_arguments(_tool.function_name, version.input_schema, {"arguments": "{}"}) == {}
        for invalid in ({"filename": "old.pptx"}, {"code": "print(1)"}, {"workbook": {}}):
            try:
                validate_tool_arguments(snapshot, invalid)
            except ValueError:
                pass
            else:
                raise AssertionError("Skill guide accepted file generation arguments")
        with patch.object(builtin, "execute_skill_artifact", AsyncMock()) as execute:
            result = asyncio.run(adapter.invoke(snapshot, {}, SimpleNamespace()))
            execute.assert_not_called()
        assert result.ok and result.data == {"skill": name, "instructions": version.execution_spec["instructions"]}
        snapshot.execution_spec = {"builtin": "skill_guide", "skill": name, "instructions": "Frozen guide"}
        assert asyncio.run(adapter.invoke(snapshot, {}, SimpleNamespace())).data["instructions"] == "Frozen guide"
        with patch.object(catalog, "skill_instructions", return_value="Updated guide"):
            _next_tool, next_version, _next_policy = catalog.build_skill_artifact_tool("workspace-1", name)
        assert next_version.id != version.id and next_version.definition_hash != version.definition_hash
    for spec in ({"builtin": "skill_guide"}, {"builtin": "skill_guide", "skill": "../secret", "instructions": "x"},
                 {"builtin": "skill_guide", "skill": "pdf", "instructions": "x" * 16001}):
        result = asyncio.run(adapter.invoke(SimpleNamespace(execution_spec=spec), {}, SimpleNamespace()))
        assert not result.ok and result.error_code == "skill_guide_invalid"


def test_normalize_mcp_url() -> None:
    from app.ports.mcp import McpClientError, normalize_mcp_url

    assert normalize_mcp_url("  https://tools.example.com/mcp/  ") == (
        "https://tools.example.com/mcp"
    )
    assert normalize_mcp_url("http://tools.example.com/sse") == (
        "http://tools.example.com/sse"
    )
    for invalid in (
        "file:///tmp/mcp.sock",
        "https://tools.example.com/mcp?token=secret",
        "https://tools.example.com/mcp#frag",
        "https://user:pass@tools.example.com/mcp",
        "ftp://tools.example.com/mcp",
        "https://tools.example.com/mcp path",
        "https://tools.example.com/mcp\nX-Injected: 1",
        "https://tools.example.com\\@evil.example/mcp",
        "   ",
    ):
        try:
            normalize_mcp_url(invalid)
        except McpClientError as exc:
            assert exc.request_sent is False
            continue
        raise AssertionError(f"Invalid MCP URL accepted: {invalid}")


def test_mcp_adapter_marks_only_sent_writes_uncertain() -> None:
    from tests.support import settings

    from app.application.tools.runtime.adapters import mcp as mcp_adapter
    from app.ports.mcp import McpClientError, McpServerBusy
    from app.ports.tools import ToolAdapterBusy

    adapter = mcp_adapter.McpToolAdapter(settings(), SimpleNamespace())

    async def invoke(failure, effect):
        snapshot = SimpleNamespace(effect=effect, execution_spec={"tool_name": "write"})
        with (
            patch.object(mcp_adapter, "resolved_mcp_server_connection"),
            patch.object(mcp_adapter, "call_mcp_tool", AsyncMock(side_effect=failure)),
        ):
            return await adapter.invoke(
                snapshot, {},
                SimpleNamespace(idempotency_key="idem", origin="agent", resource_snapshot={}),
            )

    sent = asyncio.run(
        invoke(McpClientError("MCP server request failed."), "external_write")
    )
    assert sent.outcome == "uncertain"
    assert sent.error_message == "MCP server request failed."
    unsent = asyncio.run(
        invoke(
            McpClientError(
                "Private MCP server addresses are not allowed.", request_sent=False
            ),
            "external_write",
        )
    )
    assert unsent.outcome == "confirmed" and "Private" in unsent.error_message
    assert asyncio.run(
        invoke(McpClientError("MCP server request failed."), "external_read")
    ).outcome == "confirmed"
    timed_out = McpClientError("MCP server request failed.")
    timed_out.__cause__ = TimeoutError()
    read = asyncio.run(invoke(timed_out, "external_read"))
    assert read.error_code == "tool_deadline_exceeded" and read.outcome == "confirmed"
    write = asyncio.run(invoke(timed_out, "external_write"))
    assert write.error_code == "tool_deadline_exceeded" and write.outcome == "uncertain"
    try:
        asyncio.run(invoke(McpServerBusy("busy"), "external_write"))
    except ToolAdapterBusy:
        pass
    else:
        raise AssertionError("A busy MCP host was reported as a Tool failure")


def test_skill_runtime_capacity_requeues_instead_of_failing() -> None:
    from tests.support import settings

    from app.application.agent_skills import dependencies, scripts
    from app.application.tools.runtime.adapters.builtin import BuiltinToolAdapter
    from app.ports.execution import ExecutionBusy
    from app.ports.tools import ToolAdapterBusy

    adapter = BuiltinToolAdapter(settings())
    for module, function, builtin in (
        (scripts, "execute_skill_script", "skill_script"),
        (dependencies, "execute_skill_dependency_install", "skill_dependency_install"),
    ):
        snapshot = SimpleNamespace(execution_spec={"builtin": builtin})
        with patch.object(module, function, AsyncMock(side_effect=ExecutionBusy("full"))):
            try:
                asyncio.run(adapter.invoke(snapshot, {}, SimpleNamespace()))
            except ToolAdapterBusy:
                pass
            else:
                raise AssertionError("Exhausted Skill capacity failed the Tool call")


def test_execution_tools_preserve_uncertain_outcomes() -> None:
    from tests.support import settings

    from app.application.agent_skills import dependencies, scripts
    from app.application.tools.runtime.adapters import builtin
    from app.ports.execution import ExecutionOutcomeUnknown

    adapter = builtin.BuiltinToolAdapter(settings())
    for module, function, spec, arguments in (
        (scripts, "execute_skill_script", {"builtin": "skill_script"}, {}),
        (dependencies, "execute_skill_dependency_install", {"builtin": "skill_dependency_install"}, {}),
        (builtin, "execute_artifact_code", {"builtin": "artifact"}, {"filename": "report.pdf", "content": "pass"}),
        (builtin, "execute_skill_artifact", {"builtin": "skill", "skill": "documents"}, {"filename": "report.docx"}),
    ):
        with patch.object(module, function, AsyncMock(side_effect=ExecutionOutcomeUnknown("reply lost"))):
            result = asyncio.run(adapter.invoke(
                SimpleNamespace(execution_spec=spec), arguments, SimpleNamespace(origin="workflow")
            ))
        assert not result.ok and result.outcome == "uncertain", spec


def test_agent_tools_preserve_deadlines() -> None:
    from contextlib import nullcontext
    from datetime import timedelta
    from unittest.mock import Mock

    from tests.support import settings

    from app.application.agent_skills import dependencies, scripts
    from app.application.tools.runtime.adapters import builtin, integration, shell
    from app.entities.defaults import utc_now

    adapter = builtin.BuiltinToolAdapter(settings())
    for module, function, name in (
        (shell, "execute_shell", "shell"),
        (scripts, "execute_skill_script", "skill_script"),
        (dependencies, "execute_skill_dependency_install", "skill_dependency_install"),
    ):
        snapshot = Mock(execution_spec={"builtin": name})
        with patch.object(module, function, AsyncMock(side_effect=TimeoutError())):
            try:
                asyncio.run(adapter.invoke(snapshot, {}, Mock(origin="agent")))
            except TimeoutError:
                pass
            else:
                raise AssertionError(f"{name} hid a deadline from the tool runtime")

    adapter = integration.IntegrationToolAdapter(SimpleNamespace(execution_enabled=True))
    snapshot = SimpleNamespace(execution_spec={
        "provider": "github", "operation": "list_pulls",
        "cli_version": integration.CLI_VERSIONS["github"],
        "connection_id": "connection", "generation": 1,
    }, effect="external_read")
    context = SimpleNamespace(
        origin="agent", workspace_id="workspace", execution_user_id="user",
        ownership_lost=None, deadline_at=utc_now() + timedelta(minutes=1),
        idempotency_key="key",
    )
    with (
        patch.object(integration, "get_session_factory", return_value=nullcontext),
        patch.object(integration, "credentials", AsyncMock(return_value={})),
        patch.object(integration, "call_integration", AsyncMock(side_effect=TimeoutError())),
    ):
        read = asyncio.run(adapter.invoke(snapshot, {}, context))
        assert read.error_code == "tool_deadline_exceeded" and read.outcome == "confirmed"
        snapshot.effect = "external_write"
        write = asyncio.run(adapter.invoke(snapshot, {}, context))
        assert write.error_code == "tool_deadline_exceeded" and write.outcome == "uncertain"
        context.deadline_at = utc_now() - timedelta(seconds=1)
        expired = asyncio.run(adapter.invoke(snapshot, {}, context))
        assert expired.error_code == "tool_deadline_exceeded" and expired.outcome == "confirmed"


def test_mcp_transport_keeps_complete_bounded_results() -> None:
    from app.adapters.mcp.client import _bounded_call_result
    from app.ports.mcp import McpCallResult

    payload = McpCallResult(
        content=[{"type": "text", "text": "查询结果" * 9000}],
        structured_content={"rows": [{"id": "last-row", "value": 42}]},
        meta={"cursor": "original-cursor"},
    )
    assert _bounded_call_result(payload).payload() == payload.payload()


def test_mcp_result_previews_and_pages_are_bounded_and_lossless() -> None:
    import json

    from app.adapters.mcp.client import _bounded_call_result
    from app.domain.tools.results import prepare_mcp_result, tool_result_page
    from app.ports.mcp import (
        MAX_MCP_RESULT_BYTES,
        MAX_MCP_STORED_RESULT_BYTES,
        McpCallResult,
    )

    for text in ("中文查询😀" * 5000, "\\\"\n\x00" * 10000):
        payload = McpCallResult(
            content=[{"type": "text", "text": text}],
            structured_content={"rows": [1, 2, {"last": "tail-value"}]},
            meta={"original": "metadata"}, is_error=True,
        ).payload()
        preview, full = prepare_mcp_result(payload, "result-1")
        assert preview["isError"] is True
        assert preview["result_id"] == "result-1"
        assert preview["_meta"]["nexaflow/full_result_available"] is True
        assert len(json.dumps(preview, ensure_ascii=False).encode()) <= MAX_MCP_RESULT_BYTES
        assert json.loads(full) == payload
        parts = []
        offset = 0
        while True:
            page = tool_result_page("result-1", full[offset:offset + 12000], offset, len(full))
            assert len(json.dumps(page, ensure_ascii=False).encode()) <= MAX_MCP_RESULT_BYTES
            parts.append(page["content"])
            if page["next_offset"] is None:
                break
            assert page["next_offset"] > offset
            offset = page["next_offset"]
        assert "".join(parts) == full
        unsaved, body = prepare_mcp_result(payload, None)
        assert body is None and "result_id" not in unsaved
        assert unsaved["_meta"]["nexaflow/full_result_available"] is False
    small = McpCallResult(content=[{"type": "text", "text": "small"}]).payload()
    assert prepare_mcp_result(small, "r1") == (small, None)
    oversized = _bounded_call_result(McpCallResult(
        content=[{"type": "text", "text": "x" * MAX_MCP_STORED_RESULT_BYTES}], is_error=True,
    ))
    assert oversized.is_error and oversized.meta["nexaflow/full_result_available"] is False
    assert len(json.dumps(oversized.payload()).encode()) <= MAX_MCP_RESULT_BYTES


def test_integration_browser_redirects_stay_on_the_trusted_frontend() -> None:
    from app.domain.tools.integrations.redirects import browser_redirect_uri

    settings = SimpleNamespace(public_app_url="https://flow.example/", environment="production")
    callback = "https://flow.example/app/tools/integrations/callback"
    assert browser_redirect_uri(settings) == callback
    assert browser_redirect_uri(settings, "https://FLOW.example:443") == callback
    for origin in (
        "https://attacker.example", "https://flow.example.attacker.example",
        "https://flow.example@attacker.example", "https://attacker@flow.example",
        "https://flow.example/path", "https://flow.example?return=attacker",
        "https://flow.example#attacker", "https://flow.example\\@attacker.example",
        "https://flow.example\n", "null", "", "http://flow.example", "https://flow.example:444",
        "https://flow.example:99999", "https://flow.example:0",
    ):
        expect_http_error(lambda: browser_redirect_uri(settings, origin), 400)
    local = SimpleNamespace(public_app_url="http://127.0.0.1:3001", environment="development")
    assert browser_redirect_uri(local, "http://localhost:3001") == "http://localhost:3001/app/tools/integrations/callback"
    assert browser_redirect_uri(local, "http://[::1]:3001") == "http://[::1]:3001/app/tools/integrations/callback"
    expect_http_error(lambda: browser_redirect_uri(local, "http://localhost:3000"), 400)
    expect_http_error(lambda: browser_redirect_uri(local, "http://192.168.1.1:3001"), 400)
    local.environment = "production"
    expect_http_error(lambda: browser_redirect_uri(local, "http://localhost:3001"), 400)


def test_mcp_error_unwrapping_policy_and_presubmit_auth() -> None:
    import httpcore2
    import httpx2
    from tests.support import settings as build_settings

    from app.adapters.mcp import client as mcp_client_module
    from app.application.tools import remote_tasks
    from app.domain.tools.mcp import oauth as mcp_oauth
    from app.domain.tools.mcp import service as mcp_service
    from app.entities.tools import McpServer, Tool, ToolPolicy, ToolSource, ToolVersion
    from app.ports.mcp import McpClientError, McpConnection, McpServerBusy

    # 1. ExceptionGroup wrapping McpServerBusy / McpClientError preserves original semantics.
    busy_group = ExceptionGroup("taskgroup", [McpServerBusy("oauth refreshing")])
    assert isinstance(mcp_client_module._extract_mcp_error(busy_group), McpServerBusy)
    oauth_group = ExceptionGroup(
        "taskgroup",
        [McpClientError("MCP OAuth refresh failed; reconnect the source.", request_sent=False)],
    )
    extracted = mcp_client_module._extract_mcp_error(oauth_group)
    assert isinstance(extracted, McpClientError) and extracted.request_sent is False

    # 2. Pre-send connect errors in pooled run sessions stay request_sent=False.
    assert mcp_client_module._is_pre_send_connect_error(
        ExceptionGroup("taskgroup", [httpx2.ConnectError("refused")])
    )
    assert mcp_client_module._is_pre_send_connect_error(
        httpcore2.ConnectError("MCP request destination changed.")
    )
    assert not mcp_client_module._is_pre_send_connect_error(TimeoutError("read timed out"))

    conn = McpConnection(
        transport="streamable_http",
        url="https://tools.example.com/mcp",
        network_policy="public_only",
    )
    fake_pool = SimpleNamespace(
        call=AsyncMock(side_effect=ExceptionGroup("tg", [httpx2.ConnectError("down")]))
    )
    with patch.object(mcp_client_module, "session_pool", return_value=fake_pool):
        try:
            asyncio.run(
                mcp_client_module._call_in_run_session(
                    conn, build_settings(), "run-1", AsyncMock()
                )
            )
        except McpClientError as exc:
            assert exc.request_sent is False
        else:
            raise AssertionError("ConnectError did not raise McpClientError")

    fake_pool_busy = SimpleNamespace(
        call=AsyncMock(side_effect=ExceptionGroup("tg", [McpServerBusy("oauth busy")]))
    )
    with patch.object(mcp_client_module, "session_pool", return_value=fake_pool_busy):
        try:
            asyncio.run(
                mcp_client_module._call_in_run_session(
                    conn, build_settings(), "run-1", AsyncMock()
                )
            )
        except McpServerBusy as exc:
            assert exc.request_sent is False
        else:
            raise AssertionError("Wrapped McpServerBusy was not preserved")

    # 3. Updating tool policy on a disabled MCP server keeps tool.status == "disabled".
    disabled_server = McpServer(
        id="srv-disabled",
        workspace_id="ws-1",
        name="Disabled HTTP MCP",
        transport="streamable_http",
        url="https://tools.example.com/mcp",
        status="disabled",
        created_by_user_id="owner-1",
    )
    disabled_source = ToolSource(
        id="src-1",
        workspace_id="ws-1",
        mcp_server_id=disabled_server.id,
        kind="mcp",
        name=disabled_server.name,
        status="disabled",
        created_by_user_id="owner-1",
    )
    tool_row = Tool(
        id="tool-1",
        workspace_id="ws-1",
        source_id=disabled_source.id,
        kind="mcp",
        stable_key="ping",
        function_name="mcp_ping",
        status="disabled",
        availability="available",
        created_by_user_id="owner-1",
    )
    version_row = ToolVersion(
        id="ver-1",
        workspace_id="ws-1",
        tool_id=tool_row.id,
        definition_hash="hash-1",
    )
    policy_row = ToolPolicy(
        id="pol-1",
        workspace_id="ws-1",
        tool_id=tool_row.id,
        tool_version_id=version_row.id,
        definition_hash="hash-1",
        revision=1,
        approval="each_call",
    )
    leaf = mcp_service.McpCatalogLeaf(
        source=disabled_source, tool=tool_row, version=version_row, policy=policy_row
    )
    actor = User(id="owner-1", username="owner")
    saved_tools = []

    async def capture_tool(_db, tool):
        saved_tools.append(tool.status)
        return tool

    with (
        patch.object(
            mcp_service, "_require_mcp_source_manager", AsyncMock(return_value=disabled_source)
        ),
        patch.object(mcp_service, "get_mcp_catalog_leaf", AsyncMock(return_value=leaf)),
        patch.object(
            mcp_service.tools_repository,
            "update_tool_policy_if_revision",
            AsyncMock(return_value=policy_row),
        ),
        patch.object(mcp_service.tools_repository, "save_tool", side_effect=capture_tool),
        patch.object(mcp_service, "record_audit_log"),
    ):
        asyncio.run(
            mcp_service.set_mcp_tool_policy(
                SimpleNamespace(), disabled_server, "ping", "read_only", actor, "member"
            )
        )
    assert saved_tools == ["disabled"], saved_tools

    # 4. Pre-submit remote task authorization failure stays request_sent=False.
    async def fake_validate(*_args, **_kwargs):
        return SimpleNamespace(error_message="Tool access was revoked."), None

    with (
        patch.object(
            remote_tasks.repository,
            "owned_invocation",
            AsyncMock(return_value=SimpleNamespace(id="inv-1")),
        ),
        patch(
            "app.application.tools.runtime.service._validate_live_state",
            side_effect=fake_validate,
        ),
    ):
        try:
            asyncio.run(
                remote_tasks._owned(
                    SimpleNamespace(),
                    SimpleNamespace(),
                    SimpleNamespace(),
                    build_settings(),
                    request_sent=False,
                )
            )
        except McpClientError as exc:
            assert exc.request_sent is False
            assert "revoked" in str(exc)
        else:
            raise AssertionError("Pre-submit auth failure did not raise McpClientError")

    # 5. OAuth access_token handles missing access_token key without KeyError.
    broken_conn = SimpleNamespace(
        id="oauth-1",
        status="connected",
        access_expires_at=None,
        refresh_owner=None,
        refresh_expires_at=None,
        secrets_ciphertext="",
    )

    class _FakeDb:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def commit(self):
            return None

    with (
        patch.object(mcp_oauth, "get_session_factory", return_value=lambda: _FakeDb()),
        patch.object(
            mcp_oauth.repository, "get_connection", AsyncMock(return_value=broken_conn)
        ),
        patch.object(mcp_oauth.repository, "save_connection", AsyncMock()),
    ):
        try:
            asyncio.run(mcp_oauth.access_token(SimpleNamespace(id="srv-1"), build_settings()))
        except McpClientError as exc:
            assert exc.request_sent is False
            assert "reconnect" in str(exc).lower()
        else:
            raise AssertionError("Missing access_token did not raise McpClientError")


def main() -> None:
    test_integration_browser_redirects_stay_on_the_trusted_frontend()
    test_mcp_result_previews_and_pages_are_bounded_and_lossless()
    test_mcp_transport_keeps_complete_bounded_results()
    test_builtin_tool_summary_accepts_system_owner()
    test_tool_summary_projects_effective_public_access_and_mcp_policy()
    test_image_generation_is_a_bounded_approval_backed_builtin()
    test_image_options_respect_provider_limits()
    test_image_dimensions_reject_invalid_png_headers()
    test_image_tool_queue_freezes_its_model_configuration()
    test_image_provider_decodes_only_embedded_png()
    test_image_provider_updates_configured_resolution_extension()
    test_image_tool_scopes_model_and_stores_one_artifact()
    test_image_tool_honours_the_selected_model()
    test_artifact_filename_follows_the_request()
    test_image_tool_names_the_image_from_the_model_or_the_prompt()
    test_tool_ref_schema_requires_canonical_ids()
    test_effective_tool_access_matrix()
    test_automation_tool_context_preserves_run_identity()
    test_tool_authorization_applies_builtin_and_grant_rules()
    test_tool_schema_validation_closes_objects()
    test_tool_schema_validation_enforces_limits()
    test_tool_schema_rejects_defs_depth_bypass()
    test_tool_schema_rejects_legacy_definitions_property_bypass()
    test_artifact_tool_accepts_sandbox_sized_content()
    test_documents_skill_formal_legal_contract_is_versioned()
    test_builtin_skill_guides_are_frozen_and_read_only()
    test_normalize_mcp_url()
    test_mcp_adapter_marks_only_sent_writes_uncertain()
    test_mcp_error_unwrapping_policy_and_presubmit_auth()
    test_skill_runtime_capacity_requeues_instead_of_failing()
    test_execution_tools_preserve_uncertain_outcomes()
    test_agent_tools_preserve_deadlines()
    print("TOOLS_UNIT_OK")


if __name__ == "__main__":
    main()
