"use client"

import * as React from "react"

import {
  getUnreadMessageCount,
  listMessages,
  markAllMessagesRead,
  markMessageRead,
  observeMessageStream,
  type MessageItem,
} from "@/lib/api/messages"
import { ApiError } from "@/lib/api-client"
import { useSession } from "@/contexts/session-context"
import { useLanguage } from "@/contexts/language-provider"
import { getErrorMessage } from "@/lib/errors"

type MessageCenterContextValue = {
  messages: MessageItem[]
  unreadCount: number
  refreshVersion: number
  isLoading: boolean
  error: ApiError | Error | null
  refresh: () => Promise<void>
  markRead: (messageId: string) => Promise<void>
  markAllRead: () => Promise<void>
}

const MessageCenterContext = React.createContext<
  MessageCenterContextValue | undefined
>(undefined)

export function MessageCenterProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const {
    getToken,
    isAuthenticated,
    selectedWorkspaceId,
    mustChangePassword,
    isSessionLoading,
    notify,
  } = useSession()
  const token = isAuthenticated ? getToken : null
  const { t } = useLanguage()
  const [messages, setMessages] = React.useState<MessageItem[]>([])
  const [unreadCount, setUnreadCount] = React.useState(0)
  const [nextExpirationAt, setNextExpirationAt] = React.useState<string | null>(
    null
  )
  const [refreshVersion, setRefreshVersion] = React.useState(0)
  const [isLoading, setIsLoading] = React.useState(false)
  const [error, setError] = React.useState<ApiError | Error | null>(null)
  const requestId = React.useRef(0)

  const loadMessages = React.useCallback(async (signalUpdate: boolean) => {
    if (!token || mustChangePassword) {
      requestId.current += 1
      setMessages([])
      setUnreadCount(0)
      setNextExpirationAt(null)
      setError(null)
      setIsLoading(false)
      return
    }
    const currentRequestId = requestId.current + 1
    requestId.current = currentRequestId
    setIsLoading(true)
    try {
      const [messagePage, unread] = await Promise.all([
        listMessages(token, selectedWorkspaceId),
        getUnreadMessageCount(token, selectedWorkspaceId),
      ])
      if (currentRequestId === requestId.current) {
        setMessages(messagePage.items)
        setUnreadCount(unread.count)
        setNextExpirationAt(unread.next_expiration_at)
        if (signalUpdate) setRefreshVersion((version) => version + 1)
        setError(null)
      }
    } catch (nextError) {
      if (currentRequestId === requestId.current) {
        setError(
          nextError instanceof Error ? nextError : new Error(String(nextError))
        )
      }
    } finally {
      if (currentRequestId === requestId.current) setIsLoading(false)
    }
  }, [mustChangePassword, selectedWorkspaceId, token])

  const refresh = React.useCallback(() => loadMessages(true), [loadMessages])

  React.useEffect(() => {
    if (isSessionLoading) return
    const timer = window.setTimeout(() => {
      // Each page already fetches its own initial data on a session change.
      void loadMessages(false)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [isSessionLoading, loadMessages])

  React.useEffect(() => {
    if (!nextExpirationAt) return
    const expirationTime = Date.parse(nextExpirationAt)
    if (!Number.isFinite(expirationTime)) return
    const delay = Math.min(
      Math.max(expirationTime - Date.now() + 250, 0),
      2_147_000_000
    )
    const timer = window.setTimeout(() => {
      void refresh()
    }, delay)
    return () => window.clearTimeout(timer)
  }, [nextExpirationAt, refresh])

  const isStreamConnectedRef = React.useRef(false)
  const messagesRef = React.useRef(messages)
  React.useEffect(() => {
    messagesRef.current = messages
  }, [messages])

  React.useEffect(() => {
    if (!token || mustChangePassword || isSessionLoading) {
      isStreamConnectedRef.current = false
      return
    }
    const controller = new AbortController()
    void observeMessageStream(
      token,
      selectedWorkspaceId,
      controller.signal,
      () => {
        void refresh()
      },
      (connected) => {
        isStreamConnectedRef.current = connected
      }
    ).catch((streamError: unknown) => {
      isStreamConnectedRef.current = false
      if (!controller.signal.aborted) {
        setError(
          streamError instanceof Error
            ? streamError
            : new Error(String(streamError))
        )
      }
    })
    return () => {
      isStreamConnectedRef.current = false
      controller.abort()
    }
  }, [isSessionLoading, mustChangePassword, refresh, selectedWorkspaceId, token])

  React.useEffect(() => {
    if (!isAuthenticated || mustChangePassword || isSessionLoading) return
    const revalidate = () => {
      if (
        !isStreamConnectedRef.current &&
        document.visibilityState === "visible"
      ) {
        void refresh()
      }
    }
    const timer = window.setInterval(revalidate, 60_000)
    document.addEventListener("visibilitychange", revalidate)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", revalidate)
    }
  }, [isAuthenticated, isSessionLoading, mustChangePassword, refresh])

  const markRead = React.useCallback(
    async (messageId: string) => {
      if (!token) return
      const current = messagesRef.current.find(
        (message) => message.id === messageId
      )
      if (current?.is_read) return
      if (current) {
        setMessages((items) =>
          items.map((message) =>
            message.id === messageId
              ? { ...message, is_read: true, read_at: new Date().toISOString() }
              : message
          )
        )
        setUnreadCount((count) => Math.max(0, count - 1))
      }
      try {
        await markMessageRead(token, messageId, selectedWorkspaceId)
        if (!current) await refresh()
      } catch (nextError) {
        void refresh()
        notify("error", getErrorMessage(nextError, t))
        throw nextError
      }
    },
    [notify, refresh, selectedWorkspaceId, t, token]
  )

  const markAllRead = React.useCallback(async () => {
    if (!token || unreadCount === 0) return
    setMessages((items) =>
      items.map((message) =>
        message.is_read
          ? message
          : { ...message, is_read: true, read_at: new Date().toISOString() }
      )
    )
    setUnreadCount(0)
    try {
      await markAllMessagesRead(token, selectedWorkspaceId)
      notify("success", t("全部消息已标为已读"))
    } catch (nextError) {
      void refresh()
      notify("error", getErrorMessage(nextError, t))
      throw nextError
    }
  }, [notify, refresh, selectedWorkspaceId, t, token, unreadCount])

  const value = React.useMemo(
    () => ({
      messages,
      unreadCount,
      refreshVersion,
      isLoading,
      error,
      refresh,
      markRead,
      markAllRead,
    }),
    [
      error,
      isLoading,
      markAllRead,
      markRead,
      messages,
      refresh,
      refreshVersion,
      unreadCount,
    ]
  )

  return (
    <MessageCenterContext.Provider value={value}>
      {children}
    </MessageCenterContext.Provider>
  )
}

export function useMessageCenter() {
  const context = useOptionalMessageCenter()
  if (!context) {
    throw new Error(
      "useMessageCenter must be used within MessageCenterProvider"
    )
  }
  return context
}

export function useOptionalMessageCenter() {
  return React.useContext(MessageCenterContext)
}
