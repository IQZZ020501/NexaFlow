"use client"
import { useAgentQuestions } from "./agent-questions"
import {
  applyToolDecision,
  mergeToolCallApprovals,
} from "@/lib/agent-tool-approval"

import { mergeAgentRunSnapshot, mergeAgentRunStreamEvent } from "./agent-run-events"
export { mergeInitialAgentRun, mergeAgentRunSnapshot, mergeAgentRunStreamEvent } from "./agent-run-events"

import { useEventCallback } from "@/lib/use-event-callback"

import * as React from "react"
import { createUuid } from "@/lib/uuid"
import { LazyModelIcon as ModelIcon } from "@/components/llm/lazy-model-icon"
import dynamic from "next/dynamic"
import { useParams, useRouter } from "next/navigation"
import {
  CopyIcon,
  CopyPlusIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  LoaderCircleIcon,
  PencilIcon,
  PlusIcon,
  ShieldCheckIcon,
  Trash2Icon,
  WorkflowIcon,
} from "lucide-react"

import {
  PermissionBadge,
  StatusBadge,
} from "@/components/knowledge/status-badges"
import { TopLoadingBar } from "@/components/app/top-progress"
import { NoWorkspace } from "@/components/app/no-workspace"
import { DetailLoading } from "@/components/app/detail-loading"
import { PageLoading } from "@/components/app/page-loading"
import { feedbackConfirmationLabel } from "@/components/app/run-action-bar"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import {
  ApplicationImport,
  downloadApplication,
} from "@/components/agents/application-transfer"
import { AgentChatIcon } from "@/components/agents/agent-chat-icon"
import { AgentConfigFields } from "@/components/agents/agent-config-fields"
import { WorkflowCreateDialog } from "@/components/agents/workflow-create-dialog"
import { AgentDetailWorkspace } from "@/components/agents/agent-detail-workspace"
import type { AgentChatComposerApi } from "@/components/agents/agent-chat-composer"
import { runAttachmentFromFile } from "@/components/agents/agent-attachment-list"
import { isPastedTextUpload } from "@/lib/agent-upload"
import { AgentPermissionsDialog } from "@/components/agents/agent-permissions-dialog"
import {
  ResourceBulkMoveBar,
  toggleResourceSelection,
} from "@/components/resource-folders/resource-bulk-move-bar"
import { ResourceFolderLayout } from "@/components/resource-folders/resource-folder-layout"
import {
  ResourceFolderSidebar,
  ResourceMoveDialog,
  type ResourceMoveTarget,
} from "@/components/resource-folders/resource-folder-controls"
import {
  ResourceSearchInput,
  ResourceSortDropdown,
} from "@/components/resource-folders/resource-list-filters"
import { sortResources, type ResourceSortKey } from "@/lib/resource-sort"
import { canKeepSnapshot, refreshCards, useResourcePage } from "@/components/resource-folders/resource-page-cache"
import { useResourceFolders } from "@/components/resource-folders/use-resource-folders"
import { Badge } from "@/components/ui/badge"
import { IconButton } from "@/components/ui/icon-button"
import { CardMoreMenu } from "@/components/ui/card-more-menu"
import {
  ResourceCard,
  ResourceCardFooter,
  ResourceCardHeader,
  ResourceCardActions,
  ResourceCardIcon,
  ResourceCardMeta,
  ResourceCardSpecs,
  ResourceCardTitle,
  resourceCardClass,
  resourceCardGridClass,
} from "@/components/ui/resource-card"
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { Spec } from "@/components/ui/spec"
import { copyText } from "@/lib/clipboard"
import { promptVariablesError } from "@/lib/agent-prompt-variables"
import {
  mergeAgentSessionInputReceipt,
} from "@/lib/agent-session-handoff"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { languageLocales } from "@/i18n"
import {
  cancelAgentRun,
  answerAgentQuestion,
  sendAgentSessionInput,
  cloneApplication,
  createAgent,
  deleteAgent,
  exportApplication,
  grantAgentPermission,
  getAgent,
  listAllAgents,
  listAgentPermissions,
  listAgentRunToolCalls,
  listAgentRuns,
  listAgents,
  observeAgentRun,
  regenerateAgentRun,
  resolveAgentToolCall,
  revokeAgentPermission,
  setAgentRunFeedback,
  streamAgentRun,
  uploadAgentFiles,
  updateAgent,
  type Agent,
  type AgentApprovalMode,
  type AgentIntegrationSelection,
  type AgentInteractionConfig,
  type AgentPermission,
  type AgentPublicationScope,
  type AppType,
  type AgentRun,
  type AgentRunStreamEvent,
  type AgentAvatar,
  type AgentToolCall,
} from "@/lib/api/agents"
import type { AgentSkillRef } from "@/lib/api/agent-skills"
import { createStreamEventBatcher } from "@/lib/stream-batcher"
import { listAgentSkills, type AgentSkill } from "@/lib/api/agent-skills"
import { listKnowledgeBases, type KnowledgeBase } from "@/lib/api/knowledge"
import { updateWorkflowDefinition } from "@/lib/api/workflows"
import {
  createWorkflowTemplate,
  WORKFLOW_TEMPLATES,
  type WorkflowTemplate,
} from "@/lib/workflows/templates"
import { listRegisteredModels, type RegisteredModel } from "@/lib/api/llm"
import { listMcpServers, type McpServer } from "@/lib/api/mcp"
import {
  getTool,
  listAllTools,
  type ToolDetail,
  type ToolRef,
  type ToolSummary,
} from "@/lib/api/tools"
import { selectToolGroup } from "@/lib/tool-groups"
import { isToolUsable } from "@/lib/tool-visibility"
import { listWorkspaceMembers, type WorkspaceMember } from "@/lib/api/system"
import { CARD_BATCH_SIZE, useFilteredCardScroll } from "@/lib/use-infinite-scroll"
import { ApiError } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"
import { latestRunVersions } from "@/lib/run-versions"
import {
  formatDateTime,
  formatUserIdentity,
  getMembershipRole,
} from "@/lib/display"
import { appViewPath, type AgentDetailView } from "@/lib/agent-views"
import {
  defaultInteractionConfig,
  normalizeInteractionConfigForAppType,
} from "@/lib/interaction-config"

const WorkflowDetailWorkspace = dynamic(
  () =>
    import("@/components/workflows/workflow-detail-workspace").then(
      (module) => module.WorkflowDetailWorkspace
    ),
  { ssr: false, loading: DetailLoading }
)

export type AgentFormState = {
  id: string | null
  avatarPreview?: AgentAvatar
  avatarUploading?: boolean
  appType: AppType
  name: string
  description: string
  interactionConfig: AgentInteractionConfig
  modelId: string
  imageModelId: string
  instructions: string
  knowledgeBaseIds: string[]
  tools: ToolRef[]
  integrations?: Agent["integrations"]
  skills?: AgentSkillRef[]
  status: Agent["status"]
}

const DEFAULT_AGENT_TOOL_NAMES = new Set([
  "documents_skill",
  "spreadsheets_skill",
  "pdf_skill",
  "pptx_skill",
])

const EMPTY_FORM: AgentFormState = {
  id: null,
  appType: "agent",
  name: "",
  description: "",
  interactionConfig: defaultInteractionConfig(),
  modelId: "",
  imageModelId: "",
  instructions: "",
  knowledgeBaseIds: [],
  tools: [],
  skills: [],
  status: "active",
}

type ToolCatalogState = {
  agentId: string | null
  workspaceId: string | null
  tools: ToolSummary[]
  workflowTools: ToolDetail[]
  error: string | null
}

const EMPTY_TOOL_CATALOG: ToolCatalogState = {
  agentId: null,
  workspaceId: null,
  tools: [],
  workflowTools: [],
  error: null,
}

function formFromAgent(agent: Agent, previous?: AgentFormState): AgentFormState {
  const avatar = previous?.id === agent.id ? previous.avatarPreview : undefined
  return {
    id: agent.id,
    appType: agent.app_type,
    name: agent.name,
    description: agent.description,
    interactionConfig: structuredClone(agent.interaction_config),
    avatarPreview:
      avatar?.avatar_key === agent.interaction_config.appearance?.avatar_key
        ? avatar
        : undefined,
    modelId: agent.model_id,
    imageModelId: agent.image_model_id ?? "",
    instructions: agent.instructions,
    knowledgeBaseIds: [...agent.knowledge_base_ids],
    tools: (agent.tools ?? []).map((tool) => ({ ...tool })),
    integrations: structuredClone(agent.integrations ?? []),
    skills: (agent.skills ?? []).map((skill) => ({ ...skill })),
    status: agent.status,
  }
}

// A cleared optional field and its absent server default are equivalent.
function interactionKey(config: AgentInteractionConfig) {
  return JSON.stringify(config, (key, value) => {
    if (key === "stt_type" && value === "NONE") return undefined
    if (key === "behavior_rules" && value === "") return undefined
    if (Array.isArray(value) && value.length === 0) return undefined
    return value
  })
}

function sameValues(left: string[], right: string[]) {
  return (
    left.length === right.length && left.every((value) => right.includes(value))
  )
}

export function isCurrentAgentConversation(
  currentConversationId: string | null,
  expectedConversationId: string | null
) {
  return currentConversationId === expectedConversationId
}

export function isAgentListLoading(
  workspaceId: string | null,
  isLoading: boolean,
  isMissingAgentLoading: boolean
) {
  return Boolean(workspaceId && (isLoading || isMissingAgentLoading))
}

export function isAgentFormDirty(form: AgentFormState, agent: Agent) {
  const operations = (integrations: Agent["integrations"]) =>
    (integrations ?? []).flatMap(({ provider, operations }) =>
      operations.map((operation) => `${provider}:${operation}`)
    )
  const formTools = form.tools.map(
    (tool) => `${tool.tool_id}:${tool.version_id}`
  )
  const agentTools = (agent.tools ?? []).map(
    (tool) => `${tool.tool_id}:${tool.version_id}`
  )
  const formSkills = (form.skills ?? []).map(
    (skill) => `${skill.skill_id}:${skill.version_id}`
  )
  const agentSkills = (agent.skills ?? []).map(
    (skill) => `${skill.skill_id}:${skill.version_id}`
  )
  return (
    form.name.trim() !== agent.name ||
    form.description.trim() !== agent.description ||
    interactionKey(form.interactionConfig) !==
      interactionKey(agent.interaction_config) ||
    form.modelId !== agent.model_id ||
    form.imageModelId !== (agent.image_model_id ?? "") ||
    form.instructions.trim() !== agent.instructions ||
    form.status !== agent.status ||
    (form.appType === "agent" &&
      (!sameValues(form.knowledgeBaseIds, agent.knowledge_base_ids) ||
        !sameValues(formTools, agentTools) ||
        !sameValues(operations(form.integrations), operations(agent.integrations)) ||
        !sameValues(formSkills, agentSkills)))
  )
}

type AgentsPageProps = {
  initialConversationId?: string | null
  initialView?: AgentDetailView
  hasLegacyView?: boolean
  workflowCanvasMode?: boolean
}

/**
 * Renders the workspace application list or the selected Agent or workflow workspace.
 *
 * @returns The application management interface, or `null` when session data is unavailable.
 */
export function AgentsPage({
  initialConversationId = null,
  initialView = "overview",
  hasLegacyView = false,
  workflowCanvasMode = false,
}: AgentsPageProps) {
  const router = useRouter()
  const params = useParams<{ id?: string }>()
  const selectedAgentId = params.id ?? null
  const { language, t } = useLanguage()
  const { getToken, isAuthenticated, me, selectedWorkspaceId, notify } = useSession()
  const askSuggested = useEventCallback((suggested: string) =>
    handleAsk(undefined, suggested),
  )
  const regenerateRun = useEventCallback(handleRegenerateRun)
  const submitRunFeedback = useEventCallback(handleRunFeedback)
  const decideToolCall = useEventCallback(handleToolCallDecision)

  const token = isAuthenticated ? getToken : null
  const pageCache = useResourcePage("application", !selectedAgentId)
  const cached = pageCache.initial
  const resourceFolders = useResourceFolders("application", cached)
  const { isInSelectedFolder } = resourceFolders
  const [confirmAction, confirmDialog] = useConfirmDialog()
  const [agents, setAgents] = React.useState<Agent[]>(cached?.items ?? [])
  const [transferring, setTransferring] = React.useState(false)
  const [models, setModels] = React.useState<RegisteredModel[]>(cached?.models ?? [])
  const [knowledgeBases, setKnowledgeBases] = React.useState<KnowledgeBase[]>(
    cached?.bases ?? []
  )
  const [agentSkills, setAgentSkills] = React.useState<AgentSkill[]>(cached?.skills ?? [])
  const [mcpServers, setMcpServers] = React.useState<McpServer[]>([])
  const [workflowAgents, setWorkflowAgents] = React.useState<Agent[]>([])
  const [toolCatalog, setToolCatalog] =
    React.useState<ToolCatalogState>(EMPTY_TOOL_CATALOG)
  const [runs, setRuns] = React.useState<AgentRun[]>([])
  const [toolCallsByRun, setToolCallsByRun] = React.useState<
    Record<string, AgentToolCall[]>
  >({})
  const [resolvingCallId, setResolvingCallId] = React.useState<string | null>(
    null
  )
  const composerApiRef = React.useRef<AgentChatComposerApi | null>(null)
  const [approvalMode, setApprovalMode] =
    React.useState<AgentApprovalMode>("always_ask")
  const [agentFiles, setAgentFiles] = React.useState<File[]>([])
  const [pendingQuestion, setPendingQuestion] = React.useState<string | null>(
    null
  )
  const [askAbortController, setAskAbortController] =
    React.useState<AbortController | null>(null)
  const regenerateAbortRef = React.useRef<AbortController | null>(null)
  const liveRunIdRef = React.useRef<string | null>(null)
  const tokenRef = React.useRef(token)
  const hasToken = Boolean(token)

  React.useLayoutEffect(() => {
    tokenRef.current = token
  }, [token])
  const sessionInputRef = React.useRef<{
    input_id: string
    mode: "follow_up"
    content: string
  } | null>(null)
  const sessionInputBusyRef = React.useRef(false)
  const [form, setForm] = React.useState<AgentFormState>(EMPTY_FORM)
  const [workflowTemplate, setWorkflowTemplate] =
    React.useState<WorkflowTemplate>("blank")
  const [isLoading, setIsLoading] = React.useState(true)
  const [isRunsLoading, setIsRunsLoading] = React.useState(
    Boolean(initialConversationId)
  )
  const [isDialogOpen, setIsDialogOpen] = React.useState(false)
  const [isChooserOpen, setIsChooserOpen] = React.useState(false)
  const createTriggerRef = React.useRef<HTMLButtonElement>(null)
  const [isSaving, setIsSaving] = React.useState(false)
  const [isPublishing, setIsPublishing] = React.useState(false)
  const [deleteAgentTarget, setDeleteAgentTarget] =
    React.useState<Agent | null>(null)
  const [moveTarget, setMoveTarget] = React.useState<ResourceMoveTarget>(null)
  const [selectedAgentIds, setSelectedAgentIds] = React.useState<string[]>([])
  const [isBatchManaging, setIsBatchManaging] = React.useState(false)
  const [isDeletingAgent, setIsDeletingAgent] = React.useState(false)
  const [isStreaming, setIsAsking] = React.useState(false)
  const resumedRun = runs.find(
    (run) =>
      (run.questions?.length ||
        run.events.some((event) => event.tool_name === "spawn_agent")) &&
      [
        "queued",
        "running",
        "awaiting_input",
        "awaiting_approval",
        "awaiting_child",
      ].includes(run.status)
  )
  const isAsking = isStreaming || !!resumedRun
  const [regeneratingRunId, setRegeneratingRunId] = React.useState<
    string | null
  >(null)
  const [feedbackPendingRunId, setFeedbackPendingRunId] = React.useState<
    string | null
  >(null)
  const [agentSearch, setAgentSearch] = React.useState(cached?.search ?? "")
  const [agentSortKey, setAgentSortKey] =
    React.useState<ResourceSortKey>(cached?.sort ?? "updated_at")
  const [agentsHasMore, setAgentsHasMore] = React.useState(cached?.hasMore ?? true)
  const [listedAgentsCount, setListedAgentsCount] = React.useState(cached?.offset ?? 0)
  const [isAgentsLoadingMore, setIsAgentsLoadingMore] = React.useState(false)
  const [permissionAgent, setPermissionAgent] = React.useState<Agent | null>(
    null
  )
  const [permissionMembers, setPermissionMembers] = React.useState<
    WorkspaceMember[]
  >([])
  const [agentPermissions, setAgentPermissions] = React.useState<
    AgentPermission[]
  >([])
  const [isPermissionsLoading, setIsPermissionsLoading] = React.useState(false)
  const [isPermissionsSaving, setIsPermissionsSaving] = React.useState(false)
  const permissionRequestRef = React.useRef(0)
  const toolCatalogRequestRef = React.useRef(0)
  const workflowAgentsRequestRef = React.useRef(0)
  const workspaceDataRequestRef = React.useRef(0)
  const agentsLoadingMoreRef = React.useRef(false)
  const activeConversationIdRef = React.useRef<string | null>(
    initialConversationId
  )
  const [failedAgentId, setFailedAgentId] = React.useState<string | null>(null)
  const [listFailed, setListFailed] = React.useState(false)
  const [activeView, setActiveView] =
    React.useState<AgentDetailView>(initialView)

  React.useLayoutEffect(() => {
    if (!selectedWorkspaceId || listFailed || (isLoading && !cached)) return
    pageCache.save({
      items: agents, models, bases: knowledgeBases, skills: agentSkills,
      offset: listedAgentsCount, hasMore: agentsHasMore,
      search: agentSearch, sort: agentSortKey,
      folders: resourceFolders.folders, selectedFolderId: resourceFolders.selectedFolderId,
    })
  })

  const selectedAgent =
    agents.find(
      (agent) =>
        agent.id === selectedAgentId && agent.workspace_id === selectedWorkspaceId
    ) ?? null
  // Render the preview with its configured starters from the first frame.
  if (selectedAgent && form.id !== selectedAgent.id) {
    setForm(formFromAgent(selectedAgent))
  }
  const hasCurrentToolCatalog =
    toolCatalog.agentId === selectedAgentId &&
    toolCatalog.workspaceId === selectedWorkspaceId
  const tools = hasCurrentToolCatalog ? toolCatalog.tools : []
  const toolsError = hasCurrentToolCatalog ? toolCatalog.error : null
  const selectedAppType = selectedAgent?.app_type ?? null
  const needsToolCatalog =
    selectedAppType === "workflow"
      ? workflowCanvasMode
      : selectedAppType === "agent" &&
        activeView === "settings" &&
        !workflowCanvasMode
  const isToolsLoading = needsToolCatalog && !hasCurrentToolCatalog
  const isDirty = selectedAgent ? isAgentFormDirty(form, selectedAgent) : false
  const workspaceRole = getMembershipRole(me, selectedWorkspaceId)
  const canManagePublishing = workspaceRole === "admin"
  const activeModels = models.filter(
    (model) => model.model_type === "LLM" && model.status === "active"
  )
  const filteredAgents = React.useMemo(() => {
    const search = agentSearch.trim().toLowerCase()
    const inFolder = agents.filter((agent) =>
      isInSelectedFolder(agent.folder_id)
    )
    const matched = search
      ? inFolder.filter((agent) => {
          const model = models.find((item) => item.id === agent.model_id)
          return [agent.name, agent.description, model?.name ?? ""].some(
            (value) => value.toLowerCase().includes(search)
          )
        })
      : inFolder
    return sortResources(
      matched,
      agentSortKey,
      languageLocales[language],
      (agent) => agent.name
    )
  }, [agentSearch, agentSortKey, agents, language, models, isInSelectedFolder])
  const movableAgentIds = filteredAgents
    .filter((agent) => agent.can_edit)
    .map((agent) => agent.id)

  const reportError = React.useCallback(
    (error: unknown) => notify("error", getErrorMessage(error, t)),
    [notify, t]
  )

  const openTransferredApp = useEventCallback((created: Agent, copied = false) => {
    if (selectedAgentId || created.workspace_id !== selectedWorkspaceId) return
    setAgents((items) => [created, ...items])
    notify("success", t(copied ? "应用已复制" : "应用已导入"))
    router.push(appViewPath(created.id, created.app_type, "settings"))
  })

  async function transferApplication(agent: Agent, action: "clone" | "export") {
    if (!token || !selectedWorkspaceId || transferring || !agent.can_edit) return
    setTransferring(true)
    try {
      if (action === "clone") {
        const suffix = ` ${t("副本")}`
        const name = Array.from(agent.name).slice(0, 120 - suffix.length).join("") + suffix
        openTransferredApp(
          await cloneApplication(token, selectedWorkspaceId, agent.id, name),
          true
        )
      } else {
        const file = await exportApplication(token, selectedWorkspaceId, agent.id)
        if (file.type !== "application/octet-stream" || !file.size) {
          notify("error", t("未收到有效的应用文件。"))
          return
        }
        downloadApplication(agent.name, file)
        notify("success", t("导出的 .nf 文件未加密，请仅与可信人员分享。"))
      }
    } catch (error) {
      reportError(error)
    } finally {
      setTransferring(false)
    }
  }

  async function copyPublicLink(agentId: string) {
    try {
      await copyText(`${window.location.origin}/chat/${agentId}`)
      notify("success", t("已复制"))
    } catch {
      notify("error", t("复制失败"))
    }
  }

  const loadToolCatalog = React.useCallback(async () => {
    const requestId = ++toolCatalogRequestRef.current
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken || !selectedWorkspaceId || !selectedAgentId) {
      return
    }

    try {
      const tools = (await listAllTools(currentToken, selectedWorkspaceId)).filter(
        (tool) => tool.can_view
      )
      if (requestId !== toolCatalogRequestRef.current) return
      // Only the workflow canvas consumes version schemas and call policies.
      const workflowTools: ToolDetail[] = []
      let error: string | null = null
      if (workflowCanvasMode) {
        const batchSize = 8
        for (let index = 0; index < tools.length; index += batchSize) {
          const batch = await Promise.allSettled(
            tools
              .slice(index, index + batchSize)
              .map((tool) => getTool(currentToken, selectedWorkspaceId, tool.id))
          )
          if (requestId !== toolCatalogRequestRef.current) return
          for (const result of batch) {
            if (result.status === "fulfilled") workflowTools.push(result.value)
            else error ??= getErrorMessage(result.reason, t)
          }
        }
      }
      setToolCatalog({
        agentId: selectedAgentId,
        workspaceId: selectedWorkspaceId,
        tools,
        workflowTools,
        error,
      })
    } catch (error) {
      if (requestId !== toolCatalogRequestRef.current) return
      setToolCatalog({
        ...EMPTY_TOOL_CATALOG,
        agentId: selectedAgentId,
        workspaceId: selectedWorkspaceId,
        error: getErrorMessage(error, t),
      })
    }
  }, [hasToken, selectedAgentId, selectedWorkspaceId, t, workflowCanvasMode])

  const retryToolCatalog = React.useCallback(() => {
    setToolCatalog(EMPTY_TOOL_CATALOG)
  }, [])

  const loadWorkflowAgents = React.useEffectEvent(async () => {
    const requestId = ++workflowAgentsRequestRef.current
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken || !selectedWorkspaceId) {
      setWorkflowAgents([])
      return
    }
    try {
      const nextAgents = await listAllAgents(
        currentToken,
        selectedWorkspaceId,
        // Direct links may prepend a separate detail to the first list page.
        agents.slice(-listedAgentsCount)
      )
      if (requestId === workflowAgentsRequestRef.current) {
        setWorkflowAgents(nextAgents)
      }
    } catch (error) {
      if (requestId !== workflowAgentsRequestRef.current) return
      setWorkflowAgents([])
      reportError(error)
    }
  })

  const loadRunToolCalls = React.useCallback(
    async (agentId: string, runId: string, conversationId: string) => {
      const currentToken = tokenRef.current
      if (
        !hasToken ||
        !currentToken ||
        !selectedWorkspaceId ||
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      const calls = await listAgentRunToolCalls(
        currentToken,
        selectedWorkspaceId,
        agentId,
        runId
      )
      if (
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      setToolCallsByRun((current) => ({
        ...current,
        [runId]: mergeToolCallApprovals(current[runId], calls),
      }))
    },
    [hasToken, selectedWorkspaceId]
  )

  const applyStreamEvents = React.useCallback(
    (
      conversationId: string,
      runId: string,
      streamEvents: AgentRunStreamEvent[],
      placeholderId?: string
    ) => {
      if (
        streamEvents.length === 0 ||
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      setRuns((current) =>
        streamEvents.reduce(
          (acc, streamEvent) =>
            mergeAgentRunStreamEvent(acc, runId, streamEvent, placeholderId),
          current
        )
      )
      for (const streamEvent of streamEvents) {
        if (
          streamEvent.type === "approval_required" ||
          streamEvent.type === "approval_resolved"
        ) {
          if (selectedAgentId) {
            void loadRunToolCalls(selectedAgentId, runId, conversationId).catch(
              (error: unknown) => {
                if (
                  isCurrentAgentConversation(
                    activeConversationIdRef.current,
                    conversationId
                  )
                ) {
                  reportError(error)
                }
              }
            )
          }
        }
      }
    },
    [loadRunToolCalls, reportError, selectedAgentId]
  )

  const loadWorkspaceData = React.useCallback(async () => {
    const requestId = ++workspaceDataRequestRef.current
    permissionRequestRef.current += 1
    setPermissionAgent(null)
    setPermissionMembers([])
    setAgentPermissions([])
    setIsPermissionsLoading(false)
    setIsPermissionsSaving(false)
    setFailedAgentId(null)
    setListFailed(false)
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken || !selectedWorkspaceId) {
      setAgents([])
      setModels([])
      setKnowledgeBases([])
      setAgentSkills([])
      setMcpServers([])
      setToolCatalog(EMPTY_TOOL_CATALOG)
      setWorkflowAgents([])
      setListedAgentsCount(0)
      setIsLoading(false)
      return
    }
    setIsLoading(true)
    const previous = selectedAgentId ? undefined : pageCache.read()
    let fetchingDetail = false
    try {
      const [
        { items: listedAgents, hasMore },
        nextModels,
        nextKnowledgeBases,
        nextMcpServers,
        nextAgentSkills,
      ] = await Promise.all([
        refreshCards(
          previous?.offset ?? 0,
          (options) => listAgents(currentToken, selectedWorkspaceId, options),
          () => requestId === workspaceDataRequestRef.current
        ),
        listRegisteredModels(currentToken, selectedWorkspaceId),
        listKnowledgeBases(currentToken, selectedWorkspaceId),
        listMcpServers(currentToken, selectedWorkspaceId),
        listAgentSkills(currentToken, selectedWorkspaceId).catch(() => []),
      ])
      if (requestId !== workspaceDataRequestRef.current) return
      // A direct link can point outside the first page. Resolve it before
      // rendering the detail, keeping pagination based on the list alone.
      // A local write that finished during revalidation wins over the older read.
      if (previous && previous.items !== pageCache.read()?.items) return
      let linkedAgent: Agent | null = null
      if (
        selectedAgentId &&
        !listedAgents.some((agent) => agent.id === selectedAgentId)
      ) {
        fetchingDetail = true
        linkedAgent = await getAgent(
          currentToken,
          selectedWorkspaceId,
          selectedAgentId
        )
        if (requestId !== workspaceDataRequestRef.current) return
      }
      setAgents(linkedAgent ? [linkedAgent, ...listedAgents] : listedAgents)
      setListedAgentsCount(listedAgents.length)
      setAgentsHasMore(hasMore)
      setModels(nextModels)
      setKnowledgeBases(nextKnowledgeBases)
      setAgentSkills(nextAgentSkills)
      setMcpServers(nextMcpServers)
    } catch (error) {
      if (requestId !== workspaceDataRequestRef.current) return
      if (previous && canKeepSnapshot(error)) {
        reportError(error)
        return
      }
      pageCache.clear()
      setAgents([])
      setModels([])
      setKnowledgeBases([])
      setAgentSkills([])
      setMcpServers([])
      setListedAgentsCount(0)
      if (
        fetchingDetail &&
        error instanceof ApiError &&
        [403, 404].includes(error.status)
      ) {
        reportError(error)
        router.replace("/app/apps")
      } else if (selectedAgentId) {
        setFailedAgentId(selectedAgentId)
      } else {
        setListFailed(true)
        reportError(error)
      }
    } finally {
      if (requestId === workspaceDataRequestRef.current) setIsLoading(false)
    }
  }, [
    hasToken,
    pageCache,
    reportError,
    router,
    selectedAgentId,
    selectedWorkspaceId,
    setAgents,
  ])

  const loadMoreAgents = React.useCallback(async () => {
    if (!token || !selectedWorkspaceId) {
      return
    }
    if (isLoading || agentsLoadingMoreRef.current || !agentsHasMore) {
      return
    }
    agentsLoadingMoreRef.current = true
    setIsAgentsLoadingMore(true)
    const requestId = workspaceDataRequestRef.current
    try {
      const batch = await listAgents(token, selectedWorkspaceId, {
        limit: CARD_BATCH_SIZE,
        offset: listedAgentsCount,
      })
      if (requestId !== workspaceDataRequestRef.current) return
      setAgents((current) => {
        const existingIds = new Set(current.map((agent) => agent.id))
        return [
          ...current,
          ...batch.filter((agent) => !existingIds.has(agent.id)),
        ]
      })
      setListedAgentsCount((current) => current + batch.length)
      setAgentsHasMore(batch.length === CARD_BATCH_SIZE)
    } catch (error) {
      if (requestId !== workspaceDataRequestRef.current) return
      reportError(error)
    } finally {
      agentsLoadingMoreRef.current = false
      setIsAgentsLoadingMore(false)
    }
  }, [
    agentsHasMore,
    isLoading,
    listedAgentsCount,
    reportError,
    selectedWorkspaceId,
    setAgents,
    token,
  ])

  const agentsListEndRef = useFilteredCardScroll(
    loadMoreAgents,
    agents.length,
    filteredAgents.length,
    agentsHasMore && !isLoading && !selectedAgentId
  )
  const isAgentListBusy = isAgentListLoading(
    selectedWorkspaceId,
    isLoading && !cached,
    Boolean(
      selectedAgentId && !selectedAgent && failedAgentId !== selectedAgentId
    )
  )

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadWorkspaceData()
    return () => {
      workspaceDataRequestRef.current += 1
    }
  }, [loadWorkspaceData])

  React.useEffect(() => {
    if (!needsToolCatalog || hasCurrentToolCatalog) {
      toolCatalogRequestRef.current += 1
      return
    }
    void loadToolCatalog()
    return () => {
      toolCatalogRequestRef.current += 1
    }
  }, [loadToolCatalog, needsToolCatalog, hasCurrentToolCatalog])

  React.useEffect(() => {
    if (!workflowCanvasMode || selectedAppType !== "workflow" || !agentsHasMore) {
      workflowAgentsRequestRef.current += 1
      // oxlint-disable-next-line react/set-state-in-effect
      setWorkflowAgents([])
      return
    }
    void loadWorkflowAgents()
    return () => {
      workflowAgentsRequestRef.current += 1
    }
  }, [
    agentsHasMore,
    hasToken,
    selectedAgentId,
    selectedAppType,
    selectedWorkspaceId,
    workflowCanvasMode,
  ])

  React.useEffect(() => {
    activeConversationIdRef.current = initialConversationId
    composerApiRef.current?.clearContext()
    // oxlint-disable-next-line react/set-state-in-effect
    setRegeneratingRunId(null)
    setFeedbackPendingRunId(null)
  }, [initialConversationId, selectedAgentId])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setActiveView(initialView)
  }, [initialView, selectedAgentId])

  React.useEffect(
    () => () => {
      askAbortController?.abort()
      regenerateAbortRef.current?.abort()
      regenerateAbortRef.current = null
    },
    [askAbortController, selectedAgentId]
  )

  const redirectToAgent = workflowCanvasMode && selectedAppType === "agent"
  const redirectToCanvas =
    !workflowCanvasMode &&
    selectedAppType === "workflow" &&
    activeView === "settings"

  React.useEffect(() => {
    if (!selectedAppType || !selectedAgentId) return
    if (redirectToAgent) {
      router.replace(appViewPath(selectedAgentId, "agent", "overview"))
      return
    }
    if (hasLegacyView && !workflowCanvasMode) {
      router.replace(
        appViewPath(
          selectedAgentId,
          selectedAppType,
          activeView,
          initialConversationId
        )
      )
      return
    }
    if (redirectToCanvas) {
      router.replace(appViewPath(selectedAgentId, "workflow", "settings"))
    }
  }, [
    activeView,
    hasLegacyView,
    initialConversationId,
    redirectToAgent,
    redirectToCanvas,
    router,
    selectedAppType,
    selectedAgentId,
    workflowCanvasMode,
  ])

  React.useEffect(() => {
    const currentToken = tokenRef.current
    if (
      !hasToken ||
      !currentToken ||
      !selectedWorkspaceId ||
      !selectedAgentId ||
      !selectedAppType ||
      selectedAppType === "workflow"
    ) {
      setRuns([])
      setToolCallsByRun({})
      return
    }
    if (activeView !== "settings") {
      return
    }
    let isCurrent = true
    const requestedConversationId = activeConversationIdRef.current
    if (!requestedConversationId) {
      const conversationId = createUuid()
      activeConversationIdRef.current = conversationId
      setRuns([])
      setIsRunsLoading(false)
      window.history.replaceState(
        null,
        "",
        appViewPath(selectedAgentId, "agent", "settings", conversationId)
      )
      return
    }
    let expectedConversationId = requestedConversationId
    const observers: AbortController[] = []
    setIsRunsLoading(true)
    listAgentRuns(
      currentToken,
      selectedWorkspaceId,
      selectedAgentId,
      requestedConversationId
    )
      .then((nextRuns) => {
        if (
          !isCurrent ||
          !isCurrentAgentConversation(
            activeConversationIdRef.current,
            expectedConversationId
          )
        ) {
          return
        }
        const resolvedConversationId = requestedConversationId
        activeConversationIdRef.current = resolvedConversationId
        expectedConversationId = resolvedConversationId
        const visibleRuns = latestRunVersions(
          nextRuns.filter(
            (run) => run.conversation_id === resolvedConversationId
          )
        )
        setRuns(visibleRuns)
        for (const run of visibleRuns) {
          if (run.status === "awaiting_approval") {
            void loadRunToolCalls(
              selectedAgentId,
              run.id,
              resolvedConversationId
            ).catch((error: unknown) => {
              if (
                isCurrent &&
                isCurrentAgentConversation(
                  activeConversationIdRef.current,
                  resolvedConversationId
                )
              ) {
                reportError(error)
              }
            })
          }
          if (
            ![
              "queued",
              "running",
              "awaiting_approval",
              "awaiting_input",
              "awaiting_child",
            ].includes(run.status)
          ) {
            continue
          }
          const observerToken = tokenRef.current
          if (!observerToken) continue
          const controller = new AbortController()
          observers.push(controller)
          const batcher = createStreamEventBatcher<AgentRunStreamEvent>(
            (event) =>
              event.type === "answer_delta" ||
              event.type === "reasoning_delta" ||
              event.type === "tool_input_delta",
            (events) => applyStreamEvents(resolvedConversationId, run.id, events)
          )
          controller.signal.addEventListener("abort", () => batcher.cancel(), {
            once: true,
          })
          void observeAgentRun(
            observerToken,
            selectedWorkspaceId,
            selectedAgentId,
            run.id,
            (streamEvent) => batcher.push(streamEvent),
            controller.signal
          )
            .catch((error: unknown) => {
              if (
                !controller.signal.aborted &&
                isCurrentAgentConversation(
                  activeConversationIdRef.current,
                  resolvedConversationId
                )
              ) {
                reportError(error)
              }
            })
            .finally(() => batcher.flushNow())
        }
      })
      .catch((error: unknown) => {
        if (
          isCurrent &&
          isCurrentAgentConversation(
            activeConversationIdRef.current,
            expectedConversationId
          )
        ) {
          setRuns([])
          reportError(error)
        }
      })
      .finally(() => {
        if (
          isCurrent &&
          isCurrentAgentConversation(
            activeConversationIdRef.current,
            expectedConversationId
          )
        ) {
          setIsRunsLoading(false)
        }
      })
    return () => {
      isCurrent = false
      observers.forEach((controller) => controller.abort())
    }
  }, [
    applyStreamEvents,
    hasToken,
    loadRunToolCalls,
    reportError,
    initialConversationId,
    selectedAgentId,
    selectedAppType,
    selectedWorkspaceId,
    activeView,
  ])

  React.useLayoutEffect(() => {
    if (resumedRun) liveRunIdRef.current = resumedRun.id
  }, [resumedRun])

  const { waiting, answerDraft, answerQuestion } = useAgentQuestions(
    runs,
    setRuns,
    sessionInputBusyRef,
    composerApiRef,
    (runId, questionId, answer, generation) => {
      if (!token || !selectedWorkspaceId || !selectedAgent) return
      return answerAgentQuestion(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        runId,
        questionId,
        answer,
        generation
      )
    },
    reportError
  )

  if (!token || !me) return null

  function modelLine(modelId: string) {
    const model = models.find((item) => item.id === modelId)
    if (!model) {
      return t("未连接")
    }
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        <ModelIcon
          model={model.model_name}
          size={14}
          type="color"
          className="shrink-0"
        />
        <span className="truncate">{model.name}</span>
      </span>
    )
  }

  function openCreateDialog(event: React.MouseEvent<HTMLButtonElement>) {
    createTriggerRef.current = event.currentTarget
    setForm({ ...EMPTY_FORM, modelId: activeModels[0]?.id ?? "" })
    setWorkflowTemplate("blank")
    setIsChooserOpen(true)
  }

  function restoreCreateFocus(event: Event) {
    event.preventDefault()
    createTriggerRef.current?.focus({ preventScroll: true })
  }

  function templateName(template: WorkflowTemplate) {
    const label = t(WORKFLOW_TEMPLATES.find(({ id }) => id === template)!.label)
    const names = new Set(agents.map(({ name }) => name))
    let candidate = label
    for (let i = 2; names.has(candidate); i++) candidate = `${label} ${i}`
    return candidate
  }

  function chooseAppType(appType: AppType) {
    setForm((current) => ({
      ...current,
      appType,
      name: appType === "workflow" ? templateName("blank") : current.name,
      interactionConfig: normalizeInteractionConfigForAppType(
        appType === "agent"
          ? { ...current.interactionConfig, tts_type: "NONE" }
          : current.interactionConfig,
        appType
      ),
    }))
    setIsChooserOpen(false)
    setIsDialogOpen(true)
  }

  function openAgent(agent: Agent) {
    setForm(formFromAgent(agent))
    router.push(appViewPath(agent.id, agent.app_type, "overview"))
  }

  const creatingWorkflow = !form.id && form.appType === "workflow"
  const creatingKnowledgeWorkflow =
    creatingWorkflow && workflowTemplate === "knowledge"
  const templateBases = creatingKnowledgeWorkflow
    ? knowledgeBases.filter(
        (base) => base.status === "active" && base.permission !== "none"
      )
    : []
  const templateBase = templateBases.find(
    (base) => base.id === form.knowledgeBaseIds[0]
  )
  const saveDisabled =
    isSaving ||
    form.avatarUploading ||
    !form.name.trim() ||
    !form.modelId ||
    (creatingKnowledgeWorkflow && !templateBase)

  function replaceAgent(updated: Agent) {
    const replace = (items: Agent[]) =>
      items.map((item) => item.id === updated.id ? updated : item)
    pageCache.update((page) => ({ ...page, items: replace(page.items) }))
    setAgents(replace)
  }

  async function handleSaveAgent(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!token || !selectedWorkspaceId || saveDisabled) return
    setIsSaving(true)
    try {
      const interactionConfig = normalizeInteractionConfigForAppType(
        form.interactionConfig,
        form.appType
      )
      if (
        interactionConfig.quick_tasks?.some(
          (task) => !task.title || !task.prompt
        )
      ) {
        notify("error", t("请填写引导问题，或移除空的问题。"))
        return
      }
      const variableError = promptVariablesError(interactionConfig.variables, t)
      if (variableError) {
        notify("error", variableError.message)
        return
      }
      if (creatingWorkflow && workflowTemplate === "document") {
        interactionConfig.file_upload = true
        interactionConfig.file_upload_setting.file_upload_type = ["document"]
        interactionConfig.prologue = t("请上传文档并输入总结要求。")
      }
      const payload = {
        name: form.name.trim(),
        app_type: form.appType,
        description: form.description.trim(),
        interaction_config: interactionConfig,
        model_id: form.modelId,
        image_model_id:
          form.imageModelId ||
          models.find(
            (model) => model.model_type === "IMAGE" && model.status === "active"
          )?.id ||
          null,
        instructions: form.instructions,
        integrations: form.appType === "agent" ? form.integrations : undefined,
        knowledge_base_ids:
          form.appType === "workflow" ? [] : form.knowledgeBaseIds,
        status: form.status,
      }
      if (form.id) {
        const updated = await updateAgent(token, selectedWorkspaceId, form.id, {
          ...payload,
          tools: form.appType === "workflow" ? [] : form.tools,
          skills: form.appType === "workflow" ? [] : (form.skills ?? []),
        })
        replaceAgent(updated)
        setForm((current) => formFromAgent(updated, current))
        notify(
          "success",
          t(updated.app_type === "workflow" ? "工作流已更新" : "Agent 已更新")
        )
      } else {
        const graph = creatingWorkflow
          ? createWorkflowTemplate(workflowTemplate, t, templateBase)
          : null
        const defaultTools = creatingWorkflow
          ? []
          : (await listAllTools(token, selectedWorkspaceId)).filter(
              (tool) =>
                tool.workspace_id === selectedWorkspaceId &&
                tool.kind === "builtin" &&
                DEFAULT_AGENT_TOOL_NAMES.has(tool.function_name) &&
                tool.can_view &&
                isToolUsable(tool)
            )
        const created = await createAgent(token, selectedWorkspaceId, {
          ...payload,
          tools: creatingWorkflow
            ? []
            : selectToolGroup(form.tools, defaultTools, true),
          skills: form.appType === "workflow" ? [] : (form.skills ?? []),
        })
        try {
          if (graph) {
            // Only replace the initial revision, never a concurrent edit.
            await updateWorkflowDefinition(
              token,
              selectedWorkspaceId,
              created.id,
              1,
              graph
            )
          }
          notify(
            "success",
            t(created.app_type === "workflow" ? "工作流已创建" : "Agent 已创建")
          )
        } catch (error) {
          notify(
            "error",
            `${t("工作流已创建，但未能确认模板已保存。请在画布中检查。")} ${getErrorMessage(error, t)}`
          )
        }
        setAgents((current) => [created, ...current])
        setForm(formFromAgent(created))
        router.push(
          appViewPath(
            created.id,
            created.app_type,
            creatingWorkflow ? "settings" : "overview"
          )
        )
      }
      setIsDialogOpen(false)
      return true
    } catch (error) {
      reportError(error)
    } finally {
      setIsSaving(false)
    }
  }

  async function handlePublishAgent(scope: AgentPublicationScope | null) {
    if (
      !token ||
      !selectedWorkspaceId ||
      !selectedAgent?.can_edit ||
      form.avatarUploading ||
      (scope === "workspace" && !canManagePublishing) ||
      (scope === null &&
        selectedAgent.publication_scope !== "private" &&
        !canManagePublishing) ||
      isDirty ||
      isPublishing
    ) {
      return false
    }
    setIsPublishing(true)
    try {
      const updated = await updateAgent(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        scope
          ? { published: true, publication_scope: scope }
          : { published: false }
      )
      replaceAgent(updated)
      setForm((current) => formFromAgent(updated, current))
      notify(
        "success",
        t(
          updated.app_type === "workflow"
            ? updated.published
              ? "工作流已发布"
              : "工作流已取消发布"
            : updated.published
              ? "Agent 已发布"
              : "Agent 已取消发布"
        )
      )
      return true
    } catch (error) {
      reportError(error)
      return false
    } finally {
      setIsPublishing(false)
    }
  }

  function handleViewChange(view: AgentDetailView) {
    if (!selectedAgentId || !selectedAgent) return
    if (
      selectedAgent.app_type === "agent" &&
      view === "settings" &&
      activeView !== "settings"
    ) {
      // Let the settings effect create a new ID instead of fetching its history.
      resetPreviewConversation(null)
      setActiveView(view)
      return
    }
    const path = appViewPath(
      selectedAgentId,
      selectedAgent.app_type,
      view,
      activeConversationIdRef.current
    )
    if (
      selectedAgent.app_type === "workflow" &&
      view === "settings" &&
      !workflowCanvasMode
    ) {
      router.push(path)
      return
    }
    setActiveView(view)
    window.history.replaceState(null, "", path)
  }

  async function handleBackFromAgent() {
    if (!selectedAgent) return
    if (
      isDirty &&
      !(await confirmAction({
        description: t("放弃未保存的更改？"),
        confirmLabel: t("放弃更改"),
        destructive: true,
      }))
    ) {
      return
    }
    if (isDirty) setForm(formFromAgent(selectedAgent))
    router.push("/app/apps")
  }

  async function handleDeleteAgent() {
    if (!token || !selectedWorkspaceId || !deleteAgentTarget) return

    const agent = deleteAgentTarget
    setIsDeletingAgent(true)
    try {
      await deleteAgent(token, selectedWorkspaceId, agent.id)
      pageCache.update((page) => ({
        ...page, items: page.items.filter((item) => item.id !== agent.id),
      }))
      setAgents((current) => current.filter((item) => item.id !== agent.id))
      setDeleteAgentTarget(null)
      if (selectedAgentId === agent.id) router.push("/app/apps")
      notify(
        "success",
        t(agent.app_type === "workflow" ? "工作流已删除" : "Agent 已删除")
      )
      try {
        const request = workspaceDataRequestRef.current
        const { items, hasMore } = await refreshCards(
          listedAgentsCount,
          (options) => listAgents(token, selectedWorkspaceId, options),
          () => request === workspaceDataRequestRef.current
        )
        if (request !== workspaceDataRequestRef.current) return
        setAgents(items)
        setListedAgentsCount(items.length)
        setAgentsHasMore(hasMore)
      } catch (error) {
        setListedAgentsCount(0)
        setAgentsHasMore(true)
        reportError(error)
      }
    } catch (error) {
      reportError(error)
    } finally {
      setIsDeletingAgent(false)
    }
  }

  function closeAgentPermissions() {
    permissionRequestRef.current += 1
    setPermissionAgent(null)
    setPermissionMembers([])
    setAgentPermissions([])
    setIsPermissionsLoading(false)
    setIsPermissionsSaving(false)
  }

  async function handleOpenAgentPermissions(agent: Agent) {
    if (!token || !selectedWorkspaceId || !agent.can_edit) return
    const requestId = permissionRequestRef.current + 1
    permissionRequestRef.current = requestId
    setPermissionAgent(agent)
    setPermissionMembers([])
    setAgentPermissions([])
    setIsPermissionsLoading(true)
    setIsPermissionsSaving(false)
    try {
      const [members, permissions] = await Promise.all([
        listWorkspaceMembers(token, selectedWorkspaceId),
        listAgentPermissions(token, selectedWorkspaceId, agent.id),
      ])
      if (permissionRequestRef.current !== requestId) return
      setPermissionMembers(members)
      setAgentPermissions(permissions)
    } catch (error) {
      if (permissionRequestRef.current !== requestId) return
      closeAgentPermissions()
      reportError(error)
    } finally {
      if (permissionRequestRef.current === requestId) {
        setIsPermissionsLoading(false)
      }
    }
  }

  async function handleGrantAgentPermission(userId: string) {
    if (!token || !selectedWorkspaceId || !permissionAgent) return
    const agentId = permissionAgent.id
    const requestId = permissionRequestRef.current
    setIsPermissionsSaving(true)
    try {
      const permission = await grantAgentPermission(
        token,
        selectedWorkspaceId,
        agentId,
        userId
      )
      if (permissionRequestRef.current !== requestId) return
      setAgentPermissions((current) => [
        ...current.filter((item) => item.user.id !== permission.user.id),
        permission,
      ])
      notify("success", t("授权已保存"))
    } catch (error) {
      if (permissionRequestRef.current === requestId) reportError(error)
    } finally {
      if (permissionRequestRef.current === requestId) {
        setIsPermissionsSaving(false)
      }
    }
  }

  async function handleRevokeAgentPermission(userId: string) {
    if (!token || !selectedWorkspaceId || !permissionAgent) return
    const agentId = permissionAgent.id
    const requestId = permissionRequestRef.current
    setIsPermissionsSaving(true)
    try {
      await revokeAgentPermission(token, selectedWorkspaceId, agentId, userId)
      if (permissionRequestRef.current !== requestId) return
      setAgentPermissions((current) =>
        current.filter((item) => item.user.id !== userId)
      )
      notify("success", t("授权已撤销"))
    } catch (error) {
      if (permissionRequestRef.current === requestId) reportError(error)
    } finally {
      if (permissionRequestRef.current === requestId) {
        setIsPermissionsSaving(false)
      }
    }
  }

  async function handleFollowUp(draftText?: string) {
    const runId = liveRunIdRef.current
    const content = (draftText ?? "").trim()
    if (
      !token ||
      !selectedWorkspaceId ||
      !selectedAgent ||
      !runId ||
      !content ||
      agentFiles.length ||
      sessionInputBusyRef.current
    )
      return
    const previous = sessionInputRef.current
    const input =
      previous?.content === content
        ? previous
        : { input_id: createUuid(), mode: "follow_up" as const, content }
    sessionInputRef.current = input
    sessionInputBusyRef.current = true
    try {
      const queued = await sendAgentSessionInput(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        runId,
        input
      )
      if (liveRunIdRef.current !== runId) return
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
      if (liveRunIdRef.current === runId) reportError(error)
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
    if (waiting) return answerDraft(draftText)
    if (isAsking) {
      await handleFollowUp(draftText)
      return
    }
    const nextQuestion = (suggestedQuestion ?? draftText ?? "").trim()
    const outgoingFiles = suggestedQuestion ? [] : agentFiles
    if (
      !token ||
      !selectedWorkspaceId ||
      !selectedAgent ||
      (!nextQuestion && !outgoingFiles.some(isPastedTextUpload)) ||
      isRunsLoading ||
      isAsking ||
      selectedAgent.status !== "active"
    ) {
      return
    }
    const conversationId =
      activeConversationIdRef.current ??
      initialConversationId ??
      createUuid()
    activeConversationIdRef.current = conversationId
    window.history.replaceState(
      null,
      "",
      appViewPath(selectedAgent.id, "agent", "settings", conversationId)
    )
    const context = suggestedQuestion ? undefined : composerApiRef.current?.getContext()
    if (!suggestedQuestion) {
      composerApiRef.current?.setDraft("")
      setAgentFiles([])
    }
    setPendingQuestion(nextQuestion)
    setIsAsking(true)
    const askAbortController = new AbortController()
    setAskAbortController(askAbortController)
    const placeholderRun: AgentRun = {
      ...context,
      id: `pending-${Date.now()}`,
      workspace_id: selectedWorkspaceId,
      agent_id: selectedAgent.id,
      requested_by_user_id: me?.user.id ?? "",
      conversation_id: conversationId,
      goal: nextQuestion,
      attachments: outgoingFiles.map(runAttachmentFromFile),
      model_id: selectedAgent.model_id,
      model_name:
        models.find((m) => m.id === selectedAgent.model_id)?.name ?? "",
      status: "queued",
      waiting: { reason: "worker" },
      plan: [],
      events: [],
      result: "",
      model_usage: {},
      last_error: null,
      planned_at: null,
      started_at: new Date().toISOString(),
      finished_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      trace_id: "",
    }
    setRuns((current) => [placeholderRun, ...current])
    let liveRunId: string | null = null
    const askBatcher = createStreamEventBatcher<AgentRunStreamEvent>(
      (streamEvent) =>
        streamEvent.type === "answer_delta" ||
        streamEvent.type === "reasoning_delta" ||
        streamEvent.type === "tool_input_delta",
      (events) => {
        const resolvedEvent = events.find(
          (
            item
          ): item is Extract<
            AgentRunStreamEvent,
            { type: "run" | "complete" | "error" }
          > =>
            item.type === "run" ||
            item.type === "complete" ||
            item.type === "error"
        )
        const resolvedId = liveRunId ?? resolvedEvent?.run.id
        if (resolvedId) {
          applyStreamEvents(conversationId, resolvedId, events, placeholderRun.id)
        }
      }
    )
    askAbortController.signal.addEventListener(
      "abort",
      () => askBatcher.cancel(),
      { once: true }
    )
    try {
      const uploaded = outgoingFiles.length
        ? await uploadAgentFiles(
            token,
            selectedWorkspaceId,
            selectedAgent.id,
            outgoingFiles
          )
        : []
      await streamAgentRun(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        nextQuestion,
        (streamEvent) => {
          if (
            !isCurrentAgentConversation(
              activeConversationIdRef.current,
              conversationId
            )
          ) {
            return
          }
          if (streamEvent.type === "run") {
            liveRunId = streamEvent.run.id
            liveRunIdRef.current = streamEvent.run.id
            setPendingQuestion(null)
          }
          askBatcher.push(streamEvent)
          if (
            streamEvent.type === "error" &&
            streamEvent.run.status !== "cancelled"
          ) {
            notify("error", t("Agent 回答失败"))
          }
        },
        askAbortController.signal,
        conversationId,
        uploaded.map((item) => item.id),
        approvalMode,
        integration,
        context
      )
      askBatcher.flushNow()
    } catch (error) {
      askBatcher.flushNow()
      const userCancelled = askAbortController.signal.aborted
      const isCurrentConversation = isCurrentAgentConversation(
        activeConversationIdRef.current,
        conversationId
      )
      if (!liveRunId && isCurrentConversation) {
        if (!suggestedQuestion)
          composerApiRef.current?.setDraft(nextQuestion, integration, context)
        if (outgoingFiles.length) {
          setAgentFiles((current) => [...outgoingFiles, ...current])
        }
        setRuns((current) =>
          current.filter((run) => run.id !== placeholderRun.id)
        )
      }
      if (userCancelled || !isCurrentConversation) return
      reportError(error)
    } finally {
      if (
        isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        setPendingQuestion(null)
        setIsAsking(false)
        setAskAbortController(null)
      }
    }
  }

  async function handleCancelAsk() {
    const controller = askAbortController
    const runId = waiting?.id ?? liveRunIdRef.current
    controller?.abort()
    regenerateAbortRef.current?.abort()
    regenerateAbortRef.current = null
    liveRunIdRef.current = null
    if (!token || !selectedWorkspaceId || !selectedAgent || !runId) {
      return
    }
    try {
      const cancelled = await cancelAgentRun(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        runId
      )
      setRuns((current) => mergeAgentRunSnapshot(current, cancelled))
    } catch (error) {
      reportError(error)
    }
  }

  async function handleRegenerateRun(runId: string, goal?: string) {
    if (
      !token ||
      !selectedWorkspaceId ||
      !selectedAgent ||
      regeneratingRunId ||
      feedbackPendingRunId
    ) {
      return
    }
    const conversationId = activeConversationIdRef.current
    setRegeneratingRunId(runId)
    const previous = runs.find((run) => run.id === runId)
    try {
      const regenerated = await regenerateAgentRun(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        runId,
        goal
      )
      if (
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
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
      if (conversationId) {
        regenerateAbortRef.current?.abort()
        const controller = new AbortController()
        regenerateAbortRef.current = controller
        const regenerateBatcher = createStreamEventBatcher<AgentRunStreamEvent>(
          (event) =>
            event.type === "answer_delta" ||
            event.type === "reasoning_delta" ||
            event.type === "tool_input_delta",
          (events) => applyStreamEvents(conversationId, regenerated.id, events)
        )
        controller.signal.addEventListener(
          "abort",
          () => regenerateBatcher.cancel(),
          { once: true }
        )
        void observeAgentRun(
          token,
          selectedWorkspaceId,
          selectedAgent.id,
          regenerated.id,
          (event) => {
            regenerateBatcher.push(event)
            if (
              isCurrentAgentConversation(
                activeConversationIdRef.current,
                conversationId
              ) &&
              (event.type === "error" || event.type === "complete") &&
              ["failed", "cancelled"].includes(event.run.status)
            ) {
              restorePrevious()
              if (event.run.status === "failed") {
                notify(
                  "error",
                  event.run.last_error
                    ? getErrorMessage(new Error(event.run.last_error), t)
                    : t("回答失败，请稍后重试。")
                )
              }
            }
          },
          controller.signal
        )
          .catch((error: unknown) => {
            if (
              !controller.signal.aborted &&
              isCurrentAgentConversation(
                activeConversationIdRef.current,
                conversationId
              )
            ) {
              restorePrevious()
              reportError(error)
            }
          })
          .finally(() => {
            regenerateBatcher.flushNow()
            if (regenerateAbortRef.current === controller) {
              regenerateAbortRef.current = null
            }
          })
      }
    } catch (error) {
      if (
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      reportError(error)
    } finally {
      if (
        isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        setRegeneratingRunId(null)
      }
    }
  }

  async function handleRunFeedback(
    runId: string,
    value: "positive" | "negative" | null
  ) {
    if (
      !token ||
      !selectedWorkspaceId ||
      !selectedAgent ||
      feedbackPendingRunId
    ) {
      return
    }
    const conversationId = activeConversationIdRef.current
    const previous = runs.find((run) => run.id === runId)?.feedback ?? null
    setRuns((current) =>
      current.map((run) =>
        run.id === runId ? { ...run, feedback: value } : run
      )
    )
    setFeedbackPendingRunId(runId)
    try {
      const updated = await setAgentRunFeedback(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        runId,
        value
      )
      if (
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      setRuns((current) => mergeAgentRunSnapshot(current, updated))
      notify("success", feedbackConfirmationLabel(value, t))
    } catch (error) {
      if (
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      setRuns((current) =>
        current.map((run) =>
          run.id === runId ? { ...run, feedback: previous } : run
        )
      )
      reportError(error)
    } finally {
      if (
        isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        setFeedbackPendingRunId(null)
      }
    }
  }

  function resetPreviewConversation(conversationId: string | null) {
    activeConversationIdRef.current = conversationId
    askAbortController?.abort()
    regenerateAbortRef.current?.abort()
    regenerateAbortRef.current = null
    setRuns([])
    setToolCallsByRun({})
    composerApiRef.current?.setDraft("")
    setAgentFiles([])
    setPendingQuestion(null)
    setAskAbortController(null)
    setIsAsking(false)
    setIsRunsLoading(false)
    setRegeneratingRunId(null)
    setFeedbackPendingRunId(null)
    setResolvingCallId(null)
  }

  function handleNewConversation() {
    if (!selectedAgentId) return
    const conversationId = createUuid()
    resetPreviewConversation(conversationId)
    window.history.pushState(
      null,
      "",
      appViewPath(selectedAgentId, "agent", "settings", conversationId)
    )
  }

  async function handleToolCallDecision(
    runId: string,
    callId: string,
    decision: "approve" | "reject"
  ) {
    if (!token || !selectedWorkspaceId || !selectedAgent) return
    const conversationId = activeConversationIdRef.current
    if (!conversationId) return
    setResolvingCallId(`${runId}:${callId}`)
    try {
      const run = await resolveAgentToolCall(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        runId,
        callId,
        decision
      )
      if (
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      setRuns((current) => mergeAgentRunSnapshot(current, run))
      setToolCallsByRun((current) => ({
        ...current,
        [runId]: applyToolDecision(current[runId] ?? [], callId, decision),
      }))
      await loadRunToolCalls(selectedAgent.id, runId, conversationId)
      if (
        !isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        return
      }
      notify(
        "success",
        t(decision === "approve" ? "工具调用已批准" : "工具调用已拒绝")
      )
    } catch (error) {
      if (
        isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        reportError(error)
      }
    } finally {
      if (
        isCurrentAgentConversation(
          activeConversationIdRef.current,
          conversationId
        )
      ) {
        setResolvingCallId(null)
      }
    }
  }

  if (!selectedWorkspaceId) return <NoWorkspace />

  if (selectedAgentId && !selectedAgent) {
    if (isAgentListBusy) return <DetailLoading />

    return (
      <div
        role="alert"
        className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-3 text-sm text-muted-foreground"
      >
        {t("应用加载失败")}
        <Button variant="outline" onClick={() => void loadWorkspaceData()}>
          {t("重试")}
        </Button>
      </div>
    )
  }

  if (redirectToAgent || redirectToCanvas) return <DetailLoading />

  if (selectedAgent) {
    return (
      <>
        {selectedAgent.app_type === "workflow" ? (
          <WorkflowDetailWorkspace
            key={selectedAgent.id}
            agent={selectedAgent}
            form={form}
            setForm={setForm}
            models={models}
            knowledgeBases={knowledgeBases}
            mcpServers={mcpServers}
            tools={hasCurrentToolCatalog ? toolCatalog.workflowTools : []}
            skills={agentSkills}
            agents={agentsHasMore ? workflowAgents : agents}
            isToolsLoading={isToolsLoading}
            toolsError={toolsError}
            onRetryTools={retryToolCatalog}
            token={token}
            workspaceId={selectedWorkspaceId}
            canManagePublishing={canManagePublishing}
            isAppDirty={isDirty}
            isSavingApp={isSaving}
            onDiscardAppChanges={() => setForm(formFromAgent(selectedAgent))}
            activeView={workflowCanvasMode ? "settings" : activeView}
            standalone={workflowCanvasMode}
            onBack={() =>
              workflowCanvasMode
                ? router.replace(
                    appViewPath(selectedAgent.id, "workflow", "overview")
                  )
                : router.push("/app/apps")
            }
            onDelete={() => setDeleteAgentTarget(selectedAgent)}
            onSaveApp={handleSaveAgent}
            onViewChange={handleViewChange}
            notify={notify}
            t={t}
          />
        ) : (
          <AgentDetailWorkspace
            agent={selectedAgent}
            form={form}
            setForm={setForm}
            models={models}
            knowledgeBases={knowledgeBases}
            skills={agentSkills}
            tools={tools}
            toolsError={toolsError}
            onRetryTools={retryToolCatalog}
            runs={runs}
            toolCallsByRun={toolCallsByRun}
            resolvingCallId={resolvingCallId}
            composerApiRef={composerApiRef}
            approvalMode={approvalMode}
            onApprovalModeChange={setApprovalMode}
            files={agentFiles}
            setFiles={setAgentFiles}
            pendingQuestion={pendingQuestion}
            isDirty={isDirty}
            isSaving={isSaving}
            isAsking={isAsking}
            isRunsLoading={isRunsLoading}
            onBack={() => void handleBackFromAgent()}
            onDelete={() => setDeleteAgentTarget(selectedAgent)}
            onSave={handleSaveAgent}
            onPublish={handlePublishAgent}
            isPublishing={isPublishing}
            activeView={activeView}
            onViewChange={handleViewChange}
            token={token}
            workspaceId={selectedWorkspaceId}
            canManagePublishing={canManagePublishing}
            notify={notify}
            onAsk={(event, draftText, integration) =>
              void handleAsk(event, undefined, draftText, integration)
            }
            onAskSuggestedQuestion={askSuggested}
            onCancelAsk={handleCancelAsk}
            onRegenerateRun={regenerateRun}
            onRunFeedback={submitRunFeedback}
            regeneratingRunId={regeneratingRunId}
            feedbackPendingRunId={feedbackPendingRunId}
            onNewConversation={handleNewConversation}
            onAnswer={answerQuestion}
            onToolCallDecision={decideToolCall}
            t={t}
          />
        )}
        <AgentPermissionsDialog
          agent={permissionAgent}
          members={permissionMembers}
          permissions={agentPermissions}
          isLoading={isPermissionsLoading}
          isSaving={isPermissionsSaving}
          onClose={closeAgentPermissions}
          onGrant={handleGrantAgentPermission}
          onRevoke={handleRevokeAgentPermission}
        />
        {renderDeleteAgentDialog()}
        {confirmDialog}
      </>
    )
  }

  return (
    <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">{t("应用")}</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t("编排业务流程、知识库和模型能力，构建可运行的 AI 应用。")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ApplicationImport
            key={selectedWorkspaceId}
            workspaceId={selectedWorkspaceId}
            models={models}
            onCreated={openTransferredApp}
          />
          <Button
            type="button"
            onClick={openCreateDialog}
            disabled={activeModels.length === 0}
          >
            <PlusIcon data-icon="inline-start" />
            {t("新建应用")}
          </Button>
        </div>
      </div>
      {isAgentListBusy && agents.length > 0 ? <TopLoadingBar /> : null}

      <ResourceFolderLayout
        panelRef={pageCache.panelRef}
        sidebar={
          <ResourceFolderSidebar
            state={resourceFolders}
            user={me.user}
            setResources={setAgents}
          />
        }
      >
        <div className="sticky top-14 z-10 flex flex-col gap-3 rounded-lg border bg-background p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between lg:top-0">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <ResourceSearchInput
              value={agentSearch}
              onChange={setAgentSearch}
              placeholder={t("搜索{label}...", { label: t("应用") })}
            />
            <ResourceSortDropdown
              value={agentSortKey}
              onChange={setAgentSortKey}
            />
          </div>
          <ResourceBulkMoveBar
            resourceIds={movableAgentIds}
            selectedIds={selectedAgentIds}
            isManaging={isBatchManaging}
            onSelectedIdsChange={setSelectedAgentIds}
            onManagingChange={setIsBatchManaging}
            onMove={() => setMoveTarget("batch")}
          />
        </div>

        <div aria-busy={isAgentListBusy} className="flex flex-col gap-4">
          {isAgentListBusy && agents.length === 0 ? (
            <PageLoading />
          ) : listFailed ? (
            <div role="alert" className="flex min-h-40 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
              {t("应用加载失败")}
              <Button variant="outline" onClick={() => void loadWorkspaceData()}>
                {t("重试")}
              </Button>
            </div>
          ) : agents.length === 0 ? (
            <div className="mx-auto flex min-h-[320px] max-w-xl flex-col items-center justify-center gap-4 p-6 text-center">
              <ResourceCardIcon tone="violet" className="size-14">
                <AgentChatIcon className="size-5" />
              </ResourceCardIcon>
              <div className="flex flex-col gap-2">
                <p className="text-base font-semibold">{t("还没有应用")}</p>
                <p className="text-sm leading-6 text-muted-foreground">
                  {activeModels.length === 0
                    ? t("先接入一个已启用的大语言模型，再创建 Agent。")
                    : t("创建应用后，可以编排对话、检索和工具调用流程。")}
                </p>
              </div>
            </div>
          ) : filteredAgents.length === 0 && !agentsHasMore ? (
            <div className="rounded-lg border bg-background p-8 text-center text-sm text-muted-foreground shadow-sm">
              {t("没有匹配的 Agent")}
            </div>
          ) : (
            <>
              <div className={resourceCardGridClass}>
                {filteredAgents.map((agent) => {
                  const selected = selectedAgentIds.includes(agent.id)
                  const isPrivate = agent.publication_scope === "private"
                  const canOpenChat =
                    agent.published && (!isPrivate || agent.can_edit)

                  return (
                    <ResourceCard
                      key={agent.id}
                      interactive
                      selected={selected}
                      pressed={
                        isBatchManaging && agent.can_edit ? selected : undefined
                      }
                      onActivate={() => {
                        if (isBatchManaging && agent.can_edit) {
                          setSelectedAgentIds((current) =>
                            toggleResourceSelection(current, agent.id)
                          )
                          return
                        }
                        openAgent(agent)
                      }}
                    >
                      <ResourceCardHeader>
                        <div className="flex min-w-0 gap-3">
                          <ResourceCardIcon tone="violet">
                            {agent.app_type === "workflow" ? (
                              <WorkflowIcon className="size-5" />
                            ) : (
                              <AgentChatIcon className="size-5" />
                            )}
                          </ResourceCardIcon>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <ResourceCardTitle title={agent.name}>
                                {agent.name}
                              </ResourceCardTitle>
                              <Badge variant="secondary">
                                {agent.app_type === "workflow"
                                  ? t("工作流")
                                  : t("Agent")}
                              </Badge>
                              {agent.app_type === "workflow" ? (
                                <Badge variant="secondary">
                                  {t(agent.published ? "已发布" : "未发布")}
                                </Badge>
                              ) : agent.published && isPrivate ? (
                                <Badge variant="secondary">{t("私有")}</Badge>
                              ) : null}
                              <StatusBadge status={agent.status} />
                              <PermissionBadge
                                permission={agent.can_edit ? "edit" : "view"}
                              />
                            </div>
                            <p className="mt-1 flex items-center gap-1.5 truncate text-sm text-muted-foreground">
                              {modelLine(agent.model_id)}
                            </p>
                            <ResourceCardMeta>
                              {t("创建者：{creator}", {
                                creator:
                                  agent.created_by_user_id === me.user.id
                                    ? t("我")
                                    : formatUserIdentity(
                                        agent.created_by_name,
                                        agent.created_by_username,
                                        agent.created_by_user_id
                                      ),
                              })}{" "}
                              ·{" "}
                              {formatDateTime(
                                agent.updated_at,
                                languageLocales[language]
                              )}
                            </ResourceCardMeta>
                          </div>
                        </div>
                        {agent.can_edit || canOpenChat ? (
                          <ResourceCardActions>
                            {isBatchManaging && agent.can_edit ? (
                              <input
                                type="checkbox"
                                className="size-4 accent-primary"
                                aria-label={t("选择 {value}", {
                                  value: agent.name,
                                })}
                                checked={selected}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) =>
                                  setSelectedAgentIds((current) =>
                                    event.target.checked
                                      ? [...current, agent.id]
                                      : current.filter((id) => id !== agent.id)
                                  )
                                }
                              />
                            ) : null}
                            {agent.can_edit ? (
                              <IconButton
                                label={t("编辑应用")}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  openAgent(agent)
                                }}
                              >
                                <PencilIcon className="size-4" />
                              </IconButton>
                            ) : null}
                            {canOpenChat || agent.can_edit ? (
                              <CardMoreMenu label={t("更多")}>
                                {canOpenChat ? (
                                  <>
                                    <DropdownMenuItem asChild>
                                      <a
                                        href={`/chat/${agent.id}`}
                                        target="_blank"
                                        rel="noreferrer"
                                      >
                                        <ExternalLinkIcon />
                                        {t("打开链接")}
                                      </a>
                                    </DropdownMenuItem>
                                    {!isPrivate ? (
                                      <DropdownMenuItem
                                        onSelect={() =>
                                          void copyPublicLink(agent.id)
                                        }
                                      >
                                        <CopyIcon />
                                        {t("复制链接")}
                                      </DropdownMenuItem>
                                    ) : null}
                                    {agent.can_edit ? (
                                      <DropdownMenuSeparator />
                                    ) : null}
                                  </>
                                ) : null}
                                {agent.can_edit ? (
                                  <>
                                    <DropdownMenuItem
                                      disabled={transferring}
                                      onSelect={() => void transferApplication(agent, "clone")}
                                    >
                                      <CopyPlusIcon />
                                      {t("复制应用")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      disabled={transferring}
                                      onSelect={() => void transferApplication(agent, "export")}
                                    >
                                      <DownloadIcon />
                                      {t("导出应用")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onSelect={() => setMoveTarget(agent)}
                                    >
                                      <FolderInputIcon />
                                      {t("移动到文件夹")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      onSelect={() =>
                                        void handleOpenAgentPermissions(agent)
                                      }
                                    >
                                      <ShieldCheckIcon />
                                      {t("资源授权")}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      variant="destructive"
                                      onSelect={() =>
                                        setDeleteAgentTarget(agent)
                                      }
                                    >
                                      <Trash2Icon />
                                      {t("删除")}
                                    </DropdownMenuItem>
                                  </>
                                ) : null}
                              </CardMoreMenu>
                            ) : null}
                          </ResourceCardActions>
                        ) : null}
                      </ResourceCardHeader>
                      <ResourceCardFooter>
                        <ResourceCardSpecs>
                          <Spec
                            label={t("知识库")}
                            value={String(agent.knowledge_base_ids.length)}
                          />
                          <Spec
                            label={t("工具")}
                            value={
                              agent.tool_group_count !== undefined
                                ? String(agent.tool_group_count)
                                : agent.tools?.length
                                  ? "—"
                                  : String(
                                      new Set(
                                        (agent.mcp_tools ?? []).map(
                                          (tool) => tool.server_id
                                        )
                                      ).size + (agent.integrations?.length ?? 0)
                                    )
                            }
                          />
                        </ResourceCardSpecs>
                      </ResourceCardFooter>
                    </ResourceCard>
                  )
                })}
              </div>
              <div
                key={agents.length}
                ref={agentsListEndRef}
                className="flex min-h-12 items-center justify-center gap-2 py-3 text-sm text-muted-foreground"
              >
                {isAgentsLoadingMore ? (
                  <>
                    <LoaderCircleIcon className="size-4 animate-spin" />
                    {t("正在加载")}
                  </>
                ) : agentsHasMore ? (
                  <Button type="button" variant="ghost" onClick={loadMoreAgents}>
                    {t("加载更多")}
                  </Button>
                ) : (
                  t("已加载全部")
                )}
              </div>
            </>
          )}
        </div>
      </ResourceFolderLayout>

      <ResourceMoveDialog
        state={resourceFolders}
        setResources={setAgents}
        target={moveTarget}
        selectedIds={selectedAgentIds}
        movableIds={movableAgentIds}
        onClose={() => setMoveTarget(null)}
        onMoved={(movedId) =>
          setSelectedAgentIds((current) =>
            current.filter((id) => id !== movedId)
          )
        }
        onBatchMoved={() => {
          setSelectedAgentIds([])
          setIsBatchManaging(false)
        }}
      />

      {renderTypeChooserDialog()}
      {renderAgentDialog()}
      <AgentPermissionsDialog
        agent={permissionAgent}
        members={permissionMembers}
        permissions={agentPermissions}
        isLoading={isPermissionsLoading}
        isSaving={isPermissionsSaving}
        onClose={closeAgentPermissions}
        onGrant={handleGrantAgentPermission}
        onRevoke={handleRevokeAgentPermission}
      />
      {renderDeleteAgentDialog()}
      {confirmDialog}
    </>
  )

  function renderDeleteAgentDialog() {
    if (!deleteAgentTarget) return null

    const isWorkflow = deleteAgentTarget.app_type === "workflow"
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open && !isDeletingAgent) setDeleteAgentTarget(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {t(isWorkflow ? "删除工作流" : "删除 Agent")}
            </DialogTitle>
            <DialogDescription>
              {t(
                isWorkflow
                  ? "确定删除工作流“{name}”吗？"
                  : "确定删除 Agent“{name}”吗？",
                { name: deleteAgentTarget.name }
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isDeletingAgent}
              onClick={() => setDeleteAgentTarget(null)}
            >
              {t("取消")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isDeletingAgent}
              onClick={() => void handleDeleteAgent()}
            >
              {isDeletingAgent ? (
                <LoaderCircleIcon className="animate-spin" />
              ) : (
                <Trash2Icon />
              )}
              {t("删除")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  function renderTypeChooserDialog() {
    return (
      <Dialog open={isChooserOpen} onOpenChange={setIsChooserOpen}>
        <DialogContent
          className="max-w-lg"
          onCloseAutoFocus={(event) => {
            if (isDialogOpen) event.preventDefault()
            else restoreCreateFocus(event)
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("选择要创建的应用类型")}</DialogTitle>
            <DialogDescription>
              {t("根据使用方式选择应用类型，创建后不可更改。")}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              className={resourceCardClass({
                interactive: true,
                className: "items-start gap-2.5 p-3.5 text-left",
              })}
              onClick={() => chooseAppType("agent")}
            >
              <span className="flex items-center gap-2.5">
                <ResourceCardIcon tone="violet" className="size-8">
                  <AgentChatIcon className="size-4" />
                </ResourceCardIcon>
                <span className="text-sm font-semibold">{t("Agent")}</span>
              </span>
              <span className="text-sm leading-5 text-muted-foreground">
                {t("智能对话助手，自动规划并使用模型、知识和工具。")}
              </span>
            </button>
            <button
              type="button"
              className={resourceCardClass({
                interactive: true,
                className: "items-start gap-2.5 p-3.5 text-left",
              })}
              onClick={() => chooseAppType("workflow")}
            >
              <span className="flex items-center gap-2.5">
                <ResourceCardIcon tone="violet" className="size-8">
                  <WorkflowIcon className="size-4" />
                </ResourceCardIcon>
                <span className="text-sm font-semibold">{t("工作流")}</span>
              </span>
              <span className="text-sm leading-5 text-muted-foreground">
                {t("按预设步骤编排固定流程，适合确定性的处理任务。")}
              </span>
            </button>
          </div>
        </DialogContent>
      </Dialog>
    )
  }

  function renderAgentDialog() {
    return (
      <Dialog
        open={isDialogOpen}
        onOpenChange={(open) => {
          if (!isSaving) setIsDialogOpen(open)
        }}
      >
        {creatingWorkflow ? (
          <WorkflowCreateDialog
            form={form}
            setForm={setForm}
            models={models}
            template={workflowTemplate}
            onTemplateChange={(id) => {
              if (
                !form.name.trim() ||
                form.name === templateName(workflowTemplate)
              ) {
                setForm({ ...form, name: templateName(id) })
              }
              setWorkflowTemplate(id)
            }}
            bases={templateBases}
            base={templateBase}
            saveDisabled={saveDisabled}
            readOnly={isSaving}
            onSubmit={handleSaveAgent}
            onCancel={() => setIsDialogOpen(false)}
            onCloseAutoFocus={restoreCreateFocus}
            t={t}
          />
        ) : (
          <DialogContent
            className="max-h-[calc(100svh-2rem)] max-w-xl overflow-y-auto"
            onCloseAutoFocus={restoreCreateFocus}
          >
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                {form.id ? t("编辑应用") : t("新建应用")}
                <Badge variant="secondary">
                  {form.appType === "workflow" ? t("工作流") : t("Agent")}
                </Badge>
              </DialogTitle>
              <DialogDescription>
                {t(
                  form.appType === "workflow"
                    ? "设置工作流默认模型和可使用的资源，创建后进入画布编排。"
                    : !form.id
                      ? "填写应用名称、描述和模型。"
                      : "只需选择 Agent 可以使用的模型、知识和工具。"
                )}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={handleSaveAgent}>
              <AgentConfigFields
                form={form}
                setForm={setForm}
                models={models}
                knowledgeBases={knowledgeBases}
                skills={agentSkills}
                tools={tools}
                token={token ?? ""}
                workspaceId={selectedWorkspaceId ?? ""}
                readOnly={isSaving}
                t={t}
              />
              <DialogFooter className="pt-5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSaving}
                  onClick={() => setIsDialogOpen(false)}
                >
                  {t("取消")}
                </Button>
                <Button type="submit" disabled={saveDisabled}>
                  {isSaving ? (
                    <LoaderCircleIcon className="animate-spin" />
                  ) : null}
                  {form.id ? t("保存") : t("新建应用")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    )
  }
}
