# HTTP API 与契约

对话中的文件、文件夹与 ZIP 导入及持久化见 [对话文件](PROJECT_FILES.md)。

MCP 接入、外部授权及持久任务接口见 [MCP](MCP.md)。

## 职责

FastAPI 薄路由层只做参数解析、认证/授权依赖与响应组装，业务逻辑下沉到 `application`/`domain`（领域实体在 `entities/`，能力契约在 `ports/`，外部实现由 `adapters/` 提供）。原生业务接口使用 `/api/v1` 前缀，[OpenAI 兼容对话](#openai-兼容对话)以 `/v1/responses` 为统一入口，并保留 `/v1/chat/completions`。认证与工作空间上下文依赖集中在 `api/deps.py`。Pydantic 请求/响应契约集中在 `schemas/`。

## 分层关系

```text
HTTP → api/deps.py（Bearer 校验、WorkspaceContext、角色守卫）
     → api/v1/<feature>/*（路由 + 权限依赖 + 响应组装）
     → application / domain 服务
     → schemas/<feature>/（请求/响应模型）
```

## 接口约定（速查）

- 工作空间上下文：路径参数 `/workspaces/{workspace_id}/...`；非成员按不可枚举策略返回 404，已确认成员但工作空间非 active 或操作权限不足时返回 403。
- 站内创建、删除、异步任务分别返回 201、204、202，错误采用 FastAPI `{"detail": ...}`。对外 `/v1` 调用成功返回 200，清空长期记忆返回 204，HTTP 错误使用 `{"error": ...}`。
- 分页：列表端点使用 `limit` + `offset`（`offset` 统一 `ge=0`）；`limit` 上界与默认值按模块不同——多数为 `ge=1 le=200` 默认 100，Agent 会话/日志与公开会话默认 50，评测运行默认 20、公告消息默认 50（均为 `le=100`），评测用例列表为 `le=200` 默认 200。
- `/auth/login|refresh|logout`、`/auth/password-reset/request|confirm`、`/auth/invitations/accept`、`/auth/enterprise/*`、`/health` 不要求登录。已发布应用的 `/public/agents/{agent_id}/*`、`/public/workflows/{workflow_id}/*` 包括资料、会话和 Run，均要求使用登录 Bearer 并具备工作空间访问权限，消费方标识为登录用户 ID。私有 Agent 仅允许创建者本人访问。对外调用统一使用 `/v1/` 和应用级 API Key 进行 Bearer 鉴权。网站嵌入按[独立访问策略](#网站嵌入)签发限时凭据。其余接口使用登录 Bearer，且需完成初始改密（`require_password_changed`）。
- API 文档：后端 `/docs` 与 `/openapi.json` 保留完整 FastAPI 文档。应用概览的专属文档页支持成员登录或使用应用密钥解锁。后者通过 `GET /v1/models/{model_id}` 验证应用和类型。
- 登录态 Agent 和工作流先通过 `POST /runs` 创建 Run，再通过 `GET /runs/{run_id}/stream?after={sequence}&live_after={redis_stream_id}` 订阅 SSE（`text/event-stream`）。每个事件以空行结束，`event` 对应事件类型，`data` 是含 `type` 和相应游标的 JSON 对象。流响应设置 `Cache-Control: no-cache, no-transform` 和 `X-Accel-Buffering: no`，避免代理压缩或缓冲实时增量。
- 重连沿用两个查询参数。`after` 重放 PostgreSQL 过程/终态事件，`live_after` 补发短期 Redis 答案/推理增量；实时事件的 `stream_epoch` 变化表示新 worker 已接管，客户端必须清空已累积的答案和推理后重新累积。站内公开聊天复用同一 durable Run，只输出固定枚举的安全进度摘要、知识片段数量、答案增量、模型思考过程（`reasoning_delta` 增量与 progress 累积文本）和终态白名单，不返回工具名称/参数、检索原文、System Prompt 或 trace。终态 Run 快照始终覆盖实时片段，断线不取消 Run。请求中的旧 `preview` 字段仅为兼容保留并被忽略，所有 Run 都是持久执行。所有 `/api` 和 `/v1` 响应默认 `no-store`。
- 系统管理员可访问 `/admin/*`，并以管理员上下文治理所有工作空间；工作空间管理员只能治理自己所在空间的成员、团队和空间策略。

## 接口入口

完整字段、校验和响应模型由运行中的 `/docs` 与 `/openapi.json` 提供；`backend/app/api/v1/api.py` 汇总路由，`app/schemas/<feature>/` 保存契约。主要接口族如下，均以 `/api/v1` 为前缀：

| 接口族 | 用途与详细说明 |
| --- | --- |
| `/auth`、`/workspaces`、`/admin` | [登录会话、成员、团队、治理与权限](IDENTITY_WORKSPACE.md)，以及[企业登录](ENTERPRISE_IDENTITY.md) |
| `/workspaces/{workspace_id}/agents`、`workflows` | [Agent](AGENTS_RUNTIME.md) 和 [Workflow](WORKFLOWS.md) 的管理、发布与运行，以及[跨部署 .nf 文件导入导出和草稿复制](APPLICATION_TRANSFER.md) |
| `/public/agents/{agent_id}`、`/public/workflows/{workflow_id}` | 已发布应用资料、登录成员的会话和安全 Run 流 |
| `/workspaces/{workspace_id}/knowledge-bases` | [文档导入、任务、检索与评测](KNOWLEDGE.md) |
| 工作空间下的 `tool-sources`、`tools`、`mcp-servers`、`agent-skills` | [MCP](MCP.md)、[第三方集成](INTEGRATIONS.md)和 [Skills](SKILLS.md) 的目录、版本、授权与调用 |
| 工作空间下的 `automations`、`/hooks/automations/{hook_id}`、`/messages` | [自动化触发、执行记录和个人通知](AUTOMATIONS.md) |
| `/artifacts` 与应用 Run 下的文件接口 | [对话文件](PROJECT_FILES.md)和[生成物的稳定访问](RUN_RELIABILITY.md#文件身份与授权) |

### Agent 发布范围

创建者使用 `PATCH /api/v1/workspaces/{workspace_id}/agents/{agent_id}` 提交 `{"published":true,"publication_scope":"private"}` 私有发布。发布到工作空间使用 `"workspace"`，需要创建者具有工作空间管理员权限，且不能绑定个人邮箱。范围只可在发布时指定。省略时沿用当前发布范围，未发布应用沿用旧客户端的 `workspace` 默认值。取消发布传 `{"published":false}`。工作流发布接口不变。

私有发布期间，应用密钥、专属 API 文档、网站嵌入、Webhook 和工作流调用均不可用。切回工作空间后，仍有效的密钥和已启用的嵌入配置可再次使用。迁移 `202612240001` 将已有应用保留为工作空间范围。降级会取消私有发布，保留历史版本。

已发布 Agent 和工作流的 `GET /conversations` 默认返回当前成员在该应用中的全部对话。可重复传入 `conversation_id` 筛选最多 100 条对话。聊天页只在有后台对话仍在执行时刷新这些记录，切换对话不会取消已提交的任务。

### Agent 单轮聊天范围

控制台的 `/api/v1/workspaces/{workspace_id}/agents/{agent_id}` 与登录聊天的 `/api/v1/public/agents/{agent_id}` 均提供 `GET /chat-knowledge-bases`，返回当前可以选择的 `{id, name}` 列表。控制台的 `GET /chat-conversations` 返回最近 100 个有成功回答的本人对话，每项含 `conversation_id` 和 `title`。登录聊天沿用 `GET /conversations`。

创建 Run 时可附加下列字段，控制台的流式创建也支持。两项都参与请求幂等校验。

| 字段 | 省略时 | 指定时 |
| --- | --- | --- |
| `knowledge_base_ids` | 按 Agent 与技能的已有授权检索 | `[]` 关闭本轮知识库检索，非空数组仅检索所选库 |
| `conversation_references` | 不引用其他对话 | 最多 3 个不同的本人历史对话 ID，排除当前对话和渠道会话 |

知识库或对话不可用时返回 422。Run 和终态事件里的 `knowledge_scope` 回显本轮选择（包括空数组），`conversation_references` 回显对话 ID 和标题，`used_skills` 是去重后的技能显示名或内置指南标识。默认范围及空引用、空技能列表可省略。详见[聊天范围与原文检索](AGENTS_RUNTIME.md#聊天范围与原文检索)。

## OpenAI 兼容对话

发布到工作空间的 Agent 和工作流推荐通过 `POST /v1/responses` 调用。将客户端的 Base URL 设为站点地址加 `/v1`，用该应用的 API Key 作为 Bearer 凭据，模型名填写应用 ID。可以在应用专属 API 文档页复制应用 ID，也可以通过 `client.models.list()` 获取。自建反向代理需把 `/v1/` 转发到后端并关闭响应缓冲。

**旧客户端迁移**

原 `/api/v1/agent-api/{id}` 和 `/api/v1/workflow-api/{id}` 下的自定义接口已移除，访问返回 404。原应用密钥和应用 ID 可继续使用。站内聊天、嵌入页面和应用文档页的地址保留。

| 之前的操作 | 当前调用 |
| --- | --- |
| 创建 Run，传入 `question` | `client.responses.create(model=应用ID, input=问题)` |
| 查询或取消 Run | 创建时设置 `background=True`，再用返回的响应 ID 调用 `retrieve` 或 `cancel` |
| 订阅 NDJSON | 创建时设置 `stream=True`，按 SSE 事件类型处理 |
| 填写表单或确认工具 | 接收 `function_call` 并用 `previous_response_id` 和 `function_call_output` 续跑 |

旧 Run ID 不能当作响应 ID。两个接口都接受[文件与图片](#文件与图片)，顶层 Agent 还可开启[外部用户记忆](#外部用户记忆)。旧协议的运行中追加文本、独立文件下载、详细节点跟踪和 `request_id` 去重仍不可用。升级前应先处理完旧接口发起的待交互任务。

### Responses API

| 调用 | 用途 |
| --- | --- |
| `GET /v1/models`、`GET /v1/models/{model_id}` | 只列出当前密钥对应的已发布应用，不列出其他应用或底层模型 |
| `POST /v1/responses` | 发起请求、携带附件、继续对话或提交交互结果 |
| `GET /v1/responses/{response_id}` | 用创建响应的同一把应用密钥查看状态和结果 |
| `POST /v1/responses/{response_id}/cancel` | 取消当前后台任务及其子任务 |

下面的 Python 示例使用 OpenAI SDK。将 `NEXAFLOW_BASE_URL` 设为站点的 `https://…/v1`，密钥仅保存在服务端。

```python
import json
import os
import time
from openai import OpenAI

client = OpenAI(
    base_url=os.environ["NEXAFLOW_BASE_URL"],
    api_key=os.environ["NEXAFLOW_APP_KEY"],
    max_retries=0,
)
model = os.environ["NEXAFLOW_APP_ID"]
response = client.responses.create(model=model, input="请处理这条请求", background=True)

while True:
    if response.status in ("queued", "in_progress"):
        time.sleep(2)
        response = client.responses.retrieve(response.id)
        continue
    if response.status != "completed":
        print(response.status, response.error)
        break
    call = next((x for x in response.output if x.type == "function_call"), None)
    if call is None:
        print(response.output_text)
        break

    args = json.loads(call.arguments)
    if call.name == "submit_form":
        print(args["content"], args["fields"])
        result = json.loads(input("请以字段的 variable 为键填写 JSON 对象 "))
    elif call.name == "approve_tool":
        print(args["name"], args["server_label"], args["argument_types"])
        result = {"approve": input("确认执行该工具？输入 yes 批准 ") == "yes"}
    else:
        raise ValueError(call.name)
    response = client.responses.create(
        model=model,
        previous_response_id=response.id,
        input=[{
            "type": "function_call_output",
            "call_id": call.call_id,
            "output": json.dumps(result),
        }],
        background=True,
    )
```

- 默认同步等待本轮结果。后台请求可通过 `client.responses.cancel(response.id)` 取消。任务状态包括 `queued`、`in_progress`、`completed`、`failed` 和 `cancelled`。已完成的交互轮会返回一个 `function_call`，原任务暂停等待提交，不能只检查 `output_text`。
- 交互采用 [OpenAI 函数调用](https://developers.openai.com/api/docs/guides/function-calling)的消息结构。`submit_form` 和 `approve_tool` 是 NexaFlow 定义的函数名，客户端负责展示和收集输入。表单直接回传字段值对象。审批只接受布尔值 `{"approve":true}` 或 `{"approve":false}`，不自动同意。外部读取和 MCP 的确认只适用于顶层 Agent 或工作流中 API 原本获准执行的工具。只提供工具名、类型和参数类型摘要，不公开参数值或凭据。需要用户本人授权的工具仍受原 API 限制。
- 每次提交一个结果，必须匹配当前响应及其 `call_id`。提交后得到新响应 ID，原 Run 在原期限和预算内继续执行。旧 ID 仍可回查。等待交互超时后，查询当前响应会返回 `failed`。错误字段返回 400，重复、过期或错配提交返回 409。不同密钥不能互查、取消或代答。密钥撤销后无法继续访问。
- 最终回答后可用 `previous_response_id` 和新的文本输入继续最近一轮成功的对话。新问题创建新 Run，沿用原会话和应用自身的上下文策略。工作流仍由图定义决定如何处理输入。历史分支不支持。断开连接不会撤销已提交的执行，避免自动重发。
- `input` 支持文本或最多 100 条消息，最后一条为 `user`，可附文件和图片。多条消息按角色合并，客户提供的 `instructions` 作为普通输入一并传递，文本合计最多 4000 字符。运行记录持久化，不支持 `store=false`、任意客户端工具定义或覆盖已发布模型的参数。
- 使用 `stream=True` 接收有序 SSE 事件，可读取 `response.output_text.delta` 或 `response.function_call_arguments.delta`。流式与后台模式分开使用。用量在最终回答时汇总，模型上报不完整时返回 `null`。

### 实时输出

两个对话接口都支持 `stream=True`。普通 Agent 边生成边返回正文。工作流在结束节点直接采用唯一前驱 LLM 的文本时可实时返回，例如 `outputs.result` 为 `{{answer.text}}`，其中 `answer` 是开启了结果输出的 LLM 节点。未指定 `result` 且只有这一个回答来源时也支持。

- 加载了[联网搜索](WEB_SEARCH.md)、其他业务工具、知识库或技能的 Agent，以及需工具决策、重试、错误分支、循环或多节点拼接的输出，等本轮结果确定后发送。仅自动加载 Bash 或 Skill Creator 时，普通回答仍实时输出。Responses 和开启交互的 Chat 在任务暂停后以函数调用返回表单与审批。
- 实时流只发送对应任务的公开正文。推理、工具参数草稿和命令日志不会转发。Redis 不可用或增量缺失时，服务端根据已发送的前缀从持久化结果补齐。
- 增量在收到成功结束事件前都是暂定内容。若重试后正文与已发送的前缀冲突，流会报错并停止。Responses 客户端可用 `response.created` 中的 ID 查询实际结果。未收到结束事件时，请勿把局部输出当成完整回答或自动重发请求。

### Chat Completions

传统文本客户端可继续调用 `POST /v1/chat/completions`。

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="https://nexaflow.example.com/v1",
    api_key=os.environ["NEXAFLOW_APP_KEY"],
    max_retries=0,
)
result = client.chat.completions.create(
    model=os.environ["NEXAFLOW_APP_ID"],
    messages=[{"role": "user", "content": "请介绍一下你能做什么。"}],
)
print(result.choices[0].message.content)
```

- 默认每次请求独立执行，历史由客户端携带。最多 100 条消息，最后一条为 `user`，可附文件和图片。单条消息直接作为问题，多条消息按角色标注后合并，文本合计最多 4000 字符。`system`、`developer`、`assistant` 只作为上下文，不能覆盖发布配置。
- 支持 `n=1`。可传 `user`、`temperature` 和 `top_p`。身份由 API Key 决定，采样沿用发布配置。客户端工具定义、`max_tokens` 和 `max_completion_tokens` 等字段会返回 400。
- 默认返回 `chat.completion`。工作流优先使用字符串 `outputs.result`，其他情况把整个输出对象序列化成 JSON 文本。用量取当前 Run 的模型调用汇总，缺少上报时返回 `null`。
- `stream=true` 返回 SSE。先发送角色，等待期间每 15 秒保活。正文通过 `choices[0].delta.content` 返回，适用条件见[实时输出](#实时输出)。设置 `stream_options={"include_usage": true}` 可在结束前收到额外的用量帧。成功流以 `data: [DONE]` 结束。
- 默认请求的 ID 仅用于关联本次调用。遇到需要交互的步骤时取消该次 Run 并返回 406 `interaction_required`。流开始后的运行错误通过 SSE 错误帧返回。断开连接后 Run 可能继续执行，自动重发可能导致重复操作。

#### Chat 后台任务和交互

以下是 NexaFlow 扩展。直接用 HTTP 时将参数写入请求体，OpenAI Python SDK 使用 `extra_body`。

| 参数或路径 | 用途 |
| --- | --- |
| `interactive=true` | 同步或流式等待回答、审批或表单。流中从 `delta.tool_calls` 读取交互请求 |
| `background=true` | 后台执行并自动支持交互，不能同时传 `stream=true` |
| `GET /v1/chat/completions/{completion_id}` | 查询扩展请求返回的 ID。SDK 使用 `client.chat.completions.retrieve(id)` |
| `POST /v1/chat/completions/{completion_id}/cancel` | 只允许取消当前后台任务。SDK 使用 `client.post(f"/chat/completions/{completion_id}/cancel", cast_to=dict)` |
| `previous_completion_id` | 提交上一轮的交互结果，或在最近一次成功回答后用新的 `user` 消息继续会话 |

状态与 Responses 相同。`queued` 和 `in_progress` 的 `choices` 为空，`failed` 可查看 `error`。`completed` 时检查 `choices[0].finish_reason`。若为 `tool_calls`，取 `message.tool_calls[0]`，读取其 `function.name` 和 JSON 字符串 `function.arguments`。按 Responses 的规则展示表单或请用户确认工具操作。客户端不能自动批准。用返回的 ID 原样续跑，不能和 Responses ID 混用。

```python
import json

response = client.chat.completions.create(
    model=os.environ["NEXAFLOW_APP_ID"],
    messages=[{"role": "user", "content": "请处理这条请求"}],
    extra_body={"background": True},
)
completion_id = response.id
response = client.chat.completions.retrieve(completion_id)

def submit_decision(client, response, result):
    # result 由用户填写，表单提交字段对象，审批提交 {"approve": True} 或 {"approve": False}。
    call = response.choices[0].message.tool_calls[0]
    return client.chat.completions.create(
        model=response.model,
        messages=[{"role": "tool", "tool_call_id": call.id, "content": json.dumps(result)}],
        extra_body={"previous_completion_id": response.id, "background": True},
    )
```

每次只提交一条 `tool` 消息，继续检查新 ID 的状态和下一次交互。原 Run 的预算、截止时间和权限不变。重复提交或回到历史分支返回 409。

### 文件与图片

将附件放入最后一条 `user` 消息的 `content` 数组，并附非空文本。示例中的 `client` 和 `model` 沿用 Responses 示例。两个接口选择其一调用即可。

```python
from base64 import b64encode
from pathlib import Path

file = {"filename": "note.txt", "file_data": b64encode(Path("note.txt").read_bytes()).decode("ascii")}
image = "data:image/png;base64," + b64encode(Path("chart.png").read_bytes()).decode("ascii")
parts = [
    {"type": "input_text", "text": "请总结这两份材料"},
    {"type": "input_file", **file},
    {"type": "input_image", "image_url": image},
]
response = client.responses.create(model=model, input=[{"role": "user", "content": parts}])
```

```python
parts = [
    {"type": "text", "text": "请总结这两份材料"},
    {"type": "file", "file": file},
    {"type": "image_url", "image_url": {"url": image}},
]
result = client.chat.completions.create(model=model, messages=[{"role": "user", "content": parts}])
```

- 每次最多 10 个附件，按解码后的大小计算，单个最多 5 MiB，合计最多 20 MiB。代理还需留出 Base64 和 JSON 的空间。文档可传纯 Base64 或 Base64 data URL，支持 TXT、Markdown、PDF、DOCX 等可解析文档。文件名不能带路径，拒绝 ZIP、外部链接和已有上传 ID。
- 图片使用 PNG、JPEG 或 WebP 的 Base64 data URL，由工作空间共享的 VISION 模型提取内容，可能产生额外调用。个人模型不能替代共享模型。请确认允许将材料交给相应的模型服务。
- 工作流发布版本需启用文件上传并允许相应文件类型。用文档提取节点读取 `start.files` 的正文。临时上传只消费一次，清理上传对象不会删除已保存的运行记录。

### 外部用户记忆

仅工作空间发布的顶层 Agent 支持。两个接口默认关闭记忆。可信后端应认证来访用户，按租户和用户分配稳定的不透明 ID，并覆盖客户端传入的身份。`user` 允许 1 至 256 位 ASCII 字母、数字和 `_.:-`。不要传邮箱、手机号或凭据。持有应用密钥的服务可以代表该密钥下的任意用户，不能向浏览器分发密钥。

```python
user = os.environ["NEXAFLOW_EXTERNAL_USER"]
headers = {"X-NexaFlow-User": user}
response = client.responses.create(
    model=model, input="请记住，我偏好分点回答。", user=user, extra_body={"use_memory": True}
)
saved = client.responses.retrieve(response.id, extra_headers=headers)
```

- Chat 同样传 `user=user, extra_body={"use_memory": True}`。同一工作空间、应用、密钥记录和用户 ID 在两个接口间共享长期记忆，独立于站内画像和会话历史。单独传 `user` 不会开启记忆。工作流开启记忆返回 400。
- 续聊继续传同一 `user` 和 `use_memory=true`。审批或表单回传保留原运行策略，也需传同一 `user`。查询、取消时在 `X-NexaFlow-User` 请求头传相同 ID。缺失或不匹配时无法访问该响应。
- 成功运行后，仅对最后一条用户文本中明确提出的记住或忘记请求异步提取，可能产生额外模型调用。提取不使用历史、指令、附件、工具输出或回答，也不自动建立兴趣和任务记忆。回答成功不代表更新已完成。
- 同一密钥带 `X-NexaFlow-User` 调用 `DELETE /v1/memories`，成功返回 204，清空该用户的画像和待提取任务。轮换同一密钥记录保留画像，撤销时删除该密钥下的所有画像。清空记忆不删除历史 Run，避免继续引用旧内容时请新建会话。

## 网站嵌入

1. 有应用编辑权限的工作空间管理员在应用概览打开「嵌入网站 → 获取嵌入代码」。默认关闭。启用后填写网站的完整来源，每行一个，最多 20 个。例如 `https://help.example.com`。来源包含协议和非默认端口，不含路径或通配符。本机测试允许 `http://localhost:3000` 和 `http://127.0.0.1:3000` 等回环来源。
2. 选择登录访问或匿名访问，按需开启历史对话、文件上传并保存。访问设置对所有已复制的片段生效。关闭、变更访问设置或取消发布后，已有会话不能再通过原有凭据发起请求。
3. 发布应用后，选择页面内嵌或悬浮窗口，将 iframe 放在页面目标位置，或把脚本放进 HTML 模板。预览不消耗模型额度。

Agent 的头像、主题色、欢迎语和标识开关在「设置 → 交互配置 → 外观设置」中编辑。新生成的代码跟随发布版本，重新发布后刷新宿主页面即可。旧代码指定的 `color` 或 `data-color` 优先。要让旧站点也自动跟随配色和悬浮按钮头像，请用新生成的片段替换一次。明暗模式、窗口大小和位置仍随片段保存，工作流的主题色也随片段保存。

**访问边界**

- 登录模式通过独立窗口登录 NexaFlow。只有符合当前工作空间成员资格的用户可使用，退出登录后该会话失效。开启历史后，按用户、应用和网站来源隔离对话。
- Agent 悬浮脚本通过 `GET /api/v1/embed/{application_id}/launcher` 获取已发布的按钮外观。接口校验嵌入开关和允许来源，无需登录凭据。每个应用按来源 IP 每分钟最多请求 60 次，独立于会话创建额度。匿名模式返回主题色和头像，登录模式只提供主题色，用户登录后可在聊天窗口内看到头像。欢迎语和会话凭据留在 iframe 内。
- **匿名模式意味着对外公开应用能力。** 网站名单约束浏览器嵌入，不能替代用户身份验证。任何知道应用 ID 和允许来源的人都可以直接发起访客请求，使用已发布的知识和工具并消耗工作空间配额。仅对适合公开的内容启用。访客令牌按应用与来源保存在标签页的 `sessionStorage` 中，存储不可用时仅保存在当前页面内存中。
- `GET/PUT /api/v1/workspaces/{workspace_id}/agents/{application_id}/embed-settings` 管理两类应用的策略。`/api/v1/embed/{application_id}/policy` 校验来源，`POST /session` 签发嵌入令牌（登录 1 小时，匿名 24 小时）。其余嵌入请求使用该令牌，无需在前端放置 API Key。每次请求检查发布状态和访问设置。
- 嵌入运行使用 `api` 来源和独立的 `embed:` 消费方，沿用 API 工具限制、工作空间配额和应用/消费方限流。匿名运行与上传还按应用和来源 IP 限流。需要交互审批的工具无法通过此入口运行。聊天框轮询运行状态，支持停止和工作流表单。启用历史后显示最近 100 轮中的对话。文件上传支持单次提交的文档和图片，不支持文件夹或 ZIP，图片解析需可用的共享视觉模型。工作流还需在发布版本启用相应的上传类型。

**部署检查**

生成代码使用当前访问的 NexaFlow 站点地址。正式使用时请从访客可以访问的 HTTPS 地址复制。保留片段的 `referrerpolicy="origin"`，反向代理应传递 `Referer` 并保留 Next.js 在 `/embed/{id}` 返回的动态 `frame-ancestors`，不要对该路径额外添加 `X-Frame-Options: SAMEORIGIN`。登录模式需允许弹出窗口。

宿主网站若设置了 CSP，请允许从 NexaFlow 站点加载 iframe，悬浮窗口还需要允许加载 `/embed.js`。要同步 Agent 悬浮按钮的配色，需在 `connect-src` 允许 NexaFlow 站点。要显示匿名模式的按钮头像，需在 `img-src` 允许 `data:`。受限时仍可使用默认按钮打开聊天。

## Run 请求身份与文件稳定访问

Agent Console 与站内公开聊天的创建及重新生成请求支持可选 `request_id`。客户端对同一次请求重用同一个键；内容冲突返回 `409`。授权范围、分页历史读取、`recovering` 流事件与站内文件下载路径见 [运行可靠性与资源准入](RUN_RELIABILITY.md)。
