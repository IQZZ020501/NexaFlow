"use client"
import {
  AgentQuestions,
  AnsweredQuestionStep,
  type AnswerQuestion,
} from "./agent-questions"
import { pendingQuestion as awaitingQuestion, questionSteps } from "@/lib/agent-questions"
import { agentCallKey, agentProcessKey } from "@/lib/agent-process-stream"
import { isTerminalRunStatus } from "@/lib/run-state"
import { RunWaitingNotice } from "./run-waiting-notice"

import { ConversationTurnWindow } from "./conversation-turn-window"

import type { AccessToken } from "@/lib/api-client"
import { InlineToolApproval } from "@/components/agents/inline-tool-approval"
import {
  AgentToolCallRow,
  renderProcessSteps,
} from "@/components/agents/agent-tool-call-row"

import * as React from "react"
import dynamic from "next/dynamic"
import { useAutoFollowScroll } from "@/lib/use-auto-follow-scroll"
import { LazyModelIcon as ModelIcon } from "@/components/llm/lazy-model-icon"
import {
  ArrowLeftIcon,
  BotIcon,
  CircleCheckIcon,
  ChevronDownIcon,
  CircleXIcon,
  DatabaseIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  ChartNoAxesColumnIcon,
  LayoutDashboardIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PencilIcon,
  RocketIcon,
  SaveIcon,
  ScrollTextIcon,
  SendIcon,
  SettingsIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react"
import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"

import { RunActionBar } from "@/components/app/run-action-bar"
import { AgentSuggestedQuestions } from "@/components/agents/agent-suggested-questions"
import { InterestSuggestionPrompt } from "@/components/agents/interest-suggestion-prompt"
import { AgentApprovalModeMenu } from "@/components/agents/agent-approval-mode-menu"
import { AgentChatSubmitButton } from "@/components/agents/agent-chat-submit-button"
import {
  AgentPromptBar,
  AgentPromptInput,
} from "@/components/agents/agent-prompt-bar"
import { AgentContextCard } from "@/components/agents/agent-context-card"
import { AgentFilePicker } from "@/components/agents/agent-file-picker"
import {
  AgentReasoningStep,
  useAgentProcessDisclosure,
} from "@/components/agents/agent-reasoning-step"
import { useAgentFileDrop } from "@/components/agents/use-agent-file-drop"
import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import type { TFunction } from "@/i18n"
import type { AgentDetailView } from "@/lib/agent-views"
import type {
  Agent,
  AgentApprovalMode,
  AgentRun,
  AgentToolCall,
} from "@/lib/api/agents"
import type { AgentSkill } from "@/lib/api/agent-skills"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { ToolSummary } from "@/lib/api/tools"
import { splitAgentSessionEvents } from "@/lib/agent-session-handoff"
import {
  toolActivityName,
  toolOutputText,
  withAgentAnswerLinks,
  executionWaitSummary,
  commandFailure,
} from "@/lib/tool-display"
import { isRegularTool } from "@/lib/tool-visibility"
import { toolBindingGroups } from "@/lib/tool-groups"
import { getErrorMessage } from "@/lib/errors"
import { commandOutput } from "@/lib/agent-artifacts"

import { AgentConfigFields } from "./agent-config-fields"
import {
  appendAttachmentFiles,
  AgentAttachmentList,
  RunAttachmentCards,
  transferredFiles,
} from "./agent-attachment-list"
import { MessageTimestamp } from "./message-timestamp"
import {
  AgentAnswer,
  agentSourcesForEvents,
  stripAgentSourceLinks,
} from "./agent-source-references"
import {
  AgentConversationUsersPanel,
  AgentLogsPanel,
  AgentOverviewPanel,
} from "./agent-management-panels"

const AgentMonitoringPanel = dynamic(
  () =>
    import("@/components/agents/agent-monitoring-panel").then(
      (mod) => mod.AgentMonitoringPanel
    ),
  { ssr: false }
)
import type { AgentFormState } from "./agents-page"
import { ToolInputPreview } from "./tool-input-preview"
import {
  AgentArtifactPreviewContext,
  useAgentArtifactPreview,
} from "./artifacts/agent-artifact-preview-context"
import { AgentArtifactPreviewPanel } from "./artifacts/agent-artifact-previews"

export { isNearScrollBottom } from "@/lib/use-auto-follow-scroll"

const EMPTY_TOOL_CALLS: AgentToolCall[] = []

export type AgentWorkspaceComposerApi = {
  setDraft: (value: string) => void
  clearMatchingDraft: (expected: string) => void
}

type AgentDetailWorkspaceProps = {
  agent: Agent
  form: AgentFormState
  setForm: React.Dispatch<React.SetStateAction<AgentFormState>>
  models: RegisteredModel[]
  knowledgeBases: KnowledgeBase[]
  skills?: AgentSkill[]
  tools: ToolSummary[]
  toolsError?: string | null
  onRetryTools?: () => void
  runs: AgentRun[]
  toolCallsByRun: Record<string, AgentToolCall[]>
  resolvingCallId: string | null
  question?: string
  setQuestion?: React.Dispatch<React.SetStateAction<string>>
  composerApiRef?: React.RefObject<AgentWorkspaceComposerApi | null>
  approvalMode: AgentApprovalMode
  onApprovalModeChange: (value: AgentApprovalMode) => void
  files: File[]
  setFiles: React.Dispatch<React.SetStateAction<File[]>>
  pendingQuestion: string | null
  isDirty: boolean
  isSaving: boolean
  isPublishing: boolean
  isAsking: boolean
  isRunsLoading: boolean
  activeView: AgentDetailView
  token: AccessToken
  workspaceId: string
  canManagePublishing: boolean
  onBack: () => void
  onDelete: () => void
  onSave: (event: React.FormEvent<HTMLFormElement>) => void
  onPublish: () => void
  onViewChange: (view: AgentDetailView) => void
  onAsk: (event: React.FormEvent<HTMLFormElement>, draftText?: string) => void
  onAskSuggestedQuestion?: (question: string) => void
  onCancelAsk: () => void | Promise<void>
  onNewConversation: () => void
  onAnswer?: AnswerQuestion
  onToolCallDecision: (
    runId: string,
    callId: string,
    decision: "approve" | "reject"
  ) => void
  onRegenerateRun?: (runId: string, goal?: string) => void
  onRunFeedback?: (runId: string, value: "positive" | "negative" | null) => void
  regeneratingRunId?: string | null
  feedbackPendingRunId?: string | null
  notify: (kind: "success" | "error", message: string) => void
  t: TFunction
}

export function agentPublicationAction(
  agent: Pick<Agent, "published" | "has_unpublished_changes">
) {
  if (!agent.published) return "publish"
  return agent.has_unpublished_changes ? "republish" : "unpublish"
}

// These fixed success messages repeat the localized action in the row title.
const completedToolSummaries = new Set([
  "Active capabilities updated.",
  "Capability catalog searched.",
  "Stored Tool result read.",
  "Original conversation source read.",
  "Integration Skill loaded.",
  "Pinned Skill instructions loaded.",
  "Pinned Skill file read.",
  "Skill script completed.",
  "Skill dependencies installed.",
  "Command dependencies installed.",
])

/**
 * Converts an agent run event into a localized progress message.
 *
 * @param event - The run event to summarize
 * @param run - The run whose status determines the answer-generation message
 * @returns A localized summary for recognized events, or the original event summary
 */
function processSummary(
  event: AgentRun["events"][number],
  run: AgentRun,
  t: TFunction
) {
  if (
    run.status === "cancelled" &&
    (event.status !== "succeeded" || event.summary === "agent.answer_ready")
  )
    return t("已停止")
  if (event.type === "environment")
    return t("执行环境已重建，已保存文件将恢复，未保存的临时状态可能丢失")
  if (event.type === "compaction") {
    const status = effectiveProcessStatus(event, run.status)
    return t(
      status === "running"
        ? "正在压缩历史对话"
        : status === "succeeded"
          ? "历史对话已压缩"
          : "历史对话压缩未完成"
    )
  }
  if (event.summary === "agent.response_truncated")
    return t("回答被截断，已重新尝试")
  if (
    event.type === "thought" &&
    event.status === "running" &&
    event.summary !== "agent.answer_ready" &&
    isTerminalRunStatus(run.status)
  )
    return t(run.status === "succeeded" ? "已完成分析" : "已停止")
  const failure = commandFailure(event, t)
  if (failure) return failure
  if (event.summary === "agent.analyzing") return t("正在分析问题")
  if (event.summary === "agent.reviewing_tool_results")
    return t("正在整理工具结果")
  if (event.summary === "agent.preparing_tool_call")
    return t("正在准备工具调用")
  if (event.summary === "agent.tools_selected") return t("已完成分析")
  if (event.summary === "agent.waiting_execution_resources")
    return isTerminalRunStatus(run.status)
      ? t("已停止")
      : executionWaitSummary(event.output, t)
  if (event.summary === "agent.tool_running")
    return t("正在调用 {name}", { name: processToolName(event, t) })
  if (event.summary === "agent.answer_ready" && run.status === "failed")
    return t("Agent 回答失败")
  if (event.summary === "agent.answer_ready")
    return t(run.status === "running" ? "正在生成回答" : "回答已生成")
  if (event.summary.startsWith("agent.knowledge_chunks_returned:")) {
    const count = Number(event.summary.split(":")[1])
    return t("已检索 {value} 个知识片段", { value: count })
  }
  const legacyKnowledgeMatch = event.summary.match(
    /^(\d+) knowledge chunks returned\.$/
  )
  if (legacyKnowledgeMatch) {
    return t("已检索 {value} 个知识片段", {
      value: Number(legacyKnowledgeMatch[1]),
    })
  }
  if (
    event.tool_name === "ask_user" ||
    event.tool_name === "connect_integration" ||
    event.tool_name === "view_image"
  )
    return t(event.status === "failed" ? "调用失败" : "完成")
  if (event.summary === "Automation request completed.") return t("操作已完成")
  if (event.summary === "Automation change rejected.") return t("已拒绝")
  if (event.summary === "Integration operation completed.")
    return t("操作已完成")
  if (event.status === "succeeded" && completedToolSummaries.has(event.summary))
    return t("完成")
  return event.status === "failed"
    ? getErrorMessage(new Error(event.summary), t)
    : event.summary
}

function effectiveProcessStatus(
  event: AgentRun["events"][number],
  runStatus: AgentRun["status"]
) {
  const command = commandOutput(event)
  if (command?.timedOut || command?.code) return "failed"
  if (
    (runStatus === "failed" || runStatus === "cancelled") &&
    event.summary === "agent.answer_ready"
  )
    return "failed"
  if (event.status !== "running") return event.status
  if (runStatus === "cancelled" || runStatus === "failed") return "failed"
  if (runStatus === "succeeded") return "succeeded"
  return "running"
}

function processToolName(event: AgentRun["events"][number], t: TFunction) {
  return toolActivityName(event, t)
}

function ToolEventDetails({
  event,
  run,
  t,
  defaultOpen,
}: {
  event: AgentRun["events"][number]
  run: AgentRun
  t: TFunction
  defaultOpen?: boolean
}) {
  const isPreparing = event.summary === "agent.preparing_tool_call"
  const toolName = processToolName(event, t)
  const status = effectiveProcessStatus(event, run.status)
  const detail =
    (event.tool_name === "ask_user" || event.tool_name === "connect_integration") &&
    run.status === "awaiting_input" &&
    status === "running"
      ? t("等待回答")
      : isPreparing
        ? null
        : event.summary === "agent.tool_running"
          ? t(
              status === "running"
                ? "运行中"
                : status === "failed"
                  ? "调用失败"
                  : "完成"
            )
          : processSummary(event, run, t)

  return (
    <AgentToolCallRow
      title={toolName}
      defaultOpen={defaultOpen}
      functionName={event.tool_name}
      sourceName={event.server_name}
      input={event.input}
      detail={detail}
      icon={
        <BuiltinToolIcon
          functionName={event.tool_name}
          toolKind={event.tool_kind}
          provider={event.input?.provider}
          className="size-3.5"
        />
      }
      statusIcon={
        status === "running" ? (
          <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
        ) : status === "succeeded" ? (
          <CircleCheckIcon className="size-3.5 shrink-0" />
        ) : (
          <CircleXIcon className="size-3.5 shrink-0 text-destructive" />
        )
      }
    >
      {() => (
        <>
          {(event.tool_name === "bash" || event.tool_name === "network_bash") &&
          event.output &&
          typeof event.output === "object" &&
          "exit_code" in event.output ? (
            <p className="font-mono text-muted-foreground">
              {t("退出码")}: {String(event.output.exit_code)}
            </p>
          ) : null}
          {Object.keys(event.input).length > 0 ? (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">
                {t("调用输入")}
              </p>
              <ToolInputPreview input={event.input} streaming={isPreparing} />
            </div>
          ) : null}
          {event.output !== null && event.output !== undefined ? (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">
                {status === "running" && typeof event.output === "string"
                  ? t("实时日志")
                  : t("调用结果")}
              </p>
              {event.tool_kind === "knowledge" &&
              typeof event.output === "object" &&
              event.output &&
              "hits" in event.output &&
              Array.isArray(event.output.hits) ? (
                <div className="bui-context-grid">
                  {event.output.hits.map((hit, index) => {
                    const item = hit as Record<string, unknown>
                    return (
                      <AgentContextCard
                        key={index}
                        title={t("片段 {value}", { value: index + 1 })}
                        content={String(item.content ?? "")}
                        document={String(item.document ?? t("未知文档"))}
                        meta={String(item.knowledge_base ?? "")}
                        t={t}
                      />
                    )
                  })}
                </div>
              ) : (
                <pre className="max-h-64 overflow-auto rounded-md bg-background p-3 font-mono leading-5 break-words whitespace-pre-wrap">
                  {toolOutputText(event, t)}
                </pre>
              )}
            </div>
          ) : null}
        </>
      )}
    </AgentToolCallRow>
  )
}

export function processTimeline(run: AgentRun) {
  const deduplicated = new Map<string, AgentRun["events"][number]>()
  for (const event of run.events) deduplicated.set(agentProcessKey(event), event)
  return Array.from(deduplicated.values(), (event) => ({ event, count: 1 }))
}

export function splitAgentRunTimeline(run: AgentRun) {
  return splitAgentSessionEvents(
    run.events,
    run.session_inputs,
    (event) => event.summary === "agent.answer_ready"
  ).map((events) => processTimeline({ ...run, events }))
}

function visibleProcessTimeline(
  timeline: ReturnType<typeof processTimeline>,
  inlineCallStates: Map<string, AgentToolCall["status"]>
) {
  return timeline.filter(
    ({ event }) =>
      event.summary !== "agent.analysis_plan" &&
      !event.summary.startsWith("agent.grounding_") &&
      ![
        "agent.knowledge_duplicate_query",
        "agent.knowledge_evidence_sufficient",
      ].includes(event.summary) &&
      !(
        event.summary === "agent.preparing_tool_call" &&
        inlineCallStates.has(agentCallKey(event))
      ) &&
      !(
        event.type === "tool" &&
        event.status === "running" &&
        inlineCallStates.get(agentCallKey(event)) === "uncertain"
      )
  )
}

function processSteps(
  timeline: ReturnType<typeof processTimeline>,
  run: AgentRun,
  completed = false
) {
  return questionSteps(
    timeline.map(({ event }) => event),
    run.events,
    run.questions,
    completed
  )
}

function ProcessTimelineRows({
  steps,
  run,
  t,
}: {
  steps: ReturnType<typeof processSteps>
  run: AgentRun
  t: TFunction
}) {
  return renderProcessSteps(steps, t, (event, index, defaultOpen) =>
    "question" in event ? (
      <AnsweredQuestionStep key={event.id} question={event} t={t} />
    ) : event.type === "tool" ? (
      <ToolEventDetails
        key={`${event.call_id || `${event.turn}-${event.tool_name}`}-${index}`}
        event={event}
        defaultOpen={defaultOpen}
        run={run}
        t={t}
      />
    ) : (
      <AgentReasoningStep
        key={`${event.type}-${event.turn}-${index}`}
        title={processSummary(event, run, t)}
        status={effectiveProcessStatus(event, run.status)}
        reasoning={event.reasoning}
      />
    )
  )
}

export function unrenderedAgentToolCalls(
  timeline: ReturnType<typeof processTimeline>,
  calls: AgentToolCall[]
) {
  const renderedCallIds = new Set(
    timeline
      .filter(({ event }) => event.type === "tool" && event.call_id)
      .map(({ event }) => agentCallKey(event))
  )
  return calls.filter(
    (call) =>
      [
        "pending",
        "awaiting_approval",
        "approved",
        "running",
        "uncertain",
      ].includes(call.status) && !renderedCallIds.has(agentCallKey(call))
  )
}

export function collapsedProcessStatusKey(
  runStatus: AgentRun["status"],
  hasActiveToolCall: boolean,
  isProcessOpen: boolean
): "等待工具调用确认" | "执行过程" | null {
  if (isProcessOpen) return null
  if (runStatus === "awaiting_approval") return "等待工具调用确认"
  return hasActiveToolCall ? "执行过程" : null
}

function PendingToolEvent({
  call,
  run,
  t,
}: {
  call: AgentToolCall
  run: AgentRun
  t: TFunction
}) {
  return (
    <ToolEventDetails
      event={{
        type: "tool",
        turn: call.turn,
        tool_name: call.tool_name,
        status: "running",
        summary: "agent.tool_running",
        call_id: call.call_id,
        tool_label: call.tool_name,
        tool_kind: call.tool_kind,
        server_name: call.server_name,
        input: call.arguments,
        output: null,
        duration_ms: 0,
      }}
      run={run}
      t={t}
    />
  )
}

const RunExchange = React.memo(function RunExchange({
  run,
  toolCalls,
  resolvingCallId,
  onAnswer,
  onToolCallDecision,
  onRegenerateRun,
  onRunFeedback,
  onSuggestedQuestion,
  suggestionsDisabled,
  regeneratingRunId,
  feedbackPendingRunId,
  regenerateDisabled,
  editable,
  t,
}: {
  run: AgentRun
  toolCalls: AgentToolCall[]
  resolvingCallId: string | null
  onAnswer?: AnswerQuestion
  onToolCallDecision: (
    runId: string,
    callId: string,
    decision: "approve" | "reject"
  ) => void
  onRegenerateRun?: (runId: string, goal?: string) => void
  onRunFeedback?: (runId: string, value: "positive" | "negative" | null) => void
  onSuggestedQuestion?: (question: string) => void
  suggestionsDisabled?: boolean
  regeneratingRunId?: string | null
  feedbackPendingRunId?: string | null
  regenerateDisabled?: boolean
  editable?: boolean
  t: TFunction
}) {
  const timelineSegments = splitAgentRunTimeline(run)
  const timeline = timelineSegments.at(-1) ?? []
  const completedTimelines = timelineSegments.slice(0, -1)
  const hasAnswerHandoffs = completedTimelines.length > 0
  const sourcesForTimeline = (value: ReturnType<typeof processTimeline>) =>
    hasAnswerHandoffs
      ? agentSourcesForEvents(
          run.sources,
          value.map(({ event }) => event)
        )
      : run.sources
  let completedTimelineIndex = 0
  const sessionInputs = (run.session_inputs ?? []).map((input) => {
    const inputTimeline = input.previous_answer
      ? (completedTimelines[completedTimelineIndex++] ?? [])
      : []
    return {
      input,
      timeline: inputTimeline,
      sources: sourcesForTimeline(inputTimeline),
    }
  })
  const pendingFollowUpIds = new Set(
    sessionInputs
      .filter(
        ({ input }) => input.status !== "applied" && !input.previous_answer
      )
      .map(({ input }) => input.input_id)
  )
  const terminal = isTerminalRunStatus(run.status)
  const inlineCallStates = new Map(
    (terminal ? EMPTY_TOOL_CALLS : toolCalls)
      .filter((call) =>
        [
          "pending",
          "awaiting_approval",
          "approved",
          "running",
          "uncertain",
        ].includes(call.status)
      )
      .map((call) => [agentCallKey(call), call.status] as const)
  )
  const visibleTimeline = visibleProcessTimeline(timeline, inlineCallStates)
  const inlineToolCalls = terminal
    ? EMPTY_TOOL_CALLS
    : unrenderedAgentToolCalls(
        // Approval receipts can remain stale after a follow-up starts. A tool
        // rendered in an earlier answer must not reappear in the current one.
        visibleProcessTimeline(timelineSegments.flat(), inlineCallStates),
        toolCalls
      )
  const steps = processSteps(visibleTimeline, run)
  const hasProcess = steps.length > 0 || inlineToolCalls.length > 0
  const hasUncertainToolCall = inlineToolCalls.some(
    (call) => call.status === "uncertain"
  )
  const hasActiveCompaction = visibleTimeline.some(
    ({ event }) => event.type === "compaction" && event.status === "running"
  )
  const hasActiveToolCall =
    !terminal &&
    (inlineToolCalls.length > 0 ||
      visibleTimeline.some(
        ({ event }) => event.type === "tool" && event.status === "running"
      ))
  const { isOpen: isProcessOpen, onToggle: onProcessToggle } =
    useAgentProcessDisclosure(run.status)
  const [editDraft, setEditDraft] = React.useState<string | null>(null)
  const collapsedProcessStatus = collapsedProcessStatusKey(
    run.status,
    hasActiveToolCall,
    isProcessOpen
  )
  const showWaitingNotice =
    !terminal && !hasUncertainToolCall && Boolean(run.waiting)
  const currentEvents = timeline.map(({ event }) => event)
  const answer = withAgentAnswerLinks(run.result, currentEvents, t)
  const currentSources = sourcesForTimeline(timeline)
  const answerStartedAt = run.events.findLast(
    (event) => event.summary === "agent.answer_ready"
  )?.created_at
  const inlineToolSteps = inlineToolCalls.map((call) =>
    call.status === "uncertain" ? (
      <p key={agentCallKey(call)} className="text-sm text-destructive">
        {t("工具执行结果无法确认，请先核对外部服务的结果。")}
      </p>
    ) : call.status === "awaiting_approval" ? (
      <InlineToolApproval
        key={agentCallKey(call)}
        runId={run.id}
        call={call}
        resolvingCallId={resolvingCallId}
        onDecision={(callId, decision) =>
          onToolCallDecision(run.id, callId, decision)
        }
        t={t}
      />
    ) : (
      <PendingToolEvent key={agentCallKey(call)} call={call} run={run} t={t} />
    )
  )
  return (
    <article className="flex flex-col gap-5">
      <div className="ml-auto flex max-w-[85%] min-w-0 flex-col items-end gap-1">
        <RunAttachmentCards attachments={run.attachments} t={t} />
        {editDraft === null ? (
          <div className="rounded-2xl rounded-br-md bg-foreground px-4 py-3 text-sm leading-6 [overflow-wrap:anywhere] break-words whitespace-pre-wrap text-background shadow-sm">
            {run.goal}
          </div>
        ) : (
          <form
            className="w-full max-w-[min(32rem,100%)] rounded-2xl rounded-br-md border bg-background p-2 shadow-sm"
            onSubmit={(event) => {
              event.preventDefault()
              const goal = editDraft.trim()
              if (!goal || regenerateDisabled || regeneratingRunId === run.id) {
                return
              }
              onRegenerateRun?.(run.id, goal)
              setEditDraft(null)
            }}
          >
            <textarea
              autoFocus
              aria-label={t("编辑消息")}
              className="min-h-20 w-full resize-none bg-transparent px-2 py-1 text-base leading-6 outline-none sm:text-sm"
              maxLength={4000}
              value={editDraft}
              onChange={(event) => setEditDraft(event.target.value)}
            />
            <div className="flex justify-end gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={regeneratingRunId === run.id}
                onClick={() => setEditDraft(null)}
              >
                {t("取消")}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={
                  !editDraft.trim() ||
                  regenerateDisabled ||
                  regeneratingRunId === run.id
                }
              >
                {regeneratingRunId === run.id ? (
                  <LoaderCircleIcon className="animate-spin" />
                ) : (
                  <SendIcon />
                )}
                {t("重新发送")}
              </Button>
            </div>
          </form>
        )}
        <div className="flex items-start gap-1">
          <CopyButton t={t} value={run.goal} />
          {editable && editDraft === null ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground"
              aria-label={t("编辑消息")}
              title={t("编辑消息")}
              disabled={regenerateDisabled}
              onClick={() => setEditDraft(run.goal)}
            >
              <PencilIcon />
            </Button>
          ) : null}
        </div>
      </div>
      {sessionInputs
        .filter(({ input }) => !pendingFollowUpIds.has(input.input_id))
        .map(({ input, timeline: completedTimeline, sources }) => (
          <React.Fragment key={input.input_id}>
            {input.previous_answer && (
              <div className="flex items-start gap-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background shadow-sm">
                  <BotIcon className="size-4" />
                </span>
                <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border bg-background p-4 shadow-xs">
                  {visibleProcessTimeline(completedTimeline, inlineCallStates)
                    .length > 0 ? (
                    <details className="agent-beautiful bui-process group mb-4 text-sm">
                      <summary className="bui-process-summary">
                        <ChevronDownIcon aria-hidden="true" />
                        <span className="flex-1">{t("执行过程")}</span>
                      </summary>
                      <div className="mt-2 space-y-0.5">
                        <ProcessTimelineRows
                          steps={processSteps(
                            visibleProcessTimeline(completedTimeline, inlineCallStates),
                            run,
                            true
                          )}
                          run={{ ...run, status: "succeeded" }}
                          t={t}
                        />
                      </div>
                    </details>
                  ) : null}
                  <AgentAnswer
                    events={completedTimeline.map(({ event }) => event)}
                    content={withAgentAnswerLinks(
                      input.previous_answer,
                      completedTimeline.map(({ event }) => event),
                      t
                    )}
                    sources={sources}
                    t={t}
                    className="text-sm leading-6"
                  />
                </div>
              </div>
            )}
            <div className="flex flex-col items-end gap-1.5">
              <span className="text-xs text-muted-foreground">
                {t("后续任务")}
              </span>
              <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-foreground px-4 py-2.5 text-sm break-words whitespace-pre-wrap text-background">
                {input.content}
              </div>
              <CopyButton t={t} value={input.content} />
            </div>
          </React.Fragment>
        ))}
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background shadow-sm">
          <BotIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="rounded-2xl rounded-tl-md border bg-background p-4 shadow-xs">
            {hasProcess ? (
              <details
                className="agent-beautiful bui-process group mb-4 text-sm"
                open={isProcessOpen}
                onToggle={onProcessToggle}
              >
                <summary className="bui-process-summary">
                  <ChevronDownIcon aria-hidden="true" />
                  <span className="flex-1">{t("执行过程")}</span>
                </summary>
                <div className="mt-2 space-y-0.5">
                  <ProcessTimelineRows
                    steps={steps}
                    run={run}
                    t={t}
                  />
                  {isProcessOpen ? inlineToolSteps : null}
                </div>
              </details>
            ) : null}
            {!isProcessOpen && inlineToolSteps.length > 0 ? (
              <div className="mb-3 space-y-1.5">{inlineToolSteps}</div>
            ) : null}

            {showWaitingNotice ? (
              <RunWaitingNotice waiting={run.waiting} />
            ) : null}
            <AgentQuestions run={run} onAnswer={onAnswer} t={t} inConsole />
            {run.status === "failed" ? (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {run.last_error
                  ? getErrorMessage(new Error(run.last_error), t)
                  : t("Agent 未返回结果")}
              </p>
            ) : null}
            {run.result ? (
              <AgentAnswer
                content={answer}
                events={currentEvents}
                sources={currentSources}
                t={t}
                className="text-sm leading-6"
              />
            ) : run.status === "failed" ||
              run.status === "succeeded" ||
              run.status === "awaiting_input" ||
              hasUncertainToolCall ||
              showWaitingNotice ? null : hasActiveCompaction &&
              run.status === "running" ? (
              isProcessOpen ? null : (
                <p className="text-sm text-muted-foreground">
                  {t("正在压缩历史对话")}
                </p>
              )
            ) : (run.status === "awaiting_approval" || hasActiveToolCall) &&
              isProcessOpen ? null : collapsedProcessStatus ? (
              <p className="text-sm text-muted-foreground">
                {t(collapsedProcessStatus)}
              </p>
            ) : run.status === "queued" ? (
              <p className="text-sm text-muted-foreground">{t("等待执行")}</p>
            ) : run.status === "cancelled" ? (
              <p className="text-sm text-muted-foreground">{t("运行已取消")}</p>
            ) : (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span className="flex gap-1" aria-label={t("正在生成回答")}>
                  <span className="size-1.5 animate-pulse rounded-full bg-current" />
                  <span className="size-1.5 animate-pulse rounded-full bg-current [animation-delay:150ms]" />
                  <span className="size-1.5 animate-pulse rounded-full bg-current [animation-delay:300ms]" />
                </span>
                {t("正在生成回答")}
              </div>
            )}
          </div>
          {answerStartedAt || (run.status === "succeeded" && answer) ? (
            <div className="flex items-start justify-between gap-2">
              <MessageTimestamp value={answerStartedAt} />
              {run.status === "succeeded" && answer ? (
                <RunActionBar
                  result={stripAgentSourceLinks(answer)}
                  feedback={run.feedback}
                  regenerateDisabled={regenerateDisabled}
                  regenerating={regeneratingRunId === run.id}
                  feedbackPending={feedbackPendingRunId === run.id}
                  onRegenerate={() => onRegenerateRun?.(run.id)}
                  onFeedback={(value) => onRunFeedback?.(run.id, value)}
                  t={t}
                />
              ) : null}
            </div>
          ) : null}
          {run.status === "succeeded" && run.result ? (
            <AgentSuggestedQuestions
              questions={run.suggested_questions}
              onSelect={onSuggestedQuestion}
              disabled={suggestionsDisabled}
              t={t}
            />
          ) : null}
        </div>
      </div>
      {sessionInputs
        .filter(({ input }) => pendingFollowUpIds.has(input.input_id))
        .map(({ input }) => (
          <div key={input.input_id} className="flex flex-col items-end gap-1.5">
            <span className="text-xs text-muted-foreground">
              {t("后续任务")}
            </span>
            <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-foreground px-4 py-2.5 text-sm break-words whitespace-pre-wrap text-background">
              {input.content}
            </div>
            <CopyButton t={t} value={input.content} />
          </div>
        ))}
    </article>
  )
})

const AgentWorkspaceComposer = React.memo(function AgentWorkspaceComposer({
  controlledQuestion,
  onControlledQuestionChange,
  composerApiRef,
  files,
  setFiles,
  isReadingFiles,
  onDrop,
  approvalMode,
  onApprovalModeChange,
  answering,
  authorizing,
  isAsking,
  isDirty,
  isRunsLoading,
  agentStatus,
  followOutput,
  onAsk,
  onCancelAsk,
  t,
}: {
  controlledQuestion?: string
  onControlledQuestionChange?: React.Dispatch<React.SetStateAction<string>>
  composerApiRef?: React.RefObject<AgentWorkspaceComposerApi | null>
  files: File[]
  setFiles: React.Dispatch<React.SetStateAction<File[]>>
  isReadingFiles: boolean
  onDrop: React.DragEventHandler<HTMLFormElement>
  approvalMode: AgentApprovalMode
  onApprovalModeChange: (value: AgentApprovalMode) => void
  answering: boolean
  authorizing: boolean
  isAsking: boolean
  isDirty: boolean
  isRunsLoading: boolean
  agentStatus: Agent["status"]
  followOutput: () => void
  onAsk: (event: React.FormEvent<HTMLFormElement>, draftText?: string) => void
  onCancelAsk: () => void | Promise<void>
  t: TFunction
}) {
  const [localQuestion, setLocalQuestion] = React.useState("")
  const isControlled =
    controlledQuestion !== undefined && onControlledQuestionChange !== undefined
  const value = isControlled ? controlledQuestion : localQuestion

  React.useImperativeHandle(
    composerApiRef,
    () => ({
      setDraft(nextValue: string) {
        if (onControlledQuestionChange) {
          onControlledQuestionChange(nextValue)
        } else {
          setLocalQuestion(nextValue)
        }
      },
      clearMatchingDraft(expected: string) {
        const updater = (current: string) =>
          current.trim() === expected ? "" : current
        if (onControlledQuestionChange) {
          onControlledQuestionChange(updater)
        } else {
          setLocalQuestion(updater)
        }
      },
    }),
    [onControlledQuestionChange]
  )

  return (
    <AgentPromptBar
      aria-busy={isReadingFiles}
      onSubmit={(event) => {
        if (isReadingFiles || authorizing) {
          event.preventDefault()
          return
        }
        followOutput()
        const draft = value
        if (
          !isControlled &&
          !isAsking &&
          draft.trim() &&
          !isDirty &&
          !isRunsLoading &&
          agentStatus === "active"
        ) {
          setLocalQuestion("")
        }
        onAsk(event, draft)
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault()
        }
      }}
      onDrop={onDrop}
    >
      <AgentPromptInput
        value={value}
        onChange={(event) => {
          const nextValue = event.target.value
          if (onControlledQuestionChange) {
            onControlledQuestionChange(nextValue)
          } else {
            setLocalQuestion(nextValue)
          }
        }}
        onPaste={(event) => {
          if (isAsking) return
          const pasted = transferredFiles(event.clipboardData)
          if (!pasted.length) return
          event.preventDefault()
          setFiles((current) => appendAttachmentFiles(current, pasted))
        }}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
        placeholder={
          authorizing
            ? t("请在上方确认是否使用集成")
            : isDirty
              ? t("请先保存配置后再调试")
              : answering
                ? t("输入你的回答")
                : t("向 Agent 提问...")
        }
        aria-label={t(
          authorizing ? "请在上方确认是否使用集成" : answering ? "输入你的回答" : "向 Agent 提问"
        )}
        enterKeyHint="send"
        autoComplete="off"
        disabled={authorizing || isDirty || isRunsLoading || agentStatus !== "active"}
        maxLength={4000}
        rows={1}
      />
      {files.length > 0 ? (
        <div className="bui-prompt-files">
          <AgentAttachmentList
            files={files}
            onRemove={(indexToRemove) =>
              setFiles((current) =>
                current.filter((_, index) => index !== indexToRemove)
              )
            }
            t={t}
          />
        </div>
      ) : null}
      <div className="bui-prompt-toolbar justify-between">
        <div className="bui-prompt-attach">
          <AgentFilePicker
            disabled={
              isDirty ||
              isAsking ||
              isRunsLoading ||
              isReadingFiles ||
              agentStatus !== "active"
            }
            onFiles={(selected) =>
              setFiles((current) => appendAttachmentFiles(current, selected))
            }
            t={t}
          />
        </div>
        <div className="bui-prompt-actions">
          <AgentApprovalModeMenu
            value={approvalMode}
            onChange={onApprovalModeChange}
            disabled={
              isDirty || isAsking || isRunsLoading || agentStatus !== "active"
            }
            t={t}
          />
          <AgentChatSubmitButton
            answering={answering}
            isRunning={isAsking}
            hasInput={!authorizing && Boolean(value.trim())}
            sendDisabled={
              !isAsking &&
              (isDirty ||
                isRunsLoading ||
                isReadingFiles ||
                agentStatus !== "active")
            }
            onStop={onCancelAsk}
            t={t}
          />
        </div>
      </div>
    </AgentPromptBar>
  )
})

/**
 * Renders the Agent detail workspace with configuration, preview, navigation, and management views.
 *
 * @returns The Agent detail workspace interface.
 */
export function AgentDetailWorkspace({
  agent,
  form,
  setForm,
  models,
  knowledgeBases,
  skills = [],
  tools,
  toolsError,
  onRetryTools,
  runs,
  toolCallsByRun,
  resolvingCallId,
  question,
  setQuestion,
  composerApiRef,
  approvalMode,
  onApprovalModeChange,
  files,
  setFiles,
  pendingQuestion,
  isDirty,
  isSaving,
  isPublishing,
  isAsking,
  isRunsLoading,
  activeView,
  token,
  workspaceId,
  canManagePublishing,
  onBack,
  onDelete,
  onSave,
  onPublish,
  onViewChange,
  onAsk,
  onAskSuggestedQuestion,
  onCancelAsk,
  onNewConversation,
  onAnswer,
  onToolCallDecision,
  onRegenerateRun,
  onRunFeedback,
  regeneratingRunId,
  feedbackPendingRunId,
  notify,
  t,
}: AgentDetailWorkspaceProps) {
  const [activePanel, setActivePanel] = React.useState<"config" | "preview">(
    "config"
  )
  const [isConfigVisible, setIsConfigVisible] = React.useState(true)
  const artifactPreview = useAgentArtifactPreview(
    `${workspaceId}:${agent.id}:${activeView}:${runs[0]?.conversation_id ?? ""}`
  )
  const hasArtifactPreview = !!artifactPreview.selection
  const { scrollRef: previewScrollRef, followOutput } = useAutoFollowScroll({
    content: runs,
    resetKey: `${workspaceId}:${agent.id}:${activeView}:${runs[0]?.conversation_id ?? ""}`,
    pageFallback: true,
  })
  const tabStripRef = React.useRef<HTMLElement>(null)
  const activeTabRef = React.useRef<HTMLButtonElement | null>(null)
  const fileDrop = useAgentFileDrop(
    `${workspaceId}:${agent.id}:${activeView}:${runs[0]?.conversation_id ?? ""}`,
    isDirty || isAsking || isRunsLoading || agent.status !== "active",
    (dropped) => setFiles((current) => appendAttachmentFiles(current, dropped)),
    () => notify("error", t("文件夹读取失败，请重试"))
  )

  const selectedModel = models.find((model) => model.id === form.modelId)
  const visibleRuns = [...runs].reverse()
  const navigationItems = [
    { view: "overview" as const, label: t("概览"), icon: LayoutDashboardIcon },
    { view: "settings" as const, label: t("设置"), icon: SettingsIcon },
    { view: "logs" as const, label: t("对话日志"), icon: ScrollTextIcon },
    {
      view: "monitoring" as const,
      label: t("监控统计"),
      icon: ChartNoAxesColumnIcon,
    },
    { view: "users" as const, label: t("对话用户"), icon: UsersIcon },
  ].filter(
    (item) => agent.can_edit || ["overview", "settings"].includes(item.view)
  )
  const visibleActiveView =
    !agent.can_edit && ["logs", "monitoring", "users"].includes(activeView)
      ? "overview"
      : activeView
  const currentViewLabel =
    navigationItems.find((item) => item.view === visibleActiveView)?.label ??
    t("概览")
  const publicationAction = agentPublicationAction(agent)
  const renderNavItems = (
    itemClassName: string,
    activeRef?: React.RefObject<HTMLButtonElement | null>
  ) =>
    navigationItems.map(({ view, label, icon: Icon }) => {
      const isActive = visibleActiveView === view
      return (
        <Button
          key={view}
          ref={activeRef && isActive ? activeRef : undefined}
          type="button"
          variant={isActive ? "secondary" : "ghost"}
          className={itemClassName}
          aria-current={isActive ? "page" : undefined}
          onClick={() => onViewChange(view)}
        >
          {/* Phones drop the icon so all five labels fit without sideways scrolling. */}
          <Icon data-icon="inline-start" className="hidden sm:block" />
          <span className="whitespace-nowrap">{label}</span>
        </Button>
      )
    })

  // Keep the active tab visible inside the horizontally scrolling phone strip.
  React.useEffect(() => {
    const strip = tabStripRef.current
    const tab = activeTabRef.current
    if (!strip || !tab) return
    const stripBox = strip.getBoundingClientRect()
    const tabBox = tab.getBoundingClientRect()
    if (tabBox.left < stripBox.left || tabBox.right > stripBox.right) {
      tab.scrollIntoView({ block: "nearest", inline: "center" })
    }
  }, [visibleActiveView])

  return (
    <AgentArtifactPreviewContext
      value={{
        ...artifactPreview,
        open: (artifact, opener) => {
          setActivePanel("preview")
          artifactPreview.open(artifact, opener)
        },
      }}
    >
      <div className="-mx-4 -mt-6 flex min-h-[calc(100dvh-3.5rem-6rem)] flex-col overflow-hidden bg-background sm:-mx-6 sm:-mb-6 sm:min-h-[calc(100svh-3.5rem)] lg:-mx-8 lg:h-[calc(100svh-3.5rem)] lg:min-h-0">
        <header className="z-10 flex min-h-16 shrink-0 flex-wrap items-center gap-3 border-b bg-background/95 px-4 py-3 backdrop-blur sm:px-6">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("返回 Agent 列表")}
            title={t("返回 Agent 列表")}
            onClick={onBack}
          >
            <ArrowLeftIcon />
          </Button>
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-foreground text-background shadow-sm">
            <BotIcon className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="max-w-52 truncate text-base font-semibold sm:max-w-none">
                {form.name || agent.name}
              </h1>
              <Badge
                variant="outline"
                className={
                  agent.status === "active"
                    ? "border-emerald-600/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                    : "text-muted-foreground"
                }
              >
                <span
                  className={`mr-1.5 size-1.5 rounded-full ${agent.status === "active" ? "bg-emerald-500" : "bg-muted-foreground"}`}
                />
                {t(agent.status === "active" ? "已启用" : "已停用")}
              </Badge>
              {agent.published ? (
                <Badge
                  variant="outline"
                  className="border-blue-600/20 bg-blue-500/10 text-blue-700 dark:text-blue-400"
                >
                  <span className="mr-1.5 size-1.5 rounded-full bg-blue-500" />
                  {t("已发布")}
                </Badge>
              ) : null}
              {isDirty ? (
                <Badge variant="secondary">{t("未保存")}</Badge>
              ) : null}
            </div>
            <p className="mt-0.5 hidden items-center gap-1.5 truncate text-xs text-muted-foreground sm:flex">
              {selectedModel ? (
                <ModelIcon
                  model={selectedModel.model_name}
                  size={13}
                  type="color"
                  className="shrink-0"
                />
              ) : null}
              <span className="truncate">
                {selectedModel?.name ?? t("未连接")} · {currentViewLabel}
              </span>
            </p>
          </div>

          {visibleActiveView === "settings" ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("新建对话")}
                title={t("新建对话")}
                onClick={() => {
                  artifactPreview.close()
                  fileDrop.cancel()
                  onNewConversation()
                }}
              >
                <MessageSquarePlusIcon />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="hidden lg:inline-flex"
                aria-label={t(
                  isConfigVisible && !hasArtifactPreview ? "预览" : "设置"
                )}
                title={t(
                  isConfigVisible && !hasArtifactPreview ? "预览" : "设置"
                )}
                onClick={() => {
                  if (hasArtifactPreview) {
                    artifactPreview.close()
                    setIsConfigVisible(true)
                  } else {
                    setIsConfigVisible((current) => !current)
                  }
                }}
              >
                {isConfigVisible && !hasArtifactPreview ? (
                  <PanelLeftCloseIcon />
                ) : (
                  <PanelLeftOpenIcon />
                )}
              </Button>
            </>
          ) : null}
          {agent.can_edit ? (
            <>
              {canManagePublishing ? (
                <DisabledButtonHint
                  reason={
                    isPublishing
                      ? t(
                          publicationAction === "unpublish"
                            ? "取消发布中"
                            : "发布中"
                        )
                      : isSaving
                        ? t("保存中")
                        : isDirty
                          ? t("请先保存更改后再发布。")
                          : undefined
                  }
                >
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={t(
                      isPublishing
                        ? publicationAction === "unpublish"
                          ? "取消发布中"
                          : "发布中"
                        : publicationAction === "unpublish"
                          ? "取消发布"
                          : publicationAction === "republish"
                            ? "重新发布"
                            : "发布"
                    )}
                    aria-busy={isPublishing}
                    disabled={isSaving || isPublishing || isDirty}
                    onClick={onPublish}
                  >
                    {isPublishing ? (
                      <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
                    ) : publicationAction === "unpublish" ? (
                      <Undo2Icon />
                    ) : (
                      <RocketIcon />
                    )}
                    <span className="hidden sm:inline">
                      {t(
                        isPublishing
                          ? publicationAction === "unpublish"
                            ? "取消发布中"
                            : "发布中"
                          : publicationAction === "unpublish"
                            ? "取消发布"
                            : publicationAction === "republish"
                              ? "重新发布"
                              : "发布"
                      )}
                    </span>
                  </Button>
                </DisabledButtonHint>
              ) : null}
              {visibleActiveView === "settings" ? (
                <DisabledButtonHint
                  reason={
                    isSaving
                      ? t("保存中")
                      : !isDirty
                        ? t("没有需要保存的更改")
                        : !form.name.trim() || !form.modelId
                          ? t("请填写名称并选择模型后保存")
                          : undefined
                  }
                >
                  <Button
                    type="submit"
                    form="agent-settings-form"
                    aria-label={t(isSaving ? "保存中" : "保存")}
                    aria-busy={isSaving}
                    disabled={
                      isSaving || !isDirty || !form.name.trim() || !form.modelId
                    }
                  >
                    {isSaving ? (
                      <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
                    ) : (
                      <SaveIcon />
                    )}
                    <span className="hidden sm:inline">
                      {t(isSaving ? "保存中" : "保存")}
                    </span>
                  </Button>
                </DisabledButtonHint>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                aria-label={t("删除 Agent")}
                title={t("删除 Agent")}
                onClick={onDelete}
              >
                <Trash2Icon />
              </Button>
            </>
          ) : null}
        </header>

        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-52 shrink-0 border-r bg-muted/20 p-3 lg:block">
            <nav className="space-y-1" aria-label={t("Agent 详情导航")}>
              {renderNavItems("w-full justify-start")}
            </nav>
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <nav
              ref={tabStripRef}
              className="flex shrink-0 [scrollbar-width:none] gap-1 overflow-x-auto border-b bg-background p-2 lg:hidden [&::-webkit-scrollbar]:hidden"
              aria-label={t("Agent 详情导航")}
            >
              {renderNavItems(
                "shrink-0 max-sm:min-h-10 max-sm:px-2.5",
                activeTabRef
              )}
            </nav>

            {visibleActiveView === "settings" ? (
              <>
                <nav className="grid shrink-0 grid-cols-2 border-b bg-background p-1 lg:hidden">
                  <Button
                    type="button"
                    variant={activePanel === "config" ? "secondary" : "ghost"}
                    onClick={() => {
                      artifactPreview.close()
                      setActivePanel("config")
                    }}
                  >
                    <DatabaseIcon />
                    {t("基本信息")}
                  </Button>
                  <Button
                    type="button"
                    variant={activePanel === "preview" ? "secondary" : "ghost"}
                    onClick={() => {
                      artifactPreview.close()
                      followOutput()
                      setActivePanel("preview")
                    }}
                  >
                    <MessageSquareIcon />
                    {t("调试预览")}
                  </Button>
                </nav>

                <div
                  className={`flex min-h-0 min-w-0 flex-1 bg-muted/20 ${hasArtifactPreview ? "max-md:h-[70dvh] max-md:flex-none" : ""}`}
                >
                  <section
                    className={`${hasArtifactPreview ? "hidden" : `${activePanel === "config" ? "flex" : "hidden"} lg:flex ${isConfigVisible ? "lg:w-[46%] lg:max-w-[680px]" : "lg:hidden"}`} min-h-0 w-full flex-col border-r bg-muted/30`}
                  >
                    <div className="flex items-center justify-between border-b bg-background/70 px-5 py-3">
                      <div>
                        <h2 className="text-sm font-semibold">
                          {t("基本信息")}
                        </h2>
                        <p className="text-xs text-muted-foreground">
                          {t("配置 Agent 使用的模型、知识库和工具。")}
                        </p>
                      </div>
                      <div className="hidden items-center gap-3 text-xs text-muted-foreground sm:flex">
                        <span className="flex items-center gap-1.5">
                          <KnowledgeIcon className="size-3.5" />
                          {form.knowledgeBaseIds.length}
                        </span>
                        <span className="flex items-center gap-1.5">
                          <WrenchIcon className="size-3.5" />
                          {
                            toolBindingGroups(
                              form.tools.filter((reference) => {
                                const tool = tools.find(
                                  (item) => item.id === reference.tool_id
                                )
                                return (
                                  !tool || isRegularTool(tool.function_name)
                                )
                              }),
                              tools,
                              t
                            ).length
                          }
                        </span>
                      </div>
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
                      {toolsError ? (
                        <div role="alert" className="mb-3 text-sm text-destructive">
                          {t("工具加载失败")} · {toolsError}
                          <Button type="button" variant="link" onClick={onRetryTools}>
                            {t("重试")}
                          </Button>
                        </div>
                      ) : null}
                      <form id="agent-settings-form" onSubmit={onSave}>
                        <AgentConfigFields
                          form={form}
                          setForm={setForm}
                          models={models}
                          knowledgeBases={knowledgeBases}
                          skills={skills}
                          tools={tools}
                          token={token}
                          workspaceId={workspaceId}
                          hasLegacyToolBindings={
                            agent.tools === undefined &&
                            Boolean(agent.mcp_tools?.length)
                          }
                          readOnly={!agent.can_edit}
                          t={t}
                        />
                      </form>
                    </div>
                  </section>

                  <section
                    className={`${hasArtifactPreview ? "hidden md:flex md:flex-[2]" : `${activePanel === "preview" ? "flex" : "hidden"} lg:flex`} min-h-[680px] min-w-0 flex-1 flex-col bg-background lg:min-h-0`}
                  >
                    <div className="flex items-center justify-between border-b px-5 py-3">
                      <div>
                        <h2 className="text-sm font-semibold">
                          {t("调试预览")}
                        </h2>
                        <p className="text-xs text-muted-foreground">
                          {t("保存配置后，在这里直接提问。")}
                        </p>
                      </div>
                      <Badge
                        variant="outline"
                        className="font-normal text-muted-foreground"
                      >
                        <span className="mr-1.5 size-1.5 rounded-full bg-emerald-500" />
                        {t("预览")}
                      </Badge>
                    </div>

                    <div
                      ref={previewScrollRef}
                      data-conversation-scroll
                      className="relative min-h-0 flex-1 overflow-y-auto bg-muted/20"
                    >
                      <div
                        className={`mx-auto flex min-h-full w-full max-w-3xl flex-col px-3 py-4 ${hasArtifactPreview ? "sm:px-4" : "sm:px-8 sm:py-8"}`}
                      >
                        {isRunsLoading ? (
                          <div className="flex min-h-72 flex-1 items-center justify-center text-muted-foreground">
                            <LoaderCircleIcon className="mr-2 size-4 animate-spin" />
                            {t("正在加载")}
                          </div>
                        ) : visibleRuns.length === 0 && !pendingQuestion ? (
                          <div className="flex min-h-72 flex-1 flex-col items-center justify-center text-center">
                            <span className="relative flex size-16 items-center justify-center rounded-2xl bg-foreground text-background shadow-lg">
                              <BotIcon className="size-7" />
                              <span className="absolute -right-1 -bottom-1 size-4 rounded-full border-2 border-muted bg-emerald-500" />
                            </span>
                            <p className="mt-5 text-base font-semibold">
                              {t("开始和 Agent 对话")}
                            </p>
                            <p className="mt-2 max-w-md text-sm leading-6 text-muted-foreground">
                              {t(
                                "直接提问，Agent 会按需使用已配置的知识库和工具。"
                              )}
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-8">
                            {visibleRuns.map((run, index) => (
                              <ConversationTurnWindow
                                key={run.id}
                                enabled={
                                  visibleRuns.length > 40 &&
                                  index < visibleRuns.length - 2 &&
                                  run.status === "succeeded"
                                }
                              >
                                <RunExchange
                                  run={run}
                                  toolCalls={
                                    toolCallsByRun[run.id] ?? EMPTY_TOOL_CALLS
                                  }
                                  resolvingCallId={resolvingCallId}
                                  onAnswer={onAnswer}
                                  onToolCallDecision={onToolCallDecision}
                                  onRegenerateRun={onRegenerateRun}
                                  onRunFeedback={onRunFeedback}
                                  onSuggestedQuestion={
                                    index === visibleRuns.length - 1
                                      ? onAskSuggestedQuestion
                                      : undefined
                                  }
                                  suggestionsDisabled={
                                    isAsking ||
                                    isRunsLoading ||
                                    isDirty ||
                                    Boolean(regeneratingRunId) ||
                                    fileDrop.isReadingFiles ||
                                    agent.status !== "active"
                                  }
                                  regenerateDisabled={isAsking || isRunsLoading}
                                  editable={
                                    index === visibleRuns.length - 1 &&
                                    run.status === "succeeded"
                                  }
                                  regeneratingRunId={regeneratingRunId}
                                  feedbackPendingRunId={feedbackPendingRunId}
                                  t={t}
                                />
                                {index === visibleRuns.length - 1 ? (
                                  <InterestSuggestionPrompt
                                    key={run.id}
                                    workspaceId={workspaceId}
                                    token={token}
                                    runId={run.id}
                                    runStatus={run.status}
                                  />
                                ) : null}
                              </ConversationTurnWindow>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0 bg-background p-2 sm:p-4">
                      <AgentWorkspaceComposer
                        controlledQuestion={question}
                        onControlledQuestionChange={setQuestion}
                        composerApiRef={composerApiRef}
                        files={files}
                        setFiles={setFiles}
                        isReadingFiles={fileDrop.isReadingFiles}
                        onDrop={fileDrop.onDrop}
                        approvalMode={approvalMode}
                        onApprovalModeChange={onApprovalModeChange}
                        authorizing={runs.some(
                          (run) => !!awaitingQuestion(run)?.integration
                        )}
                        answering={runs.some(
                          (run) => run.status === "awaiting_input"
                        )}
                        isAsking={isAsking}
                        isDirty={isDirty}
                        isRunsLoading={isRunsLoading}
                        agentStatus={agent.status}
                        followOutput={followOutput}
                        onAsk={onAsk}
                        onCancelAsk={onCancelAsk}
                        t={t}
                      />
                    </div>
                  </section>
                  <AgentArtifactPreviewPanel />
                </div>
              </>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto bg-muted/20">
                {visibleActiveView === "overview" ? (
                  <AgentOverviewPanel
                    key={`${agent.id}:overview`}
                    agent={agent}
                    token={token}
                    workspaceId={workspaceId}
                    canViewCredentials={agent.can_edit}
                    canManageCredentials={canManagePublishing && agent.can_edit}
                    t={t}
                    notify={notify}
                  />
                ) : visibleActiveView === "logs" ? (
                  <AgentLogsPanel
                    key={`${agent.id}:logs`}
                    agent={agent}
                    token={token}
                    workspaceId={workspaceId}
                    t={t}
                    notify={notify}
                  />
                ) : visibleActiveView === "monitoring" ? (
                  <AgentMonitoringPanel
                    key={`${agent.id}:monitoring`}
                    agent={agent}
                    token={token}
                    workspaceId={workspaceId}
                    t={t}
                    notify={notify}
                  />
                ) : (
                  <AgentConversationUsersPanel
                    key={`${agent.id}:users`}
                    agent={agent}
                    token={token}
                    workspaceId={workspaceId}
                    t={t}
                    notify={notify}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </AgentArtifactPreviewContext>
  )
}
