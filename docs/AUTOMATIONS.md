# 自动化与任务通知

自动化属于当前工作空间中的个人用户。从「自动化」列表新建时，选择已激活且已发布的 Agent 或工作流。
保存时自动绑定该应用当时的发布版本，后续发布新版或编辑自动化都不会改变原绑定。

自动化详情页顶部显示绑定的应用、发布版本、触发规则和下次定时时间。
执行历史支持在全部记录中筛选待处理或失败的任务，再按筛选结果分页。
选中记录后可展开当次输入和发布版本，查看执行结果、工作流节点状态及耗时，
处理工具审批和工作流表单，或下载生成文件。Webhook 地址和密钥轮换入口在「配置与接入」中。
自动化暂停或仍有排队、待派发或运行中的任务时，列表和详情页都会禁用「立即执行」。

## 在 Agent 对话中创建与管理

登录后，打开已发布 Agent 的聊天页（`/chat/[id]`）或控制台调试预览，发送「帮我创建一个单次自动化，3 分钟后执行，执行时只回复『自动化测试成功』，完成后通知我」。创建自动化无需手动绑定调度工具或安装 Skill。
如果出现确认卡，核对版本、北京时间和任务提示词，选择「批准并执行」。创建成功后，打开回复中的「自动化详情」查看下次执行时间。到点后在执行历史中检查回复，在消息中心查看完成通知。

创建、修改、暂停、恢复和删除自动化时，Agent 遵循发送消息时选择的工具审批模式。查询本人的任务列表无需审批。

- **请求批准** 每次变更前都由本人确认。
- **按策略自动执行** 模型根据用户请求、具体参数和操作风险判断。只有明确判定无需审批时才自动执行，缺少有效判断时会请求确认。
- **完全访问** 已授权的变更直接执行，包括删除。仍会校验任务归属、访问权限和任务当前状态。

对话中的审批模式仅用于本次操作。新建任务到点运行时默认使用「按策略自动执行」，修改已有任务的时间不会改变它的执行权限。

- 「每周五 18 点整理本周腾讯会议纪要」由平台定时运行 Agent。把需要执行的动作写入任务提示词，目标发布版本需具备对应的腾讯会议读取权限。需要滴答待办时可说「在滴答清单新建待办，提醒我整理会议纪要」。平台调度不可用或用户拒绝时，Agent 应说明情况，不能自行改建第三方提醒。
- `create_automation` 支持单次、每天和每周的文本任务，默认启用站内通知。发布版聊天固定本次对话运行所用的发布版本，草稿预览固定处理创建请求时的已发布版本。相对时间在处理创建请求时计算，确认时已过期需重新设置。
- `list_automations` 只列出本人在当前工作空间的任务摘要。修改、暂停、恢复、删除分别使用 `update_automation`、`pause_automation`、`resume_automation`、`delete_automation`。这些工具由 Agent 按需加载。Webhook 接入配置与密钥仍在详情页管理。
- 手动确认只对该轮调用生效。审核期间任务已变更时需要重新确认。工具结果与自动化变更在同一事务提交，重放同一调用会复用已保存的结果。
- 顶层控制台和登录后的发布版聊天均以当前用户的身份管理本人在该工作空间的自动化。创建时需要 Agent 所有权或查看权限。发布版本仍按发布者的执行身份运行，任务归聊天用户所有。
- API、子任务和自动化触发的后台运行不提供管理自动化的工具。已启动的运行和基于旧快照的重新生成沿用原工具集与审批规则。要使用新的权限设置，请发一条新消息。

## 触发与执行

- 定时支持单次、每天、每周指定星期，按 `Asia/Shanghai` 计算，星期采用 ISO 编号：周一为 1、周日为 7。数据库保存 UTC 时间。
- 后台 Worker 的单例 Beat 每约 30 秒扫描到期任务；实际启动时间还受队列、额度和执行资源影响。
- 停机恢复最多补最近一次到期任务，记录更早的错过次数。同一自动化串行执行；上次仍在运行时，定时触发会记录跳过。
- Webhook 先持久化接收记录，再异步派发。已接收的事件按接收顺序串行执行，排队上限通过 `max_pending` 配置，范围 1–100，默认 20；队列满返回 `429`。
- 暂停阻止后续派发。已在运行的 Run 通过「取消运行」单独取消。恢复单次任务时，即使原定时间已过，仍保留这次执行；已完成的单次任务需要重新安排时间。
- 每次触发创建独立会话。输入、发布版本和执行模式在触发时冻结，后续编辑只影响新触发。
- Run 创建与执行记录关联在一个事务中提交。派发故障由后台恢复，重复投递复用原 Run；普通业务失败不自动创建另一个 Run。

表单直接填写任务提示词，最多 4000 字符。已有任务的结构化输入会保留，可在「配置与接入」中查看。
映射后的任务文本超长或必需字段缺失会明确拒绝，不静默截断。持久知识资料沿用应用绑定；
本期不提供定时附件上传、平台专用事件订阅或对外结果回调。

## Webhook 接入

创建 Webhook 自动化后，保存返回的地址与一次性展示的密钥；密钥可在详情页轮换。
服务端加密保存密钥，不将其写入执行快照或日志。

请求使用 UTF-8 JSON 对象，正文最多 256 KiB，包括分块传输；携带以下请求头：

| 请求头 | 内容 |
| --- | --- |
| `X-NexaFlow-Timestamp` | Unix 时间戳（秒），允许与服务器相差最多 300 秒 |
| `X-NexaFlow-Event-Id` | 发送方稳定事件 ID，最多 128 个可见 ASCII 字符 |
| `X-NexaFlow-Signature` | `sha256=` 加 HMAC-SHA256 十六进制摘要 |

签名输入为 `timestamp.event_id.` 的 UTF-8 字节，紧接**原始正文**字节，使用 Webhook 密钥计算。
例如可用标准 Python 库构造请求：

```python
import hashlib
import hmac
import json
import os
import time
import urllib.request

event_id = "upstream-event-123"  # 同一事件重试时保持不变
timestamp = str(int(time.time()))
body = json.dumps({"message": "生成今日报告"}, ensure_ascii=False).encode("utf-8")
signed = f"{timestamp}.{event_id}.".encode("utf-8") + body
signature = hmac.new(os.environ["WEBHOOK_SECRET"].encode(), signed, hashlib.sha256).hexdigest()
request = urllib.request.Request(
    os.environ["WEBHOOK_URL"], data=body, method="POST",
    headers={
        "Content-Type": "application/json",
        "X-NexaFlow-Timestamp": timestamp,
        "X-NexaFlow-Event-Id": event_id,
        "X-NexaFlow-Signature": f"sha256={signature}",
    },
)
with urllib.request.urlopen(request, timeout=10) as response:
    print(json.load(response)["execution_id"])
```

持久接收成功返回 `202`。同一事件 ID 与相同 JSON 内容的重试返回原执行记录；
同一 ID 携带不同内容返回 `409`。重试可使用新时间戳重新签名，但必须保留事件 ID。
签名覆盖事件 ID，捕获的请求无法通过更换 ID 创建另一次执行。

可通过 `webhook_input_path` 提取点分字段，或用 `webhook_prompt_template` 中的
`{{data.message}}` 一类占位符构造任务文本。事件数据只进入任务输入，不能改变目标应用、
模型、工具授权或执行模式。

## 权限与通知

自动化按工作空间与所属用户隔离，管理员没有读取他人自动化或签名密钥的隐式权限。
每次派发和 Worker 开始／恢复执行前重新检查所属用户、工作空间与目标应用权限。读取运行详情及下载文件也会重新鉴权。
账号永久删除会停用其自动化并清除 Webhook 凭据，运行历史保留。

任务归创建者所有，Agent 按绑定版本的发布者身份执行。例如，甲发布了绑定本人滴答清单的 Agent，乙为它创建了定时任务。即使乙也安装了滴答清单，任务查询的仍是甲的清单，乙可以看到任务结果。分享前请确认[个人集成的使用范围](INTEGRATIONS.md)。

自动化创建者可在列表或详情页点击删除按钮，核对名称后确认。若还有排队、待派发、
运行中或等待审批与输入的任务，请先取消或等待任务结束。删除会永久移除自动化配置
和执行记录，停止定时触发并使 Webhook 地址失效。关联应用及其运行历史保留，
已有通知保留内容并移除详情入口。

执行模式沿用已有工具审批机制。需要审批或表单输入时，任务持久等待，用户可从通知
进入详情处理；恢复不重置原 Run 的截止时间或预算。

成功、失败、取消、待审批和待输入通知进入现有消息中心，可分别设置通知偏好。
通知属于接收用户，持久落库并按执行事件去重；只对根 Run 通知。
通知只含状态与详情入口，结果正文和错误详情通过授权的 Run 页面读取。
Redis 推送用于及时刷新，页面也会在重新可见及每分钟刷新持久消息。

## 迁移与检查

部署前执行正常 Alembic 升级至 `202611230001`，然后加载新的 API、后台 Worker、Agent Worker
与前端代码。继续使用现有 Compose 拓扑与单例 Beat，不增加常驻服务。
回退前暂停自动化；存在 `automation` 来源的 Run 或工具调用时，迁移拒绝降级，避免破坏历史。

从 `backend/` 运行：

```bash
uv run python -m tests.agents.interactive
uv run python -m tests.automations.unit
uv run python -m tests.automations.api
uv run python -m tests.automations.reliability
uv run python -m tests.automations.migration
uv run python -m tests.notifications.unit
```

并发检查另用已完成迁移的隔离 PostgreSQL，显式设置 `NEXAFLOW_TEST_DATABASE_URL` 后运行
`uv run python -m tests.automations.postgres`。该测试会写入测试账号和数据，不应指向业务库。
前端检查位于 `frontend/tests/automations.test.tsx`、消息中心和公告日期选择器相关测试。
