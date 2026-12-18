# 工作流

工作流与 Agent 共用应用目录、工作空间权限、模型、知识库、统一工具账本和持久 Run，节点调度由独立的确定性图引擎负责。画布定义是 React Flow JSON，不需要另写一套执行 DSL。

## 编辑、发布与资源绑定

应用列表支持[导入、导出和复制草稿](APPLICATION_TRANSFER.md)。新建工作流时可选空白工作流、AI 问答、知识库问答、文档总结或问题分类与回复。选择「知识库问答」并指定知识库和模型，创建后即可进入画布试运行。文档总结会开启文档上传。

将鼠标移到卡片右侧的连接点，点击出现的「＋」添加下一步。若该出口只有一条连线，新节点会插入两步之间。鼠标悬停在连线上时，中点显示「×」，点击可删除连线。触屏设备上，点选卡片或连线即可显示相应按钮。菜单优先推荐适合当前位置的节点，也可以搜索。选中后自动连线，仍可拖动连接点手动连线。画布会拒绝形成环路的连线。左下角可以撤销和重做，画布快捷键为 `Ctrl/⌘ + Z` 和 `Ctrl/⌘ + Shift + Z`。输入框内保留文本编辑快捷键。

节点卡片默认展示常用选项，可展开「更多设置」。点击卡片上的错误提示可定位需要修改的配置。顶部「应用设置」可修改名称、描述、模型和启用状态，「交互设置」中可配置开场白、语音和文件上传。手机端从右上角菜单进入。

试运行面板标明当前草稿或已发布版本。知识检索结果可展开查看命中的资料。修改草稿后，「用当前草稿再试」沿用上次问题，含附件时需重新上传。「按上次配置重新生成」沿用上次运行的快照。运行失败后，可从运行结果定位当前画布中的失败节点，或打开「执行详情」查看错误和输入输出。

保存、发布和草稿试运行会校验草稿修订号。保存过程中继续编辑时，新内容保留在画布中并标记为未保存，关联的发布或试运行会暂停，需重新发起。发布生成不可变版本，可将历史发布版本恢复为新草稿。Run 保存图与资源快照，后续编辑不会替换正在执行的定义。

知识库和模型必须在当前工作空间内可用；Tool 固定 `tool_id` / `version_id`，Agent 节点固定已发布的 Agent 版本，Skill 固定 `skill_id` / `version_id`。发布、排队与执行时会重新检查当前授权、停用状态及版本哈希；冻结快照不绕过撤权。

## 图与调度规则

- 图最多 200 个节点、500 条边，节点和边 ID 各自唯一。
- 恰好一个 Start 和一个 End；Start 无入边，End 无出边。所有节点从 Start 可达且都能到达 End，禁止环和自连。
- Condition 的每个分支、Classifier 的每个类别及默认分支必须各有一条出边。
- 节点配置由对应 Pydantic Schema 校验，节点引用必须指向拓扑上游。

边有 `unknown`、`taken`、`skipped` 三种状态。所有入边已确定且至少一条被选中的节点可以执行；所有入边都被跳过的节点继续向下游传播跳过。普通节点成功后选择所有正常出边，条件和分类节点只选择命中的分支，启用错误分支的节点仅在可处理的失败发生时走失败出口。

同一就绪波次可并行执行，状态合并和持久化按画布节点顺序处理。默认情况下，节点失败会终止运行，同波次已经启动的节点仍会完成并记录结果。可按节点开启有限重试和错误分支。循环通过成对节点界定范围，画布连线仍保持无环。

## 节点

| 类型 | 行为 |
| --- | --- |
| Start / End | 提供问题与全局上下文；汇总最终输出 |
| LLM | 模型生成，支持提示词、对话历史、MCP 工具与工作空间 Skill |
| Classifier | 按预设类别选择分支，未命中时走默认分支 |
| Knowledge | 使用生产知识检索链路召回内容 |
| Reranker | 对候选内容重排 |
| Form | 持久暂停并等待输入，提交后恢复 |
| Document Extract | 读取经授权上传的文件内容 |
| Condition | 按配置规则选择分支 |
| Reply | 渲染自定义 Jinja2 回复，或引用一个上游字段 |
| HTTP | 请求管理员放行的外部 HTTP(S) 地址，输出响应内容和状态码 |
| 循环开始 / 循环结束 | 按数组或次数顺序重复执行中间节点，收集每轮结果 |
| Variable | 解析并输出配置值 |
| Tool | 调用允许用于工作流的固定版本工具 |
| Agent | 创建固定发布版本的持久子 Run，等待其结果 |

契约还保留 `template` 和 `mcp` 类型用于已有定义。独立 Python Tool 和 Python Code 节点已移除；文件处理可通过获授权的 MCP、工作空间 Skill 或 Agent 节点完成。内置文档指南加载器只供 Agent 使用，不能直接绑定为工作流 Tool 节点。

LLM 节点只可加载自己选择的 Skill，不能使用其他节点的 Skill。服务端根据授权的 Skill 构造能力工具，客户端提交的 `capability_tools` 不作为授权依据。具体包格式和脚本限制见 [Skills](SKILLS.md)。

## HTTP 请求与错误处理

部署者在根目录私有 `.env` 或 Compose 的 `x-backend-environment` 中设置 `WORKFLOW_HTTP_DOMAINS=api.example.org,records.example.org`，API 和 Worker 使用相同配置。默认空列表禁止请求。仅允许精确的公网域名，连接时检查并固定公网解析地址，不跟随重定向。此名单对整套部署生效。放行前请确认所有工作空间都可以使用该域名的读写接口。对外发布后，调用者可通过工作流输入影响请求参数和内容。

1. 添加「HTTP 请求」，选择 GET、POST、PUT、PATCH 或 DELETE。地址填写固定的 HTTP(S) 地址，如 `https://api.example.org/search`。只用默认端口，推荐 HTTPS。地址不包含变量、账号、查询串或片段。
2. 查询参数使用 JSON 对象，例如 `{"q":"{{start.question}}","limit":5}`，参数值为文本、数字或布尔值。非 GET 请求可另填 JSON 请求体。没有自定义认证头。配置会随草稿导出，执行详情会显示结果，勿填入密钥或把私密内容发给外部服务。
3. 2xx 响应输出 `status_code` 和 `body`。JSON 响应可用 `{{fetch.body.items}}` 读取字段，其余响应按 UTF-8 文本处理。查询串上限 8 KiB，请求体和响应各 128 KiB，不接受压缩响应。默认超时 10 秒，可在「更多设置」选择 1 到 30 秒。

「更多设置」中，HTTP GET、无工具和技能的 LLM、知识检索和重排节点支持额外重试 0 到 3 次。重试占用工作流步数和原有截止时间，退避间隔依次为 0.25、0.5、1 秒。仅重试暂时性失败，包括 GET 连接或请求超时、HTTP 或模型服务的 408、429、5xx，以及知识检索工具返回的失败。模型超时不重试。写请求不自动重发，Worker 在写请求开始后中断且没有结果时，须先核对远端状态。

启用「错误分支」后，上方出口接正常路径，下方出口接失败路径。失败路径通过 `{{fetch.error}}` 读取安全错误消息，HTTP 状态码可用时通过 `{{fetch.status_code}}` 读取。重试耗尽或收到不可重试的服务错误时转入失败分支。配置、权限、配额、工作流超时、写入结果不确定等错误直接终止运行。模型排队、表单和工具审批保留原有暂停行为。

## 数组迭代与计次循环

连接「开始 → 变量赋值 → 循环开始 → 大语言模型 → 循环结束 → 结束」。变量赋值可填 `["上海","杭州"]`。在循环开始选择「遍历数组」并引用该变量，模型提示词中插入「当前项」，循环结束的「本轮结果」引用模型回复，结束节点返回「结果列表」。也可以选择「指定次数」执行 1 到 32 轮。数组最多 32 项，空数组直接输出空列表。

- 循环开始输出 `item`、从零开始的 `index`、计划轮数 `count`、上一轮结果 `previous`。计次模式的当前项等于序号。首轮初始值可在更多设置中指定。
- 循环结束收集每轮的 `value`，可设置 `stop_when` 引用布尔字段，值为真时在收集本轮结果后提前结束。输出 `results`、`last` 和实际轮数 `count`。循环外只引用汇总节点或循环前的值，循环体的回复不参与最终隐式汇总。
- 每个入口对应一个出口，分支需要在循环结束前汇合。不能嵌套或跨边界连线。循环体支持普通数据处理、分支、无工具和技能的 LLM、检索、重排和 HTTP GET。表单、子 Agent、工具、写请求留在循环外。
- 开始和结束节点每轮也各计一步。整次运行仍受 100 步、模型预算和原有截止时间约束。每轮进度与已收集结果写入 checkpoint，节点详情显示最近一轮，运行事件保留历史尝试。

内置[联网搜索](WEB_SEARCH.md)可以作为工具节点单独绑定。已发布工作流也可通过 [OpenAI 兼容对话](API.md#openai-兼容对话)调用。

## 引用与回复

在输入框旁点击「插入变量」即可选择「开始节点 → 用户问题」等字段。知识检索默认使用用户问题，后接的大语言模型会同时引用检索结果和用户问题。新连接的结束节点默认返回模型回复。若已有工作流仍返回原问题，可在结束节点的「返回内容」中改选「模型回复」。自定义输出字段保留在「更多设置」中。

多个回复分支汇合时，可选择「自动汇总已执行分支的回复」。此时结束节点不指定 `result`，运行引擎按节点顺序汇总所有已成功执行且开启「返回内容」的 LLM、Reply 和 Form 节点。引用未执行分支的变量会导致运行失败。

配置值支持 `{{node_id.field}}`。当整个值就是一个引用时，保留原始 JSON 类型；嵌入其他文字时转换为文本。全局值包括 `time`、`history_context`、`chat_id`、`start_time`，也可使用 `{{global.time}}` 形式。

自定义 Reply 使用沙箱化的 Jinja2 和严格未定义变量检查，变量缺失会使节点失败。引用式 Reply 只读取所选上游字段并转为文本。Form 有自己的模板和提交校验，表单输入不能获得额外工具权限。

## 持久执行与交互

运行复用 `agent_runs`、`agent_run_states`、`agent_run_snapshots`、`agent_run_events`，工作流版本、运行详情和节点审计保存在独立工作流表。所有工具调用写入唯一的 `tool_invocations` 账本。

节点转换时，在同一个租约检查事务内保存节点记录、引擎 checkpoint、运行详情和事件。Worker 重试从 checkpoint 恢复；首次认领建立的整体 deadline 不会重置。流式观察断开不取消 Run。

Form 等待、Agent 子运行和工具审批分别保存为可恢复状态。LLM 工具循环会先保存模型决策再执行工具，审批恢复沿用原决策和调用身份。多个节点同时请求审批时，全部决定后才恢复。应用密钥只可调用 API 已授权的工具。Responses 支持通过 `approve_tool` 确认允许的外部读取，仍然禁止需要用户本人授权的工具和依赖安装器。

调用者必须保有当前工作空间和应用访问权。公开应用的资料可匿名读取，提交和观察 Run 仍需登录成员身份；系统集成使用应用级 API Key 和 [OpenAI 兼容接口](API.md#openai-兼容对话)。工具的副作用不确定状态不会被自动当作安全重试。

## 代码入口与检查

| 路径 | 职责 |
| --- | --- |
| `backend/app/schemas/workflows/contracts.py` | 图、节点配置、运行和交互契约 |
| `backend/app/domain/workflows/runtime/engine.py` | 图校验、边状态、调度与 checkpoint |
| `backend/app/domain/workflows/definitions/` | 定义、版本和 Skill 绑定规则 |
| `backend/app/application/workflows/definitions/service.py` | 草稿、发布和版本用例 |
| `backend/app/application/workflows/runs/` | 提交、租约执行、暂停恢复和终态 |
| `backend/app/application/workflows/nodes/` | 节点执行与能力组合 |
| `backend/app/application/workflows/tools/runtime.py` | 统一工具账本适配 |
| `backend/app/api/v1/workflows/` | 工作空间与站内公开接口 |
| `frontend/src/components/workflows/` | 画布、配置、运行面板与公开对话 |

从 `backend/` 按影响范围运行：

```bash
uv run python -m tests.workflows.unit
uv run python -m tests.workflows.control_flow
uv run python -m tests.workflows.workflows
uv run python -m tests.workflows.capabilities
uv run python -m tests.workflows.workflow_node_coverage
uv run python -m tests.workflows.workflow_run_coverage
```

工具权限、执行隔离和资源等待的共用机制见 [Agent 运行时](AGENTS_RUNTIME.md)、[运行可靠性](RUN_RELIABILITY.md) 和 [OpenSandbox 部署](../deploy/opensandbox/README.md)。
