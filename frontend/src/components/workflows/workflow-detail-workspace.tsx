"use client"
import { mergeRunWaiting, runWaitingLabel } from "@/lib/run-waiting"

import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import { useAutoFollowScroll } from "@/lib/use-auto-follow-scroll"
import dynamic from "next/dynamic"
import { Tabs } from "radix-ui"
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  CopyIcon,
  HistoryIcon,
  LayoutDashboardIcon,
  LoaderCircleIcon,
  Maximize2Icon,
  Minimize2Icon,
  PaperclipIcon,
  PlayIcon,
  SaveIcon,
  ScrollTextIcon,
  SendIcon,
  SettingsIcon,
  MoreHorizontalIcon,
  Trash2Icon,
  UploadIcon,
  UsersIcon,
  ChartNoAxesColumnIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react"

import { InteractionConfigFields } from "@/components/agents/interaction-config-fields"
import { WorkflowRetrievalSummary } from "./workflow-retrieval-summary"
import { AgentConfigFields } from "@/components/agents/agent-config-fields"
import {
  feedbackConfirmationLabel,
  RunActionBar,
} from "@/components/app/run-action-bar"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import {
  appendAttachmentFiles,
  AgentAttachmentList,
  RunAttachmentCards,
} from "@/components/agents/agent-attachment-list"
import { MarkdownContent } from "@/components/knowledge/markdown-content"
import {
  AgentConversationUsersPanel,
  AgentLogsPanel,
  AgentOverviewPanel,
} from "@/components/agents/agent-management-panels"

const AgentMonitoringPanel = dynamic(
  () =>
    import("@/components/agents/agent-monitoring-panel").then(
      (mod) => mod.AgentMonitoringPanel
    ),
  { ssr: false }
)
import type { AgentFormState } from "@/components/agents/agents-page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import { SpeechInputButton } from "@/components/ui/speech-input-button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { IconButton } from "@/components/ui/icon-button"
import { WorkflowRuntimeForm } from "@/components/workflows/workflow-runtime-form"
import type { TFunction, TranslationKey } from "@/i18n"
import type { AgentDetailView } from "@/lib/agent-views"
import { compareLiveStreamIds, type Agent } from "@/lib/api/agents"
import type { AgentSkill } from "@/lib/api/agent-skills"
import { InlineToolApproval } from "@/components/agents/inline-tool-approval"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { McpServer } from "@/lib/api/mcp"
import type { ToolDetail } from "@/lib/api/tools"
import {
  createWorkflowRun,
  getWorkflowDefinition,
  listWorkflowNodeExecutions,
  listWorkflowRuns,
  listWorkflowVersions,
  observeWorkflowRun,
  resolveWorkflowToolApproval,
  regenerateWorkflowRun,
  publishWorkflow,
  restoreWorkflowVersion,
  submitWorkflowForm,
  setWorkflowRunFeedback,
  updateWorkflowDefinition,
  uploadWorkflowFiles,
  type WorkflowDefinition,
  type WorkflowGraph,
  type WorkflowNodeExecution,
  type WorkflowRun,
  type WorkflowRunStreamEvent,
  type WorkflowVersion,
} from "@/lib/api/workflows"
import { workflowSpeechText } from "@/lib/browser-tts"
import { copyText } from "@/lib/clipboard"
import { APP_TIME_ZONE } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { acceptedUploadExtensions } from "@/lib/interaction-config"
import {
  selectWorkflowRunTarget,
  workflowErrorMessage,
  workflowExecutionNodeLabel,
  workflowGraphSignature,
} from "@/lib/workflows/graph"
import {
  sameWorkflowContent,
  workflowErrorNode,
  workflowNodeErrors,
} from "@/lib/workflows/validation"
import { cn } from "@/lib/utils"

import type { WorkflowNodeAddHandler } from "./workflow-canvas"
import { WorkflowNodePalette } from "./workflow-node-palette"

const WorkflowCanvas = dynamic(() => import("./workflow-canvas"), {
  ssr: false,
  loading: () => (
    <div className="flex min-h-[520px] items-center justify-center">
      <LoaderCircleIcon className="size-5 animate-spin text-muted-foreground" />
    </div>
  ),
})

type WorkflowDetailWorkspaceProps = {
  agent: Agent
  form: AgentFormState
  setForm: React.Dispatch<React.SetStateAction<AgentFormState>>
  models: RegisteredModel[]
  knowledgeBases: KnowledgeBase[]
  mcpServers: McpServer[]
  tools?: ToolDetail[]
  skills?: AgentSkill[]
  agents?: Agent[]
  isToolsLoading?: boolean
  toolsError?: string | null
  onRetryTools?: () => void
  token: AccessToken
  workspaceId: string
  canManagePublishing: boolean
  isAppDirty: boolean
  isSavingApp: boolean
  onDiscardAppChanges: () => void
  activeView: AgentDetailView
  standalone?: boolean
  onBack: () => void
  onDelete: () => void
  onSaveApp: () => void | Promise<boolean | undefined>
  onViewChange: (view: AgentDetailView) => void
  notify: (kind: "success" | "error", message: string) => void
  t: TFunction
}

const EMPTY_RUNTIME_STATUSES = {}
const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled"])

function runStatusLabel(run: WorkflowRun, t: TFunction) {
  if (run.waiting) return runWaitingLabel(run.waiting, t)
  if (run.status === "queued") return t("等待执行")
  if (run.status === "running") return t("运行中")
  if (run.status === "awaiting_input") return t("等待填写表单")
  if (run.status === "awaiting_child") return t("等待执行")
  if (run.status === "awaiting_approval") return t("等待工具调用确认")
  if (run.status === "succeeded") return t("运行成功")
  if (run.status === "cancelled") return t("运行已取消")
  return t("运行失败")
}

/**
 * Renders a value as formatted JSON in a scrollable code block.
 *
 * @param value - The value to serialize and display
 */
function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap">
      {JSON.stringify(value, null, 2)}
    </pre>
  )
}

/**
 * Provides a workspace for viewing, editing, publishing, running, and monitoring a workflow.
 *
 * @param agent - The workflow agent and its permissions
 * @param form - The workflow application configuration
 * @param setForm - Updates the workflow application configuration
 * @param models - Models available for workflow configuration
 * @param knowledgeBases - Knowledge bases available for workflow configuration
 * @param mcpServers - MCP servers available to workflow nodes
 * @param tools - Tools available to workflow nodes
 * @param agents - Agents available to workflow nodes
 * @param isToolsLoading - Whether available tools are loading
 * @param toolsError - Error encountered while loading tools
 * @param onRetryTools - Retries loading available tools
 * @param token - Authentication token for workflow API requests
 * @param workspaceId - Workspace containing the workflow
 * @param canManagePublishing - Whether the current user can publish workflow versions
 * @param isAppDirty - Whether application configuration has unsaved changes
 * @param isSavingApp - Whether application configuration is being saved
 * @param onDiscardAppChanges - Discards unsaved application configuration changes
 * @param activeView - Currently selected workspace view
 * @param standalone - Whether to render without the surrounding workspace navigation
 * @param onBack - Handles navigation away from the workspace
 * @param onDelete - Handles workflow deletion
 * @param onSaveApp - Saves the application configuration
 * @param onViewChange - Changes the active workspace view
 * @param notify - Reports operation results to the user
 * @param t - Translates interface text
 */
export function WorkflowDetailWorkspace({
  agent,
  form,
  setForm,
  models,
  knowledgeBases,
  mcpServers,
  tools = [],
  skills = [],
  agents = [],
  isToolsLoading = false,
  toolsError = null,
  onRetryTools,
  token,
  workspaceId,
  canManagePublishing,
  isAppDirty,
  isSavingApp,
  onDiscardAppChanges,
  activeView,
  standalone,
  onBack,
  onDelete,
  onSaveApp,
  onViewChange,
  notify,
  t,
}: WorkflowDetailWorkspaceProps) {
  const [confirmAction, confirmDialog] = useConfirmDialog()
  const [definition, setDefinition] = React.useState<WorkflowDefinition | null>(
    null
  )
  const [graph, setGraph] = React.useState<WorkflowGraph | null>(null)
  const [focusNode, setFocusNode] = React.useState<{ id: string } | null>(null)
  const [serverIssue, setServerIssue] = React.useState<{
    graph: WorkflowGraph
    id: string
    message: TranslationKey
  } | null>(null)
  const [versionLoadFailed, setVersionLoadFailed] = React.useState(false)
  const [versionAttempt, setVersionAttempt] = React.useState(0)
  const [versions, setVersions] = React.useState<WorkflowVersion[]>([])
  const [currentRun, setCurrentRun] = React.useState<WorkflowRun | null>(null)
  const [executions, setExecutions] = React.useState<WorkflowNodeExecution[]>(
    []
  )
  const [runtimeStatuses, setRuntimeStatuses] = React.useState<
    Record<string, WorkflowNodeExecution["status"]>
  >({})
  const [isLoading, setIsLoading] = React.useState(true)
  const [loadAttempt, setLoadAttempt] = React.useState(0)
  const [isSaving, setIsSaving] = React.useState(false)
  const [isPublishing, setIsPublishing] = React.useState(false)
  const [isRunning, setIsRunning] = React.useState(false)
  const [isSubmittingForm, setIsSubmittingForm] = React.useState(false)
  const [resolvingCallId, setResolvingCallId] = React.useState<string | null>(
    null
  )
  const [regeneratingRunId, setRegeneratingRunId] = React.useState<
    string | null
  >(null)
  const [feedbackPendingRunId, setFeedbackPendingRunId] = React.useState<
    string | null
  >(null)
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [isRestoring, setIsRestoring] = React.useState(false)
  const [historyOpen, setHistoryOpen] = React.useState(false)
  const [runOpen, setRunOpen] = React.useState(false)
  const [runDetailsOpen, setRunDetailsOpen] = React.useState(false)
  const [runExpanded, setRunExpanded] = React.useState(false)
  // The saved baseline can advance while the user keeps editing the canvas.
  const [canvasRevision, setCanvasRevision] = React.useState(0)
  const [canvasGeneration, setCanvasGeneration] = React.useState(0)
  const [isCanvasReady, setIsCanvasReady] = React.useState(false)
  const [runQuestion, setRunQuestion] = React.useState("")
  const [runFiles, setRunFiles] = React.useState<File[]>([])
  const [runQuestionInvalid, setRunQuestionInvalid] = React.useState(false)
  const [runVersionNumber, setRunVersionNumber] = React.useState<number | null>(
    null
  )
  const executionRequest = React.useRef(0)
  const runAbortRef = React.useRef<AbortController | null>(null)
  const runInputRef = React.useRef<HTMLTextAreaElement>(null)
  const runFileInputRef = React.useRef<HTMLInputElement>(null)
  const { scrollRef: runScrollRef, followOutput } = useAutoFollowScroll({
    content: currentRun,
    resetKey: `${agent.id}:${currentRun?.id ?? ""}:${runOpen}`,
    enabled: runOpen,
  })
  const addNodeRef = React.useRef<WorkflowNodeAddHandler | null>(null)
  const handleAddNodeReady = React.useCallback(
    (handler: WorkflowNodeAddHandler | null) => {
      addNodeRef.current = handler
      setIsCanvasReady(Boolean(handler))
    },
    []
  )

  const isDirty = Boolean(
    definition &&
    graph &&
    workflowGraphSignature(definition.graph) !== workflowGraphSignature(graph)
  )
  const hasUnsavedChanges = isDirty || isAppDirty
  const latestGraph = React.useRef(graph)
  React.useLayoutEffect(() => {
    latestGraph.current = graph
  }, [graph])

  React.useEffect(() => {
    if (!hasUnsavedChanges) return
    function warnOnClose(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", warnOnClose)
    return () => window.removeEventListener("beforeunload", warnOnClose)
  }, [hasUnsavedChanges])
  const latestPublishedVersion = versions.reduce(
    (latest, version) => Math.max(latest, version.version_number),
    0
  )
  const runTarget = selectWorkflowRunTarget(
    agent.can_edit,
    versions,
    runVersionNumber
  )
  const shownVersion = runVersionNumber ?? runTarget?.versionNumber
  const runMatchesTarget =
    currentRun &&
    (currentRun.source === "draft"
      ? runTarget?.source === "draft"
      : shownVersion === currentRun.version_number)
  const previousDraft =
    currentRun?.source === "draft" &&
    (isDirty || currentRun.definition_revision !== definition?.revision)
  const currentRunQuestion =
    typeof currentRun?.inputs.question === "string"
      ? currentRun.inputs.question
      : ""
  const currentRunOutput =
    typeof currentRun?.outputs.result === "string"
      ? currentRun.outputs.result
      : currentRun?.status === "succeeded"
        ? workflowSpeechText(currentRun.outputs)
        : ""

  const isRunActive = Boolean(
    currentRun && !TERMINAL_STATUSES.has(currentRun.status)
  )
  const runInputDisabled =
    isRunning ||
    isRunActive ||
    !!regeneratingRunId ||
    (runTarget?.source === "draft" && (isAppDirty || isSaving))
  const visibleRunFiles = form.interactionConfig.file_upload ? runFiles : []
  const executionGraph = currentRun
    ? currentRun.source === "published"
      ? (versions.find(
          (version) => version.graph_hash === currentRun.graph_hash
        )?.graph ?? null)
      : definition?.graph_hash === currentRun.graph_hash
        ? definition.graph
        : null
    : null
  const draftErrors = React.useMemo(
    () => (graph && agent.can_edit ? workflowNodeErrors(graph, t) : null),
    [agent.can_edit, graph, t]
  )
  const matchesCanvas = React.useMemo(
    () =>
      Boolean(
        executionGraph && graph && sameWorkflowContent(graph, executionGraph)
      ),
    [executionGraph, graph]
  )
  const failedNodes = React.useMemo(() => {
    if (currentRun?.status !== "failed" || !graph || !matchesCanvas) return []
    return executions.filter(
      (item) =>
        item.run_id === currentRun.id &&
        item.status === "failed" &&
        graph.nodes.some((node) => node.id === item.node_id)
    )
  }, [currentRun, matchesCanvas, executions, graph])
  const nodeErrors = React.useMemo(() => {
    const errors: Record<string, string> = Object.create(null)
    for (const item of failedNodes)
      errors[item.node_id] = t("工作流节点执行失败。")
    if (serverIssue && graph && sameWorkflowContent(graph, serverIssue.graph))
      errors[serverIssue.id] = t(serverIssue.message)
    // A fresh blank canvas is an invitation to add a first step.
    if (
      !focusNode &&
      graph?.nodes.length === 1 &&
      graph.nodes[0].data.type === "start"
    )
      return errors
    return Object.assign(errors, draftErrors)
  }, [draftErrors, failedNodes, focusNode, graph, serverIssue, t])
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
  const discardChanges = () => {
    if (definition) {
      setGraph(definition.graph)
      setCanvasRevision(definition.revision)
      setCanvasGeneration((current) => current + 1)
    }
    onDiscardAppChanges()
  }
  const changeView = async (view: AgentDetailView) => {
    const shouldDiscard =
      visibleActiveView === "settings" &&
      view !== "settings" &&
      hasUnsavedChanges
    if (
      shouldDiscard &&
      !(await confirmAction({
        description: t("放弃未保存的更改？"),
        confirmLabel: t("放弃更改"),
        destructive: true,
      }))
    ) {
      return
    }
    if (shouldDiscard) discardChanges()
    onViewChange(view)
  }
  const renderNavItems = (itemClassName: string) =>
    navigationItems.map(({ view: navView, label, icon: Icon }) => (
      <Button
        key={navView}
        type="button"
        variant={visibleActiveView === navView ? "secondary" : "ghost"}
        className={itemClassName}
        aria-current={visibleActiveView === navView ? "page" : undefined}
        onClick={() => void changeView(navView)}
      >
        <Icon data-icon="inline-start" />
        {label}
      </Button>
    ))

  const reportError = React.useCallback(
    (error: unknown) => notify("error", getErrorMessage(error, t)),
    [notify, t]
  )

  function locateNode(id: string) {
    setRunDetailsOpen(false)
    setRunOpen(false)
    setFocusNode({ id })
  }

  function checkDraft() {
    const node = graph?.nodes.find(({ id }) => draftErrors?.[id])
    if (!node || !draftErrors) return true
    notify("error", `${node.data.title} · ${draftErrors[node.id]}`)
    locateNode(node.id)
    return false
  }

  function reportDraftError(error: unknown, submitted = graph) {
    const node = submitted && workflowErrorNode(error, submitted)
    if (!submitted || !node) return reportError(error)
    const message =
      error instanceof Error &&
      error.message.includes("references non-upstream node")
        ? "请选择上游节点的变量"
        : "请检查节点配置"
    setServerIssue({ graph: submitted, id: node.id, message })
    notify("error", `${node.data.title} · ${t(message)}`)
    locateNode(node.id)
  }

  const tokenRef = React.useRef(token)
  const hasToken = Boolean(token)

  React.useLayoutEffect(() => {
    tokenRef.current = token
  }, [token])

  const loadExecutions = React.useCallback(
    async (runId: string) => {
      const currentToken = tokenRef.current
      if (!currentToken) return
      const request = ++executionRequest.current
      const response = await listWorkflowNodeExecutions(
        currentToken,
        workspaceId,
        agent.id,
        runId
      )
      if (request !== executionRequest.current) return
      setExecutions(response.items)
      setRuntimeStatuses(
        Object.fromEntries(
          response.items.map((item) => [item.node_id, item.status])
        )
      )
    },
    [agent.id, workspaceId]
  )

  const applyRunEvent = React.useCallback(
    (event: WorkflowRunStreamEvent) => {
      if (event.type === "waiting") {
        setCurrentRun((current) =>
          current ? mergeRunWaiting(current, event) : current
        )
        return
      }
      if (event.type === "answer_delta") {
        setCurrentRun((current) => {
          if (!current) return current
          const sameStream =
            !event.stream_epoch ||
            event.stream_epoch === current.live_stream_epoch
          if (
            sameStream &&
            event.live_sequence &&
            current.live_stream_cursor &&
            compareLiveStreamIds(
              event.live_sequence,
              current.live_stream_cursor
            ) <= 0
          ) {
            return current
          }
          const previous =
            sameStream && typeof current.outputs.result === "string"
              ? current.outputs.result
              : ""
          return {
            ...current,
            outputs: { ...current.outputs, result: previous + event.delta },
            live_stream_epoch: event.stream_epoch ?? current.live_stream_epoch,
            live_stream_cursor:
              event.live_sequence ?? current.live_stream_cursor,
          }
        })
        return
      }
      if ("run" in event) {
        setCurrentRun(event.run)
        if (event.type !== "run")
          void loadExecutions(event.run.id).catch(reportError)
        return
      }
      if (event.type === "workflow_node_started") {
        setRuntimeStatuses((current) => ({
          ...current,
          [event.node_id]: "running",
        }))
        return
      }
      setRuntimeStatuses((current) => ({
        ...current,
        [event.node_id]: event.status,
      }))
    },
    [loadExecutions, reportError]
  )

  const observeRun = React.useCallback(
    (run: WorkflowRun, onFailure?: () => void) => {
      const currentToken = tokenRef.current
      if (!currentToken) return
      runAbortRef.current?.abort()
      const controller = new AbortController()
      runAbortRef.current = controller
      void observeWorkflowRun(
        currentToken,
        workspaceId,
        agent.id,
        run.id,
        (event) => {
          if (controller.signal.aborted) return
          applyRunEvent(event)
          if (
            onFailure &&
            (event.type === "error" || event.type === "complete") &&
            ["failed", "cancelled"].includes(event.run.status)
          ) {
            onFailure()
          }
        },
        controller.signal
      ).catch((error: unknown) => {
        if (!controller.signal.aborted) {
          onFailure?.()
          reportError(error)
        }
      })
    },
    [agent.id, applyRunEvent, reportError, workspaceId]
  )
  const loadExecutionsRef = React.useRef(loadExecutions)
  const observeRunRef = React.useRef(observeRun)
  const reportErrorRef = React.useRef(reportError)

  React.useEffect(() => {
    loadExecutionsRef.current = loadExecutions
    observeRunRef.current = observeRun
    reportErrorRef.current = reportError
  }, [loadExecutions, observeRun, reportError])

  React.useEffect(() => {
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken) return
    let active = true
    const report = (error: unknown) => {
      if (active) reportErrorRef.current(error)
    }
    getWorkflowDefinition(currentToken, workspaceId, agent.id)
      .then((nextDefinition) => {
        if (!active) return
        setDefinition(nextDefinition)
        setGraph(nextDefinition.graph)
        setCanvasRevision(nextDefinition.revision)
      })
      .catch(report)
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => {
      active = false
    }
  }, [agent.id, hasToken, workspaceId, loadAttempt])

  // An unavailable history should not prevent editing the workflow.
  React.useEffect(() => {
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken) return
    let active = true
    listWorkflowVersions(currentToken, workspaceId, agent.id)
      .then(({ items }) => {
        if (!active) return
        setVersionLoadFailed(false)
        // Publishing may have completed while history was loading.
        setVersions((current) => [
          ...current.filter((v) => !items.some((item) => item.id === v.id)),
          ...items,
        ])
      })
      .catch((error: unknown) => {
        if (!active) return
        setVersionLoadFailed(true)
        reportErrorRef.current(error)
      })
    return () => {
      active = false
    }
  }, [agent.id, hasToken, workspaceId, versionAttempt])

  React.useEffect(() => {
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken) return
    let active = true
    const report = (error: unknown) => {
      if (active) reportErrorRef.current(error)
    }
    listWorkflowRuns(currentToken, workspaceId, agent.id, { limit: 1 })
      .then(([latestRun]) => {
        if (!active || !latestRun || runAbortRef.current) return
        setCurrentRun(latestRun)
        void loadExecutionsRef.current(latestRun.id).catch(report)
        if (!TERMINAL_STATUSES.has(latestRun.status)) {
          setRunVersionNumber(latestRun.version_number ?? null)
          observeRunRef.current(latestRun)
        }
      })
      .catch(report)
    return () => {
      active = false
      runAbortRef.current?.abort()
    }
  }, [agent.id, hasToken, workspaceId])

  async function saveDraft() {
    if (isSaving || !definition || !graph || !agent.can_edit) return null
    setIsSaving(true)
    try {
      const updated = await updateWorkflowDefinition(
        token,
        workspaceId,
        agent.id,
        definition.revision,
        graph
      )
      setDefinition(updated)
      const latest = latestGraph.current
      if (
        latest &&
        latest !== graph &&
        workflowGraphSignature(latest) !== workflowGraphSignature(graph)
      ) {
        // Advance the saved baseline, never replace edits made during the request.
        notify("success", t("已保存先前的修改，最新更改仍待保存"))
        return null
      }
      setGraph(updated.graph)
      setCanvasRevision(updated.revision)
      setServerIssue(null)
      notify("success", t("工作流已保存"))
      return updated
    } catch (error) {
      reportDraftError(error)
      return null
    } finally {
      setIsSaving(false)
    }
  }

  async function handleSaveAll() {
    if (!agent.can_edit) return
    if (isDirty && !(await saveDraft())) return
    if (isAppDirty) {
      try {
        await onSaveApp()
      } catch (error) {
        reportError(error)
      }
    }
  }

  async function handlePublish() {
    if (!canManagePublishing || isSaving || isPublishing || !checkDraft())
      return
    setIsPublishing(true)
    let submitted = definition
    try {
      if (isDirty) submitted = await saveDraft()
      if (!submitted) return
      const version = await publishWorkflow(
        token,
        workspaceId,
        agent.id,
        submitted.revision
      )
      setServerIssue(null)
      setVersions((current) => [
        version,
        ...current.filter((item) => item.id !== version.id),
      ])
      notify(
        "success",
        t("工作流版本 v{version} 已发布", { version: version.version_number })
      )
    } catch (error) {
      reportDraftError(error, submitted?.graph)
    } finally {
      setIsPublishing(false)
    }
  }

  async function handleRun(input: string) {
    if (runInputDisabled || !definition) return
    const question = input.trim()
    if (!question) {
      setRunQuestionInvalid(true)
      return
    }
    setRunQuestionInvalid(false)
    if (!runTarget) return
    if (runTarget.source === "draft" && (isAppDirty || !checkDraft())) return
    followOutput()
    setIsRunning(true)
    let submitted = definition
    try {
      if (runTarget.source === "draft" && isDirty) {
        const saved = await saveDraft()
        if (!saved) return
        submitted = saved
      }
      const uploaded =
        form.interactionConfig.file_upload && runFiles.length
          ? await uploadWorkflowFiles(token, workspaceId, agent.id, runFiles)
          : []
      const run = await createWorkflowRun(
        token,
        workspaceId,
        agent.id,
        question,
        runTarget.source,
        runTarget.versionNumber,
        uploaded.map((item) => item.id),
        runTarget.source === "draft" ? submitted.revision : undefined
      )
      setCurrentRun(run)
      if (runTarget.source === "draft") setServerIssue(null)
      executionRequest.current++
      setExecutions([])
      setRunDetailsOpen(false)
      setRuntimeStatuses({})
      setRunQuestion("")
      setRunFiles([])
      observeRun(run)
      notify(
        "success",
        t(
          runTarget.source === "published"
            ? "工作流运行已开始"
            : "工作流试运行已开始"
        )
      )
    } catch (error) {
      if (runTarget.source === "draft")
        reportDraftError(error, submitted?.graph)
      else reportError(error)
    } finally {
      setIsRunning(false)
    }
  }

  async function handleToolDecision(
    callId: string,
    decision: "approve" | "reject"
  ) {
    if (!currentRun || resolvingCallId) return
    setResolvingCallId(`${currentRun.id}:${callId}`)
    try {
      const run = await resolveWorkflowToolApproval(
        token,
        workspaceId,
        agent.id,
        currentRun.id,
        callId,
        decision === "approve"
      )
      setCurrentRun(run)
      if (run.status !== "awaiting_approval") observeRun(run)
    } catch (error) {
      reportError(error)
    } finally {
      setResolvingCallId(null)
    }
  }

  async function handleFormSubmit(data: Record<string, unknown>) {
    if (!currentRun?.pending_form || isSubmittingForm) return
    setIsSubmittingForm(true)
    try {
      const run = await submitWorkflowForm(
        token,
        workspaceId,
        agent.id,
        currentRun.id,
        currentRun.pending_form.runtime_node_id,
        data
      )
      setCurrentRun(run)
      observeRun(run)
    } catch (error) {
      reportError(error)
    } finally {
      setIsSubmittingForm(false)
    }
  }

  async function handleRegenerateRun() {
    if (
      !currentRun ||
      currentRun.status !== "succeeded" ||
      regeneratingRunId ||
      feedbackPendingRunId
    ) {
      return
    }
    const previous = currentRun
    setRegeneratingRunId(currentRun.id)
    try {
      const run = await regenerateWorkflowRun(
        token,
        workspaceId,
        agent.id,
        currentRun.id
      )
      setCurrentRun(run)
      executionRequest.current++
      setExecutions([])
      setRuntimeStatuses({})
      observeRun(run, () => {
        setCurrentRun(previous)
        void loadExecutions(previous.id).catch(reportError)
      })
    } catch (error) {
      reportError(error)
    } finally {
      setRegeneratingRunId(null)
    }
  }

  async function handleRunFeedback(value: "positive" | "negative" | null) {
    if (
      !currentRun ||
      currentRun.status !== "succeeded" ||
      feedbackPendingRunId
    ) {
      return
    }
    const previous = currentRun.feedback
    setCurrentRun((run) => (run ? { ...run, feedback: value } : run))
    setFeedbackPendingRunId(currentRun.id)
    try {
      const updated = await setWorkflowRunFeedback(
        token,
        workspaceId,
        agent.id,
        currentRun.id,
        value
      )
      setCurrentRun(updated)
      notify("success", feedbackConfirmationLabel(value, t))
    } catch (error) {
      setCurrentRun((run) => (run ? { ...run, feedback: previous } : run))
      reportError(error)
    } finally {
      setFeedbackPendingRunId(null)
    }
  }

  async function handleCopyText(value: string) {
    try {
      await copyText(value)
      notify("success", t("已复制"))
    } catch {
      notify("error", t("复制失败"))
    }
  }

  function openRunDialog(
    versionNumber: number | null = agent.can_edit
      ? null
      : latestPublishedVersion || null,
    viewingResult = false
  ) {
    if (!graph) return
    const target = selectWorkflowRunTarget(
      agent.can_edit,
      versions,
      versionNumber
    )
    if (!target && !viewingResult) return
    if (runVersionNumber !== versionNumber) {
      setRunQuestion("")
      setRunFiles([])
    }
    setRunVersionNumber(versionNumber)
    setRunQuestionInvalid(false)
    setRunDetailsOpen(false)
    setRunExpanded(false)
    setRunOpen(true)
  }

  async function handleRestore(version: WorkflowVersion) {
    if (
      !agent.can_edit ||
      !definition ||
      isRestoring ||
      isSaving ||
      !(await confirmAction({
        description: t(
          isDirty
            ? "恢复版本 v{version} 将替换当前草稿，未保存的画布更改会丢失。"
            : "将版本 v{version} 恢复为当前草稿？",
          {
            version: version.version_number,
          }
        ),
        destructive: isDirty,
        confirmLabel: t("恢复"),
      }))
    ) {
      return
    }
    setIsRestoring(true)
    try {
      const restored = await restoreWorkflowVersion(
        token,
        workspaceId,
        agent.id,
        version.version_number,
        definition.revision
      )
      setDefinition(restored)
      setGraph(restored.graph)
      setCanvasRevision(restored.revision)
      setCanvasGeneration((current) => current + 1)
      setHistoryOpen(false)
      notify("success", t("工作流版本已恢复"))
    } catch (error) {
      reportError(error)
    } finally {
      setIsRestoring(false)
    }
  }

  async function handleBack() {
    if (
      hasUnsavedChanges &&
      !(await confirmAction({
        description: t("放弃未保存的更改？"),
        confirmLabel: t("放弃更改"),
        destructive: true,
      }))
    ) {
      return
    }
    if (hasUnsavedChanges) discardChanges()
    onBack()
  }

  async function changeSettingsOpen(open: boolean) {
    if (isSavingApp) return
    if (
      !open &&
      isAppDirty &&
      !(await confirmAction({
        description: t("放弃未保存的更改？"),
        confirmLabel: t("放弃更改"),
        destructive: true,
      }))
    ) {
      return
    }
    if (!open && isAppDirty) onDiscardAppChanges()
    setSettingsOpen(open)
  }

  if (isLoading || !definition || !graph) {
    if (!isLoading) {
      return (
        <div
          role="alert"
          className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-sm text-muted-foreground"
        >
          {t("工作流加载失败")}
          <Button
            variant="outline"
            onClick={() => {
              setIsLoading(true)
              setLoadAttempt((n) => n + 1)
            }}
          >
            {t("重试")}
          </Button>
        </div>
      )
    }
    return (
      <div className="flex min-h-[60vh] items-center justify-center gap-2 text-sm text-muted-foreground">
        <LoaderCircleIcon className="size-4 animate-spin" />
        {t("正在加载")}
      </div>
    )
  }

  return (
    <div
      className={
        standalone
          ? "flex h-dvh max-h-full flex-col overflow-hidden bg-background sm:h-svh"
          : "-mx-4 -my-6 flex min-h-[calc(100dvh-3.5rem)] flex-col overflow-hidden bg-background sm:-mx-6 sm:min-h-[calc(100svh-3.5rem)] lg:-mx-8 lg:h-[calc(100svh-3.5rem)] lg:min-h-0"
      }
    >
      <header className="z-10 flex min-h-16 shrink-0 flex-wrap items-center gap-3 border-b bg-background/95 px-4 py-3 backdrop-blur sm:px-6">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("返回")}
          title={t("返回")}
          onClick={() => {
            if (!standalone && visibleActiveView === "settings") {
              void changeView("overview")
              return
            }
            void handleBack()
          }}
        >
          <ArrowLeftIcon />
        </Button>
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-foreground text-background shadow-sm max-sm:hidden">
          <WorkflowIcon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="max-w-52 min-w-0 truncate text-base font-semibold sm:max-w-none">
              {form.name || agent.name}
            </h1>
            <Badge
              variant="outline"
              className={
                agent.status === "active"
                  ? "border-emerald-600/20 bg-emerald-500/10 text-emerald-700 max-sm:hidden dark:text-emerald-400"
                  : "text-muted-foreground max-sm:hidden"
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
                className="border-blue-600/20 bg-blue-500/10 text-blue-700 max-sm:hidden dark:text-blue-400"
              >
                {t("已发布")}
              </Badge>
            ) : null}
            {hasUnsavedChanges ? (
              <Badge variant="secondary">{t("未保存")}</Badge>
            ) : null}
          </div>
          <p className="mt-0.5 hidden truncate text-xs text-muted-foreground sm:block">
            {t("工作流")} · {currentViewLabel}
          </p>
        </div>
        {visibleActiveView === "settings" ? (
          <IconButton
            label={t("版本历史")}
            className="max-sm:hidden"
            onClick={() => setHistoryOpen(true)}
          >
            <HistoryIcon />
          </IconButton>
        ) : null}
        {visibleActiveView === "settings" && agent.can_edit ? (
          <IconButton
            label={t("应用设置")}
            className="max-sm:hidden"
            onClick={() => setSettingsOpen(true)}
          >
            <SettingsIcon />
          </IconButton>
        ) : null}
        {visibleActiveView === "settings" && agent.can_edit ? (
          <DisabledButtonHint
            reason={
              isSaving || isSavingApp
                ? t("保存中")
                : !isDirty && !isAppDirty
                  ? t("没有需要保存的更改")
                  : undefined
            }
          >
            <Button
              type="button"
              variant="outline"
              aria-label={t(isSaving || isSavingApp ? "保存中" : "保存")}
              aria-busy={isSaving || isSavingApp}
              disabled={(!isDirty && !isAppDirty) || isSaving || isSavingApp}
              onClick={() => void handleSaveAll()}
            >
              {isSaving || isSavingApp ? (
                <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
              ) : (
                <SaveIcon />
              )}
              <span className="hidden sm:inline">
                {t(isSaving || isSavingApp ? "保存中" : "保存")}
              </span>
            </Button>
          </DisabledButtonHint>
        ) : null}
        {visibleActiveView === "settings" && agent.can_edit && graph ? (
          <WorkflowNodePalette
            tools={tools}
            agents={agents}
            isToolsLoading={isToolsLoading}
            toolsError={toolsError}
            onRetryTools={onRetryTools}
            graph={graph}
            disabled={!isCanvasReady}
            onAdd={(type, title, config) =>
              addNodeRef.current?.(type, title, config)
            }
            t={t}
          />
        ) : null}
        {visibleActiveView === "settings" ? (
          <Button
            type="button"
            variant="outline"
            aria-label={agent.can_edit ? t("试运行") : t("运行已发布版本")}
            disabled={
              agent.status !== "active" ||
              isRunning ||
              (!agent.can_edit && !latestPublishedVersion) ||
              isRunActive
            }
            title={
              !agent.can_edit && !latestPublishedVersion
                ? t("暂无可运行的已发布版本")
                : undefined
            }
            onClick={() => openRunDialog()}
          >
            <PlayIcon />
            <span className="hidden sm:inline">
              {agent.can_edit ? t("试运行") : t("运行已发布版本")}
            </span>
          </Button>
        ) : null}
        {canManagePublishing ? (
          <DisabledButtonHint
            className="max-sm:hidden"
            reason={
              isSaving
                ? t("保存中")
                : isPublishing
                  ? t("发布中")
                  : agent.status !== "active"
                    ? t("已停用")
                    : isAppDirty
                      ? t("请先保存更改后再发布。")
                      : undefined
            }
          >
            <Button
              type="button"
              aria-label={t(isPublishing ? "发布中" : "发布版本")}
              aria-busy={isPublishing}
              disabled={
                isSaving ||
                isPublishing ||
                agent.status !== "active" ||
                isAppDirty
              }
              onClick={() => void handlePublish()}
            >
              {isPublishing ? (
                <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
              ) : (
                <UploadIcon />
              )}
              <span className="hidden sm:inline">
                {t(isPublishing ? "发布中" : "发布版本")}
              </span>
            </Button>
          </DisabledButtonHint>
        ) : null}
        {agent.can_edit ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("设置")}
                title={t("设置")}
              >
                <MoreHorizontalIcon />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="bottom"
              align="start"
              className="min-w-40"
            >
              {visibleActiveView === "settings" ? (
                <DropdownMenuItem
                  className="sm:hidden"
                  onSelect={() => setHistoryOpen(true)}
                >
                  <HistoryIcon />
                  {t("版本历史")}
                </DropdownMenuItem>
              ) : null}
              {visibleActiveView === "settings" && agent.can_edit ? (
                <DropdownMenuItem
                  className="sm:hidden"
                  onSelect={() => setSettingsOpen(true)}
                >
                  <SettingsIcon />
                  {t("应用设置")}
                </DropdownMenuItem>
              ) : null}
              {canManagePublishing ? (
                <DropdownMenuItem
                  className="sm:hidden"
                  disabled={
                    isSaving ||
                    isPublishing ||
                    agent.status !== "active" ||
                    isAppDirty
                  }
                  onSelect={() => void handlePublish()}
                >
                  <UploadIcon />
                  {t("发布版本")}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2Icon />
                {t("删除工作流")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1">
        {standalone ? null : (
          <aside className="hidden w-52 shrink-0 border-r bg-muted/20 p-3 lg:block">
            <nav className="space-y-1" aria-label={t("工作流详情导航")}>
              {renderNavItems("w-full justify-start")}
            </nav>
          </aside>
        )}
        <div className="relative flex min-w-0 flex-1 flex-col">
          {standalone ? null : (
            <nav
              className="flex shrink-0 gap-1 overflow-x-auto border-b bg-background p-2 lg:hidden"
              aria-label={t("工作流详情导航")}
            >
              {renderNavItems("shrink-0")}
            </nav>
          )}
          {visibleActiveView === "settings" && currentRun ? (
            <div className="flex flex-wrap items-center gap-3 border-b bg-muted/25 px-4 py-2 text-xs">
              <Badge
                variant={
                  currentRun.status === "failed" ? "destructive" : "outline"
                }
                className={cn(
                  currentRun.status === "running" &&
                    "border-sky-500 text-sky-700 dark:text-sky-400"
                )}
              >
                {runStatusLabel(currentRun, t)}
              </Badge>
              <span className="text-muted-foreground">
                {currentRun.source === "published" &&
                currentRun.version_number != null
                  ? t("已发布版本 v{version}", {
                      version: currentRun.version_number,
                    })
                  : t(previousDraft ? "上次运行结果" : "当前草稿")}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="ml-auto"
                onClick={() =>
                  openRunDialog(currentRun.version_number ?? null, true)
                }
              >
                {t("查看运行结果")}
              </Button>
            </div>
          ) : null}
          {visibleActiveView === "settings" ? (
            <>
              <WorkflowCanvas
                key={`${definition.id}:${canvasGeneration}`}
                agent={agent}
                graph={graph}
                graphRevision={canvasRevision}
                nodeErrors={nodeErrors}
                focusNode={focusNode}
                models={models}
                knowledgeBases={knowledgeBases}
                mcpServers={mcpServers}
                tools={tools}
                isToolsLoading={isToolsLoading}
                toolsError={toolsError}
                onRetryTools={onRetryTools}
                skills={skills}
                agents={agents}
                runtimeStatuses={
                  matchesCanvas ? runtimeStatuses : EMPTY_RUNTIME_STATUSES
                }
                readOnly={!agent.can_edit}
                onAddNodeReady={handleAddNodeReady}
                onChange={setGraph}
                t={t}
              />
              {runOpen ? (
                <aside
                  role="dialog"
                  aria-modal="false"
                  aria-label={t("运行工作流")}
                  className={cn(
                    "absolute z-40 flex min-h-0 overflow-hidden rounded-2xl border border-border/80 bg-background/98 shadow-[0_24px_80px_-32px_rgba(0,0,0,0.55)] backdrop-blur-xl transition-[inset,width] duration-200",
                    runExpanded
                      ? "inset-x-2 top-2 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] sm:inset-y-3 sm:right-3 sm:left-auto sm:w-2/3 lg:w-1/3 lg:min-w-96"
                      : "inset-x-2 top-2 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] sm:inset-y-4 sm:right-4 sm:left-auto sm:w-96"
                  )}
                >
                  <form
                    className="flex min-h-0 flex-1 flex-col"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void handleRun(runQuestion)
                    }}
                  >
                    <header className="flex shrink-0 items-center gap-3 border-b bg-background/95 px-4 py-3">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50 shadow-xs">
                        <WorkflowIcon className="size-[18px] text-foreground" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <strong className="block truncate text-sm font-semibold">
                          {form.name || agent.name}
                        </strong>
                        <span className="block text-[11px] text-muted-foreground">
                          {shownVersion != null
                            ? t("已发布版本 v{version}", {
                                version: shownVersion,
                              })
                            : t("当前草稿")}
                        </span>
                      </span>
                      <IconButton
                        label={t(runExpanded ? "收起" : "展开")}
                        className="size-8 text-muted-foreground hover:text-foreground max-sm:hidden"
                        onClick={() => setRunExpanded((current) => !current)}
                      >
                        {runExpanded ? (
                          <Minimize2Icon className="size-4" />
                        ) : (
                          <Maximize2Icon className="size-4" />
                        )}
                      </IconButton>
                      <IconButton
                        label={t("关闭")}
                        className="size-8 text-muted-foreground hover:text-foreground"
                        onClick={() => setRunOpen(false)}
                      >
                        <XIcon className="size-4" />
                      </IconButton>
                    </header>

                    <div
                      ref={runScrollRef}
                      className="min-h-0 flex-1 space-y-5 overflow-y-auto bg-muted/10 px-4 py-5"
                    >
                      {form.interactionConfig.prologue ? (
                        <div className="flex items-start gap-2.5">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background shadow-xs">
                            <WorkflowIcon className="size-4" />
                          </span>
                          <div className="max-w-[85%] rounded-2xl rounded-tl-md border bg-background px-3.5 py-3 text-sm leading-6 whitespace-pre-wrap shadow-xs">
                            {form.interactionConfig.prologue}
                          </div>
                        </div>
                      ) : !runMatchesTarget ? (
                        <div className="flex min-h-full flex-col items-center justify-center px-6 text-center">
                          <span className="flex size-12 items-center justify-center rounded-2xl border bg-background shadow-sm">
                            <WorkflowIcon className="size-5 text-muted-foreground" />
                          </span>
                          <p className="mt-4 max-w-xs text-sm leading-6 text-muted-foreground">
                            {t("输入一个问题，看看工作流如何回答。")}
                          </p>
                        </div>
                      ) : null}

                      {currentRun && runMatchesTarget ? (
                        <div className="grid gap-4">
                          {currentRunQuestion ? (
                            <div className="ml-auto grid max-w-[85%] justify-items-end gap-1">
                              <RunAttachmentCards
                                attachments={currentRun.inputs.files}
                                t={t}
                              />
                              <p className="rounded-2xl rounded-tr-md bg-foreground px-3.5 py-2.5 text-sm leading-6 text-background shadow-sm">
                                {currentRunQuestion}
                              </p>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                className="text-muted-foreground"
                                aria-label={t("复制")}
                                title={t("复制")}
                                onClick={() =>
                                  void handleCopyText(currentRunQuestion)
                                }
                              >
                                <CopyIcon />
                              </Button>
                            </div>
                          ) : null}
                          <div className="flex items-start gap-2.5">
                            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background shadow-xs">
                              <WorkflowIcon className="size-4" />
                            </span>
                            <article className="grid min-w-0 flex-1 gap-4 rounded-2xl rounded-tl-md border bg-background p-3.5 shadow-xs">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge
                                  variant={
                                    currentRun.status === "failed"
                                      ? "destructive"
                                      : "outline"
                                  }
                                >
                                  {runStatusLabel(currentRun, t)}
                                </Badge>
                                <span className="text-xs text-muted-foreground">
                                  {t("已执行 {count} 个节点", {
                                    count: currentRun.step_count,
                                  })}
                                </span>
                              </div>

                              {currentRun.status === "awaiting_approval"
                                ? (currentRun.tool_calls ?? [])
                                    .filter((call) =>
                                      [
                                        "awaiting_approval",
                                        "uncertain",
                                      ].includes(call.status)
                                    )
                                    .map((call) => (
                                      <InlineToolApproval
                                        key={call.call_id}
                                        runId={currentRun.id}
                                        call={call}
                                        resolvingCallId={resolvingCallId}
                                        onDecision={handleToolDecision}
                                        t={t}
                                      />
                                    ))
                                : null}
                              {currentRun.status === "awaiting_input" &&
                              currentRun.pending_form ? (
                                <WorkflowRuntimeForm
                                  key={currentRun.pending_form.runtime_node_id}
                                  form={currentRun.pending_form}
                                  submitting={isSubmittingForm}
                                  onSubmit={handleFormSubmit}
                                />
                              ) : null}

                              {currentRunOutput ? (
                                <section className="grid gap-2">
                                  <h3 className="text-xs font-medium text-muted-foreground">
                                    {t(
                                      previousDraft
                                        ? "上次运行结果"
                                        : "运行结果"
                                    )}
                                  </h3>
                                  <MarkdownContent
                                    content={currentRunOutput}
                                    className="text-sm leading-6"
                                  />
                                </section>
                              ) : null}

                              {agent.can_edit ? (
                                <WorkflowRetrievalSummary
                                  key={currentRun.id}
                                  executions={executions.filter(
                                    (item) => item.run_id === currentRun.id
                                  )}
                                  t={t}
                                />
                              ) : null}
                              {(currentRun.last_error ||
                                currentRun.status === "failed") &&
                              currentRun.status !== "awaiting_approval" ? (
                                <div className="grid gap-1 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
                                  {currentRun.last_error
                                    ? workflowErrorMessage(
                                        currentRun.last_error,
                                        t
                                      )
                                    : t("工作流运行失败。")}
                                  {failedNodes.map((item) => (
                                    <Button
                                      key={item.id}
                                      type="button"
                                      size="sm"
                                      variant="link"
                                      className="min-w-0 justify-start px-0 text-destructive"
                                      onClick={() => locateNode(item.node_id)}
                                    >
                                      <span className="truncate">
                                        {t("定位节点")} ·{" "}
                                        {workflowExecutionNodeLabel(
                                          item.node_id,
                                          item.node_type,
                                          executionGraph,
                                          t
                                        )}
                                      </span>
                                    </Button>
                                  ))}
                                </div>
                              ) : isRunActive &&
                                currentRun.status !== "awaiting_input" &&
                                currentRun.status !== "awaiting_approval" ? (
                                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                                  <LoaderCircleIcon className="size-4 animate-spin" />
                                  {runStatusLabel(currentRun, t)}
                                </p>
                              ) : null}

                              {agent.can_edit &&
                              runTarget?.source === "draft" &&
                              currentRunQuestion &&
                              !runQuestion &&
                              !runFiles.length &&
                              (previousDraft ||
                                currentRun.status === "failed") &&
                              !isRunActive ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={runInputDisabled}
                                  onClick={() => {
                                    if (
                                      Array.isArray(currentRun.inputs.files) &&
                                      currentRun.inputs.files.length
                                    ) {
                                      setRunQuestion(currentRunQuestion)
                                      runInputRef.current?.focus()
                                      notify("error", t("请重新上传文件后再试"))
                                      return
                                    }
                                    setRunQuestion(currentRunQuestion)
                                    void handleRun(currentRunQuestion)
                                  }}
                                >
                                  <PlayIcon />
                                  {t("用当前草稿再试")}
                                </Button>
                              ) : null}
                              {currentRunOutput || executions.length ? (
                                <div className="flex flex-wrap items-center justify-end gap-1 border-t pt-2">
                                  {currentRunOutput ? (
                                    currentRun.status === "succeeded" ? (
                                      <RunActionBar
                                        result={currentRunOutput}
                                        regenerateLabel={t(
                                          "按上次配置重新生成"
                                        )}
                                        feedback={currentRun.feedback}
                                        regenerateDisabled={
                                          isRunning || isRunActive
                                        }
                                        regenerating={
                                          regeneratingRunId === currentRun.id
                                        }
                                        feedbackPending={
                                          feedbackPendingRunId === currentRun.id
                                        }
                                        onRegenerate={() =>
                                          void handleRegenerateRun()
                                        }
                                        onFeedback={(value) =>
                                          void handleRunFeedback(value)
                                        }
                                        t={t}
                                      />
                                    ) : (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon-xs"
                                        className="text-muted-foreground"
                                        aria-label={t("复制")}
                                        title={t("复制")}
                                        onClick={() =>
                                          void handleCopyText(currentRunOutput)
                                        }
                                      >
                                        <CopyIcon />
                                      </Button>
                                    )
                                  ) : null}
                                  {executions.length ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setRunDetailsOpen(true)}
                                    >
                                      {t("执行详情")}
                                    </Button>
                                  ) : null}
                                </div>
                              ) : null}
                            </article>
                          </div>
                        </div>
                      ) : null}
                    </div>

                    <footer className="shrink-0 border-t bg-background/95 p-3.5">
                      {runQuestionInvalid ? (
                        <p className="mb-2 text-xs text-destructive">
                          {t("请输入问题")}
                        </p>
                      ) : null}
                      <div className="relative rounded-2xl border bg-muted/20 p-1.5 shadow-sm transition-[background-color,border-color,box-shadow] focus-within:border-ring focus-within:bg-background focus-within:shadow-md">
                        {form.interactionConfig.file_upload ? (
                          <input
                            ref={runFileInputRef}
                            type="file"
                            className="sr-only"
                            multiple
                            accept={acceptedUploadExtensions(
                              form.interactionConfig.file_upload_setting
                                .file_upload_type
                            )}
                            disabled={runInputDisabled}
                            onChange={(event) => {
                              setRunFiles((current) =>
                                appendAttachmentFiles(
                                  current,
                                  event.target.files ?? []
                                )
                              )
                            }}
                          />
                        ) : null}
                        <textarea
                          id="workflow-run-question"
                          ref={runInputRef}
                          enterKeyHint="send"
                          rows={3}
                          maxLength={4000}
                          aria-label={
                            form.interactionConfig.user_input_title ||
                            t("请输入问题")
                          }
                          className={cn(
                            "block min-h-20 w-full resize-none bg-transparent px-2 py-2 text-sm leading-6 outline-none disabled:cursor-not-allowed",
                            visibleRunFiles.length ? "pb-2" : "pb-12"
                          )}
                          placeholder={
                            form.interactionConfig.user_input_title ||
                            t("请输入问题")
                          }
                          value={runQuestion}
                          disabled={runInputDisabled}
                          aria-invalid={runQuestionInvalid}
                          onChange={(event) => {
                            setRunQuestion(event.target.value)
                            if (
                              runQuestionInvalid &&
                              event.target.value.trim()
                            ) {
                              setRunQuestionInvalid(false)
                            }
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
                        />
                        <AgentAttachmentList
                          files={visibleRunFiles}
                          onRemove={(indexToRemove) =>
                            setRunFiles((current) =>
                              current.filter(
                                (_, index) => index !== indexToRemove
                              )
                            )
                          }
                          t={t}
                        />
                        <div className="absolute right-2 bottom-2 flex items-center gap-1.5">
                          {form.interactionConfig.file_upload ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-9 rounded-xl"
                              aria-label={t("添加附件")}
                              title={
                                runTarget?.source === "draft" && isAppDirty
                                  ? t("请先保存设置再试运行")
                                  : t("添加附件")
                              }
                              disabled={runInputDisabled}
                              onClick={() => {
                                if (!runFileInputRef.current) return
                                runFileInputRef.current.value = ""
                                runFileInputRef.current.click()
                              }}
                            >
                              <PaperclipIcon />
                            </Button>
                          ) : null}
                          {form.interactionConfig.stt_type === "BROWSER" ? (
                            <SpeechInputButton
                              key={`${agent.id}:${runVersionNumber ?? "draft"}:${currentRun?.id ?? "new"}`}
                              value={runQuestion}
                              onChange={(value) => {
                                setRunQuestion(value)
                                if (runQuestionInvalid && value.trim()) {
                                  setRunQuestionInvalid(false)
                                }
                              }}
                              onError={(message) => notify("error", message)}
                              disabled={runInputDisabled}
                            />
                          ) : null}
                          <Button
                            type="submit"
                            size="icon"
                            className="size-9 rounded-full"
                            aria-label={t("发送问题")}
                            title={
                              runTarget?.source === "draft" && isAppDirty
                                ? t("请先保存设置再试运行")
                                : t("发送问题")
                            }
                            disabled={
                              runInputDisabled ||
                              !runTarget ||
                              !runQuestion.trim()
                            }
                          >
                            {isRunning ? (
                              <LoaderCircleIcon className="animate-spin" />
                            ) : (
                              <SendIcon />
                            )}
                          </Button>
                        </div>
                      </div>
                    </footer>
                  </form>
                </aside>
              ) : null}
            </>
          ) : (
            <main className="min-h-0 flex-1 overflow-y-auto bg-muted/20">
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
            </main>
          )}
        </div>
      </div>

      <Dialog open={runDetailsOpen} onOpenChange={setRunDetailsOpen}>
        <DialogContent className="max-h-[calc(100svh-2rem)] max-w-2xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden p-0">
          <DialogHeader className="border-b px-5 py-4">
            <DialogTitle>{t("执行详情")}</DialogTitle>
            <DialogDescription>
              {t("节点执行记录")}
              {currentRun
                ? ` · ${t("令牌 {count}", { count: currentRun.token_usage })}`
                : null}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 overflow-y-auto p-5">
            <div className="overflow-hidden rounded-lg border bg-muted/10">
              {executions.map((execution) => (
                <details
                  key={execution.id}
                  className="group border-b last:border-b-0"
                >
                  <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
                    <span
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        execution.status === "succeeded"
                          ? "bg-emerald-500"
                          : execution.status === "failed"
                            ? "bg-destructive"
                            : execution.status === "running"
                              ? "animate-pulse bg-sky-500"
                              : "bg-muted-foreground/40"
                      )}
                    />
                    <span
                      className="min-w-0 flex-1 truncate text-sm"
                      title={execution.node_id}
                    >
                      {workflowExecutionNodeLabel(
                        execution.node_id,
                        execution.node_type,
                        executionGraph,
                        t
                      )}
                    </span>
                    {execution.duration_ms !== null ? (
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t("{duration} 毫秒", {
                          duration: execution.duration_ms,
                        })}
                      </span>
                    ) : null}
                    <ChevronDownIcon
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                    />
                  </summary>
                  <div className="grid gap-3 border-t bg-muted/20 px-3 py-3">
                    {execution.error ? (
                      <section className="grid gap-1.5">
                        <h4 className="text-xs font-medium text-destructive">
                          {t("错误")}
                        </h4>
                        <p className="rounded-md bg-destructive/10 px-2.5 py-2 text-xs leading-5 [overflow-wrap:anywhere] break-words whitespace-pre-wrap text-destructive">
                          {workflowErrorMessage(execution.error, t)}
                        </p>
                        {agent.can_edit &&
                        workflowErrorMessage(execution.error, t) !==
                          execution.error ? (
                          <details className="text-xs text-muted-foreground">
                            <summary className="cursor-pointer">
                              {t("技术详情")}
                            </summary>
                            <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-muted p-2 [overflow-wrap:anywhere] whitespace-pre-wrap">
                              {execution.error}
                            </pre>
                          </details>
                        ) : null}
                        {failedNodes.includes(execution) ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="justify-self-start"
                            onClick={() => locateNode(execution.node_id)}
                          >
                            {t("定位节点")}
                          </Button>
                        ) : null}
                      </section>
                    ) : null}
                    <section className="grid gap-1.5">
                      <h4 className="text-xs font-medium text-muted-foreground">
                        {t("输出内容")}
                      </h4>
                      {Object.keys(execution.outputs).length ? (
                        <JsonBlock value={execution.outputs} />
                      ) : (
                        <p className="rounded-md border bg-background px-2.5 py-2 text-xs text-muted-foreground">
                          {t("暂无输出内容")}
                        </p>
                      )}
                    </section>
                    <section className="grid gap-1.5">
                      <h4 className="text-xs font-medium text-muted-foreground">
                        {t("输入内容")}
                      </h4>
                      <JsonBlock value={execution.inputs} />
                    </section>
                    {Object.keys(execution.model_usage).length ? (
                      <section className="grid gap-1.5">
                        <h4 className="text-xs font-medium text-muted-foreground">
                          {t("模型用量")}
                        </h4>
                        <JsonBlock value={execution.model_usage} />
                      </section>
                    ) : null}
                  </div>
                </details>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={historyOpen}
        onOpenChange={(open) => {
          if (!isRestoring) setHistoryOpen(open)
        }}
      >
        <DialogContent className="max-h-[calc(100svh-2rem)] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("版本历史")}</DialogTitle>
            <DialogDescription>
              {t("已发布版本不可修改，可恢复为新的草稿修订。")}
            </DialogDescription>
          </DialogHeader>
          <div className="divide-y rounded-md border">
            {versionLoadFailed ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 p-3 text-sm"
              >
                {t("版本记录加载失败")}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setVersionAttempt((n) => n + 1)}
                >
                  {t("重试")}
                </Button>
              </div>
            ) : null}
            {versions.length ? (
              versions.map((version) => (
                <div key={version.id} className="flex items-center gap-3 p-3">
                  <Badge>v{version.version_number}</Badge>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {t("草稿修订 {revision}", {
                        revision: version.definition_revision,
                      })}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {new Date(version.created_at).toLocaleString(undefined, {
                        timeZone: APP_TIME_ZONE,
                      })}{" "}
                      · {version.graph_hash.slice(0, 12)}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={
                      agent.status !== "active" ||
                      isRunning ||
                      isRunActive ||
                      isRestoring
                    }
                    onClick={() => {
                      setHistoryOpen(false)
                      openRunDialog(version.version_number)
                    }}
                  >
                    <PlayIcon />
                    {t("运行")}
                  </Button>
                  {agent.can_edit ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isSaving || isRestoring}
                      onClick={() => void handleRestore(version)}
                    >
                      {t("恢复")}
                    </Button>
                  ) : null}
                </div>
              ))
            ) : !versionLoadFailed ? (
              <p className="p-6 text-center text-sm text-muted-foreground">
                {t("暂无已发布版本")}
              </p>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={settingsOpen}
        onOpenChange={(open) => void changeSettingsOpen(open)}
      >
        <DialogContent className="max-h-[calc(100svh-2rem)] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("工作流设置")}</DialogTitle>
            <DialogDescription>
              {t("配置工作流的默认模型；知识库、工具和 Agent 由节点选择。")}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={async (event) => {
              event.preventDefault()
              if (await onSaveApp()) setSettingsOpen(false)
            }}
          >
            <Tabs.Root defaultValue="basic">
              <Tabs.List
                className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1"
                aria-label={t("工作流设置")}
              >
                {(["basic", "interaction"] as const).map((tab) => (
                  <Tabs.Trigger
                    key={tab}
                    value={tab}
                    className="cursor-pointer rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-xs"
                  >
                    {t(tab === "basic" ? "基本信息" : "交互设置")}
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
              <Tabs.Content value="basic">
                <AgentConfigFields
                  form={form}
                  setForm={setForm}
                  models={models}
                  knowledgeBases={knowledgeBases}
                  tools={tools}
                  token={token}
                  workspaceId={workspaceId}
                  readOnly={!agent.can_edit || isSavingApp}
                  t={t}
                />
              </Tabs.Content>
              <Tabs.Content value="interaction">
                <InteractionConfigFields
                  appType="workflow"
                  value={form.interactionConfig}
                  onChange={(interactionConfig) =>
                    setForm((current) => ({ ...current, interactionConfig }))
                  }
                  t={t}
                  idPrefix="workflow-settings"
                  readOnly={!agent.can_edit || isSavingApp}
                />
              </Tabs.Content>
            </Tabs.Root>
            <DialogFooter className="pt-5">
              <Button
                type="button"
                variant="outline"
                onClick={() => void changeSettingsOpen(false)}
              >
                {t("关闭")}
              </Button>
              <Button
                type="submit"
                disabled={isSavingApp || !form.name.trim() || !form.modelId}
              >
                {isSavingApp ? (
                  <LoaderCircleIcon className="animate-spin" />
                ) : (
                  <SaveIcon />
                )}
                {t("保存")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  )
}
