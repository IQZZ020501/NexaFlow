/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"
import { act } from "@testing-library/react"

import { LanguageProvider } from "@/contexts/language-provider"
import {
  MessageCenterProvider,
  useMessageCenter,
} from "@/contexts/message-center-context"
import type { MessageItem } from "@/lib/api/messages"
import {
  cleanup,
  fireEvent,
  makeSession,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
} from "./helpers/dom"

const notifications: Array<[string, string]> = []
const defaultNotify = (kind: string, msg: string) => {
  notifications.push([kind, msg])
}
const session = makeSession({ notify: defaultNotify })

const msg1: MessageItem = {
  id: "m-1",
  kind: "announcement",
  scope_type: "global",
  workspace_id: null,
  title: "Msg 1",
  body: "Body 1",
  severity: "info",
  pinned: false,
  published_at: "2026-09-01T00:00:00Z",
  expires_at: null,
  is_read: false,
  read_at: null,
  created_at: "2026-09-01T00:00:00Z",
}

const msg2: MessageItem = {
  ...msg1,
  id: "m-2",
  title: "Msg 2",
  is_read: true,
  read_at: "2026-09-01T01:00:00Z",
}

let listItems: MessageItem[] = [msg1, msg2]
let unreadTotal = 1
let listFails: false | "error" | "string" = false
let streamRejects: false | "error" | "string" = false
let listRequests = 0
let markReadCalls: string[] = []
let lastStreamCallbacks: {
  onUpdate?: () => void
  onConnectionChange?: (connected: boolean) => void
  signal?: AbortSignal
} = {}

mockUseSession(session)
mock.module("@/lib/api/messages", () => ({
  listMessages: async () => {
    listRequests += 1
    if (listFails === "error") throw new Error("list failed")
    if (listFails === "string") throw "list string failure"
    return { items: listItems, total: listItems.length }
  },
  getUnreadMessageCount: async () => ({
    count: unreadTotal,
    next_expiration_at: null,
  }),
  markMessageRead: async (_token: string, messageId: string) => {
    markReadCalls.push(messageId)
  },
  markAllMessagesRead: async () => undefined,
  observeMessageStream: async (
    _token: string,
    _workspaceId: string | null,
    signal: AbortSignal,
    onUpdate?: () => void,
    onConnectionChange?: (connected: boolean) => void
  ) => {
    lastStreamCallbacks = { onUpdate, onConnectionChange, signal }
    if (streamRejects === "error") throw new Error("stream broken")
    if (streamRejects === "string") throw "stream string broken"
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true })
    })
  },
}))

function Consumer() {
  const { messages, unreadCount, error, markRead, markAllRead, refreshVersion } =
    useMessageCenter()
  return (
    <div>
      <span data-testid="count">{unreadCount}</span>
      <span data-testid="ver">{refreshVersion}</span>
      <span data-testid="err">{error ? error.message : "none"}</span>
      <span data-testid="read-state">
        {messages.map((m) => `${m.id}:${m.is_read}`).join(",")}
      </span>
      <button onClick={() => void markRead("m-1")}>read-m1</button>
      <button onClick={() => void markRead("m-2")}>read-m2</button>
      <button onClick={() => void markRead("m-unknown")}>read-unknown</button>
      <button onClick={() => void markAllRead()}>read-all</button>
    </div>
  )
}

afterEach(() => {
  cleanup()
  Object.assign(session, makeSession({ notify: defaultNotify }))
  notifications.length = 0
  listItems = [msg1, msg2]
  unreadTotal = 1
  listFails = false
  streamRejects = false
  listRequests = 0
  markReadCalls = []
  lastStreamCallbacks = {}
})

describe("MessageCenterContext edge coverage", () => {
  test("throws when useMessageCenter is called outside provider", () => {
    function Outside() {
      useMessageCenter()
      return null
    }
    expect(() => renderPage(<Outside />)).toThrow(
      "useMessageCenter must be used within MessageCenterProvider"
    )
  })

  test("resets state when unauthenticated or mustChangePassword is true", async () => {
    session.token = ""
    renderPage(
      <MessageCenterProvider>
        <Consumer />
      </MessageCenterProvider>
    )
    await waitFor(() =>
      expect(screen.getByTestId("count").textContent).toBe("0")
    )
    expect(listRequests).toBe(0)
    // markRead when !token returns early
    fireEvent.click(screen.getByText("read-m1"))
    expect(markReadCalls).toEqual([])
  })

  test("captures loadMessages Error and non-Error failures", async () => {
    listFails = "error"
    renderPage(
      <MessageCenterProvider>
        <Consumer />
      </MessageCenterProvider>
    )
    await waitFor(() =>
      expect(screen.getByTestId("err").textContent).toBe("list failed")
    )

    cleanup()
    listFails = "string"
    renderPage(
      <MessageCenterProvider>
        <Consumer />
      </MessageCenterProvider>
    )
    await waitFor(() =>
      expect(screen.getByTestId("err").textContent).toBe("list string failure")
    )
  })

  test("handles stream onUpdate, onConnectionChange, visibilitychange revalidation, and stream errors", async () => {
    renderPage(
      <MessageCenterProvider>
        <Consumer />
      </MessageCenterProvider>
    )
    await waitFor(() => expect(listRequests).toBe(1))
    expect(lastStreamCallbacks.onUpdate).toBeTruthy()
    expect(lastStreamCallbacks.onConnectionChange).toBeTruthy()

    // Stream notifies update -> refreshes
    await act(async () => {
      lastStreamCallbacks.onConnectionChange?.(true)
      lastStreamCallbacks.onUpdate?.()
    })
    await waitFor(() => expect(listRequests).toBe(2))

    // Visibility change while connected does NOT refresh
    document.dispatchEvent(new Event("visibilitychange"))
    await new Promise((r) => setTimeout(r, 20))
    expect(listRequests).toBe(2)

    // Disconnect stream -> visibilitychange triggers refresh
    await act(async () => {
      lastStreamCallbacks.onConnectionChange?.(false)
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value: "visible",
      })
      document.dispatchEvent(new Event("visibilitychange"))
    })
    await waitFor(() => expect(listRequests).toBe(3))

    // Stream rejects with Error
    cleanup()
    streamRejects = "error"
    renderPage(
      <MessageCenterProvider>
        <Consumer />
      </MessageCenterProvider>
    )
    await waitFor(() =>
      expect(screen.getByTestId("err").textContent).toBe("stream broken")
    )

    // Stream rejects with non-Error string
    cleanup()
    streamRejects = "string"
    renderPage(
      <MessageCenterProvider>
        <Consumer />
      </MessageCenterProvider>
    )
    await waitFor(() =>
      expect(screen.getByTestId("err").textContent).toBe("stream string broken")
    )
  })

  test("handles markRead for unread, already-read, and unknown messages, plus markAllRead with mixed read states", async () => {
    const view = renderPage(
      <MessageCenterProvider>
        <Consumer />
      </MessageCenterProvider>
    )
    await waitFor(() =>
      expect(screen.getByTestId("read-state").textContent).toBe(
        "m-1:false,m-2:true"
      )
    )

    // Already-read message returns early without API call
    fireEvent.click(screen.getByText("read-m2"))
    expect(markReadCalls).toEqual([])

    // Unread message in list updates optimistically
    fireEvent.click(screen.getByText("read-m1"))
    await waitFor(() =>
      expect(screen.getByTestId("read-state").textContent).toBe(
        "m-1:true,m-2:true"
      )
    )
    expect(screen.getByTestId("count").textContent).toBe("0")
    expect(markReadCalls).toEqual(["m-1"])

    // Message not in current list triggers refresh after markMessageRead
    const before = listRequests
    fireEvent.click(screen.getByText("read-unknown"))
    await waitFor(() => expect(listRequests).toBeGreaterThan(before))

    // Reload fresh unread state then markAllRead with mixed read/unread items
    listItems = [msg1, msg2]
    unreadTotal = 1
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <MessageCenterProvider>
          <Consumer />
        </MessageCenterProvider>
      </LanguageProvider>
    )
    await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"))
    fireEvent.click(screen.getByText("read-all"))
    await waitFor(() =>
      expect(screen.getByTestId("read-state").textContent).toBe(
        "m-1:true,m-2:true"
      )
    )
    expect(screen.getByTestId("count").textContent).toBe("0")
  })
})
