"use client"
import {
  AgentQuestions,
  AnsweredQuestionStep,
  useAgentQuestions,
  type AnswerQuestion,
} from "./agent-questions"

import * as React from "react"
import {
  mergeRunWaiting,
  resumeRunFromEvent,
  runWaitingLabel,
} from "@/lib/run-waiting"
import { createUuid } from "@/lib/uuid"
import { useAutoFollowScroll } from "@/lib/use-auto-follow-scroll"
import { PublicChatHistory as ConversationHistory } from "@/components/agents/public-chat-history"
import {
  EditChatProjectDialog,
  CreateChatProjectDialog,
  usePublicChatProjects,
} from "@/components/agents/public-chat-projects"
import {
  createProjectConversation,
  dissolveChatProject,
  moveChatConversation,
  publicChatUrl,
  updateChatProject,
  type ChatProject,
} from "@/lib/api/public-chat-projects"
import {
  hasOlderQuestions,
  mergeAgentQuestion,
  questionSteps,
} from "@/lib/agent-questions"
import { isStaleRunSnapshot, isTerminalRunStatus } from "@/lib/run-state"
import {
  applyToolDecision,
  mergeToolCallApprovals,
} from "@/lib/agent-tool-approval"
import {
  agentCallKey,
  includesAgentProcessDelta,
  mergeAgentProcessEvent,
  mergeAgentProcessSnapshot,
} from "@/lib/agent-process-stream"
import { useRouter } from "next/navigation"
import {
  BotIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleAlertIcon,
  CircleXIcon,
  LoaderCircleIcon,
  MenuIcon,
  PencilIcon,
  SendIcon,
  UserIcon,
} from "lucide-react"

import {
  feedbackConfirmationLabel,
  RunActionBar,
} from "@/components/app/run-action-bar"
import { AgentApprovalModeMenu } from "@/components/agents/agent-approval-mode-menu"
import { AgentChatSubmitButton } from "@/components/agents/agent-chat-submit-button"
import {
  AgentPromptBar,
  AgentPromptInput,
} from "@/components/agents/agent-prompt-bar"
import { AgentContextCard } from "@/components/agents/agent-context-card"
import {
  AgentToolCallRow,
  renderProcessSteps,
} from "@/components/agents/agent-tool-call-row"
import { InlineToolApproval } from "@/components/agents/inline-tool-approval"
import { AgentSuggestedQuestions } from "@/components/agents/agent-suggested-questions"
import { InterestSuggestionPrompt } from "@/components/agents/interest-suggestion-prompt"
import { AgentFilePicker } from "@/components/agents/agent-file-picker"
import {
  AgentReasoningStep,
  useAgentProcessDisclosure,
} from "@/components/agents/agent-reasoning-step"
import { useAgentFileDrop } from "@/components/agents/use-agent-file-drop"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { BuiltinToolIcon } from "@/components/tools/builtin-tool-icon"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import {
  appendAttachmentFiles,
  AgentAttachmentList,
  RunAttachmentCards,
  runAttachmentFromFile,
  transferredFiles,
} from "@/components/agents/agent-attachment-list"
import { MessageTimestamp } from "@/components/agents/message-timestamp"
import {
  AgentAnswer,
  agentSourcesForEvents,
  stripAgentSourceLinks,
} from "@/components/agents/agent-source-references"
import { ToolInputPreview } from "@/components/agents/tool-input-preview"
import {
  AgentArtifactPreviewContext,
  useAgentArtifactPreview,
} from "@/components/agents/artifacts/agent-artifact-preview-context"
import { AgentArtifactPreviewPanel } from "@/components/agents/artifacts/agent-artifact-previews"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import type { TFunction } from "@/i18n"
import { compareLiveStreamIds } from "@/lib/api/agents"
import {
  mergeAgentSessionInputReceipt,
  sessionInputsAfterAnswerHandoff,
  splitAgentSessionEvents,
} from "@/lib/agent-session-handoff"
import type { AgentApprovalMode, AgentToolCall } from "@/lib/api/agents"
import {
  cancelPublicAgentRun,
  initializePublicAgent,
  deletePublicAgentConversation,
  listPublicAgentConversations,
  listPublicAgentRuns,
  listPublicAgentRunToolCalls,
  observePublicAgentRun,
  regeneratePublicAgentRun,
  resolvePublicAgentRunToolCall,
  answerPublicAgentQuestion,
  sendPublicAgentSessionInput,
  setPublicAgentRunFeedback,
  streamPublicAgentRun,
  uploadPublicAgentFiles,
  type ExternalAgentProgressEvent,
  type ExternalAgentRun,
  type PublicAgentConversation,
  type PublicAgentProfile,
  type PublicAgentRunStreamEvent,
} from "@/lib/api/public-agents"
import { getErrorMessage } from "@/lib/errors"
import {
  downloadConversationMarkdown,
  type ConversationExportMessage,
} from "@/lib/conversation-export"
import { latestRunVersions } from "@/lib/run-versions"
import { createStreamEventBatcher } from "@/lib/stream-batcher"
import { useVisualViewportShellStyle } from "@/lib/visual-viewport"
import {
  toolActivityName,
  toolOutputText,
  withAgentAnswerLinks,
  executionWaitSummary,
  commandFailure,
} from "@/lib/tool-display"

type PublicAgentChatProps = {
  agentId: string
  initialConversationId?: string | null
  initialProjectId?: string | null
  initialProfile?: PublicAgentProfile | null
}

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

/**
 * Renders a knowledge retrieval or tool execution event with its status and optional expandable details.
 *
 * @param event - The progress event to display.
 * @param title - The event title.
 * @param detail - Optional secondary event detail.
 * @param statusIcon - The status indicator to display.
 */
function PublicToolEventRow({
  event,
  title,
  detail,
  statusIcon,
  defaultOpen,
}: {
  event: ExternalAgentProgressEvent
  title: string
  detail: string | null
  statusIcon: React.ReactNode
  defaultOpen?: boolean
}) {
  const { t } = useLanguage()
  const isPreparing = event.stage === "preparing"
  return (
    <AgentToolCallRow
      title={title}
      functionName={event.tool_name}
      sourceName={event.server_name}
      input={event.input}
      detail={detail}
      statusIcon={statusIcon}
      defaultOpen={defaultOpen}
      expandable={hasPublicToolDetails(event)}
      icon={
        <BuiltinToolIcon
          functionName={event.tool_name}
          toolKind={event.type === "knowledge" ? "knowledge" : event.tool_kind}
          provider={event.input?.provider}
          className="size-3.5"
        />
      }
    >
      {() => (
        <>
          {Object.keys(event.input ?? {}).length > 0 ? (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">
                {t("调用输入")}
                {event.input_truncated ? (
                  <span className="ml-1">({t("内容过长已截断")})</span>
                ) : null}
              </p>
              <ToolInputPreview
                input={event.input ?? {}}
                streaming={isPreparing}
              />
            </div>
          ) : null}
          {event.type === "knowledge" ? (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">
                {t("调用结果")}
              </p>
              {event.hits.length > 0 ? (
                <div className="bui-context-grid">
                  {event.hits.map((hit, index) => (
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
          ) : event.output !== null && event.output !== undefined ? (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">
                {t("调用结果")}
              </p>
              <pre className="rounded-md bg-background p-3 font-mono leading-5 [overflow-wrap:anywhere] whitespace-pre-wrap">
                {toolOutputText(event, t)}
              </pre>
            </div>
          ) : null}
        </>
      )}
    </AgentToolCallRow>
  )
}

export function unrenderedPublicToolCalls(
  progress: ExternalAgentProgressEvent[],
  calls: AgentToolCall[]
) {
  return calls.filter((call) => {
    if (
      ![
        "pending",
        "awaiting_approval",
        "approved",
        "running",
        "uncertain",
      ].includes(call.status)
    ) {
      return false
    }
    if (["awaiting_approval", "uncertain"].includes(call.status)) return true
    return !progress.some(
      (event) =>
        event.type === "tool" &&
        !(call.status === "approved" && event.stage === "preparing") &&
        event.turn === call.turn &&
        event.tool_name === call.tool_name &&
        event.server_name === call.server_name
    )
  })
}

export function visiblePublicToolProgress(
  progress: ExternalAgentProgressEvent[],
  calls: AgentToolCall[]
) {
  return progress.filter(
    (event) =>
      !(
        event.type === "tool" &&
        event.status === "running" &&
        calls.some(
          (call) =>
            (call.status === "uncertain" ||
              (event.stage === "preparing" &&
                [
                  "pending",
                  "awaiting_approval",
                  "approved",
                  "running",
                ].includes(call.status))) &&
            event.turn === call.turn &&
            event.tool_name === call.tool_name &&
            event.server_name === call.server_name
        )
      )
  )
}

function PublicPendingToolCall({
  call,
  t,
}: {
  call: AgentToolCall
  t: TFunction
}) {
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
    <PublicToolEventRow
      event={event}
      title={title}
      detail={
        call.status === "approved" || call.status === "pending"
          ? t("等待执行")
          : t("运行中")
      }
      statusIcon={
        <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
      }
    />
  )
}

export function splitPublicRunProgress(run: ExternalAgentRun) {
  return splitAgentSessionEvents(
    run.progress,
    run.session_inputs,
    (event) => event.type === "answer"
  )
}

function PublicExecutionProcess({
  run,
  progress = run.progress,
  completed = false,
  children,
}: {
  run: ExternalAgentRun
  progress?: ExternalAgentProgressEvent[]
  completed?: boolean
  children?: React.ReactNode
}) {
  const { t } = useLanguage()
  const { isOpen, onToggle } = useAgentProcessDisclosure(
    completed ? "succeeded" : run.status
  )
  const timeline = React.useMemo(() => {
    if (progress.some((event) => event.type === "analysis")) {
      return progress
    }
    const firstAnswer = progress.find((event) => event.type === "answer")
    if (!firstAnswer) return progress
    return progress.flatMap((event) =>
      event.id === firstAnswer.id
        ? [
            {
              ...firstAnswer,
              id: `${firstAnswer.id}-analysis`,
              type: "analysis" as const,
              status: "succeeded" as const,
              stage: "completed" as const,
              count: null,
            },
            event,
          ]
        : [event]
    )
  }, [progress])
  const steps = questionSteps(timeline, run.progress, run.questions, completed)
  const runCancelled = run.status === "cancelled"
  const terminal = completed || isTerminalRunStatus(run.status)
  const hasToolCalls = React.Children.count(children) > 0

  function effectiveStatus(event: ExternalAgentProgressEvent) {
    if (commandFailure(event, t)) return "failed"
    if (completed && (event.type === "answer" || event.status === "running"))
      return "succeeded"
    if (
      (run.status === "failed" || runCancelled) &&
      (event.type === "answer" || event.status === "running")
    )
      return "failed"
    if (event.status === "running" && run.status === "succeeded")
      return "succeeded"
    return event.status
  }

  function title(event: ExternalAgentProgressEvent) {
    if (
      !completed &&
      runCancelled &&
      (event.status !== "succeeded" || event.type === "answer")
    )
      return t("已停止")
    if (event.type === "environment")
      return t("执行环境已重建，已保存文件将恢复，未保存的临时状态可能丢失")
    if (event.type === "compaction") {
      const status = effectiveStatus(event)
      return t(
        status === "running"
          ? "正在压缩历史对话"
          : status === "succeeded"
            ? "历史对话已压缩"
            : "历史对话压缩未完成"
      )
    }
    if (event.type === "knowledge") return t("查阅知识库")
    if (event.type === "tool") return publicToolName(event, t) || t("工具")
    if (event.type === "answer" && effectiveStatus(event) === "failed")
      return t("Agent 回答失败")
    if (event.type === "answer")
      return t(
        effectiveStatus(event) === "succeeded" ? "回答已生成" : "正在生成回答"
      )
    if (terminal && event.status === "running")
      return t(effectiveStatus(event) === "succeeded" ? "已完成分析" : "已停止")
    if (event.stage === "preparing") return t("正在准备工具调用")
    if (event.stage === "running") return t("正在分析问题")
    if (event.stage === "reviewing") return t("正在整理工具结果")
    if (event.stage === "completed") return t("已完成分析")
    return t("正在分析问题")
  }

  function detail(event: ExternalAgentProgressEvent) {
    const status = effectiveStatus(event)
    if (event.status === "running" && status !== "running") return null
    if (event.type === "analysis" || event.type === "answer") return null
    if (
      event.tool_name === "ask_user" &&
      run.status === "awaiting_input" &&
      status === "running"
    )
      return t("等待回答")
    if (event.stage === "preparing") return null
    if (event.stage === "waiting_resources" && status === "running")
      return executionWaitSummary(event.output, t)
    if (status === "running") {
      return t("运行中")
    }
    if (status === "failed") {
      const failure = commandFailure(event, t)
      if (failure) return failure
      return typeof event.output === "string" && event.output
        ? getErrorMessage(new Error(event.output), t)
        : t("调用失败")
    }
    if (event.type === "knowledge" && event.count !== null) {
      return t("已检索 {value} 个知识片段", { value: event.count })
    }
    return t("完成")
  }

  function statusIcon(event: ExternalAgentProgressEvent) {
    const status = effectiveStatus(event)
    if (status === "running") {
      return (
        <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
      )
    }
    if (status === "failed") {
      return <CircleXIcon className="size-3.5 shrink-0 text-destructive" />
    }
    return <CircleCheckIcon className="size-3.5 shrink-0" />
  }

  const empty = steps.length === 0 && !hasToolCalls
  if (empty && terminal) return null

  const waitLabel =
    !terminal && run.waiting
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
            const eventDetail = detail(event)
            return event.type === "knowledge" || event.type === "tool" ? (
              <PublicToolEventRow
                key={event.id}
                event={event}
                defaultOpen={defaultOpen}
                title={title(event)}
                detail={eventDetail}
                statusIcon={statusIcon(event)}
              />
            ) : (
              <AgentReasoningStep
                key={event.id}
                title={title(event)}
                status={effectiveStatus(event)}
                reasoning={event.reasoning}
              />
            )
          })}
          {isOpen ? children : null}
          {isOpen ? statusRow : null}
        </div>
      </details>
      {!isOpen && (hasToolCalls || waitLabel) ? (
        <div className="mb-3 space-y-1.5">
          {children}
          {statusRow}
        </div>
      ) : null}
    </>
  )
}

function mergePublicRunSnapshot(
  current: ExternalAgentRun,
  incoming: ExternalAgentRun
): ExternalAgentRun {
  if (
    isStaleRunSnapshot(current, incoming) ||
    hasOlderQuestions(current, incoming)
  )
    return current
  const active = [
    "queued",
    "running",
    "awaiting_approval",
    "awaiting_input",
  ].includes(incoming.status)
  const sameStream =
    !incoming.live_stream_epoch ||
    !current.live_stream_epoch ||
    incoming.live_stream_epoch === current.live_stream_epoch
  const handoffs = (run: ExternalAgentRun) =>
    new Set(
      (run.session_inputs ?? [])
        .filter(
          (input) => input.previous_answer || input.previous_answer_turn != null
        )
        .map((input) => input.input_id)
    )
  const currentHandoffs = handoffs(current)
  const incomingHandoffs = handoffs(incoming)
  const newHandoff = [...incomingHandoffs].some(
    (id) => !currentHandoffs.has(id)
  )
  const oldHandoff = [...currentHandoffs].some(
    (id) => !incomingHandoffs.has(id)
  )
  const olderWatermark = Boolean(
    current.live_stream_cursor &&
    (!incoming.live_stream_cursor ||
      compareLiveStreamIds(
        incoming.live_stream_cursor,
        current.live_stream_cursor
      ) <= 0)
  )
  // HTTP responses and reconnect snapshots may predate deltas or a completed
  // answer handoff. Only an explicit reset, new worker, or newer answer wins.
  const keepLiveAnswer =
    active &&
    sameStream &&
    !newHandoff &&
    (oldHandoff ||
      olderWatermark ||
      (!incoming.live_stream_cursor &&
        current.result.startsWith(incoming.result)))
  const sessionInputs = active
    ? (incoming.session_inputs ?? [])
        .reduce(
          (inputs, input) => mergeAgentSessionInputReceipt(inputs, input),
          [...(current.session_inputs ?? [])]
        )
        .sort((left, right) => left.sequence - right.sequence)
    : incoming.session_inputs?.length
      ? incoming.session_inputs
      : current.session_inputs
  return {
    ...incoming,
    attachments: incoming.attachments?.length
      ? incoming.attachments
      : current.attachments,
    sources: incoming.sources ?? current.sources,
    result:
      incoming.status === "cancelled"
        ? ""
        : keepLiveAnswer
          ? current.result
          : !sameStream || newHandoff
            ? incoming.result
            : incoming.result || current.result,
    live_stream_epoch: incoming.live_stream_epoch ?? current.live_stream_epoch,
    live_stream_cursor:
      sameStream && olderWatermark
        ? current.live_stream_cursor
        : (incoming.live_stream_cursor ??
          (sameStream ? current.live_stream_cursor : undefined)),
    progress: active
      ? mergeAgentProcessSnapshot(
          current.progress,
          incoming.progress,
          (item) => item.id
        )
      : incoming.progress.length > 0
        ? incoming.progress
        : current.progress,
    session_inputs: sessionInputs,
  }
}

/**
 * Applies a streamed Agent run event to the corresponding run state.
 *
 * @param runs - The current Agent runs.
 * @param runId - The identifier of the run receiving incremental updates.
 * @param event - The streamed event to merge.
 * @param placeholderId - The temporary run identifier replaced by initial run metadata.
 * @returns The updated Agent runs.
 */
export function mergePublicRunEvent(
  runs: ExternalAgentRun[],
  runId: string,
  event: PublicAgentRunStreamEvent,
  placeholderId: string
) {
  if (event.type === "question")
    return mergeAgentQuestion(runs, runId, event.question)
  if (event.type === "waiting")
    return runs.map((run) =>
      run.id === runId ? mergeRunWaiting(run, event) : run
    )
  if (event.type === "run" || event.type === "recovering") {
    const next = runs.map((run) =>
      run.id === placeholderId || run.id === event.run.id
        ? mergePublicRunSnapshot(run, {
            ...event.run,
            live_stream_epoch:
              event.stream_epoch ?? event.run.live_stream_epoch,
            live_stream_cursor:
              event.live_sequence ?? event.run.live_stream_cursor,
          })
        : run
    )
    return next.some((run) => run.id === event.run.id)
      ? next
      : [event.run, ...runs]
  }
  if (event.type === "progress") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const eventIndex = run.progress.findIndex(
        (progress) => progress.id === event.event.id
      )
      const progress = [...run.progress]
      const syntheticAnalysisIndex =
        eventIndex === -1 && event.event.type === "analysis"
          ? progress.findIndex(
              (item) =>
                item.id === `reasoning-${event.event.turn}` &&
                item.type === "analysis" &&
                item.turn === event.event.turn
            )
          : -1
      const index = eventIndex === -1 ? syntheticAnalysisIndex : eventIndex
      const incoming = {
        ...event.event,
        sequence: event.sequence ?? event.event.sequence,
      }
      if (event.event.type === "analysis") {
        const answer = progress.find(
          (item) => item.type === "answer" && item.turn === event.event.turn
        )
        if (
          answer &&
          (incoming.sequence === undefined ||
            answer.sequence === undefined ||
            incoming.sequence <= answer.sequence)
        ) {
          return run
        }
      }
      if (index === -1) progress.push(incoming)
      else {
        const current = progress[index]
        const next =
          current?.stage === "preparing" && event.event.type === "tool"
            ? {
                ...event.event,
                input: Object.fromEntries(
                  [
                    ...new Set([
                      ...Object.keys(current.input ?? {}),
                      ...Object.keys(event.event.input ?? {}),
                    ]),
                  ].map((field) => {
                    const currentValue = current.input?.[field]
                    const nextValue = event.event.input?.[field]
                    return [
                      field,
                      typeof currentValue === "string" &&
                      typeof nextValue === "string" &&
                      currentValue.length > nextValue.length &&
                      currentValue.startsWith(nextValue)
                        ? currentValue
                        : (nextValue ?? currentValue),
                    ]
                  })
                ),
                input_truncated:
                  current.input_truncated || event.event.input_truncated,
              }
            : event.event
        progress[index] = mergeAgentProcessEvent(current, {
          ...next,
          sequence: incoming.sequence,
        })
      }
      if (
        event.event.type === "answer" &&
        progress[index === -1 ? progress.length - 1 : index]?.reasoning
      ) {
        const analysisIndex = progress.findIndex(
          (item) => item.type === "analysis" && item.turn === event.event.turn
        )
        if (analysisIndex !== -1 && progress[analysisIndex]?.reasoning) {
          progress[analysisIndex] = {
            ...progress[analysisIndex],
            reasoning: "",
          }
        }
      }
      return {
        ...run,
        ...resumeRunFromEvent(run, event.sequence),
        progress,
      }
    })
  }
  if (event.type === "tool_input_delta") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const sameStream =
        !event.stream_epoch || event.stream_epoch === run.live_stream_epoch
      if (
        sameStream &&
        event.live_sequence &&
        run.live_stream_cursor &&
        compareLiveStreamIds(event.live_sequence, run.live_stream_cursor) <= 0
      ) {
        return run
      }
      const progress = [...run.progress]
      const index = progress.findIndex((item) => item.id === event.id)
      if (index === -1) {
        progress.push({
          id: event.id,
          type: "tool",
          status: "running",
          stage: "preparing",
          turn: event.turn,
          count: null,
          tool_name: event.tool_name,
          tool_label: event.tool_name,
          tool_kind: "unknown",
          server_name: "",
          input: { [event.field]: event.delta },
          stream_epoch: event.stream_epoch,
          live_sequence: event.live_sequence,
          output: null,
          input_truncated: event.input_truncated,
          hits: [],
        })
      } else {
        const current = progress[index]
        if (
          current.stage !== "preparing" ||
          includesAgentProcessDelta(current, event)
        ) {
          return run
        }
        const sameProcessStream =
          !event.stream_epoch ||
          event.stream_epoch === (current.stream_epoch ?? run.live_stream_epoch)
        const input = sameProcessStream ? (current.input ?? {}) : {}
        const currentValue =
          typeof input[event.field] === "string"
            ? String(input[event.field])
            : ""
        progress[index] = {
          ...current,
          stream_epoch: event.stream_epoch ?? current.stream_epoch,
          live_sequence: event.live_sequence ?? current.live_sequence,
          tool_name: event.tool_name || current.tool_name,
          tool_label: event.tool_name || current.tool_label,
          input: {
            ...input,
            [event.field]: event.replace
              ? event.delta
              : currentValue + event.delta,
          },
          input_truncated: current.input_truncated || event.input_truncated,
        }
      }
      return {
        ...run,
        ...resumeRunFromEvent(run),
        progress,
        live_stream_epoch: event.stream_epoch ?? run.live_stream_epoch,
        live_stream_cursor: event.live_sequence ?? run.live_stream_cursor,
      }
    })
  }
  if (event.type === "answer_delta") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !event.stream_epoch ||
              event.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              event.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                event.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            return {
              ...run,
              ...resumeRunFromEvent(run),
              result: sameStream ? run.result + event.delta : event.delta,
              live_stream_epoch: event.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor: event.live_sequence ?? run.live_stream_cursor,
            }
          })()
        : run
    )
  }
  if (event.type === "answer_reset") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !event.stream_epoch ||
              event.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              event.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                event.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            return {
              ...run,
              ...resumeRunFromEvent(run),
              result: "",
              session_inputs: sessionInputsAfterAnswerHandoff(
                run,
                event.applied_inputs
              ),
              live_stream_epoch: event.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor: event.live_sequence ?? run.live_stream_cursor,
            }
          })()
        : run
    )
  }
  if (event.type === "reasoning_delta") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const sameStream =
        !event.stream_epoch || event.stream_epoch === run.live_stream_epoch
      if (
        sameStream &&
        event.live_sequence &&
        run.live_stream_cursor &&
        compareLiveStreamIds(event.live_sequence, run.live_stream_cursor) <= 0
      ) {
        return run
      }
      const progress = [...run.progress]
      const index = progress.findIndex(
        (item) => item.type === "analysis" && item.turn === event.turn
      )
      const answer = progress.find(
        (item) => item.type === "answer" && item.turn === event.turn
      )
      if (
        answer &&
        (index === -1 ||
          (answer.sequence !== undefined &&
            answer.sequence >= (progress[index].sequence ?? 0)))
      ) {
        return run
      }
      if (index === -1) {
        progress.push({
          id: `reasoning-${event.turn}`,
          type: "analysis",
          status: "running",
          stage: "analyzing",
          turn: event.turn,
          count: null,
          reasoning: event.delta,
          stream_epoch: event.stream_epoch,
          live_sequence: event.live_sequence,
          hits: [],
        })
      } else {
        const current = progress[index]
        if (
          current.status !== "running" ||
          includesAgentProcessDelta(current, event)
        ) {
          return run
        }
        const sameProcessStream =
          !event.stream_epoch ||
          event.stream_epoch === (current.stream_epoch ?? run.live_stream_epoch)
        progress[index] = {
          ...current,
          stream_epoch: event.stream_epoch ?? current.stream_epoch,
          live_sequence: event.live_sequence ?? current.live_sequence,
          reasoning: sameProcessStream
            ? (current.reasoning ?? "") + event.delta
            : event.delta,
        }
      }
      return {
        ...run,
        ...resumeRunFromEvent(run),
        progress,
        live_stream_epoch: event.stream_epoch ?? run.live_stream_epoch,
        live_stream_cursor: event.live_sequence ?? run.live_stream_cursor,
      }
    })
  }
  if (event.type === "approval_required") {
    return runs.map((run) =>
      run.id === runId && !isTerminalRunStatus(run.status)
        ? { ...run, status: "awaiting_approval", waiting: null }
        : run
    )
  }
  if (event.type === "session_input") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const existing = (run.session_inputs ?? []).find(
        (input) => input.input_id === event.input_id
      )
      const sessionInput = {
        input_id: event.input_id,
        mode: "follow_up" as const,
        content: event.content,
        sequence: event.sequence ?? existing?.sequence ?? 0,
        run_id: runId,
        status: existing?.status ?? ("queued" as const),
        previous_answer: existing?.previous_answer ?? null,
      }
      return {
        ...run,
        session_inputs: existing
          ? (run.session_inputs ?? []).map((input) =>
              input.input_id === event.input_id ? sessionInput : input
            )
          : [...(run.session_inputs ?? []), sessionInput],
      }
    })
  }
  if (event.type !== "complete" && event.type !== "error") return runs
  const target = runs.find(
    (run) => run.id === event.run.id || run.id === placeholderId
  )
  if (!target) return runId === event.run.id ? [event.run, ...runs] : runs
  return runs.map((run) =>
    run.id === event.run.id || run.id === placeholderId
      ? {
          ...event.run,
          attachments: event.run.attachments?.length
            ? event.run.attachments
            : run.attachments,
          result:
            event.run.status === "cancelled"
              ? ""
              : event.run.result || run.result,
          progress:
            event.run.progress.length > 0 ? event.run.progress : run.progress,
          session_inputs: event.run.session_inputs?.length
            ? event.run.session_inputs
            : run.session_inputs,
          live_stream_epoch: event.stream_epoch ?? run.live_stream_epoch,
          live_stream_cursor: event.live_sequence ?? run.live_stream_cursor,
        }
      : run
  )
}

/**
 * Cancels the active public Agent stream.
 *
 * @param streamControllerRef - A reference containing the active stream controller.
 */
export function cancelPublicAgentStream(streamControllerRef: {
  current: AbortController | null
}) {
  const activeController = streamControllerRef.current
  streamControllerRef.current = null
  activeController?.abort()
}

const EMPTY_TOOL_CALLS: AgentToolCall[] = []

type PublicAgentComposerApi = {
  setDraft: (value: string) => void
  clearMatchingDraft: (expected: string) => void
}

const PublicRunTurn = React.memo(function PublicRunTurn({
  run,
  toolCalls,
  resolvingCallId,
  isEditing,
  editDraft,
  canEdit,
  showSuggestions,
  isSending,
  isRunsLoading,
  isRegenerating,
  hasAnyRegenerating,
  isFeedbackPending,
  projectUnavailable,
  isReadingFiles,
  onStartEdit,
  onCancelEdit,
  onEditDraftChange,
  onRegenerateRun,
  onRunFeedback,
  onAnswer,
  onToolCallDecision,
  onSelectSuggestion,
  t,
}: {
  run: ExternalAgentRun
  toolCalls: AgentToolCall[]
  resolvingCallId: string | null
  isEditing: boolean
  editDraft: string
  canEdit: boolean
  showSuggestions: boolean
  isSending: boolean
  isRunsLoading: boolean
  isRegenerating: boolean
  hasAnyRegenerating: boolean
  isFeedbackPending: boolean
  projectUnavailable: boolean
  isReadingFiles: boolean
  onStartEdit: (runId: string, question: string) => void
  onCancelEdit: () => void
  onEditDraftChange: (value: string) => void
  onRegenerateRun: (runId: string, goal?: string) => void
  onRunFeedback: (runId: string, value: "positive" | "negative" | null) => void
  onAnswer?: AnswerQuestion
  onToolCallDecision: (
    runId: string,
    callId: string,
    decision: "approve" | "reject"
  ) => void
  onSelectSuggestion: (question: string) => void
  t: TFunction
}) {
  const progressSegments = splitPublicRunProgress(run)
  const currentProgress = progressSegments.at(-1) ?? []
  const visibleCurrentProgress = visiblePublicToolProgress(
    currentProgress,
    toolCalls
  )
  const completedProgress = progressSegments.slice(0, -1)
  const hasAnswerHandoffs = completedProgress.length > 0
  const sourcesForProgress = (progress: ExternalAgentProgressEvent[]) =>
    hasAnswerHandoffs
      ? agentSourcesForEvents(run.sources, progress)
      : run.sources
  let completedProgressIndex = 0
  const sessionInputs = (run.session_inputs ?? []).map((input) => {
    const inputProgress = input.previous_answer
      ? (completedProgress[completedProgressIndex++] ?? [])
      : []
    return {
      input,
      progress: inputProgress,
      sources: sourcesForProgress(inputProgress),
    }
  })
  const currentSources = sourcesForProgress(currentProgress)
  const pendingFollowUpIds = new Set(
    sessionInputs
      .filter(
        ({ input }) => input.status !== "applied" && !input.previous_answer
      )
      .map(({ input }) => input.input_id)
  )
  const answerStartedAt = currentProgress.findLast(
    (event) => event.type === "answer"
  )?.created_at

  return (
    <article className="space-y-4">
      <div className="flex items-start justify-end gap-2">
        <div className="flex max-w-[85%] min-w-0 flex-col items-end gap-1">
          <RunAttachmentCards attachments={run.attachments} t={t} />
          {isEditing ? (
            <form
              className="w-full max-w-[min(32rem,100%)] rounded-2xl rounded-tr-md border bg-background p-2 shadow-sm"
              onSubmit={(event) => {
                event.preventDefault()
                const goal = editDraft.trim()
                if (!goal || isSending || isRunsLoading || hasAnyRegenerating) {
                  return
                }
                onRegenerateRun(run.id, goal)
              }}
            >
              <textarea
                autoFocus
                aria-label={t("编辑消息")}
                className="min-h-20 w-full resize-none bg-transparent px-2 py-1 text-base leading-6 outline-none sm:text-sm"
                maxLength={4000}
                value={editDraft}
                onChange={(event) => onEditDraftChange(event.target.value)}
              />
              <div className="flex justify-end gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={isRegenerating}
                  onClick={onCancelEdit}
                >
                  {t("取消")}
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={
                    !editDraft.trim() ||
                    isSending ||
                    isRunsLoading ||
                    hasAnyRegenerating
                  }
                >
                  {isRegenerating ? (
                    <LoaderCircleIcon className="animate-spin" />
                  ) : (
                    <SendIcon />
                  )}
                  {t("重新发送")}
                </Button>
              </div>
            </form>
          ) : (
            <div className="rounded-2xl rounded-tr-md bg-primary px-4 py-2.5 text-sm leading-6 [overflow-wrap:anywhere] break-words whitespace-pre-wrap text-primary-foreground">
              {run.question}
            </div>
          )}
          <div className="flex items-start gap-1">
            <CopyButton t={t} value={run.question} />
            {canEdit && !isEditing ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground"
                aria-label={t("编辑消息")}
                title={t("编辑消息")}
                disabled={isSending || isRunsLoading || hasAnyRegenerating}
                onClick={() => onStartEdit(run.id, run.question)}
              >
                <PencilIcon />
              </Button>
            ) : null}
          </div>
        </div>
        <span className="hidden size-8 shrink-0 items-center justify-center rounded-full bg-foreground text-background sm:flex">
          <UserIcon className="size-3.5" />
        </span>
      </div>
      {sessionInputs
        .filter(({ input }) => !pendingFollowUpIds.has(input.input_id))
        .map(({ input, progress, sources }) => (
          <React.Fragment key={input.input_id}>
            {input.previous_answer ? (
              <div className="flex items-start gap-3">
                <span className="mt-0.5 hidden size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background shadow-sm sm:flex">
                  <BotIcon className="size-4" />
                </span>
                <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border bg-background p-3 shadow-xs sm:p-4">
                  <PublicExecutionProcess
                    run={run}
                    progress={progress}
                    completed
                  />
                  <AgentAnswer
                    events={progress}
                    content={withAgentAnswerLinks(
                      input.previous_answer,
                      progress,
                      t
                    )}
                    sources={sources}
                    t={t}
                    className="text-sm leading-6"
                  />
                </div>
              </div>
            ) : null}
            <div className="flex flex-col items-end gap-1.5">
              <span className="text-xs text-muted-foreground">
                {t("后续任务")}
              </span>
              <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-primary px-4 py-2.5 text-sm break-words whitespace-pre-wrap text-primary-foreground">
                {input.content}
              </div>
              <CopyButton t={t} value={input.content} />
            </div>
          </React.Fragment>
        ))}
      <div className="flex items-start gap-3">
        <span className="mt-0.5 hidden size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background shadow-sm sm:flex">
          <BotIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="rounded-2xl rounded-tl-md border bg-background p-3 shadow-xs sm:p-4">
            <PublicExecutionProcess run={run} progress={visibleCurrentProgress}>
              {unrenderedPublicToolCalls(run.progress, toolCalls).map((call) =>
                call.status === "uncertain" ? (
                  <p
                    key={agentCallKey(call)}
                    className="text-sm text-destructive"
                  >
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
                  <PublicPendingToolCall
                    key={agentCallKey(call)}
                    call={call}
                    t={t}
                  />
                )
              )}
            </PublicExecutionProcess>
            <AgentQuestions run={run} onAnswer={onAnswer} t={t} />
            {run.status === "failed" ? (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {run.error
                  ? getErrorMessage(new Error(run.error), t)
                  : t("回答失败，请稍后重试。")}
              </p>
            ) : null}
            {run.result ? (
              <AgentAnswer
                events={currentProgress}
                content={withAgentAnswerLinks(run.result, currentProgress, t)}
                sources={currentSources}
                t={t}
                className="text-sm leading-6"
              />
            ) : run.status === "failed" ? null : run.status === "cancelled" ? (
              <p className="text-sm text-muted-foreground">{t("运行已取消")}</p>
            ) : null}
          </div>
          {answerStartedAt || (run.status === "succeeded" && run.result) ? (
            <div className="flex flex-wrap items-start justify-between gap-2">
              <MessageTimestamp value={answerStartedAt} />
              {run.status === "succeeded" && run.result ? (
                <RunActionBar
                  result={stripAgentSourceLinks(run.result)}
                  feedback={run.feedback}
                  regenerateDisabled={
                    projectUnavailable ||
                    isSending ||
                    isRunsLoading ||
                    hasAnyRegenerating
                  }
                  regenerating={isRegenerating}
                  feedbackPending={isFeedbackPending}
                  onRegenerate={() => onRegenerateRun(run.id)}
                  onFeedback={(value) => onRunFeedback(run.id, value)}
                  t={t}
                />
              ) : null}
            </div>
          ) : null}
          {run.status === "succeeded" && run.result && showSuggestions ? (
            <AgentSuggestedQuestions
              questions={run.suggested_questions}
              onSelect={onSelectSuggestion}
              disabled={
                projectUnavailable ||
                isSending ||
                isRunsLoading ||
                hasAnyRegenerating ||
                isReadingFiles
              }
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
            <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-primary px-4 py-2.5 text-sm break-words whitespace-pre-wrap text-primary-foreground">
              {input.content}
            </div>
            <CopyButton t={t} value={input.content} />
          </div>
        ))}
    </article>
  )
})

const PublicAgentComposer = React.memo(function PublicAgentComposer({
  composerApiRef,
  files,
  setFiles,
  answering,
  isSending,
  isRunsLoading,
  isReadingFiles,
  projectUnavailable,
  approvalMode,
  onApprovalModeChange,
  onDrop,
  onClearSendError,
  onSubmitDraft,
  onCancelAsk,
  t,
}: {
  composerApiRef: React.RefObject<PublicAgentComposerApi | null>
  files: File[]
  setFiles: React.Dispatch<React.SetStateAction<File[]>>
  answering: boolean
  isSending: boolean
  isRunsLoading: boolean
  isReadingFiles: boolean
  projectUnavailable: boolean
  approvalMode: AgentApprovalMode
  onApprovalModeChange: (value: AgentApprovalMode) => void
  onDrop: React.DragEventHandler<HTMLFormElement>
  onClearSendError: () => void
  onSubmitDraft: (draftText: string) => void
  onCancelAsk: () => void
  t: TFunction
}) {
  const [question, setQuestion] = React.useState("")

  React.useImperativeHandle(
    composerApiRef,
    () => ({
      setDraft(nextValue: string) {
        setQuestion(nextValue)
      },
      clearMatchingDraft(expected: string) {
        setQuestion((current) => (current.trim() === expected ? "" : current))
      },
    }),
    []
  )

  return (
    <AgentPromptBar
      aria-busy={isReadingFiles}
      onSubmit={(event) => {
        event.preventDefault()
        if (isReadingFiles) return
        onSubmitDraft(question)
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault()
        }
      }}
      onDrop={onDrop}
    >
      <AgentPromptInput
        value={question}
        onChange={(event) => setQuestion(event.target.value)}
        onPaste={(event) => {
          if (isSending) return
          const pasted = transferredFiles(event.clipboardData)
          if (!pasted.length) return
          event.preventDefault()
          onClearSendError()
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
        placeholder={t(answering ? "输入你的回答" : "请输入问题")}
        aria-label={t(answering ? "输入你的回答" : "请输入问题")}
        enterKeyHint="send"
        autoComplete="off"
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
            disabled={isSending || isRunsLoading || isReadingFiles}
            onFiles={(selected) => {
              onClearSendError()
              setFiles((current) => appendAttachmentFiles(current, selected))
            }}
            t={t}
          />
        </div>
        <div className="bui-prompt-actions">
          <AgentApprovalModeMenu
            value={approvalMode}
            onChange={onApprovalModeChange}
            disabled={isSending}
            t={t}
          />
          <AgentChatSubmitButton
            answering={answering}
            isRunning={isSending}
            hasInput={Boolean(question.trim())}
            sendDisabled={isReadingFiles || projectUnavailable}
            onStop={onCancelAsk}
            t={t}
          />
        </div>
      </div>
    </AgentPromptBar>
  )
})

/**
 * Renders the public Agent chat interface with conversation history, streaming responses, tool approvals, attachments, feedback, and run regeneration.
 *
 * @param agentId - The identifier of the public Agent to display
 * @param initialConversationId - The conversation to open initially, if provided
 */
export function PublicAgentChat({
  agentId,
  initialConversationId = null,
  initialProjectId = null,
  initialProfile = null,
}: PublicAgentChatProps) {
  const router = useRouter()
  const { t } = useLanguage()
  const [confirm, confirmDialog] = useConfirmDialog()
  const { getToken, isAuthenticated, isSessionRestored, notify } = useSession()
  const token = isAuthenticated ? getToken : null
  const viewportStyle = useVisualViewportShellStyle()
  const [profile, setProfile] = React.useState<PublicAgentProfile | null>(() =>
    initialProfile?.id === agentId ? initialProfile : null
  )
  const [conversations, setConversations] = React.useState<
    PublicAgentConversation[]
  >([])
  const [activeConversationId, setActiveConversationId] = React.useState<
    string | null
  >(initialConversationId)
  const artifactPreview = useAgentArtifactPreview(
    `${agentId}:${activeConversationId ?? ""}`
  )
  const [activeProjectId, setActiveProjectId] = React.useState<string | null>(
    initialProjectId
  )
  const [editingProjectId, setEditingProjectId] = React.useState<string | null>(
    null
  )
  const [createProjectOpen, setCreateProjectOpen] = React.useState(false)
  const [projectBusy, setProjectBusy] = React.useState(false)
  const hasArtifactPreview = !!artifactPreview.selection
  const [runs, setRuns] = React.useState<ExternalAgentRun[]>([])
  const composerApiRef = React.useRef<PublicAgentComposerApi | null>(null)
  const [approvalMode, setApprovalMode] =
    React.useState<AgentApprovalMode>("always_ask")
  const [files, setFiles] = React.useState<File[]>([])
  const [isInitializing, setIsInitializing] = React.useState(true)
  const [isRunsLoading, setIsRunsLoading] = React.useState(false)
  const [isSending, setIsSending] = React.useState(false)
  const [regeneratingRunId, setRegeneratingRunId] = React.useState<
    string | null
  >(null)
  const [editingRunId, setEditingRunId] = React.useState<string | null>(null)
  const [editDraft, setEditDraft] = React.useState("")
  const [feedbackPendingRunId, setFeedbackPendingRunId] = React.useState<
    string | null
  >(null)
  const [fatalError, setFatalError] = React.useState<string | null>(null)
  const [sendError, setSendError] = React.useState<string | null>(null)
  const [isHistoryOpen, setIsHistoryOpen] = React.useState(false)
  const [deletingConversationId, setDeletingConversationId] = React.useState<
    string | null
  >(null)
  const [exportingConversationId, setExportingConversationId] = React.useState<
    string | null
  >(null)
  const [toolCallsByRun, setToolCallsByRun] = React.useState<
    Record<string, AgentToolCall[]>
  >({})
  const [resolvingCallId, setResolvingCallId] = React.useState<string | null>(
    null
  )
  const [sessionReady, setSessionReady] = React.useState(false)
  const projectData = usePublicChatProjects(agentId, token, sessionReady)
  const selectedConversation = conversations.find(
    (item) => item.conversation_id === activeConversationId
  )
  const currentProjectId = selectedConversation
    ? (selectedConversation.project_id ?? null)
    : activeProjectId
  const currentProject = projectData.projects.find(
    (item) => item.id === currentProjectId
  )
  const editingProject = projectData.projects.find(
    (item) => item.id === editingProjectId
  )
  const projectUnavailable = Boolean(
    currentProjectId && (!currentProject || currentProject.archived)
  )

  const streamControllerRef = React.useRef<AbortController | null>(null)
  const activeRunIdRef = React.useRef<string | null>(null)
  const activePlaceholderIdRef = React.useRef<string | null>(null)
  const cancelRequestedRef = React.useRef(false)
  const sessionInputBusyRef = React.useRef(false)
  const sessionInputRef = React.useRef<{
    input_id: string
    mode: "follow_up"
    content: string
  } | null>(null)
  const { scrollRef, followOutput } = useAutoFollowScroll({
    content: runs,
    resetKey: `${agentId}:${activeConversationId ?? ""}`,
  })
  const projectSettingsRef = React.useRef<HTMLButtonElement>(null)
  const historyButtonRef = React.useRef<HTMLButtonElement>(null)
  const initialConversationIdRef = React.useRef(initialConversationId)
  const initialProfileRef = React.useRef(initialProfile)
  const initializedAgentRef = React.useRef<string | null>(null)
  const tRef = React.useRef(t)
  const tokenRef = React.useRef(token)
  const runsRef = React.useRef(runs)
  const conversationRef = React.useRef(activeConversationId)
  const projectRef = React.useRef(currentProjectId)
  const hasToken = Boolean(token)
  const fileDrop = useAgentFileDrop(
    `${agentId}:${activeConversationId ?? ""}`,
    isSending || isRunsLoading,
    (dropped) => {
      setSendError(null)
      setFiles((current) => appendAttachmentFiles(current, dropped))
    },
    () => setSendError(t("文件夹读取失败，请重试"))
  )

  const loadRunToolCalls = React.useCallback(
    async (runId: string, controller?: AbortController) => {
      const currentToken = tokenRef.current
      if (!currentToken) return
      try {
        const calls = await listPublicAgentRunToolCalls(
          agentId,
          currentToken,
          runId
        )
        if (controller && streamControllerRef.current !== controller) return
        setToolCallsByRun((current) => ({
          ...current,
          [runId]: mergeToolCallApprovals(current[runId], calls),
        }))
      } catch {
        // A failed fetch is not fatal; the next stream event retries it.
      }
    },
    [agentId]
  )

  React.useLayoutEffect(() => {
    initialProfileRef.current = initialProfile
    runsRef.current = runs
    tRef.current = t
    tokenRef.current = token
  }, [initialProfile, runs, t, token])

  React.useEffect(() => {
    conversationRef.current = activeConversationId
    projectRef.current = currentProjectId
  }, [activeConversationId, currentProjectId])

  React.useEffect(() => {
    if (!isSessionRestored || token) return
    initializedAgentRef.current = null
    streamControllerRef.current?.abort()
    const conversationId = initialConversationIdRef.current
    const next = publicChatUrl(agentId, conversationId, initialProjectId)
    router.replace(`/login?next=${encodeURIComponent(next)}`)
  }, [agentId, initialProjectId, isSessionRestored, router, token])

  React.useEffect(() => {
    return () => streamControllerRef.current?.abort()
  }, [agentId])

  const refreshConversations = React.useCallback(async () => {
    const currentToken = tokenRef.current
    if (!currentToken) return []
    const response = await listPublicAgentConversations(agentId, currentToken)
    setConversations(response.items)
    return response.items
  }, [agentId])

  React.useEffect(() => {
    if (!isSessionRestored || !hasToken) return
    const currentToken = tokenRef.current
    if (!currentToken) return
    if (initializedAgentRef.current === agentId) return
    let current = true
    ;(async () => {
      try {
        const providedProfile =
          initialProfileRef.current?.id === agentId
            ? initialProfileRef.current
            : null
        const { profile: nextProfile, conversations: nextConversations } =
          providedProfile
            ? {
                profile: providedProfile,
                conversations: await listPublicAgentConversations(
                  agentId,
                  currentToken
                ),
              }
            : await initializePublicAgent(agentId, currentToken)
        if (!current) return
        initializedAgentRef.current = agentId
        setProfile(nextProfile)
        setConversations(nextConversations.items)
        const nextConversationId = initialConversationIdRef.current
        setActiveConversationId(nextConversationId)
        setIsRunsLoading(Boolean(nextConversationId))
        setSessionReady(true)
      } catch {
        if (current) {
          setFatalError(tRef.current("此 Agent 未发布或不可访问。"))
        }
      } finally {
        if (current) setIsInitializing(false)
      }
    })()
    return () => {
      current = false
    }
  }, [agentId, hasToken, isSessionRestored])

  React.useEffect(() => {
    const currentToken = tokenRef.current
    if (!sessionReady || !hasToken || !currentToken) return
    if (streamControllerRef.current) return
    if (!activeConversationId) return
    let current = true
    let observer: AbortController | null = null
    listPublicAgentRuns(agentId, activeConversationId, currentToken, {
      limit: 200,
      offset: 0,
    })
      .then((response) => {
        if (current) {
          const visibleRuns = latestRunVersions(response.items)
          setRuns((currentRuns) => {
            const liveRunId = activeRunIdRef.current
            const livePlaceholderId = activePlaceholderIdRef.current
            const preservedRuns = currentRuns.filter(
              (run) =>
                run.conversation_id === activeConversationId &&
                (run.status === "cancelled" ||
                  run.status === "failed" ||
                  run.status === "succeeded" ||
                  run.status === "running" ||
                  run.id === liveRunId ||
                  run.id === livePlaceholderId)
            )
            const merged = new Map(
              visibleRuns.map((run) => [run.id, run] as const)
            )
            preservedRuns.forEach((run) => {
              if (
                !merged.has(run.id) ||
                run.id === liveRunId ||
                run.id === livePlaceholderId
              ) {
                merged.set(run.id, run)
              }
            })
            return latestRunVersions([...merged.values()])
          })
          for (const run of visibleRuns) {
            if (run.status === "awaiting_approval") {
              void loadRunToolCalls(run.id)
            }
            if (
              ![
                "queued",
                "running",
                "awaiting_approval",
                "awaiting_input",
              ].includes(run.status)
            )
              continue
            if (streamControllerRef.current) continue
            const controller = new AbortController()
            observer = controller
            streamControllerRef.current = controller
            activeRunIdRef.current = run.id
            activePlaceholderIdRef.current = null
            setIsSending(true)
            const observeBatcher =
              createStreamEventBatcher<PublicAgentRunStreamEvent>(
                (event) =>
                  event.type === "answer_delta" ||
                  event.type === "reasoning_delta" ||
                  event.type === "tool_input_delta",
                (events) => {
                  if (!current || streamControllerRef.current !== controller)
                    return
                  setRuns((items) =>
                    events.reduce(
                      (acc, event) =>
                        mergePublicRunEvent(acc, run.id, event, run.id),
                      items
                    )
                  )
                }
              )
            controller.signal.addEventListener(
              "abort",
              () => observeBatcher.cancel(),
              { once: true }
            )
            void observePublicAgentRun(
              agentId,
              tokenRef.current ?? currentToken,
              run.id,
              (event) => {
                if (!current || streamControllerRef.current !== controller)
                  return
                observeBatcher.push(event)
                if (event.type === "approval_required")
                  void loadRunToolCalls(run.id, controller)
              },
              controller.signal
            )
              .catch((error: unknown) => {
                if (current && !controller.signal.aborted)
                  setSendError(getErrorMessage(error, tRef.current))
              })
              .finally(() => {
                observeBatcher.flushNow()
                if (streamControllerRef.current !== controller) return
                streamControllerRef.current = null
                activeRunIdRef.current = null
                activePlaceholderIdRef.current = null
                setIsSending(false)
                if (current) void refreshConversations()
              })
          }
        }
      })
      .catch((error: unknown) => {
        if (current) setSendError(getErrorMessage(error, tRef.current))
      })
      .finally(() => {
        if (current) setIsRunsLoading(false)
      })
    return () => {
      current = false
      observer?.abort()
      if (observer && streamControllerRef.current === observer) {
        streamControllerRef.current = null
        activeRunIdRef.current = null
        setIsSending(false)
      }
    }
  }, [
    activeConversationId,
    agentId,
    hasToken,
    loadRunToolCalls,
    refreshConversations,
    sessionReady,
  ])

  React.useEffect(() => {
    if (selectedConversation) {
      window.history.replaceState(
        null,
        "",
        publicChatUrl(
          agentId,
          selectedConversation.conversation_id,
          selectedConversation.project_id
        )
      )
    }
  }, [agentId, selectedConversation])

  async function handleMoveConversation(
    conversationId: string,
    projectId: string | null
  ) {
    if (!token || projectBusy) return
    setProjectBusy(true)
    try {
      await moveChatConversation(agentId, token, conversationId, projectId)
      setConversations((current) =>
        current.map((item) =>
          item.conversation_id === conversationId
            ? { ...item, project_id: projectId }
            : item
        )
      )
      if (conversationRef.current === conversationId) {
        setActiveProjectId(projectId)
        setEditingProjectId(null)
        window.history.replaceState(
          null,
          "",
          publicChatUrl(agentId, conversationId, projectId)
        )
      }
      notify("success", t(projectId ? "对话已移入项目" : "对话已移出项目"))
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setProjectBusy(false)
    }
  }

  async function handleSaveProject(project: ChatProject) {
    if (!token) return
    const saved = await updateChatProject(agentId, token, project)
    projectData.setProjects((current) =>
      current.map((item) => (item.id === saved.id ? saved : item))
    )
    notify("success", t("项目已保存"))
  }

  async function handleToggleArchiveProject(project: ChatProject) {
    if (!token || projectBusy) return
    setProjectBusy(true)
    try {
      await handleSaveProject({ ...project, archived: !project.archived })
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setProjectBusy(false)
    }
  }

  async function handleDissolveProject(project: ChatProject) {
    if (!token || projectBusy) return
    setIsHistoryOpen(false)
    setProjectBusy(true)
    try {
      if (
        !(await confirm({
          title: t("解散项目"),
          description: t(
            "解散后对话将移回历史记录，已生成文件和历史回答会保留。"
          ),
          confirmLabel: t("解散项目"),
          destructive: true,
        }))
      )
        return
      await dissolveChatProject(agentId, token, project.id)
      projectData.setProjects((current) =>
        current.filter((item) => item.id !== project.id)
      )
      setConversations((current) =>
        current.map((item) =>
          item.project_id === project.id ? { ...item, project_id: null } : item
        )
      )
      if (projectRef.current === project.id) {
        setActiveProjectId(null)
        setEditingProjectId(null)
        window.history.replaceState(
          null,
          "",
          publicChatUrl(agentId, conversationRef.current)
        )
      }
      notify("success", t("项目已解散"))
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setProjectBusy(false)
    }
  }

  function selectConversation(conversationId: string) {
    if (conversationId === activeConversationId) {
      setIsHistoryOpen(false)
      return
    }
    cancelPublicAgentStream(streamControllerRef)
    activeRunIdRef.current = null
    activePlaceholderIdRef.current = null
    cancelRequestedRef.current = false
    sessionInputBusyRef.current = false
    sessionInputRef.current = null
    setIsSending(false)
    setEditingRunId(null)
    setEditDraft("")
    setSendError(null)
    setIsRunsLoading(true)
    setActiveConversationId(conversationId)
    setActiveProjectId(
      conversations.find((item) => item.conversation_id === conversationId)
        ?.project_id ?? null
    )
    setEditingProjectId(null)
    setIsHistoryOpen(false)
    window.history.replaceState(
      null,
      "",
      publicChatUrl(
        agentId,
        conversationId,
        conversations.find((item) => item.conversation_id === conversationId)
          ?.project_id
      )
    )
  }

  function startNewConversation(projectId: string | null = currentProjectId) {
    cancelPublicAgentStream(streamControllerRef)
    activeRunIdRef.current = null
    activePlaceholderIdRef.current = null
    cancelRequestedRef.current = false
    sessionInputBusyRef.current = false
    sessionInputRef.current = null
    setActiveConversationId(null)
    setActiveProjectId(projectId)
    setEditingProjectId(null)
    setRuns([])
    setToolCallsByRun({})
    setResolvingCallId(null)
    composerApiRef.current?.setDraft("")
    setFiles([])
    setSendError(null)
    setIsSending(false)
    setEditingRunId(null)
    setEditDraft("")
    setIsRunsLoading(false)
    setIsHistoryOpen(false)
    window.history.replaceState(
      null,
      "",
      publicChatUrl(agentId, null, projectId)
    )
  }

  async function handleDeleteConversation(conversationId: string) {
    if (!token || deletingConversationId) return
    const confirmed = await confirm({
      title: t("删除对话"),
      description: t("删除对话说明"),
      confirmLabel: t("删除"),
      destructive: true,
    })
    if (!confirmed) return
    setDeletingConversationId(conversationId)
    setSendError(null)
    try {
      await deletePublicAgentConversation(agentId, conversationId, token)
      const nextConversations = await refreshConversations()
      if (activeConversationId === conversationId) {
        const nextId = nextConversations[0]?.conversation_id ?? null
        if (nextId) selectConversation(nextId)
        else startNewConversation()
      }
      notify("success", t("对话已删除"))
    } catch (error) {
      setSendError(getErrorMessage(error, t))
    } finally {
      setDeletingConversationId(null)
    }
  }

  async function handleExportConversation(conversationId: string) {
    if (!token || exportingConversationId || deletingConversationId) return
    setExportingConversationId(conversationId)
    setSendError(null)
    try {
      const pageSize = 200
      const exportedRuns: ExternalAgentRun[] = []
      for (let offset = 0; ; offset += pageSize) {
        const response = await listPublicAgentRuns(
          agentId,
          conversationId,
          token,
          {
            limit: pageSize,
            offset,
          }
        )
        exportedRuns.push(...response.items)
        if (
          exportedRuns.length >= response.total ||
          response.items.length < pageSize
        ) {
          break
        }
      }
      const conversation = conversations.find(
        (item) => item.conversation_id === conversationId
      )
      const messages: ConversationExportMessage[] = latestRunVersions(
        exportedRuns
      ).map((run) => ({
        question: run.question,
        answer: run.result,
        error: run.error ? getErrorMessage(new Error(run.error), t) : null,
        createdAt: run.created_at,
      }))
      downloadConversationMarkdown(
        conversation?.question || profile?.name || t("对话记录"),
        messages
      )
    } catch (error) {
      setSendError(getErrorMessage(error, t))
    } finally {
      setExportingConversationId(null)
    }
  }

  async function handleToolCallDecision(
    runId: string,
    callId: string,
    decision: "approve" | "reject"
  ) {
    if (!token || resolvingCallId) return
    setSendError(null)
    setResolvingCallId(`${runId}:${callId}`)
    try {
      const run = await resolvePublicAgentRunToolCall(
        agentId,
        token,
        runId,
        callId,
        decision
      )
      setRuns((current) =>
        current.map((item) =>
          item.id === runId ? mergePublicRunSnapshot(item, run) : item
        )
      )
      setToolCallsByRun((current) => ({
        ...current,
        [runId]: applyToolDecision(current[runId] ?? [], callId, decision),
      }))
      if (!streamControllerRef.current) {
        // This run was resumed from a paused conversation, not an active
        // stream. The backend requeued it; observe it until it reaches a
        // terminal status so the completed result is delivered.
        const controller = new AbortController()
        streamControllerRef.current = controller
        const observedRunId = runId
        activeRunIdRef.current = runId
        activePlaceholderIdRef.current = null
        setIsSending(true)
        const resumeBatcher =
          createStreamEventBatcher<PublicAgentRunStreamEvent>(
            (event) =>
              event.type === "answer_delta" ||
              event.type === "reasoning_delta" ||
              event.type === "tool_input_delta",
            (events) => {
              if (streamControllerRef.current !== controller) return
              setRuns((current) =>
                events.reduce(
                  (acc, streamEvent) =>
                    mergePublicRunEvent(
                      acc,
                      observedRunId,
                      streamEvent,
                      observedRunId
                    ),
                  current
                )
              )
            }
          )
        controller.signal.addEventListener(
          "abort",
          () => resumeBatcher.cancel(),
          { once: true }
        )
        void observePublicAgentRun(
          agentId,
          token,
          runId,
          (streamEvent) => {
            if (streamControllerRef.current !== controller) return
            resumeBatcher.push(streamEvent)
            if (streamEvent.type === "approval_required") {
              void loadRunToolCalls(observedRunId, controller)
            }
            if (
              streamEvent.type === "complete" ||
              streamEvent.type === "error"
            ) {
              setToolCallsByRun((current) => {
                const next = { ...current }
                delete next[observedRunId]
                return next
              })
            }
          },
          controller.signal
        )
          .catch((error: unknown) => {
            if (controller.signal.aborted) return
            const message = getErrorMessage(error, t)
            setSendError(message)
          })
          .finally(() => {
            resumeBatcher.flushNow()
            if (streamControllerRef.current === controller) {
              streamControllerRef.current = null
              activeRunIdRef.current = null
              activePlaceholderIdRef.current = null
              setIsSending(false)
            }
          })
      }
    } catch (error) {
      const message = getErrorMessage(error, t)
      setSendError(message)
      await loadRunToolCalls(runId)
    } finally {
      setResolvingCallId(null)
    }
  }

  async function handleRegenerateRun(runId: string, goal?: string) {
    if (
      !token ||
      projectUnavailable ||
      isSending ||
      regeneratingRunId ||
      feedbackPendingRunId ||
      streamControllerRef.current
    ) {
      return
    }
    setRegeneratingRunId(runId)
    const previous = runsRef.current.find((run) => run.id === runId)
    let replacementId = runId
    const controller = new AbortController()
    streamControllerRef.current = controller
    const regenerateBatcher =
      createStreamEventBatcher<PublicAgentRunStreamEvent>(
        (event) =>
          event.type === "answer_delta" ||
          event.type === "reasoning_delta" ||
          event.type === "tool_input_delta",
        (events) => {
          if (streamControllerRef.current !== controller) return
          setRuns((current) =>
            events.reduce(
              (acc, event) =>
                mergePublicRunEvent(acc, replacementId, event, replacementId),
              current
            )
          )
        }
      )
    controller.signal.addEventListener(
      "abort",
      () => regenerateBatcher.cancel(),
      { once: true }
    )
    try {
      const regenerated = await regeneratePublicAgentRun(
        agentId,
        token,
        runId,
        goal
      )
      replacementId = regenerated.id
      if (goal !== undefined) {
        setEditingRunId(null)
        setEditDraft("")
      }
      setRuns((current) =>
        current.map((run) => (run.id === runId ? regenerated : run))
      )
      const restorePrevious = () => {
        if (!previous) return
        setRuns((current) =>
          current.map((run) => (run.id === regenerated.id ? previous : run))
        )
      }
      await observePublicAgentRun(
        agentId,
        token,
        regenerated.id,
        (event) => {
          if (streamControllerRef.current !== controller) return
          regenerateBatcher.push(event)
          if (
            (event.type === "error" || event.type === "complete") &&
            ["failed", "cancelled"].includes(event.run.status)
          ) {
            restorePrevious()
          }
          if (event.type === "error") {
            setSendError(
              event.run.error
                ? getErrorMessage(new Error(event.run.error), t)
                : t("回答失败，请稍后重试。")
            )
          }
        },
        controller.signal
      )
      regenerateBatcher.flushNow()
    } catch (error) {
      regenerateBatcher.flushNow()
      if (!controller.signal.aborted) {
        if (previous) {
          setRuns((current) =>
            current.map((run) => (run.id === replacementId ? previous : run))
          )
        }
        setSendError(getErrorMessage(error, t))
      }
    } finally {
      if (streamControllerRef.current === controller) {
        streamControllerRef.current = null
      }
      setRegeneratingRunId(null)
    }
  }

  async function handleRunFeedback(
    runId: string,
    value: "positive" | "negative" | null
  ) {
    if (!token || feedbackPendingRunId || regeneratingRunId) return
    const previous =
      runsRef.current.find((run) => run.id === runId)?.feedback ?? null
    setRuns((current) =>
      current.map((run) =>
        run.id === runId ? { ...run, feedback: value } : run
      )
    )
    setFeedbackPendingRunId(runId)
    try {
      const updated = await setPublicAgentRunFeedback(
        agentId,
        token,
        runId,
        value
      )
      setRuns((current) =>
        current.map((run) => (run.id === runId ? { ...run, ...updated } : run))
      )
      notify("success", feedbackConfirmationLabel(value, t))
    } catch (error) {
      setRuns((current) =>
        current.map((run) =>
          run.id === runId ? { ...run, feedback: previous } : run
        )
      )
      setSendError(getErrorMessage(error, t))
    } finally {
      setFeedbackPendingRunId(null)
    }
  }

  async function cancelActiveRun(
    runId: string,
    placeholderId: string | null,
    controller: AbortController | null
  ) {
    const ownsRun = () =>
      activeRunIdRef.current === runId &&
      activePlaceholderIdRef.current === placeholderId
    if (streamControllerRef.current === controller) {
      cancelPublicAgentStream(streamControllerRef)
    }
    if (!token) {
      if (ownsRun()) {
        activeRunIdRef.current = null
        activePlaceholderIdRef.current = null
        cancelRequestedRef.current = false
        setIsSending(false)
      }
      return
    }
    try {
      const cancelled = await cancelPublicAgentRun(agentId, token, runId)
      if (ownsRun()) {
        setRuns((current) =>
          mergePublicRunEvent(
            current,
            cancelled.id,
            { type: "error", run: cancelled },
            placeholderId ?? cancelled.id
          )
        )
      }
    } catch (error) {
      if (ownsRun()) setSendError(getErrorMessage(error, t))
    } finally {
      if (ownsRun()) {
        activeRunIdRef.current = null
        activePlaceholderIdRef.current = null
        cancelRequestedRef.current = false
        setIsSending(false)
      }
    }
  }

  const { waiting, answerDraft, answerQuestion } = useAgentQuestions(
    runs,
    setRuns,
    sessionInputBusyRef,
    composerApiRef,
    (runId, questionId, answer) => {
      if (!token || projectUnavailable) return
      setSendError(null)
      followOutput()
      return answerPublicAgentQuestion(
        agentId,
        token,
        runId,
        questionId,
        answer
      )
    },
    (error) => setSendError(getErrorMessage(error, t))
  )

  async function handleFollowUp(draftText?: string) {
    const runId = activeRunIdRef.current
    const content = (draftText ?? "").trim()
    if (!token || !runId || !content || sessionInputBusyRef.current) return
    followOutput()

    const previous = sessionInputRef.current
    const input =
      previous?.content === content
        ? previous
        : { input_id: createUuid(), mode: "follow_up" as const, content }
    sessionInputRef.current = input
    sessionInputBusyRef.current = true
    setSendError(null)
    try {
      const queued = await sendPublicAgentSessionInput(
        agentId,
        token,
        runId,
        input
      )
      if (activeRunIdRef.current !== runId) return
      setRuns((current) =>
        current.map((run) =>
          run.id === runId
            ? {
                ...run,
                session_inputs: mergeAgentSessionInputReceipt(
                  run.session_inputs,
                  queued
                ),
              }
            : run
        )
      )
      composerApiRef.current?.clearMatchingDraft(content)
      sessionInputRef.current = null
      notify("success", t("后续任务已排队"))
    } catch (error) {
      if (activeRunIdRef.current === runId) {
        setSendError(getErrorMessage(error, t))
      }
    } finally {
      sessionInputBusyRef.current = false
    }
  }

  async function handleAsk(
    event?: React.FormEvent<HTMLFormElement>,
    suggestedQuestion?: string,
    draftText?: string
  ) {
    event?.preventDefault()
    if (projectUnavailable) {
      setSendError(t("项目已归档或不可访问"))
      return
    }
    if (waiting) return answerDraft(draftText)
    if (isSending) {
      await handleFollowUp(draftText)
      return
    }
    const nextQuestion = (suggestedQuestion ?? draftText ?? "").trim()
    const currentProfile = profile
    if (!nextQuestion || isSending || !token || !currentProfile) return
    followOutput()
    if (!suggestedQuestion) composerApiRef.current?.setDraft("")
    setSendError(null)
    setIsSending(true)
    const controller = new AbortController()
    streamControllerRef.current = controller
    const placeholderId = `pending-${Date.now()}`
    activeRunIdRef.current = null
    activePlaceholderIdRef.current = placeholderId
    cancelRequestedRef.current = false
    const placeholder: ExternalAgentRun = {
      id: placeholderId,
      conversation_id: activeConversationId ?? "",
      question: nextQuestion,
      attachments: suggestedQuestion ? [] : files.map(runAttachmentFromFile),
      status: "queued",
      waiting: { reason: "worker" },
      result: "",
      error: null,
      progress: [],
      created_at: new Date().toISOString(),
      started_at: new Date().toISOString(),
      finished_at: null,
      updated_at: new Date().toISOString(),
    }
    setRuns((current) => [placeholder, ...current])
    let liveRunId = placeholderId
    const askBatcher = createStreamEventBatcher<PublicAgentRunStreamEvent>(
      (streamEvent) =>
        streamEvent.type === "answer_delta" ||
        streamEvent.type === "reasoning_delta" ||
        streamEvent.type === "tool_input_delta",
      (events) => {
        if (streamControllerRef.current !== controller) return
        setRuns((current) =>
          events.reduce(
            (acc, streamEvent) =>
              mergePublicRunEvent(acc, liveRunId, streamEvent, placeholderId),
            current
          )
        )
      }
    )
    controller.signal.addEventListener("abort", () => askBatcher.cancel(), {
      once: true,
    })
    try {
      const uploaded =
        !suggestedQuestion && files.length
          ? await uploadPublicAgentFiles(agentId, token, files)
          : []
      let conversationIdForRun = activeConversationId
      if (!conversationIdForRun && currentProjectId) {
        if (!currentProject || currentProject.archived)
          throw new Error(t("项目已归档或不可访问"))
        const conversation = await createProjectConversation(
          agentId,
          token,
          currentProjectId
        )
        conversationIdForRun = conversation.conversation_id
      }
      await streamPublicAgentRun(
        agentId,
        token,
        nextQuestion,
        (streamEvent) => {
          if (streamControllerRef.current !== controller) return
          if (streamEvent.type === "run") {
            liveRunId = streamEvent.run.id
            activeRunIdRef.current = streamEvent.run.id
            if (!activeConversationId) {
              setActiveConversationId(streamEvent.run.conversation_id)
              window.history.replaceState(
                null,
                "",
                publicChatUrl(
                  agentId,
                  streamEvent.run.conversation_id,
                  currentProjectId
                )
              )
            }
            if (cancelRequestedRef.current) {
              cancelRequestedRef.current = false
              void cancelActiveRun(
                streamEvent.run.id,
                placeholderId,
                controller
              )
            }
          }
          askBatcher.push(streamEvent)
          if (streamEvent.type === "approval_required") {
            void loadRunToolCalls(liveRunId, controller)
          }
          if (streamEvent.type === "complete" || streamEvent.type === "error") {
            setToolCallsByRun((current) => {
              const next = { ...current }
              delete next[liveRunId]
              return next
            })
          }
        },
        controller.signal,
        conversationIdForRun,
        uploaded.map((item) => item.id),
        approvalMode,
        { fromSuggestion: Boolean(suggestedQuestion) }
      )
      askBatcher.flushNow()
      if (!suggestedQuestion) setFiles([])
      await refreshConversations()
    } catch (error) {
      askBatcher.flushNow()
      if (!controller.signal.aborted) {
        const message = getErrorMessage(error, t)
        setRuns((current) =>
          current.map((run) =>
            run.id === placeholderId
              ? { ...run, status: "failed", error: message }
              : run
          )
        )
      }
    } finally {
      if (streamControllerRef.current === controller) {
        streamControllerRef.current = null
        activeRunIdRef.current = null
        activePlaceholderIdRef.current = null
        cancelRequestedRef.current = false
        setIsSending(false)
      }
    }
  }

  const actionHandlersRef = React.useRef({
    cancelActiveRun,
    handleAsk,
    handleRegenerateRun,
    handleRunFeedback,
    handleToolCallDecision,
  })
  React.useLayoutEffect(() => {
    actionHandlersRef.current = {
      cancelActiveRun,
      handleAsk,
      handleRegenerateRun,
      handleRunFeedback,
      handleToolCallDecision,
    }
  })

  const handleCancelAskCallback = React.useCallback(() => {
    const controller = streamControllerRef.current
    const runId = activeRunIdRef.current
    cancelRequestedRef.current = true
    if (!runId) return
    cancelRequestedRef.current = false
    void actionHandlersRef.current.cancelActiveRun(
      runId,
      activePlaceholderIdRef.current,
      controller
    )
  }, [])

  const handleStartEditRun = React.useCallback(
    (runId: string, value: string) => {
      setEditingRunId(runId)
      setEditDraft(value)
    },
    []
  )
  const handleCancelEditRun = React.useCallback(() => {
    setEditingRunId(null)
    setEditDraft("")
  }, [])
  const handleClearSendError = React.useCallback(() => {
    setSendError(null)
  }, [])
  const handleSubmitDraft = React.useCallback((draftText: string) => {
    void actionHandlersRef.current.handleAsk(undefined, undefined, draftText)
  }, [])
  const handleSelectSuggestion = React.useCallback((suggested: string) => {
    void actionHandlersRef.current.handleAsk(undefined, suggested)
  }, [])
  const handleTurnRegenerate = React.useCallback(
    (runId: string, goal?: string) => {
      void actionHandlersRef.current.handleRegenerateRun(runId, goal)
    },
    []
  )
  const handleTurnFeedback = React.useCallback(
    (runId: string, value: "positive" | "negative" | null) => {
      void actionHandlersRef.current.handleRunFeedback(runId, value)
    },
    []
  )
  const handleTurnToolCallDecision = React.useCallback(
    (runId: string, callId: string, decision: "approve" | "reject") => {
      void actionHandlersRef.current.handleToolCallDecision(
        runId,
        callId,
        decision
      )
    },
    []
  )

  if (isInitializing) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-muted/30 text-sm text-muted-foreground">
        <LoaderCircleIcon className="mr-2 size-4 animate-spin" />
        {t("正在加载")}
      </main>
    )
  }

  if (fatalError || !profile) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-muted/30 p-6">
        <div className="max-w-md text-center">
          <span className="mx-auto flex size-12 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
            <CircleAlertIcon className="size-5" />
          </span>
          <h1 className="mt-4 text-lg font-semibold">
            {t("无法打开公开对话")}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {fatalError ?? t("此 Agent 未发布或不可访问。")}
          </p>
        </div>
      </main>
    )
  }

  const visibleRuns = [...runs].reverse()
  const latestRun = visibleRuns.at(-1)
  const isEmptyConversation = !isRunsLoading && visibleRuns.length === 0
  const historyProps = {
    profile,
    conversations,
    activeConversationId,
    onNew: () => startNewConversation(null),
    projects: projectData.projects,
    activeProjectId: currentProjectId,
    onCreateProject: () => setCreateProjectOpen(true),
    onSelectProject: (projectId: string) => startNewConversation(projectId),
    onEditProject: (project: ChatProject, opener: HTMLButtonElement) => {
      projectSettingsRef.current = opener
      setEditingProjectId(project.id)
      setIsHistoryOpen(false)
    },
    onToggleArchiveProject: handleToggleArchiveProject,
    onDissolveProject: handleDissolveProject,
    onMove: handleMoveConversation,
    projectBusy,
    projectsPending: !projectData.loaded && !projectData.error,
    projectsError: projectData.error,
    onRetryProjects: projectData.retry,
    onSelect: selectConversation,
    onDelete: handleDeleteConversation,
    deletingConversationId,
    onExport: handleExportConversation,
    exportingConversationId,
  }

  return (
    <AgentArtifactPreviewContext value={artifactPreview}>
      <main
        className="grid h-dvh min-h-0 overflow-hidden bg-muted/20 lg:h-svh lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)]"
        style={viewportStyle}
      >
        <aside className="hidden min-h-0 border-r lg:block">
          <ConversationHistory {...historyProps} />
        </aside>

        <div className="flex min-h-0 min-w-0">
          <section
            className={`${hasArtifactPreview ? "hidden md:flex md:flex-[2]" : "flex"} min-h-0 min-w-0 flex-1 flex-col`}
          >
            <header className="flex min-h-16 shrink-0 items-center gap-2 border-b bg-background/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur sm:gap-3 sm:px-6">
              <Button
                ref={historyButtonRef}
                type="button"
                variant="ghost"
                size="icon"
                className="lg:hidden"
                aria-label={t("打开历史记录")}
                title={t("打开历史记录")}
                onClick={() => setIsHistoryOpen(true)}
              >
                <MenuIcon />
              </Button>
              <span className="hidden size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground sm:flex">
                <BotIcon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-sm font-semibold">
                  {currentProject?.name ?? profile.name}
                </h1>
                <p className="truncate text-xs text-muted-foreground">
                  {currentProject
                    ? profile.name
                    : profile.description || t("公开对话")}
                </p>
              </div>
            </header>

            <div
              className={`flex min-h-0 flex-1 flex-col ${isEmptyConversation ? "overflow-y-auto overscroll-contain" : ""}`}
            >
              <div
                ref={scrollRef}
                className={
                  isEmptyConversation
                    ? "mt-auto shrink-0"
                    : "min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
                }
              >
                <div
                  className={`mx-auto flex min-h-full w-full max-w-5xl flex-col px-3 py-4 2xl:max-w-6xl ${hasArtifactPreview ? "sm:px-4" : "sm:px-8 sm:py-8"}`}
                >
                  {isRunsLoading ? (
                    <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                      <LoaderCircleIcon className="mr-2 size-4 animate-spin" />
                      {t("正在加载")}
                    </div>
                  ) : visibleRuns.length === 0 ? (
                    <div className="flex flex-1 flex-col items-center justify-center text-center">
                      <span className="flex size-14 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
                        <BotIcon className="size-6" />
                      </span>
                      <h2 className="mt-4 text-base font-semibold">
                        {t("开始新对话")}
                      </h2>
                      <p className="mt-2 max-w-md text-sm leading-6 whitespace-pre-wrap text-muted-foreground">
                        {profile.description ||
                          t("输入问题，Agent 会为你生成回答。")}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-6 sm:space-y-8">
                      {visibleRuns.map((run, index) => {
                        const isEditing = editingRunId === run.id
                        return (
                          <PublicRunTurn
                            key={run.id}
                            run={run}
                            toolCalls={
                              isTerminalRunStatus(run.status)
                                ? EMPTY_TOOL_CALLS
                                : (toolCallsByRun[run.id] ?? EMPTY_TOOL_CALLS)
                            }
                            resolvingCallId={
                              resolvingCallId?.startsWith(`${run.id}:`)
                                ? resolvingCallId
                                : null
                            }
                            isEditing={isEditing}
                            editDraft={isEditing ? editDraft : ""}
                            canEdit={
                              !projectUnavailable &&
                              index === visibleRuns.length - 1 &&
                              run.status === "succeeded"
                            }
                            showSuggestions={index === visibleRuns.length - 1}
                            isSending={isSending}
                            isRunsLoading={isRunsLoading}
                            isRegenerating={regeneratingRunId === run.id}
                            hasAnyRegenerating={Boolean(regeneratingRunId)}
                            isFeedbackPending={feedbackPendingRunId === run.id}
                            projectUnavailable={projectUnavailable}
                            isReadingFiles={fileDrop.isReadingFiles}
                            onStartEdit={handleStartEditRun}
                            onCancelEdit={handleCancelEditRun}
                            onEditDraftChange={setEditDraft}
                            onRegenerateRun={handleTurnRegenerate}
                            onRunFeedback={handleTurnFeedback}
                            onAnswer={answerQuestion}
                            onToolCallDecision={handleTurnToolCallDecision}
                            onSelectSuggestion={handleSelectSuggestion}
                            t={t}
                          />
                        )
                      })}
                      {token && latestRun && !currentProjectId ? (
                        <InterestSuggestionPrompt
                          publicAgentId={agentId}
                          token={token}
                          runId={latestRun.id}
                          runStatus={latestRun.status}
                        />
                      ) : null}
                    </div>
                  )}
                </div>
              </div>

              <div
                className={`shrink-0 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:p-4 sm:pb-[max(1rem,env(safe-area-inset-bottom))] ${isEmptyConversation ? "mb-auto" : "border-t bg-background"}`}
              >
                {projectUnavailable ? (
                  <p
                    role="status"
                    className="mx-auto mb-2 max-w-3xl text-xs text-muted-foreground"
                  >
                    {currentProject?.archived
                      ? t("项目已归档，请先恢复项目")
                      : projectData.loaded || projectData.error
                        ? t("项目不存在或不可访问")
                        : t("正在加载")}
                  </p>
                ) : null}
                {sendError ? (
                  <p
                    role="alert"
                    className="mx-auto mb-2 max-w-3xl text-xs text-destructive"
                  >
                    {sendError}
                  </p>
                ) : null}
                <PublicAgentComposer
                  composerApiRef={composerApiRef}
                  files={files}
                  setFiles={setFiles}
                  answering={!!waiting}
                  isSending={isSending || !!waiting}
                  isRunsLoading={isRunsLoading}
                  isReadingFiles={fileDrop.isReadingFiles}
                  projectUnavailable={projectUnavailable}
                  approvalMode={approvalMode}
                  onApprovalModeChange={setApprovalMode}
                  onDrop={fileDrop.onDrop}
                  onClearSendError={handleClearSendError}
                  onSubmitDraft={handleSubmitDraft}
                  onCancelAsk={handleCancelAskCallback}
                  t={t}
                />
              </div>
            </div>
          </section>
          <AgentArtifactPreviewPanel headerClassName="md:min-h-16 md:pt-[env(safe-area-inset-top)] md:pb-0" />
        </div>

        <Dialog open={isHistoryOpen} onOpenChange={setIsHistoryOpen}>
          <DialogContent
            side="right"
            className="flex h-full min-h-0 flex-col gap-0 overflow-hidden p-0 max-sm:max-w-none lg:hidden"
          >
            <DialogHeader className="sr-only">
              <DialogTitle>{t("历史记录")}</DialogTitle>
              <DialogDescription>{t("选择或新建对话")}</DialogDescription>
            </DialogHeader>
            <ConversationHistory
              {...historyProps}
              onClose={() => setIsHistoryOpen(false)}
            />
          </DialogContent>
        </Dialog>
        {editingProject && token ? (
          <EditChatProjectDialog
            key={editingProject.id}
            project={editingProject}
            agentId={agentId}
            token={token}
            onClose={() => setEditingProjectId(null)}
            onSave={handleSaveProject}
            onMessage={notify}
            onReturnFocus={() => {
              const opener = projectSettingsRef.current?.isConnected
                ? projectSettingsRef.current
                : historyButtonRef.current
              opener?.focus({ preventScroll: true })
            }}
            onPreview={(artifact, opener) => {
              artifactPreview.open(
                artifact,
                (projectSettingsRef.current?.isConnected
                  ? projectSettingsRef.current
                  : historyButtonRef.current) ?? opener
              )
              setEditingProjectId(null)
            }}
          />
        ) : null}
        {token ? (
          <CreateChatProjectDialog
            open={createProjectOpen}
            onOpenChange={setCreateProjectOpen}
            agentId={agentId}
            token={token}
            onCreated={(project) => {
              projectData.setProjects((current) => [project, ...current])
              startNewConversation(project.id)
              setIsHistoryOpen(false)
              notify("success", t("项目已创建"))
            }}
          />
        ) : null}
        {confirmDialog}
      </main>
    </AgentArtifactPreviewContext>
  )
}
