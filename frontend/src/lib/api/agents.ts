import { agentUploadForm } from "@/lib/agent-upload"
import { getApplicationModel } from "@/lib/api/application-model"
import { requestRun } from "@/lib/api/run-request"
import {
  MAX_LIST_PAGES,
  fetchApi,
  listQuery,
  request,
  requestBlob,
  type AccessToken,
} from "@/lib/api-client"
import { observeSseStream } from "@/lib/api/run-stream"
import type { User } from "@/lib/api/auth"
import type { ToolRef } from "@/lib/api/tools"
import type { IntegrationProvider } from "@/lib/api/integrations"
import type { AgentSkillRef } from "@/lib/api/agent-skills"

export type AppType = "agent" | "workflow"
export type AgentPublicationScope = "private" | "workspace"

export type AgentAppearance = {
  avatar_key?: string
  primary_color?: string
  welcome_message?: string
  hide_branding?: boolean
}

export type AgentAvatar = { avatar_key: string; avatar_data: string }

export type AgentInteractionConfig = {
  appearance?: AgentAppearance
  quick_tasks?: { title: string; prompt: string }[]
  temperature?: number
  reasoning_effort?: "low" | "medium" | "high"
  max_tokens?: number
  subagent_model_id?: string
  variables?: { name: string; value: string }[]
  behavior_rules?: string
  prologue: string
  tts_type: "NONE" | "BROWSER"
  stt_type?: "NONE" | "BROWSER" | "RECORDING"
  stt_model_id?: string
  file_upload: boolean
  file_upload_setting: {
    file_upload_type: Array<"document" | "image" | "audio">
  }
  user_input_title: string
}

export type AgentIntegrationSelection = {
  provider: IntegrationProvider
  operation?: string
}

export type AgentIntegration = {
  provider: IntegrationProvider
  operations: string[]
}

export type Agent = {
  id: string
  workspace_id: string
  name: string
  folder_id?: string | null
  app_type: AppType
  description: string
  interaction_config: AgentInteractionConfig
  instructions: string
  model_id: string
  image_model_id?: string | null
  knowledge_base_ids: string[]
  tools?: ToolRef[]
  integrations?: AgentIntegration[]
  tool_group_count?: number
  skills?: AgentSkillRef[]
  /** @deprecated Read-only compatibility for responses created before ToolRef. */
  mcp_tools?: AgentMcpToolRef[]
  status: "active" | "disabled"
  published: boolean
  publication_scope?: AgentPublicationScope
  is_personal_mailbox?: boolean
  has_published_integrations?: boolean
  has_unpublished_changes: boolean
  published_by_user_id: string | null
  published_at: string | null
  current_published_version_id?: string | null
  created_by_user_id: string
  created_by_name?: string | null
  created_by_username?: string | null
  can_edit: boolean
  created_at: string
  updated_at: string
}

export type AgentMcpToolRef = {
  server_id: string
  tool_name: string
}

export type AgentPermission = {
  user: User
  permission: "view"
}

export type AgentPayload = {
  name: string
  app_type?: AppType
  model_id: string
  image_model_id?: string | null
  knowledge_base_ids: string[]
  tools: ToolRef[]
  integrations?: AgentIntegration[]
  skills?: AgentSkillRef[]
  description?: string
  interaction_config?: AgentInteractionConfig
  instructions?: string
  status?: "active" | "disabled"
  published?: boolean
  publication_scope?: AgentPublicationScope
}

export type AgentUpload = {
  id: string
  filename: string
  content_type: string
  size_bytes: number
  category: "document" | "image" | "audio"
}

export type AgentRunAttachment = Omit<AgentUpload, "id" | "category"> & {
  category: "document" | "image"
}

export type AgentRunSource = {
  source_ref: string
  knowledge_base: string
  document: string
  parent_title: string
  section_path: string[]
  chunk_index: number | null
  content: string
}

export type AgentPlanStep = {
  number: number
  title: string
  description: string
  status: "pending" | "completed" | "failed"
}

export type AgentRunEvent = {
  sequence?: number
  live_sequence?: string
  stream_epoch?: string
  type: "thought" | "tool" | "environment" | "compaction"
  turn: number
  tool_name: string
  status: "running" | "succeeded" | "failed"
  summary: string
  call_id: string
  tool_label: string
  tool_kind:
    "knowledge" | "builtin" | "python" | "mcp" | "integration" | "unknown"
  server_name: string
  input: Record<string, unknown>
  output: unknown
  duration_ms: number
  reasoning?: string
  created_at?: string | null
}

export type AgentRunStatus =
  | "queued"
  | "running"
  | "awaiting_approval"
  | "awaiting_input"
  | "awaiting_child"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "planning"
  | "planned"

export type AgentApprovalMode = "always_ask" | "ask_risky" | "full_access"

export type RunWaiting = {
  reason: "worker" | "run_capacity" | "model_capacity" | "model_rate_limit"
  since?: string | null
  deadline_at?: string | null
}

export type RunWaitingEvent = {
  type: "waiting"
  sequence?: number
  status: "queued" | "running"
  waiting: RunWaiting | null
}

export type AgentQuestion = {
  id: string
  integration?: IntegrationProvider | null
  operations?: string[]
  workspace_id?: string
  consumer_id?: string
  turn?: number
  question: string
  options: string[]
  answer: string | null
}

export type ChatKnowledgeBase = { id: string; name: string }
export type ChatConversation = { conversation_id: string; title: string }

export type AgentChatContext = {
  knowledge_scope?: ChatKnowledgeBase[] | null
  conversation_references?: ChatConversation[]
}

export function chatContextPayload(context?: AgentChatContext) {
  return {
    // Omission keeps the Agent's default. An empty list disables retrieval.
    knowledge_base_ids: context?.knowledge_scope?.map((base) => base.id),
    conversation_references: context?.conversation_references?.length
      ? context.conversation_references.map((item) => item.conversation_id)
      : undefined,
  }
}

export type AgentRun = AgentChatContext & {
  used_skills?: string[]
  id: string
  workspace_id: string
  agent_id: string
  requested_by_user_id: string
  conversation_id: string
  regenerated_from_run_id?: string | null
  goal: string
  questions?: AgentQuestion[]
  session_inputs?: AgentSessionInput[]
  attachments?: AgentRunAttachment[]
  approval_mode?: AgentApprovalMode
  model_id: string
  model_name: string
  waiting?: RunWaiting | null
  waiting_sequence?: number
  status: AgentRunStatus
  plan: AgentPlanStep[]
  events: AgentRunEvent[]
  result: string
  suggested_questions?: string[]
  sources?: AgentRunSource[]
  model_usage: Record<string, unknown>
  /** @deprecated Historical run compatibility only; no verifier is executed. */
  grounding_status?:
    | "not_started"
    | "pending"
    | "verified"
    | "revised"
    | "grounded"
    | "insufficient"
    | "unavailable"
    | "skipped"
  /** @deprecated Historical run compatibility only. */
  grounding_meta?: Record<string, unknown>
  feedback?: "positive" | "negative" | null
  feedback_updated_at?: string | null
  last_error: string | null
  planned_at: string | null
  started_at: string | null
  finished_at: string | null
  created_at: string
  updated_at: string
  trace_id: string
  live_stream_epoch?: string
  live_stream_cursor?: string
}

export type AgentToolCall = {
  call_id: string
  turn: number
  tool_name: string
  tool_kind:
    "knowledge" | "builtin" | "python" | "mcp" | "integration" | "unknown"
  server_name: string
  arguments: Record<string, unknown>
  status:
    | "pending"
    | "awaiting_approval"
    | "approved"
    | "running"
    | "succeeded"
    | "failed"
    | "rejected"
    | "uncertain"
  approval_required: boolean
  last_error: string | null
  approved_at: string | null
  started_at: string | null
  finished_at: string | null
}

export type AgentRunStreamEvent =
  | RunWaitingEvent
  | { type: "question"; sequence: number; question: AgentQuestion }
  | { type: "run" | "recovering"; sequence: number; run: AgentRun }
  | { type: "process"; sequence: number; event: AgentRunEvent }
  | {
      type: "reasoning_delta"
      sequence?: number
      live_sequence?: string
      stream_epoch?: string
      turn: number
      delta: string
    }
  | {
      type: "answer_delta"
      sequence?: number
      live_sequence?: string
      stream_epoch?: string
      delta: string
    }
  | {
      type: "answer_reset"
      sequence?: number
      live_sequence?: string
      stream_epoch?: string
      applied_inputs?: Pick<
        AgentSessionInput,
        "sequence" | "input_id" | "mode" | "content" | "previous_answer_turn"
      >[]
    }
  | {
      type: "command_log"
      live_sequence?: string
      stream_epoch?: string
      call_id: string
      tail: string
    }
  | {
      type: "tool_input_delta"
      sequence?: number
      live_sequence?: string
      stream_epoch?: string
      turn: number
      call_id: string
      tool_name: string
      field: string
      delta: string
      replace: boolean
    }
  | {
      type: "approval_required"
      sequence: number
      call_id: string
      reason: string
    }
  | {
      type: "approval_resolved"
      sequence: number
      call_id: string
      decision: "approved" | "rejected"
    }
  | {
      type: "session_input"
      sequence: number
      input_id: string
      mode: "follow_up"
      content: string
    }
  | { type: "complete" | "error"; sequence: number; run: AgentRun }

export type AgentApiCredential = {
  id: string
  agent_id: string
  workspace_id: string
  name: string
  hint: string
  created_by_user_id: string
  last_used_at: string | null
  revoked_at: string | null
  created_at: string
}

export type AgentApiCredentialSecret = {
  credential: AgentApiCredential
  token: AccessToken
}

export type AgentApiDocumentation = {
  agent_id: string
  agent_name: string
  base_path: string
}

export type AgentAccessSource = "console" | "public" | "api" | "automation"

export type AgentLog = {
  id: string
  conversation_id: string
  access_source: AgentAccessSource
  consumer_id: string
  display_name: string
  requested_by_user_id: string | null
  execution_user_id: string
  question: string
  status: string
  result: string
  last_error: string | null
  model_usage: Record<string, unknown>
  feedback?: "positive" | "negative" | null
  feedback_updated_at?: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  updated_at: string
}

export type AgentConversationUser = {
  consumer_id: string
  access_source: AgentAccessSource
  display_name: string
  first_seen_at: string
  last_seen_at: string
  conversation_count: number
  run_count: number
}

export type AgentMonitoringValues = {
  active_users: number
  conversations: number
  runs: number
  succeeded: number
  failed: number
  total_tokens: number
}

export type AgentMonitoring = {
  days: 7 | 30 | 90
  summary: AgentMonitoringValues
  daily: Array<AgentMonitoringValues & { date: string }>
}

export type PaginatedResponse<T> = {
  items: T[]
  total: number
  offset: number
  limit: number
}

function agentsPath(workspaceId: string, suffix = "") {
  return `/api/v1/workspaces/${workspaceId}/agents${suffix}`
}

export function listAgents(
  token: AccessToken,
  workspaceId: string,
  options: { limit?: number; offset?: number } = {}
) {
  return request<Agent[]>(`${agentsPath(workspaceId)}${listQuery(options)}`, {
    token,
  })
}

const AGENT_SELECTION_PAGE_SIZE = 200

export async function listAllAgents(
  token: AccessToken,
  workspaceId: string,
  firstPage: Agent[] = []
) {
  const agents = [...firstPage]
  let offset = agents.length

  for (let pageIndex = 0; pageIndex < MAX_LIST_PAGES; pageIndex++) {
    const page = await listAgents(token, workspaceId, {
      limit: AGENT_SELECTION_PAGE_SIZE,
      offset,
    })
    agents.push(...page)
    if (page.length < AGENT_SELECTION_PAGE_SIZE) return agents
    offset += page.length
  }
  throw new Error("The list exceeds the supported page limit.")
}

export function getAgent(
  token: AccessToken,
  workspaceId: string,
  agentId: string
) {
  return request<Agent>(agentsPath(workspaceId, `/${agentId}`), { token })
}

export function getAgentAvatar(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  signal: AbortSignal
) {
  return request<AgentAvatar>(agentsPath(workspaceId, `/${agentId}/avatar`), {
    token,
    signal,
  })
}

export function uploadAgentAvatar(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  file: File
) {
  const body = new FormData()
  body.append("file", file)
  return request<AgentAvatar>(agentsPath(workspaceId, `/${agentId}/avatar`), {
    method: "POST",
    token,
    body,
  })
}

export function createAgent(
  token: AccessToken,
  workspaceId: string,
  payload: AgentPayload
) {
  return request<Agent>(agentsPath(workspaceId), {
    method: "POST",
    token,
    body: JSON.stringify(payload),
  })
}

export type ApplicationResource = {
  kind: "knowledge_base" | "tool" | "skill" | "agent" | "llm" | "reranker" | "stt"
  id: string
  version_id: string | null
  label: string | null
}

export type ApplicationResourceMapping = {
  kind: ApplicationResource["kind"]
  source_id: string
  source_version_id: string | null
  target_id: string
  target_version_id: string | null
}

export type ApplicationPreview = Pick<Agent, "name" | "app_type" | "model_id"> & {
  image_model_id: string | null
  resources?: ApplicationResource[]
}

export function exportApplication(
  token: AccessToken,
  workspaceId: string,
  agentId: string
) {
  return requestBlob(agentsPath(workspaceId, `/${agentId}/export`), { token })
}

export function previewApplication(
  token: AccessToken,
  workspaceId: string,
  file: File
) {
  const body = new FormData()
  body.append("file", file)
  return request<ApplicationPreview>(agentsPath(workspaceId, "/import/preview"), {
    method: "POST",
    token,
    body,
  })
}

export function importApplication(
  token: AccessToken,
  workspaceId: string,
  file: File,
  fields: {
    name: string
    model_id: string
    image_model_id: string
    resource_mappings: ApplicationResourceMapping[]
  }
) {
  const body = new FormData()
  body.append("file", file)
  body.append("name", fields.name)
  body.append("model_id", fields.model_id)
  body.append("image_model_id", fields.image_model_id)
  if (fields.resource_mappings.length) {
    body.append("resource_mappings", JSON.stringify(fields.resource_mappings))
  }
  return request<Agent>(agentsPath(workspaceId, "/import"), {
    method: "POST",
    token,
    body,
  })
}

export function cloneApplication(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  name: string
) {
  return request<Agent>(agentsPath(workspaceId, `/${agentId}/clone`), {
    method: "POST",
    token,
    body: JSON.stringify({ name }),
  })
}

export function updateAgent(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  payload: Partial<AgentPayload>
) {
  return request<Agent>(agentsPath(workspaceId, `/${agentId}`), {
    method: "PATCH",
    token,
    body: JSON.stringify(payload),
  })
}

export function generateAgentInstructions(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  modelId: string,
  content: string,
  purpose?: "quick_tasks"
) {
  return request<{ instructions: string }>(
    agentsPath(workspaceId, `/${agentId}/generate-instructions`),
    {
      method: "POST",
      token,
      body: JSON.stringify({ model_id: modelId, content, purpose }),
    }
  )
}

export function deleteAgent(
  token: AccessToken,
  workspaceId: string,
  agentId: string
) {
  return request<void>(agentsPath(workspaceId, `/${agentId}`), {
    method: "DELETE",
    token,
  })
}

export function listAgentPermissions(
  token: AccessToken,
  workspaceId: string,
  agentId: string
) {
  return request<AgentPermission[]>(
    agentsPath(workspaceId, `/${agentId}/permissions`),
    { token }
  )
}

export function grantAgentPermission(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  userId: string
) {
  return request<AgentPermission>(
    agentsPath(workspaceId, `/${agentId}/permissions/${userId}`),
    {
      method: "PUT",
      token,
      body: JSON.stringify({ permission: "view" }),
    }
  )
}

export function revokeAgentPermission(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  userId: string
) {
  return request<void>(
    agentsPath(workspaceId, `/${agentId}/permissions/${userId}`),
    { method: "DELETE", token }
  )
}

export function listAgentApiCredentials(
  token: AccessToken,
  workspaceId: string,
  agentId: string
) {
  return request<{ items: AgentApiCredential[] }>(
    agentsPath(workspaceId, `/${agentId}/api-credentials`),
    { token }
  )
}

export function createAgentApiCredential(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  name: string
) {
  return request<AgentApiCredentialSecret>(
    agentsPath(workspaceId, `/${agentId}/api-credentials`),
    { method: "POST", token, body: JSON.stringify({ name }) }
  )
}

export function rotateAgentApiCredential(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  credentialId: string
) {
  return request<AgentApiCredentialSecret>(
    agentsPath(
      workspaceId,
      `/${agentId}/api-credentials/${credentialId}/rotate`
    ),
    { method: "POST", token }
  )
}

export function revokeAgentApiCredential(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  credentialId: string
) {
  return request<void>(
    agentsPath(workspaceId, `/${agentId}/api-credentials/${credentialId}`),
    { method: "DELETE", token }
  )
}

export async function getAgentApiDocumentation(agentId: string, apiKey: string) {
  const model = await getApplicationModel(agentId, "agent", apiKey)
  return { agent_id: model.id, agent_name: model.name, base_path: "/v1" }
}

export function getAuthenticatedAgentApiDocumentation(
  agentId: string,
  token: AccessToken
) {
  return request<AgentApiDocumentation>(
    `/api/v1/public/agents/${agentId}/documentation`,
    { token }
  )
}

export function listAgentLogs(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  options: { limit?: number; offset?: number } = {}
) {
  return request<PaginatedResponse<AgentLog>>(
    agentsPath(workspaceId, `/${agentId}/logs${listQuery(options)}`),
    { token }
  )
}

export function listAgentConversationUsers(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  options: { limit?: number; offset?: number } = {}
) {
  return request<PaginatedResponse<AgentConversationUser>>(
    agentsPath(
      workspaceId,
      `/${agentId}/conversation-users${listQuery(options)}`
    ),
    { token }
  )
}

export function getAgentMonitoring(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  days: 7 | 30 | 90
) {
  return request<AgentMonitoring>(
    agentsPath(workspaceId, `/${agentId}/monitoring?days=${days}`),
    { token }
  )
}

export function listChatKnowledgeBases(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  signal: AbortSignal
) {
  return request<ChatKnowledgeBase[]>(
    agentsPath(workspaceId, `/${agentId}/chat-knowledge-bases`),
    { token, signal }
  )
}

export function listChatConversations(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  signal: AbortSignal
) {
  return request<ChatConversation[]>(
    agentsPath(workspaceId, `/${agentId}/chat-conversations`),
    { token, signal }
  )
}

export function listAgentRuns(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  conversationId?: string | null
) {
  const query = conversationId
    ? `?conversation_id=${encodeURIComponent(conversationId)}`
    : ""
  return request<AgentRun[]>(
    agentsPath(workspaceId, `/${agentId}/runs${query}`),
    {
      token,
    }
  )
}

export function createAgentRun(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  goal: string,
  signal?: AbortSignal,
  conversationId?: string | null,
  fileIds: string[] = [],
  approvalMode: AgentApprovalMode = "always_ask",
  requestId?: string,
  integration?: AgentIntegrationSelection,
  context?: AgentChatContext
) {
  return requestRun<AgentRun>(
    agentsPath(workspaceId, `/${agentId}/runs`),
    {
      goal,
      integration,
      ...chatContextPayload(context),
      request_id: requestId,
      ...(conversationId ? { conversation_id: conversationId } : {}),
      ...(fileIds.length ? { file_ids: fileIds } : {}),
      approval_mode: approvalMode,
    },
    { token, signal }
  )
}

export function getAgentAttachmentText(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string,
  index: number,
  signal: AbortSignal
) {
  return request<{ text: string }>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}/attachments/${index}/text`),
    { token, signal }
  )
}

export function uploadAgentFiles(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  files: File[]
) {
  const body = agentUploadForm(files)
  return request<AgentUpload[]>(
    agentsPath(workspaceId, `/${agentId}/uploads`),
    {
      method: "POST",
      token,
      body,
    }
  )
}

/**
 * Retrieves a specific run for an agent.
 *
 * @param token - The authentication token
 * @param workspaceId - The workspace identifier
 * @param agentId - The agent identifier
 * @param runId - The run identifier
 * @returns The requested agent run
 */
export function getAgentRun(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string
) {
  return request<AgentRun>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}`),
    { token }
  )
}

/**
 * Creates a new run by regenerating an existing agent run.
 *
 * @param runId - The identifier of the run to regenerate
 * @returns The regenerated agent run
 */
export function regenerateAgentRun(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string,
  goal?: string,
  requestId?: string
) {
  return requestRun<AgentRun>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}/regenerate`),
    { ...(goal === undefined ? {} : { goal }), request_id: requestId },
    { token }
  )
}

/**
 * Sets or clears feedback for an agent run.
 *
 * @param value - The feedback value, or `null` to clear existing feedback
 * @returns The updated agent run
 */
export function setAgentRunFeedback(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string,
  value: "positive" | "negative" | null
) {
  return request<AgentRun>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}/feedback`),
    { method: "POST", token, body: JSON.stringify({ value }) }
  )
}

/**
 * Retrieves the tool calls associated with an agent run.
 *
 * @param runId - The identifier of the run whose tool calls to retrieve
 * @returns The run's tool calls
 */
export function listAgentRunToolCalls(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string
) {
  return request<AgentToolCall[]>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}/tool-calls`),
    { token }
  )
}

export function answerAgentQuestion(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string,
  questionId: string,
  answer: string,
  connectionGeneration?: number
) {
  return request<AgentQuestion>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}/answers`),
    {
      method: "POST",
      token,
      body: JSON.stringify({
        question_id: questionId,
        answer,
        connection_generation: connectionGeneration,
      }),
    }
  )
}

export function resolveAgentToolCall(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string,
  callId: string,
  decision: "approve" | "reject"
) {
  return request<AgentRun>(
    agentsPath(
      workspaceId,
      `/${agentId}/runs/${runId}/tool-calls/${encodeURIComponent(callId)}/${decision}`
    ),
    { method: "POST", token }
  )
}

const TERMINAL_RUN_STATUSES = new Set<AgentRunStatus>([
  "succeeded",
  "failed",
  "cancelled",
])
export function compareLiveStreamIds(left: string, right: string) {
  const [leftMs, leftSequence] = left.split("-").map(Number)
  const [rightMs, rightSequence] = right.split("-").map(Number)
  return leftMs - rightMs || leftSequence - rightSequence
}

export async function observeAgentRun(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string,
  onEvent: (event: AgentRunStreamEvent) => void,
  signal?: AbortSignal,
  after = 0,
  liveAfter = "0-0"
) {
  return observeSseStream<AgentRunStreamEvent>(
    (cursor, liveCursor, streamSignal) =>
      fetchApi(
        agentsPath(
          workspaceId,
          `/${agentId}/runs/${runId}/stream?after=${cursor}&live_after=${encodeURIComponent(liveCursor)}`
        ),
        {
          token,
          headers: { Accept: "text/event-stream" },
          signal: streamSignal,
        }
      ),
    onEvent,
    { signal, after, liveAfter, errorLabel: "Agent stream" }
  )
}

export async function cancelAgentRun(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string
) {
  return request<AgentRun>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}/cancel`),
    { method: "POST", token }
  )
}

export type AgentSessionInput = {
  input_id: string
  mode: "follow_up"
  content: string
  sequence: number
  run_id: string
  status?: "queued" | "applied"
  previous_answer?: string | null
  previous_answer_turn?: number | null
}

export async function sendAgentSessionInput(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  runId: string,
  input: Pick<AgentSessionInput, "input_id" | "mode" | "content">
) {
  return request<AgentSessionInput>(
    agentsPath(workspaceId, `/${agentId}/runs/${runId}/inputs`),
    { method: "POST", token, body: JSON.stringify(input) }
  )
}

export async function streamAgentRun(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  goal: string,
  onEvent: (event: AgentRunStreamEvent) => void,
  signal?: AbortSignal,
  conversationId?: string | null,
  fileIds: string[] = [],
  approvalMode: AgentApprovalMode = "always_ask",
  integration?: AgentIntegrationSelection,
  context?: AgentChatContext
) {
  const run = await createAgentRun(
    token,
    workspaceId,
    agentId,
    goal,
    signal,
    conversationId,
    fileIds,
    approvalMode,
    undefined,
    integration,
    context
  )
  onEvent({ type: "run", sequence: 0, run })
  if (TERMINAL_RUN_STATUSES.has(run.status)) {
    onEvent({
      type: run.status === "succeeded" ? "complete" : "error",
      sequence: 0,
      run,
    })
    return
  }
  await observeAgentRun(token, workspaceId, agentId, run.id, onEvent, signal)
}
