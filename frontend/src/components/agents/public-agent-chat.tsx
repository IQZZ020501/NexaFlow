"use client"
import { AgentAppearanceContext, AgentAvatarImage } from "./agent-chat-icon"
import { chatAccentStyle } from "@/lib/embed-color"
import { AgentChatTurn } from "./agent-chat-turn"
import {
  AgentConversationStarters,
  AgentConversationWelcome,
} from "./agent-conversation-starters"
import { useAgentQuestions, type AnswerQuestion } from "./agent-questions"

import * as React from "react"
import { mergeRunWaiting, resumeRunFromEvent } from "@/lib/run-waiting"
import { createUuid } from "@/lib/uuid"
import { useAutoFollowScroll } from "@/lib/use-auto-follow-scroll"
import {
  useConversationHistory,
  withActiveConversation,
} from "@/components/apps/conversation-activity"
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
import { hasOlderQuestions, mergeAgentQuestion } from "@/lib/agent-questions"
import { isStaleRunSnapshot, isTerminalRunStatus } from "@/lib/run-state"
import {
  applyToolDecision,
  mergeToolCallApprovals,
} from "@/lib/agent-tool-approval"
import {
  includesAgentProcessDelta,
  mergeAgentProcessEvent,
  mergeAgentProcessSnapshot,
} from "@/lib/agent-process-stream"
import { useRouter } from "next/navigation"
import { CircleAlertIcon, LoaderCircleIcon, MenuIcon } from "lucide-react"

import { feedbackConfirmationLabel } from "@/components/app/run-action-bar"
import {
  AgentChatComposer,
  type AgentChatComposerApi,
} from "@/components/agents/agent-chat-composer"
import { InterestSuggestionPrompt } from "@/components/agents/interest-suggestion-prompt"
import { useAgentFileDrop } from "@/components/agents/use-agent-file-drop"
import { isPastedTextUpload } from "@/lib/agent-upload"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { WeixinDialog } from "@/components/tools/weixin-dialog"
import { Button } from "@/components/ui/button"
import {
  appendAttachmentFiles,
  runAttachmentFromFile,
} from "@/components/agents/agent-attachment-list"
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
import type {
  AgentApprovalMode,
  AgentIntegrationSelection,
  AgentToolCall,
} from "@/lib/api/agents"
import {
  cancelPublicAgentRun,
  initializePublicAgent,
  deletePublicAgentConversation,
  listPublicAgentConversations,
  updatePublicAgentConversation,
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

type PublicAgentChatProps = {
  agentId: string
  initialConversationId?: string | null
  initialProjectId?: string | null
  initialProfile?: PublicAgentProfile | null
}

export { hasPublicToolDetails, publicToolName } from "./agent-execution-process"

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

export function splitPublicRunProgress(run: ExternalAgentRun) {
  return splitAgentSessionEvents(
    run.progress,
    run.session_inputs,
    (event) => event.type === "answer"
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
    "awaiting_child",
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

const PublicRunTurn = React.memo(function PublicRunTurn({
  agentId,
  workspaceId,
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
  agentId: string
  workspaceId?: string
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
  const segments = progressSegments.map((events, index) => ({
    events,
    visible:
      index < progressSegments.length - 1
        ? events
        : visiblePublicToolProgress(events, toolCalls),
  }))
  const regenerateDisabled =
    projectUnavailable || isSending || isRunsLoading || hasAnyRegenerating
  return (
    <AgentChatTurn
      agentId={agentId}
      workspaceId={workspaceId}
      run={run}
      segments={segments}
      inline={{
        calls: unrenderedPublicToolCalls(run.progress, toolCalls),
        resolvingCallId,
        onToolCallDecision,
      }}
      editDraft={isEditing ? editDraft : null}
      canEdit={canEdit}
      regenerateDisabled={regenerateDisabled}
      suggestionsDisabled={regenerateDisabled || isReadingFiles}
      isRegenerating={isRegenerating}
      isFeedbackPending={isFeedbackPending}
      onStartEdit={onStartEdit}
      onCancelEdit={onCancelEdit}
      onEditDraftChange={onEditDraftChange}
      onRegenerateRun={onRegenerateRun}
      onRunFeedback={onRunFeedback}
      onAnswer={onAnswer}
      onSelectSuggestion={showSuggestions ? onSelectSuggestion : undefined}
      t={t}
    />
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
  const [activeConversationId, setActiveConversationId] = React.useState<
    string | null
  >(initialConversationId)
  const {
    conversations,
    setConversations,
    rememberConversation,
    refreshConversations,
    updateConversation,
    markRead,
  } = useConversationHistory(
    agentId,
    token,
    activeConversationId,
    listPublicAgentConversations,
    updatePublicAgentConversation
  )
  const artifactPreview = useAgentArtifactPreview(
    `${agentId}:${activeConversationId ?? ""}`
  )
  const contextTarget = React.useMemo(
    () => token
      ? { agentId, token, conversationId: activeConversationId, conversations }
      : undefined,
    [agentId, token, activeConversationId, conversations]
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
  const composerApiRef = React.useRef<AgentChatComposerApi | null>(null)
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
  const [weixinDialog, setWeixinDialog] = React.useState<{
    trigger: HTMLButtonElement
    agentId: string
    getToken: typeof getToken
  } | null>(null)
  const openWeixin = React.useCallback(
    (trigger: HTMLButtonElement) =>
      setWeixinDialog({ trigger, agentId, getToken }),
    [agentId, getToken]
  )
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
  }, [agentId, hasToken, isSessionRestored, setConversations])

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
                  run.status === "awaiting_child" ||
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
                "awaiting_child",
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
                if (current) void refreshConversations().catch(() => undefined)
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

  function currentConversation(placeholderId?: string | null) {
    const run =
      runs.find((item) => !isTerminalRunStatus(item.status)) ?? runs[0]
    if (!run || run.id === placeholderId) return
    return {
      conversation_id: run.conversation_id,
      project_id: currentProjectId,
      question: run.question,
      result: run.result,
      status: run.status,
      run_count: runs.length,
      created_at: run.created_at,
      updated_at: run.updated_at,
    }
  }

  function leaveConversation() {
    composerApiRef.current?.clearContext()
    const current = currentConversation(activePlaceholderIdRef.current)
    if (current) rememberConversation(current)
    cancelPublicAgentStream(streamControllerRef)
    activeRunIdRef.current = null
    activePlaceholderIdRef.current = null
    cancelRequestedRef.current = false
    sessionInputBusyRef.current = false
    sessionInputRef.current = null
  }

  function selectConversation(conversationId: string) {
    if (conversationId === activeConversationId) {
      setIsHistoryOpen(false)
      return
    }
    leaveConversation()
    markRead(conversationId)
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
    leaveConversation()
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
        conversation?.title ||
          conversation?.question ||
          profile?.name ||
          t("对话记录"),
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
    setSendError(null)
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
          if (
            event.type === "error" ||
            (event.type === "complete" && event.run.status === "failed")
          ) {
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
    (runId, questionId, answer, generation) => {
      if (!token || projectUnavailable) return
      setSendError(null)
      followOutput()
      return answerPublicAgentQuestion(
        agentId,
        token,
        runId,
        questionId,
        answer,
        generation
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
    draftText?: string,
    integration?: AgentIntegrationSelection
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
    const outgoingFiles = suggestedQuestion ? [] : files
    const currentProfile = profile
    if (!nextQuestion && !outgoingFiles.some(isPastedTextUpload)) return
    if (isSending || !token || !currentProfile) return
    followOutput()
    const context = suggestedQuestion ? undefined : composerApiRef.current?.getContext()
    if (!suggestedQuestion) {
      composerApiRef.current?.setDraft("")
      setFiles([])
    }
    setSendError(null)
    setIsSending(true)
    const controller = new AbortController()
    streamControllerRef.current = controller
    const placeholderId = `pending-${Date.now()}`
    activeRunIdRef.current = null
    activePlaceholderIdRef.current = placeholderId
    cancelRequestedRef.current = false
    const placeholder: ExternalAgentRun = {
      ...context,
      id: placeholderId,
      conversation_id: activeConversationId ?? "",
      question: nextQuestion,
      attachments: outgoingFiles.map(runAttachmentFromFile),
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
      const uploaded = outgoingFiles.length
        ? await uploadPublicAgentFiles(agentId, token, outgoingFiles)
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
        { fromSuggestion: Boolean(suggestedQuestion), integration, context }
      )
      askBatcher.flushNow()
      if (controller.signal.aborted) return
      // The completed answer is interactive even while history catches up.
      void refreshConversations().catch(() => undefined)
    } catch (error) {
      askBatcher.flushNow()
      if (
        !controller.signal.aborted &&
        streamControllerRef.current === controller
      ) {
        if (liveRunId === placeholderId && (integration || context)) {
          composerApiRef.current?.setDraft(nextQuestion, integration, context)
        }
        if (liveRunId === placeholderId && outgoingFiles.length) {
          setFiles((current) => [...outgoingFiles, ...current])
        }
        const message = getErrorMessage(error, t)
        if (liveRunId === placeholderId && context) {
          setSendError(message)
          setRuns((current) => current.filter((run) => run.id !== placeholderId))
          return
        }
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
  const handleSubmitDraft = React.useCallback(
    (draftText: string, integration?: AgentIntegrationSelection) => {
      void actionHandlersRef.current.handleAsk(
        undefined,
        undefined,
        draftText,
        integration
      )
    },
    []
  )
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
            {t("无法打开 Agent 对话")}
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
  const appearance = profile.interaction_config.appearance
  const headerDescription = currentProject ? profile.name : profile.description
  const weixinWorkspaceId = profile.id === agentId ? profile.workspace_id : null
  const compactHeader =
    isEmptyConversation && !currentProjectId && !headerDescription
  const historyProps = {
    profile,
    conversations: withActiveConversation(
      conversations,
      activeConversationId,
      currentConversation()
    ),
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
    onUpdate: updateConversation,
    onDelete: handleDeleteConversation,
    deletingConversationId,
    onExport: handleExportConversation,
    exportingConversationId,
  }

  const chat = (
    <AgentArtifactPreviewContext value={artifactPreview}>
      <main
        className="grid h-dvh min-h-0 overflow-hidden bg-muted/20 lg:h-svh lg:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[280px_minmax(0,1fr)]"
        style={{ ...viewportStyle, ...chatAccentStyle(appearance?.primary_color) }}
      >
        <aside className="hidden min-h-0 border-r lg:block">
          <ConversationHistory {...historyProps} />
        </aside>

        <div className="flex min-h-0 min-w-0">
          <section
            className={`${hasArtifactPreview ? artifactPreview.companionClassName : "flex"} min-h-0 min-w-0 flex-1 flex-col`}
          >
            <header
              className={`flex min-h-16 shrink-0 items-center gap-2 border-b bg-background/95 px-3 pt-[env(safe-area-inset-top)] backdrop-blur sm:gap-3 sm:px-6 ${compactHeader ? "lg:sr-only" : ""}`}
            >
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
              <span
                className={`hidden size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground ${isEmptyConversation ? "sm:max-lg:flex" : "sm:flex"}`}
              >
                <AgentAvatarImage />
              </span>
              <div className="min-w-0 flex-1">
                <h1 className="truncate text-sm font-semibold">
                  {currentProject?.name ?? profile.name}
                </h1>
                <p className="truncate text-xs text-muted-foreground">
                  {headerDescription || t("Agent 对话")}
                </p>
              </div>
            </header>

            <div
              className={`flex min-h-0 flex-1 flex-col ${isEmptyConversation ? "overflow-y-auto overscroll-contain" : ""}`}
            >
              <div
                ref={scrollRef}
                hidden={isEmptyConversation}
                className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
              >
                <div
                  className={`mx-auto flex min-h-full w-full max-w-5xl flex-col px-3 py-4 2xl:max-w-6xl ${hasArtifactPreview ? "sm:px-4" : "sm:px-8 sm:py-8"}`}
                >
                  {isRunsLoading ? (
                    <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                      <LoaderCircleIcon className="mr-2 size-4 animate-spin" />
                      {t("正在加载")}
                    </div>
                  ) : (
                    <div className="space-y-6 sm:space-y-8">
                      {visibleRuns.map((run, index) => {
                        const isEditing = editingRunId === run.id
                        return (
                          <PublicRunTurn
                            key={run.id}
                            agentId={agentId}
                            workspaceId={
                              profile.id === agentId ? profile.workspace_id : undefined
                            }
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
                className={
                  isEmptyConversation
                    ? "my-auto shrink-0 px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-8"
                    : "shrink-0 border-t bg-background p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:p-4 sm:pb-[max(1rem,env(safe-area-inset-bottom))]"
                }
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
                {isEmptyConversation && <AgentConversationWelcome />}
                <AgentChatComposer
                  key={agentId}
                  mode="public"
                  contextTarget={contextTarget}
                  integrations={profile.integrations}
                  integrationWorkspaceId={profile.workspace_id}
                  onConnectWeixin={
                    token && weixinWorkspaceId ? openWeixin : undefined
                  }
                  modelName={profile.model_name}
                  isEmptyConversation={isEmptyConversation}
                  speech={
                    token && profile.interaction_config.stt_type === "RECORDING"
                      ? {token, agentId, conversation: activeConversationId ?? ""}
                      : undefined
                  }
                  composerApiRef={composerApiRef}
                  files={files}
                  setFiles={setFiles}
                  authorizing={!!waiting?.questions?.at(-1)?.integration}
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
                {isEmptyConversation && (
                  <AgentConversationStarters
                    value={profile.interaction_config}
                    disabled={projectUnavailable || isSending}
                    onSelect={(prompt) => {
                      setSendError(null)
                      composerApiRef.current?.prefillDraft(prompt)
                    }}
                  />
                )}
              </div>
            </div>
          </section>
          <AgentArtifactPreviewPanel headerClassName="md:min-h-16 md:pt-[env(safe-area-inset-top)] md:pb-0" />
        </div>

        {weixinDialog?.agentId === agentId &&
          weixinDialog.getToken === token &&
          weixinWorkspaceId && (
            <WeixinDialog
              token={token}
              workspaceId={weixinWorkspaceId}
              targetAgentId={agentId}
              onClose={() => setWeixinDialog(null)}
              onCloseAutoFocus={(event) => {
                event.preventDefault()
                weixinDialog.trigger.focus({ preventScroll: true })
              }}
            />
          )}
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
  return (
    <AgentAppearanceContext value={{ appearance, avatar: profile.avatar_data }}>
      {chat}
    </AgentAppearanceContext>
  )
}
