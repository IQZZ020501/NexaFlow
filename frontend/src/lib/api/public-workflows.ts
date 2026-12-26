import type { RunWaiting, RunWaitingEvent } from "@/lib/api/agents"
import { getApplicationModel } from "@/lib/api/application-model"
import {
  listConversations,
  updateConversation,
  type ConversationMetadata,
  type ConversationPatch,
  type ConversationFilter,
} from "@/lib/api/public-conversations"
import {
  fetchApi,
  listQuery,
  request,
  type AccessToken,
} from "@/lib/api-client"
import { observeSseStream } from "@/lib/api/run-stream"
import type { AgentInteractionConfig, AgentToolCall } from "@/lib/api/agents"
import type { WorkflowNodeType, WorkflowPendingForm } from "@/lib/api/workflows"

export type PublicWorkflowProfile = {
  id: string
  name: string
  description: string
  interaction_config: AgentInteractionConfig
}

export type WorkflowUpload = {
  id: string
  filename: string
  content_type: string
  size_bytes: number
  category: "document" | "image" | "audio"
}

export type PublicWorkflowConversation = Partial<ConversationMetadata> & {
  conversation_id: string
  inputs: Record<string, unknown>
  outputs: Record<string, unknown>
  status: string
  run_count: number
  created_at: string
  updated_at: string
}

export type ExternalWorkflowProgress = {
  id: string
  node_id: string
  node_title?: string | null
  node_type: WorkflowNodeType
  status:
    | "running"
    | "awaiting_input"
    | "awaiting_child"
    | "awaiting_approval"
    | "succeeded"
    | "failed"
    | "skipped"
  error: string | null
  duration_ms: number | null
  inputs?: Record<string, unknown>
  outputs?: Record<string, unknown>
}

export type ExternalWorkflowRun = {
  id: string
  conversation_id: string
  regenerated_from_run_id?: string | null
  inputs: Record<string, unknown>
  outputs: Record<string, unknown>
  waiting?: RunWaiting | null
  waiting_sequence?: number
  status: string
  error: string | null
  progress: ExternalWorkflowProgress[]
  created_at: string
  started_at: string | null
  finished_at: string | null
  updated_at: string
  pending_form: WorkflowPendingForm | null
  tool_calls?: AgentToolCall[]
  feedback?: "positive" | "negative" | null
  feedback_updated_at?: string | null
  live_stream_epoch?: string
  live_stream_cursor?: string
}

export type PublicWorkflowRunStreamEvent =
  | RunWaitingEvent
  | {
      type: "answer_delta"
      live_sequence?: string
      stream_epoch?: string
      node_id: string
      delta: string
    }
  | {
      type:
        | "run"
        | "complete"
        | "error"
        | "workflow_input_required"
        | "approval_required"
      sequence: number
      run: ExternalWorkflowRun
    }
  | { type: "progress"; sequence: number; event: ExternalWorkflowProgress }

export type WorkflowApiDocumentation = {
  workflow_id: string
  workflow_name: string
  base_path: string
}

const path = (workflowId: string, suffix = "") =>
  `/api/v1/public/workflows/${workflowId}${suffix}`

export function resolvePublicWorkflowToolApproval(
  workflowId: string,
  token: AccessToken,
  runId: string,
  callId: string,
  approve: boolean
) {
  return request<ExternalWorkflowRun>(
    path(
      workflowId,
      `/runs/${runId}/tool-calls/${encodeURIComponent(callId)}/approval`
    ),
    {
      token,
      method: "POST",
      body: JSON.stringify({ approve }),
    }
  )
}

/**
 * Fetches the public profile for a workflow.
 *
 * @param workflowId - The workflow identifier
 * @param token - The access token for the workflow
 * @returns The workflow's public profile
 */
export function getPublicWorkflowProfile(
  workflowId: string,
  token: AccessToken
) {
  return request<PublicWorkflowProfile>(path(workflowId, "/profile"), { token })
}

/**
 * Initializes a public workflow with its profile and conversations.
 *
 * @param workflowId - The identifier of the workflow to initialize
 * @param token - The access token for the workflow
 * @param initialProfile - Profile returned when resolving the public application
 * @returns The workflow profile and its conversations
 */
export async function initializePublicWorkflow(
  workflowId: string,
  token: AccessToken,
  initialProfile?: PublicWorkflowProfile
) {
  const [profile, conversations] = await Promise.all([
    initialProfile?.id === workflowId
      ? initialProfile
      : getPublicWorkflowProfile(workflowId, token),
    listPublicWorkflowConversations(workflowId, token),
  ])
  return { profile, conversations }
}

/** Lists the conversations available for a public workflow. */
export function listPublicWorkflowConversations(
  workflowId: string,
  token: AccessToken,
  filter?: ConversationFilter
) {
  return listConversations<PublicWorkflowConversation>(
    path(workflowId, "/conversations"),
    token,
    filter
  )
}

export function cancelPublicWorkflowRun(
  workflowId: string,
  token: AccessToken,
  runId: string
) {
  return request<ExternalWorkflowRun>(
    path(workflowId, `/runs/${runId}/cancel`),
    {
      method: "POST",
      token,
    }
  )
}

export function updatePublicWorkflowConversation(
  workflowId: string,
  conversationId: string,
  token: AccessToken,
  patch: ConversationPatch
) {
  return updateConversation(
    path(workflowId, `/conversations/${encodeURIComponent(conversationId)}`),
    token,
    patch
  )
}

/** Deletes one public workflow conversation and all of its runs. */
export function deletePublicWorkflowConversation(
  workflowId: string,
  conversationId: string,
  token: AccessToken
) {
  return request<void>(path(workflowId, `/conversations/${conversationId}`), {
    method: "DELETE",
    token,
  })
}

/**
 * Lists runs for a public workflow conversation.
 *
 * @param workflowId - The workflow identifier
 * @param conversationId - The conversation whose runs to list
 * @param token - The authentication token
 * @returns The conversation's workflow runs
 */
export function listPublicWorkflowRuns(
  workflowId: string,
  conversationId: string,
  token: AccessToken,
  options: { limit?: number; offset?: number } = {}
) {
  const params = new URLSearchParams(
    listQuery({ limit: options.limit ?? 200, offset: options.offset }).slice(1)
  )
  params.set("conversation_id", conversationId)
  return request<{
    items: ExternalWorkflowRun[]
    total: number
    offset: number
    limit: number
  }>(path(workflowId, `/runs?${params.toString()}`), { token })
}

/**
 * Creates a run for a public workflow.
 *
 * @param workflowId - The workflow identifier
 * @param token - The authentication token
 * @param question - The question submitted to the workflow
 * @param conversationId - The conversation to continue, if applicable
 * @param fileIds - The identifiers of files attached to the run
 * @returns The created workflow run
 */
export function createPublicWorkflowRun(
  workflowId: string,
  token: AccessToken,
  question: string,
  conversationId?: string | null,
  fileIds: string[] = []
) {
  return request<ExternalWorkflowRun>(path(workflowId, "/runs"), {
    method: "POST",
    token,
    body: JSON.stringify({
      question,
      ...(fileIds.length ? { file_ids: fileIds } : {}),
      ...(conversationId ? { conversation_id: conversationId } : {}),
    }),
  })
}

/**
 * Uploads files for a public workflow.
 *
 * @param workflowId - The workflow identifier
 * @param token - The access token for the workflow
 * @param files - The files to upload
 * @returns The uploaded file records
 */
export function uploadPublicWorkflowFiles(
  workflowId: string,
  token: AccessToken,
  files: File[]
) {
  const body = new FormData()
  files.forEach((file) => body.append("files", file))
  return request<WorkflowUpload[]>(path(workflowId, "/uploads"), {
    method: "POST",
    token,
    body,
  })
}

/**
 * Submits form data for a runtime node in a workflow run.
 *
 * @param workflowId - The workflow containing the run
 * @param runId - The run receiving the form submission
 * @param runtimeNodeId - The runtime node associated with the form
 * @param formData - The values submitted for the form
 * @returns The updated workflow run
 */
export function submitPublicWorkflowForm(
  workflowId: string,
  token: AccessToken,
  runId: string,
  runtimeNodeId: string,
  formData: Record<string, unknown>
) {
  return request<ExternalWorkflowRun>(path(workflowId, `/runs/${runId}/form`), {
    method: "POST",
    token,
    body: JSON.stringify({
      runtime_node_id: runtimeNodeId,
      form_data: formData,
    }),
  })
}

/**
 * Requests regeneration of an existing public workflow run.
 *
 * @param workflowId - The workflow identifier
 * @param token - The authentication token
 * @param runId - The run identifier
 * @returns The regenerated workflow run
 */
export function regeneratePublicWorkflowRun(
  workflowId: string,
  token: AccessToken,
  runId: string
) {
  return request<ExternalWorkflowRun>(
    path(workflowId, `/runs/${runId}/regenerate`),
    { method: "POST", token }
  )
}

/**
 * Sets or clears feedback for a public workflow run.
 *
 * @param value - The feedback value, or `null` to clear existing feedback.
 * @returns The updated workflow run.
 */
export function setPublicWorkflowRunFeedback(
  workflowId: string,
  token: AccessToken,
  runId: string,
  value: "positive" | "negative" | null
) {
  return request<ExternalWorkflowRun>(
    path(workflowId, `/runs/${runId}/feedback`),
    { method: "POST", token, body: JSON.stringify({ value }) }
  )
}

/**
 * Observes events emitted for a public workflow run.
 *
 * @param workflowId - The workflow identifier.
 * @param token - The bearer token used to authenticate the request.
 * @param runId - The run identifier.
 * @param onEvent - Callback invoked for each received stream event.
 * @param signal - Optional signal used to abort observation.
 * @returns Completion of the run event stream.
 */
export function observePublicWorkflowRun(
  workflowId: string,
  token: AccessToken,
  runId: string,
  onEvent: (event: PublicWorkflowRunStreamEvent) => void,
  signal?: AbortSignal
) {
  return observeSseStream<PublicWorkflowRunStreamEvent>(
    (cursor, liveCursor, streamSignal) =>
      fetchApi(
        path(
          workflowId,
          `/runs/${runId}/stream?after=${cursor}&live_after=${encodeURIComponent(liveCursor)}`
        ),
        {
          token,
          headers: { Accept: "text/event-stream" },
          signal: streamSignal,
        }
      ),
    onEvent,
    {
      signal,
      errorLabel: "Public Workflow stream",
      isTerminal: (event) =>
        [
          "complete",
          "error",
          "workflow_input_required",
          "approval_required",
        ].includes(event.type),
    }
  )
}

/**
 * Fetches API documentation for a workflow.
 *
 * @param workflowId - The identifier of the workflow
 * @param apiKey - The API key used to authenticate the request
 * @returns The workflow's API documentation
 */
export async function getWorkflowApiDocumentation(
  workflowId: string,
  apiKey: string
) {
  const model = await getApplicationModel(workflowId, "workflow", apiKey)
  return { workflow_id: model.id, workflow_name: model.name, base_path: "/v1" }
}

/**
 * Fetches workflow API documentation with the current browser session.
 *
 * @param workflowId - The identifier of the workflow
 * @param token - The current user's access token
 * @returns The workflow's API documentation
 */
export function getAuthenticatedWorkflowApiDocumentation(
  workflowId: string,
  token: AccessToken
) {
  return request<WorkflowApiDocumentation>(
    `/api/v1/public/workflows/${workflowId}/documentation`,
    { token }
  )
}
