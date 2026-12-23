/* @jsxImportSource react */
import { act } from "react"
import { afterEach, expect, test } from "bun:test"

import { ResourcePermissionsPage } from "@/components/system/resource-permissions-page"
import { LanguageProvider } from "@/contexts/language-provider"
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

const workspaceOne = {
  id: "ws-1",
  name: "Workspace One",
  description: "",
  status: "active",
  is_default: false,
}
const workspaceTwo = { ...workspaceOne, id: "ws-2", name: "Workspace Two" }
const session = makeSession({ workspaces: [workspaceOne, workspaceTwo] })

const targetMember = {
  user: { ...session.me.user, id: "u-2", username: "member", name: "Member" },
  role: "member",
}
const memberPermissionPath = "/members/u-2/resource-permissions/query"

mockUseSession(session)
mockNextNavigation()

afterEach(() => {
  cleanup()
  resetFetch()
})

test("keeps the workspace card aligned with the resource card", async () => {
  session.selectedWorkspaceId = "ws-1"
  const member = { user: session.me.user, role: "admin" }

  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return jsonResponse([])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)

  const workspace = (await screen.findByText("工作空间")).closest(
    '[data-slot="card"]'
  )
  const resources = screen.getByText("知识库").closest('[data-slot="card"]')
  const grid = resources?.parentElement
  expect(grid?.contains(workspace)).toBe(true)
  expect(grid?.classList.contains("lg:h-full")).toBe(true)
  expect(grid?.classList.contains("lg:grid-rows-1")).toBe(true)
  expect(workspace?.classList.contains("lg:h-full")).toBe(true)
  expect(resources?.classList.contains("lg:min-h-0")).toBe(true)
})

test("scrolls members and resources independently under their controls", async () => {
  session.selectedWorkspaceId = "ws-1"
  const member = { user: session.me.user, role: "admin" }

  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/tools") {
      return jsonResponse([])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="tools" />)

  const empty = await screen.findByText("暂无可授权的工具")
  const memberList = screen
    .getByText(session.me.user.username)
    .closest(".overflow-y-auto")
  const resourceList = empty.closest('[data-slot="card-content"]')
  expect(memberList?.classList.contains("lg:flex-1")).toBe(true)
  expect(
    memberList?.classList.contains("max-lg:max-h-[max(8rem,100svh-26rem)]")
  ).toBe(true)
  expect(memberList?.contains(screen.getByPlaceholderText("搜索成员"))).toBe(
    false
  )
  expect(resourceList?.classList.contains("lg:overflow-y-auto")).toBe(true)
  expect(resourceList?.classList.contains("sm:px-0")).toBe(true)
  expect(resourceList?.contains(screen.getByText("工具"))).toBe(false)
  expect(
    screen.getByText("权限").parentElement?.classList.contains("lg:sticky")
  ).toBe(true)

  fireEvent.pointerDown(screen.getByRole("button", { name: "选择工作空间" }))
  const menu = await screen.findByRole("menu")
  expect(document.body.hasAttribute("data-scroll-locked")).toBe(false)
  fireEvent.click(within(menu).getByText(workspaceTwo.name))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
})

test("keeps the permission cards mounted while data loads", async () => {
  session.selectedWorkspaceId = "ws-1"
  let resolveResources: ((response: Response) => void) | null = null

  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return new Promise<Response>((resolve) => {
        resolveResources = resolve
      })
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([])
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)

  expect(screen.getByText("工作空间")).toBeTruthy()
  expect(screen.getByText("知识库")).toBeTruthy()
  expect(screen.getAllByText("正在加载").length).toBe(2)

  await act(async () => {
    resolveResources?.(jsonResponse([]))
  })
  expect(await screen.findByText("暂无数据")).toBeTruthy()
})

test("resource permissions ignore a stale workspace resource response", async () => {
  let resolveOldKnowledge: ((response: Response) => void) | null = null
  const permissionRequests: string[] = []
  const member = targetMember

  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return new Promise<Response>((resolve) => {
        resolveOldKnowledge = resolve
      })
    }
    if (parsed.pathname === "/api/v1/workspaces/ws-2/knowledge-bases") {
      return jsonResponse([
        {
          id: "kb-new",
          workspace_id: "ws-2",
          name: "New Knowledge",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: session.me.user.id,
          created_at: "2026-08-27T00:00:00Z",
          updated_at: "2026-08-27T00:00:00Z",
          permission: "edit",
          document_count: 0,
          char_count: 0,
        },
      ])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith(memberPermissionPath)) {
      permissionRequests.push(parsed.pathname)
      return jsonResponse({ "kb-new": null })
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  const view = renderPage(<ResourcePermissionsPage type="knowledge" />)
  await waitFor(() => expect(resolveOldKnowledge).not.toBeNull())

  session.selectedWorkspaceId = "ws-2"
  view.rerender(
    <LanguageProvider defaultLanguage="zh-Hans">
      <ResourcePermissionsPage type="knowledge" />
    </LanguageProvider>
  )
  expect(await screen.findByText("New Knowledge")).toBeTruthy()
  await waitFor(() =>
    expect(permissionRequests).toContain(
      `/api/v1/workspaces/ws-2${memberPermissionPath}`
    )
  )

  await act(async () => {
    resolveOldKnowledge!(
      jsonResponse([
        {
          id: "kb-old",
          workspace_id: "ws-1",
          name: "Old Knowledge",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: session.me.user.id,
          created_at: "2026-08-26T00:00:00Z",
          updated_at: "2026-08-26T00:00:00Z",
          permission: "edit",
          document_count: 0,
          char_count: 0,
        },
      ])
    )
  })

  expect(screen.queryByText("Old Knowledge")).toBeNull()
  expect(permissionRequests).toEqual([
    `/api/v1/workspaces/ws-2${memberPermissionPath}`,
  ])
})

test("drops a deleted resource instead of failing the whole table", async () => {
  session.selectedWorkspaceId = "ws-1"
  const notifications: Array<{ kind: string; message: string }> = []
  session.notify = ((kind: string, message: string) => {
    notifications.push({ kind, message })
  }) as typeof session.notify
  const member = targetMember

  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return jsonResponse([
        {
          id: "kb-live",
          workspace_id: "ws-1",
          name: "Live Knowledge",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: session.me.user.id,
          created_at: "2026-08-27T00:00:00Z",
          updated_at: "2026-08-27T00:00:00Z",
          permission: "edit",
          document_count: 0,
          char_count: 0,
        },
        {
          id: "kb-gone",
          workspace_id: "ws-1",
          name: "Gone Knowledge",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: session.me.user.id,
          created_at: "2026-08-26T00:00:00Z",
          updated_at: "2026-08-26T00:00:00Z",
          permission: "edit",
          document_count: 0,
          char_count: 0,
        },
      ])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith(memberPermissionPath)) {
      return jsonResponse({ "kb-live": null })
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)
  expect(await screen.findByText("Live Knowledge")).toBeTruthy()
  await waitFor(() => expect(screen.queryByText("Gone Knowledge")).toBeNull())

  expect(notifications).toEqual([
    {
      kind: "info",
      message: "部分资源已不存在，已从列表移除",
    },
  ])
  expect(screen.getByText("Live Knowledge")).toBeTruthy()
})

test("never requests permissions for the previous tab's resources during a type switch", async () => {
  session.selectedWorkspaceId = "ws-1"
  let resolveKnowledgeList: ((response: Response) => void) | null = null
  const permissionRequests: string[] = []
  const member = targetMember

  withFetch((url, init) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/agents") {
      return jsonResponse([
        {
          id: "agent-1",
          name: "Agent One",
          description: "",
          status: "active",
          created_by_user_id: session.me.user.id,
        },
      ])
    }
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return new Promise<Response>((resolve) => {
        resolveKnowledgeList = resolve
      })
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith(memberPermissionPath)) {
      const query = JSON.parse(String(init?.body))
      permissionRequests.push(`${query.resource_type}:${query.resource_ids}`)
      return jsonResponse({ "agent-1": null, "kb-1": null })
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  const view = renderPage(<ResourcePermissionsPage type="apps" />)
  expect(await screen.findByText("Agent One")).toBeTruthy()
  expect(permissionRequests).toEqual(["agent:agent-1"])

  view.rerender(
    <LanguageProvider defaultLanguage="zh-Hans">
      <ResourcePermissionsPage type="knowledge" />
    </LanguageProvider>
  )
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(permissionRequests).toEqual(["agent:agent-1"])

  await act(async () => {
    resolveKnowledgeList!(
      jsonResponse([
        {
          id: "kb-1",
          workspace_id: "ws-1",
          name: "Knowledge One",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: session.me.user.id,
          created_at: "2026-08-27T00:00:00Z",
          updated_at: "2026-08-27T00:00:00Z",
          permission: "edit",
          document_count: 0,
          char_count: 0,
        },
      ])
    )
  })

  expect(await screen.findByText("Knowledge One")).toBeTruthy()
  expect(permissionRequests).toEqual(["agent:agent-1", "knowledge_base:kb-1"])
})

test("apps tab grants and revokes agent permissions", async () => {
  session.selectedWorkspaceId = "ws-1"
  const calls: string[] = []
  const member = targetMember

  withFetch((url, init) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/agents") {
      return jsonResponse([
        {
          id: "agent-1",
          name: "Agent One",
          description: "An agent",
          status: "active",
          created_by_user_id: session.me.user.id,
        },
      ])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith(`/permissions/${member.user.id}`)) {
      calls.push(`${init?.method ?? "GET"} ${parsed.pathname}`)
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 })
      }
      return jsonResponse({ user: member.user, permission: "view" })
    }
    if (parsed.pathname.endsWith(memberPermissionPath)) {
      return jsonResponse({ "agent-1": null })
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="apps" />)
  const row = (await screen.findByText("Agent One")).closest(
    "div.grid"
  )! as HTMLElement
  const radios = within(row).getAllByRole("radio")
  expect(radios).toHaveLength(3)
  // Apps never expose a manage level.
  expect((radios[2] as HTMLInputElement).disabled).toBe(true)

  fireEvent.click(radios[1])
  await waitFor(() =>
    expect(calls).toContain(
      "PUT /api/v1/workspaces/ws-1/agents/agent-1/permissions/u-2"
    )
  )
  await waitFor(() =>
    expect(
      (within(row).getAllByRole("radio")[1] as HTMLInputElement).checked
    ).toBe(true)
  )

  fireEvent.click(within(row).getAllByRole("radio")[0])
  await waitFor(() =>
    expect(calls).toContain(
      "DELETE /api/v1/workspaces/ws-1/agents/agent-1/permissions/u-2"
    )
  )
})

const mcpTool = {
  id: "map",
  kind: "mcp",
  source: { id: "source-1", name: "Tavily" },
  function_name: "tavily_map",
  display_name: "Tavily Map",
  description: "Map a website",
  status: "active",
  created_by_user_id: "u-1",
  can_manage: true,
}
const sourcePermissions =
  "/api/v1/workspaces/ws-1/tool-sources/source-1/permissions/u-2"

test("shows one row per MCP service and applies a single change to all its tools", async () => {
  session.selectedWorkspaceId = "ws-1"
  const reads: string[] = []
  const writes: unknown[] = []
  withFetch((url, init) => {
    const { pathname } = new URL(url, "http://localhost")
    if (pathname.endsWith("/tools")) {
      return jsonResponse([
        mcpTool,
        { ...mcpTool, id: "crawl", display_name: "Tavily Crawl" },
        { ...mcpTool, id: "personal", kind: "integration" },
        { ...mcpTool, id: "public", kind: "builtin", created_by_user_id: null },
      ])
    }
    if (pathname.endsWith("/members")) {
      return jsonResponse([
        targetMember,
        { user: session.me.user, role: "admin" },
      ])
    }
    if (init?.method === "PUT") {
      writes.push([pathname, JSON.parse(String(init.body))])
      return new Response(null, { status: 204 })
    }
    reads.push(pathname)
    return jsonResponse({ permission: "mixed", tool_ids: ["map", "crawl"] })
  })

  renderPage(<ResourcePermissionsPage type="tools" />)
  expect(await screen.findByText("Tavily")).toBeTruthy()
  expect(screen.getByText("2 个工具")).toBeTruthy()
  expect(screen.queryByText(/Tavily Map|Tavily Crawl|Map a website/)).toBeNull()
  expect(screen.getByText("混合权限")).toBeTruthy()
  expect(screen.getAllByRole("radio")).toHaveLength(3)
  expect(screen.queryByRole("radio", { checked: true })).toBeNull()
  expect(reads).toEqual([sourcePermissions])
  expect(writes).toEqual([])

  fireEvent.click(screen.getByRole("radio", { name: "使用" }))
  await screen.findByRole("radio", { name: "使用", checked: true })
  expect(screen.queryByText("混合权限")).toBeNull()
  fireEvent.click(screen.getByRole("radio", { name: "不授权" }))
  await screen.findByRole("radio", { name: "不授权", checked: true })
  expect(writes).toEqual([
    [sourcePermissions, { permission: "use", tool_ids: ["map", "crawl"] }],
    [sourcePermissions, { permission: "none", tool_ids: ["map", "crawl"] }],
  ])

  fireEvent.click(screen.getByText(session.me.user.username))
  const owned = await screen.findByRole("radio", {
    name: "使用",
    checked: true,
  })
  expect((owned as HTMLInputElement).disabled).toBe(true)
  expect(reads).toEqual([sourcePermissions])
})

test("reloads a changed service without silently retrying the grant", async () => {
  session.selectedWorkspaceId = "ws-1"
  let changes = 0
  withFetch((url, init) => {
    const { pathname } = new URL(url, "http://localhost")
    if (pathname.endsWith("/tools")) {
      return jsonResponse(
        changes ? [mcpTool, { ...mcpTool, id: "new" }] : [mcpTool]
      )
    }
    if (pathname.endsWith("/members")) {
      return jsonResponse([{ ...targetMember, role: "admin" }])
    }
    if (pathname !== sourcePermissions) throw new Error(url)
    if (init?.method === "PUT") {
      changes++
      return jsonResponse({ detail: "Catalog changed" }, 409)
    }
    return jsonResponse(
      changes
        ? { permission: "mixed", tool_ids: ["map", "new"] }
        : { permission: "use", tool_ids: ["map"] }
    )
  })

  renderPage(<ResourcePermissionsPage type="tools" />)
  await screen.findByRole("radio", { name: "使用", checked: true })
  fireEvent.click(screen.getByRole("radio", { name: "查看" }))
  expect(await screen.findByText("混合权限")).toBeTruthy()
  expect(screen.getByText("2 个工具")).toBeTruthy()
  expect(changes).toBe(1)
})

test("a late service update never changes another member's selection", async () => {
  session.selectedWorkspaceId = "ws-1"
  let finish: (response: Response) => void
  const pending = new Promise<Response>((resolve) => {
    finish = resolve
  })
  withFetch((url, init) => {
    const { pathname } = new URL(url, "http://localhost")
    if (pathname.endsWith("/tools")) return jsonResponse([mcpTool])
    if (pathname.endsWith("/members")) {
      return jsonResponse([
        targetMember,
        {
          user: { ...targetMember.user, id: "u-3", name: "Other" },
          role: "member",
        },
      ])
    }
    if (pathname === sourcePermissions) {
      return init?.method === "PUT"
        ? pending
        : jsonResponse({ permission: "none", tool_ids: ["map"] })
    }
    if (pathname.endsWith("/permissions/u-3")) {
      return jsonResponse({ permission: "view", tool_ids: ["map"] })
    }
    throw new Error(url)
  })

  renderPage(<ResourcePermissionsPage type="tools" />)
  fireEvent.click(await screen.findByRole("radio", { name: "使用" }))
  fireEvent.click(screen.getByText("Other"))
  await screen.findByRole("radio", { name: "查看", checked: true })
  await act(async () => finish(new Response(null, { status: 204 })))
  expect(
    screen.getByRole("radio", { name: "查看", checked: true })
  ).toBeTruthy()
})

test("removing a member does not remove their services from the table", async () => {
  session.selectedWorkspaceId = "ws-1"
  withFetch((url) => {
    const { pathname } = new URL(url, "http://localhost")
    if (pathname.endsWith("/tools")) return jsonResponse([mcpTool])
    if (pathname.endsWith("/members")) return jsonResponse([targetMember])
    if (pathname === sourcePermissions) {
      return jsonResponse({ detail: "Workspace member not found." }, 404)
    }
    throw new Error(url)
  })

  renderPage(<ResourcePermissionsPage type="tools" />)
  expect(await screen.findByText("暂无成员")).toBeTruthy()
  expect(screen.getByText("Tavily")).toBeTruthy()
  expect(screen.getByText("1 个工具")).toBeTruthy()
  for (const radio of screen.getAllByRole("radio")) {
    expect((radio as HTMLInputElement).disabled).toBe(true)
  }
})

test("tools tab maps tool rows and updates use-level permissions", async () => {
  session.selectedWorkspaceId = "ws-1"
  const calls: string[] = []
  const member = { user: session.me.user, role: "member" }

  withFetch((url, init) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/tools") {
      return jsonResponse([
        {
          id: "tool-1",
          kind: "builtin",
          function_name: "tool_one",
          display_name: "Tool One",
          description: "A tool",
          status: "active",
          created_by_user_id: "owner-1",
          can_manage: true,
        },
      ])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith(`/permissions/${member.user.id}`)) {
      calls.push(`${init?.method ?? "GET"} ${parsed.pathname}`)
      if (init?.method === "DELETE") {
        return new Response(null, { status: 204 })
      }
      return jsonResponse({ user: member.user, permission: "view" })
    }
    if (parsed.pathname.endsWith("/permissions")) {
      calls.push(`${init?.method ?? "GET"} ${parsed.pathname}`)
      return jsonResponse([])
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="tools" />)
  const row = (await screen.findByText("Tool One")).closest(
    "div.grid"
  )! as HTMLElement
  fireEvent.click(within(row).getAllByRole("radio")[2])
  await waitFor(() =>
    expect(calls).toContain(
      "PUT /api/v1/workspaces/ws-1/tools/tool-1/permissions/u-1"
    )
  )
})

test("tools tab hides tools whose grants the actor cannot manage", async () => {
  session.selectedWorkspaceId = "ws-1"
  const requested: string[] = []
  const member = { user: session.me.user, role: "member" }

  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    requested.push(parsed.pathname)
    if (parsed.pathname === "/api/v1/workspaces/ws-1/tools") {
      return jsonResponse([
        {
          id: "tool-1",
          kind: "builtin",
          function_name: "tool_one",
          display_name: "Tool One",
          description: "A tool",
          status: "active",
          created_by_user_id: "owner-1",
          can_manage: true,
        },
        {
          id: "tool-system",
          display_name: "Current time",
          description: "System tool",
          status: "active",
          created_by_user_id: null,
          can_manage: false,
        },
      ])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith("/permissions")) return jsonResponse([])
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="tools" />)

  expect(await screen.findByText("Tool One")).toBeTruthy()
  expect(screen.queryByText("Current time")).toBeNull()
  expect(
    requested.some((path) => path.includes("/tools/tool-system/permissions"))
  ).toBe(false)
})

test("knowledge tab sends edit for the manage level and drops 404 rows on update", async () => {
  session.selectedWorkspaceId = "ws-1"
  const requests: string[] = []
  const notifications: Array<{ kind: string; message: string }> = []
  session.notify = ((kind: string, message: string) => {
    notifications.push({ kind, message })
  }) as typeof session.notify
  const member = targetMember
  const kb = {
    id: "kb-1",
    workspace_id: "ws-1",
    name: "Knowledge One",
    description: "",
    status: "active",
    embedding_model_id: null,
    reranker_model_id: null,
    created_by_user_id: session.me.user.id,
    created_at: "2026-08-27T00:00:00Z",
    updated_at: "2026-08-27T00:00:00Z",
    permission: "edit",
    document_count: 0,
    char_count: 0,
  }

  withFetch((url, init) => {
    const parsed = new URL(url, "http://localhost")
    requests.push(`${init?.method ?? "GET"} ${parsed.pathname}`)
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return jsonResponse([kb])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith(`/permissions/${member.user.id}`)) {
      if (init?.method === "PUT") {
        return new Response(
          JSON.stringify({ detail: "Knowledge base not found." }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        )
      }
      return jsonResponse({ user: member.user, permission: "edit" })
    }
    if (parsed.pathname.endsWith(memberPermissionPath))
      return jsonResponse({ "kb-1": null })
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)
  const row = (await screen.findByText("Knowledge One")).closest(
    "div.grid"
  )! as HTMLElement
  fireEvent.click(within(row).getAllByRole("radio")[2])
  await waitFor(() =>
    expect(requests).toContain(
      "PUT /api/v1/workspaces/ws-1/knowledge-bases/kb-1/permissions/u-2"
    )
  )
  await waitFor(() => expect(screen.queryByText("Knowledge One")).toBeNull())
  expect(notifications).toEqual([
    { kind: "info", message: "资源已不存在，已从列表移除" },
  ])
})

test("update failures and list failures surface error notifications", async () => {
  session.selectedWorkspaceId = "ws-1"
  const notifications: Array<{ kind: string; message: string }> = []
  session.notify = ((kind: string, message: string) => {
    notifications.push({ kind, message })
  }) as typeof session.notify
  const member = targetMember

  withFetch((url, init) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return jsonResponse([
        {
          id: "kb-1",
          workspace_id: "ws-1",
          name: "Knowledge One",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: session.me.user.id,
          created_at: "2026-08-27T00:00:00Z",
          updated_at: "2026-08-27T00:00:00Z",
          permission: "edit",
          document_count: 0,
          char_count: 0,
        },
      ])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([member])
    if (parsed.pathname.endsWith(`/permissions/${member.user.id}`)) {
      if (init?.method === "PUT") {
        return new Response(JSON.stringify({ detail: "boom" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        })
      }
      return jsonResponse({ user: member.user, permission: "edit" })
    }
    if (parsed.pathname.endsWith(memberPermissionPath))
      return jsonResponse({ "kb-1": null })
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)
  const row = (await screen.findByText("Knowledge One")).closest(
    "div.grid"
  )! as HTMLElement
  fireEvent.click(within(row).getAllByRole("radio")[2])
  await waitFor(() =>
    expect(notifications.some((item) => item.kind === "error")).toBe(true)
  )
})

test("owner rows are locked and empty member lists render a hint", async () => {
  session.selectedWorkspaceId = "ws-1"
  const owner = { user: session.me.user, role: "member" }

  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return jsonResponse([
        {
          id: "kb-1",
          workspace_id: "ws-1",
          name: "Owned Knowledge",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: "u-1",
          created_at: "2026-08-27T00:00:00Z",
          updated_at: "2026-08-27T00:00:00Z",
          permission: "edit",
          document_count: 0,
          char_count: 0,
        },
      ])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([owner])
    if (parsed.pathname.endsWith("/resource-permissions/query")) {
      return jsonResponse({ "kb-1": null })
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)
  const row = (await screen.findByText("Owned Knowledge")).closest(
    "div.grid"
  )! as HTMLElement
  const radios = within(row).getAllByRole("radio")
  for (const radio of radios) {
    expect((radio as HTMLInputElement).disabled).toBe(true)
  }
  // The locked row renders the manage check marker instead of radio actions.
  expect(row.querySelector("svg")).toBeTruthy()
})

test("empty member lists render a hint", async () => {
  session.selectedWorkspaceId = "ws-1"
  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      return jsonResponse([])
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([])
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)
  expect(await screen.findByText("暂无成员")).toBeTruthy()
})

test("pages knowledge and batches only owned rows for the selected member", async () => {
  session.selectedWorkspaceId = "ws-1"
  const resources = Array.from({ length: 201 }, (_, index) => ({
    id: `kb-${index}`,
    name: `Knowledge ${index}`,
    created_by_user_id: session.me.user.id,
    status: "active",
  }))
  const batches: string[][] = []
  withFetch((url, init) => {
    const { pathname, searchParams } = new URL(url, "http://localhost")
    if (pathname.endsWith("/knowledge-bases")) {
      const offset = Number(searchParams.get("offset"))
      return jsonResponse(
        offset === 0
          ? resources.slice(0, 200)
          : [
              resources[200],
              {
                ...resources[0],
                id: "shared",
                name: "Not mine",
                created_by_user_id: "other",
              },
            ]
      )
    }
    if (pathname.endsWith("/members"))
      return jsonResponse([{ ...targetMember, role: "admin" }])
    if (pathname.endsWith(memberPermissionPath) && init?.method === "POST") {
      const { resource_ids: ids, resource_type: type } = JSON.parse(
        String(init.body)
      )
      if (type !== "knowledge_base") throw new Error("wrong resource type")
      batches.push(ids)
      return jsonResponse(
        Object.fromEntries(ids.map((id: string) => [id, "edit"]))
      )
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  renderPage(<ResourcePermissionsPage type="knowledge" />)
  const last = (await screen.findByText("Knowledge 200")).closest(
    "div.grid"
  ) as HTMLElement
  expect(screen.queryByText("Not mine")).toBeNull()
  expect(batches.map((batch) => batch.length)).toEqual([200, 1])
  expect(batches.flat()).toEqual(resources.map((resource) => resource.id))
  const edit = within(last).getByRole("radio", {
    name: "管理",
  }) as HTMLInputElement
  expect(edit.checked).toBe(true)
  expect(edit.disabled).toBe(false)
})

test("retries a failed member grant batch without reloading the catalog", async () => {
  session.selectedWorkspaceId = "ws-1"
  let catalogs = 0
  let batches = 0
  withFetch((url) => {
    const { pathname } = new URL(url, "http://localhost")
    if (pathname.endsWith("/agents")) {
      catalogs++
      return jsonResponse([
        {
          id: "a",
          name: "Agent A",
          status: "active",
          created_by_user_id: session.me.user.id,
        },
        {
          id: "b",
          name: "Agent B",
          status: "active",
          created_by_user_id: "other",
        },
      ])
    }
    if (pathname.endsWith("/members")) return jsonResponse([targetMember])
    if (pathname.endsWith(memberPermissionPath)) {
      return ++batches === 1
        ? jsonResponse({}, 503)
        : jsonResponse({ a: "view" })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  renderPage(<ResourcePermissionsPage type="apps" />)
  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(screen.queryByRole("radio")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  await screen.findByText("Agent A")
  expect(screen.queryByText("Agent B")).toBeNull()
  expect(
    (screen.getByRole("radio", { name: "查看" }) as HTMLInputElement).checked
  ).toBe(true)
  expect([catalogs, batches]).toEqual([1, 2])
})

test("list failures render an error card with retry", async () => {
  session.selectedWorkspaceId = "ws-1"
  let failed = false
  withFetch((url) => {
    const parsed = new URL(url, "http://localhost")
    if (parsed.pathname === "/api/v1/workspaces/ws-1/knowledge-bases") {
      if (failed) return jsonResponse([])
      failed = true
      return new Response(JSON.stringify({ detail: "kaboom" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      })
    }
    if (parsed.pathname.endsWith("/members")) return jsonResponse([])
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<ResourcePermissionsPage type="knowledge" />)
  expect(await screen.findByText("服务暂时不可用，请稍后重试")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  expect(screen.getAllByText("正在加载")).toHaveLength(2)
  expect(await screen.findByText("暂无成员")).toBeTruthy()
})
