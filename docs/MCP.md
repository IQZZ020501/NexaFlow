# MCP 接入

MCP 来源支持 Streamable HTTP 与 legacy SSE，通过工作空间工具目录绑定固定 Tool/Version，并使用统一 `tool_invocations` 账本、审批和租约。来源管理仅限创建者，管理员没有读取或管理他人配置的隐式权限；获授权用户按 `view/use` 查看或使用工具，不能转授权或修改配置。整体权限规则见[身份与工作空间](IDENTITY_WORKSPACE.md)。

## 服务授权

在系统管理的「资源授权 → 工具」中，管理员可以为选定成员一次设置自己创建的整个 MCP 服务的「不授权」「查看」或「使用」权限。已有工具权限不同的服务显示「混合权限」，只有主动选择后才会统一。工作空间公共内置工具和个人集成不参与此授权。

来源创建者通过 `GET /api/v1/workspaces/{workspace_id}/tool-sources/{source_id}/permissions/{user_id}` 读取成员权限和当前未归档工具的 `tool_ids`。向同一路径 `PUT` 提交这组 ID 和 `permission`（`none`、`view` 或 `use`），授权和审计记录在同一事务中提交。工具清单变化时返回 409，需重新确认。后续新增工具不会自动继承授权。

## Agent 调用设置

来源创建者可在「工具」中打开 MCP 来源菜单，选择「Agent 调用设置」，再选择要调整的普通工具。

- 请求超时可填 1 至 300 秒，清空后恢复默认值。普通工具沿用部署的 Agent 和 MCP 请求时限，默认均为 30 秒。同步 `tavily_research` 默认 180 秒。模型收到的工具说明建议普通查询优先用 `tavily_search`，明确需要深度研究时再用 `tavily_research`。
- 设置用于新建的 Agent Run，包括已发布应用的新对话请求。单次时限和 MCP 请求时限同步，始终受本轮剩余时间约束。审批恢复、Worker 接管及基于旧快照重新生成时沿用原设置。持久远端任务继续使用下文的契约，直接调用工具的工作流节点沿用工作流时限。
- 对于原策略为 `each_call` 和 `unknown`、同时声明 `readOnlyHint=true` 和 `destructiveHint=false` 的普通工具，创建者可核实行为后勾选「我确认此工具只读，允许子任务调用」。仅完全访问的顶层聊天可以把已绑定的该版本传给只读子任务。远端声明本身不授予权限。授权不改变主任务的审批、API 权限、Workflow 策略、并行标记或超时后的副作用判定。若工具会产生费用，子任务调用同样计费。
- 撤销后，尚未发出的子任务请求会在执行前被拒绝。工具移除或定义改变后需重新设置。来源停用、权限撤销和策略变更继续由统一账本检查。
- 调用超时且远端可能已执行时，聊天显示工具名并提示先核对外部结果，系统保留 `uncertain` 状态且不会自动重试。历史聊天如有对应的超时账本记录，读取时补充提示，原始记录不变。

创建者接口为 `GET` 和 `PUT /api/v1/workspaces/{workspace_id}/mcp-servers/{server_id}/agent-calls`。保存单个工具时传入查询返回的 `version_id`、`policy_revision`，以及 `timeout_seconds`（整数或 `null`）和 `subagent_read`（布尔值）。配置与审计同事务保存。升级需先应用 Alembic 迁移 `202612230001`。可从 `backend/` 运行 `uv run python -m tests.agents.mcp_calls` 验证。

## 连接与网络边界

普通成员创建的来源限公网地址；管理员创建的来源可以采用部署网络策略，但私网或回环访问仍需显式启用 `MCP_ALLOW_PRIVATE_NETWORKS=true`。远程 MCP 支持 HTTP 或 HTTPS，OAuth 令牌端点另有下文的 HTTPS 限制。Bearer 凭据加密保存，响应不返回明文；连接校验 DNS、重定向和代理边界。

本地 stdio MCP 已退役：历史注册保持禁用，命令及存储配置已清除，只能列出或删除，不能刷新、启用、绑定或运行。代码执行与 Skill 脚本使用独立的 OpenSandbox 能力，远程 HTTP/SSE MCP 不需要沙箱。

远程调用保留 content blocks、structured content 和 metadata。超过上下文预览上限的完整结果及读取身份见[工具租约、审批与结果](RUN_RELIABILITY.md#工具租约审批与结果)。第三方平台的内置安装授权流程另见[集成配置](INTEGRATIONS.md)。

## OAuth

HTTP MCP sources support a registered OAuth client configured by the source creator. Enter the provider's authorization, token and revocation endpoints, client ID, optional client secret and scopes. This mode uses PKCE S256 and resource indicators; it does not claim automatic issuer discovery or dynamic client registration. Local stdio MCP has been retired.

Set the administrator-managed public site URL before connecting. Register `<site URL>/app/mcp/oauth/callback` with the provider. Redirect destinations never come from request Host headers. Only the creator can configure, authorize, inspect connection status or disconnect a source; workspace/global administrators have no implicit access. Explicitly granted tool users use the creator's connection, consistent with existing shared Bearer connections.

The callback binds a hashed, ten-minute state to the workspace, source, actor and credential generation. Verifiers, client secrets, access tokens and refresh tokens are encrypted with the persistent platform key. Responses never contain credentials. The callback page removes its query before exchanging the code. A callback is claimed before the token request and cannot replay an exchange whose outcome is unknown.

Token requests use bounded responses, timeouts, no redirects or environment proxies, and the MCP destination policy. Endpoints require HTTPS. Local HTTP testing is restricted to loopback with the deployment private-network override. Public-only destinations use DNS-pinned connections. OAuth is never a fallback from failed authorization to an unauthenticated MCP request.

Before an access token expires, a PostgreSQL row lock grants one worker a refresh lease. Other callers wait briefly and then report busy without dispatching a tool. A worker crash or uncertain refresh outcome requires reconnection rather than replaying a possibly rotated refresh token. Source generations fence late responses after disconnect or reconfiguration. MCP session reuse includes the credential fingerprint.

Disconnect immediately removes local credentials and preserves encrypted revocation intent in an independent outbox. The same intent survives source/account deletion. Celery Beat schedules bounded revocation batches with retry/backoff. A disconnected confidential client requires its secret to be entered again before reconnecting. Provider revocation availability remains an external dependency; disconnect already prevents local use while retries continue.

Owner-scoped routes live under `/api/v1/workspaces/{workspace_id}/mcp-servers/{server_id}/oauth`: GET status, PUT configuration and POST `authorize`, `callback`, `disconnect`. Creating an OAuth source does not discover tools until authorization completes. The callback attempts discovery; a discovery failure leaves the valid connection visible for a manual refresh.

### Validation

From `backend/`, run `uv run python -m tests.tools.oauth` for the local HTTP token/revocation fixture: PKCE, replay, ownership, encryption, rotation, unknown refresh and a callback arriving after disconnect. `tests.tools.oauth_concurrency` checks refresh serialization and expired-lease behavior against an explicitly isolated PostgreSQL URL in `NEXAFLOW_TEST_DATABASE_URL`. Frontend tests cover credential clearing, saved configuration and a single callback exchange under StrictMode. Validate each production provider's compatibility separately.

## 持久远端任务

HTTP and legacy SSE sources can explicitly map one submitted job to four MCP tools: submit, status, result and cancel. This is a NexaFlow connector contract, not an implementation of native MCP protocol tasks. A remote `task_id` or annotation alone never enables it. Local stdio MCP has been retired.

The source creator configures the mapping in the source's **Long tasks** dialog. Other workspace users and administrators cannot change it. For example:

```json
{
  "contracts": {
    "report_submit": {
      "status_tool": "report_status",
      "result_tool": "report_result",
      "cancel_tool": "report_cancel",
      "poll_seconds": 2
    }
  }
}
```

The submit tool receives its normal business arguments and the stable request identity in `_meta["nexaflow/idempotencyKey"]`. It must create at most one job for that identity. Submit, status, result and cancel return structured content containing the same `request_id`, a stable nonempty `task_id`, and `status` (`queued`, `running`, `succeeded`, `failed` or `cancelled`). Result can include additional content and data.

Control tools accept exactly the lifecycle arguments below. Before a submit receipt is available, status and cancel must support lookup by request identity with a null `task_id`. Status and result must be read-only; cancel must be idempotent. A connector that cannot satisfy these requirements must not be enabled as a durable task.

```json
{"request_id": "stable-request-key", "task_id": null}
```

The mapping and controller definition hashes become part of the frozen submit tool version. Configuring or changing them creates a new submit definition and resets any automatic policy grant; new conversations use their selected approval mode, while existing Run snapshots remain fenced. Missing controllers make submission unavailable. One approval authorizes the mapped job lifecycle; it does not authorize unrelated control tools or bypass current source, user, workspace, binding or policy checks.

One `tool_invocations` row still owns execution and the full result. `mcp_remote_tasks` stores only durable remote identity, frozen contract, deadline, progress and cancellation intent. NexaFlow commits `submitting` before dispatch. After a worker crash, both a saved receipt and a lost receipt resume by status lookup; an uncertain submit is never blindly repeated. Reattachment preserves the original deadline and does not consume another submission attempt. Agent tasks use the frozen Run deadline; individual HTTP requests keep their transport timeout. No database transaction stays open while waiting on the remote service.

Canceling the Run queues cancellation in the same transaction. Timeout, lost ownership or uncertain execution also preserves cleanup intent. Beat retries bounded, leased cancellation batches independently of the original worker. Cancel responses must confirm the same job and a terminal state. Deleting a source can make remote cancellation impossible: the retained row records an unconfirmed orphan, rather than claiming success. Disconnecting credentials immediately prevents local use and may leave cancellation waiting for valid credentials. Provider-side cancellation and idempotency remain connector requirements.

Creator routes are GET/PUT `/api/v1/workspaces/{workspace_id}/mcp-servers/{server_id}/long-tasks`. Configurations are limited to 16 mappings and polling intervals from 1 to 30 seconds. Ordinary MCP tools and old Run snapshots retain their existing behavior; old snapshots cannot dispatch a tool newly configured as a durable job.

Validation uses an actual local Streamable HTTP MCP server: completion and result replay, reattachment with/without a receipt, exhausted-attempt recovery, timeout cancellation, ownership checks, changed-policy rejection and missing-controller behavior. Run `cd backend && uv run python -m tests.tools.remote_tasks`. `tests.tools.remote_task_process` requires an explicitly isolated PostgreSQL URL in `NEXAFLOW_TEST_DATABASE_URL`; it kills a worker with SIGKILL after remote submission and confirms one job/one submit after a replacement worker finishes it. Production connector idempotency, result lookup and cancellation require separate compatibility checks.
