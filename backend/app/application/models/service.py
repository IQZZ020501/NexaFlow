"""Model registry use cases.

Owns the model-management workflow (validation orchestration, audit
recording, DTO assembly) on top of the LLM capability helpers in
``app.application.models.registry``. The capability layer itself stays free of
business-domain, audit, and API-schema imports.
"""

import json

from fastapi import HTTPException, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.adapters.llm.credentials import legacy_credential_config
from app.adapters.llm.providers import PROVIDER_CATALOG
from app.application.models.registry import (
    ACTIVE_STATUS,
    DISABLED_STATUS,
    apply_model_credentials,
    credential_fields,
    member_connection_credentials,
    model_credential_entry,
    normalize_model_request_params,
    normalize_model_type,
    normalize_provider_credentials,
    provider_catalog_entry,
    provider_model_types,
    stored_model_credentials,
    test_registered_model,
    validate_provider_support,
    validate_provider_type,
    validate_status,
)
from app.domain.audit.services import record_audit_log
from app.domain.models.access import (
    can_manage_model,
    can_use_model,
    require_model_management,
)
from app.entities.identity.user import User
from app.entities.models import RegisteredModel
from app.infra.config.settings import Settings
from app.infra.db.repositories.governance.model_limits import MODEL_RATE_LIMITS_KEY
from app.infra.db.repositories.models import registry as model_repository
from app.infra.models.output import (
    CONTEXT_WINDOW_KEYS,
    DETECTED_CONTEXT_WINDOW_KEY,
    configured_context_window_tokens,
)
from app.infra.runtime.validation import normalize_name
from app.ports.llm import (
    DEFAULT_MODEL_REQUEST_PARAMS,
    MODEL_REQUEST_PARAMS_META_KEY,
    PUBLIC_ENDPOINT_POLICY,
    image_input_override,
)
from app.schemas.models.contracts import (
    BaseModelOptionResponse,
    ModelCredentialFieldResponse,
    ModelProviderCatalogResponse,
    ModelRateLimits,
    ModelTypeOptionResponse,
    RegisteredModelCreateRequest,
    RegisteredModelResponse,
    RegisteredModelUpdateRequest,
)


def _model_rate_limits(model_type: str, limits: ModelRateLimits | None) -> dict:
    if model_type != "LLM" and limits and (limits.rpm or limits.tpm):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Model rate limits are supported for LLMs.",
        )
    return limits.model_dump() if limits else {}


def _model_metadata(
    model_type: str,
    payload: RegisteredModelCreateRequest | RegisteredModelUpdateRequest,
    current: dict | None = None,
    *,
    reset_window: bool = False,
) -> dict:
    meta = dict(payload.meta if payload.meta is not None else (current or {}))
    if "context_window_tokens" in payload.model_fields_set or reset_window:
        # Clearing the override must also clear every older spelling.
        for key in CONTEXT_WINDOW_KEYS:
            meta.pop(key, None)
        if payload.context_window_tokens is not None:
            if model_type != "LLM":
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_CONTENT,
                    "Context window settings are supported for LLMs only.",
                )
            meta["context_window_tokens"] = payload.context_window_tokens
    elif current and payload.meta is not None:
        # Replacing unrelated metadata leaves the local model setting intact.
        meta.update({key: current[key] for key in CONTEXT_WINDOW_KEYS if key in current})
    return meta


def model_to_response(
    model: RegisteredModel, actor: User, workspace_role: str | None = None
) -> RegisteredModelResponse:
    config = model.credential_config or legacy_credential_config(
        model.provider_type,
        model.api_base,
    )
    hints = model.credential_secret_hints or (
        {"api_key": model.api_key_hint} if model.api_key_hint else {}
    )
    request_params = (model.meta or {}).get(
        MODEL_REQUEST_PARAMS_META_KEY,
        DEFAULT_MODEL_REQUEST_PARAMS,
    )
    configured_limits = (model.meta or {}).get(MODEL_RATE_LIMITS_KEY)
    return RegisteredModelResponse(
        id=model.id,
        workspace_id=model.workspace_id,
        visibility=model.visibility,
        can_manage=can_manage_model(model, actor.id, workspace_role),
        folder_id=model.folder_id,
        name=model.name,
        provider=model.provider,
        provider_type=model.provider_type,
        model_type=model.model_type,
        model_name=model.model_name,
        status=model.status,
        credential={**config, **hints},
        api_base=model.api_base,
        has_api_key=model.api_key_ciphertext is not None,
        api_key_hint=model.api_key_hint,
        meta=model.meta,
        request_params=request_params if isinstance(request_params, dict) else {},
        rate_limits=ModelRateLimits.model_validate(configured_limits or {}),
        image_inputs=image_input_override(model),
        context_window_tokens=(
            configured_context_window_tokens(model.meta or {})
            if model.model_type == "LLM"
            else None
        ),
        created_by_user_id=model.created_by_user_id,
        created_at=model.created_at,
        updated_at=model.updated_at,
    )


def list_provider_catalog(model_type: str | None = None) -> list[ModelProviderCatalogResponse]:
    normalized_type = normalize_model_type(model_type) if model_type else None
    entries = [
        model_credential_entry(entry, normalized_type) if normalized_type == "IMAGE" else entry
        for entry in PROVIDER_CATALOG
        if normalized_type is None or normalized_type in provider_model_types(entry)
    ]
    return [
        ModelProviderCatalogResponse(
            provider=entry["provider"],
            name=entry["name"],
            provider_type=entry["provider_type"],
            icon=entry.get("icon", ""),
            model_types=provider_model_types(entry),
            default_api_base=entry["default_api_base"],
            integration=entry["integration"],
        )
        for entry in entries
    ]


def list_model_types(provider: str) -> list[ModelTypeOptionResponse]:
    entry = provider_catalog_entry(provider)
    labels = {
        "LLM": "LLM",
        "VISION": "Vision",
        "EMBEDDING": "Embedding",
        "RERANKER": "Rerank",
        "IMAGE": "Image generation",
        "STT": "Speech to text",
    }
    return [
        ModelTypeOptionResponse(key=labels[item], value=item)
        for item in provider_model_types(entry)
    ]


def list_base_models(provider: str, model_type: str) -> list[BaseModelOptionResponse]:
    entry = provider_catalog_entry(provider)
    normalized_type = normalize_model_type(model_type)
    validate_provider_support(entry, normalized_type)
    return [BaseModelOptionResponse(**item) for item in entry["models"].get(normalized_type, [])]


def get_model_credential_form(
    provider: str, model_type: str | None = None,
) -> list[ModelCredentialFieldResponse]:
    normalized_type = normalize_model_type(model_type) if model_type else None
    entry = model_credential_entry(provider_catalog_entry(provider), normalized_type)
    return [ModelCredentialFieldResponse(**field) for field in credential_fields(entry)]


async def list_registered_models(
    db: AsyncSession,
    workspace_id: str,
    limit: int | None = None,
    offset: int = 0,
    folder_id: str | None = None,
    sort: str = "created_at",
    *,
    actor: User,
    workspace_role: str | None = None,
    visibility: str | None = None,
) -> list[RegisteredModelResponse]:
    models = await model_repository.list_registered_models(
        db,
        workspace_id,
        limit,
        offset,
        folder_id,
        sort,
        user_id=actor.id,
        visibility=visibility,
    )
    return [model_to_response(item, actor, workspace_role) for item in models]


async def get_registered_model(
    db: AsyncSession, workspace_id: str, model_id: str, actor: User
) -> RegisteredModel:
    model = await model_repository.get_registered_model_by_id(db, model_id)
    if (
        model is None
        or model.workspace_id != workspace_id
        or not can_use_model(model, actor.id)
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Model not found.")
    return model


async def assert_model_name_available(
    db: AsyncSession,
    workspace_id: str,
    name: str,
    excluded_model_id: str | None = None,
    *,
    visibility: str = "workspace",
    owner_id: str | None = None,
) -> None:
    if await model_repository.find_registered_model_id_by_name(
        db,
        workspace_id,
        name,
        excluded_model_id,
        visibility=visibility,
        owner_id=owner_id,
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "Model name already exists.")


async def create_registered_model(
    db: AsyncSession,
    workspace_id: str,
    payload: RegisteredModelCreateRequest,
    actor: User,
    settings: Settings,
    workspace_role: str | None = None,
) -> RegisteredModelResponse:
    # Preserve the shared default for older admin clients; the UI always sends
    # its explicit choice. Members default to their own personal catalog.
    visibility = payload.visibility or (
        "workspace"
        if workspace_role == "admin" or actor.is_global_admin
        else "personal"
    )
    if (
        visibility == "workspace"
        and workspace_role != "admin"
        and not actor.is_global_admin
    ):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "Workspace admin required to create shared models.",
        )
    name = normalize_name(payload.name)
    await assert_model_name_available(
        db, workspace_id, name, visibility=visibility, owner_id=actor.id
    )

    entry = provider_catalog_entry(payload.provider)
    provider_type = validate_provider_type(payload.provider_type)
    if provider_type != entry["provider_type"]:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid provider type for provider.")
    model_type = normalize_model_type(payload.model_type)
    validate_provider_support(entry, model_type)
    entry = model_credential_entry(entry, model_type)
    rate_limits = _model_rate_limits(model_type, payload.rate_limits)
    meta = _model_metadata(model_type, payload)
    raw_request_params = payload.request_params
    if (
        "request_params" not in payload.model_fields_set
        and model_type in {"LLM", "VISION"}
    ):
        raw_request_params = DEFAULT_MODEL_REQUEST_PARAMS
    request_params = normalize_model_request_params(
        raw_request_params,
        model_type,
    )
    config, secrets, hints, _ = normalize_provider_credentials(
        entry,
        payload.credential,
    )

    model_name = payload.model_name.strip()
    if not model_name:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Model name is required.",
        )
    if not actor.is_global_admin and provider_type == "bedrock" and (
        not secrets.get("aws_access_key_id") or not secrets.get("aws_secret_access_key")
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Bedrock models require explicit AWS credentials.",
        )
    restricted_connection = (
        not actor.is_global_admin and not settings.models_allow_private_networks
    )
    connection_credentials = {**config, **secrets}
    if restricted_connection:
        connection_credentials = await member_connection_credentials(
            provider_type, connection_credentials, request_params
        )
    # Only the configured endpoint can supply a detected deployment limit.
    meta.pop(DETECTED_CONTEXT_WINDOW_KEY, None)
    capabilities = await test_registered_model(
        provider_type,
        connection_credentials,
        model_name,
        model_type,
        request_params,
        timeout_seconds=settings.model_request_timeout_seconds,
        provider=payload.provider,
    )

    model = RegisteredModel(
        workspace_id=workspace_id,
        visibility=visibility,
        name=name,
        provider=payload.provider,
        provider_type=provider_type,
        api_base="",
        model_type=model_type,
        model_name=model_name,
        status=ACTIVE_STATUS,
        meta={
            **meta,
            MODEL_REQUEST_PARAMS_META_KEY: request_params,
            **capabilities,
            PUBLIC_ENDPOINT_POLICY: restricted_connection,
            MODEL_RATE_LIMITS_KEY: rate_limits,
            "image_inputs_override": payload.image_inputs if model_type == "LLM" else None,
        },
        created_by_user_id=actor.id,
    )
    apply_model_credentials(
        model,
        config,
        secrets,
        hints,
        settings,
        rewrite_secrets=True,
    )
    try:
        model = await model_repository.create_registered_model(db, model)
        record_audit_log(
            db,
            actor,
            "model.create",
            "model",
            model.id,
            model.name,
            {"provider": model.provider, "model_type": model.model_type, "model_name": model.model_name},
            workspace_id=workspace_id,
        )
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Model already exists.") from exc

    await model_repository.refresh_registered_model(db, model)
    return model_to_response(model, actor, workspace_role)


async def update_registered_model(
    db: AsyncSession,
    model: RegisteredModel,
    payload: RegisteredModelUpdateRequest,
    actor: User,
    settings: Settings,
    workspace_role: str | None = None,
) -> RegisteredModelResponse:
    require_model_management(model, actor.id, workspace_role)
    if payload.visibility is not None and payload.visibility != model.visibility:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Model visibility cannot be changed. Create a separate model instead.",
        )
    # An older client may send just the window inside meta. AliasChoices has
    # already extracted it, so this isn't a replacement of unrelated metadata.
    if payload.meta and all(key in CONTEXT_WINDOW_KEYS for key in payload.meta):
        payload = payload.model_copy(update={"meta": None})
    details = payload.model_dump(exclude_unset=True)
    name = normalize_name(payload.name) if payload.name is not None else model.name
    if name != model.name:
        await assert_model_name_available(
            db,
            model.workspace_id,
            name,
            model.id,
            visibility=model.visibility,
            owner_id=model.created_by_user_id,
        )

    local_changes: dict[str, str | int | None] = {}
    if payload.name is not None:
        local_changes["name"] = name
    if "context_window_tokens" in payload.model_fields_set:
        local_changes["context_window_tokens"] = payload.context_window_tokens
    if (
        local_changes
        and payload.meta is None
        and payload.model_fields_set - {"meta"} <= local_changes.keys()
    ):
        model.meta = _model_metadata(model.model_type, payload, model.meta)
        model.name = name
        return await _save_model_update(db, model, actor, local_changes, workspace_role)

    provider = payload.provider if payload.provider is not None else model.provider
    entry = provider_catalog_entry(provider)
    provider_type = (
        validate_provider_type(payload.provider_type)
        if payload.provider_type is not None
        else model.provider_type
    )
    if provider_type != entry["provider_type"]:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Invalid provider type for provider.")

    model_type = normalize_model_type(payload.model_type) if payload.model_type is not None else model.model_type
    validate_provider_support(entry, model_type)
    entry = model_credential_entry(entry, model_type)
    current_limits = (model.meta or {}).get(MODEL_RATE_LIMITS_KEY) or {}
    rate_limits = (
        _model_rate_limits(model_type, payload.rate_limits)
        if "rate_limits" in payload.model_fields_set or model_type != "LLM"
        else current_limits
    )
    raw_request_params = payload.request_params
    if raw_request_params is None:
        if model_type != model.model_type:
            raw_request_params = (
                DEFAULT_MODEL_REQUEST_PARAMS
                if model_type in {"LLM", "VISION"}
                else {}
            )
        else:
            raw_request_params = (model.meta or {}).get(
                MODEL_REQUEST_PARAMS_META_KEY,
                DEFAULT_MODEL_REQUEST_PARAMS
                if model_type in {"LLM", "VISION"}
                else {},
            )
    request_params = normalize_model_request_params(
        raw_request_params,
        model_type,
    )
    model_name = payload.model_name.strip() if payload.model_name is not None else model.model_name
    if not model_name:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Model name is required.",
        )

    provider_changed = provider != model.provider or provider_type != model.provider_type
    if model_type != model.model_type and "IMAGE" in (model_type, model.model_type):
        # A provider's image credentials may belong to another service entirely.
        provider_changed = True
    meta = _model_metadata(
        model_type,
        payload,
        model.meta,
        reset_window=(
            provider_changed
            or model_type != model.model_type
            or model_name != model.model_name
        ),
    )
    image_inputs = payload.image_inputs
    if (
        "image_inputs" not in payload.model_fields_set
        and not provider_changed
        and model_name == model.model_name
    ):
        image_inputs = image_input_override(model)
    if model_type != model.model_type and "STT" in (model_type, model.model_type):
        if await model_repository.agent_setting_model_in_use(db, model):
            raise HTTPException(
                status.HTTP_409_CONFLICT, "Cannot change the type of a model in use."
            )
        provider_changed = True
    if provider_changed:
        current_config: dict[str, str] = {}
        current_secrets: dict[str, str] = {}
        current_hints: dict[str, str] = {}
    else:
        try:
            current_config, current_secrets, current_hints = stored_model_credentials(
                model,
                settings,
            )
        except ValueError as exc:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Stored model credentials are invalid.",
            ) from exc
    config, secrets, hints, changed_secrets = normalize_provider_credentials(
        entry,
        payload.credential or {},
        current_config=current_config,
        current_secrets=current_secrets,
        current_hints=current_hints,
    )
    # Even a retired image model must be possible to disable. Re-enabling it
    # or changing its connection still goes through the provider checks.
    disabling_image = model_type == "IMAGE" and payload.status == DISABLED_STATUS
    # Compare JSON types too: Python considers True and 1 equal.
    current_params = (model.meta or {}).get(MODEL_REQUEST_PARAMS_META_KEY, {})
    if (
        (disabling_image or name != model.name or meta != (model.meta or {}))
        and not provider_changed
        and model_type == model.model_type
        and model_name == model.model_name
        and config == current_config
        and not changed_secrets
        and (disabling_image or payload.status in (None, model.status))
        and payload.meta is None
        and json.dumps(request_params, sort_keys=True) == json.dumps(current_params, sort_keys=True)
        and image_inputs == image_input_override(model)
        and all(
            rate_limits.get(key) == current_limits.get(key)
            for key in ModelRateLimits.model_fields
        )
    ):
        if disabling_image:
            model.status = DISABLED_STATUS
            local_changes["status"] = DISABLED_STATUS
        model.meta = meta
        model.name = name
        return await _save_model_update(db, model, actor, local_changes, workspace_role)

    if not actor.is_global_admin and provider_type == "bedrock" and (
        not secrets.get("aws_access_key_id") or not secrets.get("aws_secret_access_key")
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Bedrock models require explicit AWS credentials.",
        )
    restricted_connection = bool((model.meta or {}).get(PUBLIC_ENDPOINT_POLICY)) or (
        not actor.is_global_admin and not settings.models_allow_private_networks
    )
    connection_credentials = {**config, **secrets}
    if restricted_connection:
        connection_credentials = await member_connection_credentials(
            provider_type, connection_credentials, request_params
        )
    # Never carry over a previous endpoint's limit after a new connection test.
    meta.pop(DETECTED_CONTEXT_WINDOW_KEY, None)
    capabilities = await test_registered_model(
        provider_type,
        connection_credentials,
        model_name,
        model_type,
        request_params,
        timeout_seconds=settings.model_request_timeout_seconds,
        provider=provider,
    )

    model.name = name
    model.provider = provider
    model.provider_type = provider_type
    model.model_type = model_type
    model.model_name = model_name
    if payload.status is not None:
        model.status = validate_status(payload.status)
    model.meta = {
        **meta,
        MODEL_REQUEST_PARAMS_META_KEY: request_params,
        **capabilities,
        PUBLIC_ENDPOINT_POLICY: restricted_connection,
        MODEL_RATE_LIMITS_KEY: rate_limits,
        "image_inputs_override": image_inputs if model_type == "LLM" else None,
    }
    apply_model_credentials(
        model,
        config,
        secrets,
        hints,
        settings,
        rewrite_secrets=provider_changed or bool(changed_secrets),
    )

    if "credential" in details:
        details["credential"] = {
            "config_fields": sorted(config),
            "secret_fields_updated": sorted(changed_secrets),
        }
    if "request_params" in details:
        details["request_params"] = {"keys": sorted(request_params)}

    return await _save_model_update(db, model, actor, details, workspace_role)


async def _save_model_update(
    db: AsyncSession,
    model: RegisteredModel,
    actor: User,
    details: dict,
    workspace_role: str | None,
) -> RegisteredModelResponse:
    record_audit_log(
        db,
        actor,
        "model.update",
        "model",
        model.id,
        model.name,
        details,
        workspace_id=model.workspace_id,
    )

    try:
        model = await model_repository.save_registered_model(db, model)
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Model already exists.") from exc

    await model_repository.refresh_registered_model(db, model)
    return model_to_response(model, actor, workspace_role)


async def delete_registered_model(
    db: AsyncSession,
    model: RegisteredModel,
    actor: User,
    workspace_role: str | None = None,
) -> None:
    require_model_management(model, actor.id, workspace_role)
    if model.model_type in {"LLM", "STT"} and await model_repository.agent_setting_model_in_use(
        db, model
    ):
        raise HTTPException(status.HTTP_409_CONFLICT, "Model is in use.")
    record_audit_log(
        db,
        actor,
        "model.delete",
        "model",
        model.id,
        model.name,
        {"provider": model.provider, "model_type": model.model_type, "model_name": model.model_name},
        workspace_id=model.workspace_id,
    )
    try:
        await model_repository.delete_registered_model_by_id(db, model.id)
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "Model is in use.") from exc


__all__ = [
    "create_registered_model",
    "delete_registered_model",
    "get_model_credential_form",
    "get_registered_model",
    "list_base_models",
    "list_model_types",
    "list_provider_catalog",
    "list_registered_models",
    "model_to_response",
    "update_registered_model",
]
