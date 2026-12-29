/* @jsxImportSource react */
/**
 * Targeted DOM coverage for SystemShell remaining branches, SystemPageView
 * mobile navigation scroll effect, WorkspacesPanel, AuditPanel, and OperationsPanel.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

import { SystemShell } from "@/components/system/system-shell"
import { WorkspacesPanel } from "@/components/system/panels/workspaces-panel"
import { AuditPanel } from "@/components/system/panels/audit-panel"
import { OperationsPanel } from "@/components/system/panels/operations-panel"
import type { MeResponse, User } from "@/lib/api/auth"
import type { AuditLog, Team, Workspace, WorkspaceMember } from "@/lib/api/system"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  within,
  type FetchHandler,
} from "./helpers/dom"

const pushes: string[] = []
const replacements: string[] = []
const notifications: Array<[string, string]> = []

const session = makeSession({
  notify: (kind: string, message: string) =>
    notifications.push([kind, message]),
})
const sessionState = session as unknown as {
  me: MeResponse | null
  token: string | null
  selectedWorkspaceId: string | null
  workspaces: Workspace[]
  teams: Team[]
  notify: (kind: "success" | "error", message: string) => void
  selectWorkspace: (workspaceId: string) => void
  workspaceUpdated: (workspace: Workspace) => void
  workspaceDeleted: (workspaceId: string) => void
  teamUpdated: (team: Team) => void
  teamDeleted: (teamId: string) => void
  userUpdated: (user: User) => void
}

mockUseSession(session)
mockNextNavigation({
  push: (href: string) => pushes.push(href),
  replace: (href: string) => replacements.push(href),
})

const ws1: Workspace = {
  id: "ws-1",
  name: "Workspace One",
  description: "Main space",
  status: "active",
  is_default: true,
}

const ws2: Workspace = {
  id: "ws-2",
  name: "Workspace Two",
  description: "Second space",
  status: "active",
  is_default: false,
}

const wsArchived: Workspace = {
  id: "ws-arch",
  name: "Archived Space",
  description: "",
  status: "archived",
  is_default: false,
}

const team1: Team = {
  id: "t-1",
  workspace_id: "ws-1",
  name: "Team One",
  description: "First team",
  status: "active",
  is_default: false,
}

const team2: Team = {
  id: "t-2",
  workspace_id: "ws-2",
  name: "WS2 Team",
  description: "",
  status: "active",
  is_default: false,
}

const adminUser: User = {
  id: "u-1",
  username: "admin",
  email: "admin@app.local",
  name: "Global Admin",
  is_global_admin: true,
  must_change_password: false,
  is_active: true,
  created_at: "2026-08-01T00:00:00Z",
  workspaces: [
    { id: "ws-1", name: "Workspace One", is_default: true, role: "admin" },
    { id: "ws-2", name: "Workspace Two", is_default: false, role: "admin" },
  ],
  teams: [],
}

const bobUser: User = {
  id: "u-2",
  username: "bob",
  email: "bob@app.local",
  name: "Bob Member",
  is_global_admin: false,
  must_change_password: false,
  is_active: true,
  created_at: "2026-08-02T00:00:00Z",
  workspaces: [
    { id: "ws-1", name: "Workspace One", is_default: true, role: "member" },
  ],
  teams: [
    {
      id: "t-1",
      workspace_id: "ws-1",
      name: "Team One",
      is_default: false,
      role: "member",
    },
  ],
}

const wsAdminUser: User = {
  id: "u-3",
  username: "wsadmin",
  email: "wsadmin@app.local",
  name: "WS Admin",
  is_global_admin: false,
  must_change_password: false,
  is_active: true,
  created_at: "2026-08-03T00:00:00Z",
  workspaces: [
    { id: "ws-1", name: "Workspace One", is_default: true, role: "admin" },
  ],
  teams: [],
}

const sampleAuditLog: AuditLog = {
  id: "log-1",
  workspace_id: "ws-1",
  actor_user_id: "u-1",
  actor_username: "admin",
  actor_name: "Global Admin",
  action: "user.create",
  resource_type: "user",
  resource_id: "u-2",
  resource_name: "Bob Member",
  details: {},
  created_at: "2026-08-01T00:00:00Z",
}

let handler: FetchHandler = () => jsonResponse([])
const originalMatchMedia = window.matchMedia

function setMobileNavMedia(matches: boolean, reducedMotion = false) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("min-width: 1024px")
      ? !matches
      : query.includes("prefers-reduced-motion")
        ? reducedMotion
        : false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
}

beforeEach(() => {
  setMobileNavMedia(false, false)
  pushes.length = 0
  replacements.length = 0
  notifications.length = 0
  sessionState.me = {
    user: adminUser,
    memberships: [
      { workspace_id: "ws-1", role: "admin" },
      { workspace_id: "ws-2", role: "admin" },
    ],
  }
  sessionState.token = "test-token"
  sessionState.selectedWorkspaceId = "ws-1"
  sessionState.workspaces = [ws1, ws2]
  sessionState.teams = [team1]
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    return Promise.resolve(handler(url, init))
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  resetFetch()
  window.matchMedia = originalMatchMedia
})

describe("SystemShell edit user roles, audit pagination/export/retention, and mobile nav scroll", () => {
  test("global admin edits user across workspaces: loads ws-2 teams (error & success), adds ws-2 role, updates/adds/removes team roles, and handles role update error", async () => {
    let failWs2Teams = true
    let failRoleSave = false
    const apiCalls: string[] = []

    handler = (url, init) => {
      const method = init?.method ?? "GET"
      const pathname = url.split("?")[0]
      apiCalls.push(`${method} ${pathname}`)

      if (method === "GET" && pathname === "/api/v1/admin/users") {
        return jsonResponse([adminUser, bobUser])
      }
      if (method === "GET" && pathname === "/api/v1/workspaces/ws-2/teams") {
        if (failWs2Teams) {
          return jsonResponse({ detail: "teams load err" }, 500)
        }
        return jsonResponse([team2])
      }
      if (method === "PATCH" && pathname === "/api/v1/admin/users/u-2") {
        return jsonResponse(bobUser)
      }
      if (method === "PATCH" && pathname === "/api/v1/workspaces/ws-1/members/u-2") {
        if (failRoleSave) return jsonResponse({ detail: "role fail" }, 500)
        return jsonResponse({ user: bobUser, role: "admin" })
      }
      if (method === "POST" && pathname === "/api/v1/workspaces/ws-2/members") {
        return jsonResponse({ user: bobUser, role: "member" }, 201)
      }
      if (method === "PATCH" && pathname === "/api/v1/workspaces/ws-1/teams/t-1/members/u-2") {
        return jsonResponse({ user: bobUser, role: "admin" })
      }
      if (method === "DELETE" && pathname === "/api/v1/workspaces/ws-1/teams/t-1/members/u-2") {
        return new Response(null, { status: 204 })
      }
      if (method === "POST" && pathname === "/api/v1/workspaces/ws-2/teams/t-2/members") {
        return jsonResponse({ user: bobUser, role: "member" }, 201)
      }
      return jsonResponse([])
    }

    renderPage(<SystemShell activeTab="users" />)
    expect(await screen.findByText("Bob Member")).toBeTruthy()

    // Open edit dialog for Bob
    const bobRow = screen
      .getAllByText("Bob Member")
      .map((el) => el.closest('[role="row"]'))
      .find((el): el is HTMLElement => el !== null)!
    fireEvent.click(within(bobRow).getByRole("button", { name: "编辑用户" }))
    const dialog = await screen.findByRole("dialog")

    // Switch target workspace to Workspace Two -> fails loading teams first
    const errBefore = notifications.filter(([k]) => k === "error").length
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "目标工作空间" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Workspace Two")
    )
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBefore
      )
    )

    // Switch back to Workspace One, then back to Workspace Two (now succeeds)
    failWs2Teams = false
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "目标工作空间" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Workspace One")
    )
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "目标工作空间" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Workspace Two")
    )

    // Add Bob to Workspace Two as member FIRST so WS2 Team selector becomes visible
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "工作空间角色" }))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("普通成员"))
    expect(await within(dialog).findByText("WS2 Team")).toBeTruthy()
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "WS2 Team 角色" }))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("普通成员"))

    // Switch back to Workspace One, promote Bob to workspace admin & remove from Team One
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "目标工作空间" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Workspace One")
    )
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "工作空间角色" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("工作空间管理员")
    )
    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "Team One 角色" }))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("未加入"))

    // First submit with role save failure -> exercises rollback refresh catch path
    failRoleSave = true
    const errBeforeSave = notifications.filter(([k]) => k === "error").length
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBeforeSave
      )
    )

    // Now submit successfully
    failRoleSave = false
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(notifications).toContainEqual(["success", "用户已更新"])
    )
    expect(apiCalls).toContain("POST /api/v1/workspaces/ws-2/members")
    expect(apiCalls).toContain("PATCH /api/v1/workspaces/ws-1/members/u-2")
    expect(apiCalls).toContain("DELETE /api/v1/workspaces/ws-1/teams/t-1/members/u-2")
    expect(apiCalls).toContain("POST /api/v1/workspaces/ws-2/teams/t-2/members")
  })

  test("workspace admin edits member team roles (update + error)", async () => {
    sessionState.me = {
      user: wsAdminUser,
      memberships: [{ workspace_id: "ws-1", role: "admin" }],
    }
    sessionState.workspaces = [ws1]
    let failTeamPatch = true
    const wsMembers: WorkspaceMember[] = [
      { user: wsAdminUser, role: "admin" },
      { user: bobUser, role: "member" },
    ]

    handler = (url, init) => {
      const method = init?.method ?? "GET"
      const pathname = url.split("?")[0]
      if (method === "GET" && pathname === "/api/v1/workspaces/ws-1/members") {
        return jsonResponse(wsMembers)
      }
      if (method === "PATCH" && pathname === "/api/v1/workspaces/ws-1/teams/t-1/members/u-2") {
        if (failTeamPatch) return jsonResponse({ detail: "team patch fail" }, 500)
        return jsonResponse({ user: bobUser, role: "admin" })
      }
      return jsonResponse([])
    }

    renderPage(<SystemShell activeTab="users" />)
    expect(await screen.findByText("Bob Member")).toBeTruthy()

    const bobRow = screen
      .getAllByText("Bob Member")
      .map((el) => el.closest('[role="row"]'))
      .find((el): el is HTMLElement => el !== null)!
    fireEvent.click(within(bobRow).getByRole("button", { name: "编辑用户" }))
    const dialog = await screen.findByRole("dialog")

    fireEvent.pointerDown(within(dialog).getByRole("button", { name: "Team One 角色" }))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("团队管理员"))

    // Error branch
    const errBefore = notifications.filter(([k]) => k === "error").length
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBefore
      )
    )

    // Success branch
    failTeamPatch = false
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(notifications).toContainEqual(["success", "用户已更新"])
    )
  })

  test("audit tab covers pagination, page size change, refresh, export loadAll, and retention error/save", async () => {
    const failRetentionLoad = true
    let failRetentionSave = true
    let loadAllCalled = false
    let pageCalls = 0

    // Stub URL.createObjectURL & click for exportLogs
    const origCreateObjectUrl = URL.createObjectURL
    const origRevokeObjectUrl = URL.revokeObjectURL
    URL.createObjectURL = () => "blob:test"
    URL.revokeObjectURL = () => undefined

    handler = (url, init) => {
      const method = init?.method ?? "GET"
      const pathname = url.split("?")[0]
      if (method === "GET" && pathname.endsWith("/audit-logs/retention")) {
        if (failRetentionLoad) return jsonResponse({ detail: "ret err" }, 500)
        return jsonResponse({ retention_days: 30 })
      }
      if (method === "PUT" && pathname.endsWith("/audit-logs/retention")) {
        if (failRetentionSave) return jsonResponse({ detail: "save ret err" }, 500)
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          retention_days: number | null
        }
        return jsonResponse({ retention_days: body.retention_days })
      }
      if (method === "GET" && pathname.endsWith("/audit-logs")) {
        pageCalls += 1
        if (url.includes("limit=200")) {
          loadAllCalled = true
        }
        return new Response(JSON.stringify([sampleAuditLog]), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Total-Count": "25",
          },
        })
      }
      return jsonResponse([])
    }

    try {
      renderPage(<SystemShell activeTab="audit" />)
      expect(await screen.findByText("Global Admin")).toBeTruthy()
      await waitFor(() =>
        expect(notifications.some(([k]) => k === "error")).toBe(true)
      )

      // Next page & page size change
      const prevCalls = pageCalls
      fireEvent.click(screen.getByRole("button", { name: "下一页" }))
      await waitFor(() => expect(pageCalls).toBeGreaterThan(prevCalls))

      const callsBeforeSize = pageCalls
      fireEvent.pointerDown(screen.getByRole("button", { name: "每页 20 条" }))
      fireEvent.click(within(await screen.findByRole("menu")).getByText("每页 50 条"))
      await waitFor(() => expect(pageCalls).toBeGreaterThan(callsBeforeSize))

      // Refresh button
      const callsBeforeRefresh = pageCalls
      fireEvent.click(screen.getByRole("button", { name: "刷新" }))
      await waitFor(() => expect(pageCalls).toBeGreaterThan(callsBeforeRefresh))

      // Export logs -> triggers loadAll
      fireEvent.click(screen.getByRole("button", { name: "导出" }))
      await waitFor(() => expect(loadAllCalled).toBe(true))

      // Save retention: error then null ("保留所有") then 90 days
      const errBeforeRet = notifications.filter(([k]) => k === "error").length
      fireEvent.pointerDown(screen.getByRole("button", { name: "保留策略" }))
      fireEvent.click(within(await screen.findByRole("menu")).getByText("保留 90 天"))
      await waitFor(() =>
        expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
          errBeforeRet
        )
      )

      failRetentionSave = false
      fireEvent.pointerDown(screen.getByRole("button", { name: "保留策略" }))
      fireEvent.click(within(await screen.findByRole("menu")).getByText("保留 90 天"))
      await waitFor(() =>
        expect(notifications).toContainEqual([
          "success",
          "审计日志保留策略已设为 90 天",
        ])
      )

      fireEvent.pointerDown(screen.getByRole("button", { name: "保留策略" }))
      fireEvent.click(within(await screen.findByRole("menu")).getByText("保留所有"))
      await waitFor(() =>
        expect(notifications).toContainEqual(["success", "审计日志已设为保留所有"])
      )
    } finally {
      URL.createObjectURL = origCreateObjectUrl
      URL.revokeObjectURL = origRevokeObjectUrl
    }
  })

  test("covers workspace & team error branches, confirm cancel branches, and mobile nav scroll effect", async () => {
    setMobileNavMedia(true, false)
    const scrollCalls: Array<ScrollToOptions | undefined> = []
    const origScrollTo = Element.prototype.scrollTo
    Element.prototype.scrollTo = function (options?: ScrollToOptions | number) {
      if (typeof options === "object") scrollCalls.push(options)
    } as typeof Element.prototype.scrollTo

    handler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "GET" && url.endsWith("/admin/users")) {
        return jsonResponse([adminUser, bobUser])
      }
      if (method === "PATCH" || method === "DELETE" || method === "POST") {
        return jsonResponse({ detail: "mutation error" }, 500)
      }
      return jsonResponse([])
    }

    try {
      renderPage(<SystemShell activeTab="workspaces" />)
      await waitFor(() => expect(scrollCalls.length).toBeGreaterThan(0))
      expect(scrollCalls[0]?.behavior).toBe("smooth")

      // Cancel archive workspace & delete workspace
      const archiveBtns = screen.getAllByRole("button", { name: "归档工作空间" })
      fireEvent.click(archiveBtns[0]!)
      let dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

      // Confirm archive workspace -> hits catch reportError
      const errBeforeArchive = notifications.filter(([k]) => k === "error").length
      fireEvent.click(archiveBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "归档" }))
      await waitFor(() =>
        expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
          errBeforeArchive
        )
      )

      // Cancel delete workspace & confirm delete error
      const deleteBtns = screen.getAllByRole("button", { name: "永久删除工作空间" })
      fireEvent.click(deleteBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

      const errBeforeDelete = notifications.filter(([k]) => k === "error").length
      fireEvent.click(deleteBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))
      await waitFor(() =>
        expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
          errBeforeDelete
        )
      )

      // Edit workspace -> submit error
      const editBtns = screen.getAllByRole("button", { name: "编辑工作空间" })
      fireEvent.click(editBtns[0]!)
      dialog = await screen.findByRole("dialog")
      const errBeforeEdit = notifications.filter(([k]) => k === "error").length
      fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
      await waitFor(() =>
        expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
          errBeforeEdit
        )
      )

      // Test prefers-reduced-motion: reduce + permissions tab mobile scroll
      cleanup()
      scrollCalls.length = 0
      setMobileNavMedia(true, true)
      renderPage(<SystemShell activeTab="permissions" />)
      await waitFor(() => expect(scrollCalls.length).toBeGreaterThan(0))
      expect(scrollCalls[0]?.behavior).toBe("instant")

      // The selected permission link should be centered within the scrollable navigation.
      const nav = screen.getByRole("tablist", { name: "系统管理" }).parentElement!
      const tools = within(nav).getByRole("link", { name: "工具" })
      nav.getBoundingClientRect = () => new DOMRect(24, 80, 320, 54)
      tools.getBoundingClientRect = () => new DOMRect(504, 85, 80, 44)
      fireEvent.click(tools)
      await waitFor(() => expect(tools.getAttribute("aria-current")).toBe("page"))
      expect(scrollCalls.at(-1)?.left).toBe(360)
    } finally {
      Element.prototype.scrollTo = origScrollTo
    }
  })

  test("covers team archive/delete/edit cancel & error branches", async () => {
    handler = (_url, init) => {
      const method = init?.method ?? "GET"
      if (method === "PATCH" || method === "DELETE") {
        return jsonResponse({ detail: "team mutation error" }, 500)
      }
      return jsonResponse([])
    }

    renderPage(<SystemShell activeTab="teams" />)
    expect(screen.getByText("Team One")).toBeTruthy()

    // Edit team -> submit error
    fireEvent.click(screen.getByRole("button", { name: "编辑团队" }))
    let dialog = await screen.findByRole("dialog")
    const errBeforeEdit = notifications.filter(([k]) => k === "error").length
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBeforeEdit
      )
    )
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))

    // Archive team: cancel then error
    fireEvent.click(screen.getByRole("button", { name: "归档团队" }))
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    const errBeforeArch = notifications.filter(([k]) => k === "error").length
    fireEvent.click(screen.getByRole("button", { name: "归档团队" }))
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "归档" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBeforeArch
      )
    )

    // Delete team: cancel then error
    fireEvent.click(screen.getByRole("button", { name: "永久删除团队" }))
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    const errBeforeDel = notifications.filter(([k]) => k === "error").length
    fireEvent.click(screen.getByRole("button", { name: "永久删除团队" }))
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBeforeDel
      )
    )
  })
})

describe("WorkspacesPanel, AuditPanel, and OperationsPanel remaining branches", () => {
  test("WorkspacesPanel covers empty list, archived restore, non-member admin, and all action buttons", () => {
    const onSelect = mock<(id: string) => void>()
    const onCreate = mock<() => void>()
    const onMembers = mock<(w: Workspace) => void>()
    const onEdit = mock<(w: Workspace) => void>()
    const onArchive = mock<(w: Workspace) => void>()
    const onDelete = mock<(w: Workspace) => void>()

    const globalAdminNoWs2: MeResponse = {
      user: {
        ...adminUser,
        workspaces: [
          { id: "ws-1", name: "Workspace One", is_default: true, role: "admin" },
        ],
      },
      memberships: [{ workspace_id: "ws-1", role: "admin" }],
    }

    renderPage(
      <WorkspacesPanel
        me={globalAdminNoWs2}
        workspaces={[ws1, ws2, wsArchived]}
        selectedWorkspaceId="ws-1"
        canCreateWorkspace
        onSelectWorkspace={onSelect}
        onOpenCreateWorkspace={onCreate}
        handleOpenWorkspaceMembers={onMembers}
        handleOpenEditWorkspace={onEdit}
        handleArchiveWorkspace={onArchive}
        handleDeleteWorkspace={onDelete}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: "新建工作空间" }))
    expect(onCreate).toHaveBeenCalled()

    // Render with non-global-admin lacking ws-2 membership -> title "仅系统管理，无工作空间权限"
    const nonMemberWs2: MeResponse = {
      user: {
        ...wsAdminUser,
        workspaces: [
          { id: "ws-1", name: "Workspace One", is_default: true, role: "admin" },
        ],
      },
      memberships: [{ workspace_id: "ws-1", role: "admin" }],
    }
    const nonMemView = renderPage(
      <WorkspacesPanel
        me={nonMemberWs2}
        workspaces={[ws1, ws2]}
        selectedWorkspaceId="ws-1"
        canCreateWorkspace={false}
        onSelectWorkspace={onSelect}
        onOpenCreateWorkspace={onCreate}
        handleOpenWorkspaceMembers={onMembers}
        handleOpenEditWorkspace={onEdit}
        handleArchiveWorkspace={onArchive}
        handleDeleteWorkspace={onDelete}
      />
    )
    const ws2Btn = within(nonMemView.container).getByTitle(
      "仅系统管理，无工作空间权限"
    ) as HTMLButtonElement
    expect(ws2Btn.disabled).toBe(true)
    nonMemView.unmount()

    fireEvent.click(screen.getByRole("button", { name: "恢复工作空间" }))
    expect(onArchive).toHaveBeenCalledWith(wsArchived)

    fireEvent.click(screen.getAllByRole("button", { name: "编辑工作空间" })[0]!)
    expect(onEdit).toHaveBeenCalledWith(ws1)

    fireEvent.click(screen.getAllByRole("button", { name: "管理工作空间成员" })[0]!)
    expect(onMembers).toHaveBeenCalledWith(ws1)

    fireEvent.click(screen.getAllByRole("button", { name: "永久删除工作空间" })[0]!)
    expect(onDelete).toHaveBeenCalledWith(ws1)

    cleanup()
    renderPage(
      <WorkspacesPanel
        me={globalAdminNoWs2}
        workspaces={[]}
        selectedWorkspaceId={null}
        canCreateWorkspace={false}
        onSelectWorkspace={onSelect}
        onOpenCreateWorkspace={onCreate}
        handleOpenWorkspaceMembers={onMembers}
        handleOpenEditWorkspace={onEdit}
        handleArchiveWorkspace={onArchive}
        handleDeleteWorkspace={onDelete}
      />
    )
    expect(screen.getByText("暂无工作空间")).toBeTruthy()
  })

  test("AuditPanel covers same-retention no-op, invalid custom days, and export error", async () => {
    const onSaveRetention = mock<(days: number | null) => Promise<void>>(async () => undefined)
    const onValidationErr = mock<(msg: string) => void>()

    renderPage(
      <AuditPanel
        auditLogs={[sampleAuditLog]}
        isAuditLoading={false}
        hasLoadedAuditLogs
        auditSearch=""
        setAuditSearch={() => undefined}
        auditAction=""
        setAuditAction={() => undefined}
        locale="zh-CN"
        onRefresh={() => undefined}
        total={1}
        page={1}
        pageSize={20}
        onPageChange={() => undefined}
        onPageSizeChange={() => undefined}
        loadAll={async () => {
          throw new Error("export boom")
        }}
        retentionDays={30}
        canManageRetention
        onSaveRetention={onSaveRetention}
        onRetentionValidationError={onValidationErr}
      />
    )

    // Select same retention (30) -> no-op (line 142)
    fireEvent.pointerDown(screen.getByRole("button", { name: "保留策略" }))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("保留 30 天"))
    expect(onSaveRetention).not.toHaveBeenCalled()

    // Select custom retention and submit invalid value -> calls onRetentionValidationError (lines 154-155)
    fireEvent.pointerDown(screen.getByRole("button", { name: "保留策略" }))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("自定义天数..."))
    const customInput = await screen.findByLabelText("自定义保留天数")
    fireEvent.change(customInput, { target: { value: "0" } })
    fireEvent.submit(customInput.closest("form")!)
    expect(onValidationErr).toHaveBeenCalledWith(
      "保留天数须为 1 至 3650 之间的整数"
    )

    // Export error
    fireEvent.click(screen.getByRole("button", { name: "导出" }))
    expect(await screen.findByRole("alert")).toBeTruthy()
  })

  test("OperationsPanel covers page size change", async () => {
    handler = (url) => {
      if (url.includes("/system-logs")) {
        return new Response(
          JSON.stringify([
            {
              id: "rl-1",
              workspace_id: "ws-1",
              run_id: "run-1",
              level: "info",
              event: "run.started",
              message: "Started",
              created_at: "2026-08-01T00:00:00Z",
            },
          ]),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "X-Total-Count": "1",
            },
          }
        )
      }
      return jsonResponse({
        status: "ok",
        checked_at: "2026-08-01T00:00:00Z",
        components: {
          postgres: { status: "ok", latency_ms: 2 },
          redis: { status: "ok", latency_ms: 1 },
          qdrant: { status: "ok", latency_ms: 3 },
        },
        services: [],
        runs_24h: 0,
        failed_24h: 0,
        running_now: 0,
        queued_now: 0,
        workers: [],
      })
    }

    renderPage(<OperationsPanel />)
    const pageSizeBtn = await screen.findByRole("button", { name: "每页 20 条" })
    fireEvent.pointerDown(pageSizeBtn)
    fireEvent.click(within(await screen.findByRole("menu")).getByText("每页 50 条"))
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "每页 50 条" })).toBeTruthy()
    )
  })
})
