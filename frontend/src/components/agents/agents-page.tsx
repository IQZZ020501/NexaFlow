"use client"

import { useEventCallback } from "@/lib/use-event-callback"

import * as React from "react"
import { createUuid } from "@/lib/uuid"
import { isStaleRunSnapshot } from "@/lib/run-state"
import {
  includesAgentProcessDelta,
  mergeAgentProcessEvent,
  mergeAgentProcessSnapshot,
} from "@/lib/agent-process-stream"
import { LazyModelIcon as ModelIcon } from "@/components/llm/lazy-model-icon"
import dynamic from "next/dynamic"
import { useParams, useRouter } from "next/navigation"
import {
  BotIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  LoaderCircleIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  WorkflowIcon,
} from "lucide-react"

import {
  PermissionBadge,
  StatusBadge,
} from "@/components/knowledge/status-badges"
import { TopLoadingBar } from "@/components/app/top-progress"
import { feedbackConfirmationLabel } from "@/components/app/run-action-bar"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import { AgentConfigFields } from "@/components/agents/agent-config-fields"
import {
  AgentDetailWorkspace,
  type AgentWorkspaceComposerApi,
} from "@/components/agents/agent-detail-workspace"
import { runAttachmentFromFile } from "@/components/agents/agent-attachment-list"
import { AgentPermissionsDialog } from "@/components/agents/agent-permissions-dialog"
import {
  ResourceBulkMoveBar,
  toggleResourceSelection,
} from "@/components/resource-folders/resource-bulk-move-bar"
import { ResourceFolderLayout } from "@/components/resource-folders/resource-folder-layout"
import { ResourceFolderPickerDialog } from "@/components/resource-folders/resource-folder-picker-dialog"
import { ResourceFolderTree } from "@/components/resource-folders/resource-folder-tree"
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
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Spec } from "@/components/ui/spec"
import { copyText } from "@/lib/clipboard"
import {
  mergeAgentSessionInputReceipt,
  sessionInputsAfterAnswerHandoff,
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
  sendAgentSessionInput,
  compareLiveStreamIds,
  createAgent,
  deleteAgent,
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
  type AgentInteractionConfig,
  type AgentPermission,
  type AppType,
  type AgentRun,
  type AgentRunStreamEvent,
  type AgentToolCall,
} from "@/lib/api/agents"
import type { AgentSkillRef } from "@/lib/api/agent-skills"
import { createStreamEventBatcher } from "@/lib/stream-batcher"
import { listAgentSkills, type AgentSkill } from "@/lib/api/agent-skills"
import { listKnowledgeBases, type KnowledgeBase } from "@/lib/api/knowledge"
import { listRegisteredModels, type RegisteredModel } from "@/lib/api/llm"
import { listMcpServers, type McpServer } from "@/lib/api/mcp"
import {
  getTool,
  listAllTools,
  type ToolDetail,
  type ToolRef,
} from "@/lib/api/tools"
import { listWorkspaceMembers, type WorkspaceMember } from "@/lib/api/system"
import { CARD_BATCH_SIZE, useInfiniteScroll } from "@/lib/use-infinite-scroll"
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
  { ssr: false }
)

export type AgentFormState = {
  id: string | null
  appType: AppType
  name: string
  description: string
  interactionConfig: AgentInteractionConfig
  modelId: string
  imageModelId: string
  instructions: string
  knowledgeBaseIds: string[]
  tools: ToolRef[]
  skills?: AgentSkillRef[]
  status: Agent["status"]
}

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
  tools: ToolDetail[]
  error: string | null
}

type AgentSortKey = "updated_at" | "created_at" | "name"

function sortAgents(agents: Agent[], sortKey: AgentSortKey, locale: string) {
  const collator = new Intl.Collator(locale, {
    numeric: true,
    sensitivity: "base",
  })
  return [...agents].sort((left, right) => {
    if (sortKey === "name") return collator.compare(left.name, right.name)
    return (
      Date.parse(right[sortKey]) - Date.parse(left[sortKey]) ||
      collator.compare(left.name, right.name)
    )
  })
}

const EMPTY_TOOL_CATALOG: ToolCatalogState = {
  agentId: null,
  workspaceId: null,
  tools: [],
  error: null,
}

function formFromAgent(agent: Agent): AgentFormState {
  return {
    id: agent.id,
    appType: agent.app_type,
    name: agent.name,
    description: agent.description,
    interactionConfig: structuredClone(agent.interaction_config),
    modelId: agent.model_id,
    imageModelId: agent.image_model_id ?? "",
    instructions: agent.instructions,
    knowledgeBaseIds: [...agent.knowledge_base_ids],
    tools: (agent.tools ?? []).map((tool) => ({ ...tool })),
    skills: (agent.skills ?? []).map((skill) => ({ ...skill })),
    status: agent.status,
  }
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

export function mergeInitialAgentRun(pendingRun: AgentRun, liveRun: AgentRun) {
  if (isStaleRunSnapshot(pendingRun, liveRun)) return pendingRun
  const keepLiveAnswer = ["queued", "running", "awaiting_approval"].includes(
    liveRun.status
  )
  return {
    ...liveRun,
    attachments: liveRun.attachments?.length
      ? liveRun.attachments
      : pendingRun.attachments,
    events: keepLiveAnswer
      ? mergeAgentProcessSnapshot(
          pendingRun.events,
          liveRun.events,
          (event) =>
            event.call_id || `${event.type}:${event.turn}:${event.tool_name}`
        )
      : liveRun.events.length > 0
        ? liveRun.events
        : pendingRun.events,
    result:
      keepLiveAnswer && !liveRun.result ? pendingRun.result : liveRun.result,
    live_stream_epoch: keepLiveAnswer
      ? pendingRun.live_stream_epoch
      : undefined,
    live_stream_cursor: keepLiveAnswer
      ? pendingRun.live_stream_cursor
      : undefined,
  }
}

export function mergeAgentRunSnapshot(
  runs: AgentRun[],
  snapshot: AgentRun,
  placeholderId?: string
): AgentRun[] {
  const replaced = runs.map((run) => {
    if (placeholderId && run.id === placeholderId) {
      return mergeInitialAgentRun(run, snapshot)
    }
    return run.id === snapshot.id ? mergeInitialAgentRun(run, snapshot) : run
  })
  return replaced.some((run) => run.id === snapshot.id)
    ? replaced
    : [snapshot, ...replaced]
}

export function mergeAgentRunStreamEvent(
  runs: AgentRun[],
  runId: string,
  streamEvent: AgentRunStreamEvent,
  placeholderId?: string
): AgentRun[] {
  if (streamEvent.type === "run" || streamEvent.type === "recovering") {
    return mergeAgentRunSnapshot(runs, streamEvent.run, placeholderId)
  }
  if (streamEvent.type === "process") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const eventIndex = run.events.findIndex((event) =>
        streamEvent.event.call_id
          ? event.call_id === streamEvent.event.call_id
          : !event.call_id &&
            event.type === streamEvent.event.type &&
            event.turn === streamEvent.event.turn &&
            event.tool_name === streamEvent.event.tool_name
      )
      if (eventIndex === -1) {
        return {
          ...run,
          events: [
            ...run.events,
            { ...streamEvent.event, sequence: streamEvent.sequence },
          ],
        }
      }
      const currentEvent = run.events[eventIndex]
      const nextEvent =
        currentEvent?.summary === "agent.preparing_tool_call" &&
        streamEvent.event.type === "tool"
          ? {
              ...streamEvent.event,
              input: Object.fromEntries(
                [
                  ...new Set([
                    ...Object.keys(currentEvent.input),
                    ...Object.keys(streamEvent.event.input),
                  ]),
                ].map((field) => {
                  const currentValue = currentEvent.input[field]
                  const nextValue = streamEvent.event.input[field]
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
            }
          : streamEvent.event
      return {
        ...run,
        events: run.events.map((event, index) =>
          index === eventIndex
            ? mergeAgentProcessEvent(currentEvent, {
                ...nextEvent,
                sequence: streamEvent.sequence,
              })
            : event
        ),
      }
    })
  }
  if (streamEvent.type === "tool_input_delta") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const sameStream =
        !streamEvent.stream_epoch ||
        streamEvent.stream_epoch === run.live_stream_epoch
      if (
        sameStream &&
        streamEvent.live_sequence &&
        run.live_stream_cursor &&
        compareLiveStreamIds(
          streamEvent.live_sequence,
          run.live_stream_cursor
        ) <= 0
      ) {
        return run
      }
      let found = false
      const events = run.events.map((event) => {
        if (event.call_id !== streamEvent.call_id) return event
        found = true
        if (
          event.summary !== "agent.preparing_tool_call" ||
          includesAgentProcessDelta(event, streamEvent)
        ) {
          return event
        }
        const sameProcessStream =
          !streamEvent.stream_epoch ||
          streamEvent.stream_epoch ===
            (event.stream_epoch ?? run.live_stream_epoch)
        const input = sameProcessStream ? event.input : {}
        const current =
          typeof input[streamEvent.field] === "string"
            ? String(input[streamEvent.field])
            : ""
        return {
          ...event,
          stream_epoch: streamEvent.stream_epoch ?? event.stream_epoch,
          live_sequence: streamEvent.live_sequence ?? event.live_sequence,
          tool_name: streamEvent.tool_name || event.tool_name,
          tool_label: streamEvent.tool_name || event.tool_label,
          input: {
            ...input,
            [streamEvent.field]: streamEvent.replace
              ? streamEvent.delta
              : current + streamEvent.delta,
          },
        }
      })
      if (!found) {
        events.push({
          type: "tool",
          turn: streamEvent.turn,
          tool_name: streamEvent.tool_name,
          status: "running",
          summary: "agent.preparing_tool_call",
          call_id: streamEvent.call_id,
          tool_label: streamEvent.tool_name,
          tool_kind: "unknown",
          server_name: "",
          input: { [streamEvent.field]: streamEvent.delta },
          stream_epoch: streamEvent.stream_epoch,
          live_sequence: streamEvent.live_sequence,
          output: null,
          duration_ms: 0,
        })
      }
      return {
        ...run,
        status: run.status === "queued" ? "running" : run.status,
        events,
        live_stream_epoch: streamEvent.stream_epoch ?? run.live_stream_epoch,
        live_stream_cursor: streamEvent.live_sequence ?? run.live_stream_cursor,
      }
    })
  }
  if (streamEvent.type === "reasoning_delta") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !streamEvent.stream_epoch ||
              streamEvent.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              streamEvent.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                streamEvent.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            const eventIndex = run.events.findIndex(
              (event) =>
                event.type === "thought" &&
                event.turn === streamEvent.turn &&
                event.summary !== "agent.analysis_plan"
            )
            const events = [...run.events]
            if (eventIndex === -1) {
              events.push({
                type: "thought",
                turn: streamEvent.turn,
                tool_name: "",
                status: "running",
                summary:
                  streamEvent.turn === 1
                    ? "agent.analyzing"
                    : "agent.reviewing_tool_results",
                call_id: "",
                tool_label: "",
                tool_kind: "unknown",
                server_name: "",
                input: {},
                output: null,
                duration_ms: 0,
                reasoning: streamEvent.delta,
                stream_epoch: streamEvent.stream_epoch,
                live_sequence: streamEvent.live_sequence,
              })
            } else {
              const current = events[eventIndex]
              if (
                current.status !== "running" ||
                includesAgentProcessDelta(current, streamEvent)
              ) {
                return run
              }
              const sameProcessStream =
                !streamEvent.stream_epoch ||
                streamEvent.stream_epoch ===
                  (current.stream_epoch ?? run.live_stream_epoch)
              events[eventIndex] = {
                ...current,
                stream_epoch: streamEvent.stream_epoch ?? current.stream_epoch,
                live_sequence: streamEvent.live_sequence ?? current.live_sequence,
                reasoning: sameProcessStream
                  ? (current.reasoning ?? "") + streamEvent.delta
                  : streamEvent.delta,
              }
            }
            return {
              ...run,
              status: run.status === "queued" ? "running" : run.status,
              result: sameStream ? run.result : "",
              live_stream_epoch:
                streamEvent.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor:
                streamEvent.live_sequence ?? run.live_stream_cursor,
              events,
            }
          })()
        : run
    )
  }
  if (streamEvent.type === "answer_delta") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !streamEvent.stream_epoch ||
              streamEvent.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              streamEvent.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                streamEvent.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            return {
              ...run,
              status: run.status === "queued" ? "running" : run.status,
              result: sameStream
                ? run.result + streamEvent.delta
                : streamEvent.delta,
              live_stream_epoch:
                streamEvent.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor:
                streamEvent.live_sequence ?? run.live_stream_cursor,
            }
          })()
        : run
    )
  }
  if (streamEvent.type === "answer_reset") {
    return runs.map((run) =>
      run.id === runId
        ? (() => {
            const sameStream =
              !streamEvent.stream_epoch ||
              streamEvent.stream_epoch === run.live_stream_epoch
            if (
              sameStream &&
              streamEvent.live_sequence &&
              run.live_stream_cursor &&
              compareLiveStreamIds(
                streamEvent.live_sequence,
                run.live_stream_cursor
              ) <= 0
            ) {
              return run
            }
            return {
              ...run,
              status: run.status === "queued" ? "running" : run.status,
              result: "",
              session_inputs: sessionInputsAfterAnswerHandoff(
                run,
                streamEvent.applied_inputs
              ),
              live_stream_epoch:
                streamEvent.stream_epoch ?? run.live_stream_epoch,
              live_stream_cursor:
                streamEvent.live_sequence ?? run.live_stream_cursor,
            }
          })()
        : run
    )
  }
  if (streamEvent.type === "approval_required") {
    return runs.map((run) =>
      run.id === runId
        ? {
            ...run,
            status: "awaiting_approval" as const,
            last_error: streamEvent.reason,
          }
        : run
    )
  }
  if (streamEvent.type === "approval_resolved") {
    return runs.map((run) =>
      run.id === runId
        ? { ...run, status: "queued" as const, last_error: null }
        : run
    )
  }
  if (streamEvent.type === "session_input") {
    return runs.map((run) => {
      if (run.id !== runId) return run
      const existing = (run.session_inputs ?? []).find(
        (input) => input.input_id === streamEvent.input_id
      )
      const sessionInput = {
        input_id: streamEvent.input_id,
        mode: "follow_up" as const,
        content: streamEvent.content,
        sequence: streamEvent.sequence,
        run_id: runId,
        status: existing?.status ?? ("queued" as const),
        previous_answer: existing?.previous_answer ?? null,
      }
      return {
        ...run,
        session_inputs: existing
          ? (run.session_inputs ?? []).map((input) =>
              input.input_id === streamEvent.input_id ? sessionInput : input
            )
          : [...(run.session_inputs ?? []), sessionInput],
      }
    })
  }
  if (streamEvent.type === "complete") {
    // Terminal events end the loading state even when the embedded run
    // snapshot is not yet terminal (e.g. an interrupted run the backend
    // reports as failed while its durable row still says running).
    return runs.map((run) =>
      run.id === streamEvent.run.id
        ? { ...streamEvent.run, status: "succeeded" as const }
        : run
    )
  }
  if (streamEvent.type === "error") {
    return runs.map((run) =>
      run.id === streamEvent.run.id
        ? {
            ...streamEvent.run,
            status:
              streamEvent.run.status === "cancelled" ||
              streamEvent.run.status === "failed"
                ? streamEvent.run.status
                : ("failed" as const),
          }
        : run
    )
  }
  // NDJSON is decoded at runtime, so ignore unknown future events instead of
  // assuming every unrecognized payload contains a Run snapshot.
  return runs
}

export function isAgentFormDirty(form: AgentFormState, agent: Agent) {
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
    JSON.stringify(form.interactionConfig) !==
      JSON.stringify(agent.interaction_config) ||
    form.modelId !== agent.model_id ||
    form.imageModelId !== (agent.image_model_id ?? "") ||
    form.instructions.trim() !== agent.instructions ||
    form.status !== agent.status ||
    (form.appType === "agent" &&
      (!sameValues(form.knowledgeBaseIds, agent.knowledge_base_ids) ||
        !sameValues(formTools, agentTools) ||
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
  const resourceFolders = useResourceFolders("application")
  const { isInSelectedFolder } = resourceFolders
  const [confirmAction, confirmDialog] = useConfirmDialog()
  const [agents, setAgents] = React.useState<Agent[]>([])
  const [models, setModels] = React.useState<RegisteredModel[]>([])
  const [knowledgeBases, setKnowledgeBases] = React.useState<KnowledgeBase[]>(
    []
  )
  const [agentSkills, setAgentSkills] = React.useState<AgentSkill[]>([])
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
  const composerApiRef = React.useRef<AgentWorkspaceComposerApi | null>(null)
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
  const [isLoading, setIsLoading] = React.useState(true)
  const [isRunsLoading, setIsRunsLoading] = React.useState(false)
  const [isDialogOpen, setIsDialogOpen] = React.useState(false)
  const [isChooserOpen, setIsChooserOpen] = React.useState(false)
  const [isSaving, setIsSaving] = React.useState(false)
  const [isPublishing, setIsPublishing] = React.useState(false)
  const [deleteAgentTarget, setDeleteAgentTarget] =
    React.useState<Agent | null>(null)
  const [moveAgentTarget, setMoveAgentTarget] = React.useState<Agent | null>(
    null
  )
  const [selectedAgentIds, setSelectedAgentIds] = React.useState<string[]>([])
  const [isBatchManaging, setIsBatchManaging] = React.useState(false)
  const [isBatchMoveOpen, setIsBatchMoveOpen] = React.useState(false)
  const [isDeletingAgent, setIsDeletingAgent] = React.useState(false)
  const [isAsking, setIsAsking] = React.useState(false)
  const [regeneratingRunId, setRegeneratingRunId] = React.useState<
    string | null
  >(null)
  const [feedbackPendingRunId, setFeedbackPendingRunId] = React.useState<
    string | null
  >(null)
  const [agentSearch, setAgentSearch] = React.useState("")
  const [agentSortKey, setAgentSortKey] =
    React.useState<AgentSortKey>("updated_at")
  const [agentsHasMore, setAgentsHasMore] = React.useState(true)
  const [listedAgentsCount, setListedAgentsCount] = React.useState(0)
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
  const [hasLoadedWorkspaceData, setHasLoadedWorkspaceData] =
    React.useState(false)
  const [isMissingAgentLoading, setIsMissingAgentLoading] =
    React.useState(false)
  const [activeView, setActiveView] =
    React.useState<AgentDetailView>(initialView)

  const selectedAgent =
    agents.find((agent) => agent.id === selectedAgentId) ?? null
  const hasCurrentToolCatalog =
    toolCatalog.agentId === selectedAgentId &&
    toolCatalog.workspaceId === selectedWorkspaceId
  const tools = hasCurrentToolCatalog ? toolCatalog.tools : []
  const toolsError = hasCurrentToolCatalog ? toolCatalog.error : null
  const isToolsLoading = Boolean(
    selectedAgentId && selectedWorkspaceId && token && !hasCurrentToolCatalog
  )
  const selectedAppType = selectedAgent?.app_type ?? null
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
    return sortAgents(matched, agentSortKey, languageLocales[language])
  }, [agentSearch, agentSortKey, agents, language, models, isInSelectedFolder])
  const movableAgentIds = filteredAgents
    .filter((agent) => agent.can_edit)
    .map((agent) => agent.id)

  const reportError = React.useCallback(
    (error: unknown) => notify("error", getErrorMessage(error, t)),
    [notify, t]
  )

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
      const toolSummaries = await listAllTools(currentToken, selectedWorkspaceId)
      const toolDetails = await Promise.allSettled(
        toolSummaries
          .filter((tool) => tool.can_view)
          .map((tool) => getTool(currentToken, selectedWorkspaceId, tool.id))
      )
      if (requestId !== toolCatalogRequestRef.current) return
      const failedDetail = toolDetails.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected"
      )
      setToolCatalog({
        agentId: selectedAgentId,
        workspaceId: selectedWorkspaceId,
        tools: toolDetails.flatMap((result) =>
          result.status === "fulfilled" ? [result.value] : []
        ),
        error: failedDetail ? getErrorMessage(failedDetail.reason, t) : null,
      })
    } catch (error) {
      if (requestId !== toolCatalogRequestRef.current) return
      setToolCatalog({
        agentId: selectedAgentId,
        workspaceId: selectedWorkspaceId,
        tools: [],
        error: getErrorMessage(error, t),
      })
    }
  }, [hasToken, selectedAgentId, selectedWorkspaceId, t])

  const retryToolCatalog = React.useCallback(() => {
    setToolCatalog(EMPTY_TOOL_CATALOG)
    void loadToolCatalog()
  }, [loadToolCatalog])

  const loadWorkflowAgents = React.useCallback(async () => {
    const requestId = ++workflowAgentsRequestRef.current
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken || !selectedWorkspaceId) {
      setWorkflowAgents([])
      return
    }
    try {
      const nextAgents = await listAllAgents(currentToken, selectedWorkspaceId)
      if (requestId === workflowAgentsRequestRef.current) {
        setWorkflowAgents(nextAgents)
      }
    } catch (error) {
      if (requestId !== workflowAgentsRequestRef.current) return
      setWorkflowAgents([])
      reportError(error)
    }
  }, [hasToken, reportError, selectedWorkspaceId])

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
      setToolCallsByRun((current) => ({ ...current, [runId]: calls }))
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
      setHasLoadedWorkspaceData(false)
      setIsLoading(false)
      return
    }
    setIsLoading(true)
    setHasLoadedWorkspaceData(false)
    try {
      const [
        listedAgents,
        nextModels,
        nextKnowledgeBases,
        nextMcpServers,
        nextAgentSkills,
      ] = await Promise.all([
        listAgents(currentToken, selectedWorkspaceId, {
          limit: CARD_BATCH_SIZE,
          offset: 0,
        }),
        listRegisteredModels(currentToken, selectedWorkspaceId),
        listKnowledgeBases(currentToken, selectedWorkspaceId),
        listMcpServers(currentToken, selectedWorkspaceId),
        listAgentSkills(currentToken, selectedWorkspaceId).catch(() => []),
      ])
      if (requestId !== workspaceDataRequestRef.current) return
      setAgents(listedAgents)
      setListedAgentsCount(listedAgents.length)
      setAgentsHasMore(listedAgents.length === CARD_BATCH_SIZE)
      setModels(nextModels)
      setKnowledgeBases(nextKnowledgeBases)
      setAgentSkills(nextAgentSkills)
      setMcpServers(nextMcpServers)
    } catch (error) {
      if (requestId !== workspaceDataRequestRef.current) return
      setAgents([])
      setModels([])
      setKnowledgeBases([])
      setAgentSkills([])
      setMcpServers([])
      setListedAgentsCount(0)
      reportError(error)
    } finally {
      if (requestId === workspaceDataRequestRef.current) {
        setIsLoading(false)
        setHasLoadedWorkspaceData(true)
      }
    }
  }, [hasToken, reportError, selectedWorkspaceId])

  const loadMoreAgents = React.useCallback(async () => {
    if (!token || !selectedWorkspaceId) {
      return
    }
    if (agentsLoadingMoreRef.current || !agentsHasMore) {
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
    listedAgentsCount,
    reportError,
    selectedWorkspaceId,
    token,
  ])

  const agentsListEndRef = useInfiniteScroll(loadMoreAgents)
  const isAgentListBusy = isAgentListLoading(
    selectedWorkspaceId,
    isLoading,
    isMissingAgentLoading
  )

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadWorkspaceData()
  }, [loadWorkspaceData])

  React.useEffect(() => {
    if (!selectedAgentId) {
      toolCatalogRequestRef.current += 1
      return
    }
    void loadToolCatalog()
    return () => {
      toolCatalogRequestRef.current += 1
    }
  }, [loadToolCatalog, selectedAgentId])

  React.useEffect(() => {
    if (selectedAppType !== "workflow") {
      workflowAgentsRequestRef.current += 1
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setWorkflowAgents([])
      return
    }
    void loadWorkflowAgents()
    return () => {
      workflowAgentsRequestRef.current += 1
    }
  }, [loadWorkflowAgents, selectedAppType])

  React.useEffect(() => {
    activeConversationIdRef.current = initialConversationId
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRegeneratingRunId(null)
    setFeedbackPendingRunId(null)
  }, [initialConversationId, selectedAgentId])

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveView(initialView)
  }, [initialView, selectedAgentId])

  React.useEffect(() => {
    if (!selectedAgent || form.id === selectedAgent.id) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setForm(formFromAgent(selectedAgent))
  }, [form.id, selectedAgent])

  React.useEffect(
    () => () => {
      askAbortController?.abort()
      regenerateAbortRef.current?.abort()
      regenerateAbortRef.current = null
    },
    [askAbortController, selectedAgentId]
  )

  React.useEffect(() => {
    const currentToken = tokenRef.current
    if (
      !hasToken ||
      !currentToken ||
      !selectedWorkspaceId ||
      !selectedAgentId ||
      !hasLoadedWorkspaceData
    ) {
      setIsMissingAgentLoading(false)
      return
    }
    if (agents.some((agent) => agent.id === selectedAgentId)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setIsMissingAgentLoading(false)
      return
    }
    let current = true
    setIsMissingAgentLoading(true)
    getAgent(currentToken, selectedWorkspaceId, selectedAgentId)
      .then((agent) => {
        if (!current) return
        setAgents((currentAgents) =>
          currentAgents.some((item) => item.id === agent.id)
            ? currentAgents
            : [agent, ...currentAgents]
        )
      })
      .catch((error: unknown) => {
        if (current) reportError(error)
      })
      .finally(() => {
        if (current) setIsMissingAgentLoading(false)
      })
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    hasLoadedWorkspaceData,
    hasToken,
    reportError,
    selectedAgentId,
    selectedWorkspaceId,
  ])

  React.useEffect(() => {
    if (!selectedAppType || !selectedAgentId) return
    if (workflowCanvasMode && selectedAppType !== "workflow") {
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
    if (
      !workflowCanvasMode &&
      selectedAppType === "workflow" &&
      activeView === "settings"
    ) {
      router.replace(appViewPath(selectedAgentId, "workflow", "settings"))
    }
  }, [
    activeView,
    hasLegacyView,
    initialConversationId,
    router,
    selectedAppType,
    selectedAgentId,
    workflowCanvasMode,
  ])

  React.useEffect(() => {
    if (
      hasToken &&
      selectedWorkspaceId &&
      selectedAgentId &&
      hasLoadedWorkspaceData &&
      !isLoading &&
      !isMissingAgentLoading &&
      !selectedAppType
    ) {
      router.replace("/app/apps")
    }
  }, [
    hasLoadedWorkspaceData,
    hasToken,
    isLoading,
    isMissingAgentLoading,
    router,
    selectedAppType,
    selectedAgentId,
    selectedWorkspaceId,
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
            !["queued", "running", "awaiting_approval"].includes(run.status)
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

  function openCreateDialog() {
    setForm({ ...EMPTY_FORM, modelId: activeModels[0]?.id ?? "" })
    setIsChooserOpen(true)
  }

  function chooseAppType(appType: AppType) {
    setForm((current) => ({
      ...current,
      appType,
      interactionConfig: normalizeInteractionConfigForAppType(
        current.interactionConfig,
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

  async function handleSaveAgent(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!token || !selectedWorkspaceId || !form.name.trim() || !form.modelId)
      return
    setIsSaving(true)
    try {
      const interactionConfig = normalizeInteractionConfigForAppType(
        form.interactionConfig,
        form.appType
      )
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
        knowledge_base_ids:
          form.appType === "workflow" ? [] : form.knowledgeBaseIds,
        status: form.status,
      }
      if (form.id) {
        const toolPayload =
          form.appType === "workflow" ? { tools: [] } : { tools: form.tools }
        const skillPayload =
          form.appType === "workflow"
            ? { skills: [] }
            : { skills: form.skills ?? [] }
        const updated = await updateAgent(token, selectedWorkspaceId, form.id, {
          ...payload,
          ...toolPayload,
          ...skillPayload,
        })
        setAgents((current) =>
          current.map((agent) => (agent.id === updated.id ? updated : agent))
        )
        setForm(formFromAgent(updated))
        notify(
          "success",
          t(updated.app_type === "workflow" ? "工作流已更新" : "Agent 已更新")
        )
      } else {
        const created = await createAgent(token, selectedWorkspaceId, {
          ...payload,
          tools: form.appType === "workflow" ? [] : form.tools,
          skills: form.appType === "workflow" ? [] : (form.skills ?? []),
        })
        setAgents((current) => [created, ...current])
        setForm(formFromAgent(created))
        router.push(`/app/apps/${created.id}`)
        notify(
          "success",
          t(created.app_type === "workflow" ? "工作流已创建" : "Agent 已创建")
        )
      }
      setIsDialogOpen(false)
    } catch (error) {
      reportError(error)
    } finally {
      setIsSaving(false)
    }
  }

  async function handlePublishAgent() {
    if (
      !token ||
      !selectedWorkspaceId ||
      !selectedAgent ||
      !canManagePublishing ||
      isDirty ||
      isPublishing
    ) {
      return
    }
    setIsPublishing(true)
    try {
      const publishing =
        !selectedAgent.published || selectedAgent.has_unpublished_changes
      const updated = await updateAgent(
        token,
        selectedWorkspaceId,
        selectedAgent.id,
        { published: publishing }
      )
      setAgents((current) =>
        current.map((agent) => (agent.id === updated.id ? updated : agent))
      )
      setForm(formFromAgent(updated))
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
    } catch (error) {
      reportError(error)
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
      setActiveView(view)
      resetPreviewConversation("replaceState")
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
      setAgents((current) => current.filter((item) => item.id !== agent.id))
      setDeleteAgentTarget(null)
      if (selectedAgentId === agent.id) router.push("/app/apps")
      notify(
        "success",
        t(agent.app_type === "workflow" ? "工作流已删除" : "Agent 已删除")
      )
      try {
        const listedAgents = await listAgents(token, selectedWorkspaceId, {
          limit: CARD_BATCH_SIZE,
          offset: 0,
        })
        setAgents(listedAgents)
        setListedAgentsCount(listedAgents.length)
        setAgentsHasMore(listedAgents.length === CARD_BATCH_SIZE)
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
    draftText?: string
  ) {
    event?.preventDefault()
    if (isAsking) {
      await handleFollowUp(draftText)
      return
    }
    const nextQuestion = (suggestedQuestion ?? draftText ?? "").trim()
    if (
      !token ||
      !selectedWorkspaceId ||
      !selectedAgent ||
      !nextQuestion ||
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
    if (!suggestedQuestion) composerApiRef.current?.setDraft("")
    setPendingQuestion(nextQuestion)
    setIsAsking(true)
    const askAbortController = new AbortController()
    setAskAbortController(askAbortController)
    const placeholderRun: AgentRun = {
      id: `pending-${Date.now()}`,
      workspace_id: selectedWorkspaceId,
      agent_id: selectedAgent.id,
      requested_by_user_id: me?.user.id ?? "",
      conversation_id: conversationId,
      goal: nextQuestion,
      attachments: suggestedQuestion ? [] : agentFiles.map(runAttachmentFromFile),
      model_id: selectedAgent.model_id,
      model_name:
        models.find((m) => m.id === selectedAgent.model_id)?.name ?? "",
      status: "running",
      plan: [],
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "running",
          summary: "agent.analyzing",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "",
        },
      ],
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
      const uploaded =
        !suggestedQuestion && agentFiles.length
          ? await uploadAgentFiles(
              token,
              selectedWorkspaceId,
              selectedAgent.id,
              agentFiles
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
        approvalMode
      )
      askBatcher.flushNow()
      if (!suggestedQuestion) setAgentFiles([])
    } catch (error) {
      askBatcher.flushNow()
      const userCancelled = askAbortController.signal.aborted
      const isCurrentConversation = isCurrentAgentConversation(
        activeConversationIdRef.current,
        conversationId
      )
      if (!liveRunId && isCurrentConversation) {
        if (!suggestedQuestion) composerApiRef.current?.setDraft(nextQuestion)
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
    const runId = liveRunIdRef.current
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

  function resetPreviewConversation(
    historyMethod: "pushState" | "replaceState"
  ) {
    if (!selectedAgentId) return
    const conversationId = createUuid()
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
    window.history[historyMethod](
      null,
      "",
      appViewPath(selectedAgentId, "agent", "settings", conversationId)
    )
  }

  function handleNewConversation() {
    resetPreviewConversation("pushState")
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

  if (selectedAgent && selectedWorkspaceId) {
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
            tools={tools}
            skills={agentSkills}
            agents={workflowAgents}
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
            onPublish={() => void handlePublishAgent()}
            isPublishing={isPublishing}
            activeView={activeView}
            onViewChange={handleViewChange}
            token={token}
            workspaceId={selectedWorkspaceId}
            canManagePublishing={canManagePublishing}
            notify={notify}
            onAsk={(event, draftText) => void handleAsk(event, undefined, draftText)}
            onAskSuggestedQuestion={askSuggested}
            onCancelAsk={handleCancelAsk}
            onRegenerateRun={regenerateRun}
            onRunFeedback={submitRunFeedback}
            regeneratingRunId={regeneratingRunId}
            feedbackPendingRunId={feedbackPendingRunId}
            onNewConversation={handleNewConversation}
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
      {isAgentListBusy ? <TopLoadingBar progress={35} /> : null}

      <ResourceFolderLayout
        sidebar={
          <ResourceFolderTree
            folders={resourceFolders.folders}
            selectedFolderId={resourceFolders.selectedFolderId}
            canManageAllFolders={me?.user.is_global_admin ?? false}
            currentUserId={me?.user.id ?? null}
            isLoading={resourceFolders.isLoading}
            onSelect={resourceFolders.setSelectedFolderId}
            onCreate={resourceFolders.create}
            onRename={resourceFolders.rename}
            onDelete={resourceFolders.remove}
            onFolderDeleted={(folderId, parentId) =>
              setAgents((current) =>
                current.map((agent) =>
                  agent.folder_id === folderId
                    ? { ...agent, folder_id: parentId }
                    : agent
                )
              )
            }
          />
        }
      >
        <div className="flex flex-col gap-3 rounded-lg border bg-background p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
            <div className="relative min-w-0 sm:w-[320px]">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={agentSearch}
                onChange={(event) => setAgentSearch(event.target.value)}
                placeholder={t("搜索{label}...", { label: t("应用") })}
                className="pl-9"
              />
            </div>
            <FilterDropdown
              ariaLabel={t("排序")}
              value={agentSortKey}
              options={[
                { value: "updated_at", label: t("最近更新") },
                { value: "created_at", label: t("创建时间") },
                { value: "name", label: t("名称") },
              ]}
              className="h-9 sm:w-32"
              onChange={(value) => setAgentSortKey(value as AgentSortKey)}
            />
          </div>
          <ResourceBulkMoveBar
            resourceIds={movableAgentIds}
            selectedIds={selectedAgentIds}
            isManaging={isBatchManaging}
            onSelectedIdsChange={setSelectedAgentIds}
            onManagingChange={setIsBatchManaging}
            onMove={() => setIsBatchMoveOpen(true)}
          />
        </div>

        <div aria-busy={isAgentListBusy} className="flex flex-col gap-4">
          {isAgentListBusy && agents.length === 0 ? null : agents.length ===
            0 ? (
            <div className="mx-auto flex min-h-[320px] max-w-xl flex-col items-center justify-center gap-4 p-6 text-center">
              <span className="flex size-14 items-center justify-center rounded-lg bg-muted">
                <BotIcon className="size-5 text-muted-foreground" />
              </span>
              <div className="flex flex-col gap-2">
                <p className="text-base font-semibold">{t("还没有应用")}</p>
                <p className="text-sm leading-6 text-muted-foreground">
                  {activeModels.length === 0
                    ? t("先接入一个已启用的大语言模型，再创建 Agent。")
                    : t("创建应用后，可以编排对话、检索和工具调用流程。")}
                </p>
              </div>
              {activeModels.length > 0 ? (
                <Button type="button" onClick={openCreateDialog}>
                  <PlusIcon data-icon="inline-start" />
                  {t("新建应用")}
                </Button>
              ) : null}
            </div>
          ) : filteredAgents.length === 0 ? (
            <div className="rounded-lg border bg-background p-8 text-center text-sm text-muted-foreground shadow-sm">
              {t("没有匹配的 Agent")}
            </div>
          ) : (
            <>
              <div className={resourceCardGridClass}>
                {filteredAgents.map((agent) => {
                  const selected = selectedAgentIds.includes(agent.id)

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
                              <SparklesIcon className="size-5" />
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
                        {agent.can_edit || agent.published ? (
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
                            {agent.published || agent.can_edit ? (
                              <CardMoreMenu label={t("更多")}>
                                {agent.published ? (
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
                                    <DropdownMenuItem
                                      onSelect={() =>
                                        void copyPublicLink(agent.id)
                                      }
                                    >
                                      <CopyIcon />
                                      {t("复制链接")}
                                    </DropdownMenuItem>
                                    {agent.can_edit ? (
                                      <DropdownMenuSeparator />
                                    ) : null}
                                  </>
                                ) : null}
                                {agent.can_edit ? (
                                  <>
                                    <DropdownMenuItem
                                      onSelect={() => setMoveAgentTarget(agent)}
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
                                      ).size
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
                ref={agentsListEndRef}
                className="flex min-h-12 items-center justify-center gap-2 py-3 text-sm text-muted-foreground"
              >
                {isAgentsLoadingMore ? (
                  <>
                    <LoaderCircleIcon className="size-4 animate-spin" />
                    {t("正在加载")}
                  </>
                ) : agents.length > 0 && !agentsHasMore ? (
                  t("已加载全部")
                ) : null}
              </div>
            </>
          )}
        </div>
      </ResourceFolderLayout>

      <ResourceFolderPickerDialog
        open={isBatchMoveOpen}
        folders={resourceFolders.folders}
        currentFolderId={resourceFolders.selectedFolderId}
        onOpenChange={setIsBatchMoveOpen}
        onMove={async (folderId) => {
          const resourceIds = selectedAgentIds.filter((id) =>
            movableAgentIds.includes(id)
          )
          await resourceFolders.moveMany(resourceIds, folderId)
          setAgents((current) =>
            current.map((agent) =>
              resourceIds.includes(agent.id)
                ? { ...agent, folder_id: folderId }
                : agent
            )
          )
          setSelectedAgentIds([])
          setIsBatchManaging(false)
        }}
      />

      <ResourceFolderPickerDialog
        open={moveAgentTarget !== null}
        folders={resourceFolders.folders}
        currentFolderId={moveAgentTarget?.folder_id ?? null}
        onOpenChange={(open) => !open && setMoveAgentTarget(null)}
        onMove={async (folderId) => {
          if (!moveAgentTarget) return
          await resourceFolders.move(moveAgentTarget.id, folderId)
          setAgents((current) =>
            current.map((agent) =>
              agent.id === moveAgentTarget.id
                ? { ...agent, folder_id: folderId }
                : agent
            )
          )
          setSelectedAgentIds((current) =>
            current.filter((id) => id !== moveAgentTarget.id)
          )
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
        <DialogContent className="max-w-lg">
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
                  <BotIcon className="size-4" />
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
      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="max-h-[calc(100svh-2rem)] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {form.id ? t("编辑应用") : t("新建应用")}
              <Badge variant="secondary">
                {form.appType === "workflow" ? t("工作流") : t("Agent")}
              </Badge>
            </DialogTitle>
            <DialogDescription>
              {t(
                !form.id
                  ? "填写应用名称、描述和模型。"
                  : form.appType === "workflow"
                    ? "设置工作流默认模型和可使用的资源，创建后进入画布编排。"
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
              readOnly={false}
              t={t}
            />
            <DialogFooter className="pt-5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsDialogOpen(false)}
              >
                {t("取消")}
              </Button>
              <Button
                type="submit"
                disabled={isSaving || !form.name.trim() || !form.modelId}
              >
                {isSaving ? (
                  <LoaderCircleIcon className="animate-spin" />
                ) : null}
                {form.id ? t("保存") : t("新建应用")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    )
  }
}
