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
- 鉴权：`/auth/login|refresh|logout`、`/auth/password-reset/request|confirm`、`/auth/invitations/accept`、`/auth/enterprise/*`、`/health` 与已发布应用资料页的 `/public/agents/{agent_id}/*`、`/public/workflows/{workflow_id}/*` 不要求登录；公开资料页之外的应用访问（会话、Run 提交与流式）仍需登录 Bearer，且属于该工作空间的成员，消费方标识即登录用户 id（不存在访客 Cookie）。`/agent-api/{agent_id}/*` 与 `/workflow-api/{workflow_id}/*` 使用应用级 API Key Bearer 鉴权；其余接口使用登录 Bearer，且需完成初始改密（`require_password_changed`）。
- API 文档：后端 `/docs` 与 `/openapi.json` 保留完整 FastAPI 文档。应用概览的专属文档入口使用 `/agent-api/{agent_id}/documentation` 或 `/workflow-api/{workflow_id}/documentation`，验证对应 API Key 后只展示该应用的 Run 创建、查询和流式订阅接口。
- 流式：登录态 Agent 先 `POST /runs` 持久提交，再 `GET /runs/{run_id}/stream?after={sequence}&live_after={redis_stream_id}` 订阅 NDJSON。`after` 重放 PostgreSQL 过程/终态事件，`live_after` 补发短期 Redis 答案/推理增量；实时事件的 `stream_epoch` 变化表示新 worker 已接管，客户端必须清空已累积的答案和推理后重新累积。公开/API Key 流复用同一 durable Run，只输出固定枚举的安全进度摘要、知识片段数量、答案增量、模型思考过程（`reasoning_delta` 增量与 progress 累积文本）和终态白名单，不返回工具名称/参数、检索原文、System Prompt 或 trace。终态 Run 快照始终覆盖实时片段，断线不取消 Run。请求中的旧 `preview` 字段仅为兼容保留并被忽略，所有 Run 都是持久执行。所有 `/api` 响应默认 `no-store`。
- 系统管理员可访问 `/admin/*`，并以管理员上下文治理所有工作空间；工作空间管理员只能治理自己所在空间的成员、团队和空间策略。

## 接口入口

完整字段、校验和响应模型由运行中的 `/docs` 与 `/openapi.json` 提供；`backend/app/api/v1/api.py` 汇总路由，`app/schemas/<feature>/` 保存契约。主要接口族如下，均以 `/api/v1` 为前缀：

| 接口族 | 用途与详细说明 |
| --- | --- |
| `/auth`、`/workspaces`、`/admin` | [登录会话、成员、团队、治理与权限](IDENTITY_WORKSPACE.md)，以及[企业登录](ENTERPRISE_IDENTITY.md) |
| `/workspaces/{workspace_id}/agents`、`workflows` | [Agent](AGENTS_RUNTIME.md) 和 [Workflow](WORKFLOWS.md) 的管理、发布与运行 |
| `/public/agents/{agent_id}`、`/public/workflows/{workflow_id}` | 已发布应用资料、登录成员的会话和安全 Run 流 |
| `/agent-api/{agent_id}`、`/workflow-api/{workflow_id}` | 对应 API Key 的专属文档、Run 创建、查询与流式订阅 |
| `/workspaces/{workspace_id}/knowledge-bases` | [文档导入、任务、检索与评测](KNOWLEDGE.md) |
| 工作空间下的 `tool-sources`、`tools`、`mcp-servers`、`agent-skills` | [MCP](MCP.md)、[第三方集成](INTEGRATIONS.md)和 [Skills](SKILLS.md) 的目录、版本、授权与调用 |
| 工作空间下的 `automations`、`/hooks/automations/{hook_id}`、`/messages` | [自动化触发、执行记录和个人通知](AUTOMATIONS.md) |
| `/artifacts` 与应用 Run 下的文件接口 | [对话文件](PROJECT_FILES.md)和[生成物的稳定访问](RUN_RELIABILITY.md#文件身份与授权) |

## Run 请求身份与文件稳定访问

Agent Console、公开聊天与 Agent API 创建请求，以及 Console/公开聊天重新生成请求，支持可选 `request_id`。客户端对同一次请求重用同一个键；内容冲突返回 `409`。授权范围、分页历史读取、`recovering` 流事件与 API 凭据下载路径见 [运行可靠性与资源准入](RUN_RELIABILITY.md)。
