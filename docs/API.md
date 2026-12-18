# HTTP API 与契约

对话中的文件、文件夹与 ZIP 导入及持久化见 [对话文件](PROJECT_FILES.md)。

MCP 接入、外部授权及持久任务接口见 [MCP](MCP.md)。

## 职责

FastAPI 薄路由层：只做参数解析、认证/授权依赖与响应组装，业务逻辑下沉到 `application`/`domain`（领域实体在 `entities/`，能力契约在 `ports/`，外部实现由 `adapters/` 提供）。除应用根路径的 `/health` 外，所有路由挂在 `/api/v1` 前缀；认证与工作空间上下文依赖集中在 `api/deps.py`。Pydantic 请求/响应契约集中在 `schemas/<feature>/`。

## 分层关系

```text
HTTP → api/deps.py（Bearer 校验、WorkspaceContext、角色守卫）
     → api/v1/<feature>/*（路由 + 权限依赖 + 响应组装）
     → application / domain 服务
     → schemas/<feature>/（请求/响应模型）
```

## 接口约定（速查）

- 工作空间上下文：路径参数 `/workspaces/{workspace_id}/...`；非成员按不可枚举策略返回 404，已确认成员但工作空间非 active 或操作权限不足时返回 403。
- 状态码：创建 201、删除 204、异步任务 202；错误统一 FastAPI `{"detail": ...}`。
- 分页：列表端点使用 `limit` + `offset`（`offset` 统一 `ge=0`）；`limit` 上界与默认值按模块不同——多数为 `ge=1 le=200` 默认 100，Agent 会话/日志与公开会话默认 50，评测运行默认 20、公告消息默认 50（均为 `le=100`），评测用例列表为 `le=200` 默认 200。
- 鉴权：`/auth/login|refresh|logout`、`/auth/password-reset/request|confirm`、`/auth/invitations/accept`、`/auth/enterprise/*`、`/health` 与已发布应用资料页的 `/public/agents/{agent_id}/*`、`/public/workflows/{workflow_id}/*` 不要求登录；公开资料页之外的应用访问（会话、Run 提交与流式）仍需登录 Bearer，且属于该工作空间的成员，消费方标识即登录用户 id（不存在访客 Cookie）。`/agent-api/{agent_id}/*` 与 `/workflow-api/{workflow_id}/*` 使用应用级 API Key Bearer 鉴权；网站嵌入按[独立访问策略](#网站嵌入)签发限时凭据。其余接口使用登录 Bearer，且需完成初始改密（`require_password_changed`）。
- API 文档：后端 `/docs` 与 `/openapi.json` 保留完整 FastAPI 文档。应用概览的专属文档入口使用 `/agent-api/{agent_id}/documentation` 或 `/workflow-api/{workflow_id}/documentation`，验证对应 API Key 后只展示该应用的 Run 创建、查询和流式订阅接口。
- 流式：登录态 Agent 先 `POST /runs` 持久提交，再 `GET /runs/{run_id}/stream?after={sequence}&live_after={redis_stream_id}` 订阅 NDJSON。`after` 重放 PostgreSQL 过程/终态事件，`live_after` 补发短期 Redis 答案/推理增量；实时事件的 `stream_epoch` 变化表示新 worker 已接管，客户端必须清空已累积的答案和推理后重新累积。公开/API Key 流复用同一 durable Run，只输出固定枚举的安全进度摘要、知识片段数量、答案增量、模型思考过程（`reasoning_delta` 增量与 progress 累积文本）和终态白名单，不返回工具名称/参数、检索原文、System Prompt 或 trace。终态 Run 快照始终覆盖实时片段，断线不取消 Run。请求中的旧 `preview` 字段仅为兼容保留并被忽略，所有 Run 都是持久执行。所有 `/api` 响应默认 `no-store`。
- 系统管理员可访问 `/admin/*`，并以管理员上下文治理所有工作空间；工作空间管理员只能治理自己所在空间的成员、团队和空间策略。

## 接口入口

完整字段、校验和响应模型由运行中的 `/docs` 与 `/openapi.json` 提供；`backend/app/api/v1/api.py` 汇总路由，`app/schemas/<feature>/` 保存契约。主要接口族如下，均以 `/api/v1` 为前缀：

| 接口族 | 用途与详细说明 |
| --- | --- |
| `/auth`、`/workspaces`、`/admin` | [登录会话、成员、团队、治理与权限](IDENTITY_WORKSPACE.md)，以及[企业登录](ENTERPRISE_IDENTITY.md) |
| `/workspaces/{workspace_id}/agents`、`workflows` | [Agent](AGENTS_RUNTIME.md) 和 [Workflow](WORKFLOWS.md) 的管理、发布与运行，以及[跨部署 .nf 文件导入导出和草稿复制](APPLICATION_TRANSFER.md) |
| `/public/agents/{agent_id}`、`/public/workflows/{workflow_id}` | 已发布应用资料、登录成员的会话和安全 Run 流 |
| `/agent-api/{agent_id}`、`/workflow-api/{workflow_id}` | 对应 API Key 的专属文档、Run 创建、查询与流式订阅 |
| `/workspaces/{workspace_id}/knowledge-bases` | [文档导入、任务、检索与评测](KNOWLEDGE.md) |
| 工作空间下的 `tool-sources`、`tools`、`mcp-servers`、`agent-skills` | [MCP](MCP.md)、[第三方集成](INTEGRATIONS.md)和 [Skills](SKILLS.md) 的目录、版本、授权与调用 |
| 工作空间下的 `automations`、`/hooks/automations/{hook_id}`、`/messages` | [自动化触发、执行记录和个人通知](AUTOMATIONS.md) |
| `/artifacts` 与应用 Run 下的文件接口 | [对话文件](PROJECT_FILES.md)和[生成物的稳定访问](RUN_RELIABILITY.md#文件身份与授权) |

## 网站嵌入

1. 有应用编辑权限的工作空间管理员在应用概览打开「嵌入网站 → 获取嵌入代码」。默认关闭。启用后填写网站的完整来源，每行一个，最多 20 个。例如 `https://help.example.com`。来源包含协议和非默认端口，不含路径或通配符。本机测试允许 `http://localhost:3000` 和 `http://127.0.0.1:3000` 等回环来源。
2. 选择登录访问或匿名访问，按需开启历史对话、文件上传并保存。访问设置对所有已复制的片段生效。关闭、变更访问设置或取消发布后，已有会话不能再通过原有凭据发起请求。
3. 发布应用后，选择页面内嵌或悬浮窗口，调整外观并复制代码。将 iframe 放在页面目标位置，或把脚本放进 HTML 模板。外观参数随片段保存，调整外观后需替换网站中的代码。预览使用本地示意内容，不消耗模型额度。

**访问边界**

- 登录模式通过独立窗口登录 NexaFlow。只有符合当前工作空间成员资格的用户可使用，退出登录后该会话失效。开启历史后，按用户、应用和网站来源隔离对话。
- **匿名模式意味着对外公开应用能力。** 网站名单约束浏览器嵌入，不能替代用户身份验证。任何知道应用 ID 和允许来源的人都可以直接发起访客请求，使用已发布的知识和工具并消耗工作空间配额。仅对适合公开的内容启用。访客令牌按应用与来源保存在标签页的 `sessionStorage` 中，存储不可用时仅保存在当前页面内存中。
- `GET/PUT /api/v1/workspaces/{workspace_id}/agents/{application_id}/embed-settings` 管理两类应用的策略。`/api/v1/embed/{application_id}/policy` 校验来源，`POST /session` 签发嵌入令牌（登录 1 小时，匿名 24 小时）。其余嵌入请求使用该令牌，无需在前端放置 API Key。每次请求检查发布状态和访问设置。
- 嵌入运行使用 `api` 来源和独立的 `embed:` 消费方，沿用 API 工具限制、工作空间配额和应用/消费方限流。匿名运行与上传还按应用和来源 IP 限流。需要交互审批的工具无法通过此入口运行。聊天框轮询运行状态，支持停止和工作流表单。启用历史后显示最近 100 轮中的对话。文件上传支持单次提交的文档和图片，不支持文件夹或 ZIP，图片解析需可用的共享视觉模型。工作流还需在发布版本启用相应的上传类型。

**部署检查**

生成代码使用当前访问的 NexaFlow 站点地址。正式使用时请从访客可以访问的 HTTPS 地址复制。保留片段的 `referrerpolicy="origin"`，反向代理应传递 `Referer` 并保留 Next.js 在 `/embed/{id}` 返回的动态 `frame-ancestors`，不要对该路径额外添加 `X-Frame-Options: SAMEORIGIN`。宿主网站若设置了 CSP，请允许从 NexaFlow 站点加载 iframe，悬浮窗口还需要允许加载 `/embed.js`。登录模式需允许弹出窗口。

## Run 请求身份与文件稳定访问

Agent Console、公开聊天与 Agent API 创建请求，以及 Console/公开聊天重新生成请求，支持可选 `request_id`。客户端对同一次请求重用同一个键；内容冲突返回 `409`。授权范围、分页历史读取、`recovering` 流事件与 API 凭据下载路径见 [运行可靠性与资源准入](RUN_RELIABILITY.md)。
