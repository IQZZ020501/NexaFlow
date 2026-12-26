"use client"

import * as React from "react"

import { CopyButton } from "@/components/ui/copy-button"
import { useLanguage } from "@/contexts/language-provider"
import type { AppType } from "@/lib/api/agents"
import { applicationApiBaseUrl } from "@/lib/api/application-model"
import { navigateTabs } from "@/lib/tab-navigation"
import { cn } from "@/lib/utils"

type CodeSample = {
  id: string
  endpoints?: string[]
  description?: string
  label: string
  code: string
}

/**
 * Renders tabs and a copyable API request example.
 *
 * @param samples - Request examples grouped by language or use case
 */
function CodeSamples({ samples }: { samples: CodeSample[] }) {
  const { t } = useLanguage()
  const panelId = React.useId()
  const [selected, setSelected] = React.useState(samples[0].id)
  const activeSample =
    samples.find((sample) => sample.id === selected) ?? samples[0]

  return (
    <div className="overflow-hidden rounded-lg border bg-zinc-950 text-zinc-100">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 px-2 py-1.5">
        <div
          className="flex min-w-0 flex-wrap items-center gap-1"
          role="tablist"
          onKeyDown={navigateTabs}
          aria-label={t("代码示例")}
        >
          {samples.map((sample) => (
            <button
              key={sample.id}
              type="button"
              role="tab"
              aria-controls={panelId}
              aria-selected={sample.id === activeSample.id}
              tabIndex={sample.id === activeSample.id ? 0 : -1}
              className={cn(
                "rounded-md px-2.5 py-1 text-xs transition-colors",
                sample.id === activeSample.id
                  ? "bg-white/10 text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              )}
              onClick={() => setSelected(sample.id)}
            >
              {sample.label}
            </button>
          ))}
        </div>
        <CopyButton
          t={t}
          showLabel
          value={activeSample.code}
          label={t("复制代码")}
        />
      </div>
      {activeSample.description ? (
        <div
          id={`${panelId}-description`}
          className="border-b border-white/10 px-4 py-2 text-xs leading-6 text-zinc-300"
        >
          {activeSample.endpoints?.map((endpoint) => (
            <code key={endpoint} className="block break-all text-sky-300">
              {endpoint}
            </code>
          ))}
          <p className="mt-1 break-words">{activeSample.description}</p>
        </div>
      ) : null}
      <pre
        id={panelId}
        role="tabpanel"
        aria-label={activeSample.label}
        aria-describedby={
          activeSample.description ? `${panelId}-description` : undefined
        }
        tabIndex={0}
        className="max-h-[420px] overflow-auto p-4 text-xs leading-6"
      >
        <code>{activeSample.code}</code>
      </pre>
    </div>
  )
}

/** OpenAI SDK examples for the unlocked application, without the viewer's key. */
export function OpenAiApiReference({
  applicationId,
  type,
}: {
  applicationId: string
  type: AppType
}) {
  const { t } = useLanguage()
  const baseUrl = applicationApiBaseUrl(
    typeof window === "undefined" ? "" : window.location.origin
  )
  const model = JSON.stringify(applicationId)
  const prompt = JSON.stringify(t("请总结客户反馈中的主要问题。"))
  const client = `import os
from openai import OpenAI

client = OpenAI(
    base_url=${JSON.stringify(baseUrl)},
    api_key=os.environ["NEXAFLOW_APP_KEY"],
    max_retries=0,
)`
  const create = `response = client.responses.create(model=${model}, input=${prompt})`
  const collectResult = `    args = json.loads(call.arguments)
    if call.name == "submit_form":
        print(args["content"], args["fields"])
        result = json.loads(input(${JSON.stringify(t("请输入 JSON 对象，以 fields 中的 variable 为键。"))}))
    elif call.name == "approve_tool":
        print(args["name"], args["server_label"], args["argument_types"])
        approved = input(${JSON.stringify(t("确认执行工具？输入 yes 批准，其他输入均拒绝。"))}) == "yes"
        result = {"approve": approved}
    else:
        raise ValueError(call.name)`
  const samples: CodeSample[] = [
    {
      id: "responses",
      label: t("Responses API"),
      endpoints: ["POST /v1/responses"],
      description: t(
        "使用 stream=True 逐段读取回答。收到 function_call 时，按「交互续跑」示例提交表单或审批结果。"
      ),
      code: `${client}

events = client.responses.create(
    model=${model},
    input=${prompt},
    stream=True,
)
for event in events:
    if event.type == "response.output_text.delta":
        print(event.delta, end="", flush=True)
    elif event.type == "response.completed":
        for item in event.response.output:
            if item.type == "function_call":
                print(event.response.id, item.call_id, item.name, item.arguments)
    elif event.type == "response.failed":
        print(event.response.error)`,
    },
    {
      id: "background",
      label: t("后台任务"),
      endpoints: [
        "POST /v1/responses",
        "GET /v1/responses/{response_id}",
        "POST /v1/responses/{response_id}/cancel",
      ],
      description: t(
        "传入 background=True 时不能同时传入 stream=True。保存响应 ID，用它查询进度或取消排队中、执行中的后台任务。"
      ),
      code: `${client}

response = client.responses.create(
    model=${model},
    input=${prompt},
    background=True,
)
print(response.id)
response = client.responses.retrieve(response.id)
if response.status in ("queued", "in_progress"):
    if input(${JSON.stringify(t("取消后台任务？输入 yes 确认。"))}) == "yes":
        response = client.responses.cancel(response.id)
print(response.status, response.output_text)`,
    },
    {
      id: "interaction",
      label: t("交互续跑"),
      endpoints: ["POST /v1/responses"],
      description: t(
        "状态为 completed 时，output 中仍可能有一个 function_call。请根据 content 和 fields 填写表单，或由人工确认工具调用，再用原响应 ID 和 call_id 提交结果。"
      ),
      code: `import json
${client}

${create}
while response.status == "completed":
    call = next((item for item in response.output if item.type == "function_call"), None)
    if call is None:
        break
${collectResult}

    response = client.responses.create(
        model=${model},
        previous_response_id=response.id,
        input=[{
            "type": "function_call_output",
            "call_id": call.call_id,
            "output": json.dumps(result),
        }],
    )
print(response.status, response.output_text)`,
    },
    {
      id: "chat",
      label: t("Chat Completions"),
      endpoints: ["POST /v1/chat/completions"],
      description: t(
        "Chat Completions 支持后台任务、查询、取消、审批和表单续跑。"
      ),
      code: `${client}

chunks = client.chat.completions.create(
    model=${model},
    messages=[{"role": "user", "content": ${prompt}}],
    stream=True,
)
for chunk in chunks:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)`,
    },
    {
      id: "chat-interaction",
      label: t("Chat 后台与交互"),
      endpoints: [
        "POST /v1/chat/completions",
        "GET /v1/chat/completions/{completion_id}",
        "POST /v1/chat/completions/{completion_id}/cancel",
      ],
      description: t(
        "使用 background 开启后台任务，或使用 interactive 同步等待交互。遇到 tool_calls 时，确认后用上一轮 ID 回传结果。"
      ),
      code: `import json
import time
${client}

chat = client.chat.completions
response = chat.create(
    model=${model},
    messages=[{"role": "user", "content": ${prompt}}],
    extra_body={"background": True},
)
while True:
    if response.status in ("queued", "in_progress"):
        time.sleep(2)
        response = chat.retrieve(response.id)
        continue
    if response.status != "completed":
        print(response.status, response.error)
        break
    choice = response.choices[0]
    if choice.finish_reason != "tool_calls":
        print(choice.message.content)
        break
    tool = choice.message.tool_calls[0]
    call = tool.function
${collectResult}
    response = chat.create(
        model=${model},
        messages=[{
            "role": "tool",
            "tool_call_id": tool.id,
            "content": json.dumps(result),
        }],
        extra_body={"previous_completion_id": response.id, "background": True},
    )`,
    },
    {
      id: "files",
      label: t("文件与图片"),
      endpoints: ["POST /v1/responses", "POST /v1/chat/completions"],
      description: t(
        "在最后一条用户消息中附上文本和 Base64 文件。最多 10 个，单个 5 MiB，合计 20 MiB。图片需要共享视觉模型，工作流需启用对应上传类型。"
      ),
      code: `from base64 import b64encode
from pathlib import Path
${client}

def encode(path):
    return b64encode(Path(path).read_bytes()).decode("ascii")

response = client.responses.create(
    model=${model},
    input=[{"role": "user", "content": [
        {"type": "input_text", "text": ${prompt}},
        {"type": "input_file", "filename": "feedback.txt",
         "file_data": encode("feedback.txt")},
        {"type": "input_image", "image_url": "data:image/png;base64," + encode("feedback.png")},
    ]}],
)
print(response.output)`,
    },
    ...(type === "agent"
      ? [
          {
            id: "memory",
            label: t("长期记忆"),
            endpoints: [
              "POST /v1/responses",
              "POST /v1/chat/completions",
              "DELETE /v1/memories",
            ],
            description: t(
              "记忆默认关闭，按密钥和用户隔离。请由服务端设置 user，查询、取消和清空时用 X-NexaFlow-User 传入同一标识。仅在用户明确要求时异步更新。"
            ),
            code: `${client}

user = os.environ["NEXAFLOW_EXTERNAL_USER"]
response = client.responses.create(
    model=${model},
    input=${JSON.stringify(t("请记住，我偏好分点回答。"))},
    user=user,
    extra_body={"use_memory": True},
)
print(response.output)
headers = {"X-NexaFlow-User": user}
print(client.responses.retrieve(response.id, extra_headers=headers).status)
if input(${JSON.stringify(t("清空此用户的长期记忆？输入 yes 确认。"))}) == "yes":
    client.delete("/memories", cast_to=type(None), options={"headers": headers})`,
          },
        ]
      : []),
    {
      id: "models",
      label: t("应用信息"),
      endpoints: ["GET /v1/models", "GET /v1/models/{model_id}"],
      description: t("每把 API Key 只能查询它所属的已发布应用。"),
      code: `${client}

for model in client.models.list():
    print(model.id)

app = client.models.retrieve(${model})
print(app.id, app.name, app.application_type)`,
    },
  ]

  return (
    <section className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">
          {t("OpenAI 兼容 API")}
        </h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 break-words text-muted-foreground">
          {t(
            "将应用的 API Key 保存到服务端环境变量 NEXAFLOW_APP_KEY。使用下方地址配置 OpenAI Python SDK，并将 model 设为应用 ID。"
          )}
        </p>
      </div>
      <dl className="grid gap-4 sm:grid-cols-2">
        {[
          [t("Base URL"), baseUrl, t("复制 Base URL")],
          [t("应用 ID"), applicationId, t("复制应用 ID")],
        ].map(([label, value, copyLabel]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs font-medium text-muted-foreground">
              {label}
            </dt>
            <dd className="mt-2 flex items-center gap-2 rounded-lg border bg-muted/30 py-1.5 pr-1.5 pl-3">
              <code className="flex-1 text-sm break-all">{value}</code>
              <CopyButton t={t} label={copyLabel} value={value} />
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-sm leading-6 text-muted-foreground">
        {t(
          "普通 Agent 和直接返回大模型文本的工作流支持实时输出。涉及工具调用草稿或多个节点汇总时，正文会在结果确定后发送。"
        )}
      </p>
      <CodeSamples samples={samples} />
    </section>
  )
}
