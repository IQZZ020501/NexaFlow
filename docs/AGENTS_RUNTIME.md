# AGENTS_RUNTIME 模块（backend/app/domain/agents + application/agents）

## 职责

Agent 业务领域与运行时：Agent CRUD、发布与应用、外部访问身份（已登录工作空间成员/API 凭据）、知识库/工具绑定与权限校验；基于 LangGraph 的多轮工具调用执行（模型 → 可选工具 → 结果 → 模型/回答），事件流式输出，跨模型供应商的会话记忆压缩与用量记录，以及 durable 运行执行（租约/checkpoint、四表持久化、Workflow Agent 子运行续延）。Agent/Workflow 共用同一套 durable Tool 运行时与运行派发入口，工具执行统一记账于 `tool_invocations`。

自建 MCP 连接与 Skills 按创建者管理，工作空间及全局管理员没有隐式访问他人配置的权限；明确的 view/use 授权只允许查看或使用，不允许修改。名称在工作空间内按创建者区分，内置 Skills 继续作为系统能力。既有资源保留原创建者；过去仅凭管理员身份绑定他人 Skill 的应用，需要资源所有者明确授予 use 权限后才能继续执行。共享 MCP 工具继续使用该连接所有者配置的账号，连接凭据不返回给获授权用户。手填 Token 的连接不具备 OAuth 自动续期或远端撤销语义。

## Agent 设置和对话复用

在「设置」里编辑草稿，保存后可在右侧调试。已有发布版要重新发布才会采用新配置。

- 调试预览和站内 Agent 聊天中，单次粘贴超过 2,000 个字符或超出输入框剩余容量的文本会转为 UTF-8 文本附件，单个最多 5 MiB。可以直接发送，也可以另写问题。发送时附件立即移出输入框。草稿和历史消息中都可点「显示更多」查看完整原文。已发送的原文按当前用户和发送时的文件版本读取。运行中的后续任务和问答仍仅支持文字。
- 创建 Agent 后，在「设置 → 交互配置 → 外观设置」中上传头像、选择主题色、填写欢迎语或隐藏 NexaFlow 标识。头像支持静态 PNG、JPEG、WebP，最大 2 MiB、1,600 万像素，居中裁剪为 160 × 160 的正方形。编辑时可在调试区预览，保存只更新草稿。发布后，站内聊天页和[网站嵌入](API.md#网站嵌入)下次加载时使用新版本。恢复默认外观也需要保存并发布。
- 自定义欢迎语最多 200 字，只在新对话中显示，不参与模型提示词。留空时，站内新对话和调试预览随机显示 6 条内置欢迎语中的一条，每隔 20 至 40 秒换一句，连续两次不会重复。网站嵌入窗口默认显示应用描述，描述为空时显示默认问候。旧版 Agent 的 `prologue` 仍不生效，工作流开场白不受影响。
- 「对话引导」可设置最多 4 个推荐问题。推荐问题在输入框下方居中排成一行，窄屏可横向滚动。可手动输入或让当前模型生成带简短标题的问题。按钮默认显示问题摘要，也可自定义文字。点击后会填入完整问题，保留已选附件，用户可编辑后再发送。
- 语音输入需要绑定语音转文字模型。每次最多录制 60 秒，点击停止或在达到时限后确认，才会上传整段录音进行转写。转写结果填入输入框，可编辑后再发送。接入或编辑语音模型时会发送短静音进行[连接测试](model-providers.md#保存前的连接测试)，供应商可能计费。
- 在系统提示词编辑器中输入 `{{` 或点击「插入变量」，选择 `{{current_time}}`（北京时间）、`{{username}}`（调用方用户名，匿名或应用密钥调用时为空）、`{{workspace}}`（工作空间名称）或自定义变量。可在「管理自定义变量」中将 `department` 设为「财务部」，再在提示词里写 `为 {{department}} 生成周报`。变量只在系统提示词或「行为限制」中引用后生效，每次新运行只替换一次。行为限制通过提示词生效，不能替代数据脱敏和权限控制。
- 点击主模型旁的齿轮可调整温度、最大输出长度和受支持的推理强度，留空沿用注册模型的默认值。选择「应用参数」后还需保存 Agent，取消或按 Esc 不改变草稿。可以为控制台或工作空间聊天指定独立的子代理模型。子代理沿用现有工具、权限和运行预算，单独指定的模型采用自身默认参数。
- 在自己的成功回复下选择「保存为技能」，确认后用该轮模型提炼截至选中回复的最近 5 轮内、同模型配置的成功问答片段。附件、工具原始记录和推理过程不参与提炼。检查草稿并移除私人信息后手动保存，在工具页另行发布和授权。

## 聊天范围与原文检索

在调试预览或登录后的聊天输入框点击「+」，可为下一条消息选择知识库或引用历史对话。发送后恢复默认选择，重新生成沿用原消息的范围。查看[请求和响应字段](API.md#agent-单轮聊天范围)。

- 本轮知识库只从 Agent 与技能绑定的有效知识库中选择。发布聊天还要求当前用户能查看所选库。执行和检索时再次核对权限与资源版本，权限失效时不会自动扩大范围。子任务只继承已收窄的知识库。关闭本轮检索不会删除前文已出现的知识。
- 每条消息可引用最多 3 个其他对话。服务器按工作空间、Agent、访问来源、使用者和执行者筛选，固定每个对话当时最新的 20 个可见成功轮次。仅主 Agent 本轮可用 `read_referenced_conversation`，按选择顺序和从新到旧的轮次读取问答及追问，索引从 0 开始，每次最多 12,000 个字符。不会开放附件、工具记录、技能或凭据。后续新增、已删除或被重新生成替换的内容不可读。已经写入回答的内容仍随目标对话保留，引用过其他对话的会话按私密会话处理。
- 主 Agent 在本对话可用 `read_conversation_history(query="编号", role="user")` 精确查找早期原文。区分大小写，关键词最多 160 个字符。省略角色可同时查用户提问、追问和助手回答。每页从近到远扫描至多 20 轮，按字段返回首个命中。未命中时也应检查 `next_offset`。用返回的 `run_id`、`field`、`offset`、`limit` 原样重读即可核对原文。偏移从 0 开始，按 Unicode 字符计数，`excerpt_end` 不包含在片段中。失败轮次只提供问题和未经核实的残缺回答。
- 技能使用记录来自成功的 `load_skill` 和内置指南工具调用。名称按固定版本取值，合并重复项，排除加载失败的技能和个人集成的内部指南。

## 分层关系

```text
api/v1/agents/routes.py + access.py（工作区 CRUD/监控 + 站内公开聊天）
api/v1/responses.py + chat_completions.py → application/chat_completions（应用密钥调用）
   → application/agents/__init__.py（用例门面，重导出 CRUD 与 Run/工具用例）
       → runs/service.py（提交/读取/审批/再生/反馈、可重放与实时事件订阅）
       → runs/executor.py（租约执行、checkpoint、工具账本与终态/恢复）
       → runs/memory.py + children.py + snapshots.py（记忆压缩、子运行续延与执行快照）
       → tools/builder.py + runtime.py（ToolSnapshot → StructuredTool / durable Tool 运行时桥）
       → access/service.py（凭据、限流与外部投影）
       → application/publications/service.py（共享发布访问校验）
       → domain/agents/service.py + models.py（CRUD/绑定/发布编排与 ORM）
       → domain/agents/access/{permissions,publications}.py（权限规则、发布快照）
       → domain/agents/runtime/（LangGraph 状态图执行内核）
       → ports/*（llm/vector_store/mcp/execution 契约）+ adapters/*（供应商实现）
       → ports/tools.py（provider-neutral Tool 契约）
共享：application/tools/runtime/service.py + application/tools/runtime/adapters/（统一 Tool 运行时）
      infra/agents/live_stream.py（实时增量 Redis Stream）
      bootstrap/runs.py（Agent legacy/unified 与 Workflow durable 派发）
      tasks/agents/jobs.py（Celery 任务入口）
      infra/db/repositories/agents/repository.py（持久化仓储）
```

## 文件清单

### domain/agents/（领域层：配置、权限与执行内核）

- `backend/app/domain/agents/models.py` — Agent ORM 模型：`agents`、`agent_publication_versions`、`agent_knowledge_bases`、`agent_api_credentials`，以及 Run 四表 `agent_runs` / `agent_run_states` / `agent_run_snapshots` / `agent_run_events`（身份/谱系、可变状态与租约/checkpoint、创建时冻结快照、只追加事件）。纯 dataclass 实体中 Agent 侧在 `app/entities/agents/models.py`，Run 四表实体在 `app/entities/runs/models.py`（`AgentRun`/`AgentRunEvent`，仓储与用例统一从 `app.entities.runs` 导入），仓储负责 ORM ↔ 实体映射。
- `backend/app/domain/agents/service.py` — Agent 服务层（原 services.py）：CRUD、可用模型/知识库/工具解析（含 legacy MCP 引用兼容）、权限前置校验、发布状态机（应用发布、未发布变更检测）与运行参数编排。
- `backend/app/domain/agents/evaluation.py` — 无副作用的 Agent 评测数据集契约、单样本断言与发布门禁聚合规则。
- `backend/app/domain/agents/access/permissions.py` — Agent 资源权限规则：`AGENT_RESOURCE_TYPE`、view/edit 判定与授权/撤销用例。
- `backend/app/domain/agents/access/publications.py` — 规范化不可变发布快照：schema 版本、定义哈希、配置/资源快照构造与从快照还原。
- `backend/app/domain/agents/approval.py` — 每次 Run 的交互式同意模式（`always_ask`/`ask_risky`/`full_access`）与 Tool/MCP 审批判定。API 预检拒绝非自动审批或不安全的工具。顶层 Responses 和启用后台任务或交互的 Chat Completions 调用使用 `always_ask` 额外确认获准的外部读取，其他 API 调用使用 `ask_risky`。

### domain/agents/runtime/（LangGraph 执行内核）

- `backend/app/domain/agents/runtime/graph.py` — LangGraph 智能体状态图：多轮工具调用循环、模型文本流过滤（含 DSML 解析与增量清洗）与统一轮次/工具预算。
- `backend/app/domain/agents/runtime/executor.py` — LangGraph 执行入口 `run_agent`：可串行化 checkpoint 的保存/恢复；旧 checkpoint 的 RAG/grounding 字段被忽略，系统协议在恢复时更新。
- `backend/app/domain/agents/runtime/tools.py` — LangChain StructuredTool 通用适配、参数 schema 校验、暂停/uncertain/busy 信号与元数据读取。
- `backend/app/domain/agents/runtime/callbacks.py` — 智能体事件总线（`AgentEventBus`/`NexaFlowCallback`）：事件订阅、敏感字段脱敏与 LLM 流式回调。
- `backend/app/domain/agents/runtime/state.py` — 运行状态 TypedDict 定义（消息、事件、轮次、用量、最终答案与待执行工具调用）。
- `backend/app/domain/agents/runtime/session.py` — AgentSession harness：轮次前输入消费、context/extension 生命周期与能力状态恢复。
- `backend/app/domain/agents/runtime/capabilities.py` — 授权能力目录、可 checkpoint 的启用工具集合、search_tools / activate_tools / load_skill。
- `backend/app/domain/agents/runtime/budget.py` — 按冻结预算与实际计数生成每轮状态，区分模型轮次耗尽和工具次数耗尽，并在接近截止时间前提示完成与验证。
- `backend/app/domain/agents/runtime/context.py` — 执行中轮次间上下文估算与摘要，保留工具消息组，摘要调用计入用量。
- `backend/app/domain/agents/runtime/extensions.py` — 受信任项目代码的扩展契约与 context / before_tool / after_tool hooks；不加载用户扩展代码。
- `backend/app/domain/agents/runtime/usage.py` — 各供应商 token/cache usage 的统一归一化，区分已上报与未上报调用。

### application/agents/（用例层）

- `backend/app/application/agents/__init__.py` — Agent 用例门面：重导出 CRUD 用例与 Run 编排/工具构造用例（拆分至 `runs/service.py` 与 `tools/builder.py`），保持调用方入口稳定。
- `backend/app/application/agents/runs/service.py` — Run 编排：创建/准备/入队、列表与读取、工具审批解析、取消与 run 树取消、从源再生（regenerate）、反馈、canonical 工具调用列表、可重放执行消息与实时流订阅。
- `backend/app/application/agents/runs/executor.py` — durable Run 执行（原 agent_executor 职责）：Run 租约/心跳/接管（`maintain_agent_run_lease`）、节点 checkpoint 落库、工具幂等账本（`DurableToolLedger`）与终态/失败收尾，并导出 legacy/unified 恢复候选查询。
- `backend/app/application/agents/runs/memory.py` — 会话记忆准备与压缩：按会话与执行身份读取可用的历史轮次，估算 token 预算，生成摘要并保留近期原文。
- `backend/app/application/agents/runs/session.py` — Console 和站内公开聊天的授权输入追加；消费逻辑在 domain session，队列在既有事件表。
- `backend/app/application/agents/runs/children.py` 负责 Workflow Agent 节点和聊天子任务的完成通知、等待恢复与超时收尾。
- `backend/app/domain/agents/subagents.py` 定义聊天子任务的授权范围、执行快照、结果与进度投影。`backend/app/application/agents/tools/subagents.py` 负责创建子运行、发消息、追问和收集结果，复用已有工具调用账本。
- `backend/app/application/agents/runs/snapshots.py` — 创建 Run 时冻结运行预算、非敏感模型配置指纹和知识资源版本信息（含可检索文档/分块内容指纹）；执行前检查模型或知识漂移。
- `backend/app/application/agents/tools/builder.py` — 工具构造与纯映射（原 agent_tools 职责）：知识检索工具、统一 ToolSnapshot → StructuredTool 包装、MCP 工具构造、Run → response 与错误/输出脱敏。
- `backend/app/application/agents/tools/runtime.py` — 通往 provider-neutral durable Tool 运行时的薄桥（`UnifiedAgentToolRuntime`）：固定幂等身份，并把 `ToolRuntimeResult` 映射回 `AgentToolResult`。
- `backend/app/application/agents/access/service.py` — 公开/API 访问领域：发布上下文解析（Agent/Workflow/Application）、访客 Cookie 与 API 凭据（高熵 token、SHA-256 哈希、轮换/吊销）、外部 Run CRUD/流式投影与清洗、限流与工作区运行日志/会话用户查询。
- `backend/app/application/agents/prompts.py` — AI 辅助 Agent 指令编写（生成/改写 instructions 契约）。

### api/v1/agents/

- `backend/app/api/v1/agents/routes.py` — 工作区 Agent 路由器：CRUD、权限授予/撤销、API 凭据管理、指令生成、附件上传、Run 提交/读取/取消/再生/反馈/审批/流式与重连、日志与会话监控。
- `backend/app/api/v1/agents/access.py` — 站内公开应用资料、成员会话、Run 管理、SSE、工具审批和成员文档入口。

### 共享运行时、任务入口与持久化（Agent/Workflow/测试共用）

- `backend/app/application/tools/runtime/service.py` — durable、provider-neutral 的 Tool 执行：`queue_tool_invocation`/`execute_tool_invocation`、幂等冲突检测、审批等待、busy/conflict 语义、执行前 preflight 与过期调用恢复。
- `backend/app/ports/tools.py` — provider-neutral Tool 契约：`ToolAdapter` 协议、`ToolInvocationContext`（含 resource_snapshot/approval_required/deadline_at）、`ToolRuntimeResult` 与 `ToolAdapterBusy`。
- `backend/app/application/tools/runtime/adapters/` — `ToolAdapter` 实现与工厂：`BuiltinToolAdapter`/`McpToolAdapter`（`builtin.py`/`mcp.py`，含 sandbox/artifact 执行路径），`build_tool_adapter` 在 `adapters/__init__.py`；`image_generation.py` 提供 `generate_image_artifact`，`shell.py` 执行 bash、实时核验 Skill 授权、恢复已批准的依赖并流式登记生成物（均由 builtin 适配器内部分派）。
- `backend/app/application/tools/management/service.py` — Tool 目录、MCP Source 管理与 `view/use` 授权用例。
- `backend/app/application/runs/lifecycle.py` — `cancel_run_tree`：取消 Run 树并结算被取消的 Tool invocation（Agent/Workflow 共用）。
- `backend/app/application/runs/feedback.py` — `update_run_feedback`：终态 Run 的反馈写入与清除。
- `backend/app/bootstrap/runs.py` — Worker 组合入口 `run_durable_application_run`：按 Run 类型（agent legacy/unified、workflow）分派到对应 durable executor 并协调 Workflow Agent 子运行恢复；同文件实现 `enqueue_agent_run`，用例统一通过 `app/ports/runs.py` 委托入队（按 generation 投递 `agents-legacy`/`agents-v2`）。
- `backend/app/infra/agents/live_stream.py` — 按 Run 隔离的 Redis Stream 实时增量（`AgentLiveStreamPublisher`/`AgentLiveStreamReader`，maxlen 4096、TTL 900s、key `nexaflow:agent-live:{run_id}`）。
- `backend/app/infra/execution/sessions.py` / `infra/db/repositories/execution/sessions.py` — 持久化沙箱所有权与 Run 租约核验；`adapters/execution/opensandbox.py` 按 ID 接回、短租约监督、原生 TTL 和清理，`pool.py` 使用 SDK 的共享 Redis 预热池，`resources.py` 保存待 Kata 校准的三档规格。`adapters/execution/capacity.py` 按主机、外部 consumer 与工作空间三个维度在 Redis 记账容量；`opensandbox.py` 的出网策略在每条命令前 reconcile（清理上一位 worker 遗留的放行规则），因此 worker 硬死不会再让该 Run 丢失工作区；创建、执行与销毁共享调用方的整体 deadline。
- `sandbox/runtime/command.py` — 独立执行镜像中的 bash 监督；业务进程不执行子程序。`sandbox/runtime/command.py` 对工作区施加 512 MiB / 20 000 文件的上限，持续增长时以退出码 125 停止命令，并回收旧的导出目录。
- `backend/app/tasks/agents/jobs.py` — Celery 任务入口：`run_agent_job`（agent legacy/unified 运行任务）。
- `backend/app/tasks/maintenance/jobs.py` — 周期恢复编排：agent legacy/unified 恢复、Workflow Agent 子运行 reconcile 与 Tool invocation 恢复。
- `backend/app/infra/db/repositories/agents/repository.py` — Agent 持久化仓储：Agent/发布版本/API 凭据/绑定查询与写入、Agent 维度的 Run 列表与会话记忆读取/摘要保存，以及统一 `ToolInvocation` 的审批/幂等状态落库与 canonical 工具调用视图。
- `backend/app/infra/db/repositories/runs/{runs,leases,events}.py` — Run 四表身份/状态/快照读写、执行租约 claim/renew/requeue/cancel 与恢复候选、Run 事件追加与游标投影。
- `backend/app/infra/db/repositories/runs/session_inputs.py` — append-only 输入队列：RunState 行锁、幂等冲突、数量限制与待消费查询；成功终态使用相同锁。

## 相关测试

Agent feature 测试并入 `backend/tests/agents/` 包，从 `backend/` 以 `uv run python -m tests.agents.<suite>` 运行：

- `tests/agents/agents.py` — Agent 端到端套件：检索策略、租约接管、断线、统一 Tool 固定版本、MCP 审批/只读策略、uncertain、预算、run 树取消与安全边界。
- `tests/agents/chat.py` 验证单轮授权、历史定位、跨会话隔离和技能展示。`tests/agents/replay.py` 对照[录制文件](AGENT_EVALUATION.md#模型录制与回放)检查完整 SSE 事件顺序。
- `tests/agents/unit.py` — 纯单元测试（无数据库/HTTP/网络，仓储与端口打桩）。
- `tests/agents/agent_access.py` — 公开/API 访问域覆盖：`application/agents/access/service.py`、`api/v1/agents/access.py` 与限流 Lua（`infra/security/agent_rate_limit.py`）。
- `tests/agents/agent_services_coverage.py` — Agent services/权限/发布/仓储/tasks 域覆盖。
- `tests/agents/agent_runtime_coverage.py` — 执行内核覆盖：durable Run executor/runs service、记忆、domain runtime（executor/usage/tools/callbacks）与 Redis 实时流基础设施。
- `tests/agents/evaluation.py` — 无网络的确定性生产门禁：直接回答、通用工具循环、无核验即时流式输出、usage 与必需用例聚合规则。
- `tests/agents/harness.py` — harness 确定性循环、能力授权/恢复、Skill 渐进加载、context/扩展 hooks，以及数据库队列/终态与 Console/公开/API Key 隔离、本地模拟模型 durable 执行。
- `tests/agents/subagents.py` 随 harness 套件验证并发、分批等待、消息投递、追问恢复、旧快照兼容、重试去重、访问撤销、预算和取消。可在 `backend/` 单独运行 `uv run python -m tests.agents.subagents`。
- `tests/agents/interactive.py` 随 harness 套件验证提问与回答、权限、取消、重试、图片输入和视觉模型回退。
- `uv run python -m tests.agents.personal_integrations` 验证同一工作空间 Agent 的多用户邮箱隔离、授权与审批、换绑、权限范围和跨版本会话脱敏。
- `tests/agents/mcp_approval.py` — 三种对话模式在 Console/公开聊天中的 MCP 调用、模型决策参数隔离、审批暂停/恢复、账本回放去重与来源停用；由 harness 套件一并执行。
- `tests/tools/mcp_approval_upgrade.py` — 既有 MCP 定义与审批记录不同步时的绑定失败、数据迁移后恢复绑定、禁用保留及迁移幂等；由工具套件一并执行。
- `tests/execution/optional_sandbox.py` — 沙箱关闭、启用、已配置但控制面不可达三态隔离，非执行路径（聊天、知识检索、远程 MCP、说明型 Skill）独立运行，以及跨沙箱启停冻结 Run 权限/预算/截止时间保留回归。

## 交互式 Agent 的内置工具

控制台和已发布聊天的顶层 Run 在创建时记录 `interactive_tools`。这些能力由运行时提供，无需在工具目录绑定。API、自动化和 Workflow Agent 节点不会获得聊天委派能力。

- `ask_user` 仅在缺少关键信息时询问一个问题，最多提供六个选项。提问卡片自动编号，用户可以多选、直接输入或在勾选后补充文字。提交时按显示顺序逐行合并所选原文，补充文字另起一段，整条回答最多 4,000 个字符。Run 进入 `awaiting_input`，通过 `question` 事件和 Run 的 `questions` 字段恢复界面。待回答的表单位于执行过程外，提交后问答收进对应步骤，展开可查看原文。新问题的 `turn` 标记提问轮次，同一调用编号在不同轮次各自保留。调用方向当前 Run 的 `POST /runs/{run_id}/answers` 提交 `question_id` 和 `answer`。问题 ID 对应持久化调用记录。相同答案重试只恢复一次，已结束的问题不能改答。追加任务继续使用 `/inputs`。
- `view_image` 在已授权 Bash 的 Run 沙箱内读取 `/workspace/` 下的 PNG、JPEG 和 WebP。每次读取一张静态图片，单文件上限 5 MiB、1600 万像素，每轮最多四次。Office 文件可先通过已有脚本生成页面预览。模型声明支持 `image_inputs` 时，下一次模型请求临时携带预览，否则使用本次 Run 固定且仍有权访问的 VISION 模型返回分析文字。两者均不可用时隐藏该工具。工具结果、事件与检查点不保存预览字节。

### 并行子任务

新建聊天 Run 在 `interactive_tools.subagents` 中记录版本 2。主 Agent 会优先把可以并行的独立只读调研、分析分给子任务，自己继续处理其他部分，再核对结果并汇总。用户无需点名子 Agent。比较多个平台时，提示主 Agent 按候选对象分工，约定同一套比较维度并要求提供来源。`spawn_agent` 的说明会列出子任务可继承的联网和 MCP 工具。如果只有主 Agent 能搜索，主 Agent 可以先检索，再把必要的公开资料交给子任务分析。具体是否分工由模型判断。简单问题、前后依赖的步骤或用户明确要求独立完成的任务由主 Agent 直接处理。版本 1 的旧快照仍只支持创建和等待。

- `spawn_agent` 接收角色 `role`、完整任务 `task` 和可选的 `expected_output`。每个顶层 Run 最多创建 4 个子任务，最多同时执行 2 个，仍受工作空间、调用者、模型及队列容量限制。每个子任务最多 8 轮、12 次工具调用，不能超过父任务的对应上限，沿用原截止时间。所有模型请求照常独立计量。成功回答的用量汇总包含子任务已记录的用量。
- 同一父任务重复发出 `spawn_agent` 时，若角色、任务和预期输出在校验后完全相同，且原子任务仍在排队或执行、未接收过追加输入，回执会带 `reused: true` 和原来的 `agent_id`。每次新调用仍占用父任务的工具预算并独立记账，复用不创建子任务或重复派发。不同分工、已结束的任务和有追加输入的任务不参与复用。
- 子任务使用同一个 Agent 的固定指令、模型和知识库，保留调用者和执行身份。执行时复查访问权限。可继承父任务已授权、自动执行且无需进一步确认的只读 MCP 和内置 `web_search`。完全访问模式还允许继承来源创建者在 [Agent 调用设置](MCP.md#agent-调用设置) 中明确核准的只读 MCP 版本，调用前复查授权。子任务不能再次委派、提问、执行命令或使用个人集成。它没有父对话历史、个人记忆、上传文件、沙箱或 Skill。主 Agent 需要在委派时提供必要信息，避免传入敏感内容。
- `send_message(agent_id, message)` 让主 Agent 向排队中或运行中的子任务补充信息。回执表示消息已入队。当前模型请求和工具会继续运行，子任务在下一次模型请求前读取消息。提交最终回答前还会检查待处理输入。
- `wait_agent` 可以传入本次 Run 返回的 `agent_ids`，省略时收集全部子任务。尚有目标在执行时，父任务保存检查点，进入 `awaiting_child` 并释放 Worker。子任务完成通知或 Beat 恢复检查会重新派发父任务。模型提前结束或只剩最后一次工具机会时，运行时先收集未完成的任务，再交给模型汇总。
- `followup_task(agent_id, task)` 只能追问已成功完成且主 Agent 已用 `wait_agent` 收集本次报告的目标子任务。分批收集时，其他子任务的完成或收集记录不计入该目标。原子任务重新通过队列准入，沿用同一编号、上下文、剩余轮次、工具预算和截止时间。主 Agent 再用 `wait_agent` 收取新结果。进度卡片随原任务更新，失败、取消或用尽轮次的任务不能重启。
- 一次 `wait_agent` 把报告中的已知知识链接统一为公开引用编号。来源列表按知识片段去重，优先返回本批报告正文实际引用的来源，再按检索顺序补足最多 20 条。需要更多来源时可分批收集。
- 两种追加操作都只允许主 Agent 指向本次 Run 创建的子任务。主任务结束后，即使在同一对话里发新消息，也无法继续操作旧子任务。每个子任务最多接收 32 条追加输入，每条 1 至 4,000 字符。工具调用按父 Run、轮次和调用编号去重并校验参数。输入与调用结果在同一事务内提交，重试不会重复投递。发布版隐藏消息内容、追问参数和内部编号。
- 单个任务失败会返回失败状态，其他任务可继续。取消主任务、主任务失败或到期会停止仍在执行的子任务。一次收集的报告正文合计最多 4,000 字符。优先完整保留短报告，长报告均分剩余空间，失败项只占用状态信息。上下文紧张时计入 JSON 转义开销，缩短正文并标注截断，保留每项的身份、角色和结果状态。成功的知识检索来源随结果带回。主回答的「执行过程」按子任务显示像素头像、昵称、分工和状态，展开可查看工具状态和结果。昵称和头像仅用于界面展示，按本次 Run 的委派顺序分配，追问和重开对话时保持一致。发布版隐藏委派参数与内部子运行编号。

### 重复调用与文件交付

运行时比较最近九轮工具调用的摘要指纹。每轮按工具名、参数、结果和证据标识比较整批调用，忽略调用编号和批内顺序。长度为一至三轮的相同序列连续出现两次，会提示模型更换做法或作答。连续三次时，下一轮停用工具，要求模型根据已有信息回答并说明未完成项。若有待收集的子任务，先收取报告。重复检测沿用原始执行预算和截止时间。

检测涵盖只读查询、纯计算和失败调用。检索结果按实际片段和内容比较，忽略变化的追踪编号。成功执行命令或 Skill 脚本、写入外部系统、产生文件、与用户或子任务交互、收到追加指令都会中断连续计数。检查点只额外保存指纹，恢复时沿用已有计数。

`bash` 和 `network_bash` 报告的 `Output omitted` 会按相对路径逐项跟踪。后续命令或同一 Run 的追加任务须成功导出对应路径才能消除该项。导出其他目录的同名文件仍会报告交付不完整。

## 用户长期记忆与相关问题

已登录用户从头像菜单的「系统管理」进入「记忆」页 `/system/memories`；普通成员也可进入系统管理查看团队和管理自己的记忆。旧入口 `/app/memories` 自动跳转到新位置。每个用户在一个工作空间内共用一份画像，不按 Agent 区分；不同工作空间互相隔离。画像由沟通与工作偏好、明确背景、长期目标和项目记忆条目组成，并额外保存项目进度、Agent 经验和历史任务。后三类只从完成 Run 的最终回答及受限的工具类型和状态证据中自动提取，按用户、Agent、控制台或公开入口和项目范围隔离。支持查看来源、手动添加、编辑、删除、清空及关闭。公开运行按访问者身份读写，执行时使用的发布者身份不会成为画像所有者。项目条目仅在对应个人项目内使用。API Key 与 Workflow 子运行不读写站内个人记忆。

工作空间发布的顶层 Agent 可显式开启[外部用户记忆](API.md#外部用户记忆)。两种对话协议共用按工作空间、应用密钥记录和外部主体摘要隔离的画像。仅在用户明确提出记住或忘记时，后台任务从本轮最后一条用户文本提取信息。API 画像禁止自动提取，发布者、站内用户和工作流子运行不共享该画像。执行和写回前复核发布状态、密钥和画像 ID，清空画像会同时移除待处理任务，避免旧任务写回。

新画像默认使用已有记忆并开启自动提取；已有画像保留保存的开关状态。用户可关闭自动提取，也可手动添加或明确要求「记住／忘记」。公开聊天默认使用记忆，不提供单次跳过开关；关闭工作空间内个人画像后会暂停读取和更新。每个画像最多 100 条，单条 600 字符；回答按范围、过期时间、关键词和任务续接意图选取最多 8 条，内容合计最多 2400 字符。项目内明确要求继续时，优先保留一条匹配的项目进度。询问上次任务时，优先保留一条历史任务。两种意图同时命中时，项目进度排在历史任务之前，两者都排在通用偏好之前。任务记忆不会写入共享用户画像，工具参数、原始输出、凭据和下载令牌不进入任务提取。当前明确要求优先，记忆不授予权限；每轮重新读取，投影不参与上下文摘要。

成功回答在同一事务中持久化提取意图，后台 Worker 经 Beat 恢复派发；每个 Run 最多一项任务，带租约且最多尝试三次。用户画像提取仅基于用户原文，任务记忆必须附最终回答中的可核对引文；模型指引和敏感字段检查排除凭据及敏感个人信息。点击推荐问题不作为新画像事实，再生回答不重复提取。目标及项目条目自动提取后默认 90 天到期；偏好和背景长期保留。关闭、手动修改或清空会递增版本，阻止更早的后台任务写回旧内容。提取是额外的注册模型请求，沿用工作空间用量账本，不计入已完成 Run 的汇总用量。

兴趣主题由迁移 `202612200005` 创建的 `user_interests` 表单独保存，不进入 Agent 的记忆上下文。自动记忆开启时，系统在原有记忆提取请求中从本人非项目对话的用户原文识别主题。明确表达长期关注可以生成待确认建议，普通主题需要在 30 天内出现在至少三个不同对话中。只统计新提取的对话，同一对话多次提问只计一次。

控制台预览和登录后的成员聊天只展示本人最新成功回答对应的建议。用户可选择关注、不感兴趣或暂不处理。暂不处理只收起当前提示，仍可在「记忆 → 兴趣主题」查看来源引文、对话次数和关键词，或手动添加、编辑和删除。选择不感兴趣后只保留屏蔽主题，同名主题不再建议。删除后可以再次建议。关注兴趣不会自动创建抓取任务或开启推送。

回答后的问题推荐以当前问答为先，再参考当前对话、项目及相关画像，最多三个问题；没有有用的后续问题时可返回空列表，不把无关个人信息带入推荐。核心入口为 `application/memories/`、`domain/memories/`、`infra/db/repositories/memories.py` 和 `api/v1/workspaces/memories.py`；迁移 `202611190004` 创建工作空间内按用户唯一的偏好、记忆和提取任务三张表，`202612200003` 和 `202612200004` 增加任务记忆范围与分范围键约束。回归命令为 `uv run python -m tests.memories.unit`、`tests.memories.api` 和 `tests.memories.migration`；前端覆盖在 `tests/agent-memory-page.test.tsx`。

## 运行策略与生产边界

运行恢复、请求幂等、稳定文件授权、资源等待与组合预留、精确引用的契约及验收见 [运行可靠性与资源准入](RUN_RELIABILITY.md)。

- 用户可以在对话中说「生成一张 16:9、2K、高画质的山景封面」。Agent 调用 `generate_image` 时分别传入画幅 `size`（`auto`、`1:1`、`16:9`、`9:16`、`4:3`、`3:4`、`3:2`、`2:3`，兼容 `square`、`landscape`、`portrait`）、分辨率 `resolution`（`auto`、`1K`、`2K`、`4K`）和画质 `quality`（`auto`、`low`、`medium`、`high`）。省略画幅和分辨率时沿用方图 1K。两项都选自动时由支持自动尺寸的模型决定，只指定一项时另一项按方图或 1K 补齐。自动画质沿用模型配置或供应商默认值。
- 分辨率档位对应模型允许的目标像素。支持自定义尺寸的 GPT Image 模型在 16:9 下请求 2K 为 2048×1152、4K 为 3840×2160，方图 4K 受总像素限制使用 2880×2880。已知不支持的组合在发送前拒绝。工具从返回的 PNG 文件头读取 `actual_size`，聊天缩略图下显示实际尺寸，与 `requested_size` 不符时同时显示目标尺寸。保留原图，仍限 5 MiB，不自动重试付费请求。实际画质无法从文件头核实。
- 迁移 `202612310001` 更新已有工作区的生图工具和草稿绑定。上一版已发布的 Agent 和进行中的 Run 继续使用原工具参数及输出格式，仍需通过实时授权和审批检查。重新发布 Agent 后，发布版才能使用新参数。
- 调试页和已发布聊天页支持预览 Agent 生成的 HTML/HTM、Markdown、文本和源代码、JSON/JSONL、CSV/TSV、图片、Mermaid、ZIP 目录、PDF、DOCX、XLSX 和 PPTX。点击文件卡片或 `generate_image` 生成的图片缩略图后，当前页右侧打开预览面板，左侧仍可聊天和发送追问。调试页预览时暂时收起配置区域，关闭后恢复。手机端使用全宽预览，关闭后回到聊天并保留草稿。每个会话共用一个预览面板，切换文件替换当前预览，切换会话关闭预览，并保留原文件下载。预览只提取当前回答轮次中由 `create_artifact`、`generate_image`、历史文件渲染工具、bash 或 Skill 脚本交付的平台文件。历史回答与追问分别保留各自生成物，同一路径在当前轮次展示最新结果，不同目录的同名文件分别展示，历史消息保留原 artifact 版本。预览沿用 5 MiB 上限。普通文件优先通过稳定 artifact ID 和当前登录身份读取，生成图片缩略图使用原有图片链接。签名或图片 bearer 链接仍在 24 小时后过期，关联 Run 的文件字节继续保留。读取检查 MIME、大小，处理超时、撤权、解析失败、重试和关闭时取消。
- HTML 只进入 `sandbox="allow-scripts"` 的不透明源 iframe，先于生成内容设置 CSP，允许内联 CSS/JavaScript 和内嵌图片，禁止网络、子框架、Worker、同源、弹窗、表单及顶层导航。Agent 回答协议引导交付自包含 HTML；普通代码块仍显示源码。
- Markdown、文本、图片、Mermaid、ZIP、PDF 和 Office 同样在不透明源 iframe 内解析，宿主仅通过校验来源窗口和随机通道的消息传递文件字节及翻页状态，不传下载凭据，不将文档挂载到宿主 DOM，不上传第三方服务。CSP 仅开放 `/file-preview/` 的本地静态渲染资源、内嵌媒体和受控 Worker。Markdown 按 UTF-8 解析，支持表格和代码块，内嵌 HTML 显示为文本，链接和图片只显示文字说明。文本和源代码使用本地语法高亮，JSON 支持折叠，CSV/TSV 显示有界表格，图片和 Mermaid 仅通过本地 Blob URL 显示，ZIP 只读取中心目录并显示带文件数和大小的目录树。Office ZIP 先限制条目数及声明解压大小；PDF 使用本地 PDF.js Worker 按页渲染，并保留文本供辅助技术读取。DOCX 保留分页布局；PPTX 展示静态幻灯片并支持翻页；XLSX 展示可见工作表、基本单元格样式、缓存公式结果、同表单系列柱状图和饼图，最多 501 行/50 列并提示截断。支持有界数值色阶、数据条及简单数值比较条件格式，不执行公式或宏。复杂字体、图表、动画和 Office 排版不保证完全还原；旧版 DOC/XLS/PPT 及其他文件保留下载。
- `frontend/scripts/build-file-preview.ts` 用 Bun 独立打包按格式加载的查看器与 PDF Worker，复制字体、CMap、WASM 和许可证到忽略版本控制的 `frontend/public/file-preview/`；`bun run dev` / `bun run build` 自动执行，单独更新查看器可运行 `bun run build:file-preview`。Next.js 仅对该公开静态目录开放匿名 CORS，API 的权限及下载响应头不变。现有镜像构建及 `public/` 复制流程直接包含这些资源，不需要数据库迁移或额外预览服务。

- Agent 内核不预设 RAG 路径。知识库检索、MCP、内置/自定义工具和可执行 Skills 都以 StructuredTool 接入同一模型/工具循环，由模型根据任务选择是否调用；知识工具暴露 `search_mode`（embedding/keywords/blend，默认 blend）等参数，`similarity` 缺省使用 `DEFAULT_KNOWLEDGE_SIMILARITY = 0.5`（归一化余弦下限），单次最多 8 条命中（`MAX_KNOWLEDGE_HITS_PER_CALL`）；选中的命中不会为迁就消息长度被丢弃，超出 `MAX_KNOWLEDGE_CONTEXT_CONTENT_CHARS` 的单条内容就地截断并标记 `content_truncated`，返回条数不超过 `KnowledgeSearchInput.limit`；一次调用会检索全部已配置来源并在来源之间轮流取命中，`knowledge_base` 可把该次调用收窄到单个来源（按名称或 id 精确匹配，仅限该 Run 已授权来源，未知名称报错并列出可用来源）；知识工具的来源说明和引用格式随工具描述提供，不注入通用 Agent 系统协议。没有前置强制检索、证据充分性/来源多样性门控、重复检索拦截、grounding manifest、后置核验或失败替换答案。
- Agent 查询包含明显的混合大小写标识符（如 NexaFlow、MaxKB）或使用「名称 + 平台」等格式时，知识工具会在各库轮流选取结果前，检查库名、文档名、章节、问答表问题或正文是否命中至少一个名称。普通语义查询和工作流检索沿用原策略。
- 检索记录保留在执行过程中。回答只显示正文明确引用、且能匹配本轮成功检索或子任务已收集结果的来源。追加任务前的回答也按各自正文解析引用。无引用、无效链接和未输出完整的标记都不会触发全量来源列表。
- 每个 Run 都属于一个 `conversation_id`，并以 `access_source + consumer_id` 区分控制台/工作区成员、已发布应用的公开访问（消费方为登录用户 id）和 API 凭据；同一工作区、Agent、来源主体、会话最多只有一个活动 Run。未传会话 ID 的旧登录客户端复用最近会话，前端把当前会话写入 URL，并可显式开始新会话。
- AgentSession 把输入消费、CapabilityRegistry、轮次间 ContextManager 和受信任扩展生命周期组合成 harness。Run 目录中已授权的内置 bash、generate_image 与知识检索 search_knowledge 默认启用，并在大目录、activate_tools 和 checkpoint 恢复后持续可用；名称与能力类型必须匹配，不会新增授权或绕过调用审批。它们的 Schema 优先加载，已授权、参数为空的五个内置文件/Skill 创作指南加载器随后使用剩余的 16 KiB 初始 Schema 预算，指南正文仍由模型按需调用读取。其余可选工具不超过 8 项时按配置顺序使用剩余额度，放不下的单个工具延迟加载；更大的可选目录通过 search_tools/activate_tools 渐进选择。顶层控制台调试和已登录的发布版聊天可通过 `connect_integration` 申请当前用户对已选操作的授权。集成指南仅供按需读取，未启用的集成操作通过 `search_tools` 查找。其余工具每轮提供完整名称与启用状态索引，简述及其 JSON 字段开销合计最多 4 KiB，优先展示已启用工具的简述；名称索引不再按字节截断。该目录参与上下文估算并逐轮替换，不累积旧投影。工作区 Skills 初始仅目录，通过 load_skill/read_skill_file 读取固定版本正文和 UTF-8 文件。load_skill 通过实时授权检查后，如果包里含 `.py` / `.js` 且 Run 目录已授权 run_skill_script，就自动激活该工具并随 checkpoint 保存，下一轮可直接执行；Run 包含 bash 时同时返回经过规范化、带版本哈希的 `/skills/` 路径。管理工具只改变内存/下一 checkpoint；run_skill_script 是普通 ledger-backed Tool，真实动作经过审批/幂等/租约策略与外部 OpenSandbox。
- 文件任务应批量检查相关材料，复用源文件未变化的摘要和脚本，尽早保存可用稿，再重开输出验证。Word 指南提供执行镜像中的 `documents/scripts/inspect_document.py`：在受限 JSON 内报告节、段落、表格和物理单元格地址，区分合并网格；`--tables`/行范围用于补查，`--cache` 仅复用同一源 SHA-256、文件名与选择范围的结果。摘要和编辑脚本保存在 `/workspace/project/` 后沿用现有会话文件版本与隔离规则；交付仍以成功导出的 artifact 为准。修改模板时按标签和物理单元格定位，并复查必填项和字数约束。新指南与包含脚本的执行镜像需配套发布；数据迁移 `202611180001` 更新 Word 当前版本、策略定义引用和可编辑绑定，保留原审批/访问规则以及历史发布/Run 快照。
- `execution_sessions` 按工作区、Run、purpose、owner_key 对未关闭记录建立唯一索引。执行前核验 Run 身份、截止时间和镜像/网络指纹，SDK 按 ID 接回；启动租约 60 秒，运行时每 2 秒续期至 15 秒并核验 worker_task_id，失去所有权立即中止。旧 holder 过期后，接管者先清理旧进程；关闭中记录阻止新建，确认销毁后才释放 Redis 容量。生成物、历史渲染器和 Skill/bash 共用 Run 沙箱，终态/取消主动关闭，Beat 回收过期、孤儿与遗留标签。依赖锁在普通重连时直接复用，重建时才重放已批准的安装并返回 workspace_reset。
- `bash` 仅在部署启用了 OpenSandbox（`settings.execution_enabled`）时作为新建 Run 的默认核心能力注入并冻结（同时注入 Skill 脚本执行与依赖安装能力），工具目录、选择器和 Agent 绑定列表继续隐藏它，历史手动绑定保存时自动清除；生产环境强制配置 OpenSandbox，本地开发或测试显式关闭时新建 Run 不注入 `bash` / `run_skill_script` / `install_skill_dependencies`、`execution_profile` 与 `sandbox_requirements`，也不向提示词注入 bash 指令，保持标准预算（300 秒 / 8 轮 / 12 次调用）。启用沙箱时新建 Run 默认冻结 36 轮/64 次调用/900 秒。单次请求最多使用 24 轮，最后一次命令失败或回答截断时可在总上限内再用 2 轮修复。追加请求从前一回答结束的轮次起计算，所有请求共享总上限。模型回答截断且没有工具调用时，每次请求最多缩短重试一次，历史 Run 始终保留原冻结预算、工具集合与截止时间；工作流节点同样按冻结时的 `execution_enabled` 决定是否暴露隐式沙箱能力工具。单命令 1–300 秒，工具截止时间为命令超时加 60 秒并受 Run 截止时间约束。非零退出和超时 124 保留结构化执行结果，模型和执行过程显示命令失败。导出被拒且后续未成功补交，或耗尽预算且文件指南后的最后一条命令失败、尚无新导出时，保留回答并标记文件交付失败或部分交付；输出最多 30 KiB，结束后清理该 UID 的所有进程，outputs 每条最多 8 个、单个 5 MiB 的文件按流登记生成物。控制台时间线显示命令和退出码，外部投影继续隐藏工具参数。
- 所有 Run 统一使用基础环境，镜像和网络策略随 Run 冻结。Bash 及其子进程的文件描述符软硬上限均为 128。参见[沙箱命令与环境](../sandbox/README.md)。
- 顶层交互式 Agent 可按配置使用 `install_dependencies` 安装指定版本的 Python 二进制包或 npm 包，通过 `network_bash` 为单次命令申请 1–8 个具体公网域名。依赖安装和项目依赖恢复均逐次确认。联网命令默认逐次确认，仅当顶层交互对话处于完全访问模式，且全局管理员明确允许全部申请域名时才可免审。部署限制和实时拒绝规则始终生效。普通 `bash` 保持离线。控制台可查看经过限流的实时日志尾部，完整执行结果仍以工具记录为准。
- 等待审批、输入、子任务或模型准入超过两分钟且沙箱空闲时，Beat 可回收与持久文件一致且无依赖锁的沙箱。有临时文件或依赖的沙箱可原地暂停，恢复前核对实例状态。暂停期间继续占用容量，保留原生过期时间和 Run 截止时间。
- 会话生成文件独立于沙箱保存：有持久 Run 的生成物随会话保留，独立工具测试等无 Run 文件仍按 24 小时清理；下载链接保持 24 小时有效期。bash 执行前，按工作空间、应用、访问来源、consumer、执行用户和会话筛选文件，将此前成功轮次（及本轮已导出文件）的最新版本恢复到 `/workspace/outputs/`，保留子目录；旧数据没有路径时使用文件名。每个路径在单个沙箱内只恢复一次，不覆盖本轮编辑，沙箱重建后重新恢复已保存版本。每次修改导出新生成物，历史版本和链接不被替换；重新生成已取代的历史轮次和失败轮次不作为后续编辑来源。删除会话或应用时在同一事务内删除对应文件，工作空间删除沿用级联清理。沙箱仍在每轮结束后销毁，不跨用户共享，也不提供多人共同编辑。
- 每次新建或重连 Run 沙箱只占用单个容器槽位（独立工具测试使用临时沙箱）；公开/API 消费方在并发 Run 间最多同时占两台，SDK 预热池默认关闭，启用时扣减按需容量。本地 stdio MCP 与桥接容器已退役。
- 站内运行中的后续任务通过 `POST runs/{run_id}/inputs` 追加到既有事件表，并只在当前任务产生普通答案后继续执行；`input_id` 幂等、最大 32 条/每条 4000 字符，消费 ID 随 checkpoint 保存。输入与成功终态共用 RunState 行锁，已接受但未消费的任务阻止成功收尾；失败/取消仍保留可读任务。它们不会重置整次执行预算或解除工具审批。Console 与公开聊天在运行中按回车发送后续任务。使用应用密钥的客户端在回答完成后通过 `previous_response_id` 续聊。
- 已激活工具的说明随调用参数定义发送，工具目录只列出其名称和激活状态，把说明篇幅留给未激活工具。窗口充足时，同一工具超过 512 字符且逐字相同的历史结果在模型请求中指向最后一份完整结果，目标调用编号必须唯一。保留最新一组、错误、原始调用和检查点。此步骤不跳过工具执行，也不发起摘要调用。
- 执行中的消息在每轮前检查窗口：先在非活跃末尾工具组内清理重复工具结果，或把可回查的旧工具输出（保留 `result_id` 的命令/MCP 预览、`read_tool_result`、`read_conversation_history`、`load_skill`、`read_skill_file`）精简为带定位与回读指令的引用存根，绝不清理有效错误或对用户消息去重；清理后仍超预算时再执行摘要。叠加层目录、运行时状态、个人画像与精确引用单独计费，不占用近期原文槽位；近期保留以 6 条消息为目标按完整工具调用组动态收缩，必要时超出目标以保留最新完整工具组，被压缩的全部旧历史按连续分块进入摘要模型，长消息在块边界重叠，不再先裁掉中段。目标、用户约束、关键决策、文件位置、待办、已完成工作和重要结果分别写入 `checkpoint.harness.context_memory`，跨次压缩按变更指令与已完成项确定性覆盖/消解旧约束和旧待办，接近上限时自动执行滚动合并；摘要调用沿用按供应商的安全输出上限与思考关闭参数。系统协议、精确引用和最近工具消息组保持完整。摘要无效、被供应商截断、结构化记忆或当前交互无法容纳时显式失败，原消息和检查点不被替换；这与历史轮次准备阶段的最佳努力摘要是两个不同边界。
- 工具输出清理按结果所属的工具调用组匹配声明，兼容不同轮次复用同一调用 ID；每个提取片段根据最新合并的记忆重算记忆头，并随记忆头增长重新划分未处理原文，仍保留完整来源覆盖及工具声明；完整记忆占用过多空间时，记忆头退为当前约束与待办，再不足时不附带记忆头。重新打开的待办移除对应旧完成状态，只有后续新的完成记录才能再次关闭它。全部来源处理完且记忆已能放入窗口时，主动合并失败或超时沿用可用结果；必需压缩失败、来源尚未覆盖完时超时、Run 截止或租约取消仍会终止。所有提取与合并共用原截止时间，已返回的合并用量保留计数。
- 对话模型的 HTTP 错误在控制台 `last_error` 和发布聊天 `error` 中返回状态码及预设原因，例如 `Provider returned status 402: insufficient quota.`。历史记录和流式事件回放采用同一规则。明确的供应商错误类型优先于通用状态码，原始响应体、请求标识和访问凭据不进入面向用户的诊断。前端按界面语言显示原因，供应商余额与工作空间每月 Token 配额分开提示。
- 模型适配层统一 OpenAI-compatible、Anthropic、Gemini、Bedrock、Ollama 等结束字段，`length`、`max_tokens`、`MAX_TOKENS`、`model_context_window_exceeded` 等均表示截断。Harness 不接受残缺答案为最终成功结果，已流出的残缺正文发送 reset；截断的工具调用沿用未执行错误反馈，让模型缩小参数后重试，不会执行部分参数或重放已经执行的动作。
- MCP 单次完整结果以 UTF-8 JSON 计，最多保存 2 MiB；超过 24 KiB 上下文上限时，模型收到文本预览、摘要、`result_id` 与字符总数，完整 `content` / `structuredContent` / `_meta` 随结果在同一租约校验事务中写入 `tool_invocations.full_result`，不额外建动作账本。内置 `read_tool_result` 按 `result_id`、字符 `offset` 和 `limit` 读取，每页最多 12,000 字符且编码后不超过 24 KiB，依 `next_offset` 继续到 null；每次读取校验工作区、Run、执行用户、访问来源及结果终态，该工具不开放跨 Run 读取；`read_conversation_history` 可在六项会话身份一致时按来源 Run 读取已成功历史任务的完整结果。`exact_references` 同步保留带可用 `result_id` 的失败工具结果及跨 Run 回读结果的来源 `run_id`。完整结果随账本清理，Worker 重启后可继续读取。超过 2 MiB 的结果明确标记仅有前缀且完整内容未保存，保留远端实际成功/错误状态。
- 历史成功 Run 以真实 `user`/`assistant` 角色恢复。控制台和已发布网页聊天还会保留失败轮次的原问题，并将残缺回答标为未完成、未经核实。追问沿用用户明确给出的候选对象，指代仍不清楚时先查历史再澄清。历史预算使用模型窗口的 80% 扣除基础消息、工具定义及回答预留，不再固定限于 12000 个估算 token；长度仍按每字符约 1 token 保守估算。预算内直接复用已有摘要和后续轮次。超预算且有历史回读工具时，先从最早的轮次起将较长的旧附件替换成原文引用，保留最近一轮原文。若完整问答和已有摘要因此能放入窗口，跳过模型摘要且不移动摘要锚点。仍超预算或达到 50 条历史读取上限时，以结构化交接摘要（目标、当前约束、关键决定、已完成及精确引用、未完待办；新约束覆盖旧约束、已完成消解旧待办）在单次超时内按需多批滚动压缩较旧轮次并在最后被覆盖的历史轮次上保存摘要，避免旧轮次直接滑出读取范围。压缩优先保留最近 6 轮，按大小减少保留轮次，紧预算下历史长附件优先降级为 `read_conversation_history` 引用以完整保留问题与回答；目标为摘要与近期内容合计降至历史预算的一半；单次输入受限时仅推进确实覆盖的旧轮次，不标记未读历史为已压缩。
- 历史摘要提示最多输出 2000 字符（小窗口进一步缩小），调用限制输出 token 并最多等待 10 秒，DeepSeek 摘要单独关闭思考且不改主回答参数。空白、超长或供应商标记截断的摘要不会覆盖旧摘要；失败时回退到现有摘要与近期历史，不阻断当前问题，原始 Run 记录始终保留。已返回的供应商用量即使摘要无效或保存失败也计入 Run 摘要用量，独立的注册模型额度账本继续按请求结算。
- 实际调用历史摘要或轮次间上下文压缩时，先发送持久化 `compaction` 过程事件，再按结果更新同一步骤；仅复用历史时不生成此事件。调试页与已发布聊天页显示「正在压缩历史对话」「历史对话已压缩」或「历史对话压缩未完成」，断线后随已有事件恢复。公开投影只提供状态与轮次，不包含历史正文、摘要或压缩提示词。
- `model_usage` 累加 Agent loop 与摘要调用的实际供应商用量，并单列 compaction、cache read/create 与未上报调用数。系统不会为未返回 usage 的供应商猜测计费 token；服务端 prompt cache 的写法仍由各供应商 SDK 决定，不伪造跨供应商通用的 `cache_control`。
- Run 创建时冻结整次执行时长、模型轮次和工具调用次数三项生效执行预算；`max_knowledge_calls`/`max_knowledge_rounds`/`max_model_tokens` 继续写入快照以兼容历史 Run，但自适应检索与 Agent 执行已不再用它们作为硬门禁。总截止时间只在第一次成功 claim 时写入，worker 重试、租约接管和 checkpoint 恢复不会刷新；控制台和公开 Agent 对话每次最多等待审批或回答 30 分钟，在期限内恢复时会把等待时间加回执行截止时间。每轮模型请求附带替换式状态，明确当前/总轮次、已用/总工具次数和实际截止时间余量；接近收尾时提示保存与验证，最后一轮与工具次数耗尽分别说明原因，避免把轮次耗尽说成工具次数用完。该反馈复用已有计数和截止时间，不重置预算。每次工具调用仍有独立硬超时。调用超时或结果不确定时，Agent 结束本轮并标记失败，不把这次调用交回模型重试。达到最后一轮时不再向模型暴露工具。工具预算耗尽时，所有能力一致撤下工具 schema，允许模型用已有结果完成答案；超预算批次在执行前整批拒绝并返回失败工具结果，随后撤下工具让模型用已有信息收尾，而不是令整个 Run 失败。模型供应商的上下文窗口和单次输出限制仍然生效。
- HTTP 只提交/观察 Run；Celery Agent worker（`backend/scripts/worker.py --role=agents`，线程池中的所有 Run 共享进程内同一个事件循环；任务入口 `app/tasks/agents/jobs.py`，经 `app/bootstrap/runs.py` 派发到 `app/application/agents/runs/executor.py`）用数据库租约执行，节点 checkpoint、过程事件游标和工具账本均持久化。答案与推理 delta 不写 PostgreSQL，而是进入按 Run 隔离、限长并带 15 分钟 TTL 的 Redis Stream；API 把 Redis 增量与数据库事件合并到同一条 SSE 连接。客户端分别用 `after` 和 `live_after` 恢复持久与实时游标，终态数据库快照负责最终校正；Redis 不可用时自动降级为过程事件加完整终态答案。断开 SSE 连接不会取消 Run。
- Run 持久层按职责拆分：`agent_runs` 只保存身份、调用者、谱系、反馈和 trace；`agent_run_states` 保存状态、租约、总截止时间、checkpoint、结果与模型用量；`agent_run_snapshots` 保存创建时冻结的执行配置、预算字段（三项生效 + 三项兼容）、非敏感模型配置指纹和知识资源信息；`agent_run_events` 只追加事件。版本化 Run 若检测到模型端点、凭据版本或请求参数漂移，以及知识权限被撤销，会在执行前失败关闭。所有 Agent/Workflow/测试工具执行统一写入 `tool_invocations`，不再维护第二套工具调用账本。
- 发布前真实质量门禁使用 `backend/scripts/agent_eval.py` 调用现有工作区 Run API，按答案、工具、来源数量、token、模型调用数和延迟断言；数据集与运行说明见 `docs/AGENT_EVALUATION.md`。报告不保存问题、答案、证据正文或令牌。
- 内置工具和 MCP 工具在 Agent 草稿中保存稳定的 `ToolRef(tool_id, version_id)`，发布版本和 Run 再冻结完整 ToolSnapshot。Tool/Source 禁用、授权撤销、成员失效或策略漂移会在 dispatch 前 fail closed，不静默换到新版本。
- MCP 聊天审批统一由每次 Run 冻结的对话模式决定：请求批准（`always_ask`）在每次 MCP 调用前确认；按策略自动执行（`ask_risky`）由当前模型结合用户请求和调用参数选择直接执行或请求确认，授权或影响不明确时请求确认；完全访问（`full_access`）自动通过已授权工具的交互审批。新 Run 冻结 `mcp_approval_version=2`；中间档的模型决策随工具调用一起保存，缺失或无效决策默认确认，不增加辅助模型请求，审批恢复不重新决策或重复派发。执行参数与审批决策分离，远端 MCP 只收到原始业务参数。旧 Run/checkpoint 保留原策略语义。工具页不再提供 MCP「管理工具」及逐工具执行策略入口，连接、刷新、来源启停和删除继续保留。刷新产生新定义时，把策略版本同步到新定义并清除旧的自动/只读授权、保留禁用；旧 Run 快照仍因定义或策略漂移被拦截。数据迁移 `202611190003` 为既有工作区补齐同样的同步：只更新上游可用且未归档工具中版本或哈希已漂移的策略，保留显式禁用，不改写工具定义、应用绑定或历史 Run 快照；已经同步的策略保持原状。API Key 不采用模型自动决策，继续要求已授权的自动只读工具；Workflow 沿用冻结的工具策略与既有审批机制。远端 `readOnlyHint` 等注解不能单独授予权限。副作用调用携带稳定幂等键；传输超时、worker 在外部调用后崩溃或结果未落账时在调用账本中标记 `uncertain`。Agent 本轮失败，禁止自动重试。用户再次发起请求前应先核对外部结果。远端 MCP 若不兑现幂等键，系统提供的是保守恢复而非跨系统 exactly-once。
- Agent 创建者可以私有发布，只有同时为工作空间管理员的创建者才能发布到工作空间。发布固化当时的模型、知识库、常规工具版本和个人集成操作范围。后续草稿修改不会改变已发布版本。草稿查看授权与发布范围独立。
- 私有发布允许创建者使用个人主模型和本人邮箱。私有版本在资源快照中记录 `publication_scope=private`，使用发布快照 schema v2。聊天只允许本人使用当前版本，定时任务可固定同一范围内的旧版本。执行、恢复和邮箱调用时复核用户及版本。私有聊天不开放子任务委派。私有版本不向其他成员展示问题和回答。
- 工作空间发布沿用 schema v1。分享页和自动化保留发布者的执行身份，个人集成单独按调用者 `consumer_id` 解析。共享版本只固定平台、操作清单和目录摘要。机器 API、嵌入、Webhook、工作流和子任务不能使用个人集成。管理 API 凭据需要管理员权限。机器 API 只允许原有 API 策略已授权的只读工具。
- [个人集成](INTEGRATIONS.md)通过 `GET /api/v1/workspaces/{workspace_id}/integrations/catalog` 提供无需安装的操作目录，Agent 的 `integrations` 字段按平台保存显式操作清单。迁移 `202612270001` 增加 `agents.integration_operations`、`agent_integration_consents` 和 `automations.integration_grants`。授权问题绑定工作空间、调用者、Run、调用记录和操作清单，确认时检查连接代次。提交授权后用检查点中的工具继续原任务，后续任务仅复用与该 Agent 配置摘要、操作定义和账号连接代次匹配的授权。派发时再次核实运行归属和具体工具。
- 控制台和登录成员聊天创建 Run 时可用 `integration` 指定平台及可选操作，例如 `{"provider":"mailbox","operation":"list_emails"}`。选择参与请求幂等校验，保存在 `interactive_tools.selected_integration`，不改写用户原文或 Agent 配置摘要。未获授权时，首个检查点和授权问题在同一事务提交，计入工具调用预算。保存授权时以卡片列明的完整操作范围为准，本次 Run 的个人工具在创建、授权恢复和派发时都受选择限制。
- 个人集成会话从工作空间高频问题中排除，管理日志对其他人隐藏问题、回答和错误详情。判定范围包括同一工作空间、Agent、入口、使用者和对话内的其他轮次，防止换版后追问带出历史内容。对话次数和用量仍可统计。
- 公开访客 Cookie 和 API Key 都使用高熵随机值，数据库只保存 SHA-256 派生标识或密钥哈希。外部提交同时受 Agent 总量桶和来源主体桶限流；Redis 不可用时成本型请求失败关闭，不先排队后补跑。
- 站内公开聊天复用内部 durable 事件链，HTTP 契约只投影固定枚举的分析、知识检索、工具调用、回答生成状态、知识片段数量与模型思考过程（`reasoning_delta` 增量及 progress 上的累积文本）；工具名称/参数、检索原文、System Prompt 和 trace 不离开内部边界。
- 应用密钥调用统一使用 [OpenAI 兼容接口](API.md#openai-兼容对话)。两个 SSE 入口仅转发可公开的回答，不推送内部推理或命令日志。Responses 和启用后台任务或交互的 Chat Completions 在表单或已授权只读工具需要确认时返回函数调用。

- 退役字段：数据库及 Run API 的 `grounding_status` / `grounding_meta` 尚未做删列迁移，新运行固定为 `skipped` / `{}`，不显示或投影核验事件。Skill 升级 schema-v2，拒绝旧 retrieval/stop/evaluation/budgets；旧测试包重新创建，不保留全局预算钳制。知识/工具引用仍受授权与审批；脚本只允许绑定版本的 .py/.js，执行镜像/网络指纹随 Run 冻结。可执行 Skills 通过 `install_skill_dependencies`（隐式绑定，`application/agent_skills/dependencies.py`，含 egress 域名校验与 OpenSandbox 执行）与 `run_skill_script` 参与同一 ledger；内置 `generate_image` 工具按调用冻结 image 模型资源快照并写入 artifact store；Agent 可在设置页选定一个生图模型（`agents.image_model_id`，冻结进运行配置快照，重试不会静默换模型），未选定或非 Agent 调用（Workflow/测试工具）回退到工作空间唯一启用的生图模型；工具接受可选的 `filename`（模型依据用户原话起名，缺省用提示词首个分句），由 `domain/artifacts/services.py::artifact_filename_from_label` 清洗与截断，下载文件名与聊天展示都用它。内置工具定义变更（例如新增参数）通过一次性 Alembic 数据迁移前滚已有工作区：新版本按定义哈希生成，迁移同时把 `tools.current_version_id` 与 policy 的 `tool_version_id`/`definition_hash` 指向它，已绑定旧版本的 Agent 继续执行其固定版本。
