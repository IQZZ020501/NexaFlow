# 身份、工作空间与资源权限

## 登录、租户与治理

身份与工作空间服务管理账号、登录会话、成员、团队、邀请、密码重置、资源授权和治理。核心资源按 `workspace_id` 隔离；跨领域共享模型在 `backend/app/domain/platform/`，公开用例与仓储遵循[模块化单体](MODULAR_MONOLITH.md)的分层规则。企业登录的服务商配置见[企业身份](ENTERPRISE_IDENTITY.md)。

- 密码登录支持用户名或邮箱；邮箱忽略大小写，输入首尾空格会被移除。API 沿用 `username` 字段，最长 255 字符。精确匹配的用户名优先于邮箱，同一账号的两种登录方式共用账号限流，停用账号及过期临时密码仍被拒绝。
- 企业登录连接须配置企业或租户标识，通用 OIDC 使用固定的 Issuer URL。首次登录会在连接所属工作空间创建独立的普通成员账号。相同连接下的同一身份再次登录时复用该账号，不按邮箱合并，也不支持手动改绑。旧版飞书连接的租户为空时，管理员补齐后才会显示在登录页。公开查询按访问来源限流，返回展示名称、供应商类型和登录地址。
- 刷新接口每次更换 HttpOnly 刷新令牌。数据库只保留哈希，旧令牌被提交到刷新接口时撤销对应会话。浏览器使用 Web Locks 串行化跨标签页续期。
- 工作空间保留天数作用于该工作空间的审计日志。系统级审计保留期仍适用于所有空间，空值不启用对应层级的清理。配额按北京时间的日或月计算，每个周期每种配额首次达到阈值时记录一条运维日志。
- 模型注册和更新接口接受 `rate_limits`，可分别设置 `rpm` 和 `tpm`。已登记 LLM 在提交供应商前按部署数据库的分钟窗口累计请求和 token 预留，达到任一上限返回带重试时间的 429。TPM 使用与工作空间月度准入一致的保守估算。

## 权限与生命周期

- 系统管理员（`is_global_admin`）是平台级治理者：可创建、管理和审计所有工作空间，并治理跨工作空间的成员、团队、运行与安全策略；工作空间管理员负责本空间成员、全部团队及空间级策略。资源级授权仍按工作空间隔离并记录审计。
- 角色只有 `admin`/`member` 两级，且**不参与资源可见性**：知识库、Agent、Tool 与 Agent Skill 都按「创建者 + `ResourcePermission` 显式授权」判定（知识库和 Agent `view/edit`，Tool 不可转授的 `view/use`，Agent Skill `view/use`），工作空间管理员与系统管理员都不能看到或管理别人的资源。授权管理（`require_can_manage_permissions`）与归档恢复也只限创建者；例外是工作区公共的 builtin 工具（管理员仍可治理其策略与测试）。运行遥测（`/logs`、`/conversation-users`、`/monitoring`）保留管理员只读入口，用于工作区运营。
- 资源文件夹是「谁的目录谁管」的私有结构：任何成员都可创建目录（根目录，或自己可见的目录下），可见范围只有创建者本人，以及通过 `ResourcePermission` 授权或自己拥有的知识库/应用/工具/模型（`ResourceFolderType = knowledge|application|model|tool`）所揭示的目录链（含祖先）；系统管理员与工作空间管理员都不再看到别人的目录。改名、移动、删除仅限创建者（系统管理员保留平台级兜底）。资源本身仍按 `view/edit` 授权判定；前端把「归入不可见目录」的资源显示在根目录，避免列表丢项。
- 团队是组织标签：支持成员管理（添加/列表/改角色/移除，需团队管理员或工作空间管理员；团队本身的创建/改名/删除需工作空间管理员），不参与资源授权；团队成员必须是工作区成员。
- 知识库 owner（`created_by_user_id`）可通过 owner 转移接口变更；资源权限只有创建者本人可管理（工作空间管理员不再代管别人的知识库）。
- 删除工作区会在同一事务内级联删除知识库、Agent/运行记录、MCP、模型、团队/成员及资源授权；存在 queued/running 知识任务时返回 409。向量集合和对象存储文件由持久清理记录交给 Celery 异步删除，失败后自动重试。
- 永久删除用户保留已创作内容、运行与工具调用历史、不可变快照：历史作者 id 按不透明字符串保存，不通过 users 外键阻止删除。账号自身的数据由 `application/identity/service.py::delete_user_permanently` 显式清理，包括刷新会话、工作区/团队成员、上传、用户创建的 MCP Server 和其授权的 Agent Skill / Application Tool 绑定；临时上传先写持久清理意图。Python Tool 已退役，不会在删除创建者后转为公共工具。
- 敏感写操作（创建/修改/删除）一律 `record_audit_log`。
- Tool 默认 owner 私有：创建者负责配置管理，获授权者按 `view/use` 查看或使用，不能管理配置或转授权；builtin 工具属工作区公共资源（所有成员可用、管理员可治理）。自建 MCP 服务器及其工具策略由创建者管理，管理员无隐式管理权。`view` 提供目录/详情读取（凭据类字段无条件脱敏，不因权限等级多返回），`use` 还允许绑定到自己的 Agent/Workflow；撤销、Source/Tool 禁用、成员失效和策略漂移在 dispatch 前重新校验。
- MCP 来源由创建者管理，Bearer token 加密保存且不返回明文。公网/私网边界、OAuth 和远端任务配置集中在 [MCP](MCP.md)。
- Agent、Workflow 与 Tool 测试都固定 Tool/Version 快照并写 `tool_invocations`；builtin/MCP（含内置图片生成、bash 和 Skill 脚本）只在 `app/application/tools/runtime/adapters/` 内分流（工厂 `build_tool_adapter`）。

## 相关测试

在 `backend/` 下以 dotted module 运行（`uv run python -m …`）：

- `tests.identity.identity` — 身份认证端到端：登录/刷新/登出、刷新会话落库与审计日志、账号删除对会话/Tool/审计的联动
- `tests.identity.enterprise_identity` — 企业登录配置、独立账号、OIDC 令牌校验与会话撤销
- `tests.identity.email` / `tests.identity.smtp` — 邮件与密码重置、SMTP 设置与传输回归
- `tests.platform.workspaces` — 工作区端到端：CRUD、成员管理、跨工作区访问隔离、全资源级联与外部存储清理重试
- `tests.platform.teams` — 团队端到端：CRUD、管理员成员管理与跨工作区团队成员约束
- `tests.platform.resource_folders` — 资源文件夹 CRUD、层级、资源移动与成员可见性
- `tests.platform.system_governance` — 治理设置、健康探测与空间清点/系统日志入口
- `tests.platform.workspace_admin_coverage` — 工作区/身份/团队/admin 域覆盖套件（纯脚本，逐块独立内存库）
- `tests.platform.unit` — 平台域单元测试片段
- `tests.tools.tools` — 统一 Tool 目录/持久化/迁移回归：目录契约、租户隔离关系、授权与网络策略迁移、版本不可变
- `tests.tools.unit` — 工具域单元测试片段
- `tests.infra.mcp_transports` — Streamable HTTP/SSE 传输、凭据隐藏、不支持传输拒绝、Run 会话复用与取消行为
- `tests.infra.infra_unit_coverage` — 基础设施覆盖聚合：本模块的平台/团队/工具/MCP/身份仓储与领域行为（`tests.infra.unit`、`tests.infra.architecture`、`tests.infra.logger` 为同包的其他片段）
