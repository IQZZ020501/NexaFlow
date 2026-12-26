"""Targeted coverage tests for Knowledge, Tools, MCP, OAuth, and LLM adapters.

Pure unit/mock tests (no external Postgres, Redis, Qdrant server, or network).
Run from ``backend/`` with:

    uv run --no-active python -m tests.tools.coverage_gaps
"""

import asyncio
import hashlib
import json
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpcore
import httpcore2
import httpx
import httpx2
import tests.support  # noqa: F401  (sets required env before app imports)
from fastapi import HTTPException
from jsonschema import Draft202012Validator
from openai import APIError
from qdrant_client.http.exceptions import UnexpectedResponse
from qdrant_client.http.models import Distance, VectorParams
from tests.support import settings as test_settings

from app.entities.defaults import utc_now
from app.entities.identity.user import User
from app.entities.knowledge import (
    CHUNK_INDEX_FAILED_STATUS,
    DOCUMENT_INDEX_FAILED_STATUS,
    DOCUMENT_PARSE_FAILED_STATUS,
    DOCUMENT_PARSED_STATUS,
    TASK_CANCELLED_STATUS,
    TASK_CANCELLING_STATUS,
    TASK_FAILED_STATUS,
    TASK_INDEX,
    TASK_PARSE,
    TASK_QUEUED_STATUS,
    TASK_RUNNING_STATUS,
    KnowledgeBase,
    KnowledgeDocument,
    KnowledgeDocumentChunk,
    KnowledgeTask,
)
from app.entities.mcp_oauth import McpOAuthAttempt, McpOAuthConnection
from app.entities.mcp_tasks import McpRemoteTask
from app.entities.models import RegisteredModel
from app.entities.tools import (
    Tool,
    ToolInvocation,
    ToolPolicy,
    ToolSnapshot,
    ToolSource,
    ToolVersion,
    validate_tool_json_schema,
)
from app.entities.tools.integrations import (
    IntegrationAuthorization,
    IntegrationConnection,
)
from app.ports.execution import ExecutionError, ExecutionNotStarted
from app.ports.integrations import IntegrationProviderError
from app.ports.llm import ModelProviderError, ModelProviderStatusError
from app.ports.mcp import McpCallResult, McpClientError, McpConnection, McpServerBusy
from app.ports.oauth import OAuthExchangeError
from app.ports.tools import ToolAdapterBusy, ToolInvocationContext, ToolRuntimeResult
from app.ports.vector_store import VectorChunk, VectorExclusions


def _fake_db() -> MagicMock:
    db = MagicMock()
    db.commit = AsyncMock()
    db.rollback = AsyncMock()
    db.flush = AsyncMock()
    db.expire_all = MagicMock()
    db.add = MagicMock()
    return db


def _fake_session_factory(db: MagicMock):
    @asynccontextmanager
    async def _ctx():
        yield db

    return lambda: _ctx()


def _make_user(user_id: str = "user-1", *, is_active: bool = True, is_admin: bool = False) -> User:
    return User(
        id=user_id,
        username=f"u_{user_id}",
        email=f"{user_id}@example.com",
        name="Test User",
        password_hash="x",
        is_global_admin=is_admin,
        is_active=is_active,
    )


def _make_kb(kb_id: str = "kb-1", workspace_id: str = "ws-1", embedding_model_id: str | None = "emb-1") -> KnowledgeBase:
    return KnowledgeBase(
        id=kb_id,
        workspace_id=workspace_id,
        name="Test KB",
        description="",
        status="active",
        embedding_model_id=embedding_model_id,
        reranker_model_id=None,
        created_by_user_id="user-1",
    )


def _make_doc(
    doc_id: str = "doc-1",
    kb_id: str = "kb-1",
    workspace_id: str = "ws-1",
    *,
    filename: str = "sample.pdf",
    status: str = DOCUMENT_PARSED_STATUS,
    meta: dict | None = None,
) -> KnowledgeDocument:
    return KnowledgeDocument(
        id=doc_id,
        workspace_id=workspace_id,
        knowledge_base_id=kb_id,
        filename=filename,
        content_type="application/pdf",
        storage_path=f"kb/{doc_id}.pdf",
        status=status,
        meta=dict(meta or {}),
        created_by_user_id="user-1",
    )


def _make_chunk(
    chunk_id: str = "chunk-1",
    doc_id: str = "doc-1",
    kb_id: str = "kb-1",
    workspace_id: str = "ws-1",
    *,
    chunk_index: int = 0,
    content: str = "hello world",
    kind: str = "text",
    status: str = "preview",
    vector_id: str | None = None,
    parent_id: str | None = None,
    meta: dict | None = None,
) -> KnowledgeDocumentChunk:
    return KnowledgeDocumentChunk(
        id=chunk_id,
        workspace_id=workspace_id,
        knowledge_base_id=kb_id,
        document_id=doc_id,
        parent_id=parent_id,
        chunk_index=chunk_index,
        content=content,
        search_text=content,
        kind=kind,
        status=status,
        vector_id=vector_id,
        meta=dict(meta or {}),
    )


def _make_tool_snapshot(**overrides) -> ToolSnapshot:
    base = {
        "schema_version": 1,
        "tool_id": "tool-1",
        "version_id": "ver-1",
        "source_id": "src-1",
        "kind": "builtin",
        "function_name": "test_tool",
        "display_name": "Test Tool",
        "description": "A test tool",
        "input_schema": {"type": "object", "properties": {"x": {"type": "string", "maxLength": 100}}, "additionalProperties": False},
        "output_schema": None,
        "definition_hash": "abc123",
        "policy_id": "pol-1",
        "policy_revision": 1,
        "bound_by_user_id": "user-1",
        "approval": "auto",
        "effect": "read",
        "allowed_access_sources": ("console", "public", "automation"),
        "workflow_callable": True,
        "parallel_safe": True,
        "execution_spec": {"builtin": "current_time"},
    }
    base.update(overrides)
    return ToolSnapshot(**base)


def _make_tool_context(**overrides) -> ToolInvocationContext:
    base = {
        "workspace_id": "ws-1",
        "origin": "agent",
        "root_run_id": "run-1",
        "run_id": "run-1",
        "invocation_id": "inv-1",
        "execution_user_id": "user-1",
        "access_source": "console",
        "deadline_at": utc_now() + timedelta(minutes=5),
        "idempotency_key": "idem-1",
        "resource_snapshot": {},
    }
    base.update(overrides)
    return ToolInvocationContext(**base)


# ---------------------------------------------------------------------------
# 1. app/ports/integrations.py
# ---------------------------------------------------------------------------


def test_ports_integrations_delegates() -> None:
    from app.ports import integrations as port

    async def run() -> None:
        settings = test_settings()
        with (
            patch("app.adapters.integrations.client.authorization_url", return_value="https://auth.example") as m_auth,
            patch("app.adapters.integrations.client.register_public_client", new=AsyncMock(return_value="cid")) as m_reg,
            patch("app.adapters.integrations.cli.install", new=AsyncMock()) as m_inst,
            patch("app.adapters.integrations.cli.login", new=AsyncMock(return_value={"ok": True})) as m_login,
            patch("app.adapters.integrations.client.feishu_authorization", new=AsyncMock(return_value={"a": 1})) as m_feishu,
            patch("app.adapters.integrations.mailbox.verify", new=AsyncMock()) as m_verify,
            patch("app.adapters.integrations.cli.invoke", new=AsyncMock(return_value={"res": 1})) as m_invoke,
        ):
            assert port.authorization_url("dida", "c", "r", "s", "v", ["sc"]) == "https://auth.example"
            m_auth.assert_called_once()
            assert await port.register_public_client("dida", "r", ["sc"]) == "cid"
            m_reg.assert_awaited_once()
            await port.install_cli("dida", "ws-1", settings)
            m_inst.assert_awaited_once()
            assert await port.login_cli("github", "ws-1", settings, lambda x: x) == {"ok": True}
            m_login.assert_awaited_once()
            assert await port.feishu_authorization("start", {}) == {"a": 1}
            m_feishu.assert_awaited_once()
            await port.verify_mailbox({"email": "a@b.c"})
            m_verify.assert_awaited_once()
            res = await port.call_integration(
                "dida",
                "list",
                {},
                {},
                "req-1",
                settings=settings,
                timeout=10,
                write=False,
                check_connection=lambda: True,
            )
            assert res == {"res": 1}
            m_invoke.assert_awaited_once()

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 2. app/entities/tools/models.py
# ---------------------------------------------------------------------------


def test_entities_tools_models_validation() -> None:
    # ToolSnapshot invalid policy_revision and bound_by_user_id
    for bad in (
        {"policy_id": ""},
        {"policy_revision": 0},
        {"policy_revision": True},
        {"bound_by_user_id": "  "},
    ):
        try:
            _make_tool_snapshot(**bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"Expected ValueError for {bad}")

    # validate_tool_json_schema: non-serializable NaN
    try:
        validate_tool_json_schema({"type": "object", "default": float("nan")})
    except ValueError as exc:
        assert "JSON serializable" in str(exc)
    else:
        raise AssertionError("Expected JSON serializable error")

    # contains_reference inside list
    try:
        validate_tool_json_schema({"type": "object", "examples": [{"$ref": "#/x"}]})
    except ValueError as exc:
        assert "references" in str(exc)
    else:
        raise AssertionError("Expected references error")

    # nullable type list (valid) & invalid multi-type list & non-string type
    out = validate_tool_json_schema(
        {
            "type": "object",
            "properties": {
                "opt": {"type": ["string", "null"], "maxLength": 10},
                "arr": {
                    "type": "array",
                    "maxItems": 5,
                    "items": {"type": "string", "maxLength": 20},
                },
            },
        }
    )
    assert out["additionalProperties"] is False

    for bad_schema, expected in (
        ({"type": "object", "properties": {"a": {"type": ["string", "integer"]}}}, "explicit JSON type"),
        ({"type": "object", "properties": {"a": {"type": 123}}}, "explicit JSON type"),
        ({"type": "object", "properties": "not-dict"}, "properties must be an object"),
        ({"type": "object", "properties": {"a": "not-schema"}}, "properties must contain schemas"),
        ({"type": "object", "properties": {"a": {"type": "array", "maxItems": 5, "items": "bad"}}}, "one item schema"),
        ({"type": "object", "required": "not-a-list"}, "Tool schema is invalid"),
    ):
        try:
            validate_tool_json_schema(bad_schema)
        except ValueError as exc:
            assert expected in str(exc), f"Expected {expected!r} in {exc}"
        else:
            raise AssertionError(f"Expected ValueError for {bad_schema}")

    # Trigger post-restriction encoded_size > MAX_TOOL_SCHEMA_BYTES by adding additionalProperties:false
    from app.entities.tools import models as tool_models

    base_schema = {
        "type": "object",
        "properties": {"a": {"type": "string", "maxLength": 10}},
    }
    raw_len = len(json.dumps(base_schema, separators=(",", ":"), sort_keys=True).encode("utf-8"))
    with patch.object(tool_models, "MAX_TOOL_SCHEMA_BYTES", raw_len + 5):
        try:
            validate_tool_json_schema(base_schema)
        except ValueError as exc:
            assert "too large" in str(exc)
        else:
            raise AssertionError("Expected post-restriction too large error")


# ---------------------------------------------------------------------------
# 3. app/domain/tools/runtime.py
# ---------------------------------------------------------------------------


def test_domain_tools_runtime_gaps() -> None:
    from app.domain.tools import runtime

    src = ToolSource(id="src-1", workspace_id="ws-1", kind="builtin", name="B")
    tool = Tool(id="tool-1", workspace_id="ws-1", source_id="src-1", kind="builtin", function_name="f")
    ver = ToolVersion(id="ver-1", workspace_id="ws-1", tool_id="tool-1", display_name="F", description="d")
    pol = ToolPolicy(id="pol-1", workspace_id="ws-1", tool_id="tool-1", tool_version_id="ver-1")

    # build_tool_snapshot mismatches (lines 79, 81, 83)
    for args in (
        (tool, replace(src, workspace_id="ws-2"), ver, pol),
        (tool, replace(src, id="src-2"), ver, pol),
        (tool, src, ver, replace(pol, tool_version_id="ver-2")),
    ):
        try:
            runtime.build_tool_snapshot(*args, bound_by_user_id="user-1")
        except ValueError:
            pass
        else:
            raise AssertionError("Expected build_tool_snapshot ValueError")

    # tool_snapshot_from_payload errors (lines 114, 122-123)
    for payload in ("not-a-dict", {"allowed_access_sources": ["console"], "unknown_field": 1}):
        try:
            runtime.tool_snapshot_from_payload(payload)
        except ValueError:
            pass
        else:
            raise AssertionError("Expected tool_snapshot_from_payload ValueError")

    # tool_input_size_limit for documents_skill (line 139)
    doc_snap = _make_tool_snapshot(
        function_name="documents_skill",
        input_schema={"type": "object", "properties": {"reference_docx_base64": {"type": "string", "maxLength": 100}}},
    )
    assert runtime.tool_input_size_limit(doc_snap) == runtime.MAX_DOCUMENT_TOOL_INPUT_BYTES

    # normalize_tool_arguments (lines 150, 159-160)
    assert runtime.normalize_tool_arguments("f", {}, "not-a-dict") == "not-a-dict"
    assert runtime.normalize_tool_arguments("f", {}, {"arguments": "{invalid-json"}) == {"arguments": "{invalid-json"}

    # validate_tool_arguments non-dict (line 172)
    snap = _make_tool_snapshot()
    try:
        runtime.validate_tool_arguments(snap, "not-a-dict")  # type: ignore[arg-type]
    except ValueError as exc:
        assert "object" in str(exc)
    else:
        raise AssertionError("Expected non-dict error")

    # _encoded_json non-JSON (line 221)
    try:
        runtime._encoded_json({"x": float("nan")}, 1000)
    except ValueError as exc:
        assert "valid JSON" in str(exc)
    else:
        raise AssertionError("Expected JSON error")

    # _validate_schema bad schema (lines 229-230)
    try:
        runtime._validate_schema({"type": 123}, {}, "bad")
    except ValueError as exc:
        assert "could not be resolved" in str(exc)
    else:
        raise AssertionError("Expected schema error")

    # schema_validation_error_detail with nested union & >6 leaves (lines 246-265)
    union_schema = {
        "anyOf": [
            {
                "anyOf": [
                    {"type": "object", "properties": {"a": {"type": "integer"}}, "required": ["a"]},
                    {"type": "object", "properties": {"b": {"type": "integer"}}, "required": ["b"]},
                    {"type": "object", "properties": {"c": {"type": "integer"}}, "required": ["c"]},
                    {"type": "object", "properties": {"d": {"type": "integer"}}, "required": ["d"]},
                ]
            },
            {"type": "object", "properties": {"e": {"type": "integer"}}, "required": ["e"]},
            {"type": "object", "properties": {"f": {"type": "integer"}}, "required": ["f"]},
            {"type": "object", "properties": {"g": {"type": "integer"}}, "required": ["g"]},
            {"type": "object", "properties": {"h": {"type": "integer"}}, "required": ["h"]},
        ]
    }
    validator = Draft202012Validator(union_schema)
    err = next(validator.iter_errors({"a": "wrong"}))
    path, msg = runtime.schema_validation_error_detail(err)
    assert path == "root"
    assert "does not match a supported shape" in msg

    # schema_validation_error_detail when nested context resolves to empty leaves
    fake_parent = SimpleNamespace(absolute_path=(), message="outer", context=[SimpleNamespace(absolute_path=(), message="inner", context=[])])
    # Normal non-empty leaf
    p2, m2 = runtime.schema_validation_error_detail(fake_parent)  # type: ignore[arg-type]
    assert p2 == "root" and "inner" in m2


# ---------------------------------------------------------------------------
# 4. app/adapters/llm/network.py
# ---------------------------------------------------------------------------


def test_adapters_llm_network_gaps() -> None:
    from app.adapters.llm import network

    # validate_member_connection: invalid bedrock region (line 97)
    try:
        network.validate_member_connection(
            "bedrock",
            {"aws_access_key_id": "k", "aws_secret_access_key": "s", "region_name": "INVALID_REGION"},
            {},
        )
    except ModelProviderError as exc:
        assert "Invalid Bedrock region" in str(exc)
    else:
        raise AssertionError("Expected invalid Bedrock region")

    # validate_member_connection: invalid endpoint URL (lines 123-125)
    for bad_url in ("http://user:pass@example.com/v1", "https://example.com:99999/v1"):
        try:
            network.validate_member_connection("openai", {"api_base": bad_url}, {})
        except ModelProviderError as exc:
            assert "Invalid member model endpoint" in str(exc)
        else:
            raise AssertionError(f"Expected invalid endpoint for {bad_url}")

    # _DeadlineStream: write, start_tls error closing stream, get_extra_info (lines 140, 147-149, 153)
    inner = MagicMock()
    inner.start_tls.side_effect = RuntimeError("tls failed")
    inner.get_extra_info.return_value = ("1.2.3.4", 443)
    budget = network.ResponseBudget(1024 * 1024, 60.0)
    ds = network._DeadlineStream(inner, budget)
    ds.write(b"abc", timeout=1.0)
    inner.write.assert_called_once()
    assert ds.get_extra_info("peername") == ("1.2.3.4", 443)
    try:
        ds.start_tls(None, "example.com", 1.0)
    except RuntimeError:
        inner.close.assert_called_once()
    else:
        raise AssertionError("Expected tls failure")

    # PublicSyncBackend: connect_tcp all fail (lines 177-179) & connect_unix_socket (line 182)
    sync_backend = network.PublicSyncBackend()
    sync_backend._backend = MagicMock()
    sync_backend._backend.connect_tcp.side_effect = httpcore.ConnectError("down")
    with patch.object(network, "public_addresses", return_value=("93.184.216.34",)):
        try:
            sync_backend.connect_tcp("example.com", 443)
        except httpcore.ConnectError:
            pass
        else:
            raise AssertionError("Expected ConnectError")
    try:
        sync_backend.connect_unix_socket("/tmp/x.sock")
    except httpcore.ConnectError:
        pass
    else:
        raise AssertionError("Expected Unix socket ConnectError")

    # PublicAsyncBackend: connect_tcp all fail (lines 200-202) & connect_unix_socket (line 205)
    async def run_async() -> None:
        async_backend = network.PublicAsyncBackend()
        async_backend._backend = MagicMock()
        async_backend._backend.connect_tcp = AsyncMock(side_effect=httpcore.ConnectError("down"))
        with patch.object(network, "public_addresses", return_value=("93.184.216.34",)):
            try:
                await async_backend.connect_tcp("example.com", 443)
            except httpcore.ConnectError:
                pass
            else:
                raise AssertionError("Expected async ConnectError")
        try:
            await async_backend.connect_unix_socket("/tmp/x.sock")
        except httpcore.ConnectError:
            pass
        else:
            raise AssertionError("Expected async Unix socket ConnectError")

    asyncio.run(run_async())


# ---------------------------------------------------------------------------
# 5. app/adapters/llm/speech_recording.py
# ---------------------------------------------------------------------------


def test_adapters_llm_speech_recording_gaps() -> None:
    from app.adapters.llm import speech_recording as sr

    pcm = bytes(320)
    with patch.object(sr, "supports_speech_model", return_value=True):
        # wenxin (line 45)
        url, opts = sr._request("model_wenxin_provider", "1537", {"api_key": "k", "api_base": "https://vop.baidu.com"}, pcm)
        assert url.endswith("/server_api") and opts["content"] == pcm

        # volcanic (line 51)
        url, opts = sr._request("model_volcanic_engine_provider", "volc.bigasr.auc_turbo", {"api_key": "k", "api_base": "https://openspeech.bytedance.com"}, pcm)
        assert "/recognize/flash" in url and opts["headers"]["X-Api-Key"] == "k"

        # aliyun non-token-plan (line 100)
        url, opts = sr._request("aliyun_bai_lian_model_provider", "qwen-audio", {"api_key": "k", "api_base": "https://dashscope.aliyuncs.com/compatible-mode/v1"}, pcm)
        assert url.endswith("/chat/completions")

        # azure (lines 116-119)
        url, opts = sr._request(
            "model_azure_provider",
            "whisper",
            {"api_key": "k", "azure_endpoint": "https://my.openai.azure.com", "api_version": "2024-02-01"},
            pcm,
        )
        assert "/openai/deployments/whisper/audio/transcriptions" in url
        assert opts["headers"]["api-key"] == "k"

    # _text variants (lines 129-135)
    assert sr._text("aliyun_bai_lian_model_provider", {"choices": [{"message": {"content": " hi "}}]}) == "hi"
    assert sr._text("model_wenxin_provider", {"result": [" wenxin "]}) == "wenxin"
    assert sr._text("model_volcanic_engine_provider", {"result": {"text": " volc "}}) == "volc"
    try:
        sr._text("model_openai_provider", {"text": 123})
    except ValueError:
        pass
    else:
        raise AssertionError("Expected ValueError for non-str transcript")

    # _transcribe error paths: content-encoding gzip (167), JSON list (184), HTTPError (201)
    async def run() -> None:
        class _FakeResp:
            def __init__(self, headers: dict, body: bytes, status_code: int = 200):
                self.headers = headers
                self._body = body
                self.status_code = status_code
                self.is_success = 200 <= status_code < 300

            async def aiter_bytes(self, _chunk_size=16384):
                yield self._body

        class _FakeClient:
            def __init__(self, resp=None, exc=None):
                self._resp = resp
                self._exc = exc

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return None

            @asynccontextmanager
            async def stream(self, *args, **kwargs):
                if self._exc:
                    raise self._exc
                yield self._resp

        with patch.object(sr, "supports_speech_model", return_value=True):
            # gzip encoding (line 167)
            with patch.object(sr.httpx, "AsyncClient", return_value=_FakeClient(_FakeResp({"content-encoding": "gzip"}, b"{}"))):
                try:
                    await sr._transcribe("model_openai_provider", "whisper-1", {"api_base": "https://api.example"}, pcm, 5.0)
                except ModelProviderError as exc:
                    assert "encoding" in str(exc)
                else:
                    raise AssertionError("Expected encoding error")

            # JSON list instead of dict (line 184)
            with patch.object(sr.httpx, "AsyncClient", return_value=_FakeClient(_FakeResp({}, b"[]"))):
                try:
                    await sr._transcribe("model_openai_provider", "whisper-1", {"api_base": "https://api.example"}, pcm, 5.0)
                except ModelProviderError as exc:
                    assert "invalid" in str(exc).lower()
                else:
                    raise AssertionError("Expected invalid response error")

            # httpx.ConnectError (line 201)
            with patch.object(sr.httpx, "AsyncClient", return_value=_FakeClient(exc=httpx.ConnectError("boom"))):
                try:
                    await sr._transcribe("model_openai_provider", "whisper-1", {"api_base": "https://api.example"}, pcm, 5.0)
                except ModelProviderError as exc:
                    assert "unavailable" in str(exc).lower()
                else:
                    raise AssertionError("Expected unavailable error")

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 6. app/adapters/llm/image.py
# ---------------------------------------------------------------------------


def test_adapters_llm_image_gaps() -> None:
    from app.adapters.llm import image as img

    settings = test_settings()

    def _model(provider="model_openai_provider", model_name="dall-e-2", meta=None):
        return RegisteredModel(
            id="m-1",
            workspace_id="ws-1",
            name="Test Image Model",
            provider=provider,
            model_name=model_name,
            model_type="IMAGE",
            created_by_user_id="u-1",
            meta=meta or {},
        )

    async def run() -> None:
        # Provider not openai-compatible (line 61)
        try:
            await img.generate_registered_image(_model(provider="model_anthropic_provider"), settings, "cat", "square")
        except ModelProviderError as exc:
            assert "OpenAI-compatible" in str(exc)
        else:
            raise AssertionError("Expected provider error")

        # Missing api_base (line 65)
        with patch.object(img, "_registered_model_credentials", return_value={"api_key": "k"}):
            try:
                await img.generate_registered_image(_model(), settings, "cat", "square")
            except ModelProviderError as exc:
                assert "incomplete" in str(exc)
            else:
                raise AssertionError("Expected incomplete credentials")

        # Blank model_name (line 68), invalid size (line 70), invalid resolution (line 72), dall-e-3 2K (line 97)
        with patch.object(img, "_registered_model_credentials", return_value={"api_key": "k", "api_base": "https://api.example/v1"}):
            for m, sz, res, msg in (
                (_model(model_name="   "), "square", "1K", "missing"),
                (_model(), "huge", "1K", "orientation"),
                (_model(), "square", "8K", "resolution"),
                (_model(model_name="dall-e-3"), "square", "2K", "only supports 1K"),
            ):
                try:
                    await img.generate_registered_image(m, settings, "cat", sz, res)
                except ModelProviderError as exc:
                    assert msg in str(exc), f"Expected {msg} in {exc}"
                else:
                    raise AssertionError(f"Expected error {msg}")

            # dall-e-2 path (line 105) + OpenAIError handling (line 168) + dynamic resolution (lines 236-240)
            req = httpx.Request("POST", "https://api.example/v1/images/generations")
            api_err = APIError("bad", request=req, body=None)

            class _FakeImages:
                @property
                def with_streaming_response(self):
                    return self

                def generate(self, **kwargs):
                    assert kwargs["size"] == "1024x1024"
                    assert kwargs["extra_body"]["image_size"] == "1K"
                    assert kwargs["extra_body"]["resolution"] == "1K"

                    class _CM:
                        async def __aenter__(self_inner):
                            raise api_err

                    return _CM()

            class _FakeClient:
                def __init__(self, **_kwargs):
                    self.images = _FakeImages()

                async def close(self):
                    raise RuntimeError("close err")

            model_with_extra = _model(
                model_name="dall-e-2",
                meta={"request_params": {"extra_body": {"image_size": "2K", "resolution": "2K"}}},
            )
            with patch.object(img, "AsyncOpenAI", _FakeClient):
                try:
                    await img.generate_registered_image(model_with_extra, settings, "cat", "landscape", "1K")
                except ModelProviderError:
                    pass
                else:
                    raise AssertionError("Expected ModelProviderError from OpenAIError")

            # Let background cleanup task run (hits _close_image_resources with response=None -> line 205 & error)
            await asyncio.sleep(0.02)

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 7. app/adapters/oauth/client.py
# ---------------------------------------------------------------------------


def test_adapters_oauth_client_gaps() -> None:
    from app.adapters.oauth import client as oauth_client

    async def run() -> None:
        # Invalid endpoint (line 22)
        for bad in (123, "https://example.com/bad path", "https://example.com/a\\b"):
            try:
                await oauth_client.validate_endpoint(bad)
            except OAuthExchangeError as exc:
                assert "Invalid OAuth endpoint" in str(exc)
            else:
                raise AssertionError(f"Expected invalid endpoint for {bad!r}")

        # Invalid port (lines 26-27)
        try:
            await oauth_client.validate_endpoint("https://example.com:99999/token")
        except OAuthExchangeError as exc:
            assert "port" in str(exc)
        else:
            raise AssertionError("Expected invalid port")

        # validate_mcp_destination error (lines 50-51)
        with patch.object(oauth_client, "validate_mcp_destination", new=AsyncMock(side_effect=McpClientError("blocked"))):
            try:
                await oauth_client.validate_endpoint("https://example.com/token")
            except OAuthExchangeError as exc:
                assert "disallowed" in str(exc)
            else:
                raise AssertionError("Expected disallowed endpoint")

        class _FakeStreamResp:
            def __init__(self, status_code: int, chunks: list[bytes]):
                self.status_code = status_code
                self._chunks = chunks

            async def aiter_bytes(self):
                for c in self._chunks:
                    yield c

        class _FakeHttp:
            def __init__(self, resp=None, exc=None):
                self._resp = resp
                self._exc = exc

            @asynccontextmanager
            async def stream(self, method, url, data=None, headers=None):
                self.last_data = data
                if self._exc:
                    raise self._exc
                yield self._resp

        @asynccontextmanager
        async def _factory(fake_http, **_kwargs):
            yield fake_http

        with patch.object(oauth_client, "validate_endpoint", new=AsyncMock(return_value=None)):
            # client_secret_basic (line 70) + success
            fh = _FakeHttp(_FakeStreamResp(200, [b'{"access_token":"t"}']))
            with patch.object(oauth_client, "_hardened_http_client_factory", side_effect=lambda **kw: _factory(fh, **kw)):
                res = await oauth_client.post(
                    "https://example.com/token",
                    {"grant_type": "client_credentials"},
                    client_auth="client_secret_basic",
                    client_id="cid",
                    client_secret="sec",
                )
                assert res == {"access_token": "t"}

            # client_secret_post (line 76) + oversized response (line 88)
            fh2 = _FakeHttp(_FakeStreamResp(200, [b"x" * (65 * 1024)]))
            with patch.object(oauth_client, "_hardened_http_client_factory", side_effect=lambda **kw: _factory(fh2, **kw)):
                try:
                    await oauth_client.post(
                        "https://example.com/token",
                        {"grant_type": "client_credentials"},
                        client_auth="client_secret_post",
                        client_id="cid",
                        client_secret="sec",
                    )
                except OAuthExchangeError as exc:
                    assert "limit" in str(exc)
                else:
                    raise AssertionError("Expected limit error")
                assert fh2.last_data["client_secret"] == "sec"

            # 200 with invalid JSON (lines 91-93 -> caught at 110-111)
            fh3 = _FakeHttp(_FakeStreamResp(200, [b"not-json"]))
            with patch.object(oauth_client, "_hardened_http_client_factory", side_effect=lambda **kw: _factory(fh3, **kw)):
                try:
                    await oauth_client.post("https://example.com/token", {})
                except OAuthExchangeError as exc:
                    assert "unavailable" in str(exc)
                else:
                    raise AssertionError("Expected error on 200 invalid JSON")

            # 400 with invalid JSON (line 94 -> 97)
            fh4 = _FakeHttp(_FakeStreamResp(400, [b"<html>err</html>"]))
            with patch.object(oauth_client, "_hardened_http_client_factory", side_effect=lambda **kw: _factory(fh4, **kw)):
                try:
                    await oauth_client.post("https://example.com/token", {})
                except OAuthExchangeError as exc:
                    assert "failed" in str(exc)
                else:
                    raise AssertionError("Expected error on 400 non-JSON")

            # 200 with JSON list instead of dict (line 104 -> 110)
            fh5 = _FakeHttp(_FakeStreamResp(200, [b"[1, 2]"]))
            with patch.object(oauth_client, "_hardened_http_client_factory", side_effect=lambda **kw: _factory(fh5, **kw)):
                try:
                    await oauth_client.post("https://example.com/token", {})
                except OAuthExchangeError:
                    pass
                else:
                    raise AssertionError("Expected error on list JSON")

            # ConnectError -> retryable=True (lines 108-109)
            fh6 = _FakeHttp(exc=httpx2.ConnectError("no route"))
            with patch.object(oauth_client, "_hardened_http_client_factory", side_effect=lambda **kw: _factory(fh6, **kw)):
                try:
                    await oauth_client.post("https://example.com/token", {})
                except OAuthExchangeError as exc:
                    assert exc.retryable is True
                else:
                    raise AssertionError("Expected retryable ConnectError")

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 8. app/adapters/mcp/client.py
# ---------------------------------------------------------------------------


def test_adapters_mcp_client_gaps() -> None:
    from app.adapters.mcp import client as mcp_mod

    settings = test_settings()

    async def run() -> None:
        # _PinnedNetworkBackend: empty addresses (80-81), failed connect (82), unix socket (90), sleep (93)
        empty_dest = mcp_mod.McpResolvedDestination(hostname="example.com", port=443, addresses=())
        p_empty = mcp_mod._PinnedNetworkBackend(empty_dest)
        try:
            await p_empty.connect_tcp("example.com", 443)
        except httpcore2.ConnectError as exc:
            assert "no addresses" in str(exc)
        else:
            raise AssertionError("Expected no addresses error")

        dest = mcp_mod.McpResolvedDestination(hostname="example.com", port=443, addresses=("93.184.216.34",))
        p_fail = mcp_mod._PinnedNetworkBackend(dest)
        p_fail._backend = MagicMock()
        p_fail._backend.connect_tcp = AsyncMock(side_effect=httpcore2.ConnectError("refused"))
        p_fail._backend.sleep = AsyncMock()
        try:
            await p_fail.connect_tcp("example.com", 443)
        except httpcore2.ConnectError as exc:
            assert "refused" in str(exc)
        else:
            raise AssertionError("Expected refused error")

        try:
            await p_fail.connect_unix_socket("/tmp/a.sock")
        except httpcore2.ConnectError:
            pass
        else:
            raise AssertionError("Expected unix socket error")

        await p_fail.sleep(0.0)
        p_fail._backend.sleep.assert_awaited_once()

        # _PublicNetworkBackend & public_http_transport (lines 110-114, 119, 123-125)
        transport = mcp_mod.public_http_transport()
        pub_backend = transport._pool._network_backend
        assert isinstance(pub_backend, mcp_mod._PublicNetworkBackend)
        await transport.aclose()

        with patch.object(mcp_mod, "_resolve_destination", new=AsyncMock(side_effect=McpClientError("blocked"))):
            try:
                await pub_backend.connect_tcp("127.0.0.1", 80)
            except httpcore2.ConnectError as exc:
                assert "resolved" in str(exc)
            else:
                raise AssertionError("Expected public connect error")

        with (
            patch.object(mcp_mod, "_resolve_destination", new=AsyncMock(return_value=dest)),
            patch.object(mcp_mod._PinnedNetworkBackend, "connect_tcp", new=AsyncMock(return_value="stream")) as m_tcp,
        ):
            assert await pub_backend.connect_tcp("example.com", 443) == "stream"
            m_tcp.assert_awaited_once()

        try:
            await pub_backend.connect_unix_socket("/tmp/b.sock")
        except httpcore2.ConnectError:
            pass
        else:
            raise AssertionError("Expected public unix socket error")

        # _OAuthTransport: replaced_tokens reuse (190-191) & non-401 (194) & _hardened_http_client_factory (215)
        inner_transport = MagicMock()
        inner_transport.aclose = AsyncMock()
        inner_transport.handle_async_request = AsyncMock(return_value=httpx2.Response(200))
        oauth_t = mcp_mod._OAuthTransport(inner_transport, AsyncMock(return_value="new-tok"))
        oauth_t.replaced_tokens = ("Bearer old-tok", "Bearer fresh-tok")
        req = httpx2.Request("GET", "https://example.com", headers={"Authorization": "Bearer old-tok"})
        resp = await oauth_t.handle_async_request(req)
        assert resp.status_code == 200
        assert req.headers["Authorization"] == "Bearer fresh-tok"
        await oauth_t.aclose()

        async with mcp_mod._hardened_http_client_factory(refresh_token=AsyncMock()) as hc:
            assert isinstance(hc._transport, mcp_mod._OAuthTransport)

        # _is_pre_send_connect_error with empty leaves (line 252)
        with patch.object(mcp_mod, "_exception_leaves", return_value=[]):
            assert mcp_mod._is_pre_send_connect_error(RuntimeError("x")) is False

        # _open_remote_client unwrapping nested McpClientError from ExceptionGroup (lines 338-339)
        conn = McpConnection(transport="streamable_http", url="https://example.com/mcp")
        nested_err = McpClientError("nested", request_sent=True)
        group_err = ExceptionGroup("eg", [nested_err])
        with (
            patch.object(mcp_mod, "validate_mcp_destination", new=AsyncMock(return_value=None)),
            patch.object(mcp_mod, "Client", side_effect=group_err),
        ):
            try:
                async with mcp_mod._open_remote_client(conn, settings, 5.0):
                    pass
            except McpClientError as exc:
                assert exc is nested_err and exc.request_sent is False
            else:
                raise AssertionError("Expected nested McpClientError")

        # mcp_client unsupported transport & nested McpClientError before entry (lines 380-382)
        bad_conn = McpConnection(transport="stdio", url="https://example.com/mcp")  # type: ignore[arg-type]
        try:
            async with mcp_mod.mcp_client(bad_conn, settings, 5.0):
                pass
        except McpClientError as exc:
            assert "Unsupported" in str(exc) and exc.request_sent is False
        else:
            raise AssertionError("Expected unsupported transport error")

        nested2 = McpClientError("nested2", request_sent=True)
        with patch.object(mcp_mod, "_open_remote_client", side_effect=ExceptionGroup("eg2", [nested2])):
            try:
                async with mcp_mod.mcp_client(conn, settings, 5.0):
                    pass
            except McpClientError as exc:
                assert exc is nested2 and exc.request_sent is False
            else:
                raise AssertionError("Expected nested2 McpClientError")

        # _call_in_run_session with url=None (line 522)
        try:
            await mcp_mod._call_in_run_session(McpConnection(transport="streamable_http", url=None), settings, "run-1", AsyncMock())
        except McpClientError as exc:
            assert "URL is required" in str(exc)
        else:
            raise AssertionError("Expected URL required error")

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 9. app/application/tools/remote_tasks.py
# ---------------------------------------------------------------------------


def test_application_tools_remote_tasks_gaps() -> None:
    from app.application.tools import remote_tasks as rt
    from app.ports.execution import ExecutionAttempt, ExecutionScope, execution_scope

    settings = test_settings()
    snap = _make_tool_snapshot(
        kind="mcp",
        execution_spec={
            "tool_name": "start_job",
            "long_task": {
                "status_tool": "check_job",
                "result_tool": "get_result",
                "poll_seconds": 0.01,
            },
        },
    )
    ctx = _make_tool_context()

    async def run() -> None:
        db = _fake_db()
        sf = _fake_session_factory(db)
        server = SimpleNamespace(id="srv-1", url="https://mcp.example", transport="streamable_http", network_policy="public")
        inv = ToolInvocation(id="inv-row-1", workspace_id="ws-1", tool_id="tool-1", tool_version_id="ver-1")

        # _owned when invocation is None (line 30)
        with patch.object(rt.repository, "owned_invocation", new=AsyncMock(return_value=None)):
            try:
                await rt._owned(db, snap, ctx, settings)
            except rt.RemoteTaskOwnershipLost:
                pass
            else:
                raise AssertionError("Expected RemoteTaskOwnershipLost")

        # _begin contract mismatch (line 67)
        existing_task = McpRemoteTask(
            id="rt-1",
            invocation_id="inv-row-1",
            workspace_id="ws-1",
            server_id="other-srv",
            server_binding="other",
            request_key="other-key",
            contract={},
            deadline_at=ctx.deadline_at,
            status="ready",
        )
        with (
            patch.object(rt, "get_session_factory", return_value=sf),
            patch.object(rt, "_owned", new=AsyncMock(return_value=(inv, server))),
            patch.object(rt.repository, "get", new=AsyncMock(return_value=existing_task)),
        ):
            try:
                await rt._begin(snap, ctx, settings)
            except McpClientError as exc:
                assert "identity does not match" in str(exc)
            else:
                raise AssertionError("Expected contract mismatch error")

        # _progress cancel_requested (line 91) & remote_id mismatch (line 97)
        cancelled_task = replace(existing_task, cancel_requested=True)
        with (
            patch.object(rt, "get_session_factory", return_value=sf),
            patch.object(rt, "_owned", new=AsyncMock(return_value=(inv, server))),
            patch.object(rt.repository, "by_id", new=AsyncMock(return_value=cancelled_task)),
        ):
            try:
                await rt._progress(snap, ctx, settings, existing_task, status="running")
            except rt.RemoteTaskOwnershipLost:
                pass
            else:
                raise AssertionError("Expected cancellation ownership lost")

        id_task = replace(existing_task, cancel_requested=False, remote_id="remote-A")
        with (
            patch.object(rt, "get_session_factory", return_value=sf),
            patch.object(rt, "_owned", new=AsyncMock(return_value=(inv, server))),
            patch.object(rt.repository, "by_id", new=AsyncMock(return_value=id_task)),
        ):
            try:
                await rt._progress(snap, ctx, settings, existing_task, remote_id="remote-B")
            except McpClientError as exc:
                assert "identity changed" in str(exc)
            else:
                raise AssertionError("Expected remote_id changed error")

        # _heartbeat loop (lines 120-122)
        calls = 0

        async def _sleep_once(_sec):
            nonlocal calls
            calls += 1
            if calls > 1:
                raise asyncio.CancelledError()

        with (
            patch.object(rt.asyncio, "sleep", side_effect=_sleep_once),
            patch.object(rt, "get_session_factory", return_value=sf),
            patch.object(rt, "_owned", new=AsyncMock(return_value=(inv, server))) as m_hb_owned,
        ):
            try:
                await rt._heartbeat(snap, ctx, settings)
            except asyncio.CancelledError:
                pass
            m_hb_owned.assert_awaited_once()

        # request_cancellation (lines 132, 134)
        ready_task = replace(existing_task, status="ready", remote_id=None)
        with (
            patch.object(rt, "get_session_factory", return_value=sf),
            patch.object(rt.repository, "by_id", new=AsyncMock(return_value=ready_task)),
            patch.object(rt.repository, "save", new=AsyncMock(return_value=ready_task)) as m_save,
        ):
            await rt.request_cancellation("rt-1", remote_id="rem-99")
            assert ready_task.remote_id == "rem-99"
            assert ready_task.status == "failed"
            m_save.assert_awaited_once()

        # _receipt errors (lines 144, 149-150)
        try:
            rt._receipt(McpCallResult(structured_content={}, content=[], is_error=True), existing_task)
        except McpClientError as exc:
            assert "returned an error" in str(exc)
        else:
            raise AssertionError("Expected _receipt error")

        try:
            rt._receipt(McpCallResult(structured_content={"bad": 1}, content=[], is_error=False), existing_task)
        except McpClientError:
            pass
        else:
            raise AssertionError("Expected parse_task_status error")

        # _drive: pre-send McpClientError reverts to ready (lines 179-186)
        task_ready = McpRemoteTask(
            id="rt-2",
            invocation_id="inv-row-1",
            workspace_id="ws-1",
            server_id="srv-1",
            server_binding="b",
            request_key="idem-1",
            contract=dict(snap.execution_spec["long_task"]),
            deadline_at=ctx.deadline_at,
            status="ready",
        )
        scope = ExecutionScope(workspace_id="ws-1", invocation_id="inv-1", attempt=ExecutionAttempt())
        tok = execution_scope.set(scope)
        try:
            async def _fake_progress(_s, _c, _st, t, *, status=None, remote_id=None, **_kw):
                return replace(t, status=status or t.status, remote_id=remote_id or t.remote_id)

            with (
                patch.object(rt, "_connection", new=AsyncMock(return_value=McpConnection(transport="streamable_http", url="https://x"))),
                patch.object(rt, "_progress", side_effect=_fake_progress),
                patch.object(rt, "call_mcp_tool", new=AsyncMock(side_effect=McpClientError("pre-send", request_sent=False))),
                patch.object(rt, "request_cancellation", new=AsyncMock()),
            ):
                try:
                    await rt._drive(snap, {}, ctx, settings, task_ready)
                except McpClientError:
                    assert scope.attempt.unconfirmed is False
                else:
                    raise AssertionError("Expected McpClientError")

            # _drive: submit returns is_error=True (lines 188-193)
            err_resp = McpCallResult(structured_content={"err": 1}, content=[], is_error=True)
            with (
                patch.object(rt, "_connection", new=AsyncMock(return_value=McpConnection(transport="streamable_http", url="https://x"))),
                patch.object(rt, "_progress", side_effect=_fake_progress),
                patch.object(rt, "call_mcp_tool", new=AsyncMock(return_value=err_resp)),
            ):
                got = await rt._drive(snap, {}, ctx, settings, task_ready)
                assert got is err_resp
                assert scope.attempt.unconfirmed is False

            # _drive: status failed -> returns failed McpCallResult (line 221)
            task_failed = replace(task_ready, status="failed", remote_id="rem-1")
            with (
                patch.object(rt, "_connection", new=AsyncMock(return_value=McpConnection(transport="streamable_http", url="https://x"))),
                patch.object(rt, "_progress", side_effect=_fake_progress),
            ):
                got_f = await rt._drive(snap, {}, ctx, settings, task_failed)
                assert got_f.is_error is True and got_f.structured_content["status"] == "failed"

            # _drive: succeeded result_tool returns non-succeeded state (line 247)
            task_succ = replace(task_ready, status="succeeded", remote_id="rem-1")
            non_term = McpCallResult(
                structured_content={"request_id": "idem-1", "task_id": "rem-1", "status": "running"},
                content=[],
                is_error=False,
            )
            with (
                patch.object(rt, "_connection", new=AsyncMock(return_value=McpConnection(transport="streamable_http", url="https://x"))),
                patch.object(rt, "_progress", side_effect=_fake_progress),
                patch.object(rt, "call_mcp_tool", new=AsyncMock(return_value=non_term)),
                patch.object(rt, "request_cancellation", new=AsyncMock()),
            ):
                try:
                    await rt._drive(snap, {}, ctx, settings, task_succ)
                except McpClientError as exc:
                    assert "not terminal" in str(exc)
                else:
                    raise AssertionError("Expected non-terminal result error")
        finally:
            execution_scope.reset(tok)

        # execute_remote_task when heartbeat fails first (line 283)
        async def _slow_drive(*_args):
            await asyncio.sleep(10)

        async def _failing_hb(*_args):
            raise rt.RemoteTaskOwnershipLost("lost")

        with (
            patch.object(rt, "_begin", new=AsyncMock(return_value=task_ready)),
            patch.object(rt, "_drive", side_effect=_slow_drive),
            patch.object(rt, "_heartbeat", side_effect=_failing_hb),
        ):
            try:
                await rt.execute_remote_task(snap, {}, ctx, settings)
            except rt.RemoteTaskOwnershipLost:
                pass
            else:
                raise AssertionError("Expected RemoteTaskOwnershipLost from heartbeat")

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 10. app/domain/tools/mcp/oauth.py
# ---------------------------------------------------------------------------


def test_domain_tools_mcp_oauth_gaps() -> None:
    from app.domain.tools.mcp import oauth as mcp_oauth

    settings = test_settings()
    server = SimpleNamespace(id="srv-1", workspace_id="ws-1", url="https://mcp.example", status="active", network_policy="public")
    actor = _make_user()

    async def run() -> None:
        db = _fake_db()
        sf = _fake_session_factory(db)

        # status when connection is None (line 86)
        with patch.object(mcp_oauth.repository, "get_connection", new=AsyncMock(return_value=None)):
            try:
                await mcp_oauth.status(db, server)
            except HTTPException as exc:
                assert exc.status_code == 404
            else:
                raise AssertionError("Expected 404")

        # authorize when connection is None (line 101)
        with patch.object(mcp_oauth.repository, "get_connection", new=AsyncMock(return_value=None)):
            try:
                await mcp_oauth.authorize(db, server, actor, settings)
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409")

        # authorize when client_auth_method != none and missing client_secret (line 109)
        conn_no_sec = McpOAuthConnection(
            id="oc-1",
            server_id="srv-1",
            status="disconnected",
            configuration={"client_auth_method": "client_secret_basic", "client_id": "cid", "resource": "https://mcp.example"},
            secrets_ciphertext=mcp_oauth._encrypt({}, settings),
        )
        with patch.object(mcp_oauth.repository, "get_connection", new=AsyncMock(return_value=conn_no_sec)):
            try:
                await mcp_oauth.authorize(db, server, actor, settings)
            except HTTPException as exc:
                assert exc.status_code == 422
            else:
                raise AssertionError("Expected 422")

        # _accept_tokens invalid metadata (line 190)
        try:
            mcp_oauth._accept_tokens(conn_no_sec, {"access_token": "tok", "token_type": "mac"}, {}, settings)
        except OAuthExchangeError:
            pass
        else:
            raise AssertionError("Expected invalid token metadata")

        # callback when attempt.status == "completed" (line 233)
        completed_attempt = McpOAuthAttempt(
            id="att-1",
            connection_id="oc-1",
            actor_id=actor.id,
            generation=conn_no_sec.generation,
            state_hash=hashlib.sha256(b"st").hexdigest(),
            status="completed",
            expires_at=utc_now() + timedelta(minutes=5),
        )
        with (
            patch.object(mcp_oauth.repository, "get_connection", new=AsyncMock(return_value=conn_no_sec)),
            patch.object(mcp_oauth.repository, "get_attempt", new=AsyncMock(return_value=completed_attempt)),
        ):
            res = await mcp_oauth.callback(db, server, actor, SimpleNamespace(state="st", code="c"), settings)
            assert res["status"] == "disconnected"

        # access_token: disconnected (line 325)
        with (
            patch.object(mcp_oauth, "get_session_factory", return_value=sf),
            patch.object(mcp_oauth.repository, "get_connection", new=AsyncMock(return_value=conn_no_sec)),
        ):
            try:
                await mcp_oauth.access_token(server, settings)
            except McpClientError:
                pass
            else:
                raise AssertionError("Expected disconnected error")

        # access_token: refreshing & expired (lines 329-332)
        conn_ref_exp = replace(conn_no_sec, status="refreshing", refresh_expires_at=utc_now() - timedelta(seconds=10))
        with (
            patch.object(mcp_oauth, "get_session_factory", return_value=sf),
            patch.object(mcp_oauth.repository, "get_connection", new=AsyncMock(return_value=conn_ref_exp)),
            patch.object(mcp_oauth.repository, "save_connection", new=AsyncMock(return_value=conn_ref_exp)),
        ):
            try:
                await mcp_oauth.access_token(server, settings)
            except McpClientError:
                assert conn_ref_exp.status == "reauthorization_required"
            else:
                raise AssertionError("Expected expired refresh error")

        # access_token: refreshing & still live -> 20 iterations -> McpServerBusy (lines 358, 360)
        conn_ref_live = replace(conn_no_sec, status="refreshing", refresh_expires_at=utc_now() + timedelta(seconds=30))
        with (
            patch.object(mcp_oauth, "get_session_factory", return_value=sf),
            patch.object(mcp_oauth.repository, "get_connection", new=AsyncMock(return_value=conn_ref_live)),
            patch.object(mcp_oauth.asyncio, "sleep", new=AsyncMock()),
        ):
            try:
                await mcp_oauth.access_token(server, settings)
            except McpServerBusy:
                pass
            else:
                raise AssertionError("Expected McpServerBusy")

        # access_token: refresh completes but latest changed -> _revoke_late_tokens (lines 379-380)
        conn_exp_tok = replace(
            conn_no_sec,
            status="connected",
            access_expires_at=utc_now() - timedelta(seconds=5),
            secrets_ciphertext=mcp_oauth._encrypt({"access_token": "old", "refresh_token": "ref", "client_secret": "s"}, settings),
        )
        conn_changed = replace(conn_exp_tok, generation=conn_exp_tok.generation + 1, status="disconnected")
        get_conn_seq = AsyncMock(side_effect=[conn_exp_tok, conn_changed, conn_changed])
        with (
            patch.object(mcp_oauth, "get_session_factory", return_value=sf),
            patch.object(mcp_oauth.repository, "get_connection", new=get_conn_seq),
            patch.object(mcp_oauth.repository, "save_connection", new=AsyncMock()),
            patch.object(mcp_oauth.repository, "queue_revocation", new=AsyncMock()) as m_qrev,
            patch.object(mcp_oauth, "_post", new=AsyncMock(return_value={"access_token": "new", "token_type": "bearer"})),
        ):
            try:
                await mcp_oauth.access_token(server, settings)
            except McpClientError:
                m_qrev.assert_awaited_once()
            else:
                raise AssertionError("Expected McpClientError on changed connection")

        # recover_revocations: max attempts exceeded (411-412), invalid_client (432-435), retryable failure (437-441)
        rev_max = SimpleNamespace(
            id="r-max",
            attempts=mcp_oauth.MAX_REVOCATION_ATTEMPTS,
            secrets_ciphertext=mcp_oauth._encrypt({"access_token": "a"}, settings),
            configuration={"revocation_endpoint": "https://auth/revoke", "client_auth_method": "none", "client_id": "c"},
        )
        rev_inv = SimpleNamespace(
            id="r-inv",
            attempts=0,
            next_attempt_at=utc_now(),
            secrets_ciphertext=mcp_oauth._encrypt({"refresh_token": "r"}, settings),
            configuration={"revocation_endpoint": "https://auth/revoke", "client_auth_method": "none", "client_id": "c"},
        )
        rev_retry = SimpleNamespace(
            id="r-ret",
            attempts=0,
            next_attempt_at=utc_now(),
            secrets_ciphertext=mcp_oauth._encrypt({"access_token": "a"}, settings),
            configuration={"revocation_endpoint": "https://auth/revoke", "client_auth_method": "none", "client_id": "c"},
        )
        post_side = AsyncMock(
            side_effect=[
                OAuthExchangeError("bad client", code="invalid_client"),
                OAuthExchangeError("temp", retryable=True),
            ]
        )
        with (
            patch.object(mcp_oauth, "get_session_factory", return_value=sf),
            patch.object(mcp_oauth.repository, "expire_attempts", new=AsyncMock()),
            patch.object(mcp_oauth.repository, "due_revocations", new=AsyncMock(return_value=[rev_max, rev_inv, rev_retry])),
            patch.object(mcp_oauth.repository, "delete_revocation", new=AsyncMock()) as m_del_rev,
            patch.object(mcp_oauth.repository, "retry_revocation", new=AsyncMock()) as m_ret_rev,
            patch.object(mcp_oauth, "_post", new=post_side),
        ):
            await mcp_oauth.recover_revocations(settings)
            assert m_del_rev.await_count == 2  # rev_max + rev_inv
            assert m_ret_rev.await_count >= 3  # initial claim x2 + retry rev_retry

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 11. app/domain/tools/integrations/service.py
# ---------------------------------------------------------------------------


def test_domain_tools_integrations_service_gaps() -> None:
    from app.domain.tools.integrations import service as integ

    settings = test_settings()
    actor = _make_user()

    # provider_definition unknown (line 39)
    try:
        integ.provider_definition("unknown_provider")
    except HTTPException as exc:
        assert exc.status_code == 404
    else:
        raise AssertionError("Expected 404")

    # accept_tokens validation errors (lines 338, 350, 356-359, 368, 374)
    dida_conn = IntegrationConnection(id="c-1", workspace_id="ws-1", user_id="user-1", provider="dida")
    feishu_conn = IntegrationConnection(id="c-2", workspace_id="ws-1", user_id="user-1", provider="feishu")
    for conn, resp, prev, expected in (
        (dida_conn, {"token_type": "mac", "access_token": "a"}, {}, "token_type"),
        (dida_conn, {"token_type": "bearer", "access_token": ""}, {}, "access_token"),
        (dida_conn, {"token_type": "bearer", "access_token": "a", "refresh_token": "r"}, {}, "client_id"),
        (feishu_conn, {"token_type": "bearer", "access_token": "a"}, {"brand": "feishu"}, "client_id"),
        (dida_conn, {"token_type": "bearer", "access_token": "a", "expires_in": True}, {}, "expires_in"),
    ):
        try:
            integ.accept_tokens(conn, resp, settings, prev)
        except IntegrationProviderError as exc:
            assert expected in (exc.reason or ""), f"Expected {expected} in {exc.reason}"
        else:
            raise AssertionError(f"Expected invalid token error for {expected}")

    # valid dida with refresh_token & client_id
    integ.accept_tokens(dida_conn, {"token_type": "bearer", "access_token": "a", "refresh_token": "r", "expires_in": 3600}, settings, {"client_id": "cid"})
    assert dida_conn.refreshable is True

    # grant_is_current for feishu with empty grant (line 845)
    assert integ.grant_is_current(feishu_conn, None, settings) is False
    assert integ.grant_is_current(feishu_conn, {}, settings) is False

    async def run() -> None:
        db = _fake_db()
        conn = IntegrationConnection(
            id="ic-1",
            workspace_id="ws-1",
            user_id=actor.id,
            provider="feishu",
            status="connected",
            generation=1,
            application_revision=0,
        )

        # reauthorize_feishu: ToolAdapterBusy -> 409, IntegrationProviderError -> 502 (lines 156-159)
        for err, code in (
            (ToolAdapterBusy("busy"), 409),
            (IntegrationProviderError("fail"), 502),
        ):
            with (
                patch.object(integ.repository, "connection", new=AsyncMock(return_value=conn)),
                patch.object(integ.repository, "clear_authorizations", new=AsyncMock()),
                patch.object(integ.repository, "save_authorization", new=AsyncMock()),
                patch.object(integ, "credentials", new=AsyncMock(side_effect=err)),
            ):
                try:
                    await integ.reauthorize_feishu(db, "ws-1", actor, settings)
                except HTTPException as exc:
                    assert exc.status_code == code
                else:
                    raise AssertionError(f"Expected HTTPException {code}")

        # _start_feishu: IntegrationProviderError -> 502 (168-169) & stale pending -> 409 (180)
        attempt = IntegrationAuthorization(
            connection_id=conn.id,
            state_hash="h",
            generation=1,
            status="registering",
            expires_at=utc_now() + timedelta(minutes=5),
        )
        with patch.object(integ.provider_api, "feishu_authorization", new=AsyncMock(side_effect=IntegrationProviderError("boom"))):
            try:
                await integ._start_feishu(db, attempt, "st", settings)
            except HTTPException as exc:
                assert exc.status_code == 502
            else:
                raise AssertionError("Expected 502")

        with (
            patch.object(integ.provider_api, "feishu_authorization", new=AsyncMock(return_value={"authorization": {"expires_in": 60, "poll_seconds": 5}, "credentials": {}})),
            patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=None)),
            patch.object(integ.repository, "authorization", new=AsyncMock(return_value=None)),
        ):
            try:
                await integ._start_feishu(db, attempt, "st", settings)
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409")

        # begin for cli_login provider when current/pending missing (line 268)
        with (
            patch.object(integ.workspaces, "lock_workspace", new=AsyncMock()),
            patch.object(integ.repository, "connection", new=AsyncMock(return_value=None)),
            patch.object(integ.repository, "save_connection", new=AsyncMock()),
            patch.object(integ.repository, "clear_authorizations", new=AsyncMock()),
            patch.object(integ.repository, "save_authorization", new=AsyncMock()),
            patch.object(integ.provider_api, "install_cli", new=AsyncMock()),
            patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=None)),
            patch.object(integ.repository, "authorization", new=AsyncMock(return_value=None)),
        ):
            try:
                await integ.begin(db, "ws-1", actor, "github", settings)
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409 on cancelled cli_login begin")

        # complete: cli_login pending (line 542)
        gh_conn = IntegrationConnection(id="gh-1", workspace_id="ws-1", user_id=actor.id, provider="github", status="disconnected", generation=1, application_revision=0)
        gh_att = IntegrationAuthorization(connection_id="gh-1", state_hash=hashlib.sha256(b"s1").hexdigest(), generation=1, status="pending", expires_at=utc_now() + timedelta(minutes=5))
        with (
            patch.object(integ.repository, "connection", new=AsyncMock(return_value=gh_conn)),
            patch.object(integ.repository, "authorization", new=AsyncMock(return_value=gh_att)),
        ):
            st = await integ.complete(db, "ws-1", actor, "github", SimpleNamespace(state="s1", code=None), settings)
            assert st["status"] == "disconnected"

        # complete: feishu renewal without expected_open_id (line 565)
        f_att = IntegrationAuthorization(
            connection_id=conn.id,
            state_hash=hashlib.sha256(b"s2").hexdigest(),
            generation=1,
            status="reauthorizing",
            secrets_ciphertext=integ.seal({}, settings),
            expires_at=utc_now() + timedelta(minutes=5),
            next_poll_at=utc_now() - timedelta(seconds=1),
        )
        with (
            patch.object(integ.repository, "connection", new=AsyncMock(return_value=conn)),
            patch.object(integ.repository, "authorization", new=AsyncMock(return_value=f_att)),
        ):
            try:
                await integ.complete(db, "ws-1", actor, "feishu", SimpleNamespace(state="s2", code=None), settings)
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409 on missing expected_open_id")

        # credentials: not connected (line 723)
        with patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=None)):
            try:
                await integ.credentials(db, "ic-1", "ws-1", actor.id, 1, settings)
            except IntegrationProviderError:
                pass
            else:
                raise AssertionError("Expected not installed error")

        # credentials: tencent_meeting missing profile (line 737) & busy refresh_owner (line 746)
        tm_rev = integ.cli_login.TENCENT_PROFILE_REVISION
        tm_empty = IntegrationConnection(
            id="tm-1", workspace_id="ws-1", user_id=actor.id, provider="tencent_meeting",
            status="connected", generation=1, application_revision=tm_rev,
            secrets_ciphertext=integ.seal({}, settings),
        )
        with patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=tm_empty)):
            try:
                await integ.credentials(db, "tm-1", "ws-1", actor.id, 1, settings)
            except IntegrationProviderError as exc:
                assert exc.unauthorized is True
            else:
                raise AssertionError("Expected unauthorized error")

        tm_busy = replace(
            tm_empty,
            secrets_ciphertext=integ.seal({"profile": "p"}, settings),
            refresh_owner="owner-1",
            refresh_expires_at=utc_now() + timedelta(seconds=60),
        )
        with patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=tm_busy)):
            try:
                await integ.credentials(db, "tm-1", "ws-1", actor.id, 1, settings)
            except ToolAdapterBusy:
                pass
            else:
                raise AssertionError("Expected ToolAdapterBusy for tencent_meeting")

        # credentials: OAuth busy refresh_owner (line 765)
        dida_exp = IntegrationConnection(
            id="d-1", workspace_id="ws-1", user_id=actor.id, provider="dida",
            status="connected", generation=1, application_revision=0,
            refreshable=True,
            access_expires_at=utc_now() - timedelta(seconds=10),
            secrets_ciphertext=integ.seal({"access_token": "a", "refresh_token": "r", "client_id": "cid"}, settings),
            refresh_owner="other",
            refresh_expires_at=utc_now() + timedelta(seconds=30),
        )
        with patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=dida_exp)):
            try:
                await integ.credentials(db, "d-1", "ws-1", actor.id, 1, settings)
            except ToolAdapterBusy:
                pass
            else:
                raise AssertionError("Expected ToolAdapterBusy for OAuth")

        # credentials: not refreshable -> marks reauthorization_required (lines 771-774)
        dida_noref = replace(dida_exp, refreshable=False, refresh_owner=None, refresh_expires_at=None)
        with (
            patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=dida_noref)),
            patch.object(integ.repository, "save_connection", new=AsyncMock()),
        ):
            try:
                await integ.credentials(db, "d-1", "ws-1", actor.id, 1, settings)
            except IntegrationProviderError as exc:
                assert exc.unauthorized is True and dida_noref.status == "reauthorization_required"
            else:
                raise AssertionError("Expected reauthorization_required")

        # credentials: dida refresh succeeds then changed -> rollback & reauthorization_required (lines 789, 802, 809-821)
        dida_ref = replace(dida_exp, refresh_owner=None, refresh_expires_at=None)
        dida_mismatch = replace(dida_ref, generation=2)
        with (
            patch.object(integ.repository, "connection_by_id", new=AsyncMock(side_effect=[dida_ref, dida_mismatch, dida_ref])),
            patch.object(integ.repository, "save_connection", new=AsyncMock()),
            patch.object(integ.provider_api, "exchange_tokens", new=AsyncMock(return_value={"access_token": "new", "token_type": "bearer"})),
        ):
            try:
                await integ.credentials(db, "d-1", "ws-1", actor.id, 1, settings)
            except IntegrationProviderError:
                assert dida_ref.status == "reauthorization_required"
            else:
                raise AssertionError("Expected changed authorization error")

        # release_profile: matching owner (lines 833-836)
        tm_rel = replace(tm_busy, refresh_owner="owner-1")
        with (
            patch.object(integ.repository, "connection_by_id", new=AsyncMock(return_value=tm_rel)),
            patch.object(integ.repository, "save_connection", new=AsyncMock()) as m_save,
        ):
            await integ.release_profile(db, "tm-1", 1, {"profile_owner": "owner-1", "profile": "updated"}, settings)
            assert tm_rel.refresh_owner is None
            m_save.assert_awaited_once()

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 12. app/application/tools/runtime/service.py
# ---------------------------------------------------------------------------


def test_application_tools_runtime_service_gaps() -> None:
    from app.application.tools.runtime import service as rt_svc

    settings = test_settings()
    ctx = _make_tool_context()

    async def run() -> None:
        db = _fake_db()
        sf = _fake_session_factory(db)

        # _network_approval_required: deny, prompt, allow (lines 79-88)
        policy = SimpleNamespace(rules=[])
        with (
            patch.object(rt_svc, "requested_domains", return_value=["bad.example"]),
            patch.object(rt_svc.network_repository, "get", new=AsyncMock(return_value=policy)),
            patch.object(rt_svc, "egress_decision", return_value="deny"),
        ):
            try:
                await rt_svc._network_approval_required(db, ctx, {"domains": ["bad.example"]})
            except ValueError as exc:
                assert "denied" in str(exc)
            else:
                raise AssertionError("Expected deny ValueError")

        with (
            patch.object(rt_svc, "requested_domains", return_value=["ask.example"]),
            patch.object(rt_svc.network_repository, "get", new=AsyncMock(return_value=policy)),
            patch.object(rt_svc, "egress_decision", return_value="prompt"),
        ):
            assert await rt_svc._network_approval_required(db, ctx, {"domains": ["ask.example"]}) is True

        fake_run = SimpleNamespace(workspace_id="ws-1", execution_user_id="user-1", access_source="console")
        with (
            patch.object(rt_svc, "requested_domains", return_value=["ok.example"]),
            patch.object(rt_svc.network_repository, "get", new=AsyncMock(return_value=policy)),
            patch.object(rt_svc, "egress_decision", return_value="allow"),
            patch.object(rt_svc.run_repository, "get_agent_run_by_id", new=AsyncMock(return_value=fake_run)),
            patch.object(rt_svc, "can_use_allowed_network", return_value=True),
        ):
            assert await rt_svc._network_approval_required(db, ctx, {"domains": ["ok.example"]}) is False

        # queue_tool_invocation for network_bash with non-agent origin (line 143)
        net_snap = _make_tool_snapshot(
            function_name="network_bash",
            execution_spec={"builtin": "network_bash"},
            input_schema={"type": "object", "properties": {"command": {"type": "string", "maxLength": 100}}, "additionalProperties": False},
        )
        try:
            await rt_svc.queue_tool_invocation(db, net_snap, {"command": "echo hi"}, replace(ctx, origin="workflow"))
        except ValueError as exc:
            assert "interactive Agent Run" in str(exc)
        else:
            raise AssertionError("Expected interactive Agent Run error")

        # _load_invocation_contract non-dict resource_snapshot (line 856)
        snap = _make_tool_snapshot()
        bad_inv = ToolInvocation(
            id="inv-1",
            workspace_id="ws-1",
            origin="agent",
            root_run_id="run-1",
            run_id="run-1",
            invocation_id="i-1",
            execution_user_id="user-1",
            access_source="console",
            tool_id="tool-1",
            tool_version_id="ver-1",
            idempotency_key="idem-1",
            policy_snapshot={
                "tool_snapshot": rt_svc.tool_snapshot_payload(snap),
                "deadline_at": (utc_now() + timedelta(minutes=5)).isoformat(),
                "resource_snapshot": "not-a-dict",
            },
        )
        try:
            rt_svc._load_invocation_contract(bad_inv)
        except ValueError as exc:
            assert "resource snapshot" in str(exc)
        else:
            raise AssertionError("Expected resource snapshot error")

        # _validate_live_state workflow_only called from agent (line 654)
        wf_only_snap = _make_tool_snapshot(execution_spec={"builtin": "x", "workflow_only": True})
        tool_ent = Tool(id="tool-1", workspace_id="ws-1", source_id="src-1", kind="builtin", function_name="test_tool", current_version_id="ver-1", status="active", availability="available")
        src_ent = ToolSource(id="src-1", workspace_id="ws-1", kind="builtin", name="B", status="active")
        ver_ent = ToolVersion(
            id="ver-1",
            workspace_id="ws-1",
            tool_id="tool-1",
            display_name=wf_only_snap.display_name,
            description=wf_only_snap.description,
            input_schema=dict(wf_only_snap.input_schema),
            output_schema=None,
            definition_hash=wf_only_snap.definition_hash,
            execution_spec=dict(wf_only_snap.execution_spec),
        )
        pol_ent = ToolPolicy(
            id=wf_only_snap.policy_id,
            workspace_id="ws-1",
            tool_id="tool-1",
            tool_version_id="ver-1",
            revision=wf_only_snap.policy_revision,
            definition_hash=wf_only_snap.definition_hash,
            approval=wf_only_snap.approval,
            effect=wf_only_snap.effect,
            allowed_access_sources=list(wf_only_snap.allowed_access_sources),
            workflow_callable=wf_only_snap.workflow_callable,
            parallel_safe=wf_only_snap.parallel_safe,
        )
        with (
            patch.object(rt_svc.tool_repository, "get_tool", new=AsyncMock(return_value=tool_ent)),
            patch.object(rt_svc.tool_repository, "get_tool_source", new=AsyncMock(return_value=src_ent)),
            patch.object(rt_svc.tool_repository, "get_tool_version", new=AsyncMock(return_value=ver_ent)),
            patch.object(rt_svc.tool_repository, "get_tool_policy", new=AsyncMock(return_value=pol_ent)),
        ):
            err_res, _srv = await rt_svc._validate_live_state(db, bad_inv, wf_only_snap)
            assert err_res is not None and err_res.error_code == "tool_not_agent_callable"

        # execute_tool_invocation: resource_wait retry_at in future (line 246)
        good_policy = {
            "tool_snapshot": rt_svc.tool_snapshot_payload(snap),
            "deadline_at": (utc_now() + timedelta(minutes=5)).isoformat(),
            "execution_timeout_seconds": 60.0,
            "resource_snapshot": {},
        }
        inv_wait = replace(
            bad_inv,
            status="queued",
            policy_snapshot=good_policy,
            resource_wait={
                "deadline_at": (utc_now() + timedelta(minutes=5)).isoformat(),
                "next_attempt_at": (utc_now() + timedelta(seconds=30)).isoformat(),
            },
        )
        with (
            patch.object(rt_svc, "get_session_factory", return_value=sf),
            patch.object(rt_svc.tool_repository, "get_tool_invocation_by_id", new=AsyncMock(return_value=inv_wait)),
        ):
            try:
                await rt_svc.execute_tool_invocation("inv-1", settings, "w-1")
            except rt_svc.ToolInvocationBusy:
                pass
            else:
                raise AssertionError("Expected ToolInvocationBusy")

        # execute_tool_invocation: resource_wait due -> clamps deadline from run (lines 254, 256-259)
        # + adapter raises ToolAdapterBusy with chained __cause__ (lines 442, 446-449, 462)
        inv_due = replace(
            inv_wait,
            resource_wait={
                "deadline_at": (utc_now() + timedelta(minutes=5)).isoformat(),
                "next_attempt_at": (utc_now() - timedelta(seconds=5)).isoformat(),
            },
        )
        root_cause = RuntimeError("capacity")
        root_cause.reason = "sandbox_pool"  # type: ignore[attr-defined]
        mid_cause = RuntimeError("mid")
        mid_cause.__cause__ = root_cause
        busy_exc = ToolAdapterBusy("busy")
        busy_exc.__cause__ = mid_cause

        busy_adapter = MagicMock()
        busy_adapter.kind = snap.kind
        busy_adapter.invoke = AsyncMock(side_effect=busy_exc)
        run_with_deadline = SimpleNamespace(execution_deadline_at=utc_now() + timedelta(seconds=120))

        with (
            patch.object(rt_svc, "get_session_factory", return_value=sf),
            patch.object(rt_svc.tool_repository, "get_tool_invocation_by_id", new=AsyncMock(return_value=inv_due)),
            patch.object(rt_svc.tool_repository, "get_tool_invocation", new=AsyncMock(return_value=inv_due)),
            patch.object(rt_svc.tool_repository, "refresh_tool_invocation_deadline", new=AsyncMock()),
            patch.object(rt_svc.tool_repository, "claim_tool_invocation", new=AsyncMock(return_value=inv_due)),
            patch.object(rt_svc.tool_repository, "owned_tool_invocation", new=AsyncMock(return_value=inv_due)),
            patch.object(rt_svc.tool_repository, "requeue_tool_invocation", new=AsyncMock()) as m_req,
            patch.object(rt_svc, "_validate_live_state", new=AsyncMock(return_value=(None, None))),
            patch("app.infra.db.repositories.agents.repository.get_agent_run_by_id", new=AsyncMock(return_value=run_with_deadline)),
        ):
            try:
                await rt_svc.execute_tool_invocation("inv-1", settings, "w-1", adapter=busy_adapter)
            except rt_svc.ToolInvocationBusy:
                m_req.assert_awaited_once()
            else:
                raise AssertionError("Expected ToolInvocationBusy after requeue")

        # Also cover wait_deadline clamp when invocation.resource_wait is empty (lines 442, 446-449)
        inv_empty_wait = replace(inv_due, resource_wait={})
        with (
            patch.object(rt_svc, "get_session_factory", return_value=sf),
            patch.object(rt_svc.tool_repository, "get_tool_invocation_by_id", new=AsyncMock(return_value=inv_empty_wait)),
            patch.object(rt_svc.tool_repository, "get_tool_invocation", new=AsyncMock(return_value=inv_empty_wait)),
            patch.object(rt_svc.tool_repository, "claim_tool_invocation", new=AsyncMock(return_value=inv_empty_wait)),
            patch.object(rt_svc.tool_repository, "owned_tool_invocation", new=AsyncMock(return_value=inv_empty_wait)),
            patch.object(rt_svc.tool_repository, "requeue_tool_invocation", new=AsyncMock()),
            patch.object(rt_svc, "_validate_live_state", new=AsyncMock(return_value=(None, None))),
            patch("app.infra.db.repositories.agents.repository.get_agent_run_by_id", new=AsyncMock(return_value=run_with_deadline)),
        ):
            try:
                await rt_svc.execute_tool_invocation("inv-1", settings, "w-1", adapter=busy_adapter)
            except rt_svc.ToolInvocationBusy:
                pass
            else:
                raise AssertionError("Expected ToolInvocationBusy")

        # execute_tool_invocation: owned ok, stored is None (line 546) and saved is False (line 566)
        ok_adapter = MagicMock()
        ok_adapter.execute = AsyncMock(
            return_value=ToolRuntimeResult(
                ok=True, data={"a": 1}, summary="ok", error_code=None, error_message=None, outcome="confirmed", usage={}
            )
        )
        for stored_val, saved_val in ((None, False), (inv_empty_wait, False)):
            with (
                patch.object(rt_svc, "get_session_factory", return_value=sf),
                patch.object(rt_svc.tool_repository, "get_tool_invocation_by_id", new=AsyncMock(return_value=inv_empty_wait)),
                patch.object(rt_svc.tool_repository, "claim_tool_invocation", new=AsyncMock(return_value=inv_empty_wait)),
                patch.object(rt_svc.tool_repository, "owned_tool_invocation", new=AsyncMock(return_value=inv_empty_wait)),
                patch.object(rt_svc.tool_repository, "get_tool_invocation", new=AsyncMock(return_value=stored_val)),
                patch.object(rt_svc.tool_repository, "finalize_tool_invocation", new=AsyncMock(return_value=saved_val)),
                patch.object(rt_svc, "_validate_live_state", new=AsyncMock(return_value=(None, None))),
            ):
                res = await rt_svc.execute_tool_invocation("inv-1", settings, "w-1", adapter=ok_adapter)
                assert res.ok is False and res.error_code == "tool_result_not_persisted"

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 13. app/application/tools/runtime/adapters/shell.py
# ---------------------------------------------------------------------------


def test_application_tools_runtime_adapters_shell_gaps() -> None:
    from app.application.tools.runtime.adapters import shell as sh

    settings = test_settings()
    ctx = _make_tool_context(approval_required=False)

    async def run() -> None:
        db = _fake_db()
        sf = _fake_session_factory(db)

        # execution_enabled is False (line 34)
        disabled_settings = replace(settings, opensandbox_url="", opensandbox_api_key="")
        try:
            await sh.execute_shell(disabled_settings, {"command": "ls"}, ctx)
        except ExecutionNotStarted:
            pass
        else:
            raise AssertionError("Expected ExecutionNotStarted")

        fake_run = SimpleNamespace(
            workspace_id="ws-1",
            execution_user_id="user-1",
            access_source="console",
            status="running",
            tool_snapshots=({"execution_spec": {"builtin": "install_dependencies"}},),
            skill_snapshots=({"version_id": "sv-skip"},),
            application_snapshot={},
        )

        # network=True, approval_required=False, can_use_allowed_network=False (line 62)
        with (
            patch.object(sh, "get_session_factory", return_value=sf),
            patch.object(sh.runs, "get_agent_run_by_id", new=AsyncMock(return_value=fake_run)),
            patch.object(sh, "command_domains", return_value=["example.com"]),
            patch.object(sh, "can_use_allowed_network", return_value=False),
        ):
            try:
                await sh.execute_shell(settings, {"command": "curl x", "domains": ["example.com"]}, ctx, network=True)
            except ValueError as exc:
                assert "interactive approval" in str(exc)
            else:
                raise AssertionError("Expected network approval error")

        # workflow origin skips unlisted skill (line 80) + install_dependencies (lines 71, 74-75)
        # + invalid timeout_seconds (line 96) + expired deadline (line 104)
        wf_ctx = _make_tool_context(origin="workflow", resource_snapshot={"skill_version_ids": ["sv-other"]})
        with (
            patch.object(sh, "get_session_factory", return_value=sf),
            patch.object(sh.runs, "get_agent_run_by_id", new=AsyncMock(return_value=fake_run)),
            patch.object(sh, "installed_dependency_plans", new=AsyncMock(return_value=[("plan", "digest")])),
        ):
            try:
                await sh.execute_shell(settings, {"command": "ls", "timeout_seconds": 0}, wf_ctx)
            except ValueError as exc:
                assert "between 1 and 300" in str(exc)
            else:
                raise AssertionError("Expected timeout error")

            try:
                await sh.execute_shell(settings, {"command": "ls"}, replace(wf_ctx, deadline_at=utc_now() + timedelta(seconds=2)))
            except ValueError as exc:
                assert "deadline expired" in str(exc)
            else:
                raise AssertionError("Expected deadline expired error")

        # Platform errors: ok!=True (line 128), bad manifest (line 134), hash mismatch (line 153),
        # artifact ValueError -> warning (lines 175-177), workspace_reset=True (line 205)
        fake_platform = MagicMock()
        for resp_payload, read_bytes, expected_err in (
            ({"ok": False, "error": "boom"}, b"", "boom"),
            ({"ok": True, "exit_code": 0, "artifacts": "not-list"}, b"", "manifest"),
            (
                {
                    "ok": True,
                    "exit_code": 0,
                    "artifacts": [
                        {
                            "path": "/workspace/outputs/a.txt",
                            "relative_path": "a.txt",
                            "filename": "a.txt",
                            "sha256": "0" * 64,
                            "size_bytes": 5,
                        }
                    ],
                },
                b"hello",
                "content changed",
            ),
        ):
            fake_platform.execute = AsyncMock(return_value=resp_payload)
            fake_platform.read_session_file = AsyncMock(return_value=read_bytes)
            with (
                patch.object(sh, "get_session_factory", return_value=sf),
                patch.object(sh.runs, "get_agent_run_by_id", new=AsyncMock(return_value=fake_run)),
                patch.object(sh, "installed_dependency_plans", new=AsyncMock(return_value=[("p", "d")])),
                patch.object(sh, "build_execution_platform", return_value=fake_platform),
                patch.object(sh, "restore_skill_dependencies", new=AsyncMock(return_value=True)),
                patch.object(sh, "conversation_imports", new=AsyncMock(return_value=[])),
            ):
                try:
                    await sh.execute_shell(settings, {"command": "ls"}, wf_ctx)
                except ExecutionError as exc:
                    assert expected_err in str(exc)
                else:
                    raise AssertionError(f"Expected ExecutionError {expected_err}")

        # Artifact ValueError caught as warning + workspace_reset=True (lines 175-177, 205)
        content = b"hello"
        sha = hashlib.sha256(content).hexdigest()
        fake_platform.execute = AsyncMock(
            return_value={
                "ok": True,
                "exit_code": 0,
                "stdout": "ok",
                "stderr": "",
                "timed_out": False,
                "truncated": False,
                "workspace_reset": False,
                "artifacts": [
                    {
                        "path": "/workspace/outputs/a.txt",
                        "relative_path": "a.txt",
                        "filename": "a.txt",
                        "sha256": sha,
                        "size_bytes": len(content),
                    }
                ],
            }
        )
        fake_platform.read_session_file = AsyncMock(return_value=content)
        with (
            patch.object(sh, "get_session_factory", return_value=sf),
            patch.object(sh.runs, "get_agent_run_by_id", new=AsyncMock(return_value=fake_run)),
            patch.object(sh, "installed_dependency_plans", new=AsyncMock(return_value=[("p", "d")])),
            patch.object(sh, "build_execution_platform", return_value=fake_platform),
            patch.object(sh, "restore_skill_dependencies", new=AsyncMock(return_value=True)),
            patch.object(sh, "conversation_imports", new=AsyncMock(return_value=[])),
            patch.object(sh, "create_generated_artifact", new=AsyncMock(side_effect=ValueError("bad ext"))),
        ):
            res = await sh.execute_shell(settings, {"command": "ls"}, wf_ctx)
            assert res.ok is True
            assert res.data["workspace_reset"] is True
            assert any("Output omitted" in w for w in res.data["warnings"])

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 14. app/adapters/rag/vector_store.py
# ---------------------------------------------------------------------------


def test_adapters_rag_vector_store_gaps() -> None:
    from app.adapters.rag import vector_store as vs

    settings = test_settings()
    emb_model = RegisteredModel(id="e-1", workspace_id="ws-1", name="Emb", provider="model_openai_provider", model_name="text-embedding-3-small", model_type="EMBEDDING", created_by_user_id="user-1")

    # _ensure_collection cache eviction (line 91) + _configure_collection payload_schema index (line 174)
    fake_client = MagicMock()
    fake_client.collection_exists.return_value = True
    fake_client.get_collection.return_value = SimpleNamespace(
        config=SimpleNamespace(params=SimpleNamespace(vectors=VectorParams(size=3, distance=Distance.COSINE))),
        payload_schema={},
    )
    with patch.object(vs, "_COLLECTION_CACHE_LIMIT", 1):
        vs._collection_cache.clear()
        vs._ensure_collection(fake_client, "col-a", 3)
        vs._ensure_collection(fake_client, "col-b", 3)
        assert len(vs._collection_cache) == 1
        assert fake_client.create_payload_index.call_count == 2

    # query_vectors: UnexpectedResponse 404 (381-383) & 500 (384-393), ValueError not found (395-396) & other (397-406), non-dict payload skip (423)
    non_mem_settings = replace(settings, qdrant_url="http://qdrant.local:6333")
    with patch.object(vs, "_client", return_value=fake_client):
        # 404 -> returns []
        fake_client.query_points.side_effect = UnexpectedResponse(404, "Not Found", b"", {})
        assert vs.query_vectors(non_mem_settings, "kb-1", emb_model, "q", 5, query_embedding=[1.0, 0.0, 0.0], exclusions=VectorExclusions(document_ids=["d1"], point_ids=["p1"])) == []

        # 500 -> re-raises
        fake_client.query_points.side_effect = UnexpectedResponse(500, "Server Error", b"", {})
        try:
            vs.query_vectors(non_mem_settings, "kb-1", emb_model, "q", 5, query_embedding=[1.0, 0.0, 0.0])
        except UnexpectedResponse:
            pass
        else:
            raise AssertionError("Expected 500 UnexpectedResponse")

        # ValueError "not found" -> returns []
        fake_client.query_points.side_effect = ValueError("Collection not found")
        assert vs.query_vectors(non_mem_settings, "kb-1", emb_model, "q", 5, query_embedding=[1.0, 0.0, 0.0]) == []

        # Other ValueError -> re-raises
        fake_client.query_points.side_effect = ValueError("dimension mismatch")
        try:
            vs.query_vectors(non_mem_settings, "kb-1", emb_model, "q", 5, query_embedding=[1.0, 0.0, 0.0])
        except ValueError:
            pass
        else:
            raise AssertionError("Expected ValueError")

        # Non-dict payload skipped (line 423)
        fake_client.query_points.side_effect = None
        fake_client.query_points.return_value = SimpleNamespace(
            points=[
                SimpleNamespace(score=0.9, payload="not-a-dict"),
                SimpleNamespace(score=0.9, payload={"chunk_id": "c-1"}),
            ]
        )
        hits = vs.query_vectors(non_mem_settings, "kb-1", emb_model, "q", 5, query_embedding=[1.0, 0.0, 0.0])
        assert len(hits) == 1 and hits[0].chunk_id == "c-1"

        # QdrantVectorStore.copy_vectors: invalid payload (476) & missing vector (479)
        store = vs.QdrantVectorStore(non_mem_settings)
        chunk = VectorChunk(id="c-1", document_id="doc-1", document_filename="a.txt", chunk_index=0, content="hi", document_metadata={})
        fake_client.retrieve.return_value = [SimpleNamespace(id="c-1", vector=[1.0], payload={"workspace_id": "other"})]
        try:
            store.copy_vectors("ws-1", "kb-src", "doc-1", "kb-dst", {"c-1": chunk})
        except ValueError as exc:
            assert "Invalid source" in str(exc)
        else:
            raise AssertionError("Expected Invalid source error")

        fake_client.retrieve.return_value = []
        try:
            store.copy_vectors("ws-1", "kb-src", "doc-1", "kb-dst", {"c-1": chunk})
        except ValueError as exc:
            assert "Missing source" in str(exc)
        else:
            raise AssertionError("Expected Missing source error")


# ---------------------------------------------------------------------------
# 15. app/domain/knowledge/documents/chunk_edit.py
# ---------------------------------------------------------------------------


def test_domain_knowledge_chunk_edit_gaps() -> None:
    from app.domain.knowledge.documents import chunk_edit as ce
    from app.schemas.knowledge.contracts import KnowledgeChunkEditRequest

    actor = _make_user()
    kb = _make_kb(embedding_model_id="emb-1")
    now = utc_now()
    doc = _make_doc(status="indexed", meta={"indexed_model_id": "emb-1"})
    doc.updated_at = now
    c1 = _make_chunk(chunk_id="c-1", chunk_index=0, content="first", vector_id="c-1")
    c2 = _make_chunk(chunk_id="c-2", chunk_index=1, content="second", vector_id="c-2")

    async def run() -> None:
        db = _fake_db()

        def _req(**kw):
            data = {"action": "update", "chunk_id": "c-1", "updated_at": now, "content": "updated"}
            data.update(kw)
            return KnowledgeChunkEditRequest(**data)

        # locked is None -> 404 (line 33)
        with patch.object(ce.repo, "lock_knowledge_base", new=AsyncMock(return_value=None)):
            try:
                await ce.edit_chunks(db, kb, doc.id, actor, _req())
            except HTTPException as exc:
                assert exc.status_code == 404
            else:
                raise AssertionError("Expected 404")

        # bad status / open task -> 409 (line 39)
        with (
            patch.object(ce.repo, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(ce, "require_knowledge_base_permission", new=AsyncMock()),
            patch.object(ce, "get_knowledge_document", new=AsyncMock(return_value=replace(doc, status="parsing"))),
        ):
            try:
                await ce.edit_chunks(db, kb, doc.id, actor, _req())
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409")

        # stale updated_at -> 409 (line 41)
        with (
            patch.object(ce.repo, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(ce, "require_knowledge_base_permission", new=AsyncMock()),
            patch.object(ce, "get_knowledge_document", new=AsyncMock(return_value=doc)),
            patch.object(ce, "get_conflicting_open_task", new=AsyncMock(return_value=None)),
        ):
            try:
                await ce.edit_chunks(db, kb, doc.id, actor, _req(updated_at=now - timedelta(seconds=5)))
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409 stale updated_at")

        async def _call_edit(chunks_list, req, *, doc_override=None, assets=None):
            with (
                patch.object(ce.repo, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
                patch.object(ce, "require_knowledge_base_permission", new=AsyncMock()),
                patch.object(ce, "get_knowledge_document", new=AsyncMock(return_value=doc_override or replace(doc))),
                patch.object(ce, "get_conflicting_open_task", new=AsyncMock(return_value=None)),
                patch.object(ce.files, "list_document_chunks", new=AsyncMock(return_value=list(chunks_list))),
                patch.object(ce.files, "list_chunk_assets", new=AsyncMock(return_value=assets or [])),
                patch.object(ce.files, "save_knowledge_document_chunk", new=AsyncMock()),
                patch.object(ce.files, "save_knowledge_document", new=AsyncMock()),
                patch.object(ce.files, "remove_chunk", new=AsyncMock()),
                patch.object(ce, "create_document_cleanup", new=AsyncMock()),
                patch.object(ce, "queue_knowledge_task", new=AsyncMock(return_value=SimpleNamespace(id="t-1"))),
                patch.object(ce, "record_audit_log"),
            ):
                return await ce.edit_chunks(db, kb, doc.id, actor, req)

        # chunk not found -> 404 (line 47)
        # delete last chunk -> 409 (line 55)
        # empty content -> 422 (line 62)
        # merge wrong next_id -> 409 (line 65)
        # merge qa chunk -> 409 (line 74)
        # edit qa with empty question -> 422 (lines 78-79)
        # split qa chunk -> 422 (line 85)
        # add qa with empty question -> 422 (line 87)
        # delete chunk with linked assets -> 409 (line 107)
        # indexed_model_id mismatch -> 409 (line 144)
        qa1 = _make_chunk(chunk_id="q-1", chunk_index=0, kind="qa", content="ans", meta={"question": "q?"})
        qa2 = _make_chunk(chunk_id="q-2", chunk_index=1, kind="qa", content="ans2", meta={"question": "q2?"})

        cases = [
            ([c1], _req(chunk_id="missing"), None, None, 404),
            ([c1], _req(action="delete", chunk_id="c-1"), None, None, 409),
            ([c1], _req(action="update", content="   "), None, None, 422),
            ([c1, c2], _req(action="merge", next_id="wrong"), None, None, 409),
            ([qa1, qa2], _req(action="merge", chunk_id="q-1", next_id="q-2"), None, None, 409),
            ([qa1], _req(action="update", chunk_id="q-1", content="new ans", question="   "), None, None, 422),
            ([qa1], _req(action="split", chunk_id="q-1", content="a", second="b", question="q?"), None, None, 422),
            ([qa1], _req(action="add", chunk_id="q-1", content="a", question="   "), None, None, 422),
            ([c1, c2], _req(action="delete", chunk_id="c-1"), None, [SimpleNamespace(id="a-1")], 409),
            ([c1], _req(action="update", content="new"), replace(doc, meta={"indexed_model_id": "other-emb"}), None, 409),
        ]
        for ch_list, req_obj, d_ov, assets, code in cases:
            try:
                await _call_edit(ch_list, req_obj, doc_override=d_ov, assets=assets)
            except HTTPException as exc:
                assert exc.status_code == code, f"Expected {code}, got {exc.status_code} ({exc.detail})"
            else:
                raise AssertionError(f"Expected HTTPException {code}")

        # Valid edit on qa chunk (line 80)
        tid = await _call_edit([replace(qa1)], _req(action="update", chunk_id="q-1", content="new ans", question="new q?"))
        assert tid == "t-1"

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 16. app/domain/knowledge/tasks/orchestration.py
# ---------------------------------------------------------------------------


def test_domain_knowledge_tasks_orchestration_gaps() -> None:
    from app.domain.knowledge.tasks import orchestration as orch

    actor = _make_user()
    kb = _make_kb()
    doc = _make_doc(status=DOCUMENT_PARSED_STATUS)

    async def run() -> None:
        db = _fake_db()

        # queue_knowledge_task: concurrent status change -> 409 (line 586)
        with (
            patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(orch, "get_knowledge_document", new=AsyncMock(return_value=replace(doc, status="parsing"))),
        ):
            try:
                await orch.queue_knowledge_task(db, kb, doc, TASK_PARSE, actor)
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409")

        # queue_knowledge_task: invalid task_type -> 422 (line 644)
        with (
            patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(orch, "get_conflicting_open_task", new=AsyncMock(return_value=None)),
        ):
            try:
                await orch.queue_knowledge_task(db, kb, None, "bogus_type", actor)
            except HTTPException as exc:
                assert exc.status_code == 422
            else:
                raise AssertionError("Expected 422")

        # retry_knowledge_task: TASK_INDEX with changed_chunk_ids (793, 815) & TASK_PARSE with recognize_scans (806)
        idx_task = KnowledgeTask(
            id="t-idx", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_INDEX, status=TASK_FAILED_STATUS, attempts=1, max_attempts=3,
            options={"changed_chunk_ids": ["c-1"]}, created_by_user_id=actor.id,
        )
        parse_task = KnowledgeTask(
            id="t-parse", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_PARSE, status=TASK_FAILED_STATUS, attempts=1, max_attempts=3,
            options={"recognize_scans": True}, created_by_user_id=actor.id,
        )
        for t in (idx_task, parse_task):
            d_copy = replace(doc)
            with (
                patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
                patch.object(orch.knowledge_base_repository, "get_knowledge_task_by_id", new=AsyncMock(return_value=t)),
                patch.object(orch, "get_conflicting_open_task", new=AsyncMock(return_value=None)),
                patch.object(orch, "get_knowledge_document", new=AsyncMock(return_value=d_copy)),
                patch.object(orch.knowledge_base_repository, "save_knowledge_document", new=AsyncMock()),
                patch.object(orch.knowledge_base_repository, "save_knowledge_task", new=AsyncMock()),
                patch.object(orch.knowledge_base_repository, "refresh_knowledge_task", new=AsyncMock(return_value=t)),
                patch.object(orch, "record_audit_log"),
            ):
                await orch.retry_knowledge_task(db, kb, t.id, actor)
        assert idx_task.options == {}
        assert parse_task.options["scan_user_id"] == actor.id

        # stop_knowledge_task: kb None (864), task None (871), terminal status (873), running + naive lease + TASK_INDEX + chunks (886-912), queued + TASK_PARSE
        with patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=None)):
            try:
                await orch.stop_knowledge_task(db, kb, "t-1", actor)
            except HTTPException as exc:
                assert exc.status_code == 404
            else:
                raise AssertionError("Expected 404")

        with (
            patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(orch.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=None)),
        ):
            try:
                await orch.stop_knowledge_task(db, kb, "t-1", actor)
            except HTTPException as exc:
                assert exc.status_code == 404
            else:
                raise AssertionError("Expected 404 task")

        done_task = KnowledgeTask(
            id="t-done", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_INDEX, status=TASK_FAILED_STATUS, created_by_user_id=actor.id,
        )
        with (
            patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(orch.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=done_task)),
        ):
            try:
                await orch.stop_knowledge_task(db, kb, "t-done", actor)
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409")

        running_idx = KnowledgeTask(
            id="t-run", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_INDEX, status=TASK_RUNNING_STATUS,
            lease_expires_at=datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=300),
            created_by_user_id=actor.id,
        )
        queued_parse = KnowledgeTask(
            id="t-q", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_PARSE, status=TASK_QUEUED_STATUS, created_by_user_id=actor.id,
        )
        ch = _make_chunk()
        for t in (running_idx, queued_parse):
            d_copy = replace(doc)
            with (
                patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
                patch.object(orch.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t)),
                patch.object(orch, "get_knowledge_document", new=AsyncMock(return_value=d_copy)),
                patch.object(orch.knowledge_base_repository, "save_knowledge_document", new=AsyncMock()),
                patch.object(orch.knowledge_base_repository, "list_document_chunks", new=AsyncMock(return_value=[ch])),
                patch.object(orch.knowledge_base_repository, "save_knowledge_document_chunk", new=AsyncMock()),
                patch.object(orch.knowledge_base_repository, "save_knowledge_task", new=AsyncMock()),
                patch.object(orch.knowledge_base_repository, "refresh_knowledge_task", new=AsyncMock(return_value=t)),
                patch.object(orch, "record_audit_log"),
            ):
                await orch.stop_knowledge_task(db, kb, t.id, actor)
        assert running_idx.status == TASK_CANCELLING_STATUS
        assert queued_parse.status == TASK_CANCELLED_STATUS
        assert ch.status == CHUNK_INDEX_FAILED_STATUS

        # delete_knowledge_tasks: kb None (954), task None (963), open task (973)
        with patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=None)):
            try:
                await orch.delete_knowledge_tasks(db, kb, ["t-1"], actor)
            except HTTPException as exc:
                assert exc.status_code == 404
            else:
                raise AssertionError("Expected 404")

        with (
            patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(orch.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=None)),
        ):
            try:
                await orch.delete_knowledge_tasks(db, kb, ["t-1"], actor)
            except HTTPException as exc:
                assert exc.status_code == 404
            else:
                raise AssertionError("Expected 404")

        with (
            patch.object(orch.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=kb)),
            patch.object(orch.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=running_idx)),
        ):
            try:
                await orch.delete_knowledge_tasks(db, kb, ["t-run"], actor)
            except HTTPException as exc:
                assert exc.status_code == 409
            else:
                raise AssertionError("Expected 409")

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 17. app/application/knowledge/retrieval/service.py
# ---------------------------------------------------------------------------


def test_application_knowledge_retrieval_service_gaps() -> None:
    from app.application.knowledge.retrieval import service as ret

    settings = test_settings()
    kb = _make_kb(embedding_model_id="emb-1")
    kb.reranker_model_id = "rerank-1"

    assert ret.normalized_cosine_similarity(None) is None

    async def run() -> None:
        db = _fake_db()

        # _query_candidates with query_vector & exclusions (line 88) and both False (line 103)
        with patch.object(ret, "query_vectors", return_value=["v1"]) as m_qv:
            v, k = await ret._query_candidates(
                db, kb, "q", 5, True, False, object(), None, settings,
                query_vector=[0.1, 0.2], exclusions=VectorExclusions(document_ids=["d1"], point_ids=[]),
            )
            assert v == ["v1"] and k == []
            m_qv.assert_called_once()

        assert await ret._query_candidates(db, kb, "q", 5, False, False, None, None, settings) == ([], [])

        # _rerank_hits empty hits (line 112) & apply_rerank_results returns None (line 139)
        assert await ret._rerank_hits(db, kb, "q", [], settings) == ([], "skipped")

        ch = _make_chunk()
        fake_hit = (ch, SimpleNamespace(score=1.0))
        fake_reranker = MagicMock()
        fake_reranker.rerank.return_value = []
        with (
            patch.object(ret, "get_knowledge_model", new=AsyncMock(return_value=object())),
            patch.object(ret, "build_reranker", return_value=fake_reranker),
            patch.object(ret, "apply_rerank_results", return_value=None),
        ):
            out_hits, status = await ret._rerank_hits(db, kb, "q", [fake_hit], settings)  # type: ignore[list-item]
            assert out_hits == [fake_hit] and status == "fallback"

        # precompute_query_vectors (lines 155-197)
        kb_no_emb = _make_kb("kb-0", embedding_model_id=None)
        kb_dup = _make_kb("kb-dup", embedding_model_id="emb-1")
        kb_err = _make_kb("kb-err", embedding_model_id="emb-err")
        kb_none = _make_kb("kb-none", embedding_model_id="emb-none")
        kb_fail_embed = _make_kb("kb-fe", embedding_model_id="emb-fe")

        # Empty result when no models resolve
        with patch.object(ret, "resolve_embedding_model", new=AsyncMock(return_value=None)):
            assert await ret.precompute_query_vectors(db, [kb_no_emb, kb_none], "q", settings) == {}

        m_ok = SimpleNamespace(id="emb-1")
        m_fe = SimpleNamespace(id="emb-fe")

        async def _resolve(_db, base, **_kw):
            if base.embedding_model_id == "emb-err":
                raise RuntimeError("boom")
            if base.embedding_model_id == "emb-none":
                return None
            if base.embedding_model_id == "emb-fe":
                return m_fe
            return m_ok

        def _build_emb(_settings, model):
            emb = MagicMock()
            if model is m_fe:
                emb.embed_query.side_effect = RuntimeError("embed fail")
            else:
                emb.embed_query.return_value = [0.5, 0.5]
            return emb

        with (
            patch.object(ret, "resolve_embedding_model", side_effect=_resolve),
            patch.object(ret, "build_embeddings", side_effect=_build_emb),
        ):
            vecs = await ret.precompute_query_vectors(
                db, [kb_no_emb, kb, kb_dup, kb_err, kb_none, kb_fail_embed], "hello", settings, user_id="u-1"
            )
            assert vecs == {"emb-1": [0.5, 0.5]}

        # knowledge_usage & _uses_knowledge (lines 542-557), including pagination (100 then 1)
        page1 = [SimpleNamespace(id=f"app-{i}", name=f"A{i}", app_type="workflow" if i == 0 else "agent") for i in range(100)]
        page2 = [SimpleNamespace(id="app-100", name="A100", app_type="workflow")]
        bmap1 = {app.id: ([kb.id] if app.id == "app-1" else []) for app in page1}
        bmap2 = {"app-100": []}
        graphs1 = {"app-0": {"nodes": [{"data": {"type": "knowledge", "config": {"knowledge_base_id": kb.id}}}]}}
        graphs2 = {"app-100": {"nodes": [{"data": {"type": "knowledge", "config": {"knowledge_base_ids": [kb.id]}}}]}}

        with (
            patch.object(
                ret.usage,
                "usage_summary",
                new=AsyncMock(return_value={"queries": 1, "hits": 1, "average_ms": 10.0, "indexed_tokens": 100, "documents": [], "misses": []}),
            ),
            patch.object(ret.agents, "list_agents", new=AsyncMock(side_effect=[page1, page2])),
            patch.object(ret.agents, "list_binding_map", new=AsyncMock(side_effect=[bmap1, bmap2])),
            patch.object(ret.workflows, "list_draft_graphs", new=AsyncMock(side_effect=[graphs1, graphs2])),
        ):
            resp = await ret.knowledge_usage(db, kb, "user-1")
            linked_ids = [item.id for item in resp.applications]
            assert linked_ids == ["app-0", "app-1", "app-100"]

        assert ret._uses_knowledge({"nodes": [{"data": {"type": "other"}}]}, kb.id) is False

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 18. app/domain/knowledge/tasks/runner.py
# ---------------------------------------------------------------------------


def test_domain_knowledge_tasks_runner_gaps() -> None:
    from app.domain.knowledge.documents.parsing import (
        DocumentChunkDrafts,
        KnowledgePipelineError,
    )
    from app.domain.knowledge.tasks import runner as kr

    settings = test_settings()
    actor = _make_user()
    kb = _make_kb()
    doc = _make_doc(filename="scan.pdf", status=DOCUMENT_PARSED_STATUS)

    async def run() -> None:
        db = _fake_db()
        sf = _fake_session_factory(db)
        lease_lost = asyncio.Event()

        # persist_owned_knowledge_task_progress lease lost (line 128)
        t_owned = KnowledgeTask(id="t-1", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, task_type=TASK_PARSE, worker_task_id="w-1", created_by_user_id=actor.id)
        with patch.object(kr.knowledge_base_repository, "update_owned_knowledge_task_progress", new=AsyncMock(return_value=False)):
            try:
                await kr.persist_owned_knowledge_task_progress(db, t_owned)
            except KnowledgePipelineError as exc:
                assert "lease was lost" in str(exc)
            else:
                raise AssertionError("Expected lease lost")

        # _scan_extractor (lines 197-223)
        t_scan = KnowledgeTask(
            id="t-scan", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_PARSE, options={"scan_user_id": "other-u", "recognize_scans": True}, created_by_user_id=actor.id,
        )
        # inactive / missing requester
        with patch.object(kr.user_repository, "get_user_by_id", new=AsyncMock(return_value=None)):
            try:
                await kr._scan_extractor(db, t_scan, kb, actor, settings, lease_lost)
            except KnowledgePipelineError as exc:
                assert "access denied" in str(exc)
            else:
                raise AssertionError("Expected access denied")

        # non-admin without membership
        with (
            patch.object(kr.user_repository, "get_user_by_id", new=AsyncMock(return_value=_make_user("other-u"))),
            patch.object(kr.workspace_repository, "get_workspace_membership", new=AsyncMock(return_value=None)),
        ):
            try:
                await kr._scan_extractor(db, t_scan, kb, actor, settings, lease_lost)
            except KnowledgePipelineError as exc:
                assert "access denied" in str(exc)
            else:
                raise AssertionError("Expected membership denied")

        # model is None -> recognize raises VISION_MODEL_REQUIRED_MESSAGE
        t_scan_self = replace(t_scan, options={"recognize_scans": True})
        with (
            patch.object(kr.workspace_repository, "get_workspace_membership", new=AsyncMock(return_value=object())),
            patch.object(kr, "require_knowledge_base_permission", new=AsyncMock()),
            patch.object(kr, "get_default_knowledge_model", new=AsyncMock(return_value=None)),
        ):
            rec_none = await kr._scan_extractor(db, t_scan_self, kb, actor, settings, lease_lost)
            try:
                rec_none("image/png", b"png")
            except KnowledgePipelineError:
                pass
            else:
                raise AssertionError("Expected vision model required")

        # model present -> success, no extractable text -> "", other ModelProviderError, generic Exception
        with (
            patch.object(kr.workspace_repository, "get_workspace_membership", new=AsyncMock(return_value=object())),
            patch.object(kr, "require_knowledge_base_permission", new=AsyncMock()),
            patch.object(kr, "get_default_knowledge_model", new=AsyncMock(return_value=object())),
        ):
            rec = await kr._scan_extractor(db, t_scan_self, kb, actor, settings, lease_lost)
            with patch.object(kr, "extract_image_text", return_value="ocr text"):
                assert rec("image/png", b"png") == "ocr text"
            with patch.object(kr, "extract_image_text", side_effect=ModelProviderError("Vision model returned no extractable text.")):
                assert rec("image/png", b"png") == ""
            with patch.object(kr, "extract_image_text", side_effect=ModelProviderError("bad provider")):
                try:
                    rec("image/png", b"png")
                except KnowledgePipelineError:
                    pass
                else:
                    raise AssertionError("Expected scan failed")
            with patch.object(kr, "extract_image_text", side_effect=RuntimeError("boom")):
                try:
                    rec("image/png", b"png")
                except KnowledgePipelineError:
                    pass
                else:
                    raise AssertionError("Expected scan failed on RuntimeError")

        # run_parse_task: recognize_scans on pdf (249) + eager cleanup error logged (310-311)
        d_pdf = replace(doc)
        with (
            patch.object(kr.knowledge_base_repository, "refresh_knowledge_document", new=AsyncMock(return_value=d_pdf)),
            patch.object(kr.knowledge_base_repository, "save_knowledge_document", new=AsyncMock()),
            patch.object(kr, "_scan_extractor", new=AsyncMock(return_value=lambda m, b: "")) as m_se,
            patch.object(kr, "extract_document_chunk_contents", new=AsyncMock(return_value=DocumentChunkDrafts(parents=[], children=[], assets=[], normalized_text=""))),
            patch.object(kr, "replace_document_chunks", new=AsyncMock(return_value=([], [], []))),
            patch.object(kr, "persist_owned_knowledge_task_progress", new=AsyncMock()),
            patch.object(kr, "record_audit_log"),
            patch.object(kr, "knowledge_object_storage", return_value=MagicMock()),
            patch.object(kr, "create_document_cleanup", new=AsyncMock(return_value="cln-1")),
            patch.object(kr, "run_knowledge_storage_cleanup", new=AsyncMock(side_effect=RuntimeError("cleanup err"))),
        ):
            await kr.run_parse_task(db, t_scan_self, kb, d_pdf, actor, settings, lease_lost)
            m_se.assert_awaited_once()

        # run_index_task: changed_chunk_ids mismatch (347)
        t_idx_chg = KnowledgeTask(
            id="t-idx-c", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_INDEX, options={"changed_chunk_ids": ["c-1", "c-missing"]}, created_by_user_id=actor.id,
        )
        emb = RegisteredModel(id="emb-1", workspace_id=kb.workspace_id, name="Emb", provider="model_openai_provider", model_name="e", model_type="EMBEDDING", created_by_user_id="user-1")
        with (
            patch.object(kr, "resolve_embedding_model", new=AsyncMock(return_value=emb)),
            patch.object(kr.knowledge_base_repository, "list_indexable_chunks", new=AsyncMock(return_value=[_make_chunk(chunk_id="c-1")])),
        ):
            try:
                await kr.run_index_task(db, t_idx_chg, kb, doc, actor, settings, lease_lost)
            except KnowledgePipelineError as exc:
                assert "Document changed" in str(exc)
            else:
                raise AssertionError("Expected changed during edit")

        # run_index_task: cooldown exceeds retry budget (427)
        t_idx_cool = KnowledgeTask(
            id="t-idx-cool", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_INDEX, options={}, created_by_user_id=actor.id,
        )
        ch1 = _make_chunk(chunk_id="c-1", doc_id=doc.id)
        with (
            patch.object(kr, "resolve_embedding_model", new=AsyncMock(return_value=emb)),
            patch.object(kr.knowledge_base_repository, "list_indexable_chunks", new=AsyncMock(return_value=[ch1])),
            patch.object(kr.knowledge_base_repository, "get_knowledge_document_by_id", new=AsyncMock(return_value=replace(doc))),
            patch.object(kr.knowledge_base_repository, "list_parent_chunks_by_ids", new=AsyncMock(return_value=[])),
            patch.object(kr.knowledge_base_repository, "save_knowledge_document_chunk", new=AsyncMock()),
            patch.object(kr.knowledge_base_repository, "refresh_knowledge_document", new=AsyncMock(return_value=replace(doc))),
            patch.object(kr.knowledge_base_repository, "save_knowledge_document", new=AsyncMock()),
            patch.object(kr, "persist_owned_knowledge_task_progress", new=AsyncMock()),
            patch.object(kr, "embedding_cooldown_seconds", new=AsyncMock(return_value=1000.0)),
        ):
            try:
                await kr.run_index_task(db, t_idx_cool, kb, doc, actor, settings, lease_lost)
            except ModelProviderStatusError as exc:
                assert exc.status_code == 429
            else:
                raise AssertionError("Expected 429 cooldown exceeded")

        # run_index_task: replacement lock_knowledge_base fails (496) & replacement_target unavailable (501)
        doc_rep = _make_doc(meta={"replaces_document_id": "prev-doc"})
        for lock_ret, prev_ret, expected_msg in (
            (None, None, "Knowledge base not found"),
            (kb, None, "Replacement target is unavailable"),
        ):
            with (
                patch.object(kr, "resolve_embedding_model", new=AsyncMock(return_value=emb)),
                patch.object(kr.knowledge_base_repository, "list_indexable_chunks", new=AsyncMock(return_value=[replace(ch1)])),
                patch.object(kr.knowledge_base_repository, "get_knowledge_document_by_id", new=AsyncMock(return_value=replace(doc_rep))),
                patch.object(kr.knowledge_base_repository, "list_parent_chunks_by_ids", new=AsyncMock(return_value=[])),
                patch.object(kr.knowledge_base_repository, "save_knowledge_document_chunk", new=AsyncMock()),
                patch.object(kr.knowledge_base_repository, "refresh_knowledge_document", new=AsyncMock(return_value=replace(doc_rep))),
                patch.object(kr.knowledge_base_repository, "save_knowledge_document", new=AsyncMock()),
                patch.object(kr.knowledge_base_repository, "mark_knowledge_document_chunks_indexed", new=AsyncMock()),
                patch.object(kr.knowledge_base_repository, "lock_knowledge_base", new=AsyncMock(return_value=lock_ret)),
                patch.object(kr, "replacement_target", new=AsyncMock(return_value=prev_ret)),
                patch.object(kr, "persist_owned_knowledge_task_progress", new=AsyncMock()),
                patch.object(kr, "embedding_cooldown_seconds", new=AsyncMock(return_value=0)),
                patch.object(kr, "upsert_vectors"),
            ):
                try:
                    await kr.run_index_task(db, t_idx_cool, kb, doc_rep, actor, settings, lease_lost)
                except KnowledgePipelineError as exc:
                    assert expected_msg in str(exc)
                else:
                    raise AssertionError(f"Expected {expected_msg}")

        # mark_knowledge_task_failed: already cancelled (555) & cancelling -> cancelled (557-564)
        t_cancelled = KnowledgeTask(id="t-c", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, task_type=TASK_PARSE, status=TASK_CANCELLED_STATUS, created_by_user_id=actor.id)
        with patch.object(kr.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t_cancelled)):
            await kr.mark_knowledge_task_failed(db, "t-c", "err")

        t_cancelling = KnowledgeTask(id="t-cg", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, task_type=TASK_PARSE, status=TASK_CANCELLING_STATUS, created_by_user_id=actor.id)
        with (
            patch.object(kr.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t_cancelling)),
            patch.object(kr.knowledge_base_repository, "save_knowledge_task", new=AsyncMock()),
        ):
            await kr.mark_knowledge_task_failed(db, "t-cg", "err")
            assert t_cancelling.status == TASK_CANCELLED_STATUS

        # mark_knowledge_task_cancelled: wrong worker_task_id (635-636), TASK_PARSE (637-649, 670-672), TASK_INDEX with chunks (650-672)
        t_c_parse = KnowledgeTask(
            id="t-cp", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_PARSE, status=TASK_CANCELLING_STATUS, worker_task_id="w-1", created_by_user_id=actor.id,
        )
        with patch.object(kr.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t_c_parse)):
            await kr.mark_knowledge_task_cancelled(db, "t-cp", worker_task_id="w-other")
            assert t_c_parse.status == TASK_CANCELLING_STATUS

        d_parse = replace(doc)
        with (
            patch.object(kr.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t_c_parse)),
            patch.object(kr.knowledge_base_repository, "get_knowledge_document_by_id", new=AsyncMock(return_value=d_parse)),
            patch.object(kr.knowledge_base_repository, "save_knowledge_document", new=AsyncMock()),
            patch.object(kr.knowledge_base_repository, "save_knowledge_task", new=AsyncMock()),
        ):
            await kr.mark_knowledge_task_cancelled(db, "t-cp", worker_task_id="w-1")
            assert t_c_parse.status == TASK_CANCELLED_STATUS
            assert d_parse.status == DOCUMENT_PARSE_FAILED_STATUS

        t_c_idx = KnowledgeTask(
            id="t-ci", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, document_id=doc.id,
            task_type=TASK_INDEX, status=TASK_CANCELLING_STATUS, worker_task_id="w-1", created_by_user_id=actor.id,
        )
        d_idx = replace(doc)
        ch_idx = _make_chunk()
        with (
            patch.object(kr.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t_c_idx)),
            patch.object(kr.knowledge_base_repository, "get_knowledge_document_by_id", new=AsyncMock(return_value=d_idx)),
            patch.object(kr.knowledge_base_repository, "get_knowledge_base_by_id", new=AsyncMock(return_value=kb)),
            patch.object(kr.knowledge_base_repository, "list_document_chunks", new=AsyncMock(return_value=[ch_idx])),
            patch.object(kr.knowledge_base_repository, "save_knowledge_document_chunk", new=AsyncMock()),
            patch.object(kr.knowledge_base_repository, "save_knowledge_document", new=AsyncMock()),
            patch.object(kr.knowledge_base_repository, "save_knowledge_task", new=AsyncMock()),
        ):
            await kr.mark_knowledge_task_cancelled(db, "t-ci", worker_task_id="w-1")
            assert d_idx.status == DOCUMENT_INDEX_FAILED_STATUS
            assert ch_idx.status == CHUNK_INDEX_FAILED_STATUS

        # run_knowledge_task: not claimed + CANCELLING (expired -> finished, live -> busy) (lines 736-740)
        t_exp_canc = KnowledgeTask(
            id="t-ec", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, task_type=TASK_PARSE,
            status=TASK_CANCELLING_STATUS, lease_expires_at=utc_now() - timedelta(seconds=10), created_by_user_id=actor.id,
        )
        with (
            patch.object(kr, "get_session_factory", return_value=sf),
            patch.object(kr.knowledge_base_repository, "claim_knowledge_task", new=AsyncMock(return_value=False)),
            patch.object(kr.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t_exp_canc)),
            patch.object(kr, "mark_knowledge_task_cancelled", new=AsyncMock()) as m_mc,
        ):
            assert await kr.run_knowledge_task("t-ec", settings) == kr.TASK_RUN_FINISHED
            m_mc.assert_awaited_once()

        t_live_canc = replace(t_exp_canc, lease_expires_at=utc_now() + timedelta(seconds=60))
        with (
            patch.object(kr, "get_session_factory", return_value=sf),
            patch.object(kr.knowledge_base_repository, "claim_knowledge_task", new=AsyncMock(return_value=False)),
            patch.object(kr.knowledge_base_repository, "lock_knowledge_task", new=AsyncMock(return_value=t_live_canc)),
        ):
            assert await kr.run_knowledge_task("t-ec", settings) == kr.TASK_RUN_BUSY

        # run_knowledge_task: claimed -> task missing (768), parse doc missing (782), unsupported type (812), lease_lost cancellation path (888-895)
        async def _noop_hb(*_args):
            await asyncio.sleep(10)

        # 768: task missing after claim
        with (
            patch.object(kr, "get_session_factory", return_value=sf),
            patch.object(kr.knowledge_base_repository, "claim_knowledge_task", new=AsyncMock(return_value=True)),
            patch.object(kr, "maintain_knowledge_task_lease", side_effect=_noop_hb),
            patch.object(kr.knowledge_base_repository, "get_knowledge_task_by_id", new=AsyncMock(return_value=None)),
            patch.object(kr, "mark_knowledge_task_failed", new=AsyncMock()) as m_fail,
        ):
            assert await kr.run_knowledge_task("t-miss", settings) == kr.TASK_RUN_FINISHED
            m_fail.assert_awaited_once()

        # 782: parse task with document=None
        t_parse_nodoc = KnowledgeTask(id="t-pn", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, task_type=TASK_PARSE, created_by_user_id=actor.id)
        with (
            patch.object(kr, "get_session_factory", return_value=sf),
            patch.object(kr.knowledge_base_repository, "claim_knowledge_task", new=AsyncMock(return_value=True)),
            patch.object(kr, "maintain_knowledge_task_lease", side_effect=_noop_hb),
            patch.object(kr.knowledge_base_repository, "get_knowledge_task_by_id", new=AsyncMock(return_value=t_parse_nodoc)),
            patch.object(kr, "get_task_scope", new=AsyncMock(return_value=(kb, actor, None))),
            patch.object(kr, "mark_knowledge_task_failed", new=AsyncMock()) as m_fail,
        ):
            assert await kr.run_knowledge_task("t-pn", settings) == kr.TASK_RUN_FINISHED
            m_fail.assert_awaited_once()

        # 812: unsupported task_type
        t_bad_type = KnowledgeTask(id="t-bt", workspace_id=kb.workspace_id, knowledge_base_id=kb.id, task_type="unknown", created_by_user_id=actor.id)
        with (
            patch.object(kr, "get_session_factory", return_value=sf),
            patch.object(kr.knowledge_base_repository, "claim_knowledge_task", new=AsyncMock(return_value=True)),
            patch.object(kr, "maintain_knowledge_task_lease", side_effect=_noop_hb),
            patch.object(kr.knowledge_base_repository, "get_knowledge_task_by_id", new=AsyncMock(return_value=t_bad_type)),
            patch.object(kr, "get_task_scope", new=AsyncMock(return_value=(kb, actor, None))),
            patch.object(kr, "mark_knowledge_task_failed", new=AsyncMock()) as m_fail,
        ):
            assert await kr.run_knowledge_task("t-bt", settings) == kr.TASK_RUN_FINISHED
            m_fail.assert_awaited_once()

        # 888-895: exception while lease_lost is set -> mark_knowledge_task_cancelled & return FINISHED
        async def _lose_lease(_tid, _wid, ev: asyncio.Event):
            ev.set()

        async def _scope_after_lease(*_args, **_kwargs):
            await asyncio.sleep(0)
            raise KnowledgePipelineError("lease lost")

        t_lost_after = replace(t_bad_type, status=TASK_CANCELLED_STATUS)
        with (
            patch.object(kr, "get_session_factory", return_value=sf),
            patch.object(kr.knowledge_base_repository, "claim_knowledge_task", new=AsyncMock(return_value=True)),
            patch.object(kr, "maintain_knowledge_task_lease", side_effect=_lose_lease),
            patch.object(kr.knowledge_base_repository, "get_knowledge_task_by_id", new=AsyncMock(side_effect=[t_bad_type, t_lost_after])),
            patch.object(kr, "get_task_scope", side_effect=_scope_after_lease),
            patch.object(kr, "mark_knowledge_task_cancelled", new=AsyncMock()) as m_mc2,
        ):
            assert await kr.run_knowledge_task("t-bt", settings) == kr.TASK_RUN_FINISHED
            m_mc2.assert_awaited_once()

    asyncio.run(run())


def main() -> None:
    test_ports_integrations_delegates()
    test_entities_tools_models_validation()
    test_domain_tools_runtime_gaps()
    test_adapters_llm_network_gaps()
    test_adapters_llm_speech_recording_gaps()
    test_adapters_llm_image_gaps()
    test_adapters_oauth_client_gaps()
    test_adapters_mcp_client_gaps()
    test_application_tools_remote_tasks_gaps()
    test_domain_tools_mcp_oauth_gaps()
    test_domain_tools_integrations_service_gaps()
    test_application_tools_runtime_service_gaps()
    test_application_tools_runtime_adapters_shell_gaps()
    test_adapters_rag_vector_store_gaps()
    test_domain_knowledge_chunk_edit_gaps()
    test_domain_knowledge_tasks_orchestration_gaps()
    test_application_knowledge_retrieval_service_gaps()
    test_domain_knowledge_tasks_runner_gaps()
    print("TOOLS_COVERAGE_GAPS_OK")


if __name__ == "__main__":
    main()
