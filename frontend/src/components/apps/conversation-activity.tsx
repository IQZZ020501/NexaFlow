"use client"

import * as React from "react"
import { LoaderCircleIcon } from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import type { AccessToken } from "@/lib/api-client"
import type { ConversationFilter } from "@/lib/api/public-conversations"
import { isTerminalRunStatus } from "@/lib/run-state"

type Conversation = { conversation_id: string; status: string }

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

export function useConversationHistory<T extends Conversation>(
  applicationId: string,
  token: AccessToken | null,
  activeId: string | null,
  list: (
    id: string,
    token: AccessToken,
    filter: ConversationFilter
  ) => Promise<{ items: T[] }>
) {
  const [conversations, setConversations] = React.useState<T[]>([])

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
          ? item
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
            current.flatMap((item) =>
              changed.has(item)
                ? (latest.get(item.conversation_id) ?? [])
                : item
            )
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

  return { conversations, setConversations, rememberConversation }
}
