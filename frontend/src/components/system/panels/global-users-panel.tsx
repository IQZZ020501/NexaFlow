import * as React from "react"
import {
  CircleCheckIcon,
  CircleOffIcon,
  LockIcon,
  LoaderCircleIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Trash2Icon,
  UserCogIcon,
} from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import type { MeResponse, User, Workspace } from "@/lib/api/system"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import type { UserRoleFilter, UserStatusFilter } from "@/lib/api/system"
import { cn } from "@/lib/utils"
import { displayWorkspaceName } from "@/lib/display"
import {
  formatUserCreatedAt,
  formatUserTeams,
  formatUserWorkspaces,
  getUserRoleClass,
  getUserRoleLabel,
} from "@/components/system/system-utils"
import { PHONE_LIST_QUERY, useMediaQuery } from "@/lib/use-media-query"
import { MobileCardField } from "./mobile-card-field"

type GlobalUsersPanelProps = {
  me: MeResponse
  users: User[]
  filteredUsers: User[]
  workspaces: Workspace[]
  isUsersLoading: boolean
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
  handleOpenUserPasswordDialog: (user: User) => void
  handleDeleteUser: (user: User) => void | Promise<void>
}

/**
 * Displays global user management controls, filters, and user details.
 *
 * @param me - The currently authenticated user.
 * @param users - All users available for management.
 * @param filteredUsers - Users matching the active search and filters.
 * @param workspaces - Workspaces available for filtering and display.
 * @param isUsersLoading - Whether user data is loading.
 * @param userSearch - The current user search query.
 * @param setUserSearch - Updates the user search query.
 * @param userStatusFilter - The active user status filter.
 * @param setUserStatusFilter - Updates the user status filter.
 * @param userRoleFilter - The active user role filter.
 * @param setUserRoleFilter - Updates the user role filter.
 * @param userWorkspaceFilter - The active workspace filter.
 * @param setUserWorkspaceFilter - Updates the workspace filter.
 * @param locale - The locale used to format dates.
 * @param handleOpenCreateUser - Opens the create-user form.
 * @param handleToggleUser - Enables or disables a user.
 * @param handleOpenEditUser - Opens the edit form for a user.
 * @param handleOpenUserPasswordDialog - Opens the password-change dialog for a user.
 * @param handleDeleteUser - Deletes a user.
 */
export function GlobalUsersPanel({
  me,
  users,
  filteredUsers,
  workspaces,
  isUsersLoading,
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
  handleOpenUserPasswordDialog,
  handleDeleteUser,
}: GlobalUsersPanelProps) {
  const { t } = useLanguage()
  const isPhoneListLayout = useMediaQuery(PHONE_LIST_QUERY)
  const desktopGridClass =
    "grid-cols-[150px_176px_minmax(250px,1.4fr)_216px_192px_136px_112px_164px_144px] gap-x-5"
  const stickyActionRailShadow =
    "shadow-[-10px_0_18px_-12px_rgba(0,0,0,0.32)] dark:shadow-[-12px_0_20px_-10px_rgba(0,0,0,0.75)]"

  return (
    <div
      id="system-panel-users"
      role="tabpanel"
      aria-labelledby="system-tab-users"
      className="grid min-w-0 gap-4 lg:h-full lg:min-h-0 lg:overflow-hidden lg:pr-1"
    >
      <Card className="min-w-0 gap-3 overflow-hidden border-border/70 py-4 shadow-sm lg:h-full lg:min-h-0">
        <CardHeader className="flex-row items-start justify-between gap-4 px-4 max-sm:flex-wrap">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background">
              <UserCogIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <CardTitle>{t("用户管理")}</CardTitle>
              <CardDescription>{t("全局账号")}</CardDescription>
            </div>
          </div>
          <Button type="button" size="sm" onClick={handleOpenCreateUser}>
            <PlusIcon data-icon="inline-start" />
            {t("新建用户")}
          </Button>
        </CardHeader>
        <CardContent className="min-w-0 px-4 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
          {isUsersLoading ? (
            <div className="flex min-h-28 items-center justify-center">
              <LoaderCircleIcon className="animate-spin text-muted-foreground" />
            </div>
          ) : users.length ? (
            <div className="flex min-w-0 flex-col gap-3 lg:min-h-0 lg:flex-1">
              <div className="grid shrink-0 gap-2 lg:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_150px_170px_190px]">
                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={userSearch}
                    onChange={(event) => setUserSearch(event.target.value)}
                    aria-label={t("搜索姓名、账号、邮箱")}
                    placeholder={t("搜索姓名、账号、邮箱")}
                    className="pl-9"
                  />
                </div>
                <FilterDropdown
                  ariaLabel={t("筛选用户状态")}
                  value={userStatusFilter}
                  onChange={(value) =>
                    setUserStatusFilter(value as UserStatusFilter)
                  }
                  options={[
                    { value: "all", label: t("全部状态") },
                    { value: "active", label: t("已启用") },
                    { value: "inactive", label: t("已停用") },
                  ]}
                />
                <FilterDropdown
                  ariaLabel={t("筛选用户角色")}
                  value={userRoleFilter}
                  onChange={(value) =>
                    setUserRoleFilter(value as UserRoleFilter)
                  }
                  options={[
                    { value: "all", label: t("全部角色") },
                    { value: "global_admin", label: t("全局管理员") },
                    {
                      value: "workspace_admin",
                      label: t("工作空间管理员"),
                    },
                    { value: "team_admin", label: t("团队管理员") },
                    { value: "member", label: t("普通用户") },
                  ]}
                />
                <FilterDropdown
                  ariaLabel={t("筛选工作空间")}
                  value={userWorkspaceFilter}
                  onChange={setUserWorkspaceFilter}
                  options={[
                    { value: "all", label: t("全部工作空间") },
                    ...workspaces.map((workspace) => ({
                      value: workspace.id,
                      label: displayWorkspaceName(workspace, t),
                    })),
                  ]}
                />
              </div>

              {isPhoneListLayout ? (
                <ul className="flex min-w-0 flex-col gap-2">
                {filteredUsers.length ? (
                  filteredUsers.map((user) => (
                    <li
                      key={user.id}
                      className="min-w-0 rounded-xl border bg-background p-3 shadow-xs"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <span
                          className="min-w-0 flex-auto truncate font-medium"
                          title={user.name}
                        >
                          {user.name}
                        </span>
                        <span
                          className={cn(
                            "inline-flex shrink-0 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
                            getUserRoleClass(user)
                          )}
                        >
                          {getUserRoleLabel(user, t)}
                        </span>
                      </div>
                      <dl className="mt-2 grid gap-1 text-sm">
                        <MobileCardField
                          label={t("账号")}
                          value={user.username}
                        />
                        <MobileCardField
                          breakAll
                          label={t("邮箱")}
                          value={user.email}
                        />
                        <MobileCardField
                          label={t("所属工作空间")}
                          value={formatUserWorkspaces(user, t)}
                        />
                        <MobileCardField
                          label={t("所属团队")}
                          value={formatUserTeams(user, t)}
                        />
                        <MobileCardField
                          label={t("创建时间")}
                          value={formatUserCreatedAt(user.created_at, locale)}
                        />
                      </dl>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                        <span className="flex items-center gap-2 text-sm">
                          {user.is_active ? (
                            <CircleCheckIcon className="size-4 text-green-600" />
                          ) : (
                            <CircleOffIcon className="size-4 text-muted-foreground" />
                          )}
                          <span>
                            {user.is_active ? t("已启用") : t("已停用")}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          <UserRowActions
                            currentUserId={me.user.id}
                            onDelete={handleDeleteUser}
                            onEdit={handleOpenEditUser}
                            onPassword={handleOpenUserPasswordDialog}
                            onToggle={handleToggleUser}
                            user={user}
                          />
                        </span>
                      </div>
                    </li>
                  ))
                ) : (
                  <li className="rounded-xl border border-dashed bg-muted/20 p-4 text-center text-sm text-muted-foreground">
                    {t("没有匹配的用户")}
                  </li>
                )}
                </ul>
              ) : (
              <div className="min-w-0 overflow-auto rounded-xl border border-border/80 bg-background [scrollbar-width:thin] lg:min-h-0 lg:flex-1">
                <div
                  role="table"
                  aria-label={t("用户列表")}
                  className="min-w-[1680px] text-sm"
                >
                  <div
                    role="row"
                    className={cn(
                      "sticky top-0 z-10 grid items-center border-b border-border/80 bg-[color-mix(in_oklch,var(--muted)_55%,var(--background))] pl-4 pr-0 text-xs font-medium tracking-wide text-muted-foreground/90",
                      desktopGridClass
                    )}
                  >
                    <span role="columnheader" className="py-3">{t("用户名")}</span>
                    <span role="columnheader" className="py-3">{t("账号")}</span>
                    <span role="columnheader" className="py-3">{t("邮箱")}</span>
                    <span role="columnheader" className="py-3">{t("所属工作空间")}</span>
                    <span role="columnheader" className="py-3">{t("所属团队")}</span>
                    <span role="columnheader" className="py-3">{t("用户角色")}</span>
                    <span role="columnheader" className="py-3">{t("状态")}</span>
                    <span role="columnheader" className="py-3">{t("创建时间")}</span>
                    <span
                      role="columnheader"
                      className={cn(
                        "sticky right-0 z-20 flex h-full items-center justify-center border-l border-border/70 bg-[color-mix(in_oklch,var(--muted)_55%,var(--background))] px-4 py-3",
                        stickyActionRailShadow
                      )}
                    >
                      {t("操作")}
                    </span>
                  </div>
                  {filteredUsers.map((user, index) => {
                    const workspaceNames = formatUserWorkspaces(user, t)
                    const teamNames = formatUserTeams(user, t)
                    const roleLabel = getUserRoleLabel(user, t)

                    return (
                      <div
                        key={user.id}
                        role="row"
                        className={cn(
                          desktopGridClass,
                          "group grid items-center border-b border-border/60 bg-background pl-4 pr-0 transition-colors last:border-b-0 hover:bg-[color-mix(in_oklch,var(--muted)_46%,var(--background))]",
                          index % 2 === 1 &&
                            "bg-[color-mix(in_oklch,var(--muted)_18%,var(--background))]"
                        )}
                      >
                        <span
                          role="cell"
                          className="truncate py-3.5 font-medium text-foreground"
                          title={user.name}
                        >
                          {user.name}
                        </span>
                        <span
                          role="cell"
                          className="truncate py-3.5 font-mono text-[13px] text-muted-foreground"
                          title={user.username}
                        >
                          {user.username}
                        </span>
                        <span
                          role="cell"
                          className="truncate py-3.5 text-muted-foreground"
                          title={user.email}
                        >
                          {user.email}
                        </span>
                        <span
                          role="cell"
                          className="truncate py-3.5 text-foreground/90"
                          title={workspaceNames}
                        >
                          {workspaceNames}
                        </span>
                        <span
                          role="cell"
                          className="truncate py-3.5 text-foreground/90"
                          title={teamNames}
                        >
                          {teamNames}
                        </span>
                        <span role="cell" className="py-3.5">
                          <span
                            className={cn(
                              "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap",
                              getUserRoleClass(user)
                            )}
                          >
                            {roleLabel}
                          </span>
                        </span>
                        <span
                          role="cell"
                          className="flex items-center gap-2 py-3.5 whitespace-nowrap"
                        >
                          {user.is_active ? (
                            <CircleCheckIcon className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                          ) : (
                            <CircleOffIcon className="size-4 shrink-0 text-muted-foreground/70" />
                          )}
                          <span
                            className={cn(
                              user.is_active
                                ? "text-foreground/90"
                                : "text-muted-foreground"
                            )}
                          >
                            {user.is_active ? t("已启用") : t("已停用")}
                          </span>
                        </span>
                        <span
                          role="cell"
                          className="py-3.5 text-[13px] whitespace-nowrap text-muted-foreground/90 tabular-nums"
                        >
                          {formatUserCreatedAt(user.created_at, locale)}
                        </span>
                        <span
                          role="cell"
                          className={cn(
                            "sticky right-0 z-[1] flex h-full items-center justify-center gap-1.5 border-l border-border/70 bg-background px-4 py-2.5 whitespace-nowrap transition-colors group-hover:bg-[color-mix(in_oklch,var(--muted)_46%,var(--background))]",
                            stickyActionRailShadow,
                            index % 2 === 1 &&
                              "bg-[color-mix(in_oklch,var(--muted)_18%,var(--background))]"
                          )}
                        >
                          <UserRowActions
                            currentUserId={me.user.id}
                            onDelete={handleDeleteUser}
                            onEdit={handleOpenEditUser}
                            onPassword={handleOpenUserPasswordDialog}
                            onToggle={handleToggleUser}
                            user={user}
                          />
                        </span>
                      </div>
                    )
                  })}
                  {!filteredUsers.length ? (
                    <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                      {t("没有匹配的用户")}
                    </div>
                  ) : null}
                </div>
              </div>
              )}
            </div>
          ) : (
            <div className="flex min-h-28 items-center justify-center rounded-lg border border-dashed bg-muted/20">
              <p className="text-sm text-muted-foreground">{t("暂无用户")}</p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

/**
 * Renders the edit, password, and overflow actions shared by the user table row and the phone user card.
 *
 * @param user - User the actions apply to.
 * @param currentUserId - Identifier of the signed-in user, who cannot disable or delete themselves.
 * @param onEdit - Opens the edit form for the user.
 * @param onPassword - Opens the password-change dialog for the user.
 * @param onToggle - Enables or disables the user.
 * @param onDelete - Deletes the user.
 */
function UserRowActions({
  user,
  currentUserId,
  onEdit,
  onPassword,
  onToggle,
  onDelete,
}: {
  user: User
  currentUserId: string
  onEdit: (user: User) => void
  onPassword: (user: User) => void
  onToggle: (user: User) => void | Promise<void>
  onDelete: (user: User) => void | Promise<void>
}) {
  const { t } = useLanguage()
  const isSelf = user.id === currentUserId

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => onEdit(user)}
        title={t("编辑用户")}
        aria-label={t("编辑用户")}
      >
        <PencilIcon />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={() => onPassword(user)}
        title={t("修改密码")}
        aria-label={t("修改密码")}
      >
        <LockIcon />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("操作 {value}", { value: user.name })}
            title={t("操作 {value}", { value: user.name })}
          >
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="start" className="min-w-40">
          <DropdownMenuItem
            disabled={isSelf}
            onSelect={() => void onToggle(user)}
          >
            {user.is_active ? <CircleOffIcon /> : <CircleCheckIcon />}
            {t(user.is_active ? "停用" : "启用")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={isSelf}
            onSelect={() => void onDelete(user)}
          >
            <Trash2Icon />
            {t("删除")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
