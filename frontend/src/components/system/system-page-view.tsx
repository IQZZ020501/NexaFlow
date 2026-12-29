import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import {
  ActivityIcon,
  KeyRoundIcon,
  LogInIcon,
  MailIcon,
  ShieldCheckIcon,
  ShieldIcon,
} from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import type {
  AuditLog,
  CreatedUserCredentials,
  MeResponse,
  Team,
  User,
  Workspace,
  WorkspaceMember,
} from "@/lib/api/system"
import { Button } from "@/components/ui/button"
import { useMediaQuery } from "@/lib/use-media-query"
import { navigateTabs } from "@/lib/tab-navigation"
import { cn } from "@/lib/utils"
import { managementAccess, type SystemTab, type SystemTabChange } from "./system-navigation"
import { SystemPanel } from "./system-panel"
import { OperationsPanel } from "./panels/operations-panel"
import { SecurityPanel } from "./panels/security-panel"
import { GovernancePanel } from "./panels/governance-panel"
import { SecurityCenter } from "./security-center"
import { EnterpriseIdentityPage } from "./enterprise-identity-page"
import { SmtpSettingsPage } from "./smtp-settings-page"
import {
  CreateTeamDialog,
  CreateWorkspaceDialog,
  EditTeamDialog,
  EditWorkspaceDialog,
} from "@/components/system/dialogs/scope-dialogs"
import {
  CreatedUserPasswordDialog,
  CreateUserDialog,
  EditUserDialog,
  UserPasswordDialog,
} from "@/components/system/dialogs/user-dialogs"
import { TeamMembersDialog } from "@/components/system/dialogs/team-members-dialog"
import { WorkspaceMembersDialog } from "@/components/system/dialogs/workspace-members-dialog"
import { AuditPanel } from "@/components/system/panels/audit-panel"
import { GlobalUsersPanel } from "@/components/system/panels/global-users-panel"
import { TeamMembersPanel } from "@/components/system/panels/team-members-panel"
import { TeamsPanel } from "@/components/system/panels/teams-panel"
import { WorkspacesPanel } from "@/components/system/panels/workspaces-panel"
import { WorkspaceUsersPanel } from "@/components/system/panels/workspace-users-panel"
import type { AppNotification } from "@/lib/notifications"
import {
  UserMemoryPage,
  type UserMemoryPageState,
} from "@/components/agents/agent-memory-page"
import {
  ResourcePermissionNavGroup,
  ResourcePermissionsPage,
  type ResourcePermissionPageType,
} from "@/components/system/resource-permissions-page"
import type {
  RoleAssignmentValue,
  ScopeEditForm,
  TeamForm,
  UserCreateForm,
  UserForm,
  UserPasswordForm,
  UserRoleFilter,
  UserStatusFilter,
  WorkspaceForm,
} from "@/lib/api/system"

type SystemTabItem = {
  key: SystemTab
  label: string
  icon: React.ElementType
}

type SystemPageViewProps = {
  activeSystemTab: SystemTab
  systemTabs: SystemTabItem[]
  onSystemTabChange: SystemTabChange
  resourcePermissionType: ResourcePermissionPageType
  me: MeResponse
  workspaces: Workspace[]
  selectedWorkspaceId: string | null
  canCreateWorkspace: boolean
  onSelectWorkspace: (workspaceId: string) => void
  setIsWorkspaceDialogOpen: React.Dispatch<React.SetStateAction<boolean>>
  handleOpenCreateWorkspace: () => void
  handleOpenWorkspaceMembers: (workspace: Workspace) => void
  handleOpenEditWorkspace: (workspace: Workspace) => void
  handleArchiveWorkspace: (workspace: Workspace) => void | Promise<void>
  handleDeleteWorkspace: (workspace: Workspace) => void | Promise<void>
  selectedWorkspace: Workspace | null
  teams: Team[]
  managedTeams: Team[]
  isTeamsLoading: boolean
  token: AccessToken
  onNotify: (kind: AppNotification["kind"], message: string) => void
  canCreateTeam: boolean
  canManageWorkspace: boolean
  canManageTeamMembers: (team: Team) => boolean
  handleOpenCreateTeam: () => void
  handleOpenTeamMembers: (team: Team) => void
  handleOpenEditTeam: (team: Team) => void
  handleArchiveTeam: (team: Team) => void | Promise<void>
  handleDeleteTeam: (team: Team) => void | Promise<void>
  users: User[]
  filteredUsers: User[]
  isUsersLoading: boolean
  userListError: string | null
  isRetryingUsers: boolean
  onRetryUsers: () => void
  userSearch: string
  setUserSearch: React.Dispatch<React.SetStateAction<string>>
  userStatusFilter: UserStatusFilter
  setUserStatusFilter: React.Dispatch<React.SetStateAction<UserStatusFilter>>
  userRoleFilter: UserRoleFilter
  setUserRoleFilter: React.Dispatch<React.SetStateAction<UserRoleFilter>>
  userWorkspaceFilter: string
  setUserWorkspaceFilter: React.Dispatch<React.SetStateAction<string>>
  locale: string
  handleOpenCreateUser: () => void
  handleToggleUser: (user: User) => void | Promise<void>
  handleOpenEditUser: (user: User) => void
  handleOpenEditWorkspaceMember?: (member: WorkspaceMember) => void
  handleOpenUserPasswordDialog: (user: User) => void
  handleDeleteUser: (user: User) => void | Promise<void>
  workspaceMembers: WorkspaceMember[]
  isWorkspaceMembersLoading: boolean
  auditLogs: AuditLog[]
  auditError: string | null
  isAuditLoading: boolean
  hasLoadedAuditLogs?: boolean
  auditSearch?: string
  setAuditSearch?: (value: string) => void
  auditAction?: string
  setAuditAction?: (value: string) => void
  onRefresh?: () => void
  hasMore?: boolean
  total?: number
  page?: number
  pageSize?: import("@/components/system/pagination-footer").SystemPageSize
  onPageChange?: (page: number) => void
  onPageSizeChange?: (pageSize: import("@/components/system/pagination-footer").SystemPageSize) => void
  workspaceScope?: string | null
  /** Loads every matching audit log for the CSV export. */
  loadAll?: () => Promise<AuditLog[]>
  auditRetentionDays?: number | null
  isAuditRetentionLoading?: boolean
  isSavingAuditRetention?: boolean
  onSaveAuditRetention?: (retentionDays: number | null) => Promise<void> | void
  workspaceEditForm: ScopeEditForm | null
  setWorkspaceEditForm: React.Dispatch<
    React.SetStateAction<ScopeEditForm | null>
  >
  isSavingWorkspace: boolean
  handleUpdateWorkspace: React.FormEventHandler<HTMLFormElement>
  teamEditForm: ScopeEditForm | null
  setTeamEditForm: React.Dispatch<React.SetStateAction<ScopeEditForm | null>>
  isSavingTeam: boolean
  handleUpdateTeam: React.FormEventHandler<HTMLFormElement>
  isUserCreateDialogOpen: boolean
  setIsUserCreateDialogOpen: React.Dispatch<React.SetStateAction<boolean>>
  userCreateForm: UserCreateForm
  setUserCreateForm: React.Dispatch<React.SetStateAction<UserCreateForm>>
  userCreateWorkspace: Workspace | null
  userCreateTeams: Team[]
  isUserCreateTeamsLoading: boolean
  activeWorkspaces: Workspace[]
  createUserError?: string | null
  isCreatingUser: boolean
  handleCreateUser: React.FormEventHandler<HTMLFormElement>
  handleUserCreateWorkspaceChange: (workspaceId: string) => void
  createdUserCredentials?: CreatedUserCredentials | null
  onCloseCreatedUserCredentials?: () => void
  userForm: UserForm | null
  setUserForm: React.Dispatch<React.SetStateAction<UserForm | null>>
  canManageGlobalAdmin: boolean
  isSavingUser: boolean
  handleUpdateUser: React.FormEventHandler<HTMLFormElement>
  editUserRoleTeams?: Team[]
  isEditUserRoleTeamsLoading?: boolean
  initialEditUserWorkspaceRoles?: Record<string, RoleAssignmentValue>
  onEditUserRoleWorkspaceChange?: (workspaceId: string) => void
  userPasswordForm: UserPasswordForm | null
  setUserPasswordForm: React.Dispatch<
    React.SetStateAction<UserPasswordForm | null>
  >
  isChangingUserPassword: boolean
  handleChangeUserPassword: React.FormEventHandler<HTMLFormElement>
  isWorkspaceDialogOpen: boolean
  workspaceForm: WorkspaceForm
  setWorkspaceForm: React.Dispatch<React.SetStateAction<WorkspaceForm>>
  isCreatingWorkspace: boolean
  handleCreateWorkspace: React.FormEventHandler<HTMLFormElement>
  isTeamDialogOpen: boolean
  setIsTeamDialogOpen: React.Dispatch<React.SetStateAction<boolean>>
  teamWorkspace: Workspace | null
  manageableWorkspaces: Workspace[]
  teamForm: TeamForm
  setTeamForm: React.Dispatch<React.SetStateAction<TeamForm>>
  isCreatingTeam: boolean
  handleCreateTeam: React.FormEventHandler<HTMLFormElement>
  teamAdminCandidates: WorkspaceMember[]
  isTeamAdminCandidatesLoading: boolean
  handleTeamWorkspaceChange: (workspaceId: string) => void
  workspaceMembersDialogProps: React.ComponentProps<
    typeof WorkspaceMembersDialog
  >
  teamMembersDialogProps: React.ComponentProps<typeof TeamMembersDialog>
}

/**
 * Renders the system-management interface with permission-aware navigation, panels, and dialogs.
 *
 * @returns The system-management interface.
 */
export function SystemPageView({
  activeSystemTab,
  systemTabs,
  onSystemTabChange,
  resourcePermissionType,
  me,
  workspaces,
  selectedWorkspaceId,
  canCreateWorkspace,
  onSelectWorkspace,
  setIsWorkspaceDialogOpen,
  handleOpenCreateWorkspace,
  handleOpenWorkspaceMembers,
  handleOpenEditWorkspace,
  handleArchiveWorkspace,
  handleDeleteWorkspace,
  selectedWorkspace,
  teams,
  managedTeams,
  isTeamsLoading,
  token,
  onNotify,
  canCreateTeam,
  canManageWorkspace,
  canManageTeamMembers,
  handleOpenCreateTeam,
  handleOpenTeamMembers,
  handleOpenEditTeam,
  handleArchiveTeam,
  handleDeleteTeam,
  users,
  filteredUsers,
  isUsersLoading,
  userListError,
  isRetryingUsers,
  onRetryUsers,
  userSearch,
  setUserSearch,
  userStatusFilter,
  setUserStatusFilter,
  userRoleFilter,
  setUserRoleFilter,
  userWorkspaceFilter,
  setUserWorkspaceFilter,
  locale,
  handleOpenCreateUser,
  handleToggleUser,
  handleOpenEditUser,
  handleOpenEditWorkspaceMember,
  handleOpenUserPasswordDialog,
  handleDeleteUser,
  workspaceMembers,
  isWorkspaceMembersLoading,
  auditLogs,
  auditError,
  isAuditLoading,
  hasLoadedAuditLogs,
  auditSearch = "",
  setAuditSearch = () => undefined,
  auditAction = "",
  setAuditAction = () => undefined,
  onRefresh = () => undefined,
  hasMore = false,
  total,
  page = 1,
  pageSize = 20,
  onPageChange = () => undefined,
  onPageSizeChange = () => undefined,
  workspaceScope = null,
  loadAll,
  auditRetentionDays = null,
  isAuditRetentionLoading = false,
  isSavingAuditRetention = false,
  onSaveAuditRetention,
  workspaceEditForm,
  setWorkspaceEditForm,
  isSavingWorkspace,
  handleUpdateWorkspace,
  teamEditForm,
  setTeamEditForm,
  isSavingTeam,
  handleUpdateTeam,
  isUserCreateDialogOpen,
  setIsUserCreateDialogOpen,
  userCreateForm,
  setUserCreateForm,
  userCreateWorkspace,
  userCreateTeams,
  isUserCreateTeamsLoading,
  activeWorkspaces,
  createUserError,
  isCreatingUser,
  handleCreateUser,
  handleUserCreateWorkspaceChange,
  createdUserCredentials = null,
  onCloseCreatedUserCredentials,
  userForm,
  setUserForm,
  canManageGlobalAdmin,
  isSavingUser,
  handleUpdateUser,
  editUserRoleTeams = [],
  isEditUserRoleTeamsLoading = false,
  initialEditUserWorkspaceRoles,
  onEditUserRoleWorkspaceChange,
  userPasswordForm,
  setUserPasswordForm,
  isChangingUserPassword,
  handleChangeUserPassword,
  isWorkspaceDialogOpen,
  workspaceForm,
  setWorkspaceForm,
  isCreatingWorkspace,
  handleCreateWorkspace,
  isTeamDialogOpen,
  setIsTeamDialogOpen,
  teamWorkspace,
  manageableWorkspaces,
  teamForm,
  setTeamForm,
  isCreatingTeam,
  handleCreateTeam,
  teamAdminCandidates,
  isTeamAdminCandidatesLoading,
  handleTeamWorkspaceChange,
  workspaceMembersDialogProps,
  teamMembersDialogProps,
}: SystemPageViewProps) {
  const { t } = useLanguage()
  const access = managementAccess(me)
  const managementTabs = [
    { key: "operations", label: t("系统运行"), icon: ActivityIcon },
    { key: "security-center", label: t("安全中心"), icon: ShieldIcon },
    { key: "email", label: t("SMTP 邮件"), icon: MailIcon },
    { key: "identity", label: t("企业登录"), icon: LogInIcon },
    { key: "governance", label: t("工作空间治理"), icon: ShieldCheckIcon },
    { key: "security", label: t("会话安全"), icon: KeyRoundIcon },
  ] as const
  const panelScope = JSON.stringify([
    selectedWorkspaceId,
    me.user.is_global_admin,
    me.memberships.map(({ workspace_id, role }) => [workspace_id, role]),
    me.user.teams.filter((team) => team.role === "admin").map((team) => team.id),
    workspaces.filter((workspace) => workspace.status === "active").map((workspace) => workspace.id),
  ])
  const createTeamTrigger = React.useRef<HTMLButtonElement>(null)
  const verticalTabs = useMediaQuery("(min-width: 1024px)")
  const activePrimary = systemTabs.find((tab) => tab.key === activeSystemTab)
  const activeLabel =
    activePrimary?.label ??
    managementTabs.find((tab) => tab.key === activeSystemTab)?.label ??
    t(activeSystemTab === "team-members" ? "团队成员" : "资源授权")
  const navRef = React.useRef<HTMLDivElement | null>(null)
  const [memoryPageState, setMemoryPageState] =
    React.useState<UserMemoryPageState | null>(null)
  const [hasVisitedPermissions, setHasVisitedPermissions] = React.useState(false)
  if (activeSystemTab === "permissions" && !hasVisitedPermissions) {
    setHasVisitedPermissions(true)
  }

  React.useEffect(() => {
    const nav = navRef.current
    if (!nav || verticalTabs) {
      return
    }
    const active = nav.querySelector<HTMLElement>(
      '[aria-selected="true"], [aria-current="page"]'
    )
    if (!active) {
      return
    }
    const centerActive = () => {
      const navRect = nav.getBoundingClientRect()
      const activeRect = active.getBoundingClientRect()
      const centered =
        activeRect.left - navRect.left - (navRect.width - activeRect.width) / 2
      nav.scrollTo({
        left: Math.max(0, nav.scrollLeft + centered),
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      })
    }
    centerActive()
    const observer = new ResizeObserver(centerActive)
    observer.observe(nav)
    return () => observer.disconnect()
  }, [activeSystemTab, resourcePermissionType, verticalTabs, locale])

  function handleTabClick(
    event: React.MouseEvent<HTMLAnchorElement>,
    tab: SystemTab,
    type?: ResourcePermissionPageType
  ) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) return
    event.preventDefault()
    onSystemTabChange(tab, type)
  }

  function renderTab({ key, icon: Icon, label }: SystemTabItem, primary: boolean) {
    const active = activeSystemTab === key
    return (
      <a
        key={key}
        href={`/system/${key}`}
        id={`system-tab-${key}`}
        role={primary ? "tab" : undefined}
        tabIndex={
          primary ? (key === (activePrimary ?? systemTabs[0]).key ? 0 : -1) : undefined
        }
        aria-selected={primary ? active : undefined}
        aria-current={!primary && active ? "page" : undefined}
        aria-controls={active ? `system-panel-${key}` : undefined}
        className={cn(
          "flex min-w-32 items-center gap-2 rounded-md px-3 py-1.5 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none max-lg:min-h-11 max-lg:shrink-0 max-lg:whitespace-nowrap max-sm:snap-start lg:min-w-0",
          active && "bg-foreground text-background shadow-sm hover:bg-foreground hover:text-background"
        )}
        onClick={(event) => handleTabClick(event, key)}
      >
        <Icon className="size-4 shrink-0" />
        <span>{label}</span>
      </a>
    )
  }

  return (
    <div className="grid min-w-0 gap-4 lg:h-[calc(100svh-9.25rem)] lg:min-h-0 lg:grid-cols-[240px_minmax(0,1fr)]">
      <aside className="min-w-0 lg:sticky lg:top-20 lg:h-full lg:self-start">
        <div
          ref={navRef}
          className="flex gap-1 overflow-x-auto overscroll-x-contain rounded-lg border bg-background p-1 shadow-sm max-sm:snap-x max-sm:snap-mandatory max-sm:scroll-p-1 lg:h-full lg:flex-col lg:overflow-visible"
        >
          <div
            role="tablist"
            aria-orientation={verticalTabs ? "vertical" : "horizontal"}
            aria-label={t("系统管理")}
            className="flex shrink-0 gap-1 lg:flex-col"
            onKeyDown={navigateTabs}
          >
            {systemTabs.map((tab) => renderTab(tab, true))}
          </div>
          {access.security ? <div className="my-1 border-t" /> : null}
          {canManageSelectedWorkspace(me, selectedWorkspaceId) ? (
            <ResourcePermissionNavGroup
              activeType={
                activeSystemTab === "permissions"
                  ? resourcePermissionType
                  : undefined
              }
              onSelect={(event, type) => handleTabClick(event, "permissions", type)}
            />
          ) : null}
          {managementTabs.map((tab) => access[tab.key] && renderTab(tab, false))}
        </div>
      </aside>

      <div className="min-w-0 lg:h-full lg:min-h-0 lg:overflow-hidden">
        {!["security-center", "email", "memories"].includes(activeSystemTab) && (
          <h1 className="sr-only">{t("系统管理")} · {activeLabel}</h1>
        )}
        <React.Fragment key={panelScope}>
          <SystemPanel id="operations" activeTab={activeSystemTab} component={OperationsPanel} />
          <SystemPanel id="security-center" activeTab={activeSystemTab} component={SecurityCenter} />
          <SystemPanel id="email" activeTab={activeSystemTab} component={SmtpSettingsPage} />
          <SystemPanel id="identity" activeTab={activeSystemTab} component={EnterpriseIdentityPage} />
          <SystemPanel id="governance" activeTab={activeSystemTab} component={GovernancePanel} />
          <SystemPanel id="security" activeTab={activeSystemTab} component={SecurityPanel} />
        </React.Fragment>
        {activeSystemTab === "memories" ? (
          <div
            id="system-panel-memories"
            role="tabpanel"
            aria-labelledby="system-tab-memories"
            className="grid min-w-0 gap-4 lg:h-full lg:min-h-0 lg:overflow-hidden lg:pr-1"
          >
            <UserMemoryPage
              cachedState={memoryPageState}
              onStateChange={setMemoryPageState}
            />
          </div>
        ) : null}

        {hasVisitedPermissions ? (
          <React.Activity
            mode={activeSystemTab === "permissions" ? "visible" : "hidden"}
          >
            <ResourcePermissionsPage type={resourcePermissionType} />
          </React.Activity>
        ) : null}

        {activeSystemTab === "workspaces" ? (
          <WorkspacesPanel
            me={me}
            workspaces={workspaces}
            selectedWorkspaceId={selectedWorkspaceId}
            canCreateWorkspace={canCreateWorkspace}
            onSelectWorkspace={onSelectWorkspace}
            onOpenCreateWorkspace={handleOpenCreateWorkspace}
            handleOpenWorkspaceMembers={handleOpenWorkspaceMembers}
            handleOpenEditWorkspace={handleOpenEditWorkspace}
            handleArchiveWorkspace={handleArchiveWorkspace}
            handleDeleteWorkspace={handleDeleteWorkspace}
          />
        ) : null}

        {activeSystemTab === "teams" ? (
          <TeamsPanel
            createTeamTrigger={createTeamTrigger}
            selectedWorkspace={selectedWorkspace}
            teams={teams}
            isTeamsLoading={isTeamsLoading}
            canCreateTeam={canCreateTeam}
            canManageWorkspace={canManageWorkspace}
            canManageTeamMembers={canManageTeamMembers}
            handleOpenCreateTeam={handleOpenCreateTeam}
            handleOpenTeamMembers={handleOpenTeamMembers}
            handleOpenEditTeam={handleOpenEditTeam}
            handleArchiveTeam={handleArchiveTeam}
            handleDeleteTeam={handleDeleteTeam}
          />
        ) : null}

        {activeSystemTab === "team-members" ? (
          <TeamMembersPanel
            me={me}
            token={token}
            selectedWorkspace={selectedWorkspace}
            managedTeams={managedTeams}
            isTeamsLoading={isTeamsLoading}
            onNotify={onNotify}
          />
        ) : null}

        {activeSystemTab === "users" && userListError ? (
          <div
            role="tabpanel"
            id="system-panel-users"
            aria-labelledby="system-tab-users"
            className="flex flex-col items-center gap-3 rounded-xl border bg-background p-6"
          >
            <p role="alert" className="text-sm text-destructive">{userListError}</p>
            <Button variant="outline" onClick={onRetryUsers} disabled={isRetryingUsers}>
              {t("重试")}
            </Button>
          </div>
        ) : null}

        {activeSystemTab === "users" && !userListError && me.user.is_global_admin ? (
          <GlobalUsersPanel
            me={me}
            users={users}
            filteredUsers={filteredUsers}
            workspaces={workspaces}
            isUsersLoading={isUsersLoading}
            userSearch={userSearch}
            setUserSearch={setUserSearch}
            userStatusFilter={userStatusFilter}
            setUserStatusFilter={setUserStatusFilter}
            userRoleFilter={userRoleFilter}
            setUserRoleFilter={setUserRoleFilter}
            userWorkspaceFilter={userWorkspaceFilter}
            setUserWorkspaceFilter={setUserWorkspaceFilter}
            locale={locale}
            handleOpenCreateUser={handleOpenCreateUser}
            handleToggleUser={handleToggleUser}
            handleOpenEditUser={handleOpenEditUser}
            handleOpenUserPasswordDialog={handleOpenUserPasswordDialog}
            handleDeleteUser={handleDeleteUser}
          />
        ) : null}

        {activeSystemTab === "users" &&
        !userListError &&
        !me.user.is_global_admin &&
        canManageWorkspace ? (
          <WorkspaceUsersPanel
            selectedWorkspace={selectedWorkspace}
            selectedWorkspaceId={selectedWorkspaceId}
            workspaceMembers={workspaceMembers}
            isWorkspaceMembersLoading={isWorkspaceMembersLoading}
            locale={locale}
            handleOpenCreateUser={handleOpenCreateUser}
            handleOpenEditUser={handleOpenEditWorkspaceMember}
            handleOpenWorkspaceMembers={() => {
              if (selectedWorkspace) {
                handleOpenWorkspaceMembers(selectedWorkspace)
              }
            }}
          />
        ) : null}

        {activeSystemTab === "audit" && (me.user.is_global_admin || canManageWorkspace) ? (
          <AuditPanel
            auditLogs={auditLogs}
            auditError={auditError}
            isAuditLoading={isAuditLoading}
            hasLoadedAuditLogs={hasLoadedAuditLogs}
            locale={locale}
            auditSearch={auditSearch}
            setAuditSearch={setAuditSearch}
            auditAction={auditAction}
            setAuditAction={setAuditAction}
            onRefresh={onRefresh}
            hasMore={hasMore}
            total={total}
            page={page}
            pageSize={pageSize}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
            workspaceScope={workspaceScope}
            loadAll={loadAll}
            canManageRetention={me.user.is_global_admin}
            retentionDays={auditRetentionDays}
            isRetentionLoading={isAuditRetentionLoading}
            isSavingRetention={isSavingAuditRetention}
            onSaveRetention={onSaveAuditRetention}
            onRetentionValidationError={(message) => onNotify("error", message)}
          />
        ) : null}
      </div>

      <EditWorkspaceDialog
        workspaceEditForm={workspaceEditForm}
        setWorkspaceEditForm={setWorkspaceEditForm}
        isSavingWorkspace={isSavingWorkspace}
        handleUpdateWorkspace={handleUpdateWorkspace}
      />
      <EditTeamDialog
        teamEditForm={teamEditForm}
        setTeamEditForm={setTeamEditForm}
        selectedWorkspace={selectedWorkspace}
        selectedWorkspaceId={selectedWorkspaceId}
        isSavingTeam={isSavingTeam}
        handleUpdateTeam={handleUpdateTeam}
      />
      <CreateUserDialog
        isUserCreateDialogOpen={isUserCreateDialogOpen}
        setIsUserCreateDialogOpen={setIsUserCreateDialogOpen}
        userCreateForm={userCreateForm}
        setUserCreateForm={setUserCreateForm}
        userCreateWorkspace={userCreateWorkspace}
        userCreateTeams={userCreateTeams}
        isUserCreateTeamsLoading={isUserCreateTeamsLoading}
        activeWorkspaces={activeWorkspaces}
        me={me}
        selectedWorkspaceId={selectedWorkspaceId}
        createUserError={createUserError}
        isCreatingUser={isCreatingUser}
        handleCreateUser={handleCreateUser}
        handleUserCreateWorkspaceChange={handleUserCreateWorkspaceChange}
      />
      <CreatedUserPasswordDialog
        credentials={createdUserCredentials}
        onClose={() => onCloseCreatedUserCredentials?.()}
      />
      <EditUserDialog
        userForm={userForm}
        setUserForm={setUserForm}
        canManageGlobalAdmin={canManageGlobalAdmin}
        isSavingUser={isSavingUser}
        handleUpdateUser={handleUpdateUser}
        activeWorkspaces={activeWorkspaces}
        roleTeams={editUserRoleTeams}
        isRoleTeamsLoading={isEditUserRoleTeamsLoading}
        initialWorkspaceRoles={initialEditUserWorkspaceRoles}
        onRoleWorkspaceChange={onEditUserRoleWorkspaceChange}
      />
      <UserPasswordDialog
        userPasswordForm={userPasswordForm}
        setUserPasswordForm={setUserPasswordForm}
        isChangingUserPassword={isChangingUserPassword}
        handleChangeUserPassword={handleChangeUserPassword}
      />
      <CreateWorkspaceDialog
        isWorkspaceDialogOpen={isWorkspaceDialogOpen}
        setIsWorkspaceDialogOpen={setIsWorkspaceDialogOpen}
        workspaceForm={workspaceForm}
        setWorkspaceForm={setWorkspaceForm}
        users={users}
        isUsersLoading={isUsersLoading}
        isCreatingWorkspace={isCreatingWorkspace}
        handleCreateWorkspace={handleCreateWorkspace}
      />
      <CreateTeamDialog
        createTeamTrigger={createTeamTrigger}
        isTeamDialogOpen={isTeamDialogOpen}
        setIsTeamDialogOpen={setIsTeamDialogOpen}
        teamWorkspace={teamWorkspace}
        manageableWorkspaces={manageableWorkspaces}
        teamForm={teamForm}
        setTeamForm={setTeamForm}
        isCreatingTeam={isCreatingTeam}
        handleCreateTeam={handleCreateTeam}
        teamAdminCandidates={teamAdminCandidates}
        isTeamAdminCandidatesLoading={isTeamAdminCandidatesLoading}
        handleTeamWorkspaceChange={handleTeamWorkspaceChange}
      />
      <WorkspaceMembersDialog {...workspaceMembersDialogProps} />
      <TeamMembersDialog {...teamMembersDialogProps} />
    </div>
  )
}

function canManageSelectedWorkspace(
  me: MeResponse,
  workspaceId: string | null
) {
  return Boolean(
    me.user.is_global_admin ||
      me.memberships.some(
        (membership) =>
          membership.workspace_id === workspaceId && membership.role === "admin"
      )
  )
}
