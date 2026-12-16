"use client"

import * as React from "react"
import Anthropic from "@lobehub/icons/es/Anthropic/components/Mono"
import Azure from "@lobehub/icons/es/Azure/components/Color"
import Bailian from "@lobehub/icons/es/Bailian/components/Color"
import Bedrock from "@lobehub/icons/es/Bedrock/components/Color"
import DeepSeek from "@lobehub/icons/es/DeepSeek/components/Color"
import Gemini from "@lobehub/icons/es/Gemini/components/Color"
import IFlyTekCloud from "@lobehub/icons/es/IFlyTekCloud/components/Color"
import Moonshot from "@lobehub/icons/es/Moonshot/components/Mono"
import Ollama from "@lobehub/icons/es/Ollama/components/Mono"
import OpenAI from "@lobehub/icons/es/OpenAI/components/Mono"
import Tencent from "@lobehub/icons/es/Tencent/components/Color"
import TencentCloud from "@lobehub/icons/es/TencentCloud/components/Color"
import Vllm from "@lobehub/icons/es/Vllm/components/Color"
import Volcengine from "@lobehub/icons/es/Volcengine/components/Color"
import Wenxin from "@lobehub/icons/es/Wenxin/components/Color"
import Xinference from "@lobehub/icons/es/Xinference/components/Color"
import Zhipu from "@lobehub/icons/es/Zhipu/components/Color"

type ProviderBrandIconConfig = {
  Render: React.ComponentType<{ size?: number | string; className?: string }>
  className?: string
}

const PROVIDER_BRAND_ICONS: Record<string, ProviderBrandIconConfig> = {
  aliyun_bai_lian_model_provider: { Render: Bailian },
  model_anthropic_provider: {
    Render: Anthropic,
    className: "text-[#cc9b7a]",
  },
  model_aws_bedrock_provider: { Render: Bedrock },
  model_azure_provider: { Render: Azure },
  model_deepseek_provider: { Render: DeepSeek },
  model_gemini_provider: { Render: Gemini },
  model_kimi_provider: { Render: Moonshot, className: "text-[#007aff]" },
  model_ollama_provider: { Render: Ollama, className: "text-[#7c3aed]" },
  model_openai_provider: { Render: OpenAI, className: "text-black" },
  model_tencent_cloud_provider: { Render: TencentCloud },
  model_tencent_provider: { Render: Tencent },
  model_vllm_provider: { Render: Vllm },
  model_volcanic_engine_provider: { Render: Volcengine },
  model_wenxin_provider: { Render: Wenxin },
  model_xf_provider: { Render: IFlyTekCloud },
  model_xinference_provider: { Render: Xinference },
  model_zhipu_provider: { Render: Zhipu },
}

export default function ProviderBrandIcon({ provider }: { provider: string }) {
  const brand = PROVIDER_BRAND_ICONS[provider]
  if (!brand) return null
  const Brand = brand.Render
  return (
    <Brand size={24} className={`object-contain ${brand.className ?? ""}`} />
  )
}
