/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"
import { act } from "@testing-library/react"

import { AnnouncementAdminPage } from "@/components/messages/announcement-admin-page"
import type {
  Announcement,
  AnnouncementPayload,
  AnnouncementUpdatePayload,
} from "@/lib/api/announcements"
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

const replaceCalls: string[] = []
const notifications: Array<[string, string]> = []
const defaultNotify = (kind: string, message: string) => {
  notifications.push([kind, message])
}

const ws1 = {
  id: "ws-1",
  name: "Alpha WS",
  description: "",
  status: "active",
  is_default: false,
}
const ws2 = {
  id: "ws-2",
  name: "Beta WS",
  description: "",
  status: "active",
  is_default: false,
}

const session = makeSession({
  notify: defaultNotify,
  workspaces: [ws1, ws2],
  workspaceOptions: [ws1, ws2],
})

const draftAnnouncement: Announcement = {
  id: "ann-draft",
  scope_type: "global",
  workspace_id: null,
  title: "Draft Notice",
  body: "Draft body text",
  severity: "info",
  pinned: false,
  status: "draft",
  published_at: null,
  expires_at: null,
  created_by_user_id: "u-1",
  updated_by_user_id: "u-1",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
}

const publishedAnnouncement: Announcement = {
  ...draftAnnouncement,
  id: "ann-pub",
  title: "Published Notice",
  severity: "warning",
  pinned: true,
  status: "published",
  published_at: "2026-09-02T00:00:00Z",
}

const archivedAnnouncement: Announcement = {
  ...draftAnnouncement,
  id: "ann-arch",
  title: "Archived Notice",
  severity: "critical",
  status: "archived",
}

let listItems: Announcement[] = [
  draftAnnouncement,
  publishedAnnouncement,
  archivedAnnouncement,
]
let listTotal = 3
let listShouldFail = false
let createShouldFail = false
let publishShouldFail = false
let archiveShouldFail = false
let deleteShouldFail = false
const listCalls: Array<{
  scope: string
  workspaceId: string | null
  limit?: number
  offset?: number
}> = []
const createdPayloads: AnnouncementPayload[] = []
const updatedPayloads: AnnouncementUpdatePayload[] = []
const publishedIds: string[] = []
const archivedIds: string[] = []
const deletedIds: string[] = []

mockNextNavigation({
  replace: (href) => replaceCalls.push(href),
})
mockUseSession(session)
mock.module("@/lib/api/announcements", () => ({
  listAnnouncements: async (
    _token: string,
    scope: string,
    workspaceId: string | null,
    options: { limit?: number; offset?: number } = {}
  ) => {
    listCalls.push({ scope, workspaceId, ...options })
    if (listShouldFail) throw new Error("List announcements failed")
    return { items: listItems, total: listTotal }
  },
  createAnnouncement: async (
    _token: string,
    _scope: string,
    _workspaceId: string | null,
    payload: AnnouncementPayload
  ) => {
    if (createShouldFail) throw new Error("Create failed")
    createdPayloads.push(payload)
    return draftAnnouncement
  },
  updateAnnouncement: async (
    _token: string,
    _scope: string,
    _workspaceId: string | null,
    _id: string,
    payload: AnnouncementUpdatePayload
  ) => {
    if (createShouldFail) throw new Error("Update failed")
    updatedPayloads.push(payload)
    return draftAnnouncement
  },
  publishAnnouncement: async (
    _token: string,
    _scope: string,
    _workspaceId: string | null,
    id: string
  ) => {
    if (publishShouldFail) throw new Error("Publish failed")
    publishedIds.push(id)
    return publishedAnnouncement
  },
  archiveAnnouncement: async (
    _token: string,
    _scope: string,
    _workspaceId: string | null,
    id: string
  ) => {
    if (archiveShouldFail) throw new Error("Archive failed")
    archivedIds.push(id)
    return archivedAnnouncement
  },
  deleteAnnouncement: async (
    _token: string,
    _scope: string,
    _workspaceId: string | null,
    id: string
  ) => {
    if (deleteShouldFail) throw new Error("Delete failed")
    deletedIds.push(id)
    listItems = listItems.filter((item) => item.id !== id)
    listTotal = listItems.length
  },
}))

function resetSession(overrides: Record<string, unknown> = {}) {
  const fresh = makeSession({
    notify: defaultNotify,
    workspaces: [ws1, ws2],
    workspaceOptions: [ws1, ws2],
    ...overrides,
  })
  if (!overrides.me) {
    fresh.me.user.workspaces = [
      { id: "ws-1", name: "Alpha WS", is_default: false, role: "admin" },
      { id: "ws-2", name: "Beta WS", is_default: false, role: "admin" },
    ]
  }
  Object.assign(session, fresh)
}

afterEach(() => {
  cleanup()
  resetSession()
  replaceCalls.length = 0
  notifications.length = 0
  listItems = [draftAnnouncement, publishedAnnouncement, archivedAnnouncement]
  listTotal = 3
  listShouldFail = false
  createShouldFail = false
  publishShouldFail = false
  archiveShouldFail = false
  deleteShouldFail = false
  listCalls.length = 0
  createdPayloads.length = 0
  updatedPayloads.length = 0
  publishedIds.length = 0
  archivedIds.length = 0
  deletedIds.length = 0
})

describe("AnnouncementAdminPage comprehensive coverage", () => {
  test("redirects non-admin users to /app/apps and renders nothing", async () => {
    const nonAdmin = makeSession({ notify: defaultNotify })
    nonAdmin.me.user.is_global_admin = false
    nonAdmin.me.user.workspaces = [
      { id: "ws-1", name: "Alpha WS", is_default: false, role: "member" },
    ]
    Object.assign(session, nonAdmin)

    const { container } = renderPage(<AnnouncementAdminPage />)
    expect(container.textContent).toBe("")
    await waitFor(() => expect(replaceCalls).toEqual(["/app/apps"]))

    // Global-only admin (not a workspace admin) only sees global scope
    cleanup()
    const globalOnly = makeSession({ notify: defaultNotify })
    globalOnly.me.user.is_global_admin = true
    globalOnly.me.user.workspaces = [
      { id: "ws-1", name: "Alpha WS", is_default: false, role: "member" },
    ]
    Object.assign(session, globalOnly)
    renderPage(<AnnouncementAdminPage />)
    expect(await screen.findByText("Draft Notice")).toBeTruthy()
  })

  test("handles workspace-only admin scope and switches workspaces", async () => {
    const wsAdmin = makeSession({
      notify: defaultNotify,
      workspaces: [ws1, ws2],
      workspaceOptions: [ws1, ws2],
    })
    wsAdmin.me.user.is_global_admin = false
    wsAdmin.me.user.workspaces = [
      { id: "ws-1", name: "Alpha WS", is_default: false, role: "admin" },
      { id: "ws-2", name: "Beta WS", is_default: false, role: "admin" },
    ]
    Object.assign(session, wsAdmin)

    renderPage(<AnnouncementAdminPage />)
    await screen.findByText("Draft Notice")
    expect(listCalls[0]).toMatchObject({ scope: "workspace", workspaceId: "ws-1" })
    expect(screen.queryByRole("button", { name: "切换公告范围" })).toBeNull()

    fireEvent.pointerDown(screen.getByRole("button", { name: "工作空间" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "Beta WS" }))
    await waitFor(() =>
      expect(listCalls.some((c) => c.workspaceId === "ws-2")).toBe(true)
    )
  })

  test("handles global admin scope switching, workspace with no manageable workspaces, and load errors", async () => {
    resetSession()
    listShouldFail = true
    renderPage(<AnnouncementAdminPage />)
    expect(await screen.findByText(/无法加载公告/)).toBeTruthy()

    listShouldFail = false
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await screen.findByText("Draft Notice")

    // Switch scope to workspace
    fireEvent.pointerDown(screen.getByRole("button", { name: "切换公告范围" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "工作空间公告" }))
    await waitFor(() =>
      expect(listCalls.some((c) => c.scope === "workspace")).toBe(true)
    )

    // Switch back to global
    fireEvent.pointerDown(screen.getByRole("button", { name: "切换公告范围" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "全局公告" }))
    await waitFor(() =>
      expect(listCalls.at(-1)?.scope).toBe("global")
    )
  })

  test("handles workspace admin with empty workspaceOptions (no effectiveWorkspaceId)", async () => {
    const wsAdminEmpty = makeSession({
      notify: defaultNotify,
      workspaces: [],
      workspaceOptions: [],
      selectedWorkspaceId: null,
    })
    wsAdminEmpty.me.user.is_global_admin = false
    wsAdminEmpty.me.user.workspaces = [
      { id: "ws-missing", name: "Missing", is_default: false, role: "admin" },
    ]
    Object.assign(session, wsAdminEmpty)

    renderPage(<AnnouncementAdminPage />)
    expect(await screen.findByText("暂无公告")).toBeTruthy()
    expect(listCalls).toHaveLength(0)

    // Attempting to save notifies workspace selection error
    fireEvent.change(screen.getByLabelText("公告标题"), {
      target: { value: "Title" },
    })
    fireEvent.change(screen.getByLabelText("公告正文"), {
      target: { value: "Body" },
    })
    fireEvent.click(screen.getByRole("button", { name: "创建草稿" }))
    await waitFor(() =>
      expect(notifications).toContainEqual(["error", "请先选择工作空间"])
    )
  })

  test("guards repeated submissions while a draft is being saved", async () => {
    renderPage(<AnnouncementAdminPage />)
    await screen.findByText("Draft Notice")
    fireEvent.change(screen.getByLabelText("公告标题"), { target: { value: "Test" } })
    fireEvent.change(screen.getByLabelText("公告正文"), { target: { value: "Body" } })
    const save = screen.getByRole("button", { name: "创建草稿" })
    const form = save.closest("form")!
    fireEvent.submit(form)
    expect(save.getAttribute("aria-busy")).toBe("true")
    fireEvent.submit(form)
    await waitFor(() => expect(save.getAttribute("aria-busy")).toBe("false"))
    expect(createdPayloads).toHaveLength(1)
  })

  test("covers form add/edit/cancel, severity & pinned toggles, save error, publish/archive success & error, delete cancel/error, and detail dialogs", async () => {
    resetSession()
    renderPage(<AnnouncementAdminPage />)
    await screen.findByText("Draft Notice")

    // View draft, published, archived detail dialogs to cover statusVariant & statusLabel & severityLabel
    for (const title of ["Draft Notice", "Published Notice", "Archived Notice"]) {
      fireEvent.click(screen.getByRole("button", { name: title }))
      const dialog = await screen.findByRole("dialog")
      expect(within(dialog).getByRole("heading").textContent).toBe(title)
      if (title === "Draft Notice") {
        fireEvent.keyDown(dialog, { key: "Escape" })
      } else {
        fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))
      }
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    }

    // Start editing -> click cancel to reset form
    const editButtons = screen.getAllByRole("button", { name: "编辑" })
    fireEvent.click(editButtons[0]!)
    expect(screen.getByRole("button", { name: "取消" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.queryByRole("button", { name: "取消" })).toBeNull()

    // Click "添加公告" button
    fireEvent.click(screen.getByRole("button", { name: "添加公告" }))

    // Change severity to critical and check pinned
    fireEvent.pointerDown(screen.getByRole("button", { name: "公告级别" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "严重" }))
    fireEvent.click(screen.getByLabelText("是否置顶"))
    fireEvent.change(screen.getByLabelText("公告标题"), {
      target: { value: "Urgent Notice" },
    })
    fireEvent.change(screen.getByLabelText("公告正文"), {
      target: { value: "Urgent body" },
    })

    // Save fails -> notifies error
    createShouldFail = true
    fireEvent.click(screen.getByRole("button", { name: "创建草稿" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    // Save succeeds
    createShouldFail = false
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "创建草稿" }))
    await waitFor(() => expect(createdPayloads).toHaveLength(1))
    expect(createdPayloads[0]).toMatchObject({
      title: "Urgent Notice",
      severity: "critical",
      pinned: true,
    })

    // Publish draft: error then success
    publishShouldFail = true
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "发布" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )
    publishShouldFail = false
    fireEvent.click(screen.getByRole("button", { name: "发布" }))
    await waitFor(() => expect(publishedIds).toEqual(["ann-draft"]))

    // Archive published: error then success
    archiveShouldFail = true
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "归档" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )
    archiveShouldFail = false
    fireEvent.click(screen.getByRole("button", { name: "归档" }))
    await waitFor(() => expect(archivedIds).toEqual(["ann-pub"]))

    // Delete archived: cancel first, then error
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "删除公告：Archived Notice" })
      )
      await new Promise((r) => window.setTimeout(r, 0))
    })
    let confirm = await screen.findByRole("dialog")
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }))
    expect(deletedIds).toEqual([])

    deleteShouldFail = true
    notifications.length = 0
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "删除公告：Archived Notice" })
      )
      await new Promise((r) => window.setTimeout(r, 0))
    })
    confirm = await screen.findByRole("dialog")
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    // Change page size
    fireEvent.pointerDown(screen.getByRole("button", { name: "每页 20 条" }))
    const menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByRole("menuitem", { name: "每页 50 条" }))
    await waitFor(() =>
      expect(listCalls.some((c) => c.limit === 50)).toBe(true)
    )
  })
})
