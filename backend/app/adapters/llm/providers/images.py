"""Text-to-image models. Empty catalogs use an operator's deployment name."""

OPENAI_IMAGES = {
    "model_openai_provider",
    "model_custom_provider",
    "model_local_provider",
}
BAILIAN = "aliyun_bai_lian_model_provider"
TOKENHUB = "model_tencent_cloud_provider"
IMAGE_MODELS = {
    "model_openai_provider": (
        "gpt-image-2.6-flare",
        "gpt-image-2.6-sunburst",
        "gpt-image-2.5-flare",
        "gpt-image-2.5-sunburst",
    ),
    "model_custom_provider": (),
    "model_local_provider": (),
    "model_azure_provider": (),
    "model_gemini_provider": (
        "gemini-nano-banana-2.1",
        "gemini-3-pro-image",
        "gemini-3.1-flash-image",
        "gemini-3.1-flash-lite-image",
    ),
    "model_aws_bedrock_provider": (
        "stability.stable-image-core-v1:1",
        "stability.stable-image-ultra-v1:1",
    ),
    BAILIAN: (
        "qwen-image-3.5",
        "qwen-image-3.0-pro",
        "qwen-image-3.0",
        "qwen-image-2.1-pro",
        "qwen-image-2.1-turbo",
        "qwen-image-2.0-pro",
        "qwen-image-2.0",
        "wan2.7-image-pro",
        "wan2.7-image",
    ),
    "model_zhipu_provider": (
        "glm-image",
        "cogview-4",
        "cogview-4-250304",
        "cogview-3-flash",
    ),
    "model_siliconflow_provider": (
        "OpenMOSS-Team/MOSS-Image",
        "Qwen/Qwen-Image",
        "Kwai-Kolors/Kolors",
    ),
    "model_volcanic_engine_provider": (
        "doubao-seedream-5-5-261028",
        "doubao-seedream-5-0-pro-260628",
        "doubao-seedream-5-0-flash-260915",
        "doubao-seedream-4-0-260415",
    ),
    "model_wenxin_provider": ("musesteamer-air-image",),
    "model_regolo_provider": ("Qwen-Image",),
    TOKENHUB: (
        "hy-image-v3.5-preview",
        "seedream-image-v5.5",
        "seedream-image-v5.0-pro",
        "seedream-image-v5.0-flash",
    ),
    "model_tencent_provider": ("TextToImageLite",),
    "model_xf_provider": ("general",),
    "model_vllm_provider": (),
    "model_xinference_provider": (),
    "model_docker_ai_provider": (),
}


def image_models(provider: str) -> dict[str, list[dict[str, str]]]:
    names = IMAGE_MODELS.get(provider)
    if names is None:
        return {}
    return {"IMAGE": [{"name": name, "model_type": "IMAGE"} for name in names]}


def supports_image_model(provider: str, name: str) -> bool:
    names = IMAGE_MODELS.get(provider)
    if names is None or not name.strip():
        return False
    if not names or name in names or provider in OPENAI_IMAGES:
        return True
    if provider == "model_gemini_provider":
        model = name.removeprefix("models/")
        return model in names or (model.startswith("gemini-") and "-image" in model)
    if provider == "model_volcanic_engine_provider":
        return name.startswith(("ep-", "doubao-seedream-5-5-"))
    return provider == "model_regolo_provider"


def image_credential_entry(entry: dict) -> dict:
    provider = entry["provider"]
    if provider == "model_docker_ai_provider":
        return {
            **entry,
            "default_api_base": "http://localhost:12434/engines/diffusers/v1",
        }
    defaults = {
        "model_azure_provider": ("api_version", "preview"),
        "model_aws_bedrock_provider": ("region_name", "us-west-2"),
    }
    if provider in defaults:
        key, value = defaults[provider]
        fields = [
            {**field, "default_value": value} if field["field"] == key else field
            for field in entry["credential_fields"]
        ]
        return {**entry, "credential_fields": fields}
    # Both signed services use fixed endpoints. Never send their secrets as
    # Bearer tokens or expose identifiers in model snapshots.
    fields = {
        "model_xf_provider": (
            ("app_id", "App ID"),
            ("api_key", "API Key"),
            ("api_secret", "API Secret"),
        ),
        "model_tencent_provider": (
            ("secret_id", "SecretId"),
            ("secret_key", "SecretKey"),
        ),
    }.get(provider)
    if not fields:
        return entry
    return {
        **entry,
        "default_api_base": "",
        "credential_fields": [
            {
                "field": field,
                "label": label,
                "input_type": "PasswordInput",
                "required": True,
                "default_value": "",
            }
            for field, label in fields
        ],
    }
