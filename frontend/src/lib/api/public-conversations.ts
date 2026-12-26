import { request, type AccessToken } from "@/lib/api-client"

export type ConversationMetadata = {
  title: string | null
  pinned: boolean
}

export type ConversationPatch = { title: string } | { pinned: boolean }

export function updateConversation(
  path: string,
  token: AccessToken,
  patch: ConversationPatch
) {
  return request<ConversationMetadata>(path, {
    token,
    method: "PATCH",
    body: JSON.stringify(patch),
  })
}

export type ConversationFilter = {
  ids: string[]
  signal: AbortSignal
}

/** Background refreshes only need the rows still awaiting a reply. */
export async function listConversations<T>(
  path: string,
  token: AccessToken,
  filter?: ConversationFilter
) {
  if (!filter) return request<{ items: T[] }>(path, { token })
  const items: T[] = []
  const { ids, signal } = filter
  for (let start = 0; start < ids.length; start += 100) {
    const query = new URLSearchParams()
    for (const id of ids.slice(start, start + 100))
      query.append("conversation_id", id)
    const batch = await request<{ items: T[] }>(`${path}?${query}`, {
      token,
      signal,
    })
    items.push(...batch.items)
  }
  return { items }
}
