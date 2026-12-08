"use client"

import * as React from "react"
import Anthropic from "@lobehub/icons/es/Anthropic"
import Azure from "@lobehub/icons/es/Azure"
import Bailian from "@lobehub/icons/es/Bailian"
import Bedrock from "@lobehub/icons/es/Bedrock"
import DeepSeek from "@lobehub/icons/es/DeepSeek"
import Gemini from "@lobehub/icons/es/Gemini"
import IFlyTekCloud from "@lobehub/icons/es/IFlyTekCloud"
import Moonshot from "@lobehub/icons/es/Moonshot"
import Ollama from "@lobehub/icons/es/Ollama"
import OpenAI from "@lobehub/icons/es/OpenAI"
import Tencent from "@lobehub/icons/es/Tencent"
import TencentCloud from "@lobehub/icons/es/TencentCloud"
import Vllm from "@lobehub/icons/es/Vllm"
import Volcengine from "@lobehub/icons/es/Volcengine"
import Wenxin from "@lobehub/icons/es/Wenxin"
import Xinference from "@lobehub/icons/es/Xinference"
import Zhipu from "@lobehub/icons/es/Zhipu"

type ProviderBrandIconConfig = {
  Render: React.ComponentType<{ size?: number | string; className?: string }>
  Color?: React.ComponentType<{ size?: number | string; className?: string }>
  className?: string
}

const PROVIDER_BRAND_ICONS: Record<string, ProviderBrandIconConfig> = {
  aliyun_bai_lian_model_provider: { Render: Bailian, Color: Bailian.Color },
  model_anthropic_provider: {
    Render: Anthropic,
    className: "text-[#cc9b7a]",
  },
  model_aws_bedrock_provider: { Render: Bedrock, Color: Bedrock.Color },
  model_azure_provider: { Render: Azure, Color: Azure.Color },
  model_deepseek_provider: { Render: DeepSeek, Color: DeepSeek.Color },
  model_gemini_provider: { Render: Gemini, Color: Gemini.Color },
  model_kimi_provider: { Render: Moonshot, className: "text-[#007aff]" },
  model_ollama_provider: { Render: Ollama, className: "text-[#7c3aed]" },
  model_openai_provider: { Render: OpenAI, className: "text-black" },
  model_tencent_cloud_provider: {
    Render: TencentCloud,
    Color: TencentCloud.Color,
  },
  model_tencent_provider: { Render: Tencent, Color: Tencent.Color },
  model_vllm_provider: { Render: Vllm, Color: Vllm.Color },
  model_volcanic_engine_provider: {
    Render: Volcengine,
    Color: Volcengine.Color,
  },
  model_wenxin_provider: { Render: Wenxin, Color: Wenxin.Color },
  model_xf_provider: { Render: IFlyTekCloud, Color: IFlyTekCloud.Color },
  model_xinference_provider: {
    Render: Xinference,
    Color: Xinference.Color,
  },
  model_zhipu_provider: { Render: Zhipu, Color: Zhipu.Color },
}

export default function ProviderBrandIcon({ provider }: { provider: string }) {
  const brand = PROVIDER_BRAND_ICONS[provider]
  if (!brand) return null
  const Brand = brand.Color ?? brand.Render
  return (
    <Brand
      size={24}
      className={`object-contain ${brand.className ?? ""}`}
    />
  )
}
