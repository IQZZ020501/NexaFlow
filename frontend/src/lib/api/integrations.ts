import {
  ApiError,
  fetchApi,
  request,
  responseError,
  type AccessToken,
} from "@/lib/api-client"
import { consumeSseStream } from "./run-stream"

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

export function listIntegrations(
  token: AccessToken,
  workspaceId: string,
  signal?: AbortSignal
) {
  return request<Integration[]>(path(workspaceId), { token, signal })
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

export type InstallStage =
  | "waiting"
  | "sandbox"
  | "cache"
  | "download"
  | "verify"
  | "save"
  | "authorization"

type InstallEvent =
  | { type: "progress"; stage: InstallStage }
  | { type: "keep-alive" }
  | { type: "complete"; authorization: IntegrationAuthorization }
  | { type: "error"; status: number; detail: string }

export async function authorizeIntegration(
  token: AccessToken,
  workspaceId: string,
  provider: CliIntegrationProvider,
  signal?: AbortSignal,
  onStage?: (stage: InstallStage) => void
) {
  const url = path(workspaceId, `/${provider}/authorize`)
  const options = { token, method: "POST", signal }
  if (!onStage) return request<IntegrationAuthorization>(url, options)
  const response = await fetchApi(url, {
    ...options,
    headers: { Accept: "text/event-stream" },
  })
  if (!response.ok)
    throw responseError(
      response.status,
      await response.json().catch(() => null),
      ""
    )
  const contentType = response.headers.get("content-type")
  if (contentType?.includes("application/json"))
    return (await response.json()) as IntegrationAuthorization
  if (!contentType?.includes("text/event-stream") || !response.body)
    throw new ApiError(502, "Integration response was unavailable.")

  // This POST creates a new login. Never reconnect by replaying it.
  let challenge: IntegrationAuthorization | undefined
  await consumeSseStream<InstallEvent>(
    response,
    (event) => {
      if (event.type === "progress") onStage(event.stage)
      if (event.type === "error") throw responseError(event.status, event, "")
      if (event.type === "complete") challenge = event.authorization
    },
    (event) => event.type === "complete"
  )
  if (!challenge)
    throw new ApiError(502, "Integration response was unavailable.")
  return challenge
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

export function reauthorizeFeishu(
  token: AccessToken,
  workspaceId: string,
  signal?: AbortSignal
) {
  return request<IntegrationAuthorization>(
    path(workspaceId, "/feishu/reauthorize"),
    { token, method: "POST", signal }
  )
}

export function completeIntegrationAuthorization(
  token: AccessToken,
  workspaceId: string,
  provider: CliIntegrationProvider,
  payload: { state: string; code?: string },
  signal?: AbortSignal
) {
  return request<Integration>(path(workspaceId, `/${provider}/callback`), {
    token,
    method: "POST",
    body: JSON.stringify(payload),
    signal,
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
