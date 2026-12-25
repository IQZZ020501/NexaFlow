"""Per-Agent overrides and optional delegated model selection."""

from dataclasses import replace
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.domain.models.access import can_use_model, require_shared_model
from app.entities.models import RegisteredModel
from app.infra.db.repositories.models import registry as model_repository
from app.infra.models.output import normalize_output_parameters
from app.ports.llm import MODEL_REQUEST_PARAMS_META_KEY
from app.ports.speech import supports_speech_model

_REASONING_PROVIDERS = {"openai_compatible", "azure_openai"}
_PARAMETERS = ("temperature", "max_tokens", "reasoning_effort")


async def get_agent_model(
    db: AsyncSession,
    workspace_id: str,
    model_id: str,
    *,
    user_id: str | None = None,
    for_binding: bool = False,
) -> RegisteredModel:
    model = await model_repository.get_registered_model_by_id(
        db, model_id, for_binding=for_binding
    )
    if (
        model is None
        or model.workspace_id != workspace_id
        or not can_use_model(model, user_id)
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Agent model not found."
        )
    if model.model_type != "LLM":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "Agent model must be an LLM.",
        )
    if model.status != "active":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "Agent model is disabled."
        )
    return model


def _check_parameters(model: RegisteredModel, config: dict[str, Any]) -> None:
    if config.get("temperature") is None and config.get("reasoning_effort") is None:
        return
    if model.provider_type not in _REASONING_PROVIDERS:
        if config.get("reasoning_effort") is not None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "This model provider does not support reasoning effort.",
            )
        return
    # The OpenAI SDK wrapper would silently drop the temperature in this mode.
    name = model.model_name.lower()
    if (
        name.startswith("gpt-5")
        and "chat" not in name
        and config.get("temperature") is not None
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "This model does not support a temperature override.",
        )


async def get_agent_stt_model(
    db: AsyncSession,
    workspace_id: str,
    config: dict[str, Any],
    *,
    user_id: str | None,
    for_binding: bool = False,
) -> RegisteredModel:
    expected = {"REALTIME": "STT_REALTIME", "RECORDING": "STT"}.get(
        config.get("stt_type", "")
    )
    model_id = config.get("stt_model_id")
    model = (
        await model_repository.get_registered_model_by_id(
            db, model_id, for_binding=for_binding
        )
        if expected and model_id
        else None
    )
    if (
        model is None
        or model.workspace_id != workspace_id
        or model.model_type != expected
        or model.status != "active"
        or not can_use_model(model, user_id)
        or not supports_speech_model(model.provider, model.model_name, expected)
    ):
        raise HTTPException(422, "Speech recognition model unavailable.")
    return model


async def validate_agent_model_bindings(
    db: AsyncSession,
    model: RegisteredModel,
    config: dict[str, Any],
    *,
    user_id: str | None,
    shared: bool = False,
) -> None:
    # Validate voice on save/publish and use. Its availability never gates text chat.
    if config.get("stt_model_id"):
        speech = await get_agent_stt_model(
            db, model.workspace_id, config, user_id=user_id, for_binding=True
        )
        if shared:
            require_shared_model(speech)
    await validate_agent_model_settings(
        db, model, config, user_id=user_id, shared=shared
    )


async def validate_agent_model_settings(
    db: AsyncSession,
    model: RegisteredModel,
    config: dict[str, Any],
    *,
    user_id: str | None,
    shared: bool = False,
) -> RegisteredModel | None:
    _check_parameters(model, config)
    child_id = config.get("subagent_model_id")
    if not child_id:
        return None
    child = await get_agent_model(
        db, model.workspace_id, child_id, user_id=user_id, for_binding=True
    )
    if shared:
        require_shared_model(child)
    return child


def agent_model_parameters(snapshot: dict[str, Any]) -> dict[str, Any]:
    config = snapshot.get("configuration", {}).get("interaction_config", {})
    return {key: config[key] for key in _PARAMETERS if config.get(key) is not None}


def configured_agent_model(
    model: RegisteredModel, snapshot: dict[str, Any]
) -> RegisteredModel:
    """Apply the frozen options only after verifying the registered fingerprint."""
    overrides = agent_model_parameters(snapshot)
    if not overrides:
        return model
    _check_parameters(model, overrides)
    meta = model.meta or {}
    params = dict(meta.get(MODEL_REQUEST_PARAMS_META_KEY) or {})
    limit = overrides.pop("max_tokens", None)
    if limit is not None:
        # Respect all configured limits, including provider-specific nested keys.
        # The chat adapter and admission meter must see the same upper bound.
        params = normalize_output_parameters(
            model.provider_type, params, default=limit, ceiling=limit
        )
    for key in (
        "extra_body",
        "model_kwargs",
        "options",
        "generation_config",
        "inference_config",
        "inferenceConfig",
    ):
        nested = params.get(key)
        if isinstance(nested, dict):
            params[key] = {k: v for k, v in nested.items() if k not in overrides}
    if "reasoning_effort" in overrides and isinstance(params.get("reasoning"), dict):
        params.pop("reasoning_effort", None)
        params["reasoning"] = {
            **params["reasoning"],
            "effort": overrides.pop("reasoning_effort"),
        }
    params.update(overrides)
    return replace(model, meta={**meta, MODEL_REQUEST_PARAMS_META_KEY: params})
