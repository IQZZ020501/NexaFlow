import { agentUploadForm } from "@/lib/agent-upload"
import { request } from "@/lib/api-client"
import type { AppType } from "@/lib/api/agents"
import type { EmbedSettings } from "@/lib/api/embed-settings"
import type {
  ExternalAgentRun,
  PublicAgentProfile,
} from "@/lib/api/public-agents"
import type { ExternalWorkflowRun } from "@/lib/api/public-workflows"

export type EmbedPolicy = Omit<EmbedSettings, "enabled">
export type EmbedSession = {
  token: string
  profile: PublicAgentProfile
  app_type: AppType
}
export type EmbedRun = ExternalAgentRun | ExternalWorkflowRun

function basePath(applicationId: string) {
  return `/api/v1/embed/${encodeURIComponent(applicationId)}`
}

export function getEmbedPolicy(
  applicationId: string,
  origin: string,
  signal: AbortSignal
) {
  return request<EmbedPolicy>(
    `${basePath(applicationId)}/policy?origin=${encodeURIComponent(origin)}`,
    { credentials: "omit", signal, cache: "no-store" }
  )
}

export async function startAnonymousEmbedSession(
  applicationId: string,
  origin: string,
  signal: AbortSignal
) {
  const key = `nexaflow.embed:${applicationId}:${origin}`
  let previousToken
  try {
    previousToken = sessionStorage.getItem(key) ?? undefined
  } catch {
    // Cross-site frames can have storage disabled.
  }
  const session = await request<EmbedSession>(
    `${basePath(applicationId)}/session`,
    {
      method: "POST",
      body: JSON.stringify({ origin, previous_token: previousToken }),
      credentials: "omit",
      signal,
    }
  )
  signal.throwIfAborted()
  try {
    sessionStorage.setItem(key, session.token)
  } catch {
    // The issued token still works until this frame is unloaded.
  }
  return session
}

/** Keep the frame's requests pinned to its own application and embedding token. */
export function embedClient(applicationId: string, token: string) {
  const path = basePath(applicationId)
  function call<T>(suffix: string, signal: AbortSignal, body?: BodyInit) {
    return request<T>(path + suffix, {
      token,
      signal,
      method: body === undefined ? "GET" : "POST",
      body,
      credentials: "omit",
      cache: "no-store",
    })
  }

  return {
    async list(signal: AbortSignal, conversationId?: string) {
      const query = conversationId
        ? `?conversation_id=${encodeURIComponent(conversationId)}`
        : ""
      return (await call<{ items: EmbedRun[] }>(`/runs${query}`, signal)).items
    },
    get(runId: string, signal: AbortSignal) {
      return call<EmbedRun>(`/runs/${runId}`, signal)
    },
    async send(
      question: string,
      conversationId: string | null,
      files: File[],
      signal: AbortSignal
    ) {
      const uploads = files.length
        ? await call<{ items: { id: string }[] }>(
            "/uploads",
            signal,
            agentUploadForm(files)
          )
        : null
      signal.throwIfAborted()
      return call<EmbedRun>(
        "/runs",
        signal,
        JSON.stringify({
          question,
          conversation_id: conversationId,
          file_ids: uploads?.items.map((item) => item.id) ?? [],
        })
      )
    },
    cancel(runId: string, signal: AbortSignal) {
      return call<EmbedRun>(`/runs/${runId}/cancel`, signal, "{}")
    },
    submitForm(
      runId: string,
      nodeId: string,
      data: Record<string, unknown>,
      signal: AbortSignal
    ) {
      return call<EmbedRun>(
        `/runs/${runId}/form`,
        signal,
        JSON.stringify({ runtime_node_id: nodeId, form_data: data })
      )
    },
  }
}
