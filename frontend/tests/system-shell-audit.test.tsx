/* @jsxImportSource react */
/**
 * DOM-level coverage for the SystemShell audit tab: error paths, action
 * filtering, search debounce, refresh, load-more and workspace-scoped logs.
 *
 * Session is mocked (mutated per test); all backend traffic goes through
 * globalThis.fetch stubbed by a per-test route handler.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { SystemShell } from "@/components/system/system-shell"
import type { MeResponse } from "@/lib/api/auth"
import type { AuditLog, Team, Workspace } from "@/lib/api/system"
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

const session = makeSession()
mockUseSession(session)
mockNextNavigation()

const sessionState = session as unknown as {
  me: MeResponse | null
  token: string | null
  selectedWorkspaceId: string | null
  workspaces: Workspace[]
  teams: Team[]
  notify: (kind: "success" | "error", message: string) => void
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ws1: Workspace = {
  id: "ws-1",
  name: "Test Workspace",
  description: "",
  status: "active",
  is_default: true,
}
const ws2: Workspace = {
  id: "ws-2",
  name: "Second Space",
  description: "second",
  status: "active",
  is_default: false,
}

const adminUser = {
  id: "u-1",
  username: "admin",
  email: "admin@app.local",
  name: "NexaFlow Admin",
  is_global_admin: true,
  must_change_password: false,
  is_active: true,
  created_at: "2026-08-01T00:00:00Z",
  workspaces: [{ id: "ws-1", name: "Test Workspace", is_default: true, role: "admin" }],
  teams: [],
}
const alice = {
  id: "u-2",
  username: "alice",
  email: "alice@app.local",
  name: "Alice",
  is_global_admin: false,
  must_change_password: false,
  is_active: true,
  created_at: "2026-08-01T00:00:00Z",
  workspaces: [{ id: "ws-1", name: "Test Workspace", is_default: true, role: "admin" }],
  teams: [],
}

const adminMe: MeResponse = {
  user: adminUser,
  memberships: [{ workspace_id: "ws-1", role: "admin" }],
}
const wsAdminMe: MeResponse = {
  user: {
    ...alice,
    is_global_admin: false,
    workspaces: [
      { id: "ws-1", name: "Test Workspace", is_default: true, role: "admin" },
    ],
  },
  memberships: [{ workspace_id: "ws-1", role: "admin" }],
}

const auditLog: AuditLog = {
  id: "a-1",
  actor_user_id: "u-1",
  actor_username: "admin",
  actor_name: "NexaFlow Admin",
  workspace_id: "ws-1",
  action: "workspace.create",
  resource_type: "workspace",
  resource_id: "ws-new",
  resource_name: "New Space",
  details: { email: "x@app.local" },
  created_at: "2026-08-02T00:00:00Z",
}

type Route = {
  method?: string
  path: string
  handle: (url: string, init?: RequestInit) => Response
}

function routeHandler(routes: Route[]): FetchHandler {
  return (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET"
    const pathname = url.split("?")[0]
    for (const route of routes) {
      if ((route.method ?? "GET") === method && pathname === route.path) {
        return route.handle(url, init)
      }
    }
    throw new Error(`Unexpected request: ${method} ${url}`)
  }
}

let handler: FetchHandler = () => jsonResponse([], 200)

function setSession(
  overrides: {
    me?: MeResponse | null
    token?: string | null
    selectedWorkspaceId?: string | null
    workspaces?: Workspace[]
  } = {}
) {
  sessionState.me = overrides.me === undefined ? adminMe : overrides.me
  sessionState.token = overrides.token === undefined ? "test-token" : overrides.token
  sessionState.selectedWorkspaceId =
    overrides.selectedWorkspaceId === undefined ? "ws-1" : overrides.selectedWorkspaceId
  sessionState.workspaces = overrides.workspaces ?? [ws1, ws2]
}

function withNotifySpy() {
  const calls: Array<[string, string]> = []
  sessionState.notify = (kind, message) => {
    calls.push([kind, message])
  }
  return calls
}

async function chooseDropdownOption(trigger: HTMLElement, label: string) {
  fireEvent.pointerDown(trigger)
  fireEvent.click(within(await screen.findByRole("menu")).getByText(label))
}

beforeEach(() => {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    return Promise.resolve(handler(url, init))
  }) as typeof fetch
  setSession()
  sessionState.notify = () => undefined
})

afterEach(() => {
  cleanup()
  resetFetch()
})

// ---------------------------------------------------------------------------
// Audit tab
// ---------------------------------------------------------------------------

describe("audit tab", () => {
  test("distinguishes loading failures from an empty audit log and retries the page", async () => {
    const notifications = withNotifySpy()
    handler = routeHandler([
      {
        path: "/api/v1/admin/audit-logs",
        handle: () => jsonResponse({ detail: "audit failed" }, 500),
      },
      {
        path: "/api/v1/admin/audit-logs/retention",
        handle: () => jsonResponse({ retention_days: null, updated_at: null }),
      },
    ])
    renderPage(<SystemShell activeTab="audit" />)
    await waitFor(() =>
      expect(notifications).toContainEqual(["error", "服务暂时不可用，请稍后重试"])
    )
    expect(screen.queryByText("暂无审计日志")).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain("服务暂时不可用")
    handler = routeHandler([
      { path: "/api/v1/admin/audit-logs", handle: () => jsonResponse([auditLog]) },
    ])
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    expect(await screen.findByText("New Space")).toBeTruthy()
  })

  test("renders audit rows and filters by action with the debounced search", async () => {
    const notifications = withNotifySpy()
    const requests: string[] = []
    handler = routeHandler([
      {
        path: "/api/v1/admin/audit-logs",
        handle: (url) => {
          requests.push(url)
          const parsed = new URL(url, "http://localhost")
          const action = parsed.searchParams.get("action")
          const search = parsed.searchParams.get("search")
          if (action === "workspace.create") {
            return jsonResponse([auditLog])
          }
          if (search) {
            return jsonResponse([{ ...auditLog, id: "a-searched" }])
          }
          return jsonResponse([{ ...auditLog, id: "a-other", action: "user.create", resource_name: "Other Resource" }])
        },
      },
      {
        path: "/api/v1/admin/audit-logs/retention",
        handle: () => jsonResponse({ retention_days: null, updated_at: null }),
      },
    ])
    renderPage(<SystemShell activeTab="audit" />)
    expect(await screen.findByText("Other Resource")).toBeTruthy()
    expect(screen.getByText("NexaFlow Admin")).toBeTruthy()

    // Action filter: options come from the loaded logs.
    await chooseDropdownOption(screen.getByLabelText("筛选动作"), "新建用户")
    await waitFor(() =>
      expect(
        requests.some((request) => request.includes("action=user.create"))
      ).toBe(true)
    )

    // Search input debounces 300ms before refetching.
    const searchInput = screen.getByLabelText("搜索审计")
    fireEvent.change(searchInput, { target: { value: "sp" } })
    fireEvent.change(searchInput, { target: { value: "space" } })
    await waitFor(() =>
      expect(
        requests.some((request) => {
          const parsed = new URL(request, "http://localhost")
          return parsed.searchParams.get("search") === "space"
        })
      ).toBe(true)
    )
    expect(
      requests.some((request) => {
        const parsed = new URL(request, "http://localhost")
        return parsed.searchParams.get("search") === "sp"
      })
    ).toBe(false)
    expect(await screen.findByText("New Space")).toBeTruthy()
    expect(notifications).toEqual([])
  })

  test("refreshes and paginates audit logs", async () => {
    const requests: string[] = []
    handler = routeHandler([
      {
        path: "/api/v1/admin/audit-logs",
        handle: (url) => {
          requests.push(url)
          const parsed = new URL(url, "http://localhost")
          const offset = parsed.searchParams.get("offset") ?? "0"
          if (offset === "20") {
            return new Response(JSON.stringify([
              { ...auditLog, id: "a-page-2", resource_name: "Page Two" },
            ]), { headers: { "Content-Type": "application/json", "X-Total-Count": "21" } })
          }
          return new Response(JSON.stringify(
            Array.from({ length: 20 }, (_, index) => ({
              ...auditLog,
              id: `a-page-1-${index}`,
              resource_name: `Page One ${index}`,
            }))
          ), { headers: { "Content-Type": "application/json", "X-Total-Count": "21" } })
        },
      },
      {
        path: "/api/v1/admin/audit-logs/retention",
        handle: () => jsonResponse({ retention_days: null, updated_at: null }),
      },
    ])
    renderPage(<SystemShell activeTab="audit" />)
    expect(await screen.findByText("Page One 0")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    expect(await screen.findByText("Page Two")).toBeTruthy()
    expect(screen.queryByText("Page One 0")).toBeNull()
    expect(requests.some((request) => request.includes("offset=20"))).toBe(true)

    // Refresh resets to the first page.
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() => expect(screen.queryByText("Page Two")).toBeNull())
    expect(await screen.findByText("Page One 0")).toBeTruthy()
    expect(
      requests.filter(
        (request) =>
          request.includes("offset=0") && !request.includes("offset=20")
      ).length
    ).toBeGreaterThanOrEqual(2)
  })

  test("workspace admin sees workspace-scoped audit logs", async () => {
    const requests: string[] = []
    setSession({ me: wsAdminMe, selectedWorkspaceId: "ws-1" })
    handler = routeHandler([
      {
        path: "/api/v1/workspaces/ws-1/audit-logs",
        handle: (url) => {
          requests.push(url)
          return jsonResponse([auditLog])
        },
      },
    ])
    renderPage(<SystemShell activeTab="audit" />)
    expect(await screen.findByText("New Space")).toBeTruthy()
    expect(screen.getByText(/工作空间范围: Test Workspace/)).toBeTruthy()
    expect(requests[0]).toContain("/api/v1/workspaces/ws-1/audit-logs")
  })

  test("reports failures from the workspace-scoped audit endpoint", async () => {
    const notifications = withNotifySpy()
    setSession({ me: wsAdminMe, selectedWorkspaceId: "ws-1" })
    handler = routeHandler([
      {
        path: "/api/v1/workspaces/ws-1/audit-logs",
        handle: () => jsonResponse({ detail: "ws audit failed" }, 500),
      },
    ])
    renderPage(<SystemShell activeTab="audit" />)
    await waitFor(() =>
      expect(notifications).toContainEqual(["error", "服务暂时不可用，请稍后重试"])
    )
    expect(screen.queryByText("暂无审计日志")).toBeNull()
    expect(screen.getByRole("alert").textContent).toContain("服务暂时不可用")
    expect(screen.queryByLabelText("保留策略")).toBeNull()
  })

  test("global admin can view and update audit retention with presets, custom days, and keep-all", async () => {
    const notifications = withNotifySpy()
    const savedBodies: Array<number | null> = []
    let currentDays: number | null = 30
    handler = routeHandler([
      {
        path: "/api/v1/admin/audit-logs",
        handle: () => jsonResponse([auditLog]),
      },
      {
        path: "/api/v1/admin/audit-logs/retention",
        handle: () =>
          jsonResponse({
            retention_days: currentDays,
            updated_at: "2026-11-26T00:00:00Z",
          }),
      },
      {
        method: "PUT",
        path: "/api/v1/admin/audit-logs/retention",
        handle: (_url, init) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            retention_days: number | null
          }
          savedBodies.push(parsed.retention_days)
          currentDays = parsed.retention_days
          return jsonResponse({
            retention_days: currentDays,
            updated_at: "2026-11-26T00:01:00Z",
          })
        },
      },
    ])

    renderPage(<SystemShell activeTab="audit" />)
    await screen.findByText("New Space")

    const trigger = screen.getByRole("button", { name: "保留策略" })
    await waitFor(() => expect(trigger.textContent).toContain("保留 30 天"))

    await chooseDropdownOption(trigger, "保留 90 天")
    await waitFor(() => expect(savedBodies).toEqual([90]))
    expect(trigger.textContent).toContain("保留 90 天")
    expect(notifications).toContainEqual([
      "success",
      "审计日志保留策略已设为 90 天",
    ])

    await chooseDropdownOption(trigger, "自定义天数...")
    const customInput = screen.getByLabelText("自定义保留天数")
    fireEvent.change(customInput, { target: { value: "45" } })
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(savedBodies).toEqual([90, 45]))
    expect(trigger.textContent).toContain("保留 45 天")

    await chooseDropdownOption(trigger, "保留所有")
    await waitFor(() => expect(savedBodies).toEqual([90, 45, null]))
    expect(trigger.textContent).toContain("保留所有")
    expect(notifications).toContainEqual(["success", "审计日志已设为保留所有"])
  })
})
