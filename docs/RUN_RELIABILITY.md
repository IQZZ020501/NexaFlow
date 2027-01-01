# 运行可靠性与资源准入

系统通过以下机制实现持久运行：活动 Run 恢复、创建幂等、文件稳定身份、资源等待与组合准入、独立于摘要的精确引用。继续复用 PostgreSQL Run 四表、统一 ToolInvocation 账本、Celery 与 OpenSandbox，不增加常驻服务。

## 并发准入、有界排队与取消

任务执行额度和模型请求额度分开控制，所有 Worker 通过 PostgreSQL 事务锁核对，扩大 Worker 数量不会绕过全局上限。继续复用 Run 四表；等待时间、截止时间、下次尝试时间和原因保存在 `agent_run_states`，模型占用记录复用 `model_usage_reservations`。Redis 中只有合并唤醒提示，丢失后由 Beat 恢复。

| 策略 | 默认值 | 高级环境覆盖 |
| --- | --- | --- |
| 全局运行数 | 24 | `RUN_CONCURRENCY` |
| 每工作空间运行数 | 12 | `RUN_WORKSPACE_CONCURRENCY` |
| 每调用方运行数 | 4 | `RUN_CONSUMER_CONCURRENCY` |
| 全局待完成任务容量 | 1000 | `RUN_QUEUE_SIZE` |
| 每工作空间待完成任务容量 | 100 | `RUN_WORKSPACE_QUEUE_SIZE` |
| 每次连续资源等待上限 | 300 秒 | `RUN_QUEUE_WAIT_SECONDS` |
| 每注册模型请求并发 | 16 | `MODEL_CONCURRENCY` |
| 全局模型请求并发 | 24 | `MODEL_GLOBAL_CONCURRENCY` |
| 公开/API 单应用频率上限 | 300 次/分钟 | `AGENT_EXTERNAL_AGENT_RUNS_PER_MINUTE` |
| 公开/API 单调用方频率上限 | 30 次/分钟 | `AGENT_EXTERNAL_CONSUMER_RUNS_PER_MINUTE` |

容量按所有非终态 Run 计算，包括运行、审批、表单和子任务等待，以便恢复或重新排队时仍有预留位置。调用方按工作空间、访问来源和 consumer 身份隔离。模型额度覆盖注册 LLM 的请求，包括工具后续调用、上下文压缩等；Embedding、Reranker、Vision、生图和 Sandbox 仍使用各自的治理机制。

- 创建时容量已满，返回 HTTP 429 和 `Retry-After`，不插入新 Run。自动化和 Workflow Agent 子运行也经过同一容量检查。
- 筛选候选任务时先读取有效租约的任务编号、工作空间、访问来源和调用方。全局运行额度已满时立即返回，有空位才读取队列的调度字段。候选筛选不加载检查点和结果正文，多个工作空间参与竞争时才查询这些空间的上次准入时间。过期处理仍在筛选前运行。
- 普通提交只唤醒调度器；调度器按空闲运行数投递，不把整个持久队列复制到 Celery。工作空间按上次准入时间轮转，空间内按 FIFO 选择当前具备调用方额度且已结束冷却的任务。额度不足的调用方不会阻塞同空间的其他调用方；这是工作空间间的公平调度，不承诺同一空间不同调用方严格轮转。
- 数据库领取仍原子复核，相同 Run 的重复或迟到消息不能占用第二个运行名额。Worker 续约时同时核对归属与租约到期时间，PostgreSQL 使用数据库当前时钟。租约到期后即使尚未接管，旧心跳也不能重新占用已释放的名额。未领取的投递在租约窗口之后才可重发。
- 本地模型并发或 RPM/TPM 容量不足时，Agent/Workflow 保存检查点并归还 Worker，持久化 `model_capacity` 或 `model_rate_limit`。等待不消耗执行重试次数，不重置原执行截止时间。Workflow 同批已完成节点保持完成，恢复时仅重试尚未执行的节点。
- Agent 轮次间压缩完成后，在申请下一次模型调用前先保存摘要、消息和用量。后续请求遇到限流时，恢复直接使用已保存的压缩结果，该次等待不消耗模型轮次。
- 连续排队超过上限会失败，返回明确的排队超时原因。同一事务结算未结束的工具调用、结束等待或运行中的工作流节点，并标记需关闭的执行会话。已批准但尚未执行的调用记为失败，可能已有外部影响的运行中调用沿用原有不确定结果规则。审批、表单或子任务恢复会初始化新的排队截止时间，并受原执行截止时间约束。
- 模型完整响应或明确拒绝会释放模型占用；超时、取消或不确定响应保守保留有界占用，避免远端仍在执行时重复占用额度。占用到期与 Token 账务结算独立，未知用量不能自动按零结算。
- Console 与公开 Agent/Workflow 通过快照和持久 `waiting` 事件展示等待原因。排队或模型等待不清空已输出内容，终态不被迟到等待事件恢复。公开 Workflow 支持重新打开后的观察和取消，对外后台任务通过 `POST /v1/responses/{response_id}/cancel` 取消，需要同一应用密钥和有效的发布权限。

隔离链路压测从 `backend/` 运行，必须显式指定空的、仅供测试的本机 PostgreSQL 与 Redis 数据库；数据库名包含 `test`，脚本拒绝已有表或 Redis 键：

```bash
uv run python scripts/harness_load.py \
  --database-url "$NEXAFLOW_LOAD_TEST_DATABASE_URL" \
  --redis-url "$NEXAFLOW_LOAD_TEST_REDIS_URL" \
  --requests 100 \
  --output /tmp/nexaflow-harness-load.json
```

最近一次隔离结果见 [HARNESS_LOAD_RESULT.json](HARNESS_LOAD_RESULT.json)：100 个混合提交中 98 个完成、1 个排队取消、1 个主动设置为排队超时；四个工作空间均进入首轮准入，运行上限 4、每空间/调用方上限 2、模型上限 2 均未突破。总耗时约 92 秒；这些延迟包含故意阻塞模型及验证 429 的时间，不代表真实业务延迟。

脚本应用迁移，启动隔离 API、两个 Agent Worker、一个调度 Worker 和本地模拟模型。它验证跨四个工作空间的 Agent/Workflow 混合请求、运行与模型占用上限、重复投递、取消、排队超时和 429，并报告 P50/P95/P99。退出时关闭自建进程，保留测试数据便于检查；再次运行使用新的空数据库。这里测量的是排队与执行链路正确性，真实供应商延迟、生产容量和 Sandbox 安全/资源验收需要独立环境测试。

## Run 恢复与创建

新 Run 使用版本化能力快照和 `agents-v2`。历史快照仍可能由 `agents-legacy` 投递，旧 Tool ledger 的兼容实现集中在 `application/agents/runs/legacy_tool_ledger.py`，继续读写同一 ToolInvocation 表。退役前需要在部署现场按 `agent_run_states.worker_generation` 检查所有非终态 Run，并确认 broker 中没有旧队列的就绪或未确认投递。历史快照里的 `plan` 和 `grounding_*` 仍可读取。

- 控制台和公开 Agent 对话每次等待审批或用户回答的上限为 30 分钟。到期后提交决定会返回 HTTP 409，本轮标记为失败。主动停止仍记为取消。Workflow 表单和自动化任务沿用各自的等待规则。
- 后台 Worker 每分钟检查一次，每批最多处理 200 条等待中的对话。旧版本因工具结果不确定而暂停的对话无需等满 30 分钟。处理时保留 `uncertain` 调用记录，结束本轮并释放对话占用。项目可以在所有对话结束后解散，历史对话仍可查看。
- Console 和公开聊天读取历史后，继续观察原来的 queued/running/awaiting_approval Run。恢复观察不创建新 Run，也不执行新的工具调用。
- 流层遇到过期 Worker 租约，发送 `recovering` 快照并继续观察；只有数据库已保存的成功、失败或取消状态才结束流。Beat 和既有租约机制负责恢复执行。
- 控制台和已发布网页聊天的顶层 Run 因模型断流等异常进入失败终态时，持有租约的 Worker 会随失败状态保存本次执行中尚未撤回的回答正文。收到 `answer_reset` 会清空这段正文。刷新页面后仍会显示未完成提示。该机制不保证恢复进程突然退出前尚未保存的片段，也不会回填旧记录。
- 审批 HTTP 响应可能晚于同一 Run 的完成事件。Console/公开聊天的快照合并拒绝把已保存终态降回运行中，避免最终回答被迟到的审批响应覆盖；持续审批流回归覆盖此竞态。
- 持久过程携带事件 `sequence`、Worker `stream_epoch` 和已包含的 Redis `live_sequence`，快照与公开进度投影保留这些位置（公开 epoch 仍做哈希）。前端按过程版本合并，只追加水位之后的推理/参数增量；工具开始执行后输入固定，重连快照保留已显示的较新过程。前端每处理一条完整的 SSE 事件即更新恢复游标。断线时丢弃未收到结束空行的事件，重连时通过 `after` 和 `live_after` 从上次处理完成的位置继续。
- OpenAI 兼容与专用 DeepSeek 的 Chat Completions 历史保留供应商返回的 `reasoning_content`，包含工具结果后的下一轮请求；未返回该字段的消息不补造字段，Responses API 沿用其原生序列化。两轮回归覆盖真实 Agent 循环和流式/非流式 SDK 请求，使用模拟供应商。
- Console 与公开聊天的创建及重新生成支持可选 `request_id`，长度 1–64，限 ASCII 字母、数字、`_`、`-`。同一 workspace、application、access_source、consumer 内，同键同内容返回原 Run；同键不同 goal/conversation/file IDs/approval mode 返回 `409`。不同重新生成来源也会产生冲突。
- Agent 行锁串行化请求查询和写入，数据库唯一约束兜底。重放先于一次性上传解析、配额和派发；已完成 Run 也能重放。
- 前端为一次提交生成一个键，响应不明的网络错误或 5xx 只自动重试一次，重用原始请求体。取消和确定的 4xx 不重试。缺省不传键的旧客户端仍按原契约创建。

## 运行时与检查点兼容

新 Agent / Workflow Run 在不可变 `application_snapshot.runtime_protocol` 中固定
`runtime_type`、`runtime_version`、`checkpoint_schema_version`、`tool_protocol_version`。
当前 Agent 使用 `langgraph`，Workflow 使用 `workflow`，三个协议版本均为 `1`；
这些是持久协议版本，不随每次应用发布变化，也不覆盖模型和执行镜像各自已有的指纹。
检查点在现有 JSON 根部携带同一 `runtime_protocol`，原来的消息、计数、能力装载、
Workflow 引擎与 LLM 节点状态字段保持原样。

执行入口在构建模型和工具前校验快照与检查点。未知类型、未知版本和无效字段明确拒绝，
不尝试用当前代码解释未来状态。历史无版本 Run 仍通过 v1 解码器恢复，下一次正常保存
检查点时补齐版本；不重写历史不可变快照。新 Run 尚未开始执行时允许空检查点或排队输入，
已有执行状态后缺失协议标记则拒绝。重新生成沿用来源快照的协议，恢复不刷新执行预算或 deadline。

## 模型请求重试与追踪

Agent 每轮流式请求最多等待 180 秒收到首段正文、推理内容或工具调用片段。
此后每次等待下一段有效内容的上限为 60 秒。空帧和仅含角色的帧不重置计时。
两段等待都受当前 Run 的剩余时间限制，超时后不自动重试。

注册 LLM 的异步主调用、Workflow、工具绑定和压缩调用共用供应商请求边界：

- 每次调用最多尝试 3 次，仅重试明确返回的 `429/500/502/503/504/529`。
- 指数退避带随机抖动，第一次等待 0.5–1 秒，第二次 1–2 秒；有效 `Retry-After`
  是等待下限。超过 10 秒的供应商冷却直接返回错误，不提前请求。
- 超时、连接结果不明、鉴权失败和本地额度拒绝不自动重试。流式响应只允许在第一个
  chunk 前重试；包括推理或工具参数在内的任何 chunk 一经输出，都不重放。
- 每次实际尝试独立预留和结算，缺少 usage 的失败仍保留不确定预留，按下文显式核实。
  重试不切换模型，也不重放工具；既有调用超时、Run deadline 和取消继续生效。

启用现有 OTLP 配置后，任务 trace 增加 `agent.run` / `workflow.run`、
`model.request` 和统一工具的 `tool.execute` Span。每次供应商尝试记录模型、供应商、
请求身份、尝试序号、耗时、首 chunk 延迟和已报告 Token；Run / Tool 记录所属工作空间
及执行身份。HTTP → Celery → 共享异步循环沿用 W3C trace context。
新增 Span 不采集提示词、消息正文、工具参数/结果、凭据或异常正文。
首 chunk 延迟包含供应商返回的元数据，不等同于首个可见正文 Token 延迟。
API `/metrics` 的 HTTP 指标保持原来的进程内边界；Worker 调用数据通过 OTLP 上报，
不会把 API 指标当作跨 Worker 汇总。

`tests.models.unit` 包含供应商故障、流式中断、取消退避和 100 个重叠模拟模型请求的
回归；`tests.agents.harness` 覆盖兼容检查与工具完成后的故障恢复；`tests.infra.unit`
覆盖并发 Trace 隔离、Worker 线程到共享事件循环的传播和敏感数据检查。
这些确定性测试不调用收费模型，不代表已完成 100 用户的端到端容量压测。

## 工具租约、审批与结果

- 普通调用和 MCP 长任务均核对 invocation 与所属 Run 的 Worker 身份。Run 状态接受共享的 `running` / `running_v2` 集合；普通调用在 adapter 等待期间续租，失去任一归属或收到 Run 租约丢失信号时通知并取消 adapter。结果写回再次核对归属；只有租约过期而未被接管时，已返回的成功结果仍可保存。
- Responses 对顶层已获授权的外部读取增加调用方确认，Chat Completions 沿用 `ask_risky`。创建预检和执行前检查继续要求 Tool 策略为 `auto`、effect 为 `pure` 或 `external_read`，且允许 API 访问；需要用户本人审批的工具在创建时拒绝。Console 和公开聊天仍按用户选择审批。
- 统一工具领取成功并提交后，Agent 在调用适配器前持久化 `agent.tool_running` 过程事件，Console 和公开聊天据此从「等待执行」更新为「运行中」。待审批、校验失败和终态结果重放不会发出新的开始事件；完成仍以工具账本与 Run 终态为准。
- bash 按最终 UTF-8 JSON 大小裁剪 stdout/stderr 预览，使整体结果保持在 32 KiB 内，并保留退出码和制品引用。超出预览的结果在 2 MiB 内保存到 `tool_invocations.full_result`，通过同 Run、执行用户和访问来源隔离的 `read_tool_result` 分页读取；沙箱原有的 30 KiB 日志采集上限保持不变。
- 生图账本记录 `not_started`、`dispatched`、`completed`。请求前在短事务中检查归属并提交派发标记，制品写入在同一归属锁下提交；取消事务与这些边界按 RunState → invocation 顺序锁定。取消发生在模型配置读取期间时，不再派发供应商请求；已派发的请求仍可能收费，取消后返回的图片不会跨过归属检查落库。缺少派发标记的旧记录继续保守判定 `uncertain`。
- OpenAI、本地模型和自定义兼容生图使用 SDK 的 HTTP 响应流接口分块解析普通 JSON。只提取 `data[0].b64_json`，不限制整份 JSON 的总字节数。完整对象收齐后就解码 PNG，无需等待兼容服务结束 chunked 响应。响应与客户端在后台分别限时清理，关闭连接的阻塞或错误不影响已经收到的图片入库。
- [其他生图接口](model-providers.md#文生图接口)按供应商协议解析，普通 JSON 响应上限 8 MiB。需要下载临时图片时，另发无模型凭据、无 Cookie 的公网 HTTPS 请求，禁止跟随重定向，下载上限 5 MiB。JPEG、WebP 在后台线程转换为 PNG，原生 PNG 保留原字节。
- 所有生图接口都不请求模型侧流式生成，不自动重试收费请求。Base64 字段最多 7 MiB，落库前检查 PNG 文件头、5 MiB 制品上限和 Run 归属。提示词、密钥、临时签名地址及图片正文不写入生图日志。
- macOS 下 Celery 会设置 `celery_dummy_proxy`，使 urllib 不再读取系统代理。`backend/scripts/worker.py` 在此之前解析并继承代理，保持 API 与 Worker 的网络路径一致；已有代理环境设置保留优先级，要求公共端点的模型仍使用禁用环境代理的安全传输。排查「供应商已完成、聊天仍运行中」时同时比较生成耗时、响应头到达和正文传输耗时，不能以供应商成功记录代替本地制品已保存。

`tests.tools.tools` 包含 `tests.tools.lifecycle` 的真实账本时序回归，覆盖续租、Run/invocation 接管、取消发生在生图派发前后、已收到图片但连接未关闭时的落库与幂等重放，以及 bash 日志分页与身份隔离。`tests.tools.image_transport` 使用真实 SDK 和模拟传输验证供应商请求、签名、图片下载、响应不结束、关闭阻塞/报错、截断、大小限制和日志脱敏，不调用收费服务。带实际 Run 的 HTTP 长任务首次提交、恢复和 API 只读审批检查由 `tests.tools.remote_tasks` 覆盖。

## 文件身份与授权

沙箱丢失后的重建与 Worker 重连是不同事件。新 guest 发布与
`environment` / `agent.workspace_reset` 过程事件在同一数据库事务中提交；
即使重建发生在导入文件阶段，后续 bash 只报告普通重连，刷新页面仍能看到环境重建提示。
会话产物和已保存的工作文件按各自授权范围恢复，依赖锁按现有规则重放；
没有保存的文件、后台服务、浏览器和进程内存不在恢复保证内。

每次导出保留独立 `artifact_id`、`relative_path`、SHA-256 `content_hash` 和同会话同路径的 `previous_artifact_id`。旧数据允许缺少新增元数据。版本身份不依赖可过期的下载地址；两个目录的同名文件分别展示，旧消息继续指向原版本。

| 调用方 | 稳定读取入口 | 每次读取的授权 |
| --- | --- | --- |
| Console / 公开聊天登录用户 | `GET /api/v1/artifacts/{artifact_id}/content` | 原会话调用者、当前成员/应用访问权；公开入口还要求当前发布和访问资格 |

关联 Run 的字节按原会话/应用生命周期保留，稳定入口不再受 `expires_at` 限制。已有签名 bearer URL、图片 UUID URL 和独立临时文件继续使用 24 小时有效期。图片的旧消息内联预览仍受 bearer 过期影响。

下载继续是 attachment、`nosniff`、`private, no-store`，HTML 加限制性 CSP。前端用当前会话在宿主读取文件字节，再传给不透明 sandbox iframe；不向 viewer 发送登录令牌，不授予 `allow-same-origin`。

## 资源等待与调度

ToolInvocation 的 `resource_wait` 保存 schema version、首次入队、等待截止时间、原因、所需资源和下次尝试时间。等待上限为首次 Busy 后 300 秒，且始终受原 Run deadline 约束。每次重排队不延长这两个截止时间。

确认命令尚未派发的 Busy 会回退本次 claim 的 attempts，立即交回 Worker；超过等待上限后返回明确的资源等待超时。再次获准时恢复冻结的单次执行窗口，并受整体 Run deadline 限制。已经可能派发的动作保留 uncertain 语义，不能以资源等待为名重做。

启用 OpenSandbox（`settings.execution_enabled`）时，新 Agent 和 Workflow Run 冻结 `application_snapshot.sandbox_requirements` 与 `execution_profile`：统一按需预留单个执行容器槽位。第一次真正需要 guest 时才原子准入，实际环境仍按需创建，纯模型和远程 HTTP/SSE MCP 调用不申请 guest。缺少该字段的旧快照按其已有能力推导单个需求（既有双槽位快照读取时收窄为首项单槽位），不扩展授权；未启用沙箱时新建 Run 不冻结 `sandbox_requirements` / `execution_profile`（Workflow Run 记录 `execution_enabled: false`），已有冻结 Run 在开关切换后仍保留原权限、预算与截止时间。

准入同时检查主机、workspace、外部 consumer 数量，以及可选 CPU/内存预算。未消费的承诺也计入额度。规格由冻结能力集推导，仍是待真实负载校准的保守配置。预热默认关闭；启用时同时扣除空闲池数量和最重规格预算。

Redis 原子队列采用工作空间轮转、同一空间按到达顺序，跳过已受 workspace/consumer 配额限制的空间。每个宿主最多 1000 个等待，单空间最多 100 个，记录最多等待 300 秒。不提供精确排队位置或 ETA。容量释放发出合并后的 Celery 唤醒，提前重试原 Run/调用；持久记录与原子准入继续决定能否执行，heartbeat 和 Beat 补偿丢失的通知。不允许小任务绕过暂时放不下的大任务，等待上限负责约束这种阻塞。

## 持有者、创建与回收

- Run 租约和命令 holder 只负责执行所有权，不能用它们的短过期时间释放 guest 容量。
- `execution_sessions` 保存单容器预留和 `creation_pending`。受限主机准入在短 PostgreSQL advisory transaction lock 内恢复 Redis 账本、原子预留并持久化创建意图；不在锁内请求 OpenSandbox。
- 已提交的会话及临时创建预留能在 Redis 状态丢失后重建存活 guest 和未消费的预留。无持久会话的短期独立执行也保留数据库创建预留，直到确认销毁或 native TTL。
- 直接创建沙箱时，OpenSandbox 1.3.1 在创建执行容器前启动出站网络侧车。只有控制面明确返回 HTTP 500、`DOCKER::SANDBOX_START_FAILED` 和 `Egress sidecar container failed to start.`，且剩余原生 TTL 至少 60 秒，才在同一容量预留和截止时间内重试创建一次，由控制面重新分配端口。不会重放命令、安装、登录或业务请求。
- 创建结果不明时，SDK 包装后的错误也不能证明没有环境存活。保留意图和容量，禁止第二次创建，等待对账或 native TTL。同一 Run 的后续执行立即返回明确的未执行失败，让 Agent 继续使用其他工具；不再将这个无法恢复的会话当作资源繁忙、逐次排队等待 300 秒。后台清理将该记录标为 closing 时也遵守此规则，实际容量不足或仍在进行的并发创建继续按原等待策略处理。已知 guest 的销毁成功或明确 404 后才释放占用。
- 预留成员绑定会话 ID，旧会话清理不能释放新持有者；持久会话关闭后撤销预留。取消等待会话撤销队列记录，执行中取消沿用停止命令、关闭 guest 的既有流程。
- 预留保留到 Run deadline + 60 秒的 guest native TTL；异常时可能保守多占容量，但不能因为短租约到期漏算存活环境。
- 沙箱关闭时跳过会话回收、销毁和执行探测，不阻塞非执行 Run 与后台恢复；控制面已配置但暂不可达时，执行分支快速失败返回 `ExecutionNotStarted`/`ExecutionError`（`outcome="confirmed"`）或按租约失败，维护回收仅记录警告并提前结束（限短请求超时），不阻塞 Beat 循环。

## 精确引用与原始历史

checkpoint 的 `harness.exact_references`（schema version 1）独立保存文件各版本身份/路径/哈希、外置结果身份/来源调用、输入源 ID 与已加载 Skill ID；固定 Skill 版本继续由能力 checkpoint 保存。自然语言摘要不能改写这个索引。

每轮向模型投影最近的完整引用，JSON 限 4000 字符，不截断 ID 或路径。压缩后重新注入同一权威投影；完整索引留在 checkpoint。内置 `read_conversation_history` 可分页读取：

- 不传 `run_id` 时列出历史 Run 的编号、状态、问题摘要和最新文件身份，每页最多 20 项。
- 传 `run_id`：按 Unicode 字符 offset/limit 读取 goal、result、attachment_context、inputs 或 references，每页最多 12000 字符。
- `field=tool_result`：额外传 `result_id`，复用原有完整工具结果读取与大小限制。

历史读取要求 workspace、application、access_source、consumer、execution_user、conversation 六项身份一致。本 Run 可读取自身已保存状态。成功轮次可按上述范围回读。控制台和已发布网页聊天还可回读失败轮次的 `goal` 和 `result`，其中回答可能为空或不完整。取消和重新生成失败的轮次不纳入历史。原始文本与结构化引用均作为不可信数据进入模型，不赋予工具或访问权限。

## 升级与验证

迁移 `202611180002` 增加按工作空间时区划分的月度模型用量和逐请求预留。
注册 LLM 的每次异步供应商调用（含工具绑定、压缩、Workflow 和子 Run）在发出前
原子检查 `used_tokens + reserved_tokens`；结算只使用这次供应商报告的用量，
不重复累加父子 Run 的汇总。无月度限制仍记录用量，输出预算与额度开关独立。
预留输入序列化 UTF-8 字节数加 4096 framing 余量，以及最终传给供应商的输出上限
（主调用未指定时 16384，按模型配置、已知模型能力与剩余上下文收窄；辅助调用保留更小预算）。
单次调用不会放大模型显式配置的上限，具体参数见[模型供应商接入](model-providers.md#单次输出预算)。该准入估算可能高估普通文本输入，
也不是供应商计费的数学硬上限：特殊输入或供应商计数超出估算时仍记录实际用量，
后续请求被阻止。Embedding、reranker、VISION 和生图不在本次 LLM 月度账本内，
不能把它当成覆盖所有外部 API 的金额预算。

超时、取消、Worker 中断或没有 usage 的响应保留预留，避免把可能已计费的请求当成零。
运维应先在供应商侧核实实际 token，再从 `backend/` 只读查看并显式结算：

```sh
uv run python -m scripts.reconcile_model_usage --reservation-id RESERVATION_ID
uv run python -m scripts.reconcile_model_usage --reservation-id RESERVATION_ID --actual-tokens VERIFIED_TOKENS --apply
```

新账本从升级开始记录，不从历史 Run 汇总反推计费。部署时先完成迁移；
若在月中启用，需在运维侧考虑升级前的供应商用量。回退前停止模型调用、备份账本，
再降级代码并保留账本；非空账本的 migration downgrade 会拒绝执行，
避免丢失已用量和不确定预留。
回归入口为 `tests.governance.tokens`，显式提供隔离
`NEXAFLOW_TEST_DATABASE_URL` 时验证 PostgreSQL 并发，否则使用 SQLite。

迁移 `202611160001` 增加请求身份/唯一约束、资源等待、artifact 哈希/前版本，以及会话预留/创建意图。生产仍通过现有 `migrate` 服务升级；不要让新代码先于迁移运行。回滚前需停止相关运行并保存新增元数据，再降级代码/迁移；直接 downgrade 会移除新增元数据。

常规回归包括 `tests.agents.reliability`、`tests.agents.harness`、`tests.agents.agent_runtime_coverage`、`tests.artifacts.conversations`、`tests.tools.tools`、`tests.execution.unit`、`tests.execution.sessions`。Redis 原子准入可使用明确隔离的测试库运行：

```bash
cd backend
NEXAFLOW_TEST_REDIS_URL=redis://127.0.0.1:6379/15 uv run python -m tests.execution.reservations
```

该测试使用随机主机命名空间，并只清理自己的键。不得把地址指向业务 Redis。迁移升级/降级和数据库并发需要独立 PostgreSQL 17（含项目固定 pg_search）验证。

准入与恢复的其他检查入口：`tests.execution.wakeup`、`tests.execution.admissions`、`tests.execution.load`。它们分别覆盖释放后的唤醒、创建结果不明时的容量保留，以及工作空间轮转/FIFO。测试通过不代表完成生产创建耗时、峰值资源和 P50/P95 负载校准。

可选多主机与故障边界见 [执行主机](EXECUTION_HOSTS.md)，对话文件见 [对话文件](PROJECT_FILES.md)，MCP 外部授权和持久任务见 [MCP](MCP.md)。
