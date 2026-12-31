"use client"
import { AgentAppearanceContext, AgentAvatarImage, AgentChatIcon } from "./agent-chat-icon"
import { getAgentAvatar } from "@/lib/api/agents"
import { chatAccentStyle } from "@/lib/embed-color"
import { getErrorMessage } from "@/lib/errors"
import { AgentChatTurn } from "./agent-chat-turn"
import {
  AgentConversationStarters,
  AgentConversationWelcome,
} from "./agent-conversation-starters"
import type { AnswerQuestion } from "./agent-questions"
import { pendingQuestion as awaitingQuestion } from "@/lib/agent-questions"
import { agentCallKey, agentProcessKey } from "@/lib/agent-process-stream"
import { isTerminalRunStatus } from "@/lib/run-state"

import { ConversationTurnWindow } from "./conversation-turn-window"

import type { AccessToken } from "@/lib/api-client"

import * as React from "react"
import { useAutoFollowScroll } from "@/lib/use-auto-follow-scroll"
import { LazyModelIcon as ModelIcon } from "@/components/llm/lazy-model-icon"
import {
  ArrowLeftIcon,
  DatabaseIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  RocketIcon,
  SaveIcon,
  Trash2Icon,
  WrenchIcon,
} from "lucide-react"
import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"

import { InterestSuggestionPrompt } from "@/components/agents/interest-suggestion-prompt"
import {
  AgentChatComposer,
  type AgentChatComposerApi,
} from "@/components/agents/agent-chat-composer"
import { useAgentFileDrop } from "@/components/agents/use-agent-file-drop"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import { ResourceCardIcon } from "@/components/ui/resource-card"
import type { TFunction } from "@/i18n"
import type { AgentDetailView } from "@/lib/agent-views"
import type {
  Agent,
  AgentApprovalMode,
  AgentIntegrationSelection,
  AgentPublicationScope,
  AgentRun,
  AgentToolCall,
} from "@/lib/api/agents"
import type { AgentSkill } from "@/lib/api/agent-skills"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { ToolSummary } from "@/lib/api/tools"
import { splitAgentSessionEvents } from "@/lib/agent-session-handoff"
import { isRegularAgentTool } from "@/lib/tool-visibility"
import { toolBindingGroups } from "@/lib/tool-groups"

import { AgentPublicationDialog } from "./agent-publication-dialog"
import { AgentConfigFields } from "./agent-config-fields"
import { appendAttachmentFiles } from "./agent-attachment-list"
import {
  AgentManagementPanel,
  agentWorkspaceNavigation,
} from "@/components/agents/agent-management-panels"
import type { AgentFormState } from "./agents-page"
import {
  AgentArtifactPreviewContext,
  useAgentArtifactPreview,
} from "./artifacts/agent-artifact-preview-context"
import { AgentArtifactPreviewPanel } from "./artifacts/agent-artifact-previews"

export { isNearScrollBottom } from "@/lib/use-auto-follow-scroll"

const EMPTY_TOOL_CALLS: AgentToolCall[] = []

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
  composerApiRef?: React.RefObject<AgentChatComposerApi | null>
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
  onPublish: (scope: AgentPublicationScope | null) => Promise<boolean>
  onViewChange: (view: AgentDetailView) => void
  onAsk: (
    event: React.FormEvent<HTMLFormElement>,
    draftText?: string,
    integration?: AgentIntegrationSelection
  ) => void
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
  return agent.has_unpublished_changes ? "republish" : "settings"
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
  const localComposerRef = React.useRef<AgentChatComposerApi | null>(null)
  const composer = composerApiRef ?? localComposerRef
  const [activePanel, setActivePanel] = React.useState<"config" | "preview">(
    "config"
  )
  const [isConfigVisible, setIsConfigVisible] = React.useState(true)
  const appearance = form.interactionConfig.appearance
  const avatarKey = appearance?.avatar_key
  const avatar =
    form.avatarPreview?.avatar_key === avatarKey
      ? form.avatarPreview?.avatar_data
      : undefined
  React.useEffect(() => {
    if (!avatarKey || avatar || activeView !== "settings") return
    const controller = new AbortController()
    void getAgentAvatar(token, workspaceId, agent.id, controller.signal).then(
      (result) => {
        if (controller.signal.aborted || result.avatar_key !== avatarKey) return
        setForm((current) =>
          current.id === agent.id &&
          current.interactionConfig.appearance?.avatar_key === avatarKey
            ? { ...current, avatarPreview: result }
            : current
        )
      },
      (error) => {
        if (!controller.signal.aborted) notify("error", getErrorMessage(error, t))
      }
    )
    return () => controller.abort()
  }, [activeView, agent.id, avatar, avatarKey, notify, setForm, t, token, workspaceId])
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
  const isEmptyConversation =
    !isRunsLoading && visibleRuns.length === 0 && !pendingQuestion
  const { navigationItems, visibleActiveView, currentViewLabel } =
    agentWorkspaceNavigation(activeView, agent.can_edit, t)
  const [publicationOpen, setPublicationOpen] = React.useState(false)
  const publicationAction = agentPublicationAction(agent)
  const publicationLabel = t(
    publicationAction === "settings"
      ? "发布设置"
      : publicationAction === "republish"
        ? "重新发布"
        : "发布"
  )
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

  const workspace = (
    <AgentArtifactPreviewContext
      value={{
        ...artifactPreview,
        open: (...args) => {
          setActivePanel("preview")
          artifactPreview.open(...args)
        },
      }}
    >
      <div className="-mx-(--theme-page-padding) -mt-(--theme-page-padding) flex min-h-[calc(100dvh-3.5rem-1px-6rem)] flex-col overflow-hidden bg-background sm:-mb-6 sm:min-h-[calc(100svh-3.5rem-1px)] lg:h-[calc(100svh-3.5rem-1px)] lg:min-h-0">
        <header className="z-10 flex min-h-16 shrink-0 flex-wrap items-center gap-1 border-b bg-background/95 px-2 py-2 backdrop-blur max-[360px]:gap-0.5 max-[360px]:px-1 sm:gap-3 sm:px-6 sm:py-3">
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
          <ResourceCardIcon tone="violet" className="hidden size-10 sm:flex">
            <AgentChatIcon className="size-5" />
          </ResourceCardIcon>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1 sm:gap-2">
              <h1 className="min-w-0 max-w-full truncate text-base font-semibold">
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
                  {t(agent.publication_scope === "private" ? "私有" : "已发布")}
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
              <DisabledButtonHint
                reason={
                  isPublishing
                    ? t("发布中")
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
                  aria-label={publicationLabel}
                  aria-haspopup="dialog"
                  aria-busy={isPublishing}
                  disabled={isSaving || isPublishing || isDirty || form.avatarUploading}
                  onClick={() => setPublicationOpen(true)}
                >
                  {isPublishing ? (
                    <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
                  ) : (
                    <RocketIcon />
                  )}
                  <span className="hidden sm:inline">{publicationLabel}</span>
                </Button>
              </DisabledButtonHint>
              {publicationOpen ? (
                <AgentPublicationDialog
                  key={agent.id}
                  agent={agent}
                  canManagePublishing={canManagePublishing}
                  pending={isPublishing}
                  onPublish={onPublish}
                  onClose={() => setPublicationOpen(false)}
                  t={t}
                />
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
                      isSaving || form.avatarUploading || !isDirty || !form.name.trim() || !form.modelId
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
                    className={`${hasArtifactPreview ? "hidden" : `${activePanel === "config" ? "flex" : "hidden"} lg:flex ${isConfigVisible ? "lg:w-3/5" : "lg:hidden"}`} min-h-0 w-full min-w-0 flex-col border-r bg-muted/30`}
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
                                return !tool || isRegularAgentTool(tool)
                              }),
                              tools,
                              t
                            ).length + (form.integrations?.length ?? 0)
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
                          readOnly={!agent.can_edit || isSaving}
                          t={t}
                        />
                      </form>
                    </div>
                  </section>

                  <section
                    style={chatAccentStyle(appearance?.primary_color)}
                    className={`${hasArtifactPreview ? artifactPreview.companionClassName : `${activePanel === "preview" ? "flex" : "hidden"} lg:flex`} min-h-[680px] min-w-0 flex-1 flex-col bg-background lg:min-h-0`}
                  >
                    <div className="flex items-center justify-between border-b px-5 py-3">
                      <div className="flex min-w-0 items-center gap-2">
                        {avatar && (
                          <span className="size-9 shrink-0 rounded-lg">
                            <AgentAvatarImage />
                          </span>
                        )}
                        <div>
                          <h2 className="text-sm font-semibold">
                            {t("调试预览")}
                          </h2>
                          <p className="text-xs text-muted-foreground">
                            {t("保存配置后，在这里直接提问。")}
                          </p>
                        </div>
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
                      hidden={isEmptyConversation}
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

                    <div
                      className={
                        isEmptyConversation
                          ? "my-auto min-h-0 overflow-y-auto p-4"
                          : "shrink-0 bg-background p-2 sm:p-4"
                      }
                    >
                      {isEmptyConversation && (
                        <AgentConversationWelcome compact />
                      )}
                      <AgentChatComposer
                        key={`${workspaceId}:${agent.id}`}
                        mode="debug"
                        contextTarget={{
                          agentId: agent.id,
                          workspaceId,
                          token,
                          conversationId: runs[0]?.conversation_id,
                        }}
                        integrations={agent.integrations}
                        integrationWorkspaceId={workspaceId}
                        modelName={selectedModel?.name}
                        isEmptyConversation={isEmptyConversation}
                        controlledQuestion={question}
                        onControlledQuestionChange={setQuestion}
                        composerApiRef={composer}
                        speech={
                          form.interactionConfig.stt_model_id &&
                          form.interactionConfig.stt_type === "RECORDING"
                            ? {token, workspaceId, agentId: agent.id, conversation: runs[0]?.conversation_id ?? ""}
                            : undefined
                        }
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
                        isSending={isAsking}
                        isDirty={isDirty}
                        isRunsLoading={isRunsLoading}
                        agentStatus={agent.status}
                        followOutput={followOutput}
                        onAsk={onAsk}
                        onCancelAsk={onCancelAsk}
                        t={t}
                      />
                      {isEmptyConversation && (
                        <AgentConversationStarters
                          value={form.interactionConfig}
                          disabled={
                            isDirty || isAsking || agent.status !== "active"
                          }
                          onSelect={(prompt) =>
                            composer.current?.prefillDraft(prompt)
                          }
                        />
                      )}
                    </div>
                  </section>
                  <AgentArtifactPreviewPanel />
                </div>
              </>
            ) : (
              <AgentManagementPanel
                view={visibleActiveView}
                agent={agent}
                token={token}
                workspaceId={workspaceId}
                canManagePublishing={canManagePublishing}
                t={t}
                notify={notify}
              />
            )}
          </div>
        </div>
      </div>
    </AgentArtifactPreviewContext>
  )
  return (
    <AgentAppearanceContext value={{ appearance, avatar }}>
      {workspace}
    </AgentAppearanceContext>
  )
}
