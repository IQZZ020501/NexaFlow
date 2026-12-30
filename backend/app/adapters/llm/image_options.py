"""Validate a single text-to-image call before its billable dispatch."""

from urllib.parse import urlsplit

from app.adapters.llm.providers.images import (
    BAILIAN,
    OPENAI_IMAGES,
    TOKENHUB,
    supports_image_model,
)
from app.ports.llm import (
    IMAGE_QUALITIES,
    IMAGE_RESOLUTIONS,
    IMAGE_SHAPES,
    ImageOptions,
)

_ORIENTATIONS = {"square": "1:1", "landscape": "3:2", "portrait": "2:3"}
# Exact aspect ratios in 16 px steps. The 4K tier must fit both 3840 px
# per edge and 8,294,400 total pixels, including for non-widescreen images.
_SIZES = {
    "1:1": {"1K": "1024x1024", "2K": "2048x2048", "4K": "2880x2880"},
    "3:2": {"1K": "1536x1024", "2K": "2016x1344", "4K": "3504x2336"},
    "4:3": {"1K": "1344x1008", "2K": "2048x1536", "4K": "3264x2448"},
    "16:9": {"1K": "1536x864", "2K": "2048x1152", "4K": "3840x2160"},
}


def resolve_options(
    model_name: str,
    size: str,
    resolution: str,
    quality: str,
    provider: str = "model_custom_provider",
    prompt: str = "",
) -> ImageOptions:
    if size not in IMAGE_SHAPES:
        raise ValueError("Image orientation is invalid.")
    if resolution not in IMAGE_RESOLUTIONS:
        raise ValueError("Image resolution is invalid.")
    if quality not in IMAGE_QUALITIES:
        raise ValueError("Image quality is invalid.")

    limit = _PROMPT_LIMITS.get(provider, 4000)
    if provider == TOKENHUB and model_name.startswith("seedream-image-"):
        limit = 600
    if len(prompt) > limit:
        raise ValueError(
            f"Image prompt exceeds the provider limit of {limit} characters."
        )
    if provider not in OPENAI_IMAGES and provider != "model_azure_provider":
        return _provider_options(provider, model_name, size, resolution, quality)
    family = model_name.strip().lower().rsplit("/", 1)[-1]
    dalle2 = family.startswith("dall-e-2")
    dalle3 = family.startswith("dall-e-3")
    fixed_sizes = family.startswith(("gpt-image-1", "chatgpt-image-latest"))
    if (dalle2 or dalle3 or fixed_sizes) and resolution in ("2K", "4K"):
        raise ValueError("This image model only supports 1K resolution.")

    # Auto quality leaves the registered model's setting (or provider default) intact.
    requested_quality = None if quality == "auto" else quality
    if dalle2 or dalle3:
        if quality == "low" or (dalle2 and quality == "high"):
            raise ValueError("This image model does not support the requested quality.")
        if requested_quality:
            requested_quality = "hd" if quality == "high" else "standard"
        if dalle3 and size in ("landscape", "portrait"):
            if size == "landscape":
                return ImageOptions("1792x1024", "7:4", "1K", requested_quality)
            return ImageOptions("1024x1792", "4:7", "1K", requested_quality)
        if size not in ("auto", "square", "1:1"):
            raise ValueError(
                "This image model does not support the requested aspect ratio."
            )
        return ImageOptions("1024x1024", "1:1", "1K", requested_quality)

    ratio = _ORIENTATIONS.get(size, size)
    if ratio == "auto" and resolution == "auto":
        return ImageOptions("auto", ratio, resolution, requested_quality)
    # The wire format has just one size field. A single explicit axis needs a
    # concrete counterpart, so use the original square and 1K defaults.
    if ratio == "auto":
        ratio = "1:1"
    if resolution == "auto":
        resolution = "1K"
    if fixed_sizes and ratio not in _ORIENTATIONS.values():
        raise ValueError(
            "This image model does not support the requested aspect ratio."
        )
    return ImageOptions(
        _pixels(ratio, resolution), ratio, resolution, requested_quality
    )


_PROMPT_LIMITS = {
    "model_tencent_provider": 256,
    "model_xf_provider": 1000,
    "model_wenxin_provider": 1000,
}
_QUALITY_ERROR = "This image model does not support the requested quality."
_RATIO_ERROR = "This image model does not support the requested aspect ratio."
_FIXED_SIZES = {
    "model_tencent_provider": {
        "1:1": "1024x1024",
        "4:3": "1024x768",
        "16:9": "1280x720",
    },
    "model_wenxin_provider": {
        "1:1": "1024x1024",
        "4:3": "1152x864",
        "16:9": "1280x720",
    },
    "model_xf_provider": {"1:1": "1024x1024", "16:9": "1280x720"},
    "Kwai-Kolors/Kolors": {
        "1:1": "1024x1024",
        "4:3": "1024x768",
        "16:9": "1280x720",
    },
    "OpenMOSS-Team/MOSS-Image": {
        "1:1": "1024x1024",
        "3:2": "1216x832",
        "4:3": "1152x896",
        "16:9": "1344x768",
    },
    "Qwen/Qwen-Image": {
        "1:1": "1328x1328",
        "3:2": "1584x1056",
        "4:3": "1472x1140",
        "16:9": "1664x928",
    },
}


def _pixels(
    ratio: str,
    resolution: str,
    fixed: dict[str, str] | None = None,
    *,
    glm: bool = False,
) -> str:
    reverse = ratio not in _SIZES
    key = ":".join(reversed(ratio.split(":"))) if reverse else ratio
    if fixed is not None:
        if key not in fixed:
            raise ValueError(_RATIO_ERROR)
        pixels = fixed[key]
    else:
        pixels = _SIZES[key][resolution]
        if glm and pixels == "1344x1008":
            pixels = "1408x1056"  # multiples of 32
    return "x".join(reversed(pixels.split("x"))) if reverse else pixels


def _provider_options(
    provider: str, name: str, size: str, resolution: str, quality: str
) -> ImageOptions:
    requested_quality = None
    if quality != "auto":
        if provider == "model_zhipu_provider" and (
            name != "glm-image" or quality == "high"
        ):
            requested_quality = "hd" if quality == "high" else "standard"
        else:
            raise ValueError(_QUALITY_ERROR)

    ratio = _ORIENTATIONS.get(size, size)
    if ratio == resolution == "auto" and (
        provider == "model_gemini_provider"
        or (provider == BAILIAN and name.startswith(("qwen-image-3", "qwen-image-2.1")))
    ):
        return ImageOptions("auto", "auto", "auto", requested_quality)
    if ratio == "auto":
        ratio = "1:1"
    if resolution == "auto":
        resolution = "1K"
    fixed = _FIXED_SIZES.get(
        name if provider == "model_siliconflow_provider" else provider
    )
    if provider == "model_aws_bedrock_provider" and ratio in ("4:3", "3:4"):
        raise ValueError(_RATIO_ERROR)
    if (
        fixed
        or provider == "model_aws_bedrock_provider"
        or (
            provider == "model_gemini_provider"
            and name.removeprefix("models/").startswith("gemini-2.5-flash-image")
        )
        or (provider == "model_zhipu_provider" and name != "glm-image")
    ):
        if resolution != "1K":
            raise ValueError("This image model only supports 1K resolution.")
    elif resolution == "4K" and (
        (provider == BAILIAN and name != "wan2.7-image-pro")
        or provider == "model_zhipu_provider"
        or (provider == TOKENHUB and name.startswith("seedream-image-v5.0-"))
        or (
            provider == "model_volcanic_engine_provider"
            and name.startswith("doubao-seedream-5-0")
        )
    ):
        raise ValueError("This image model does not support 4K resolution.")

    if fixed and "3:2" not in fixed:
        # Orientation aliases do not require a particular numeric aspect ratio.
        if size in ("landscape", "portrait"):
            ratio = "16:9" if size == "landscape" else "9:16"
    pixels = _pixels(
        ratio,
        resolution,
        fixed,
        glm=provider == "model_zhipu_provider" and name == "glm-image",
    )
    return ImageOptions(pixels, ratio, resolution, requested_quality)


# Only operation-specific parameters are forwarded. Control fields such as
# output count, streaming and input images must not change in extra_body.
_NATIVE_PARAMETERS = {
    "model_siliconflow_provider": {"negative_prompt", "seed", "num_inference_steps"},
    "model_wenxin_provider": {"seed", "prompt_extend", "watermark"},
    "model_zhipu_provider": {"watermark_enabled", "quality"},
    "model_volcanic_engine_provider": {"watermark"},
    "model_aws_bedrock_provider": {"seed", "negative_prompt"},
    "model_tencent_provider": {"Style", "NegativePrompt"},
}
_SEED_RANGES = {
    BAILIAN: (0, 2**31 - 1),
    TOKENHUB: (0, 2**63 - 1),
    "model_aws_bedrock_provider": (0, 2**32 - 1),
    "model_wenxin_provider": (1, 2**32 - 1),
    "model_siliconflow_provider": (0, 9_999_999_999),
}
_OPENAI_PARAMETERS = {
    "background",
    "complexity",
    "moderation",
    "n",
    "output_format",
    "prompt",
    "quality",
    "response_format",
    "safety_identifier",
    "size",
    "style",
    "user",
    "extra_body",
    "extra_headers",
    "extra_query",
}


def validate_configuration(
    provider: str, name: str, params: dict, credentials: dict
) -> None:
    if not supports_image_model(provider, name):
        raise ValueError("This provider does not support the selected image model.")
    if not isinstance(params, dict) or not isinstance(
        params.get("extra_body", {}), dict
    ):
        raise ValueError("Image model request parameters are invalid.")
    values = {**params, **params.get("extra_body", {})}
    values.pop("extra_body", None)
    if provider in OPENAI_IMAGES:
        host = urlsplit(credentials.get("api_base", "")).hostname
        if params.keys() - _OPENAI_PARAMETERS:
            raise ValueError("Image model request parameters are invalid.")
        if not all(
            isinstance(params.get(key, {}), dict)
            for key in ("extra_headers", "extra_query")
        ):
            raise ValueError("Image model request parameters are invalid.")
        if host == "api.openai.com":
            if name.lower().startswith(
                ("gpt-image-1", "chatgpt-image-latest", "dall-e-")
            ):
                raise ValueError("This OpenAI image model has been retired.")
            if not name.startswith("gpt-image-"):
                raise ValueError(
                    "This provider does not support the selected image model."
                )
            if "style" in values or values.keys() - _OPENAI_PARAMETERS:
                raise ValueError("Image model request parameters are invalid.")
            qualities = ("auto", "low", "medium", "high")
            if name.startswith(("gpt-image-2.5-", "gpt-image-2.6-")):
                qualities += ("xhigh", "max")
            if values.get("quality", "auto") not in qualities:
                raise ValueError(_QUALITY_ERROR)
        return
    allowed = _NATIVE_PARAMETERS.get(provider, set())
    if provider == BAILIAN:
        allowed = {"seed", "watermark"}
        if name.startswith("qwen-image-"):
            allowed.add("prompt_extend")
        if name.startswith(("qwen-image-3.0", "qwen-image-2.0")):
            allowed.add("negative_prompt")
    elif provider == TOKENHUB:
        allowed = {"seed"} if name.startswith("hy-image-") else {"watermark"}
    elif provider == "model_azure_provider":
        allowed = {"background", "moderation", "quality", "user"}
    elif provider == "model_aws_bedrock_provider":
        host = urlsplit(credentials.get("endpoint_url", "")).hostname
        if (
            not host or host.endswith((".amazonaws.com", ".amazonaws.com.cn"))
        ) and credentials.get("region_name") != "us-west-2":
            raise ValueError("These Bedrock image models require us-west-2.")
    if values.keys() - allowed:
        raise ValueError("Image model request parameters are invalid.")
    if "seed" in values:
        minimum, maximum = _SEED_RANGES[provider]
        if type(values["seed"]) is not int or not minimum <= values["seed"] <= maximum:
            raise ValueError("Image model request parameters are invalid.")
    for key in ("watermark", "watermark_enabled", "prompt_extend"):
        if key in values and not isinstance(values[key], bool):
            raise ValueError("Image model request parameters are invalid.")
    for key in ("negative_prompt", "Style", "NegativePrompt", "user"):
        if key in values and not isinstance(values[key], str):
            raise ValueError("Image model request parameters are invalid.")
    if "num_inference_steps" in values:
        steps = values["num_inference_steps"]
        if type(steps) is not int or not 1 <= steps <= 100:
            raise ValueError("Image model request parameters are invalid.")
    if len(values.get("NegativePrompt", "")) > 256:
        raise ValueError("Image model request parameters are invalid.")
    if "quality" in values:
        choices = {
            "model_zhipu_provider": ("hd",)
            if name == "glm-image"
            else ("hd", "standard"),
            "model_azure_provider": ("auto", "low", "medium", "high"),
        }
        if values["quality"] not in choices[provider]:
            raise ValueError(_QUALITY_ERROR)
