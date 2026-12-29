/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"

import {
  MessageCenter,
  MessagesPage,
} from "@/components/messages/message-center"
import type { MessageItem } from "@/lib/api/messages"
import {
  cleanup,
  fireEvent,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
  within,
} from "./helpers/dom"

const pushCalls: string[] = []
const markReadCalls: string[] = []
let markAllReadCalls = 0
let refreshCalls = 0
let markReadFails = false
let markAllReadFails = false
let listShouldFail: false | "error" | "string" = false
let listTotal = 1
const listCalls: Array<{ limit?: number; offset?: number }> = []

const session = makeSession()

const baseAnnouncement: MessageItem = {
  id: "ann-1",
  kind: "announcement",
  scope_type: "workspace",
  workspace_id: "ws-1",
  title: "Workspace Update",
  body: "Workspace details body",
  severity: "info",
  pinned: false,
  published_at: "2026-09-07T15:15:00Z",
  expires_at: null,
  is_read: true,
  read_at: "2026-09-07T15:20:00Z",
  created_at: "2026-09-07T15:00:00Z",
}

function makeNotif(
  overrides: Partial<Extract<MessageItem, { kind: "notification" }>> = {}
): MessageItem {
  return {
    id: "notif-1",
    kind: "notification",
    scope_type: "personal",
    workspace_id: "ws-1",
    automation_id: null,
    execution_id: null,
    run_id: "run-1",
    event_type: "succeeded",
    automation_name: null,
    target_app_id: "app-1",
    target_app_type: "agent",
    trigger_source: "schedule",
    metadata: {},
    title: "Raw title",
    body: "Raw body",
    severity: "critical",
    pinned: false,
    published_at: "2026-09-07T16:00:00Z",
    expires_at: null,
    is_read: false,
    read_at: null,
    created_at: "2026-09-07T16:00:00Z",
    ...overrides,
  }
}

let activeMessages: MessageItem[] = [baseAnnouncement]
let overrideUnreadCount: number | null = null
let mcLoading = false
let mcError: Error | null = null
let provideContext = true

const messageCenterState = {
  get messages() {
    return activeMessages
  },
  get unreadCount() {
    return (
      overrideUnreadCount ??
      activeMessages.filter((item) => !item.is_read).length
    )
  },
  refreshVersion: 0,
  get isLoading() {
    return mcLoading
  },
  get error() {
    return mcError
  },
  refresh: async () => {
    refreshCalls += 1
  },
  markRead: async (id: string) => {
    markReadCalls.push(id)
    if (markReadFails) throw new Error("mark read failed")
  },
  markAllRead: async () => {
    markAllReadCalls += 1
    if (markAllReadFails) throw new Error("mark all failed")
  },
}

mockNextNavigation({ push: (href) => pushCalls.push(href) })
mockUseSession(session)
mock.module("@/contexts/message-center-context", () => ({
  useMessageCenter: () => messageCenterState,
  useOptionalMessageCenter: () =>
    provideContext ? messageCenterState : undefined,
}))
mock.module("@/lib/api/messages", () => ({
  listMessages: async (
    _token: string,
    _workspaceId: string | null,
    options: { limit?: number; offset?: number } = {}
  ) => {
    listCalls.push(options)
    if (listShouldFail === "error") throw new Error("Load failed")
    if (listShouldFail === "string") throw "Load string error"
    return { items: activeMessages, total: listTotal }
  },
}))

afterEach(() => {
  cleanup()
  Object.assign(session, makeSession())
  pushCalls.length = 0
  markReadCalls.length = 0
  markAllReadCalls = 0
  refreshCalls = 0
  markReadFails = false
  markAllReadFails = false
  listShouldFail = false
  listTotal = 1
  listCalls.length = 0
  activeMessages = [baseAnnouncement]
  overrideUnreadCount = null
  mcLoading = false
  mcError = null
  provideContext = true
})

describe("MessageCenter dropdown edge states", () => {
  test("reports a dropdown load error without claiming all messages are read", async () => {
    activeMessages = []
    mcError = new Error("offline")
    renderPage(<MessageCenter />)
    fireEvent.pointerDown(screen.getByLabelText("打开消息中心"))
    const menu = within(await screen.findByRole("menu"))
    expect(menu.getByRole("alert").textContent).toContain("消息加载失败")
    expect(menu.queryByText("暂无消息")).toBeNull()
    expect(menu.queryByText("已全部读")).toBeNull()
  })

  test("returns null when MessageCenterProvider is absent", () => {
    provideContext = false
    const { container } = renderPage(<MessageCenter />)
    expect(container.textContent).toBe("")
  })

  test("shows 99+ badge, empty loading/non-loading states, marks all read, and navigates without execution_id", async () => {
    activeMessages = []
    overrideUnreadCount = 120
    mcLoading = true
    renderPage(<MessageCenter />)
    expect(screen.getByText("99+")).toBeTruthy()

    fireEvent.pointerDown(screen.getByLabelText("打开消息中心"))
    let menu = await screen.findByRole("menu")
    expect(within(menu).getByText("正在加载消息")).toBeTruthy()
    markAllReadFails = true
    fireEvent.click(within(menu).getByText("全部标为已读"))
    await waitFor(() => expect(markAllReadCalls).toBe(1))

    // Empty + not loading + 0 unread
    cleanup()
    mcLoading = false
    overrideUnreadCount = 0
    renderPage(<MessageCenter />)
    fireEvent.pointerDown(screen.getByLabelText("打开消息中心"))
    menu = await screen.findByRole("menu")
    expect(within(menu).getByText("暂无消息")).toBeTruthy()
    expect(within(menu).getByText("已全部读")).toBeTruthy()

    // Notification with automation_id but execution_id=null, plus a read announcement
    cleanup()
    activeMessages = [
      baseAnnouncement,
      makeNotif({
        id: "n-no-exec",
        automation_id: "auto-77",
        execution_id: null,
        automation_name: "Watcher",
      }),
    ]
    overrideUnreadCount = 1
    renderPage(<MessageCenter />)
    fireEvent.pointerDown(screen.getByLabelText("打开消息中心"))
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("自动化任务已完成：Watcher"))
    expect(pushCalls).toEqual(["/app/automations/auto-77"])
  })

  test("opens detail dialog for workspace/personal announcements and all notification event types without automation_id", async () => {
    const events: Array<
      Extract<MessageItem, { kind: "notification" }>["event_type"]
    > = ["succeeded", "failed", "cancelled", "awaiting_approval", "awaiting_input"]

    activeMessages = [
      baseAnnouncement,
      ...events.map((eventType, i) =>
        makeNotif({
          id: `n-${eventType}`,
          event_type: eventType,
          severity: i === 0 ? "critical" : i === 1 ? "warning" : "info",
          automation_id: null,
          automation_name: null,
        })
      ),
    ]
    listTotal = activeMessages.length
    renderPage(<MessagesPage />)

    // Click workspace info announcement (already read)
    fireEvent.click(
      await screen.findByRole("button", { name: /Workspace Update/ })
    )
    let dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("工作空间公告")).toBeTruthy()
    expect(within(dialog).getByText("信息")).toBeTruthy()
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Click each notification event type (no automation_id -> opens dialog -> covers messageBody + severity critical/warning/info + personal badge)
    for (const label of [
      /自动化任务已完成：自动化任务/,
      /自动化任务执行失败：自动化任务/,
      /自动化任务已取消：自动化任务/,
      /自动化任务等待审批：自动化任务/,
      /自动化任务等待输入：自动化任务/,
    ]) {
      fireEvent.click(screen.getByRole("button", { name: label }))
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    }
  })
})

describe("MessagesPage full coverage", () => {
  test("handles unauthenticated / mustChangePassword state and empty list", async () => {
    session.mustChangePassword = true
    renderPage(<MessagesPage />)
    expect(await screen.findByText("暂无消息")).toBeTruthy()
    expect(listCalls).toHaveLength(0)
  })

  test("handles listMessages Error and non-Error failures", async () => {
    listShouldFail = "error"
    renderPage(<MessagesPage />)
    expect(await screen.findByText("消息加载失败，请稍后重试。")).toBeTruthy()
    expect(screen.queryByText("暂无消息")).toBeNull()

    cleanup()
    listShouldFail = "string"
    renderPage(<MessagesPage />)
    expect(await screen.findByText("消息加载失败，请稍后重试。")).toBeTruthy()
    expect(screen.queryByText("暂无消息")).toBeNull()
  })

  test("handles refresh, markRead failure reload, markAllRead success/failure reload, notification without execution_id, pageSize change, and page clamping", async () => {
    const unreadAnn: MessageItem = {
      ...baseAnnouncement,
      id: "ann-unread",
      title: "Unread Notice",
      is_read: false,
      read_at: null,
    }
    const notifNoExec = makeNotif({
      id: "notif-no-exec",
      automation_id: "auto-5",
      execution_id: null,
      automation_name: "SyncJob",
    })
    activeMessages = [baseAnnouncement, unreadAnn, notifNoExec]
    listTotal = 45
    overrideUnreadCount = 2

    renderPage(<MessagesPage />)
    await screen.findByRole("button", { name: /Unread Notice/ })

    // Refresh button
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(refreshCalls).toBe(1)

    // Mark read fails -> reloads page
    markReadFails = true
    const beforeCalls = listCalls.length
    fireEvent.click(screen.getByRole("button", { name: /Unread Notice/ }))
    await waitFor(() => expect(listCalls.length).toBeGreaterThan(beforeCalls))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))

    // Click notification without execution_id -> navigates without ?execution=
    markReadFails = false
    fireEvent.click(screen.getByRole("button", { name: /SyncJob/ }))
    expect(pushCalls).toContain("/app/automations/auto-5")

    // Mark all read fails -> reloads page
    markAllReadFails = true
    const beforeAll = listCalls.length
    fireEvent.click(screen.getByRole("button", { name: "全部标为已读" }))
    await waitFor(() => expect(listCalls.length).toBeGreaterThan(beforeAll))

    // Go to page 2, then reduce total to 1 so page clamps back to page 1
    listTotal = 1
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await waitFor(() =>
      expect(listCalls.some((c) => c.offset === 20)).toBe(true)
    )
    await waitFor(() =>
      expect(listCalls.at(-1)?.offset).toBe(0)
    )

    // Change page size
    listTotal = 45
    fireEvent.pointerDown(screen.getByRole("button", { name: "每页 20 条" }))
    const menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByRole("menuitem", { name: "每页 50 条" }))
    await waitFor(() =>
      expect(listCalls.some((c) => c.limit === 50)).toBe(true)
    )
  })
})
