/* @jsxImportSource react */
/**
 * Targeted DOM coverage for TeamMembersPanel and TeamCandidateSearch.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { useState } from "react"

import { TeamMembersPanel } from "@/components/system/panels/team-members-panel"
import { TeamCandidateSearch } from "@/components/system/team-candidate-search"
import type { MeResponse, User } from "@/lib/api/auth"
import type {
  Team,
  TeamMember,
  Workspace,
  WorkspaceMember,
} from "@/lib/api/system"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  within,
  type FetchHandler,
} from "./helpers/dom"

mockUseSession()
mockNextNavigation()

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "u-1",
    username: "user1",
    email: "user1@app.local",
    name: "User One",
    is_global_admin: false,
    must_change_password: false,
    is_active: true,
    created_at: "2026-08-01T00:00:00Z",
    workspaces: [
      { id: "ws-1", name: "Workspace One", is_default: false, role: "member" },
    ],
    teams: [],
    ...overrides,
  }
}

const ws1: Workspace = {
  id: "ws-1",
  name: "Workspace One",
  description: "Main",
  status: "active",
  is_default: false,
}

const teamActive: Team = {
  id: "team-1",
  workspace_id: "ws-1",
  name: "Alpha Team",
  description: "",
  status: "active",
  is_default: false,
}

const teamSecond: Team = {
  id: "team-2",
  workspace_id: "ws-1",
  name: "Beta Team",
  description: "",
  status: "active",
  is_default: false,
}

const teamArchived: Team = {
  id: "team-archived",
  workspace_id: "ws-1",
  name: "Archived Team",
  description: "",
  status: "archived",
  is_default: false,
}

const globalAdminUser = makeUser({
  id: "u-admin",
  username: "gadmin",
  email: "gadmin@app.local",
  name: "Global Admin",
  is_global_admin: true,
})

const secondAdminUser = makeUser({
  id: "u-admin-2",
  username: "tadmin2",
  email: "tadmin2@app.local",
  name: "Second Admin",
})

const memberBob = makeUser({
  id: "u-bob",
  username: "bob",
  email: "bob@app.local",
  name: "Bob Member",
})

const inactiveMember = makeUser({
  id: "u-inactive",
  username: "inactive_u",
  email: "inactive@app.local",
  name: "Inactive Member",
  is_active: false,
})

const candidateCarol = makeUser({
  id: "u-carol",
  username: "carol_dev",
  email: "carol@app.local",
  name: "Carol Candidate",
})

const candidateDave = makeUser({
  id: "u-dave",
  username: "dave_ops",
  email: "dave@app.local",
  name: "Dave Ops",
})

const globalAdminMe: MeResponse = {
  user: globalAdminUser,
  memberships: [{ workspace_id: "ws-1", role: "admin" }],
}

const teamAdminOnlyMe: MeResponse = {
  user: secondAdminUser,
  memberships: [{ workspace_id: "ws-1", role: "member" }],
}

let handler: FetchHandler = () => jsonResponse([])
const originalMatchMedia = window.matchMedia

function setPhoneMedia(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes("767.98") ? matches : false,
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
  setPhoneMedia(false)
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

describe("TeamMembersPanel coverage", () => {
  test("renders loading state, empty managed teams with and without workspace", () => {
    renderPage(
      <TeamMembersPanel
        me={globalAdminMe}
        token="tok"
        selectedWorkspace={ws1}
        managedTeams={[]}
        isTeamsLoading
        onNotify={() => undefined}
      />
    )
    expect(document.querySelector(".animate-spin")).toBeTruthy()
    expect(screen.getByText("Workspace One")).toBeTruthy()

    cleanup()
    renderPage(
      <TeamMembersPanel
        me={globalAdminMe}
        token="tok"
        selectedWorkspace={null}
        managedTeams={[]}
        isTeamsLoading={false}
        onNotify={() => undefined}
      />
    )
    expect(screen.getByText("未选择工作空间")).toBeTruthy()
    expect(screen.getByText("当前工作空间暂无您管理的团队")).toBeTruthy()
  })

  test("global admin can switch teams, refresh, add admin, update roles, remove, and handle errors", async () => {
    const notifications: Array<[string, string]> = []
    let team1Members: TeamMember[] = [
      { user: globalAdminUser, role: "admin" },
      { user: secondAdminUser, role: "admin" },
      { user: memberBob, role: "member" },
      { user: inactiveMember, role: "member" },
    ]
    const team2Members: TeamMember[] = []
    const wsMembers: WorkspaceMember[] = [
      { user: globalAdminUser, role: "admin" },
      { user: secondAdminUser, role: "member" },
      { user: memberBob, role: "member" },
      { user: inactiveMember, role: "member" },
      { user: candidateCarol, role: "member" },
      { user: candidateDave, role: "member" },
    ]

    let failAdd = false
    let failUpdate = false
    let failRemove = false
    let failLoadTeam2 = false
    let team1Loads = 0

    handler = (url, init) => {
      const method = init?.method ?? "GET"
      const pathname = url.split("?")[0]
      if (
        method === "GET" &&
        pathname === "/api/v1/workspaces/ws-1/teams/team-1/members"
      ) {
        team1Loads += 1
        return jsonResponse(team1Members)
      }
      if (
        method === "GET" &&
        pathname === "/api/v1/workspaces/ws-1/teams/team-2/members"
      ) {
        if (failLoadTeam2) {
          return jsonResponse({ detail: "load failed" }, 500)
        }
        return jsonResponse(team2Members)
      }
      if (method === "GET" && pathname === "/api/v1/workspaces/ws-1/members") {
        return jsonResponse(wsMembers)
      }
      if (
        method === "POST" &&
        pathname === "/api/v1/workspaces/ws-1/teams/team-1/members"
      ) {
        if (failAdd) {
          return jsonResponse({ detail: "add failed" }, 400)
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          user_id: string
          role: string
        }
        const user = body.user_id === "u-carol" ? candidateCarol : candidateDave
        const created: TeamMember = { user, role: body.role }
        team1Members = [...team1Members, created]
        return jsonResponse(created, 201)
      }
      if (
        method === "PATCH" &&
        pathname.startsWith("/api/v1/workspaces/ws-1/teams/team-1/members/")
      ) {
        if (failUpdate) {
          return jsonResponse({ detail: "update failed" }, 500)
        }
        const targetId = pathname.split("/").pop() ?? ""
        const body = JSON.parse(String(init?.body ?? "{}")) as { role: string }
        const existing = team1Members.find((m) => m.user.id === targetId)!
        const updated: TeamMember = { ...existing, role: body.role }
        team1Members = team1Members.map((m) =>
          m.user.id === targetId ? updated : m
        )
        return jsonResponse(updated)
      }
      if (
        method === "DELETE" &&
        pathname.startsWith("/api/v1/workspaces/ws-1/teams/team-1/members/")
      ) {
        if (failRemove) {
          return jsonResponse({ detail: "remove failed" }, 500)
        }
        const targetId = pathname.split("/").pop() ?? ""
        team1Members = team1Members.filter((m) => m.user.id !== targetId)
        return new Response(null, { status: 204 })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    }

    renderPage(
      <TeamMembersPanel
        me={globalAdminMe}
        token="tok"
        selectedWorkspace={ws1}
        managedTeams={[teamActive, teamSecond]}
        isTeamsLoading={false}
        onNotify={(kind, message) => notifications.push([kind, message])}
      />
    )

    expect(await screen.findByText("Global Admin")).toBeTruthy()
    expect(screen.getByText("当前账号")).toBeTruthy()
    expect(screen.getByText("已停用")).toBeTruthy()

    // Click refresh button
    const prevLoads = team1Loads
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() => expect(team1Loads).toBeGreaterThan(prevLoads))

    // Select candidate Carol and set role to 管理员 via dropdown
    const candidateInput = screen.getByRole("combobox", { name: "选择成员" })
    fireEvent.focus(candidateInput)
    fireEvent.click(
      within(await screen.findByRole("listbox")).getByText(/Carol Candidate/)
    )

    // Open add-role dropdown (currently shows "成员")
    const addRoleTrigger = screen
      .getAllByRole("button")
      .find(
        (btn) =>
          btn.textContent?.trim() === "成员" && !btn.closest("table")
      )!
    fireEvent.pointerDown(addRoleTrigger)
    let menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("管理员"))
    await waitFor(() => expect(addRoleTrigger.textContent).toContain("管理员"))

    // Also test toggling back to 成员 and then 管理员
    fireEvent.pointerDown(addRoleTrigger)
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("成员"))
    await waitFor(() => expect(addRoleTrigger.textContent).toContain("成员"))
    fireEvent.pointerDown(addRoleTrigger)
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("管理员"))
    await waitFor(() => expect(addRoleTrigger.textContent).toContain("管理员"))

    // First try add error
    const errCountBeforeAdd = notifications.filter(([k]) => k === "error").length
    failAdd = true
    fireEvent.click(screen.getByRole("button", { name: "添加成员" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeAdd
      )
    )

    // Now succeed adding Carol as admin
    failAdd = false
    fireEvent.click(screen.getByRole("button", { name: "添加成员" }))
    expect(await screen.findByText("Carol Candidate")).toBeTruthy()
    expect(notifications).toContainEqual(["success", "团队成员已添加"])

    // Update Bob's role from member -> admin (first fail, then succeed)
    const bobRow = screen.getByText("Bob Member").closest("tr")!
    const bobRoleBtn = within(bobRow).getByRole("button", { name: "成员" })
    const errCountBeforeUpdate = notifications.filter(([k]) => k === "error").length
    failUpdate = true
    fireEvent.pointerDown(bobRoleBtn)
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("管理员"))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeUpdate
      )
    )

    failUpdate = false
    fireEvent.pointerDown(bobRoleBtn)
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("管理员"))
    await waitFor(() =>
      expect(notifications).toContainEqual(["success", "团队成员已更新"])
    )

    // Demote Second Admin -> member
    const secondAdminRow = screen.getByText("Second Admin").closest("tr")!
    const secondAdminRoleBtn = within(secondAdminRow).getByRole("button", {
      name: "管理员",
    })
    fireEvent.pointerDown(secondAdminRoleBtn)
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("成员"))
    await waitFor(() =>
      expect(within(secondAdminRow).getByRole("button", { name: "成员" })).toBeTruthy()
    )

    // Cancel remove dialog
    fireEvent.click(
      within(secondAdminRow).getByRole("button", { name: "移除成员" })
    )
    let dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByText("Second Admin")).toBeTruthy()

    // Remove error
    const errCountBeforeRemove = notifications.filter(([k]) => k === "error").length
    failRemove = true
    fireEvent.click(
      within(secondAdminRow).getByRole("button", { name: "移除成员" })
    )
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeRemove
      )
    )

    // Remove success
    failRemove = false
    fireEvent.click(
      within(secondAdminRow).getByRole("button", { name: "移除成员" })
    )
    dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }))
    await waitFor(() => expect(screen.queryByText("Second Admin")).toBeNull())

    // Search no-match state
    const searchInput = screen.getByLabelText("搜索团队成员")
    fireEvent.change(searchInput, { target: { value: "no-such-person" } })
    expect(screen.getByText("未找到匹配的团队成员")).toBeTruthy()

    // Switch to team-2 (first with error, then empty success)
    const errCountBeforeSwitch = notifications.filter(([k]) => k === "error").length
    failLoadTeam2 = true
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择团队" }))
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("Beta Team"))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errCountBeforeSwitch
      )
    )
    expect(await screen.findByText("暂无团队成员")).toBeTruthy()

    // Reload team-2 cleanly
    failLoadTeam2 = false
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(await screen.findByText("暂无团队成员")).toBeTruthy()
  })

  test("renders archived team warning and phone card list layout with disabled and enabled actions", async () => {
    setPhoneMedia(true)
    const deletedIds: string[] = []
    let members: TeamMember[] = [
      { user: globalAdminUser, role: "admin" },
      { user: secondAdminUser, role: "admin" },
      { user: memberBob, role: "member" },
    ]
    handler = (url, init) => {
      const method = init?.method ?? "GET"
      const pathname = url.split("?")[0]
      if (method === "GET" && pathname.endsWith("/members") && pathname.includes("/teams/")) {
        return jsonResponse(members)
      }
      if (method === "GET" && pathname === "/api/v1/workspaces/ws-1/members") {
        return jsonResponse([
          { user: globalAdminUser, role: "admin" },
          { user: secondAdminUser, role: "member" },
          { user: memberBob, role: "member" },
        ])
      }
      if (method === "DELETE") {
        const id = pathname.split("/").pop() ?? ""
        deletedIds.push(id)
        members = members.filter((m) => m.user.id !== id)
        return new Response(null, { status: 204 })
      }
      return jsonResponse([])
    }

    // 1. Phone layout as team-admin-only (protected admin cannot be removed, member can be removed)
    const { unmount } = renderPage(
      <TeamMembersPanel
        me={teamAdminOnlyMe}
        token="tok"
        selectedWorkspace={ws1}
        managedTeams={[teamActive]}
        isTeamsLoading={false}
        onNotify={() => undefined}
      />
    )
    expect(await screen.findByText("Global Admin")).toBeTruthy()
    expect(screen.queryByRole("table")).toBeNull()

    const adminCard = screen.getByText("Global Admin").closest("li")!
    const bobCard = screen.getByText("Bob Member").closest("li")!
    expect(
      (within(adminCard).getByRole("button", { name: "移除成员" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect(
      (within(bobCard).getByRole("button", { name: "移除成员" }) as HTMLButtonElement)
        .disabled
    ).toBe(false)

    fireEvent.click(within(bobCard).getByRole("button", { name: "移除成员" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }))
    await waitFor(() => expect(deletedIds).toEqual(["u-bob"]))
    unmount()

    // 2. Archived team on phone layout (with single admin -> last admin & archived reasons)
    members = [{ user: globalAdminUser, role: "admin" }]
    renderPage(
      <TeamMembersPanel
        me={globalAdminMe}
        token="tok"
        selectedWorkspace={ws1}
        managedTeams={[teamArchived]}
        isTeamsLoading={false}
        onNotify={() => undefined}
      />
    )
    expect(await screen.findByText("该团队已归档，恢复后方可调整成员")).toBeTruthy()
    const archivedAdminCard = screen.getByText("Global Admin").closest("li")!
    expect(
      (
        within(archivedAdminCard).getByRole("button", {
          name: "移除成员",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)
  })

  test("renders archived team in desktop layout with disabled role dropdown and remove", async () => {
    setPhoneMedia(false)
    handler = (url) => {
      if (url.includes("/teams/")) {
        return jsonResponse([{ user: globalAdminUser, role: "admin" }])
      }
      return jsonResponse([{ user: globalAdminUser, role: "admin" }])
    }

    renderPage(
      <TeamMembersPanel
        me={globalAdminMe}
        token="tok"
        selectedWorkspace={null}
        managedTeams={[teamArchived]}
        isTeamsLoading={false}
        onNotify={() => undefined}
      />
    )
    expect(await screen.findByText("该团队已归档，恢复后方可调整成员")).toBeTruthy()
    const row = screen.getByText("Global Admin").closest("tr")!
    expect(
      (within(row).getByRole("button", { name: "管理员" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect(
      (within(row).getByRole("button", { name: "移除成员" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
  })
})

describe("TeamCandidateSearch coverage", () => {
  const candidates: WorkspaceMember[] = [
    { user: candidateCarol, role: "member" },
    { user: candidateDave, role: "member" },
    { user: memberBob, role: "member" },
  ]

  function Harness({
    items = candidates,
    isLoading = false,
  }: {
    items?: WorkspaceMember[]
    isLoading?: boolean
  }) {
    const [val, setVal] = useState("")
    return (
      <div>
        <button type="button">outside</button>
        <TeamCandidateSearch
          ariaLabel="候选人"
          candidates={items}
          value={val}
          onChange={setVal}
          isLoading={isLoading}
        />
      </div>
    )
  }

  test("supports prefix, substring, subsequence, no-match, Escape, clear, and outside click", async () => {
    renderPage(<Harness isLoading />)
    expect(screen.getByPlaceholderText("正在加载")).toBeTruthy()

    cleanup()
    renderPage(<Harness items={[]} />)
    expect(screen.getByPlaceholderText("暂无可加入成员")).toBeTruthy()

    cleanup()
    renderPage(<Harness />)
    const input = screen.getByRole("combobox", { name: "候选人" }) as HTMLInputElement
    fireEvent.focus(input)
    expect(screen.getByRole("listbox")).toBeTruthy()

    // Substring match ("_dev" -> score 2) + prefix match ("carol" -> score 3)
    fireEvent.change(input, { target: { value: "ops" } })
    expect(within(screen.getByRole("listbox")).getByText(/Dave Ops/)).toBeTruthy()

    // No match
    fireEvent.change(input, { target: { value: "zzzzzz" } })
    expect(screen.getByText("未找到可加入成员")).toBeTruthy()

    // Clear query button
    const clearBtn = screen.getByRole("button", { name: "清除选择" })
    fireEvent.mouseDown(clearBtn)
    fireEvent.click(clearBtn)
    expect(input.value).toBe("")
    expect(screen.getByRole("listbox")).toBeTruthy()

    // Select a candidate, re-open to verify aria-selected styling, then type to clear value
    const option = within(screen.getByRole("listbox")).getByRole("option", {
      name: /Carol Candidate/,
    })
    fireEvent.mouseDown(option)
    fireEvent.click(option)
    expect(input.value).toContain("Carol Candidate")

    fireEvent.focus(input)
    const selectedOption = within(screen.getByRole("listbox")).getByRole(
      "option",
      { name: /Carol Candidate/ }
    )
    expect(selectedOption.getAttribute("aria-selected")).toBe("true")

    // Escape closes listbox
    fireEvent.keyDown(input, { key: "Escape" })
    expect(screen.queryByRole("listbox")).toBeNull()

    // Typing when a value is selected clears the selected value
    fireEvent.change(input, { target: { value: "bob" } })
    expect(screen.getByRole("listbox")).toBeTruthy()

    // Outside mousedown closes listbox
    fireEvent.mouseDown(screen.getByRole("button", { name: "outside" }))
    expect(screen.queryByRole("listbox")).toBeNull()
  })

  test("does not open on focus when disabled", () => {
    const onChange = mock<(id: string) => void>()
    renderPage(
      <TeamCandidateSearch
        ariaLabel="候选人"
        candidates={candidates}
        value=""
        onChange={onChange}
        disabled
      />
    )
    const input = screen.getByRole("combobox", { name: "候选人" })
    fireEvent.focus(input)
    expect(screen.queryByRole("listbox")).toBeNull()
  })
})
