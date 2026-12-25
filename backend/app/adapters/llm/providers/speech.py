"""Speech capabilities for the providers with dedicated recognition endpoints."""

RECORDING_MODELS = {
    "model_openai_provider": [
        "gpt-4o-mini-transcribe",
        "gpt-4o-transcribe",
        "whisper-1",
    ],
    "aliyun_bai_lian_model_provider": [
        "qwen-audio-3.0-asr-flash",
        "qwen-audio-3.1-asr-flash",
        "qwen3-asr-flash",
    ],
    "model_azure_provider": [],  # Azure uses the user's deployment name.
    "model_zhipu_provider": ["glm-asr-2512"],
    "model_siliconflow_provider": ["FunAudioLLM/SenseVoiceSmall"],
    "model_regolo_provider": ["faster-whisper-large-v3"],
    "model_volcanic_engine_provider": ["volc.bigasr.auc_turbo"],
    "model_wenxin_provider": ["1537", "1737"],
    "model_vllm_provider": ["openai/whisper-large-v3"],
    "model_xinference_provider": ["whisper-large-v3"],
    "model_local_provider": [],
    "model_custom_provider": [],
}
REALTIME_MODELS = {
    "model_openai_provider": ["gpt-live-transcribe"],
    "aliyun_bai_lian_model_provider": [
        "qwen3-asr-flash-realtime",
    ],
    "model_volcanic_engine_provider": [
        "volc.seedasr.sauc.duration",
        "volc.bigasr.sauc.duration",
        "volc.seedasr.sauc.concurrent",
        "volc.bigasr.sauc.concurrent",
    ],
    "model_tencent_cloud_provider": ["16k_zh", "16k_en"],
    "model_xf_provider": ["zh_cn", "en_us"],
    "model_local_provider": [],
    "model_custom_provider": [],
}


def supports_speech_model(provider: str, model_name: str, model_type: str) -> bool:
    """Return whether a registered speech model matches its transport mode.

    Providers with an empty list use deployment-defined model names. Their
    credentials and provider adapter still decide whether the request works.
    """
    models = (
        RECORDING_MODELS if model_type == "STT" else REALTIME_MODELS
        if model_type == "STT_REALTIME"
        else {}
    ).get(provider)
    return models is not None and (not models or model_name in models)


def speech_models(provider: str) -> dict[str, list[dict[str, str]]]:
    return {
        kind: [{"name": name, "model_type": kind} for name in providers[provider]]
        for kind, providers in (
            ("STT", RECORDING_MODELS),
            ("STT_REALTIME", REALTIME_MODELS),
        )
        if provider in providers
    }
