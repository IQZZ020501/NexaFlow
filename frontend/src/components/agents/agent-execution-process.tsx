"use client"

import * as React from "react"
import {
  ChevronDownIcon,
  CircleCheckIcon,
  CircleXIcon,
  LoaderCircleIcon,
} from "lucide-react"

import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import type { TFunction } from "@/i18n"
import { agentCallKey, agentProcessKey } from "@/lib/agent-process-stream"
import { questionSteps } from "@/lib/agent-questions"
import type { AgentRun, AgentRunEvent, AgentToolCall } from "@/lib/api/agents"
import type {
  ExternalAgentProgressEvent,
  ExternalAgentRun,
} from "@/lib/api/public-agents"
import { getErrorMessage } from "@/lib/errors"
import { isTerminalRunStatus } from "@/lib/run-state"
import { runWaitingLabel } from "@/lib/run-waiting"
import {
  commandFailure,
  executionWaitSummary,
  toolActivityName,
  toolOutputText,
} from "@/lib/tool-display"
import { AgentContextCard } from "./agent-context-card"
import { AnsweredQuestionStep } from "./agent-questions"
import {
  AgentReasoningStep,
  useAgentProcessDisclosure,
} from "./agent-reasoning-step"
import { AgentSubtasks, subtaskSteps } from "./agent-subtasks"
import { AgentToolCallRow, renderProcessSteps } from "./agent-tool-call-row"
import { InlineToolApproval } from "./inline-tool-approval"
import { ToolInputPreview } from "./tool-input-preview"

export function publicToolName(
  event: ExternalAgentProgressEvent,
  t?: TFunction
) {
  const fallback = event.tool_label || event.tool_name || ""
  return t
    ? toolActivityName(
        {
          tool_name: event.tool_name,
          tool_label: event.tool_label,
          tool_kind: event.type === "knowledge" ? "knowledge" : event.tool_kind,
        },
        t
      )
    : fallback
}

export function hasPublicToolDetails(event: ExternalAgentProgressEvent) {
  if (event.type === "knowledge") return event.status === "succeeded"
  if (event.type !== "tool") return false
  return (
    Object.keys(event.input ?? {}).length > 0 ||
    (event.output !== null && event.output !== undefined)
  )
}

export type ProcessEvent = AgentRunEvent | ExternalAgentProgressEvent

function knowledgeHits(event: ProcessEvent) {
  if (event.type === "knowledge") return event.hits
  const output = event.output
  if (
    event.tool_kind === "knowledge" &&
    output &&
    typeof output === "object" &&
    "hits" in output &&
    Array.isArray(output.hits)
  ) {
    return output.hits.flatMap((hit) =>
      hit && typeof hit === "object"
        ? [
            {
              content: String(hit.content ?? ""),
              document: String(hit.document ?? ""),
              knowledge_base: String(hit.knowledge_base ?? ""),
            },
          ]
        : []
    )
  }
}

function AgentToolEventRow({
  event,
  title,
  detail,
  status,
  defaultOpen,
  t,
}: {
  event: ProcessEvent
  title: string
  detail: string | null
  status: ProcessEvent["status"]
  defaultOpen?: boolean
  t: TFunction
}) {
  const inConsole = "summary" in event
  const isPreparing = processStage(event) === "preparing"
  const hasInput = Object.keys(event.input ?? {}).length > 0
  const hasOutput = event.output != null
  const expandable = inConsole
    ? hasInput || hasOutput
    : hasPublicToolDetails(event)
  return (
    <AgentToolCallRow
      title={title}
      functionName={event.tool_name}
      sourceName={event.server_name}
      input={event.input}
      detail={detail}
      statusIcon={
        status === "running" ? (
          <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
        ) : status === "failed" ? (
          <CircleXIcon className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <CircleCheckIcon className="size-3.5 shrink-0" />
        )
      }
      defaultOpen={defaultOpen}
      expandable={expandable}
      icon={
        <BuiltinToolIcon
          inProcess
          functionName={event.tool_name}
          toolKind={event.type === "knowledge" ? "knowledge" : event.tool_kind}
          provider={event.input?.provider}
        />
      }
    >
      {() => {
        const hits = knowledgeHits(event)
        return (
          <>
            {inConsole &&
            (event.tool_name === "bash" ||
              event.tool_name === "network_bash") &&
            event.output &&
            typeof event.output === "object" &&
            "exit_code" in event.output ? (
              <p className="font-mono text-muted-foreground">
                {t("退出码")}: {String(event.output.exit_code)}
              </p>
            ) : null}
            {hasInput ? (
              <div>
                <p className="mb-1 font-medium text-muted-foreground">
                  {t("调用输入")}
                  {!inConsole && event.input_truncated ? (
                    <span className="ml-1">({t("内容过长已截断")})</span>
                  ) : null}
                </p>
                <ToolInputPreview
                  input={event.input ?? {}}
                  streaming={isPreparing}
                />
              </div>
            ) : null}
            {hits ? (
              <div>
                <p className="mb-1 font-medium text-muted-foreground">
                  {t("调用结果")}
                </p>
                {hits.length > 0 ? (
                  <div className="bui-context-grid">
                    {hits.map((hit, index) => (
                      <AgentContextCard
                        key={index}
                        title={t("片段 {value}", { value: index + 1 })}
                        content={hit.content}
                        document={hit.document || t("未知文档")}
                        meta={hit.knowledge_base}
                        t={t}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="text-muted-foreground">
                    {t("未检索到相关知识片段")}
                  </p>
                )}
              </div>
            ) : hasOutput ? (
              <div>
                <p className="mb-1 font-medium text-muted-foreground">
                  {inConsole &&
                  status === "running" &&
                  typeof event.output === "string"
                    ? t("实时日志")
                    : t("调用结果")}
                </p>
                <pre className="rounded-md bg-background p-3 font-mono leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap">
                  {toolOutputText(event, t)}
                </pre>
              </div>
            ) : null}
          </>
        )
      }}
    </AgentToolCallRow>
  )
}

function PendingToolCall({ call, t }: { call: AgentToolCall; t: TFunction }) {
  const event: ExternalAgentProgressEvent = {
    id: call.call_id,
    type: call.tool_kind === "knowledge" ? "knowledge" : "tool",
    status: "running",
    stage: "running",
    turn: call.turn,
    count: null,
    tool_name: call.tool_name,
    tool_kind:
      call.tool_kind === "knowledge" ||
      call.tool_kind === "builtin" ||
      call.tool_kind === "mcp" ||
      call.tool_kind === "integration"
        ? call.tool_kind
        : "unknown",
    server_name: call.server_name,
    input: call.arguments,
    output: null,
    hits: [],
  }
  const title = publicToolName(event, t) || t("工具")
  return (
    <AgentToolEventRow
      event={event}
      title={title}
      detail={
        call.status === "approved" || call.status === "pending"
          ? t("等待执行")
          : t("运行中")
      }
      status="running"
      t={t}
    />
  )
}

export type InlineToolCalls = {
  calls: AgentToolCall[]
  resolvingCallId: string | null
  onToolCallDecision: (
    runId: string,
    callId: string,
    decision: "approve" | "reject"
  ) => void
}

export function isAnswerEvent(event: ProcessEvent) {
  return (
    event.type === "answer" ||
    (event.type === "thought" && event.summary === "agent.answer_ready")
  )
}

function processStage(event: ProcessEvent) {
  if ("stage" in event) return event.stage
  switch (event.summary) {
    case "agent.preparing_tool_call":
      return "preparing"
    case "agent.reviewing_tool_results":
      return "reviewing"
    case "agent.tools_selected":
      return "completed"
    case "agent.waiting_execution_resources":
      return "waiting_resources"
    default:
      return event.status
  }
}

export function reasoningIcon(event: ProcessEvent) {
  if (isAnswerEvent(event)) return "chat"
  if (event.type === "compaction") return "compress"
  if (event.type === "environment") return "cube"
  switch (processStage(event)) {
    case "preparing":
      return "tools"
    case "reviewing":
      return "review"
    default:
      return "brain"
  }
}

function knowledgeCount(event: ProcessEvent) {
  if ("count" in event) return event.type === "knowledge" ? event.count : null
  const match =
    /^(?:agent\.knowledge_chunks_returned:(\d+)|(\d+) knowledge chunks returned\.)$/.exec(
      event.summary
    )
  return match ? Number(match[1] ?? match[2]) : null
}

function processStatus(
  event: ProcessEvent,
  runStatus: string,
  completed: boolean,
  t: TFunction
) {
  if (commandFailure(event, t)) return "failed"
  if (isAnswerEvent(event)) {
    if (completed) return "succeeded"
    if (runStatus === "failed" || runStatus === "cancelled") return "failed"
    if (event.type === "thought")
      return runStatus === "succeeded" ? "succeeded" : "running"
  }
  if (event.status === "running") {
    if (runStatus === "succeeded") return "succeeded"
    if (runStatus === "failed" || runStatus === "cancelled") return "failed"
  }
  return event.status
}

function processTitle(
  event: ProcessEvent,
  status: ProcessEvent["status"],
  runStatus: string,
  t: TFunction
) {
  if (
    runStatus === "cancelled" &&
    (event.status !== "succeeded" || isAnswerEvent(event))
  )
    return t("已停止")
  if (event.type === "environment")
    return t("执行环境已重建，已保存文件将恢复，未保存的临时状态可能丢失")
  if (event.type === "compaction") {
    return t(
      status === "running"
        ? "正在压缩历史对话"
        : status === "succeeded"
          ? "历史对话已压缩"
          : "历史对话压缩未完成"
    )
  }
  if (event.type === "knowledge") return t("查阅知识库")
  if (event.type === "tool") return toolActivityName(event, t) || t("工具")
  if (isAnswerEvent(event)) {
    if (status === "failed") return t("Agent 回答失败")
    return t(status === "succeeded" ? "回答已生成" : "正在生成回答")
  }
  if (event.type === "thought" && event.summary === "agent.response_truncated")
    return t("回答被截断，已重新尝试")
  if (isTerminalRunStatus(runStatus) && event.status === "running")
    return t(status === "succeeded" ? "已完成分析" : "已停止")
  switch (processStage(event)) {
    case "preparing":
      return t("正在准备工具调用")
    case "reviewing":
      return t("正在整理工具结果")
    case "completed":
      return t("已完成分析")
    default:
      return t("正在分析问题")
  }
}

function toolDetail(
  event: ProcessEvent,
  status: ProcessEvent["status"],
  runStatus: string,
  t: TFunction
) {
  if (event.status === "running" && status !== "running") return null
  if (
    (event.tool_name === "ask_user" ||
      event.tool_name === "connect_integration") &&
    runStatus === "awaiting_input" &&
    status === "running"
  )
    return t("等待回答")
  const stage = processStage(event)
  if (stage === "preparing") return null
  if (stage === "waiting_resources" && status === "running")
    return executionWaitSummary(event.output, t)
  if (status === "running") return t("运行中")
  if (status === "failed") {
    const failure = commandFailure(event, t)
    if (failure) return failure
    const error =
      typeof event.output === "string" && event.output
        ? event.output
        : "summary" in event && !event.summary.startsWith("agent.")
          ? event.summary
          : null
    return error ? getErrorMessage(new Error(error), t) : t("调用失败")
  }
  if ("summary" in event && event.summary === "Automation change rejected.")
    return t("已拒绝")
  const count = knowledgeCount(event)
  return count !== null
    ? t("已检索 {value} 个知识片段", { value: count })
    : t("完成")
}

export function AgentExecutionProcess({
  run,
  completed,
  events,
  inline,
  t,
}: {
  run: AgentRun | ExternalAgentRun
  completed: boolean
  events: ProcessEvent[]
  inline?: InlineToolCalls
  t: TFunction
}) {
  const runStatus = completed ? "succeeded" : run.status
  const { isOpen, onToggle } = useAgentProcessDisclosure(runStatus)
  const terminal = isTerminalRunStatus(runStatus)
  const { tasks, anchor, visible } = subtaskSteps(events, terminal)
  const steps = questionSteps<ProcessEvent>(
    visible,
    "events" in run ? run.events : run.progress,
    run.questions,
    completed
  )
  // Some streams deliver the analysis on the answer event itself.
  const firstAnswer = events.some(
    (event) =>
      event.type === "analysis" ||
      (event.type === "thought" && !isAnswerEvent(event))
  )
    ? null
    : events.find(isAnswerEvent)
  const calls = terminal
    ? []
    : (inline?.calls ?? []).filter(
        (call) => call.tool_kind !== "builtin" || call.tool_name !== "wait_agent"
      )
  const hasToolCalls = calls.length > 0
  const empty = steps.length === 0 && !hasToolCalls
  if (empty && terminal) return null

  const toolCalls =
    inline &&
    calls.map((call) =>
      call.status === "uncertain" ? (
        <p key={agentCallKey(call)} className="text-sm text-destructive">
          {t("工具执行结果无法确认，请先核对外部服务的结果。")}
        </p>
      ) : call.status === "awaiting_approval" ? (
        <InlineToolApproval
          key={agentCallKey(call)}
          runId={run.id}
          call={call}
          resolvingCallId={inline.resolvingCallId}
          onDecision={(callId, decision) =>
            inline.onToolCallDecision(run.id, callId, decision)
          }
          t={t}
        />
      ) : (
        <PendingToolCall key={agentCallKey(call)} call={call} t={t} />
      )
    )
  const waitLabel =
    !terminal &&
    run.waiting &&
    !calls.some((call) => call.status === "uncertain")
      ? runWaitingLabel(run.waiting, t)
      : empty && run.status === "queued"
        ? t("等待执行")
        : null
  const statusRow =
    empty || waitLabel ? (
      <div
        role="status"
        className="flex items-center gap-2 py-1 text-xs text-muted-foreground"
      >
        {run.status !== "awaiting_input" && (
          <LoaderCircleIcon className="size-4 animate-spin" />
        )}
        {waitLabel ??
          t(run.status === "awaiting_input" ? "等待回答" : "正在生成回答")}
      </div>
    ) : null

  return (
    <>
      <details
        className="agent-beautiful bui-process group mb-4 text-sm"
        open={isOpen}
        onToggle={onToggle}
      >
        <summary className="bui-process-summary">
          <ChevronDownIcon aria-hidden="true" />
          <span className="flex-1">{t("执行过程")}</span>
        </summary>
        <div className="mt-2 space-y-0.5">
          {renderProcessSteps(steps, t, (event, _, defaultOpen) => {
            if ("question" in event)
              return (
                <AnsweredQuestionStep key={event.id} question={event} t={t} />
              )
            const key = "id" in event ? event.id : agentProcessKey(event)
            if (event === anchor)
              return <AgentSubtasks key={key} run={run} tasks={tasks} t={t} />
            const status = processStatus(event, runStatus, completed, t)
            const title = processTitle(event, status, runStatus, t)
            if (event.type === "knowledge" || event.type === "tool")
              return (
                <AgentToolEventRow
                  key={key}
                  event={event}
                  title={title}
                  status={status}
                  detail={toolDetail(event, status, runStatus, t)}
                  defaultOpen={defaultOpen}
                  t={t}
                />
              )
            return (
              <React.Fragment key={key}>
                {event === firstAnswer && (
                  <AgentReasoningStep
                    title={t("已完成分析")}
                    status="succeeded"
                    reasoning={event.reasoning}
                  />
                )}
                <AgentReasoningStep
                  icon={reasoningIcon(event)}
                  title={title}
                  status={status}
                  reasoning={event.reasoning}
                />
              </React.Fragment>
            )
          })}
          {isOpen ? toolCalls : null}
          {isOpen ? statusRow : null}
        </div>
      </details>
      {!isOpen && (hasToolCalls || waitLabel) ? (
        <div className="mb-3 space-y-1.5">
          {toolCalls}
          {statusRow}
        </div>
      ) : null}
    </>
  )
}
