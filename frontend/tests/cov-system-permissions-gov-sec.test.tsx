/* @jsxImportSource react */
/**
 * Targeted DOM coverage for ResourcePermissionsPage, GovernancePanel, and SecurityPanel.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { ResourcePermissionsPage } from "@/components/system/resource-permissions-page"
import { GovernancePanel } from "@/components/system/panels/governance-panel"
import { SecurityPanel } from "@/components/system/panels/security-panel"
import type { MeResponse, User } from "@/lib/api/auth"
import type { Workspace } from "@/lib/api/system"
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
  withFetch,
} from "./helpers/dom"

const replaceCalls: string[] = []
const notifications: Array<[string, string]> = []

const ws1: Workspace = {
  id: "ws-1",
  name: "Workspace One",
  description: "",
  status: "active",
  is_default: false,
}

const adminUser: User = {
  id: "u-admin",
  username: "admin",
  email: "admin@app.local",
  name: "Admin User",
  is_global_admin: true,
  must_change_password: false,
  is_active: true,
  created_at: "2026-08-01T00:00:00Z",
  workspaces: [
    { id: "ws-1", name: "Workspace One", is_default: false, role: "admin" },
  ],
  teams: [],
}

const memberUser: User = {
  id: "u-bob",
  username: "bob",
  email: "bob@app.local",
  name: "Bob Member",
  is_global_admin: false,
  must_change_password: false,
  is_active: true,
  created_at: "2026-08-02T00:00:00Z",
  workspaces: [
    { id: "ws-1", name: "Workspace One", is_default: false, role: "member" },
  ],
  teams: [],
}

const session = makeSession({
  me: {
    user: adminUser,
    memberships: [{ workspace_id: "ws-1", role: "admin" }],
  },
  workspaces: [ws1],
  selectedWorkspaceId: "ws-1",
  notify: (kind: string, message: string) =>
    notifications.push([kind, message]),
})

const sessionState = session as unknown as {
  me: MeResponse | null
  token: string | null
  workspaces: Workspace[]
  selectedWorkspaceId: string | null
  isSessionLoading: boolean
  isSessionRestored: boolean
}

mockUseSession(session)
mockNextNavigation({
  replace: (href: string) => replaceCalls.push(href),
})

beforeEach(() => {
  replaceCalls.length = 0
  notifications.length = 0
  sessionState.me = {
    user: adminUser,
    memberships: [{ workspace_id: "ws-1", role: "admin" }],
  }
  sessionState.workspaces = [ws1]
  sessionState.selectedWorkspaceId = "ws-1"
  sessionState.token = "test-token"
  sessionState.isSessionLoading = false
  sessionState.isSessionRestored = true
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("ResourcePermissionsPage edge coverage", () => {
  test("redirects non-admin member away from permissions page", () => {
    sessionState.me = {
      user: memberUser,
      memberships: [{ workspace_id: "ws-1", role: "member" }],
    }
    withFetch(() => jsonResponse([]))
    const { container } = renderPage(<ResourcePermissionsPage type="apps" />)
    expect(container.firstChild).toBeNull()
    expect(replaceCalls).toEqual(["/app/apps"])
  })

  test("covers tools MCP source permissions: locked owner, stale tool_ids, 409 conflict, 404 stale delete, missing member, and single-tool badge", async () => {
    let sourceGrantMode: "mixed" | "empty" | "missing_member" | "error" = "mixed"
    let updateBehavior: "ok" | "409" | "404" | "missing_member" | "500" = "409"

    const toolsList = [
      {
        id: "t-mcp-1",
        workspace_id: "ws-1",
        display_name: "MCP Tool 1",
        function_name: "mcp_1",
        name: "MCP Tool 1",
        description: "MCP 1",
        kind: "mcp",
        status: "disabled",
        can_manage: true,
        created_by_user_id: "u-other",
        source_id: "src-1",
        source_name: "Single MCP Service",
        source: {
          id: "src-1",
          name: "Single MCP Service",
          kind: "mcp",
        },
      },
      {
        id: "t-mcp-owner",
        workspace_id: "ws-1",
        display_name: "Owned MCP",
        function_name: "mcp_owned",
        name: "Owned MCP",
        description: "",
        kind: "mcp",
        status: "active",
        can_manage: true,
        created_by_user_id: "u-bob",
        source_id: "src-owned",
        source_name: "Owned MCP Service",
        source: {
          id: "src-owned",
          name: "Owned MCP Service",
          kind: "mcp",
        },
      },
      {
        id: "t-custom-stale",
        workspace_id: "ws-1",
        display_name: "Custom Tool",
        function_name: "custom_tool",
        name: "Custom Tool",
        description: "",
        kind: "custom",
        status: "active",
        can_manage: true,
        created_by_user_id: "u-other",
        source_id: "src-custom",
        source_name: "Custom",
        source: {
          id: "src-custom",
          name: "Custom",
          kind: "custom",
        },
      },
    ]

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (method === "GET" && url.includes("/members")) {
        return jsonResponse([{ user: memberUser, role: "member" }])
      }
      if (method === "GET" && url.includes("/tool-sources/src-1/permissions/")) {
        if (sourceGrantMode === "empty") {
          return jsonResponse({ permission: "none", tool_ids: [] })
        }
        if (sourceGrantMode === "missing_member") {
          return jsonResponse({ detail: "Workspace member not found." }, 404)
        }
        if (sourceGrantMode === "error") {
          return jsonResponse({ detail: "load error" }, 500)
        }
        return jsonResponse({ permission: "mixed", tool_ids: ["t-mcp-1"] })
      }
      if (method === "GET" && url.includes("/tools/t-custom-stale/permissions")) {
        // Stale 404 resource gets dropped on load
        return jsonResponse({ detail: "Not found" }, 404)
      }
      if (method === "GET" && url.includes("/tools")) {
        return jsonResponse(toolsList)
      }
      if (method === "PUT" && url.includes("/tool-sources/src-1/permissions/")) {
        if (updateBehavior === "409") {
          return jsonResponse({ detail: "conflict" }, 409)
        }
        if (updateBehavior === "404") {
          return jsonResponse({ detail: "not found" }, 404)
        }
        if (updateBehavior === "missing_member") {
          return jsonResponse({ detail: "Workspace member not found." }, 404)
        }
        if (updateBehavior === "500") {
          return jsonResponse({ detail: "server fail" }, 500)
        }
        return new Response(null, { status: 204 })
      }
      return jsonResponse([])
    })

    renderPage(<ResourcePermissionsPage type="tools" />)

    // Renders single-tool label ("1 个工具"), mixed badge, and drops stale custom tool
    expect(await screen.findByText("Single MCP Service")).toBeTruthy()
    expect(screen.getAllByText("1 个工具").length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText("混合权限")).toBeTruthy()
    expect(screen.queryByText("Custom Tool")).toBeNull()
    expect(
      notifications.some(([, m]) => m.includes("部分资源已不存在"))
    ).toBe(true)

    // 409 conflict on updating MCP source permission
    const mcpGroup = screen.getByRole("radiogroup", {
      name: "Single MCP Service",
    })
    fireEvent.click(within(mcpGroup).getByLabelText("使用"))
    await waitFor(() =>
      expect(
        notifications.some(([, m]) => m.includes("工具列表已变更"))
      ).toBe(true)
    )
    // Wait until the reload triggered by 409 finishes
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("radiogroup", { name: "Single MCP Service" })
        ).getByLabelText<HTMLInputElement>("使用").disabled
      ).toBe(false)
    )

    // 500 error on update
    updateBehavior = "500"
    const errBefore500 = notifications.filter(([k]) => k === "error").length
    fireEvent.click(
      within(
        screen.getByRole("radiogroup", { name: "Single MCP Service" })
      ).getByLabelText("使用")
    )
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBefore500
      )
    )

    // 404 resource deleted on update
    updateBehavior = "404"
    fireEvent.click(
      within(
        screen.getByRole("radiogroup", { name: "Single MCP Service" })
      ).getByLabelText("使用")
    )
    await waitFor(() =>
      expect(
        notifications.some(([, m]) => m.includes("资源已不存在"))
      ).toBe(true)
    )

    // Empty tool_ids drops source on load; missing member on load removes member
    cleanup()
    notifications.length = 0
    sourceGrantMode = "empty"
    renderPage(<ResourcePermissionsPage type="tools" />)
    await waitFor(() =>
      expect(
        notifications.some(([, m]) => m.includes("部分资源已不存在"))
      ).toBe(true)
    )
    expect(screen.queryByText("Single MCP Service")).toBeNull()

    cleanup()
    notifications.length = 0
    sourceGrantMode = "missing_member"
    renderPage(<ResourcePermissionsPage type="tools" />)
    await waitFor(() =>
      expect(notifications.some(([, m]) => m.includes("工作空间成员已移除"))).toBe(
        true
      )
    )

    cleanup()
    sourceGrantMode = "error"
    renderPage(<ResourcePermissionsPage type="tools" />)
    const retryBtn = await screen.findByRole("button", { name: "重试" })
    sourceGrantMode = "mixed"
    fireEvent.click(retryBtn)
    expect(await screen.findByText("Single MCP Service")).toBeTruthy()
  })

  test("covers apps/knowledge stale grants removal and missing member on update", async () => {
    const revokeBehavior: "ok" | "missing_member" = "missing_member"
    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (method === "GET" && url.includes("/members")) {
        return jsonResponse([{ user: memberUser, role: "member" }])
      }
      if (method === "GET" && url.includes("/knowledge-bases")) {
        return jsonResponse([
          {
            id: "kb-1",
            workspace_id: "ws-1",
            name: "KB Active",
            description: "",
            status: "active",
            can_manage: true,
            created_by_user_id: "u-admin",
          },
          {
            id: "kb-stale",
            workspace_id: "ws-1",
            name: "KB Stale",
            description: "",
            status: "active",
            can_manage: true,
            created_by_user_id: "u-admin",
          },
        ])
      }
      if (method === "POST" && url.includes("/resource-permissions/query")) {
        // kb-stale is omitted -> treated as stale and dropped
        return jsonResponse({ "kb-1": "view" })
      }
      if (method === "DELETE" && url.includes("/permissions/")) {
        if (revokeBehavior === "missing_member") {
          return jsonResponse({ detail: "Workspace member not found." }, 404)
        }
        return new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })

    renderPage(<ResourcePermissionsPage type="knowledge" />)
    expect(await screen.findByText("KB Active")).toBeTruthy()
    expect(screen.queryByText("KB Stale")).toBeNull()

    const kbGroup = screen.getByRole("radiogroup", { name: "KB Active" })
    fireEvent.click(within(kbGroup).getByLabelText("不授权"))
    await waitFor(() => expect(screen.queryByText("Bob Member")).toBeNull())
  })
})

describe("GovernancePanel edge coverage", () => {
  test("creates generic invite with token fallback, copies link (success & failure), revokes and deletes with cancel/error/success", async () => {
    const originalClipboard = navigator.clipboard
    let failCopy = false
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          if (failCopy) throw new Error("denied")
        },
      },
      configurable: true,
    })

    let failRevoke = true
    let failDelete = true
    let failCreate = false

    const invitations = [
      {
        id: "inv-1",
        workspace_id: "ws-1",
        kind: "personal",
        username: "invitee1",
        email: "inv1@app.local",
        name: "Invitee One",
        role: "member",
        created_at: "2026-08-01T00:00:00Z",
        expires_at: "2026-09-01T00:00:00Z",
        accepted_at: null,
        revoked_at: null,
      },
    ]

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (method === "GET" && url.includes("/inventory")) {
        return jsonResponse({
          members_total: 2,
          teams_total: 1,
          applications_total: 1,
          knowledge_bases_total: 1,
          tools_total: 1,
          models_total: 1,
          runs_today: 0,
          tokens_this_month: 0,
        })
      }
      if (method === "GET" && url.includes("/governance")) {
        return jsonResponse({
          daily_run_limit: 100,
          monthly_token_limit: 10000,
          alert_threshold_percent: 80,
          retention_days: 30,
        })
      }
      if (method === "GET" && url.includes("/invitations")) {
        return jsonResponse(invitations)
      }
      if (method === "POST" && url.includes("/invitations")) {
        if (failCreate) return jsonResponse({ detail: "create err" }, 400)
        // Return token without invite_url to exercise token fallback URL construction
        return jsonResponse(
          {
            id: "inv-new",
            workspace_id: "ws-1",
            kind: "generic",
            role: "member",
            token: "tok-generic-123",
            created_at: "2026-08-02T00:00:00Z",
            expires_at: "2026-08-09T00:00:00Z",
            accepted_at: null,
            revoked_at: null,
          },
          201
        )
      }
      if (method === "DELETE" && url.endsWith("/permanent")) {
        if (failDelete) return jsonResponse({ detail: "del err" }, 500)
        return new Response(null, { status: 204 })
      }
      if (method === "DELETE" && url.includes("/invitations/")) {
        if (failRevoke) return jsonResponse({ detail: "rev err" }, 500)
        return new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })

    try {
      renderPage(<GovernancePanel />)
      expect(await screen.findByText(/Invitee One/)).toBeTruthy()

      // Edit retention field (line 410)
      const retentionInput = screen.getByLabelText("审计日志 · 保留天数")
      fireEvent.change(retentionInput, { target: { value: "60" } })

      // Change invite role dropdown (line 470)
      fireEvent.pointerDown(screen.getByRole("button", { name: "角色" }))
      fireEvent.click(
        within(await screen.findByRole("menu")).getByText("工作空间管理员")
      )

      // Switch invite kind to generic
      fireEvent.pointerDown(screen.getByRole("button", { name: "邀请方式" }))
      fireEvent.click(
        within(await screen.findByRole("menu")).getByText("通用邀请")
      )

      // Create error
      failCreate = true
      const errBeforeCreate = notifications.filter(([k]) => k === "error").length
      fireEvent.click(screen.getByRole("button", { name: "生成邀请链接" }))
      await waitFor(() =>
        expect(
          notifications.filter(([k]) => k === "error").length
        ).toBeGreaterThan(errBeforeCreate)
      )

      // Create success -> shows copy link button
      failCreate = false
      ;(window as unknown as { happyDOM?: { setURL: (u: string) => void } }).happyDOM?.setURL(
        "https://app.test/system/governance"
      )
      fireEvent.click(screen.getByRole("button", { name: "生成邀请链接" }))
      const copyBtn = await screen.findByRole("button", { name: "复制链接" })
      fireEvent.click(copyBtn)
      await waitFor(() =>
        expect(notifications).toContainEqual(["success", "已复制"])
      )

      // Copy failure
      failCopy = true
      fireEvent.click(copyBtn)
      await waitFor(() =>
        expect(notifications).toContainEqual(["error", "复制失败"])
      )

      // Revoke cancel
      const revokeBtns = screen.getAllByRole("button", { name: "撤销" })
      fireEvent.click(revokeBtns[0]!)
      let dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

      // Revoke error
      const errBeforeRevoke = notifications.filter(([k]) => k === "error").length
      fireEvent.click(revokeBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "撤销" }))
      await waitFor(() =>
        expect(
          notifications.filter(([k]) => k === "error").length
        ).toBeGreaterThan(errBeforeRevoke)
      )

      // Revoke success
      failRevoke = false
      fireEvent.click(revokeBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "撤销" }))
      await waitFor(() =>
        expect(notifications).toContainEqual(["success", "邀请已撤销"])
      )

      // Delete cancel -> error -> success
      const deleteBtns = screen.getAllByRole("button", { name: "删除" })
      fireEvent.click(deleteBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

      const errBeforeDelete = notifications.filter(([k]) => k === "error").length
      fireEvent.click(deleteBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))
      await waitFor(() =>
        expect(
          notifications.filter(([k]) => k === "error").length
        ).toBeGreaterThan(errBeforeDelete)
      )

      failDelete = false
      fireEvent.click(deleteBtns[0]!)
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))
      await waitFor(() =>
        expect(notifications).toContainEqual(["success", "邀请已删除"])
      )
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      })
    }
  })
})

describe("SecurityPanel edge coverage", () => {
  test("covers listUsers error, revoke cancel/error, revokeAll cancel/error, and pageSize change", async () => {
    let failUsers = true
    let failRevoke = true
    let failRevokeAll = true

    const sessions = [
      {
        id: "s-1",
        user_id: "u-admin",
        user_agent: "Chrome/120",
        ip_address: "127.0.0.1",
        is_current: false,
        created_at: "2026-08-01T00:00:00Z",
        last_used_at: "2026-08-01T01:00:00Z",
        expires_at: "2026-09-01T00:00:00Z",
      },
      {
        id: "s-2",
        user_id: "u-admin",
        user_agent: "Firefox/120",
        ip_address: "127.0.0.2",
        is_current: true,
        created_at: "2026-08-02T00:00:00Z",
        last_used_at: "2026-08-02T01:00:00Z",
        expires_at: "2026-09-02T00:00:00Z",
      },
    ]

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (method === "GET" && url.includes("/sessions")) {
        return jsonResponse(sessions)
      }
      if (method === "GET" && url.includes("/admin/users")) {
        if (failUsers) return jsonResponse({ detail: "users fail" }, 500)
        return jsonResponse([adminUser, memberUser])
      }
      if (method === "DELETE" && url.includes("/sessions/")) {
        if (failRevoke) return jsonResponse({ detail: "revoke err" }, 500)
        return new Response(null, { status: 204 })
      }
      if (method === "POST" && url.includes("/revoke-others")) {
        if (failRevokeAll) return jsonResponse({ detail: "revoke all err" }, 500)
        return new Response(null, { status: 204 })
      }
      if (method === "DELETE" && url.endsWith("/sessions")) {
        if (failRevokeAll) return jsonResponse({ detail: "revoke all err" }, 500)
        return new Response(null, { status: 204 })
      }
      return jsonResponse([])
    })

    renderPage(<SecurityPanel />)
    expect(await screen.findByText("Chrome/120")).toBeTruthy()
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    // Revoke single session: cancel, then error
    const revokeBtns = screen.getAllByRole("button", { name: "撤销" })
    fireEvent.click(revokeBtns[0]!)
    let dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    const errBeforeRevoke = notifications.filter(([k]) => k === "error").length
    fireEvent.click(revokeBtns[0]!)
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "撤销" }))
    await waitFor(() =>
      expect(
        notifications.filter(([k]) => k === "error").length
      ).toBeGreaterThan(errBeforeRevoke)
    )

    // Revoke all other sessions: cancel, then error
    const revokeAllBtn = screen.getByRole("button", { name: "撤销其他会话" })
    fireEvent.click(revokeAllBtn)
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    const errBeforeRevokeAll = notifications.filter(([k]) => k === "error").length
    fireEvent.click(revokeAllBtn)
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "撤销" }))
    await waitFor(() =>
      expect(
        notifications.filter(([k]) => k === "error").length
      ).toBeGreaterThan(errBeforeRevokeAll)
    )

    // Page size change (lines 325-326)
    const pageSizeBtn = screen.getByRole("button", { name: "每页 20 条" })
    fireEvent.pointerDown(pageSizeBtn)
    const menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("每页 50 条"))

    // Reload with users working, select same user (no-op line 137) and switch user
    failUsers = false
    failRevoke = false
    failRevokeAll = false
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "选择用户" })).toBeTruthy()
    )
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择用户" }))
    const userMenu = await screen.findByRole("menu")
    fireEvent.click(within(userMenu).getByText("admin"))
  })
})
