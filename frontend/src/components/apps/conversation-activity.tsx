"use client"

import * as React from "react"
import { BellDotIcon, LoaderCircleIcon } from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import type { AccessToken } from "@/lib/api-client"
import type {
  ConversationFilter,
  ConversationMetadata,
  ConversationPatch,
} from "@/lib/api/public-conversations"
import { isTerminalRunStatus } from "@/lib/run-state"

type Conversation = Partial<ConversationMetadata> & {
  conversation_id: string
  status: string
}

export type HistoryItem<T> = T & { unread?: boolean }
export type UpdateConversation<T> = (
  item: T,
  patch: ConversationPatch
) => Promise<void>

export function attentionLabel(item: Conversation) {
  switch (item.status) {
    case "awaiting_approval":
    case "awaiting_approval_v2":
      return "等待审批"
    case "awaiting_input":
    case "awaiting_input_v2":
      return "inputs" in item ? "等待填写表单" : "等待回答"
  }
}

// The open chat owns the live stream. Its history entry can lag behind an
// approval or form submission, or be missing while its first reply is pending.
export function withActiveConversation<T extends Conversation>(
  items: T[],
  activeId: string | null,
  live: T | undefined
) {
  if (!live || !activeId || activeId !== live.conversation_id) return items
  const existing = items.find((item) => item.conversation_id === activeId)
  if (!existing) return attentionLabel(live) ? [live, ...items] : items
  if (existing.status === live.status) return items
  return items.map((item) =>
    item === existing ? { ...item, status: live.status } : item
  )
}

export function groupConversations<T extends Conversation>(items: T[]) {
  const attention: T[] = []
  const history: T[] = []
  // Sort a copy so unpinning always restores the original history order.
  for (const item of items.toSorted(
    (a, b) => Number(!!b.pinned) - Number(!!a.pinned)
  )) {
    if (attentionLabel(item)) attention.push(item)
    else history.push(item)
  }
  return { attention, history }
}

export function AttentionGroup({
  count,
  children,
}: {
  count: number
  children: React.ReactNode
}) {
  const { t } = useLanguage()
  if (!count) return null
  return (
    <section className="mb-2 space-y-0.5" aria-label={t("需要处理")}>
      <div className="flex items-center gap-2 px-2 py-2 text-xs font-medium text-muted-foreground">
        <BellDotIcon className="size-3.5" />
        <span>{t("需要处理")}</span>
        <span className="tabular-nums">{count}</span>
      </div>
      {children}
    </section>
  )
}

export function activityLabel(status: string) {
  // Agent history can include durable statuses, while live events use display names.
  switch (status) {
    case "queued":
    case "queued_v2":
      return "等待执行"
    case "running":
    case "running_v2":
      return "正在生成回答"
    case "awaiting_child":
    case "awaiting_child_v2":
      return "等待子任务"
  }
}

export function ConversationActivity({ status }: { status: string }) {
  const { t } = useLanguage()
  const key = activityLabel(status)
  if (!key) return null
  const label = t(key)
  return (
    <span role="status" aria-label={label} title={label} className="shrink-0">
      <LoaderCircleIcon
        aria-hidden="true"
        className="size-3.5 animate-spin text-primary motion-reduce:animate-none"
      />
    </span>
  )
}

// Initial history is already read. Only a successful reply observed in the
// background receives a dot, until the user opens that conversation.
function withUnread<T extends Conversation>(
  item: T,
  before?: HistoryItem<T>
): HistoryItem<T> {
  return before &&
    item.status === "succeeded" &&
    (before.unread || activityLabel(before.status))
    ? { ...item, unread: true }
    : item
}

export function useConversationHistory<T extends Conversation>(
  applicationId: string,
  token: AccessToken | null,
  activeId: string | null,
  list: (
    id: string,
    token: AccessToken,
    filter?: ConversationFilter
  ) => Promise<{ items: T[] }>,
  update: (
    id: string,
    conversationId: string,
    token: AccessToken,
    patch: ConversationPatch
  ) => Promise<ConversationMetadata>
) {
  const [conversations, setConversations] = React.useState<HistoryItem<T>[]>([])
  const active = React.useRef(activeId)
  const refreshId = React.useRef(0)
  const revision = React.useRef(0)
  React.useLayoutEffect(() => {
    active.current = activeId
  }, [activeId])

  async function updateConversation(item: T, patch: ConversationPatch) {
    if (!token) return
    const id = item.conversation_id
    const { title, pinned } = await update(applicationId, id, token, patch)
    revision.current++
    setConversations((current) => {
      // A first reply may already be waiting for the user but not listed yet.
      const existing = current.find((row) => row.conversation_id === id)
      if (!existing) return [{ ...item, title, pinned }, ...current]
      return current.map((row) =>
        row === existing ? { ...row, title, pinned } : row
      )
    })
  }

  const refreshConversations = React.useCallback(
    async (signal?: AbortSignal) => {
      if (!token) return []
      const request = ++refreshId.current
      const started = revision.current
      const { items } = await list(applicationId, token)
      if (request === refreshId.current && !signal?.aborted) {
        const keepEdits = started !== revision.current
        const selected = active.current
        setConversations((current) => {
          const previous = new Map(
            current.map((item) => [item.conversation_id, item])
          )
          return items.map((item) => {
            const before = previous.get(item.conversation_id)
            // Don't let an older list response roll back a successful PATCH.
            const next =
              keepEdits && before
                ? { ...item, title: before.title, pinned: before.pinned }
                : item
            return selected === item.conversation_id
              ? next
              : withUnread(next, before)
          })
        })
      }
      return items
    },
    [applicationId, list, token]
  )

  function markRead(id: string) {
    setConversations((current) =>
      current.map((item) =>
        item.conversation_id === id && item.unread
          ? { ...item, unread: false }
          : item
      )
    )
  }

  // A first reply can still be streaming before its row has appeared in history.
  function rememberConversation(item: T) {
    if (item.conversation_id !== activeId) return
    setConversations((current) => {
      const existing = current.find((row) => row.conversation_id === activeId)
      if (!existing)
        return isTerminalRunStatus(item.status) ? current : [item, ...current]
      if (existing.status === item.status) return current
      const next =
        existing.status === "empty"
          ? { ...existing, ...item }
          : { ...existing, status: item.status }
      return current.map((row) => (row === existing ? next : row))
    })
  }

  React.useEffect(() => {
    if (!token) return
    const pending = conversations.filter(
      (item) => item.conversation_id !== activeId && activityLabel(item.status)
    )
    if (!pending.length) return

    // The active chat owns its stream. Only refresh rows that were pending
    // when this request started, leaving the open chat and its URL untouched.
    const ids = pending.map((item) => item.conversation_id)
    const controller = new AbortController()
    let loading = false
    const refresh = async () => {
      if (loading || document.hidden) return
      loading = true
      try {
        const { items } = await list(applicationId, token, {
          ids,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        const latest = new Map(
          items.map((item) => [item.conversation_id, item])
        )
        const changed = new Set(
          pending.filter(
            (item) => latest.get(item.conversation_id)?.status !== item.status
          )
        )
        if (changed.size) {
          setConversations((current) =>
            current.flatMap((item) => {
              if (!changed.has(item)) return item
              const next = latest.get(item.conversation_id)
              return next ? withUnread(next, item) : []
            })
          )
        }
      } catch {
        // A transient history error should not interrupt the open conversation.
      } finally {
        loading = false
      }
    }
    const timer = window.setInterval(refresh, 3000)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [activeId, applicationId, conversations, list, token])

  return {
    conversations,
    setConversations,
    rememberConversation,
    updateConversation,
    refreshConversations,
    markRead,
  }
}
