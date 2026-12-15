import { request, type AccessToken } from "@/lib/api-client"

export type IntegrationProvider =
  | "dida"
  | "feishu"
  | "tencent_meeting"
  | "github"
  | "notion"
export type Integration = {
  provider: IntegrationProvider
  status: "disconnected" | "connected" | "reauthorization_required"
  configured: boolean
  expires_at: string | null
  source_id: string | null
  authorization?: IntegrationAuthorization | null
  authorization_pending?: boolean
}
export type IntegrationAuthorization = {
  authorization_url: string
  user_code?: string | null
  state: string
  mode: "redirect" | "device"
  poll_seconds: number
  phase?: "application" | "login" | null
  expires_in?: number
}

function path(workspaceId: string, suffix = "") {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/integrations${suffix}`
}

export function listIntegrations(token: AccessToken, workspaceId: string) {
  return request<Integration[]>(path(workspaceId), { token })
}

export function authorizeIntegration(
  token: AccessToken,
  workspaceId: string,
  provider: IntegrationProvider
) {
  return request<IntegrationAuthorization>(
    path(workspaceId, `/${provider}/authorize`),
    { token, method: "POST" }
  )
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
  provider: IntegrationProvider,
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
  provider: IntegrationProvider,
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
