import { request, type AccessToken } from "@/lib/api-client"

export type WeixinSettings = {
  agents: { id: string; name: string }[]
  agent_id: string | null
  status: "connected" | "disconnected" | "reauthorization_required"
  last_error: "network" | "delivery" | "paused" | null
}

export type WeixinQR = { state: string; content: string }
type PollResult = {
  status: "wait" | "scanned" | "pin" | "expired" | "connected"
}

export function weixinChannel(token: AccessToken, workspaceId: string) {
  const path = `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/integrations/weixin`
  function post<T>(action: string, body: object, signal?: AbortSignal) {
    return request<T>(`${path}/${action}`, {
      method: "POST",
      token,
      signal,
      body: JSON.stringify(body),
    })
  }
  return {
    settings: (signal: AbortSignal) =>
      request<WeixinSettings>(path, { token, signal }),
    start: (agentId: string, signal: AbortSignal) =>
      post<WeixinQR>("qr", { agent_id: agentId }, signal),
    poll: (state: string, signal: AbortSignal, pin?: string) =>
      post<PollResult>("poll", { state, pin }, signal),
    cancel: (state: string) => post<void>("cancel", { state }),
    disconnect: (signal: AbortSignal) =>
      request<void>(path, { token, signal, method: "DELETE" }),
  }
}
