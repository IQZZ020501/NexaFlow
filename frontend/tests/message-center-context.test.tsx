/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"

import { LanguageProvider } from "@/contexts/language-provider"
import {
  MessageCenterProvider,
  useMessageCenter,
} from "@/contexts/message-center-context"
import {
  cleanup,
  fireEvent,
  makeSession,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
} from "./helpers/dom"

let listRequests = 0
let unreadRequests = 0
let expiresSoon = true
let readFails = false
const notifications: Array<[string, string]> = []
const streamCalls: Array<{ workspaceId: string | null; aborted: boolean }> = []
const defaultNotify = (kind: string, message: string) => {
  notifications.push([kind, message])
}
const session = makeSession({ notify: defaultNotify })

mockUseSession(session)
mock.module("@/lib/api/messages", () => ({
  listMessages: async () => {
    listRequests += 1
    return { items: [], total: 0 }
  },
  getUnreadMessageCount: async () => {
    unreadRequests += 1
    if (!expiresSoon) return { count: 1, next_expiration_at: null }
    if (unreadRequests === 1) {
      return {
        count: 1,
        next_expiration_at: new Date(Date.now() + 10).toISOString(),
      }
    }
    return { count: 0, next_expiration_at: null }
  },
  markAllMessagesRead: async () => {
    if (readFails) throw new Error("read update failed")
  },
  markMessageRead: async () => {
    if (readFails) throw new Error("read update failed")
  },
  observeMessageStream: async (
    _token: string,
    workspaceId: string | null,
    signal: AbortSignal
  ) => {
    const entry = { workspaceId, aborted: false }
    streamCalls.push(entry)
    await new Promise<void>((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          entry.aborted = true
          resolve()
        },
        { once: true }
      )
    })
  },
}))

function UnreadCount() {
  const { unreadCount, markRead, markAllRead, refreshVersion, refresh } = useMessageCenter()
  return (
    <>
      <span>{unreadCount}</span>
      <button onClick={() => void refresh()}>refresh-{refreshVersion}</button>
      <button onClick={() => void markAllRead().catch(() => undefined)}>
        read-all
      </button>
      <button onClick={() => void markRead("message-1").catch(() => undefined)}>
        read-one
      </button>
    </>
  )
}

afterEach(() => {
  cleanup()
  Object.assign(session, makeSession({ notify: defaultNotify }))
  listRequests = 0
  unreadRequests = 0
  expiresSoon = true
  readFails = false
  notifications.length = 0
  streamCalls.length = 0
})

describe("MessageCenterProvider", () => {
  test("waits for initial session loading before connecting message stream", async () => {
    expiresSoon = false
    session.isSessionLoading = true
    session.selectedWorkspaceId = null as unknown as string

    const view = renderPage(
      <MessageCenterProvider>
        <UnreadCount />
      </MessageCenterProvider>
    )

    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(streamCalls).toEqual([])
    expect(listRequests).toBe(0)
    expect(unreadRequests).toBe(0)

    session.isSessionLoading = false
    session.selectedWorkspaceId = "ws-1"
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <MessageCenterProvider>
          <UnreadCount />
        </MessageCenterProvider>
      </LanguageProvider>
    )

    await waitFor(() => expect(streamCalls).toHaveLength(1))
    expect(streamCalls).toEqual([{ workspaceId: "ws-1", aborted: false }])
    expect(listRequests).toBe(1)
    expect(unreadRequests).toBe(1)
  })
  test("only signals dependent pages after the initial message load", async () => {
    expiresSoon = false
    renderPage(<MessageCenterProvider><UnreadCount /></MessageCenterProvider>)
    await screen.findByText("1")
    fireEvent.click(screen.getByText("refresh-0"))
    await screen.findByText("refresh-1")
    expect(listRequests).toBe(2)
  })

  test("refreshes when the next visible announcement expires", async () => {
    renderPage(
      <MessageCenterProvider>
        <UnreadCount />
      </MessageCenterProvider>
    )

    await screen.findByText("1")
    await waitFor(() => expect(unreadRequests).toBeGreaterThanOrEqual(2), {
      timeout: 1500,
    })
    expect(screen.getByText("0")).toBeTruthy()
    expect(notifications).toEqual([])
  })

  test.each([false, true])(
    "reports bulk read outcome when failure is %s",
    async (fails) => {
      expiresSoon = false
      readFails = fails
      renderPage(
        <MessageCenterProvider>
          <UnreadCount />
        </MessageCenterProvider>
      )
      await screen.findByText("1")
      fireEvent.click(screen.getByText("read-all"))
      await waitFor(() =>
        expect(notifications).toEqual([
          fails
            ? ["error", "请求失败"]
            : ["success", "全部消息已标为已读"],
        ])
      )
      if (!fails) {
        fireEvent.click(screen.getByText("read-all"))
        expect(notifications).toHaveLength(1)
      }
    }
  )

  test("reports failed read updates when opening a message", async () => {
    expiresSoon = false
    readFails = true
    renderPage(
      <MessageCenterProvider>
        <UnreadCount />
      </MessageCenterProvider>
    )
    await screen.findByText("1")
    fireEvent.click(screen.getByText("read-one"))
    await waitFor(() =>
      expect(notifications).toEqual([["error", "请求失败"]])
    )
  })

  test("does not reconnect message stream or refetch on silent token rotation", async () => {
    expiresSoon = false
    let token = "test-token"
    session.getToken = () => token
    const view = renderPage(
      <MessageCenterProvider>
        <UnreadCount />
      </MessageCenterProvider>
    )
    await waitFor(() => expect(streamCalls).toHaveLength(1))
    expect(listRequests).toBe(1)
    expect(unreadRequests).toBe(1)

    token = "refreshed-token-2"
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <MessageCenterProvider>
          <UnreadCount />
        </MessageCenterProvider>
      </LanguageProvider>
    )

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(streamCalls).toEqual([{ workspaceId: "ws-1", aborted: false }])
    expect(listRequests).toBe(1)
    expect(unreadRequests).toBe(1)
  })
})
