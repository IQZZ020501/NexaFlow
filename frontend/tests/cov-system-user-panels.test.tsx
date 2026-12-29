/* @jsxImportSource react */
/**
 * Targeted DOM coverage for GlobalUsersPanel (phone), WorkspaceUsersPanel (phone & edit),
 * UserEditDialog / UserPasswordDialog / CreatedUserPasswordDialog,
 * AddMemberSection / MemberList, TeamMembersDialog / WorkspaceMembersDialog,
 * and EditWorkspaceDialog / EditTeamDialog.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { useState } from "react"

import { GlobalUsersPanel } from "@/components/system/panels/global-users-panel"
import { WorkspaceUsersPanel } from "@/components/system/panels/workspace-users-panel"
import {
  CreatedUserPasswordDialog,
  EditUserDialog,
  UserPasswordDialog,
} from "@/components/system/dialogs/user-dialogs"
import {
  EditTeamDialog,
  EditWorkspaceDialog,
} from "@/components/system/dialogs/scope-dialogs"
import {
  AddMemberSection,
  MemberList,
} from "@/components/system/dialogs/member-sections"
import { TeamMembersDialog } from "@/components/system/dialogs/team-members-dialog"
import { WorkspaceMembersDialog } from "@/components/system/dialogs/workspace-members-dialog"
import type { MeResponse, User } from "@/lib/api/auth"
import type {
  RoleAssignmentValue,
  ScopeEditForm,
  Team,
  TeamMember,
  UserForm,
  UserPasswordForm,
  Workspace,
  WorkspaceMember,
} from "@/lib/api/system"
import {
  cleanup,
  fireEvent,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
  within,
} from "./helpers/dom"

mockUseSession()
mockNextNavigation()

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "u-1",
    username: "alice",
    email: "alice@app.local",
    name: "Alice",
    is_global_admin: false,
    must_change_password: false,
    is_active: true,
    created_at: "2026-08-01T00:00:00Z",
    workspaces: [
      { id: "ws-1", name: "Workspace A", is_default: false, role: "admin" },
    ],
    teams: [
      {
        id: "t-1",
        workspace_id: "ws-1",
        name: "Core",
        is_default: false,
        role: "admin",
      },
      {
        id: "t-2",
        workspace_id: "ws-1",
        name: "QA",
        is_default: false,
        role: "member",
      },
    ],
    ...overrides,
  }
}

const ws1: Workspace = {
  id: "ws-1",
  name: "Workspace A",
  description: "Desc A",
  status: "active",
  is_default: false,
}

const ws2: Workspace = {
  id: "ws-2",
  name: "Workspace B",
  description: "Desc B",
  status: "active",
  is_default: false,
}

const team1: Team = {
  id: "t-1",
  workspace_id: "ws-1",
  name: "Core",
  description: "Core desc",
  status: "active",
  is_default: false,
}

const team2: Team = {
  id: "t-2",
  workspace_id: "ws-1",
  name: "QA",
  description: "",
  status: "active",
  is_default: false,
}

const activeAdmin = makeUser({ id: "u-1", name: "Alice Admin", is_global_admin: true })
const activeMember = makeUser({
  id: "u-2",
  username: "bob",
  email: "bob@app.local",
  name: "Bob Member",
  teams: [],
})
const inactiveUser = makeUser({
  id: "u-3",
  username: "carol",
  email: "carol@app.local",
  name: "Carol Off",
  is_active: false,
  workspaces: [],
  teams: [],
})

const me: MeResponse = {
  user: activeAdmin,
  memberships: [{ workspace_id: "ws-1", role: "admin" }],
}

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
})

afterEach(() => {
  cleanup()
  window.matchMedia = originalMatchMedia
})

describe("GlobalUsersPanel phone layout", () => {
  test("renders phone cards for active/inactive users and empty filtered state", async () => {
    setPhoneMedia(true)
    const onEdit = mock<(u: User) => void>()
    const onPwd = mock<(u: User) => void>()
    const onToggle = mock<(u: User) => void>()
    const onDelete = mock<(u: User) => void>()

    renderPage(
      <GlobalUsersPanel
        me={me}
        users={[activeAdmin, activeMember, inactiveUser]}
        filteredUsers={[activeAdmin, activeMember, inactiveUser]}
        workspaces={[ws1]}
        isUsersLoading={false}
        userSearch=""
        setUserSearch={() => undefined}
        userStatusFilter="all"
        setUserStatusFilter={() => undefined}
        userRoleFilter="all"
        setUserRoleFilter={() => undefined}
        userWorkspaceFilter="all"
        setUserWorkspaceFilter={() => undefined}
        locale="zh-CN"
        handleOpenCreateUser={() => undefined}
        handleToggleUser={onToggle}
        handleOpenEditUser={onEdit}
        handleOpenUserPasswordDialog={onPwd}
        handleDeleteUser={onDelete}
      />
    )

    expect(screen.queryByRole("table")).toBeNull()
    expect(screen.getByText("Alice Admin")).toBeTruthy()
    expect(screen.getByText("Carol Off")).toBeTruthy()
    expect(screen.getByText("已停用")).toBeTruthy()

    const bobCard = screen.getByText("Bob Member").closest("li")!
    expect(within(bobCard).getByText("2026/08/01 08:00")).toBeTruthy()
    fireEvent.click(within(bobCard).getByRole("button", { name: "编辑用户" }))
    expect(onEdit).toHaveBeenCalledWith(activeMember)

    fireEvent.click(within(bobCard).getByRole("button", { name: "修改密码" }))
    expect(onPwd).toHaveBeenCalledWith(activeMember)

    fireEvent.pointerDown(
      within(bobCard).getByRole("button", { name: "操作 Bob Member" })
    )
    const menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("停用"))
    expect(onToggle).toHaveBeenCalledWith(activeMember)

    // Empty filtered list in phone layout
    cleanup()
    renderPage(
      <GlobalUsersPanel
        me={me}
        users={[activeAdmin]}
        filteredUsers={[]}
        workspaces={[ws1]}
        isUsersLoading={false}
        userSearch="nomatch"
        setUserSearch={() => undefined}
        userStatusFilter="all"
        setUserStatusFilter={() => undefined}
        userRoleFilter="all"
        setUserRoleFilter={() => undefined}
        userWorkspaceFilter="all"
        setUserWorkspaceFilter={() => undefined}
        locale="zh-CN"
        handleOpenCreateUser={() => undefined}
        handleToggleUser={onToggle}
        handleOpenEditUser={onEdit}
        handleOpenUserPasswordDialog={onPwd}
        handleDeleteUser={onDelete}
      />
    )
    expect(screen.getByText("没有匹配的用户")).toBeTruthy()
  })
})

describe("WorkspaceUsersPanel phone layout & desktop edit action", () => {
  const members: WorkspaceMember[] = [
    { user: activeAdmin, role: "admin" },
    { user: inactiveUser, role: "member" },
  ]

  test("renders desktop edit action, team formatting, and inactive/admin filters", async () => {
    setPhoneMedia(false)
    const onEdit = mock<(m: WorkspaceMember) => void>()

    renderPage(
      <WorkspaceUsersPanel
        selectedWorkspace={ws1}
        selectedWorkspaceId="ws-1"
        workspaceMembers={members}
        isWorkspaceMembersLoading={false}
        locale="zh-CN"
        handleOpenCreateUser={() => undefined}
        handleOpenWorkspaceMembers={() => undefined}
        handleOpenEditUser={onEdit}
      />
    )

    // Team summary shows admin tag and plain team name
    expect(screen.getByText("Core (管理员), QA")).toBeTruthy()

    const editBtns = screen.getAllByRole("button", { name: "编辑用户" })
    fireEvent.click(editBtns[0]!)
    expect(onEdit).toHaveBeenCalledWith(members[0])

    // Filter by inactive status -> hits statusFilter === "inactive"
    fireEvent.pointerDown(screen.getByLabelText("筛选用户状态"))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("已停用"))
    expect(screen.getByText("Carol Off")).toBeTruthy()
    expect(screen.queryByText("Alice Admin")).toBeNull()

    // Reset status to all, filter by role admin -> hits roleFilter === "admin"
    fireEvent.pointerDown(screen.getByLabelText("筛选用户状态"))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("全部状态"))
    fireEvent.pointerDown(screen.getByLabelText("筛选用户角色"))
    fireEvent.click(within(await screen.findByRole("menu")).getByText("管理员"))
    expect(screen.getByText("Alice Admin")).toBeTruthy()
    expect(screen.queryByText("Carol Off")).toBeNull()
  })

  test("renders phone cards with edit buttons and empty filtered state", () => {
    setPhoneMedia(true)
    const onEdit = mock<(m: WorkspaceMember) => void>()

    renderPage(
      <WorkspaceUsersPanel
        selectedWorkspace={ws1}
        selectedWorkspaceId="ws-1"
        workspaceMembers={members}
        isWorkspaceMembersLoading={false}
        locale="zh-CN"
        handleOpenCreateUser={() => undefined}
        handleOpenWorkspaceMembers={() => undefined}
        handleOpenEditUser={onEdit}
      />
    )

    expect(screen.queryByRole("table")).toBeNull()
    expect(screen.getByText("Alice Admin")).toBeTruthy()
    expect(screen.getByText("Carol Off")).toBeTruthy()

    const aliceCard = screen.getByText("Alice Admin").closest("li")!
    expect(within(aliceCard).getByText("2026/08/01 08:00")).toBeTruthy()
    fireEvent.click(within(aliceCard).getByRole("button", { name: "编辑用户" }))
    expect(onEdit).toHaveBeenCalledWith(members[0])

    // Filter to empty in phone layout
    fireEvent.change(screen.getByPlaceholderText("搜索姓名、账号、邮箱"), {
      target: { value: "does-not-exist" },
    })
    expect(screen.getByText("没有匹配的用户")).toBeTruthy()
  })
})

describe("UserEditDialog, UserPasswordDialog, and CreatedUserPasswordDialog coverage", () => {
  test("UserEditDialog workspace mode and global role editor branches", async () => {
    function EditHarness({
      initial,
      useCustomWorkspaceHandler,
      roleTeams = [team1, team2],
      isRoleTeamsLoading = false,
      initialWorkspaceRoles = { "ws-1": "none" as RoleAssignmentValue },
    }: {
      initial: UserForm
      useCustomWorkspaceHandler?: boolean
      roleTeams?: Team[]
      isRoleTeamsLoading?: boolean
      initialWorkspaceRoles?: Record<string, RoleAssignmentValue>
    }) {
      const [form, setForm] = useState<UserForm | null>(initial)
      const [wsChanges, setWsChanges] = useState<string[]>([])
      return (
        <>
          <span data-testid="ws-changes">{wsChanges.join(",")}</span>
          <EditUserDialog
            userForm={form}
            setUserForm={setForm}
            canManageGlobalAdmin
            isSavingUser={false}
            handleUpdateUser={(e) => e.preventDefault()}
            activeWorkspaces={[ws1, ws2]}
            roleTeams={roleTeams}
            isRoleTeamsLoading={isRoleTeamsLoading}
            initialWorkspaceRoles={initialWorkspaceRoles}
            onRoleWorkspaceChange={
              useCustomWorkspaceHandler
                ? (id) => {
                    setWsChanges((prev) => [...prev, id])
                    setForm((cur: UserForm | null) =>
                      cur ? { ...cur, roleWorkspaceId: id } : cur
                    )
                  }
                : undefined
            }
          />
        </>
      )
    }

    // 1. Global mode with roleWorkspaceId & workspaceRoles, no custom handler
    const { unmount } = renderPage(
      <EditHarness
        initial={{
          id: "u-2",
          username: "bob",
          email: "bob@app.local",
          name: "Bob",
          isGlobalAdmin: false,
          isActive: false,
          mode: "global",
          roleWorkspaceId: "ws-1",
          workspaceRoles: { "ws-1": "none", "ws-2": "member" },
          teamRoles: { "t-1": "member" },
        }}
      />
    )
    expect(
      screen.getByText("停用用户无法加入新工作空间或团队")
    ).toBeTruthy()
    expect(
      screen.getByText("先将该用户加入此工作空间后可分配团队角色")
    ).toBeTruthy()

    // Change target workspace without custom handler -> hits inline setUserForm branch
    fireEvent.pointerDown(screen.getByRole("button", { name: "目标工作空间" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Workspace B")
    )
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "工作空间角色" })).toBeTruthy()
    )

    // Change workspace role -> hits workspaceRoles onChange
    fireEvent.pointerDown(screen.getByRole("button", { name: "工作空间角色" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("工作空间管理员")
    )

    // Change team role -> hits teamRoles onChange
    fireEvent.pointerDown(screen.getByRole("button", { name: "Core 角色" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("团队管理员")
    )

    // Close via cancel button
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    unmount()

    // 2. Global mode with custom onRoleWorkspaceChange + loading teams
    const { unmount: unmount2 } = renderPage(
      <EditHarness
        useCustomWorkspaceHandler
        isRoleTeamsLoading
        initial={{
          id: "u-2",
          username: "bob",
          email: "bob@app.local",
          name: "Bob",
          isGlobalAdmin: false,
          isActive: true,
          mode: "global",
          roleWorkspaceId: "ws-1",
          workspaceRoles: { "ws-1": "member", "ws-2": "member" },
          teamRoles: {},
        }}
      />
    )
    expect(document.querySelector(".animate-spin")).toBeTruthy()
    fireEvent.pointerDown(screen.getByRole("button", { name: "目标工作空间" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Workspace B")
    )
    expect(screen.getByTestId("ws-changes").textContent).toBe("ws-2")
    unmount2()

    // 3. Workspace mode with empty teams
    renderPage(
      <EditHarness
        roleTeams={[]}
        initial={{
          id: "u-2",
          username: "bob",
          email: "bob@app.local",
          name: "Bob",
          isGlobalAdmin: false,
          isActive: true,
          mode: "workspace",
          roleWorkspaceId: "ws-1",
          teamRoles: {},
        }}
      />
    )
    expect(screen.getByText("管理用户在该工作空间下的团队角色")).toBeTruthy()
    expect(screen.getByText("该工作空间下暂无团队")).toBeTruthy()
  })

  test("UserPasswordDialog null form & CreatedUserPasswordDialog escape/close", () => {
    const setPwd = mock<React.Dispatch<React.SetStateAction<UserPasswordForm | null>>>()
    renderPage(
      <UserPasswordDialog
        userPasswordForm={null}
        setUserPasswordForm={setPwd}
        isChangingUserPassword={false}
        handleChangeUserPassword={(e) => e.preventDefault()}
      />
    )
    expect(screen.queryByRole("dialog")).toBeNull()

    const onClose = mock<() => void>()
    renderPage(
      <CreatedUserPasswordDialog
        credentials={{
          name: "New User",
          username: "newu",
          email: "newu@app.local",
          initialPassword: "NexaFlow@123..",
        }}
        onClose={onClose}
      />
    )
    const dialog = screen.getByRole("dialog")
    fireEvent.keyDown(dialog, { key: "Escape" })
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "我已保存，关闭" }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe("Member sections, member dialogs, and scope edit dialogs coverage", () => {
  test("AddMemberSection role dropdown & MemberList workspace protected admin hint", async () => {
    const onAdd = mock<(id: string, role: string) => Promise<void>>(async () => undefined)
    renderPage(
      <>
        <AddMemberSection
          scope="team"
          isLoading={false}
          isMutating={false}
          canManageAdmins
          onAddMember={onAdd}
        >
          {(value, onChange) => (
            <button type="button" onClick={() => onChange(value ? "" : "u-9")}>
              toggle-candidate
            </button>
          )}
        </AddMemberSection>
        <MemberList
          scope="workspace"
          members={[
            { user: activeAdmin, role: "admin" },
            { user: activeMember, role: "admin" },
          ]}
          isLoading={false}
          isMutating={false}
          canManageAdmins={false}
          onUpdateMemberRole={async () => undefined}
          onRemoveMember={async () => undefined}
        />
      </>
    )

    fireEvent.click(screen.getByRole("button", { name: "toggle-candidate" }))
    const roleBtn = document.getElementById("teamMemberRole")!
    fireEvent.pointerDown(roleBtn)
    let menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("管理员"))
    fireEvent.pointerDown(roleBtn)
    menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByText("成员"))
    fireEvent.click(screen.getByRole("button", { name: "添加成员" }))
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("u-9", "member"))

    // Workspace protected admin hint (line 172)
    const removeBtns = screen.getAllByRole("button", { name: "移除成员" })
    expect(removeBtns[0]?.getAttribute("title")).toBe(
      "只有系统管理员可以管理工作空间管理员"
    )
  })

  test("TeamMembersDialog and WorkspaceMembersDialog ignore dropdown outside interaction", () => {
    const setTeam = mock<React.Dispatch<React.SetStateAction<Team | null>>>()
    const setWs = mock<React.Dispatch<React.SetStateAction<Workspace | null>>>()

    renderPage(
      <>
        <div data-slot="dropdown-menu-content">
          <button type="button">menu-outside</button>
        </div>
        <TeamMembersDialog
          team={team1}
          setTeam={setTeam}
          members={[{ user: activeAdmin, role: "admin" }] as TeamMember[]}
          workspaceMembers={[{ user: activeMember, role: "member" }]}
          isLoading={false}
          isMutating={false}
          canManageTeamAdmins
          onAddMember={async () => undefined}
          onUpdateMemberRole={async () => undefined}
          onRemoveMember={async () => undefined}
        />
      </>
    )
    const outsideTeamBtn = document.querySelector(
      '[data-slot="dropdown-menu-content"] button'
    )!
    fireEvent.pointerDown(outsideTeamBtn)
    expect(setTeam).not.toHaveBeenCalled()

    cleanup()

    renderPage(
      <>
        <div data-slot="dropdown-menu-content">
          <button type="button">menu-outside-ws</button>
        </div>
        <WorkspaceMembersDialog
          workspace={ws1}
          setWorkspace={setWs}
          members={[{ user: activeAdmin, role: "admin" }]}
          users={[activeAdmin, activeMember]}
          isLoading={false}
          isCandidatesLoading={false}
          isMutating={false}
          canAddMembers
          canManageAdmins
          onAddMember={async () => undefined}
          onUpdateMemberRole={async () => undefined}
          onRemoveMember={async () => undefined}
        />
      </>
    )
    const outsideWsBtn = document.querySelector(
      '[data-slot="dropdown-menu-content"] button'
    )!
    fireEvent.pointerDown(outsideWsBtn)
    expect(setWs).not.toHaveBeenCalled()
  })

  test("EditWorkspaceDialog and EditTeamDialog update name and description inputs", () => {
    function ScopeHarness() {
      const [wsForm, setWsForm] = useState<ScopeEditForm | null>({
        id: "ws-1",
        name: "Old WS",
        description: "Old Desc",
      })
      const [teamForm, setTeamForm] = useState<ScopeEditForm | null>({
        id: "t-1",
        name: "Old Team",
        description: "Old Team Desc",
      })
      return (
        <>
          <EditWorkspaceDialog
            workspaceEditForm={wsForm}
            setWorkspaceEditForm={setWsForm}
            isSavingWorkspace={false}
            handleUpdateWorkspace={(e) => e.preventDefault()}
          />
          <EditTeamDialog
            teamEditForm={teamForm}
            setTeamEditForm={setTeamForm}
            selectedWorkspace={ws1}
            selectedWorkspaceId="ws-1"
            isSavingTeam={false}
            handleUpdateTeam={(e) => e.preventDefault()}
          />
        </>
      )
    }

    renderPage(<ScopeHarness />)
    const wsName = document.getElementById("editWorkspaceName") as HTMLInputElement
    const wsDesc = document.getElementById("editWorkspaceDescription") as HTMLInputElement
    fireEvent.change(wsName, { target: { value: "New WS" } })
    fireEvent.change(wsDesc, { target: { value: "New Desc" } })
    expect(wsName.value).toBe("New WS")
    expect(wsDesc.value).toBe("New Desc")

    const teamName = document.getElementById("editTeamName") as HTMLInputElement
    const teamDesc = document.getElementById("editTeamDescription") as HTMLInputElement
    fireEvent.change(teamName, { target: { value: "New Team" } })
    fireEvent.change(teamDesc, { target: { value: "New Team Desc" } })
    expect(teamName.value).toBe("New Team")
    expect(teamDesc.value).toBe("New Team Desc")
  })
})
