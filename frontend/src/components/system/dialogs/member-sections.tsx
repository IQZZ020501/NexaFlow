import * as React from "react"
import {
  ChevronDownIcon,
  LoaderCircleIcon,
  UserMinusIcon,
  UserPlusIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldLabel } from "@/components/ui/field"
import { useLanguage } from "@/contexts/language-provider"
import type { TeamMember, WorkspaceMember } from "@/lib/api/system"

type MemberScope = "team" | "workspace"

export function AddMemberSection({
  scope,
  isLoading,
  isMutating,
  canManageAdmins,
  onAddMember,
  children,
}: {
  scope: MemberScope
  isLoading: boolean
  isMutating: boolean
  canManageAdmins: boolean
  onAddMember: (userId: string, role: string) => Promise<void>
  children: (
    value: string,
    onChange: (userId: string) => void
  ) => React.ReactNode
}) {
  const { t } = useLanguage()
  const [newUserId, setNewUserId] = React.useState("")
  const [newRole, setNewRole] = React.useState("member")
  const roleId = scope === "team" ? "teamMemberRole" : "workspaceMemberRole"

  async function handleAdd() {
    if (!newUserId) {
      return
    }

    await onAddMember(newUserId, canManageAdmins ? newRole : "member")
    setNewUserId("")
    setNewRole("member")
  }

  return (
    <section className="grid gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">{t("添加成员")}</h3>
          <p className="text-xs text-muted-foreground">
            {scope === "team"
              ? t("只能添加当前工作空间中的成员")
              : t("系统管理员可将已有用户加入工作空间")}
          </p>
        </div>
        <UserPlusIcon className="size-4 text-muted-foreground" />
      </div>
      {children(newUserId, setNewUserId)}
      {canManageAdmins ? (
        <Field>
          <FieldLabel htmlFor={roleId}>
            {scope === "team" ? t("角色") : t("空间角色")}
          </FieldLabel>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                id={roleId}
                type="button"
                variant="outline"
                className="h-9 w-full justify-between px-3 font-normal"
                disabled={isMutating}
              >
                {newRole === "admin" ? t("管理员") : t("成员")}
                <ChevronDownIcon data-icon="inline-end" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="w-(--radix-dropdown-menu-trigger-width)"
            >
              <DropdownMenuItem onSelect={() => setNewRole("member")}>
                {t("成员")}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setNewRole("admin")}>
                {t("管理员")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Field>
      ) : null}
      <Button
        type="button"
        size="sm"
        className="w-full"
        disabled={!newUserId || isLoading || isMutating}
        aria-busy={isMutating}
        onClick={() => void handleAdd()}
      >
        {isMutating ? (
          <LoaderCircleIcon
            data-icon="inline-start"
            aria-hidden="true"
            className="animate-spin motion-reduce:animate-none"
          />
        ) : (
          <UserPlusIcon data-icon="inline-start" />
        )}
        {t("添加成员")}
      </Button>
    </section>
  )
}

export function MemberList({
  scope,
  members,
  isLoading,
  isMutating,
  canManageAdmins,
  onUpdateMemberRole,
  onRemoveMember,
}: {
  scope: MemberScope
  members: TeamMember[] | WorkspaceMember[]
  isLoading: boolean
  isMutating: boolean
  canManageAdmins: boolean
  onUpdateMemberRole: (userId: string, role: string) => Promise<void>
  onRemoveMember: (userId: string) => Promise<void>
}) {
  const { t } = useLanguage()
  const adminCount = members.filter((member) => member.role === "admin").length

  return (
    <section className="min-h-0 flex-1 overflow-y-auto overscroll-contain max-sm:max-h-[45svh]">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">
          {scope === "team" ? t("团队成员") : t("工作空间成员")}
        </h3>
        <Badge variant="outline">{members.length}</Badge>
      </div>
      {isLoading ? (
        <div className="flex min-h-28 items-center justify-center">
          <LoaderCircleIcon className="animate-spin text-muted-foreground" />
        </div>
      ) : members.length ? (
        <div className="grid gap-2">
          {members.map((member) => {
            const isLastAdmin = member.role === "admin" && adminCount <= 1
            const isProtectedAdmin = member.role === "admin" && !canManageAdmins
            const roleDisabledReason = isLastAdmin
              ? t("不能移除最后一个管理员")
              : isMutating
                ? t("保存中")
                : undefined
            const removeDisabledReason =
              roleDisabledReason ??
              (isProtectedAdmin
                ? scope === "team"
                  ? t("只有工作空间管理员可以管理团队管理员")
                  : t("只有系统管理员可以管理工作空间管理员")
                : undefined)

            return (
              <div
                key={member.user.id}
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">
                    {member.user.name}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {member.user.username} · {member.user.email}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {canManageAdmins ? (
                    <DropdownMenu modal={false}>
                      <DisabledButtonHint reason={roleDisabledReason}>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isMutating || isLastAdmin}
                            title={
                              isLastAdmin
                                ? t("不能移除最后一个管理员")
                                : t("更新成员角色")
                            }
                          >
                            {member.role === "admin" ? t("管理员") : t("成员")}
                            <ChevronDownIcon data-icon="inline-end" />
                          </Button>
                        </DropdownMenuTrigger>
                      </DisabledButtonHint>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          disabled={member.role === "member"}
                          onSelect={() =>
                            void onUpdateMemberRole(member.user.id, "member")
                          }
                        >
                          {t("成员")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={member.role === "admin"}
                          onSelect={() =>
                            void onUpdateMemberRole(member.user.id, "admin")
                          }
                        >
                          {t("管理员")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <Badge variant="outline">
                      {member.role === "admin" ? t("管理员") : t("成员")}
                    </Badge>
                  )}
                  <DisabledButtonHint reason={removeDisabledReason}>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={isMutating || isLastAdmin || isProtectedAdmin}
                      title={removeDisabledReason ?? t("移除成员")}
                      aria-label={t("移除成员")}
                      onClick={() => void onRemoveMember(member.user.id)}
                    >
                      <UserMinusIcon />
                    </Button>
                  </DisabledButtonHint>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="flex min-h-28 items-center justify-center rounded-lg border border-dashed bg-muted/20">
          <p className="text-sm text-muted-foreground">
            {scope === "team" ? t("暂无团队成员") : t("暂无工作空间成员")}
          </p>
        </div>
      )}
    </section>
  )
}
