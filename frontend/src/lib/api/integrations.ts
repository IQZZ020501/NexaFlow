import { request, type AccessToken } from "@/lib/api-client"

export type CliIntegrationProvider =
  | "dida"
  | "feishu"
  | "tencent_meeting"
  | "github"
  | "notion"
export type IntegrationProvider = CliIntegrationProvider | "mailbox"
export type IntegrationCapability = {
  provider: IntegrationProvider
  operations: { name: string; description: string; write: boolean }[]
}
export type Integration = {
  provider: IntegrationProvider
  status: "disconnected" | "connected" | "reauthorization_required"
  configured: boolean
  generation?: number | null
  expires_at: string | null
  source_id: string | null
  mailbox_email?: string | null
  authorization?: IntegrationAuthorization | null
  authorization_pending?: boolean
}
export type IntegrationAuthorization = {
  authorization_url: string
  user_code?: string | null
  state: string
  mode: "redirect" | "device"
  poll_seconds: number
  phase?: "application" | "login" | "chat" | null
  expires_in?: number
}

function path(workspaceId: string, suffix = "") {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/integrations${suffix}`
}

export function listIntegrations(token: AccessToken, workspaceId: string) {
  return request<Integration[]>(path(workspaceId), { token })
}

export function listIntegrationCatalog(token: AccessToken, workspaceId: string) {
  return request<IntegrationCapability[]>(path(workspaceId, "/catalog"), { token })
}

export function connectMailbox(
  token: AccessToken,
  workspaceId: string,
  payload: {
    email: string
    password: string
    imap_host: string
    smtp_host: string
    smtp_port: 465 | 587
  },
  signal: AbortSignal
) {
  return request<Integration>(path(workspaceId, "/mailbox/connect"), {
    token,
    method: "POST",
    body: JSON.stringify(payload),
    signal,
  })
}

export function authorizeIntegration(
  token: AccessToken,
  workspaceId: string,
  provider: CliIntegrationProvider
) {
  return request<IntegrationAuthorization>(
    path(workspaceId, `/${provider}/authorize`),
    { token, method: "POST" }
  )
}

export type FeishuChatOptions = { agent_id: string; allow_groups: boolean }
export type FeishuChatSettings = {
  agents: { id: string; name: string }[]
  agent_id: string | null
  allow_groups: boolean
  online: boolean
}

export function getFeishuChat(
  token: AccessToken,
  workspaceId: string,
  signal: AbortSignal
) {
  return request<FeishuChatSettings>(path(workspaceId, "/feishu/chat"), {
    token,
    signal,
  })
}

export function authorizeFeishuChat(
  token: AccessToken,
  workspaceId: string,
  options: FeishuChatOptions
) {
  return request<IntegrationAuthorization>(
    path(workspaceId, "/feishu/chat/authorize"),
    { token, method: "POST", body: JSON.stringify(options) }
  )
}

export function disableFeishuChat(token: AccessToken, workspaceId: string) {
  return request<void>(path(workspaceId, "/feishu/chat"), {
    token,
    method: "DELETE",
  })
}

export function reauthorizeFeishu(token: AccessToken, workspaceId: string) {
  return request<IntegrationAuthorization>(
    path(workspaceId, "/feishu/reauthorize"),
    { token, method: "POST" }
  )
}

export function completeIntegrationAuthorization(
  token: AccessToken,
  workspaceId: string,
  provider: CliIntegrationProvider,
  payload: { state: string; code?: string }
) {
  return request<Integration>(path(workspaceId, `/${provider}/callback`), {
    token,
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export function cancelIntegrationAuthorization(
  token: AccessToken,
  workspaceId: string,
  provider: CliIntegrationProvider,
  state: string
) {
  return request<void>(path(workspaceId, `/${provider}/cancel`), {
    token,
    method: "POST",
    body: JSON.stringify({ state }),
  })
}

export function uninstallIntegration(
  token: AccessToken,
  workspaceId: string,
  provider: IntegrationProvider
) {
  return request<Integration>(path(workspaceId, `/${provider}`), {
    token,
    method: "DELETE",
  })
}

export function syncIntegrationTools(
  token: AccessToken,
  workspaceId: string,
  provider: IntegrationProvider
) {
  return request<Integration>(path(workspaceId, `/${provider}/sync`), {
    token,
    method: "POST",
  })
}
