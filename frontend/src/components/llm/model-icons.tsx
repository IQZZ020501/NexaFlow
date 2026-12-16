/*!
 * Model matching rules adapted from @lobehub/icons 5.15.0, es/features/modelConfig.
 * Keep the original order when updating overlapping patterns.
 *
 * MIT License
 *
 * Copyright (c) 2023 LobeHub
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { lazy, type ComponentType } from "react"
import { Brain } from "lucide-react"

type Icon = ComponentType<{ size: number }>

function FallbackIcon({ size }: { size: number }) {
  return <Brain size={size} className="text-muted-foreground" />
}

// Loading a brand entry point would also pull in avatars, labels and combined marks.
function icon(load: () => Promise<{ default: Icon }>) {
  return lazy(() => load().catch(() => ({ default: FallbackIcon })))
}

const openAI = icon(() => import("@lobehub/icons/es/OpenAI/components/Mono"))

// prettier-ignore
const rules: [RegExp, Icon][] = [
  [/gpt-3/i, openAI],
  [/gpt-4/i, openAI],
  [/gpt-5/i, openAI],
  [/sora/i, icon(() => import("@lobehub/icons/es/Sora/components/Color"))],
  [/gpt-oss/i, openAI],
  [/o1-|^o1|\/o1|o3-|^o3|\/o3|o4-|^o4|\/o4/i, openAI],
  [/dalle|dall-e/i, icon(() => import("@lobehub/icons/es/Dalle/components/Color"))],
  [/text-embedding-|tts-|whisper-|codex|davinci|babbage|omni-moderation|text-moderation|text-adb|text-ada|computer-use/i, openAI],
  [/^gpt-|\/gpt-|openai/i, openAI],
  [/^glm-(.*)v|\/glm-(.*)v|-glm-(.*)v/i, icon(() => import("@lobehub/icons/es/GLMV/components/Color"))],
  [/^glm-5|\/glm-5|\/glm5|-glm-4|^glm-4|\/glm-4|\/glm4|-glm-5/i, icon(() => import("@lobehub/icons/es/ZAI/components/Mono"))],
  [/^glm-|\/glm-|chatglm|-glm-/i, icon(() => import("@lobehub/icons/es/ChatGLM/components/Color"))],
  [/^codegeex|\/codegeex/i, icon(() => import("@lobehub/icons/es/CodeGeeX/components/Color"))],
  [/claude/i, icon(() => import("@lobehub/icons/es/Claude/components/Color"))],
  [/anthropic/i, icon(() => import("@lobehub/icons/es/Anthropic/components/Mono"))],
  [/titan/i, icon(() => import("@lobehub/icons/es/Aws/components/Color"))],
  [/accounts\/fireworks\/models\/fire/i, icon(() => import("@lobehub/icons/es/Fireworks/components/Color"))],
  [/internlm|internvl/i, icon(() => import("@lobehub/icons/es/InternLM/components/Color"))],
  [/deephermes|hermes|genstruct|minos/i, icon(() => import("@lobehub/icons/es/NousResearch/components/Mono"))],
  [/nemotron|openreasoning|nemoretriever|neva-|nv-/i, icon(() => import("@lobehub/icons/es/Nvidia/components/Color"))],
  [/llama|\/l3/i, icon(() => import("@lobehub/icons/es/Meta/components/Color"))],
  [/llava/i, icon(() => import("@lobehub/icons/es/LLaVA/components/Color"))],
  [/gemini-3.1-flash-image-preview|gemini-3-pro-image-preview|gemini-\d+(?:\.\d+)?-(?:flash(?:-lite)?|pro)-image(?:-preview)?(?::|$)|nanobanana|nano-banana/i, icon(() => import("@lobehub/icons/es/NanoBanana/components/Color"))],
  [/gemini/i, icon(() => import("@lobehub/icons/es/Gemini/components/Color"))],
  [/^imagen-|\/imagen-|^imagen\d\/|\/imagen\d/i, icon(() => import("@lobehub/icons/es/DeepMind/components/Color"))],
  [/gemma/i, icon(() => import("@lobehub/icons/es/Gemma/components/Color"))],
  [/kimi|moonshot/i, icon(() => import("@lobehub/icons/es/Moonshot/components/Mono"))],
  [/qiniu/i, icon(() => import("@lobehub/icons/es/Qiniu/components/Color"))],
  [/qwen|qwq|qvq|wanx|wan\d\/|wan\d\.\d-|tongyi|gte-rerank/i, icon(() => import("@lobehub/icons/es/Qwen/components/Color"))],
  [/minimax|abab|^image-/i, icon(() => import("@lobehub/icons/es/Minimax/components/Color"))],
  [/mistral|mixtral|codestral|mathstral|\/mn-|pixtral|ministral|magistral|devstral|voxtral/i, icon(() => import("@lobehub/icons/es/Mistral/components/Color"))],
  [/pplx|sonar/i, icon(() => import("@lobehub/icons/es/Perplexity/components/Color"))],
  [/^yi-|\/yi-|-yi-/i, icon(() => import("@lobehub/icons/es/Yi/components/Color"))],
  [/^openrouter/i, icon(() => import("@lobehub/icons/es/OpenRouter/components/Color"))],
  [/^relace-|\/relace-/i, icon(() => import("@lobehub/icons/es/Relace/components/Mono"))],
  [/^trinity-|\/trinity-|afm-4.5b|caller-large|spotlight|maestro-reasoning|virtuoso-medium-v2|virtuoso-large|coder-large|arcee-blitz/i, icon(() => import("@lobehub/icons/es/Arcee/components/Color"))],
  [/^rnj-|\/rnj-/i, icon(() => import("@lobehub/icons/es/EssentialAI/components/Color"))],
  [/^deepcogito-|\/deepcogito-|^cogito-|\/cogito-/i, icon(() => import("@lobehub/icons/es/DeepCogito/components/Color"))],
  [/^morph-|\/morph-/i, icon(() => import("@lobehub/icons/es/Morph/components/Color"))],
  [/^olmo-|\/olmo-/i, icon(() => import("@lobehub/icons/es/Ai2/components/Color"))],
  [/^mercury|\/mercury/i, icon(() => import("@lobehub/icons/es/Inception/components/Mono"))],
  [/^openchat/i, icon(() => import("@lobehub/icons/es/OpenChat/components/Color"))],
  [/aya/i, icon(() => import("@lobehub/icons/es/Aya/components/Color"))],
  [/command/i, icon(() => import("@lobehub/icons/es/Cohere/components/Color"))],
  [/dbrx/i, icon(() => import("@lobehub/icons/es/Dbrx/components/Color"))],
  [/step/i, icon(() => import("@lobehub/icons/es/Stepfun/components/Mono"))],
  [/taichu/i, icon(() => import("@lobehub/icons/es/AiMass/components/Color"))],
  [/360gpt|360zhinao/i, icon(() => import("@lobehub/icons/es/Ai360/components/Color"))],
  [/baichuan/i, icon(() => import("@lobehub/icons/es/Baichuan/components/Color"))],
  [/rwkv|\/eagle-/i, icon(() => import("@lobehub/icons/es/Rwkv/components/Color"))],
  [/ernie|irag/i, icon(() => import("@lobehub/icons/es/Wenxin/components/Color"))],
  [/^jina|\/jina/i, icon(() => import("@lobehub/icons/es/Jina/components/Mono"))],
  [/^jimeng-|\/jimeng-|seedream|seededit|seedance-/i, icon(() => import("@lobehub/icons/es/Jimeng/components/Color"))],
  [/^ep-|doubao-/i, icon(() => import("@lobehub/icons/es/Doubao/components/Color"))],
  [/^kling|kling-|klingai/i, icon(() => import("@lobehub/icons/es/Kling/components/Color"))],
  [/hunyuan/i, icon(() => import("@lobehub/icons/es/Hunyuan/components/Color"))],
  [/^d_|^g_|^wd_/i, icon(() => import("@lobehub/icons/es/FishAudio/components/Mono"))],
  [/skylark|seed-|bytedance/i, icon(() => import("@lobehub/icons/es/ByteDance/components/Color"))],
  [/burncloud/i, icon(() => import("@lobehub/icons/es/BurnCloud/components/Color"))],
  [/stable-diffusion|stable-video|stable-cascade|sdxl|stablelm|^stable-|^sd3|^sd2|^sd1/i, icon(() => import("@lobehub/icons/es/Stability/components/Color"))],
  [/flux/i, icon(() => import("@lobehub/icons/es/Flux/components/Mono"))],
  [/suno/i, icon(() => import("@lobehub/icons/es/Suno/components/Mono"))],
  [/wizardlm|\/phi-|^phi-|-phi-|mai-|microsoft/i, icon(() => import("@lobehub/icons/es/Microsoft/components/Color"))],
  [/firefly/i, icon(() => import("@lobehub/icons/es/Adobe/components/Color"))],
  [/jamba|^j2-|ai21/i, icon(() => import("@lobehub/icons/es/Ai21/components/Mono"))],
  [/^solar-|\/solar/i, icon(() => import("@lobehub/icons/es/Upstage/components/Color"))],
  [/palm/i, icon(() => import("@lobehub/icons/es/PaLM/components/Color"))],
  [/SenseChat|SenseNova/i, icon(() => import("@lobehub/icons/es/SenseNova/components/Color"))],
  [/^grok-|\/grok-/i, icon(() => import("@lobehub/icons/es/Grok/components/Mono"))],
  [/ideogram|^v_1|^v_2|^v3$|^upscale$|^describe$/i, icon(() => import("@lobehub/icons/es/Ideogram/components/Mono"))],
  [/spark|general$|generalv3$|generalv3.5$|4.0ultra$|pro-128k$|^max-32k$|^lite$|^x1$/i, icon(() => import("@lobehub/icons/es/Spark/components/Color"))],
  [/udio/i, icon(() => import("@lobehub/icons/es/Udio/components/Color"))],
  [/deepseek/i, icon(() => import("@lobehub/icons/es/DeepSeek/components/Color"))],
  [/voyage/i, icon(() => import("@lobehub/icons/es/Voyage/components/Color"))],
  [/assemblyai/i, icon(() => import("@lobehub/icons/es/AssemblyAI/components/Color"))],
  [/liquid|lfm/i, icon(() => import("@lobehub/icons/es/Liquid/components/Mono"))],
  [/inflection-/i, icon(() => import("@lobehub/icons/es/Inflection/components/Mono"))],
  [/aion-/i, icon(() => import("@lobehub/icons/es/AionLabs/components/Color"))],
  [/aihubmix/i, icon(() => import("@lobehub/icons/es/AiHubMix/components/Color"))],
  [/^v0-/i, icon(() => import("@lobehub/icons/es/V0/components/Mono"))],
  [/^veo-|\/veo-|^veo3/i, icon(() => import("@lobehub/icons/es/VertexAI/components/Color"))],
  [/google|learnlm|nano-banana/i, icon(() => import("@lobehub/icons/es/Google/components/Color"))],
  [/cogview/i, icon(() => import("@lobehub/icons/es/CogView/components/Color"))],
  [/kolors/i, icon(() => import("@lobehub/icons/es/Kolors/components/Color"))],
  [/baidu|qianfan/i, icon(() => import("@lobehub/icons/es/BaiduCloud/components/Color"))],
  [/phind/i, icon(() => import("@lobehub/icons/es/Phind/components/Mono"))],
  [/dolphin/i, icon(() => import("@lobehub/icons/es/Dolphin/components/Mono"))],
  [/ibm|granite/i, icon(() => import("@lobehub/icons/es/IBM/components/Mono"))],
  [/skywork/i, icon(() => import("@lobehub/icons/es/Skywork/components/Color"))],
  [/bilibili-index|index-tts/i, icon(() => import("@lobehub/icons/es/BilibiliIndex/components/Mono"))],
  [/bilibili/i, icon(() => import("@lobehub/icons/es/Bilibili/components/Color"))],
  [/kmmlu|exaone|lgai/i, icon(() => import("@lobehub/icons/es/LG/components/Color"))],
  [/falcon/i, icon(() => import("@lobehub/icons/es/TII/components/Color"))],
  [/menlo|lucy|jan-nano/i, icon(() => import("@lobehub/icons/es/Menlo/components/Color"))],
  [/longcat/i, icon(() => import("@lobehub/icons/es/LongCat/components/Color"))],
  [/kat-/i, icon(() => import("@lobehub/icons/es/Kwaipilot/components/Color"))],
  [/^nova-|\/nova-/i, icon(() => import("@lobehub/icons/es/Nova/components/Color"))],
  [/^mimo-|\/mimo-/i, icon(() => import("@lobehub/icons/es/XiaomiMiMo/components/Mono"))],
  [/^baai|^bge-|\/beg-|touchd|robobrain/i, icon(() => import("@lobehub/icons/es/BAAI/components/Mono"))],
  [/ace-step/i, icon(() => import("@lobehub/icons/es/Ace/components/Mono"))],
]

export function ModelBrandIcon({
  model,
  size,
}: {
  model: string
  size: number
}) {
  const Brand =
    rules.find(([pattern]) => pattern.test(model))?.[1] ?? FallbackIcon
  return <Brand size={size} />
}
