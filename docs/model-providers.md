# 模型供应商接入

更新于 2026-12-31。

NexaFlow 当前提供 22 个供应商目录项。对话模型使用厂商客户端和 OpenAI 兼容 SDK。重排、语音和[文生图](#文生图接口)等能力按各自接口选择 SDK 或 HTTP 请求。

供应商接口返回的 `integration` 字段记录主适配器、运行时 SDK、厂商专用 SDK、协议、模型目录类型、官方文档和核验日期。模型目录类型含义如下：

- `static_recommendations`：仓库维护一组经官方文档核对的当前推荐模型；仍可手动输入其他有效模型 ID。
- `account_or_region`：可用模型取决于账号、区域或服务开通情况，静态列表只提供当前代表项。
- `deployment_defined`：注册时填写的是用户自己的部署名，而不是平台全局模型 ID。
- `runtime_discovered`：模型由本地或远端运行时加载，静态列表只是当前示例。
- `user_defined`：完全由用户提供兼容端点和模型名。

## 保存前的连接测试

仅修改显示名称、LLM 上下文长度或同时修改这两项时，NexaFlow 会直接保存，跳过供应商连接测试。基础模型、凭据和应用绑定保持不变。

接入对话、视觉、向量、重排和语音转文字模型，或编辑这些模型的其他配置时，NexaFlow 会用本次填写的配置向供应商发送测试请求。测试通过后才保存。失败时，错误提示和编辑表单会显示可识别的原因或错误码，方便修改后重试。已有模型的配置保持不变。

供应商可能对测试请求计费。语音转文字模型通过录音转写接口发送一小段静音，无需开启麦克风。静音测试可验证接口能否处理请求，无法评估识别准确率。保存生图模型只校验配置，首次实际调用时才验证生成结果。

升级到 `202612250007` 时，原有录音转写模型和绑定保持不变。旧版流式语音模型保留记录和凭据，转为停用的语音转文字模型。系统解除草稿中的旧绑定，读取已发布版本时忽略旧绑定。要恢复这些 Agent 的语音输入，请选择支持录音转写的模型，保存并重新发布。回退数据库版本不会自动重新启用模型或恢复草稿绑定。

## 接入矩阵

| 供应商 | NexaFlow 实际调用 | 厂商专用 Python SDK | 模型目录 | 官方资料 |
| --- | --- | --- | --- | --- |
| OpenAI | `langchain-openai` + `openai`，Chat Completions / Embeddings | `openai` | 静态推荐 | [SDK](https://developers.openai.com/api/docs/libraries) / [模型](https://developers.openai.com/api/docs/models) |
| Anthropic | `langchain-anthropic` + `anthropic`，Messages API | `anthropic` | 静态推荐 | [SDK](https://platform.claude.com/docs/en/api/client-sdks) / [模型](https://platform.claude.com/docs/en/models/overview) |
| Amazon Bedrock | `langchain-aws` + `boto3`，Bedrock Converse / Embeddings / Rerank | `boto3` | 账号或区域相关 | [Python](https://docs.aws.amazon.com/bedrock/latest/userguide/getting-started-api-ex-python.html) / [模型卡](https://docs.aws.amazon.com/bedrock/latest/userguide/model-cards.html) |
| Azure OpenAI | `langchain-openai` + `openai`，Azure endpoint + deployment | `openai` | 部署名 | [接入](https://learn.microsoft.com/en-us/azure/ai-foundry/openai/how-to/switching-endpoints) / [模型](https://learn.microsoft.com/en-us/azure/foundry/foundry-models/concepts/models-sold-directly-by-azure?pivots=azure-openai) |
| Gemini | `langchain-google-genai` + `google-genai` | `google-genai` | 静态推荐 | [SDK](https://ai.google.dev/gemini-api/docs/libraries) / [模型](https://ai.google.dev/gemini-api/docs/models) |
| Ollama | `langchain-ollama` + `ollama` | `ollama` | 运行时动态 | [API](https://docs.ollama.com/api/introduction) / [模型库](https://ollama.com/library) |
| DeepSeek | `langchain-deepseek`，底层使用 OpenAI 兼容协议 | 无需专用 SDK | 静态推荐 | [API 与模型](https://api-docs.deepseek.com/quick_start/pricing/) |
| 阿里云百炼 | `openai`，DashScope OpenAI 兼容端点，重排使用兼容 HTTP 接口 | `dashscope`（本项目推理未使用） | 静态推荐 | [调用](https://help.aliyun.com/zh/model-studio/developer-reference/use-qwen-by-calling-api) / [模型](https://help.aliyun.com/zh/model-studio/models) |
| Kimi | `openai`，OpenAI Chat Completions 兼容端点 | 无需专用 SDK | 静态推荐 | [调用](https://platform.kimi.com/docs/api/chat) / [模型](https://platform.kimi.com/docs/guide/models-overview) |
| 智谱 AI | `openai`，OpenAI Chat Completions 兼容端点 | `zhipuai`（本项目推理未使用） | 静态推荐 | [兼容接口](https://docs.bigmodel.cn/cn/guide/develop/openai/introduction) / [模型](https://docs.bigmodel.cn/cn/guide/models/text/glm-5) |
| SiliconFlow | `openai`，Chat Completions / Embeddings；Rerank 使用兼容 HTTP | 无需专用 SDK | 静态推荐 | [Chat API](https://docs.siliconflow.cn/docs/api/chat-completions-post) / [模型](https://cloud.siliconflow.cn/models) |
| 腾讯云 TokenHub | `openai`，Base URL 为 `https://tokenhub.tencentmaas.com/v1` | 无需专用 SDK | 静态推荐 | [调用](https://cloud.tencent.com/document/product/1823/130079) / [模型](https://cloud.tencent.com/document/product/1823/130051) |
| 腾讯混元 | `openai`，混元 OpenAI 兼容端点 | `tencentcloud-sdk-python-hunyuan`（本项目推理未使用） | 静态推荐 | [调用](https://cloud.tencent.com/document/product/1729/111007) / [模型](https://cloud.tencent.com/document/product/1729/104753) |
| 火山方舟 | `openai`，可填写 Model ID 或账号中的 Endpoint ID | `volcengine-python-sdk`（本项目推理未使用） | 账号或区域相关 | [兼容接口](https://www.volcengine.com/docs/82379/1330626) / [模型](https://www.volcengine.com/docs/82379/1330310) |
| 百度千帆 | `openai`，千帆 OpenAI 兼容端点 | `qianfan`（本项目推理未使用） | 静态推荐 | [兼容接口](https://ai.baidu.com/ai-doc/WENXINWORKSHOP/1m9ra0mle) / [模型](https://cloud.baidu.com/doc/qianfan/s/wmh4sv6ya) |
| 讯飞星火 | `openai`，官方 OpenAI 兼容 Chat Completions 端点 | 官方提供示例与平台 SDK，无必需推理包 | 静态推荐 | [HTTP / OpenAI SDK](https://www.xfyun.cn/doc/spark/HTTP%E8%B0%83%E7%94%A8%E6%96%87%E6%A1%A3.html) |
| Regolo | `openai`，OpenAI Chat Completions 兼容端点 | `regolo`（可选，本项目推理未使用） | 运行时动态 | [接入](https://docs.regolo.ai/getting-started/first-api-call/) / [模型目录](https://docs.regolo.ai/models/catalog/) |
| Docker Model Runner | `openai`，本机 OpenAI 兼容端点 | 无需专用 SDK | 运行时动态 | [API](https://docs.docker.com/ai/model-runner/api-reference/) / [模型](https://hub.docker.com/u/ai) |
| vLLM | `openai`，vLLM OpenAI-compatible server | `vllm` 是服务端运行时，不是必需客户端 | 运行时动态 | [OpenAI-compatible server](https://docs.vllm.ai/en/latest/serving/openai_compatible_server/) |
| Xorbits Inference | `openai`，Xinference OpenAI 兼容端点 | `xinference-client`（本项目推理未使用） | 运行时动态 | [客户端与 API](https://inference.readthedocs.io/en/latest/user_guide/client_api.html) |
| 本地模型 | `openai`，用户提供兼容端点 | 取决于本地服务 | 运行时动态 | [OpenAI 请求格式](https://platform.openai.com/docs/api-reference/chat) |
| 自定义 OpenAI 兼容 | `openai`，用户提供端点、密钥和模型名 | 取决于供应商 | 用户定义 | [OpenAI 请求格式](https://platform.openai.com/docs/api-reference/chat) |

## 请求路径

- LLM 与 Vision：原生供应商分别走 Anthropic Messages、Bedrock Converse、Google GenAI 或 Ollama；其他供应商走 `{api_base}/chat/completions`。
- Embedding：原生供应商走各自 SDK，其余兼容供应商走 `{api_base}/embeddings`。
- Reranker：Bedrock 使用官方 Rerank 客户端，阿里云百炼走 `/compatible-api/v1/reranks`，其他 OpenAI 兼容供应商走 `{api_base}/rerank`。
- 注册模型时可以覆盖目录中的默认 API URL，并可直接输入静态列表之外的有效模型 ID。AWS 可用模型受区域与账号授权影响，Azure 和火山方舟还可能要求使用自己的部署名或 Endpoint ID。
- 表中「NexaFlow 实际调用」列对 OpenAI 兼容供应商（阿里云百炼、Kimi、智谱、SiliconFlow、腾讯云 TokenHub、腾讯混元、火山方舟、百度千帆、讯飞星火、Regolo、Docker Model Runner、vLLM、Xorbits Inference、本地模型、自定义兼容）以运行时 SDK 简写为 `openai`；代码中的 `integration.adapter` 一律为 `langchain-openai`。

仓库只直接声明运行时确实导入的厂商 SDK：`openai`、`anthropic`、`boto3` / `botocore`、`google-genai` 和 `ollama`；此外还声明并导入矩阵中实际使用的 `langchain-*` 适配器与 `langgraph`。矩阵中其他厂商 SDK 只在需要其非兼容能力时才应引入，不能仅为“每家一个包”增加在线依赖。

### 百炼知识库模型

在「模型」页选择「阿里云百炼」，分别接入向量模型和重排模型。北京地域可沿用默认 API URL，或使用业务空间地址 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`。将 `{WorkspaceId}` 替换为百炼业务空间 ID，填写同地域的 API Key。两种模型可以填写同一地址，保存前测试和知识库调用都会保留该域名并按模型类型选择路径。自建网关可保留百炼的兼容路径前缀，使用普通 `/v1` 地址时走通用的 `/embeddings` 和 `/rerank`。

| 模型类型 | 推荐模型 | 请求路径 | 单次请求上限 |
| --- | --- | --- | --- |
| 向量 | `qwen3.7-text-embedding`、`qwen3.7-text-embedding-flash` | `/compatible-mode/v1/embeddings` | 20 条文本 |
| 向量 | `text-embedding-v4`、`text-embedding-v3` | `/compatible-mode/v1/embeddings` | 10 条文本 |
| 向量 | `text-embedding-v2`、`text-embedding-v1` | `/compatible-mode/v1/embeddings` | 25 条文本 |
| 重排 | `qwen3.7-text-rerank`、`qwen3-rerank` | `/compatible-api/v1/reranks` | 500 篇候选文档 |

适配器按供应商、模型类型和模型名读取目录中的 `max_batch_size`。向量请求自动分批发送，按输入顺序合并向量。重排需要一次比较全部候选文档，超限时会在发送前报错。单条文本的 Token 上限仍由模型决定。详见百炼官方的[文本向量接口](https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api)和[文本排序兼容接口](https://help.aliyun.com/zh/model-studio/text-rerank-api#openai-compatible-rerank)。

## 文生图接口

22 个供应商目录项中，18 个提供「生图模型」选项。下表按 2026-12-31 核对的厂商资料和本地模拟请求整理，具体账号权限、计费和区域以服务商为准。范围为单次同步文生图，不含图片编辑、批量任务或视频。模型页选择供应商后再选「生图模型」，凭据以切换后的表单为准。Agent 可指定生图模型，未指定时需要恰好一个可用的启用模型。

| 供应商与依据 | 填写的模型或凭据 | 请求及取图方式 |
| --- | --- | --- |
| [OpenAI](https://developers.openai.com/api/docs/guides/image-generation) | 推荐 `gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`，也列出 2.5 系列 | `/v1/images/generations`，GPT Image 使用 `output_format=png`，读取 `data[0].b64_json` |
| [Azure OpenAI](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/dall-e) | GPT Image 部署名、Azure 资源地址及 API Key | `/openai/v1/images/generations?api-version=preview`，使用 `api-key` 请求头，返回 Base64 |
| [Gemini](https://github.com/google-gemini/cookbook/blob/main/quickstarts/rest/Models_REST.ipynb) | Nano Banana 2.1、Gemini 3 Pro Image、3.1 Flash Image 或 Flash Lite Image | `/v1beta/models/{model}:generateContent`，使用 `x-goog-api-key` 和 `IMAGE` 模态，跳过思考过程，提取 `inlineData` |
| Amazon Bedrock [Core](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-stability-ai-stable-image-core-1-0.html) / [Ultra](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-stability-ai-stable-image-ultra-1-0.html) | Stable Image Core、Ultra 1.0，限已获授权的存量账号，区域 `us-west-2`。两款均处于 Legacy 阶段，计划 2027-05-09 下线 | `bedrock-runtime.InvokeModel`，传画幅和 PNG 格式，检查 `finish_reasons` 后读取 `images[0]` |
| 阿里云百炼 [千问新版](https://help.aliyun.com/zh/model-studio/qwen-image-generation-and-editing-api-reference) | Qwen Image 3.5、3.0、2.1 系列 | `/compatible-mode/v1/images/generations`，平铺字段，尺寸用 `宽x高`，返回 Base64 |
| 阿里云百炼 [千问 2.0](https://help.aliyun.com/zh/model-studio/qwen-image-api) / [万相](https://help.aliyun.com/zh/model-studio/wan-image-generation-and-editing-api-reference) | Qwen Image 2.0、Wan 2.7 系列。两条百炼路径均保留地域和业务空间域名 | `/api/v1/services/aigc/multimodal-generation/generation`，传 `input.messages`、`parameters.size`（`宽*高`），下载 `output.choices[0].message.content` 中的图片 |
| [智谱 AI](https://docs.bigmodel.cn/api-reference/模型-api/图像生成) | `glm-image` 或目录中的 CogView 系列 | `/api/paas/v4/images/generations`，GLM 用 32 的倍数，CogView 用 16 的倍数，下载 `data[0].url` |
| [SiliconFlow](https://docs.siliconflow.cn/docs/api/images-generations-post) | `OpenMOSS-Team/MOSS-Image`、[Qwen/Qwen-Image](https://www.siliconflow.com/models/qwen-image)、`Kwai-Kolors/Kolors` | `/v1/images/generations`，按模型预设传 `image_size`，下载 `images[0].url` |
| [腾讯云 TokenHub](https://github.com/TencentCloud/THCLI/blob/main/src/core/gen-registry.ts) | TokenHub API Key，`hy-image-v3.5-preview` 或 Seedream 5.5、5.0 Pro / Flash | 混元走 `/v1/wand/hunyuan-image/v35-generation`，传 `messages`，读取 `choices[0].delta`。Seedream 走 `/v1/wand/si-image/generation`，传 `prompt`，返回 Base64 |
| [腾讯混元](https://github.com/TencentCloud/tencentcloud-sdk-python/blob/master/tencentcloud/hunyuan/v20230901/models.py) | `TextToImageLite`，腾讯云 SecretId + SecretKey | `hunyuan.tencentcloudapi.com`，TC3 签名，尺寸用 `宽:高`，提取 `Response.ResultImage` |
| [火山方舟](https://www.volcengine.com/docs/82379/1541523) | 目录中的 Seedream 5.5、5.0、4.0 或对应的 `ep-*` 接入点 | `/api/v3/images/generations`，关闭组图并请求 Base64。接入点隐藏的实际模型规格需由账号方确认 |
| [百度千帆](https://cloud.baidu.com/doc/qianfan-api/s/8m7u6un8a) | `musesteamer-air-image` | `/v2/musesteamer/images/generations`，传预设尺寸，下载 `data[0].url` |
| [讯飞星火](https://www.xfyun.cn/doc/spark/ImageGeneration.html) | `general`，App ID、API Key 和 API Secret | `spark-api.cn-huabei-1.xf-yun.com/v2.1/tti`，HMAC 签名，传宽高，读取 `payload.choices.text[0].content` |
| [Regolo](https://docs.regolo.ai/models/families/images/) | 如 `Qwen-Image` | `/v1/images/generations`，使用默认 Base64 返回格式 |
| [Docker Model Runner](https://docs.docker.com/ai/model-runner/api-reference/#image-generation-api-diffusers) | Linux 上已启用 Diffusers 的模型名，需要支持 CUDA 的 NVIDIA GPU | `/engines/diffusers/v1/images/generations`，只传模型、提示词和尺寸，返回 Base64 |
| [vLLM](https://docs.vllm.ai/projects/vllm-omni/en/latest/serving/image_generation_api/) | 需要提供生图接口的 vLLM-Omni 部署 | `/v1/images/generations`，请求 `b64_json` |
| [Xorbits Inference](https://inference.readthedocs.io/en/latest/models/model_abilities/image.html) | 已启动的 Xinference 生图模型 UID | `/v1/images/generations`，请求 `b64_json` |
| 本地模型、自定义 OpenAI 兼容 | 使用部署名和实际 API URL，密钥按服务要求选填 | 追加 `/images/generations`，仅填主机时补 `/v1`。支持填写完整生图 URL。服务须在 `data[0].b64_json` 返回 PNG |

**已有 OpenAI 配置**　[官方下线公告](https://developers.openai.com/api/docs/deprecations)列出 `gpt-image-1` 已于 2026-10-23 下线，1.5、1 mini 和 `chatgpt-image-latest` 于 2026-12-01 下线，`gpt-image-2` 计划于 2027-02-10 下线。连接官方地址的旧配置请在模型页手动更换，不自动改动账号或切换计费模型。兼容网关仍可使用其实际支持的旧模型名。

**调用限制**　保存时只做本地配置检查及必要的地址校验，不发送付费生图请求。选择表中已适配的模型，Azure、自建服务和接入点按部署填写。工具固定请求一张图，不自动重试。优先使用自动画质。百炼目录中只有 `wan2.7-image-pro` 支持 4K，腾讯混元轻量版提示词最多 256 字符，TokenHub Seedream 最多 600 字符，千帆和讯飞最多 1000 字符。模型额外请求参数按协议校验，例如千问可传 `seed`、`prompt_extend`，万相可传 `seed`、`watermark`。临时图片只通过公网 HTTPS 下载，最终 PNG 仍限 5 MiB。详见[调用边界](RUN_RELIABILITY.md)和[画幅与画质](AGENTS_RUNTIME.md#运行策略与生产边界)。

**未开放的 4 项**　[Anthropic](https://github.com/anthropics/anthropic-sdk-python/blob/main/api.md)、[DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/) 和 [Kimi](https://platform.kimi.com/docs/guide/models-overview) 的公开 API 资料中未核实到可直接调用的文生图接口。Ollama 有[实验性命令行生图](https://ollama.com/blog/image-generation)，当前[服务端生成接口](https://github.com/ollama/ollama/blob/main/server/routes.go#L505)会拒绝生图模型。这四项保留各自现有能力。

## LLM 上下文长度

在「模型」页接入或编辑 LLM 时，「上下文长度」留空即为自动。第三方网关或本地部署可能限制窗口，可以按实际服务上限填写 4,096 到 2,000,000 之间的整数。此设置只用于 NexaFlow 的本地预算计算，无法扩大上游服务的实际容量。

注册和更新接口的顶层字段为 `context_window_tokens`，清空时传 `null`。手动值随模型配置计入运行快照指纹，不会写入发给供应商的请求参数。旧版元数据中的 `context_window` 和 `max_input_tokens` 仍可读取。切换供应商、模型类型或基础模型时，未指定新值就恢复自动。

Agent 历史压缩、轮次准备和注册 LLM 的请求预算按以下顺序取值。

1. 手动填写的上下文长度。
2. 最近一次连接测试中，当前服务为该模型报告的窗口。Ollama 显式设置了 `num_ctx` 时直接使用该设置。
3. SDK 的模型信息，以及下表列出的供应商和模型 ID。DeepSeek 已知系列支持有效的四位月日版本后缀，如 `deepseek-v4.1-flash-1214`。vLLM 等自建运行时不会仅凭 DeepSeek 的型号推断部署窗口。

仍无法确定时，Agent 按 **65,536 Token** 准备上下文。该默认值只影响 Agent 的本地估算，无法保证第三方服务支持这一容量。服务上限较小时请手动填写实际值。

接入或重新测试 LLM 成功后，DeepSeek 和 OpenAI 兼容接口会尝试读取配置地址下的 `GET /models`，Ollama 则读取 `GET /api/ps` 中当前已加载模型的信息。只采纳匹配模型的正整数窗口，同一模型有多个上限时取最小值。查询最多用时 1.5 秒，受连接测试总时限和 1 MiB 响应限制约束。查询失败、缺少字段或未找到对应模型时，仍可保存模型。推理时不会请求模型列表。

服务报告的值存入 `meta.detected_context_window_tokens`，与手动设置分开保存。编辑页留空时可查看上次获取的值。清空手动设置后立即恢复使用自动值。旧模型在下次连接测试时获取服务信息，已有配置无需迁移。

| 自动识别的补充来源 | 模型 | 上下文长度（Token） |
| --- | --- | ---: |
| [DeepSeek 版本记录](https://api-docs.deepseek.com/zh-cn/updates/)及[模型规格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) | V4 Flash、V4.1 Flash（含 `-1017`、`-1214`）、V4 Pro（含 `-0813`），支持目录中带 `deepseek/` 和 `deepseek-ai/` 前缀的兼容接口 ID | 1,048,576 |
| [Kimi](https://platform.kimi.com/docs/pricing/chat) | `kimi-k3` | 1,048,576 |
| [Kimi](https://platform.kimi.com/docs/api/models-overview) | `kimi-k2.7-code`、`kimi-k2.6` | 262,144 |
| [百炼](https://help.aliyun.com/zh/model-studio/text-generation-model) | `qwen3.8-max`、`qwen3.7-plus`、`qwen3.8-flash` | 1,000,000 |
| 智谱 AI | [GLM-5.2](https://docs.bigmodel.cn/cn/guide/models/text/glm-5.2)、[GLM-5.3](https://docs.bigmodel.cn/cn/guide/models/text/glm-5.3)、[GLM-5.3-Flash](https://docs.bigmodel.cn/cn/guide/models/vlm/glm-5.3-flash) | 1,000,000 |
| [Amazon Bedrock](https://docs.aws.amazon.com/nova/latest/userguide/what-is-nova.html) | `amazon.nova-premier-v1:0` | 1,000,000 |

上表按 2026-12-28 核对的文档和 SDK 整理。仅标注 1M 且没有具体整数的型号保守按 1,000,000 计算。识别时保留发送给供应商的原模型名。

Agent 每轮输入估算包含系统指令、工具定义和对话内容。输入预算为窗口的 80% 再扣除最多 4,096 Token 的输出预留。若首轮就超限，检查模型的上下文长度和已加载的工具，缩短过长的指令或输入。仅新建对话无法减少固定指令和工具占用。

## 单次输出预算

注册 LLM 的主调用默认最多输出 **16,384 Token**。在模型页的请求参数中可按模型覆盖，例如：

```json
{"max_tokens": 32768}
```

运行时统一识别 `max_tokens`、`max_completion_tokens`、`max_output_tokens` 和 `num_predict`，
再转换为对应 SDK 的参数；Ollama 最终写入 `options.num_predict`。同时配置多个输出参数时取最小的正整数，
同一模型的较小配置也不会被单次调用放大。输出预算与月度额度、TPM 开关独立：
启用或关闭额度不会把默认值切换到 4096，逐请求预留使用最终传给供应商的同一个输出预算。

已知的 SDK 模型 `profile.max_output_tokens` 会继续收窄预算。已知上下文长度时，
还会按包含工具 Schema 的保守输入估算限制剩余输出空间。未知型号不按名称猜测能力，
应在注册时显式配置其支持的输出上限。输入估算不是供应商的精确 tokenizer，供应商的实际限制仍生效。
Bedrock 的 `reasoningConfig.maxReasoningEffort=high` 模式不支持显式输出上限，
这类调用会在发送前报错，不让 SDK 静默删除限制后继续执行。

辅助调用继续使用各自较小的预算：Workflow LLM 节点默认 4096，可由节点配置覆盖；
对话压缩、用户记忆提取和追问推荐最多 4096，DeepSeek 压缩最多 2048、追问推荐最多 512，
并保留辅助调用关闭 DeepSeek 思考模式的既有行为。推理模型的输出额度可能包含思考 Token，
长推理或长文任务应按模型能力配置更大的预算；单次预算不改变 Agent Run 的轮次、工具次数与总时长限制。
