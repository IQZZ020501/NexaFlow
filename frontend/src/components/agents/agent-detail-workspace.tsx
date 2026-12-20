"use client"
import { AgentChatTurn } from "./agent-chat-turn"
import type { AnswerQuestion } from "./agent-questions"
import { pendingQuestion as awaitingQuestion } from "@/lib/agent-questions"
import { agentCallKey, agentProcessKey } from "@/lib/agent-process-stream"
import { isTerminalRunStatus } from "@/lib/run-state"

import { ConversationTurnWindow } from "./conversation-turn-window"

import type { AccessToken } from "@/lib/api-client"

import * as React from "react"
import dynamic from "next/dynamic"
import { useAutoFollowScroll } from "@/lib/use-auto-follow-scroll"
import { LazyModelIcon as ModelIcon } from "@/components/llm/lazy-model-icon"
import {
  ArrowLeftIcon,
  BotIcon,
  DatabaseIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  ChartNoAxesColumnIcon,
  LayoutDashboardIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  RocketIcon,
  SaveIcon,
  ScrollTextIcon,
  SettingsIcon,
  Trash2Icon,
  Undo2Icon,
  UsersIcon,
  WrenchIcon,
} from "lucide-react"
import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"

import { InterestSuggestionPrompt } from "@/components/agents/interest-suggestion-prompt"
import { AgentApprovalModeMenu } from "@/components/agents/agent-approval-mode-menu"
import { AgentChatSubmitButton } from "@/components/agents/agent-chat-submit-button"
import {
  AgentPromptBar,
  AgentPromptInput,
} from "@/components/agents/agent-prompt-bar"
import { AgentFilePicker } from "@/components/agents/agent-file-picker"
import { useAgentFileDrop } from "@/components/agents/use-agent-file-drop"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
import { isRegularTool } from "@/lib/tool-visibility"
import { toolBindingGroups } from "@/lib/tool-groups"

import { AgentConfigFields } from "./agent-config-fields"
import {
  appendAttachmentFiles,
  AgentAttachmentList,
  transferredFiles,
} from "./agent-attachment-list"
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
  const visibleTimelines = timelineSegments.map((timeline) =>
    visibleProcessTimeline(timeline, inlineCallStates)
  )
  const inlineToolCalls = terminal
    ? EMPTY_TOOL_CALLS
    : unrenderedAgentToolCalls(
        // Approval receipts can remain stale after a follow-up starts. A tool
        // rendered in an earlier answer must not reappear in the current one.
        visibleTimelines.flat(),
        toolCalls
      )
  const segments = timelineSegments.map((timeline, index) => ({
    events: timeline.map(({ event }) => event),
    visible: visibleTimelines[index].map(({ event }) => event),
  }))
  const [editDraft, setEditDraft] = React.useState<string | null>(null)
  return (
    <AgentChatTurn
      inConsole
      run={run}
      segments={segments}
      inline={{ calls: inlineToolCalls, resolvingCallId, onToolCallDecision }}
      editDraft={editDraft}
      canEdit={editable}
      regenerateDisabled={regenerateDisabled || Boolean(regeneratingRunId)}
      suggestionsDisabled={suggestionsDisabled}
      isRegenerating={regeneratingRunId === run.id}
      isFeedbackPending={feedbackPendingRunId === run.id}
      onStartEdit={() => setEditDraft(run.goal)}
      onCancelEdit={() => setEditDraft(null)}
      onEditDraftChange={setEditDraft}
      onRegenerateRun={(id, goal) => {
        onRegenerateRun?.(id, goal)
        if (goal) setEditDraft(null)
      }}
      onRunFeedback={onRunFeedback}
      onAnswer={onAnswer}
      onSelectSuggestion={onSuggestedQuestion}
      t={t}
    />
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
                      className="relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-muted/20"
                    >
                      <div
                        className={`mx-auto flex min-h-full w-full max-w-5xl flex-col px-3 py-4 2xl:max-w-6xl ${hasArtifactPreview ? "sm:px-4" : "sm:px-8 sm:py-8"}`}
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
                          <div className="space-y-6 sm:space-y-8">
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
