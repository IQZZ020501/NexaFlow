import { request, type AccessToken } from "@/lib/api-client"

export type EmbedSettings = {
  enabled: boolean
  access_mode: "anonymous" | "login"
  allowed_origins: string[]
  show_history: boolean
  allow_uploads: boolean
}

function embedSettingsPath(workspaceId: string, agentId: string) {
  return `/api/v1/workspaces/${workspaceId}/agents/${agentId}/embed-settings`
}

export function getEmbedSettings(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  signal: AbortSignal
) {
  return request<EmbedSettings>(embedSettingsPath(workspaceId, agentId), {
    token,
    signal,
  })
}

export function saveEmbedSettings(
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  settings: EmbedSettings
) {
  return request<EmbedSettings>(embedSettingsPath(workspaceId, agentId), {
    token,
    method: "PUT",
    body: JSON.stringify(settings),
  })
}
