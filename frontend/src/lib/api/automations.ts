import { request, requestPage, type AccessToken } from "@/lib/api-client"
import type {
  AgentPublicationScope,
  AgentRun,
  AgentToolCall,
} from "@/lib/api/agents"
import type { WorkflowNodeExecution, WorkflowRun } from "@/lib/api/workflows"

export type WorkflowFormSubmitInput = {
  runtime_node_id: string
  data: Record<string, unknown>
}

export type AutomationTargetAppType = "agent" | "workflow"
export type AutomationTriggerType = "once" | "daily" | "weekly" | "webhook"
export type AutomationStatus = "active" | "paused" | "completed"
export type AutomationInputMode = "text" | "json"
export type AutomationApprovalMode = "always_ask" | "ask_risky" | "full_access"
export type AutomationDispatchStatus =
  "queued" | "pending_dispatch" | "dispatched" | "skipped" | "rejected"

export type AutomationTriggerConfig = {
  run_at?: string
  hour?: number
  minute?: number
  weekdays?: number[]
  max_pending?: number
  timezone?: string
}

export type AutomationInputConfig = {
  mode: AutomationInputMode
  text: string
  json_payload: Record<string, unknown>
  webhook_input_path: string | null
  webhook_prompt_template: string | null
}

export type AutomationNotificationPreferences = {
  on_succeeded: boolean
  on_failed: boolean
  on_cancelled: boolean
  on_awaiting_approval: boolean
  on_awaiting_input: boolean
}

export type AutomationExecutionSummary = {
  id: string
  automation_id: string
  workspace_id: string
  trigger_source: "schedule" | "webhook" | "manual"
  dedup_key: string
  config_revision: number
  scheduled_at: string | null
  received_at: string
  dispatched_at: string | null
  dispatch_status: AutomationDispatchStatus
  skip_reason: string | null
  run_id: string | null
  run_status: string | null
  missed_count_before: number
  created_at: string
  updated_at: string
}

export type AutomationExecutionFilter = "all" | "needs_action" | "failed"

export type AutomationExecutionPage = {
  items: AutomationExecutionSummary[]
  total: number
  limit: number
  offset: number
  counts: Record<AutomationExecutionFilter, number>
}

export type AutomationWorkflowNode = Pick<
  WorkflowNodeExecution,
  "id" | "node_id" | "node_type" | "status" | "duration_ms"
> & { node_title: string | null }

export type AutomationArtifactLink = {
  artifact_id: string
  format: string
  filename: string
  media_type: string
  download_url: string
  expires_at: string
  size_bytes: number
  relative_path: string | null
}

export type AutomationExecutionDetail = AutomationExecutionSummary & {
  frozen_input: Record<string, unknown>
  frozen_config: Record<string, unknown>
  agent_run: AgentRun | null
  workflow_run: WorkflowRun | null
  workflow_nodes: AutomationWorkflowNode[]
  tool_calls: AgentToolCall[]
  artifacts: AutomationArtifactLink[]
}

export type Automation = {
  id: string
  workspace_id: string
  owner_user_id: string
  name: string
  description: string
  target_app_id: string
  target_app_name: string
  target_app_type: AutomationTargetAppType
  publication_version_id: string | null
  workflow_version_id: string | null
  target_version_number: number
  publication_scope?: AgentPublicationScope | null
  publication_scope_changed?: boolean
  is_personal_mailbox?: boolean
  has_personal_integrations?: boolean
  approval_mode: AutomationApprovalMode
  trigger_type: AutomationTriggerType
  trigger_config: AutomationTriggerConfig
  input_config: AutomationInputConfig
  notification_config: AutomationNotificationPreferences
  webhook_hook_id: string | null
  webhook_url: string | null
  webhook_secret_hint: string | null
  webhook_secret_updated_at: string | null
  status: AutomationStatus
  config_revision: number
  next_run_at: string | null
  last_triggered_at: string | null
  missed_run_count: number
  has_active_execution: boolean
  latest_execution: AutomationExecutionSummary | null
  created_at: string
  updated_at: string
}

export type AutomationCreateResponse = Automation & {
  webhook_secret: string | null
}

export type AutomationCreateInput = {
  name: string
  description?: string
  target_app_id: string
  publication_version_id?: string | null
  workflow_version_id?: string | null
  approval_mode?: AutomationApprovalMode
  trigger_type: AutomationTriggerType
  trigger_config: AutomationTriggerConfig
  input_config: {
    mode: AutomationInputMode
    text?: string
    json_payload?: Record<string, unknown>
    webhook_input_path?: string | null
    webhook_prompt_template?: string | null
  }
  notification_config?: Partial<AutomationNotificationPreferences>
}

export type AutomationUpdateInput = Partial<
  Omit<AutomationCreateInput, "target_app_id">
>

export type AutomationWebhookSecretRotateResponse = {
  automation_id: string
  webhook_hook_id: string
  webhook_url: string
  webhook_secret: string
  webhook_secret_hint: string
  webhook_secret_updated_at: string
}

export function listAutomations(
  token: AccessToken,
  workspaceId: string,
  options: { target_app_id?: string; limit?: number; offset?: number } = {}
) {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 50),
    offset: String(options.offset ?? 0),
  })
  if (options.target_app_id) {
    params.set("target_app_id", options.target_app_id)
  }
  return request<{
    items: Automation[]
    total: number
    limit: number
    offset: number
  }>(`/api/v1/workspaces/${workspaceId}/automations?${params.toString()}`, {
    token,
  })
}

export function createAutomation(
  token: AccessToken,
  workspaceId: string,
  input: AutomationCreateInput
) {
  return request<AutomationCreateResponse>(
    `/api/v1/workspaces/${workspaceId}/automations`,
    {
      method: "POST",
      token,
      body: JSON.stringify(input),
    }
  )
}

export function getAutomation(
  token: AccessToken,
  workspaceId: string,
  automationId: string
) {
  return request<Automation>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}`,
    { token }
  )
}

export function updateAutomation(
  token: AccessToken,
  workspaceId: string,
  automationId: string,
  input: AutomationUpdateInput
) {
  return request<AutomationCreateResponse>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}`,
    {
      method: "PATCH",
      token,
      body: JSON.stringify(input),
    }
  )
}

export function deleteAutomation(
  token: AccessToken,
  workspaceId: string,
  automationId: string
) {
  return request<void>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}`,
    { method: "DELETE", token }
  )
}

export function pauseAutomation(
  token: AccessToken,
  workspaceId: string,
  automationId: string
) {
  return request<Automation>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/pause`,
    { method: "POST", token }
  )
}

export function resumeAutomation(
  token: AccessToken,
  workspaceId: string,
  automationId: string
) {
  return request<Automation>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/resume`,
    { method: "POST", token }
  )
}

export function rotateAutomationWebhookSecret(
  token: AccessToken,
  workspaceId: string,
  automationId: string
) {
  return request<AutomationWebhookSecretRotateResponse>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/webhook-secret/rotate`,
    { method: "POST", token }
  )
}

export function executeAutomationNow(
  token: AccessToken,
  workspaceId: string,
  automationId: string,
  requestId?: string
) {
  return request<AutomationExecutionDetail>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/execute`,
    {
      method: "POST",
      token,
      body: JSON.stringify(requestId ? { request_id: requestId } : {}),
    }
  )
}

export function listAutomationExecutions(
  token: AccessToken,
  workspaceId: string,
  automationId: string,
  options: {
    limit?: number
    offset?: number
    filter?: AutomationExecutionFilter
  } = {}
) {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 50),
    offset: String(options.offset ?? 0),
  })
  if (options.filter && options.filter !== "all")
    params.set("filter", options.filter)
  return request<AutomationExecutionPage>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/executions?${params.toString()}`,
    { token }
  )
}

export function getAutomationExecution(
  token: AccessToken,
  workspaceId: string,
  automationId: string,
  executionId: string
) {
  return request<AutomationExecutionDetail>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/executions/${executionId}`,
    { token }
  )
}

export function cancelAutomationExecution(
  token: AccessToken,
  workspaceId: string,
  automationId: string,
  executionId: string
) {
  return request<AutomationExecutionDetail>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/executions/${executionId}/cancel`,
    { method: "POST", token }
  )
}

export function approveAutomationToolCall(
  token: AccessToken,
  workspaceId: string,
  automationId: string,
  executionId: string,
  callId: string,
  approve: boolean
) {
  return request<AutomationExecutionDetail>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/executions/${executionId}/tool-calls/${encodeURIComponent(callId)}/approval`,
    {
      method: "POST",
      token,
      body: JSON.stringify({ approve }),
    }
  )
}

export function submitAutomationWorkflowForm(
  token: AccessToken,
  workspaceId: string,
  automationId: string,
  executionId: string,
  input: WorkflowFormSubmitInput
) {
  return request<AutomationExecutionDetail>(
    `/api/v1/workspaces/${workspaceId}/automations/${automationId}/executions/${executionId}/form`,
    {
      method: "POST",
      token,
      body: JSON.stringify({
        runtime_node_id: input.runtime_node_id,
        form_data: input.data,
      }),
    }
  )
}

export { requestPage }

export function automationWebhookUrl(path: string | null) {
  if (!path) return ""
  if (typeof window === "undefined" || !/^https?:$/.test(window.location.protocol)) return path
  return new URL(path, window.location.origin).href
}
