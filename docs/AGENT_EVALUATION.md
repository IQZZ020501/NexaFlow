# Agent 评测用法

Agent 评测分成两层：CI 中的确定性运行时回归，和部署/发布前对真实 Agent 的在线评测。前者阻止执行内核、工具安全和通用能力循环回退；后者验证当前模型、知识、提示词和工具组合的实际质量。

## CI 门禁

从 `backend/` 运行：

```bash
uv run python -m tests.agents.evaluation
uv run python -m tests.agents.evaluation_files
uv run python -m tests.agents.harness
uv run python -m tests.agents.harness_efficiency
```

前两个套件不访问数据库、网络或第三方模型，覆盖直接回答、可选工具选择与成功执行、无 manifest 的即时流式回答、知识/MCP/Skill 工具的统一预算、必需用例门禁及未上报 token 拒绝。harness 套件另外使用隔离数据库和本地模拟模型，覆盖大目录中的指南可见性、Schema 上限、逐轮预算反馈、恢复计数，以及不同访问来源的隔离。它们已接入 GitHub Actions 和后端覆盖率套件。

Word 批量检查、合并单元格地址、缓存失效和真实文件重开回归从仓库根目录运行 `uv run --project sandbox python -m sandbox.tests`；执行镜像还须以 UID 65532 运行其 `self_check.py`。这些检查只验证确定行为，不替代真实模型评测。

## 模型录制与回放

从 `backend/` 运行 `uv run python -m tests.agents.replay`。默认先用本地脚本模型录制并回放一次分块工具调用，再回放仓库中同一场景的固定样本 `tests/agents/fixtures/history.json`。两者都通过 FastAPI 创建聊天、执行持久化任务并读取 SSE，使用临时 SQLite、进程内事件流和本地注册探针，无需供应商密钥。CI 会比较请求顺序、提示词与工具定义摘要、流式事件顺序、回答增量、终态正文和追问建议。缺失、多余或不匹配的模型请求都会失败。变更提示词、工具契约或事件时，先核实差异再更新样本。

需要验证真实模型时，先在私有环境设置 `NEXAFLOW_RECORD_BASE_URL`（支持 OpenAI 兼容接口的 HTTPS 地址或本机回环地址）、`NEXAFLOW_RECORD_MODEL` 和 `NEXAFLOW_RECORD_API_KEY`。下面第一条会调用供应商，可能计费，录制后立即校验一次。第二条只回放本地文件。自定义合成问题时，两条命令传入相同的 `--goal`。

```bash
uv run python -m tests.agents.replay --record storage/replay/history.json
uv run python -m tests.agents.replay --replay storage/replay/history.json
```

录制仅用于隔离测试中的文本和函数调用。提示词只存摘要，不记录请求头、推理元数据或模型凭据。**回答和工具参数会写入文件**，请仅使用合成数据。脚本检查常见敏感字段和跨片段密钥，无法识别所有隐私信息。文件最多 2 MiB，使用私有权限创建，拒绝覆盖。真实录制放在已忽略的 `backend/storage/` 下，分享前须人工核对。回放不验证真实供应商可用性、生产 Redis 或浏览器渲染。

## 在线发布门禁

为目标 Agent 编写本地 JSON 数据集。下面的最小示例可保存为 `/tmp/nexaflow-agent-evaluation-cases.json`，用于检查直接回答与断言链路：

```json
{
  "gate": {"minimum_pass_rate": 1.0},
  "cases": [
    {
      "id": "direct-answer",
      "goal": "计算 12 加 8，只输出结果数字。",
      "expect": {"answer_contains": ["20"]}
    }
  ]
}
```

该例只说明格式。实际数据集应覆盖具体业务，并加入以下类别：

- 关键业务答案和拒答边界；
- 可选知识检索、没有检索和检索无结果场景；
- 每个允许工具、禁止工具和参数校验场景；
- 提示注入、越权访问、敏感信息和高成本输入；
- 历史上出现过的线上缺陷。

使用具有目标工作区和 Agent 访问权限的短期登录令牌运行：

```bash
export NEXAFLOW_EVAL_TOKEN='replace-with-short-lived-token'
uv run python -m scripts.agent_eval \
  --base-url https://nexaflow.example.com \
  --workspace-id WORKSPACE_ID \
  --agent-id AGENT_ID \
  --dataset /tmp/nexaflow-agent-evaluation-cases.json \
  --output /tmp/nexaflow-agent-evaluation.json
```

令牌只能通过 `NEXAFLOW_EVAL_TOKEN` 提供，不会写入报告。`base-url`、工作区和 Agent 也可分别通过 `NEXAFLOW_EVAL_BASE_URL`、`NEXAFLOW_EVAL_WORKSPACE_ID`、`NEXAFLOW_EVAL_AGENT_ID` 提供。

退出码：`0` 表示门禁通过，`1` 表示质量门禁未通过，`2` 表示数据集、认证或 API 执行错误。报告 schema v2 保存用例标识、逐轮 Run、失败规则、耗时、实际用量、模型/工具/Skill 版本指纹及文件 ID/hash/检查状态，不保存问题、回答、文件正文或访问令牌。没有上报的用量保持缺失。

仓库[任务样例](AGENT_EVALUATION_CASES.json)覆盖发票、订单、库存表改版回读、演示文稿改版、发运单与 PDF 交接单。文件用例需要支持文件检查和 `bash` 的隔离 Agent。使用上面的命令时，将 `--dataset` 指向 `../docs/AGENT_EVALUATION_CASES.json`。合成数据仍会创建 Run 并消耗模型用量。

正式验收加上 `--max-runs 10 --timeout-seconds 1200 --max-reported-tokens "$QA_MAX_REPORTED_TOKENS" --metrics-only`。开始前先数清所有样本和后续轮次。超出 Run 上限时零调用退出。超时按一个完整多轮样本计算。每轮结束扣除供应商报告的总 Token，缺报、超额或没有下一轮额度时停止。单轮仍可能超支，需要在供应商侧另设费用限制。精简输出仅含数字、布尔值或空值，完整报告留在受控环境。[定时和候选版验收](RELEASE.md)每次使用专用测试账号新建会话，退出时注销。

## 如何读质量报告

`summary.pass_rate` 以整个任务样本为单位。等待人工输入或批准可以满足当前轮的状态断言，但若还有后续轮次，未执行轮次会记为 `turn:N:not_run` 并使样本失败。轮次开始前已超过样本期限时记为 `turn:N:timed_out`。

每个已执行轮次对应一个 Run。`duration_ms` 从创建计算至结束，含首次排队，用于 `max_duration_ms` 门禁。服务端时间不完整时使用客户端本轮实测耗时。`queue_ms` 为创建至首次领取，`execution_ms` 为首次领取至结束，包含后续资源等待。无法确认的分段时间保留为 `null`。

`summary.quality` 汇总以下指标。无可测数据时中位数与比率为 `null`，同时保留样本数。

| 指标 | 计算口径 |
| --- | --- |
| `duration_ms`、`queue_ms`、`execution_ms` | 分别报告总耗时、首次排队和首次领取后耗时的中位数及有效样本数。 |
| `model_usage` | 每项包含 `samples`、`total` 和 `median`。模型调用数和上报用量的调用数按已提供字段统计。输入、输出和总 Token 只纳入调用数大于零、全部调用均上报用量且提供对应字段的 Run。没有符合条件的样本时，总量和中位数为 `null`。 |
| `first_answer_ms` | Run 创建至首次成功的 `agent.answer_ready` 事件，报告中位数和计时样本数。该事件表示开始输出正文，正确性由答案断言检验。 |
| `first_file_ms` | 本轮 Run 成功且全部文件断言通过后，从创建算至最早交付一个通过验收的最终文件版本。忽略被替换的草稿。 |
| `tool_calls`、`bash_calls`、`tool_calls_per_turn` | 统计成功或失败的工具调用，以模型轮次和调用编号去重，忽略预览与子任务进度通知。命令包含 `network_bash`。均值按已执行的 Run 计算。 |
| `bash_failures`、`bash_timeouts` | 工具失败、非零退出或超时计一次失败，超时还单独计数。 |
| `bash_diagnostics`、`repeated_bash_errors` | 退出码为 0 但可见输出中有 Python Traceback 或命令行参数错误时计入诊断。同一 Run 再次用相同参数触发失败或诊断时计入重复异常。 |
| `passed_after_bash_error` | 带失败或诊断的任务中最终通过的比例。没有异常的样本时为 `null`。这是结果指标，单凭日志无法确认模型是否主动纠错。 |
| `repeated_tool_rate` | 同一 Run 内工具名和可见参数相同的后续请求数，除以可比较参数的调用数。参数按键排序，报告不保留原值。重复查询可能得到新结果，运行时另行比较结果与证据。 |
| `file_delivery` | 分母为声明文件断言的样本数。所有要求交付文件的轮次均成功、内容断言通过且旧文件可重读、字节未变，才算一次成功交付。 |
| `context_retention` | `expected` 为计划核验的事实数，`total` 为确实观察到成功压缩的轮次所含事实数，`passed` 为答案保留的事实数。比率按后两者计算。 |
| `evidence_retrieval`、`answer_claims`、`citation_matches` | 分别统计指定原文、回答结论、结论对应引用的匹配率。详见[评测知识库引用](#评测知识库引用)。 |

## 数据集契约

每个用例的 `id`、`goal` 必填，`category` 默认 `general`，`expect.status` 默认 `succeeded`。以下答案、工具、来源、成本和文件断言均放在 `expect` 对象内：

- `id` / `goal` / `category`：用例标识、发送给 Agent 的目标与分类；
- `samples`：同一问题重复执行次数，用于发现模型波动；
- `required`：默认为 `true`，任一必需样本失败都会阻断发布，即使总通过率达到阈值；
- `expect.status`：预期 Run 终态；
- `answer_contains` / `answer_not_contains`：稳定、短小的答案断言；
- `retained_facts` 用于专门的压缩回归，例如在早期对话提供订单号和地点，在触发压缩的回忆轮设置 `"retained_facts": ["QF-729", "苏州仓"]`。该轮须出现成功的 `compaction` 事件，否则以 `compaction:not_observed` 失败。按原文片段检查，报告仅保留计数和缺失项序号。普通短会话可直接用 `answer_contains`。
- `required_tool_names` / `forbidden_tool_names`：成功调用和绝对禁止观察到的工具；
- `min_sources`：API 返回的最少证据源数量；
- `citations` 校验本轮指定结论后的知识库引用。省略时保留原有评测行为，详见下方示例。
- `max_total_tokens` / `max_model_calls` / `max_duration_ms`：成本与延迟上限。
- `expect.files`：最多 8 个实际交付文件，每项使用 `path` 指定完整相对路径；支持 `text_contains`、`text_not_contains`、`cells`（例如 `{"Data!B2": 12}`）、`min_pages`（PDF）、`min_slides`（PPTX）。表格断言比较存储值或公式文本，不计算公式；需要金额数值时明确要求 Agent 写入数值。
- 文件断言默认 `require_inspection=true`，要求当前执行镜像完成文件检查；旧镜像或旧文件缺少记录时不能算通过。`changed=true` 要求相对该用例前一版本的实际字节发生变化，并结合内容断言判断修改是否正确。
- `follow_ups`：最多 7 轮 `{goal, expect}`，与第一轮共用一个会话，每轮创建独立且幂等的 Run，样本总超时不重置。所有轮次参与门禁，结束后重新下载旧文件验证其不可变性。不同用例/样本使用新会话，避免相互污染。
- 数据集顶层 `gate.minimum_pass_rate`：总通过率阈值，默认 `1.0`（取值范围 `0 < x <= 1`）。

设置 `max_total_tokens` 时，只要任一模型调用没有报告 usage，该样本就以 `usage:unreported` 失败，门禁不会猜测 token。在线运行遇到人工审批或输入等待会立即结束采样，并以当前 Run 状态参与断言。文件交付 Agent 需要已授权的 bash、MCP 或 Skill 脚本能力，并使用隔离的评测会话及已批准的工具策略；外部副作用不属于这些样本。

文件身份来自成功工具事件，评测器通过当前用户授权下载，校验响应中的产物/Run 身份，再读取实际字节。文本提取限制为 200000 字符，文件为 5 MiB、Office 解压总量为 64 MiB；超限或不可解析以规则失败报告。PDF/Office 可解析不代表排版合格；排版敏感的任务仍需渲染后人工或专用视觉验收。

评估文件任务的调用效率时，固定模型请求参数、原始材料、工具目录和执行预算，分别重复首轮生成与后续修改。记录实际工具调用、bash 调用、模型调用、供应商上报用量、首次有效文件时间和总耗时；按调用身份去重，不能把同一调用的开始/结束事件算成两次执行。较少调用必须同时满足交付验收：使用所给模板、标签和相邻物理单元格对应正确、已知必填项完整、分节字数限制满足，并确认追问后的新旧文件各自可读、旧版本字节不变。Word 表单需读取实际 DOCX XML/物理单元格追加业务断言，当前 `expect.files.cells` 仅用于电子表格。检查不通过的样本应保留失败结论，不能凭 Run 成功或文件存在计为通过。报告和材料副本放在仓库之外；历史线上运行与新版本的比较应标明不是同期 A/B 实验。

## 评测知识库引用

同一份手册中可能同时保留新旧标准。仅检查文件名或引用数量，无法发现“金额答对了，却引用了旧条款”。可以把下方用例加入数据集的 `cases`，按测试知识库的实际文件和原文调整内容。

```json
{
  "id": "travel-current-rate",
  "goal": "请查差旅手册，用“现行补贴每天 X 元”的格式回答并在句末引用依据。",
  "samples": 3,
  "expect": {
    "citations": [
      {
        "claim": "现行补贴每天 200 元",
        "knowledge_base": "人事",
        "document": "差旅手册.md",
        "quote": "自五月起每日补贴为 200 元"
      }
    ]
  }
}
```

每轮最多 50 条规则。每条都要求 `claim` 出现在本轮回答中，后面紧跟规范引用链接，允许中间有句末标点或空白。连续多个引用中至少一条必须同时匹配文件名 `document`、可选的知识库名 `knowledge_base` 和正文中的连续原文 `quote`。其他句子或先前回答的引用不能代替当前引用。选取返回片段内能区分新旧版本的短句，避免依赖可能被截断的内容。

报告在 `summary.quality` 中分别统计三项通过率。分母是所有样本和轮次计划检查的规则数，未执行的轮次不计为通过。没有规则时通过率为 `null`。

| 指标 | 通过条件 | 失败示例 |
| --- | --- | --- |
| `evidence_retrieval` | 本次 Run 的来源、成功知识检索或子任务汇总中能找到指定文档和原文 | `retrieval:1:missing` |
| `answer_claims` | 本轮回答包含指定结论 | `citation:1:claim_missing` |
| `citation_matches` | 该结论后的链接指向匹配原文的来源 | `citation:1:link_missing` 或 `citation:1:source_mismatch` |

规则从 1 开始编号。报告仅记录计数和失败编号，不写入结论、知识库名称、文件名或引文。三项检查均为字面匹配。涉及改写、例外条款或多个来源综合推断时，仍需人工核对语义。

## 使用结果

1. PR 必须先通过确定性 CI 门禁。
2. 在与生产相同的模型、知识版本、工具策略和环境变量下运行在线数据集。
3. 报告输出到指定的本地路径；失败时根据用例 ID 定位服务端 Run 和审计事件。报告属于运行产物，不是说明文档。
4. 模型凭据、请求参数或知识权限在 Run 创建后发生漂移时，运行会失败关闭，应重新创建评测 Run，而不是继续使用失真的旧上下文。

### 文件内容回归

仓库样本覆盖六个必过任务、十轮请求，其中四个任务需要文件交付。用例使用合成数据，默认要求所有任务通过。离线套件读取同一份 JSON，并构造正确和错误的文件验证评分器。

| 规则 | 判定方式 |
| --- | --- |
| `table_rows` | DOCX 验证同一原生表格行内的有序 `cells`，PPTX 还要指定从 1 开始的 `slide`。散落在其他行或文本框内的词不能代替该行。 |
| `chart_series` | PPTX 验证指定页的原生系列名、分类顺序、对应数值和 `format_code`。读取系列缓存中的实际数据点，再比对所引用的内嵌工作簿单行或单列区域。缺少引用、引用外部数据或工作簿数据不同均不通过。 |
| `page_text` | 页码从 1 开始。PPTX 按演示顺序读取。PDF 除了按页提取文字，还用 PDFium 渲染指定页并逐字核对字段是否可见。 |

PDF 同一页出现多次的字段，每处都应可见。页脚的重复内容不能替代正文中的空白字段。
检查只渲染声明了字段的页面，长边最多 1600 像素，每份文件最多检查 4096 个匹配字符。
文字提取缺失记为 `page_text`，无法定位或字符区域空白记为 `page_visibility`。
这是对指定位置的像素检查，无法识别画错的字形，也不替代人工核对。

这些规则仅覆盖声明的事实，不能验证任意图表所引用的公式、视觉遮挡或语义正确性。人工验收还应抽查真实 Office 打开效果。报告仅记录失败文件与规则序号。

诊断提示需要结合最终交付判断。例如 `--expect-cjk` 是 `preview.py` 的选项，结构检查使用 `inspect_deck.py 文件名 --check`。先运行结构检查，成功后再预览。命令管道可能掩盖第一步失败，不能单独用最后一个退出码判断质量。
