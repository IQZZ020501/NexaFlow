import { ApiError, fetchApi, request, requestPage, type AccessToken } from "@/lib/api-client"

export type MessageSeverity = "info" | "warning" | "critical"
export type NotificationEventType =
  "succeeded" | "failed" | "cancelled" | "awaiting_approval" | "awaiting_input"

export type AnnouncementMessageItem = {
  id: string
  kind: "announcement"
  scope_type: "global" | "workspace"
  workspace_id: string | null
  title: string
  body: string
  severity: MessageSeverity
  pinned: boolean
  published_at: string
  expires_at: string | null
  is_read: boolean
  read_at: string | null
  created_at: string
}

export type TaskNotificationMessageItem = {
  id: string
  kind: "notification"
  scope_type: "personal"
  workspace_id: string
  event_type: NotificationEventType
  title: string
  body: string
  severity: MessageSeverity
  pinned: boolean
  automation_id: string | null
  automation_name: string | null
  execution_id: string | null
  run_id: string | null
  target_app_id: string | null
  target_app_type: "agent" | "workflow" | null
  trigger_source: "schedule" | "webhook" | "manual" | null
  metadata: Record<string, unknown>
  published_at: string
  expires_at: string | null
  is_read: boolean
  read_at: string | null
  created_at: string
}

export type MessageItem = AnnouncementMessageItem | TaskNotificationMessageItem

export type MessageStreamEvent =
  | {
      type:
        | "announcement.published"
        | "announcement.updated"
        | "announcement.archived"
      message_id: string
      scope_type: "global" | "workspace"
      workspace_id: string | null
    }
  | {
      type: "notification"
      id: string
      workspace_id: string
      event_type: NotificationEventType
      automation_id: string | null
      execution_id: string | null
      run_id: string | null
      title: string
    }

export type MessageUnreadSummary = {
  count: number
  next_expiration_at: string | null
}

function workspaceQuery(workspaceId: string | null) {
  return workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ""
}

export function listMessages(
  token: AccessToken,
  workspaceId: string | null,
  options: { limit?: number; offset?: number } = {}
) {
  const query = new URLSearchParams({
    limit: String(options.limit ?? 50),
    offset: String(options.offset ?? 0),
  })
  if (workspaceId) query.set("workspace_id", workspaceId)
  return requestPage<MessageItem>(`/api/v1/messages?${query.toString()}`, {
    token,
  })
}

export function getUnreadMessageCount(
  token: AccessToken,
  workspaceId: string | null
) {
  return request<MessageUnreadSummary>(
    `/api/v1/messages/unread-count${workspaceQuery(workspaceId)}`,
    { token }
  )
}

export function markMessageRead(
  token: AccessToken,
  messageId: string,
  workspaceId: string | null
) {
  return request<void>(
    `/api/v1/messages/${messageId}/read${workspaceQuery(workspaceId)}`,
    { method: "POST", token }
  )
}

export function markAllMessagesRead(token: AccessToken, workspaceId: string | null) {
  return request<void>(
    `/api/v1/messages/read-all${workspaceQuery(workspaceId)}`,
    {
      method: "POST",
      token,
    }
  )
}

function streamQuery(
  workspaceId: string | null,
  globalAfter: string | null,
  workspaceAfter: string | null,
  notificationAfter: string | null
) {
  const query = new URLSearchParams()
  if (workspaceId) query.set("workspace_id", workspaceId)
  if (globalAfter) query.set("global_after", globalAfter)
  if (workspaceAfter) query.set("workspace_after", workspaceAfter)
  if (notificationAfter) query.set("notification_after", notificationAfter)
  return query.toString() ? `?${query.toString()}` : ""
}

function waitForReconnect(delayMs: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
      return
    }
    const onAbort = () => {
      window.clearTimeout(timer)
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"))
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    }, delayMs)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

async function consumeMessageStream(
  response: Response,
  signal: AbortSignal,
  onEvent: (event: MessageStreamEvent) => void,
  cursors: {
    globalAfter: string | null
    workspaceAfter: string | null
    notificationAfter: string | null
  }
) {
  if (!response.body) {
    throw new Error("Message stream did not return a response body.")
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let eventName = ""
  let eventId = ""
  let dataLines: string[] = []
  let unavailable = false

  const dispatch = () => {
    if (!dataLines.length) return
    const raw = dataLines.join("\n")
    dataLines = []
    if (eventName === "unavailable") {
      unavailable = true
      eventName = ""
      eventId = ""
      return
    }
    let event: MessageStreamEvent
    try {
      event = JSON.parse(raw) as MessageStreamEvent
    } catch {
      eventName = ""
      eventId = ""
      return
    }
    if (eventId.startsWith("global:")) {
      cursors.globalAfter = eventId.slice("global:".length)
    } else if (eventId.startsWith("workspace:")) {
      cursors.workspaceAfter = eventId.slice("workspace:".length)
    } else if (eventId.startsWith("user:")) {
      cursors.notificationAfter = eventId.slice("user:".length)
    }
    onEvent(event)
    eventName = ""
    eventId = ""
  }

  const consumeLine = (rawLine: string) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (!line) {
      dispatch()
      return
    }
    if (line.startsWith("event:")) eventName = line.slice(6).trim()
    else if (line.startsWith("id:")) eventId = line.slice(3).trim()
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart())
  }

  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      lines.forEach(consumeLine)
      if (done) break
    }
    if (buffer) consumeLine(buffer)
    dispatch()
    return unavailable
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function observeMessageStream(
  token: AccessToken,
  workspaceId: string | null,
  signal: AbortSignal,
  onEvent: (event: MessageStreamEvent) => void,
  onConnectionChange?: (connected: boolean) => void
) {
  const cursors = {
    globalAfter: null as string | null,
    workspaceAfter: null as string | null,
    notificationAfter: null as string | null,
  }
  let reconnectDelay = 500

  while (!signal.aborted) {
    try {
      const response = await fetchApi(
        `/api/v1/messages/stream${streamQuery(
          workspaceId,
          cursors.globalAfter,
          cursors.workspaceAfter,
          cursors.notificationAfter
        )}`,
        {
          headers: { Accept: "text/event-stream" },
          token,
          signal,
        }
      )
      if (!response.ok) {
        onConnectionChange?.(false)
        const message = `Message stream failed with status ${response.status}.`
        const error = new ApiError(response.status, message)
        if (response.status < 500 && response.status !== 429) throw error
        await waitForReconnect(reconnectDelay, signal)
        reconnectDelay = Math.min(reconnectDelay * 2, 5000)
        continue
      }

      onConnectionChange?.(true)
      const unavailable = await consumeMessageStream(
        response,
        signal,
        onEvent,
        cursors
      )
      onConnectionChange?.(false)
      reconnectDelay = unavailable ? 5000 : 500
    } catch (error) {
      onConnectionChange?.(false)
      if (signal.aborted) return
      if (error instanceof Error && "status" in error) {
        const status = Number((error as { status?: unknown }).status)
        if (status < 500 && status !== 429) throw error
      }
    }
    await waitForReconnect(reconnectDelay, signal)
    reconnectDelay = Math.min(reconnectDelay * 2, 5000)
  }
}
