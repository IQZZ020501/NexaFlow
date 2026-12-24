import { request, type AccessToken } from "@/lib/api-client"

export type MemoryCategory =
  | "preference"
  | "background"
  | "goal"
  | "project"
  | "progress"
  | "experience"
  | "episode"
export type MemoryDraft = {
  category: MemoryCategory
  key: string
  content: string
  project_id: string
  expires_at: string | null
}
export type UserMemory = MemoryDraft & {
  id: string
  agent_id: string
  agent_name: string
  access_source: "" | "console" | "public"
  origin: "manual" | "explicit" | "automatic"
  source_run_id: string | null
  source_quote: string
  source_conversation_id: string | null
  source_agent_id: string | null
  updated_at: string
}
export type MemoryProfile = {
  enabled: boolean
  automatic: boolean
  items: UserMemory[]
  interests: Interest[]
}
export type InterestDraft = {
  topic: string
  keywords: string[]
}
export type InterestDecision = "confirmed" | "dismissed"
export type Interest = InterestDraft & {
  id: string
  status: "pending" | InterestDecision
  source_run_id: string | null
  source_quote: string
  conversation_count: number
  updated_at: string
}
export type InterestSuggestion = Pick<
  Interest,
  "id" | "topic" | "conversation_count" | "updated_at"
>
export type MemoryProject = {
  id: string
  name: string
  archived: boolean
  agent_id: string
}

function path(workspaceId: string, suffix = "") {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/memories${suffix}`
}

export function getMemoryProfile(
  workspaceId: string,
  token: AccessToken,
  signal?: AbortSignal
) {
  return request<MemoryProfile>(path(workspaceId), { token, signal })
}

export function listMemoryProjects(
  workspaceId: string,
  token: AccessToken,
  signal?: AbortSignal
) {
  return request<{ items: MemoryProject[] }>(path(workspaceId, "/projects"), {
    token,
    signal,
  })
}

export function updateMemoryPreferences(
  workspaceId: string,
  token: AccessToken,
  preferences: Pick<MemoryProfile, "enabled" | "automatic">
) {
  return request<MemoryProfile>(path(workspaceId, "/preferences"), {
    method: "PUT",
    token,
    body: JSON.stringify(preferences),
  })
}

export function saveUserMemory(
  workspaceId: string,
  token: AccessToken,
  value: MemoryDraft,
  memoryId?: string
) {
  return request<MemoryProfile>(
    path(workspaceId, memoryId ? `/${encodeURIComponent(memoryId)}` : ""),
    {
      method: memoryId ? "PUT" : "POST",
      token,
      body: JSON.stringify(value),
    }
  )
}

export function deleteUserMemory(
  workspaceId: string,
  token: AccessToken,
  memoryId?: string
) {
  return request<void>(
    path(workspaceId, memoryId ? `/${encodeURIComponent(memoryId)}` : ""),
    { method: "DELETE", token }
  )
}

export function getInterestSuggestions(
  workspaceId: string,
  token: AccessToken,
  runId: string,
  signal: AbortSignal
) {
  return request<{ items: InterestSuggestion[]; processing: boolean }>(
    path(
      workspaceId,
      `/interests/suggestions?run_id=${encodeURIComponent(runId)}`
    ),
    { token, signal }
  )
}

export function createInterest(
  workspaceId: string,
  token: AccessToken,
  value: InterestDraft
) {
  return request<MemoryProfile>(path(workspaceId, "/interests"), {
    method: "POST",
    token,
    body: JSON.stringify(value),
  })
}

export function updateInterest(
  workspaceId: string,
  token: AccessToken,
  id: string,
  value:
    InterestDraft | { status: InterestDecision; expected_updated_at?: string }
) {
  return request<MemoryProfile>(
    path(workspaceId, `/interests/${encodeURIComponent(id)}`),
    { method: "PUT", token, body: JSON.stringify(value) }
  )
}

export function deleteInterest(
  workspaceId: string,
  token: AccessToken,
  id: string
) {
  return request<void>(
    path(workspaceId, `/interests/${encodeURIComponent(id)}`),
    {
      method: "DELETE",
      token,
    }
  )
}
