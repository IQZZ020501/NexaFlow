import * as React from "react"
import { ChevronDownIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldLabel } from "@/components/ui/field"
import { useLanguage } from "@/contexts/language-provider"
import type { User, Workspace, WorkspaceMember } from "@/lib/api/system"
import { displayWorkspaceName } from "@/lib/display"
import { isEventFromDropdownMenu } from "@/lib/dom"
import { cn } from "@/lib/utils"
import { AddMemberSection, MemberList } from "./member-sections"

type WorkspaceMembersDialogProps = {
  workspace: Workspace | null
  setWorkspace: React.Dispatch<React.SetStateAction<Workspace | null>>
  members: WorkspaceMember[]
  users: User[]
  isLoading: boolean
  isCandidatesLoading: boolean
  isMutating: boolean
  canAddMembers: boolean
  canManageAdmins: boolean
  onAddMember: (userId: string, role: string) => Promise<void>
  onUpdateMemberRole: (userId: string, role: string) => Promise<void>
  onRemoveMember: (userId: string) => Promise<void>
}

/**
 * Displays and manages the members of a workspace.
 *
 * @param workspace - The workspace whose members are displayed, or `null` when the dialog is closed
 * @param members - The workspace members to display
 * @param users - The users available for membership
 * @param canAddMembers - Whether members can be added to the workspace
 * @param canManageAdmins - Whether administrator roles and administrator membership can be managed
 * @param onAddMember - Adds a user to the workspace with the selected role
 * @param onUpdateMemberRole - Updates a workspace member's role
 * @param onRemoveMember - Removes a user from the workspace
 */
export function WorkspaceMembersDialog({
  workspace,
  setWorkspace,
  members,
  users,
  isLoading,
  isCandidatesLoading,
  isMutating,
  canAddMembers,
  canManageAdmins,
  onAddMember,
  onUpdateMemberRole,
  onRemoveMember,
}: WorkspaceMembersDialogProps) {
  const { t } = useLanguage()
  const memberIds = React.useMemo(
    () => new Set(members.map((member) => member.user.id)),
    [members]
  )
  const candidates = React.useMemo(
    () => users.filter((user) => user.is_active && !memberIds.has(user.id)),
    [memberIds, users]
  )

  return (
    <Dialog
      open={Boolean(workspace)}
      onOpenChange={(open) => {
        if (!open) {
          setWorkspace(null)
        }
      }}
    >
      <DialogContent
        side="right"
        className="flex flex-col gap-6"
        onInteractOutside={(event) => {
          if (isEventFromDropdownMenu(event)) {
            event.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t("管理工作空间成员")}</DialogTitle>
          <DialogDescription>
            {workspace
              ? displayWorkspaceName(workspace, t)
              : t("管理工作空间成员")}
          </DialogDescription>
        </DialogHeader>

        {workspace ? (
          <div className="flex min-h-0 flex-1 flex-col gap-5">
            {canAddMembers ? (
              <AddMemberSection
                key={workspace.id}
                scope="workspace"
                isLoading={isLoading || isCandidatesLoading}
                isMutating={isMutating}
                canManageAdmins={canManageAdmins}
                onAddMember={onAddMember}
              >
                {(value, onChange) => (
                  <Field>
                    <FieldLabel htmlFor="workspaceMemberUser">
                      {t("成员")}
                    </FieldLabel>
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          id="workspaceMemberUser"
                          type="button"
                          variant="outline"
                          className="h-9 w-full justify-between px-3 font-normal"
                          disabled={
                            isLoading ||
                            isCandidatesLoading ||
                            isMutating ||
                            !candidates.length
                          }
                        >
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-left",
                              !value && "text-muted-foreground"
                            )}
                          >
                            {users.find((user) => user.id === value)?.name ??
                              (isCandidatesLoading || isLoading
                                ? t("正在加载")
                                : candidates.length
                                  ? t("选择成员")
                                  : t("暂无可加入成员"))}
                          </span>
                          <ChevronDownIcon data-icon="inline-end" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        align="start"
                        className="max-h-72 w-(--radix-dropdown-menu-trigger-width) overflow-y-auto"
                      >
                        {candidates.map((user) => (
                          <DropdownMenuItem
                            key={user.id}
                            onSelect={() => onChange(user.id)}
                          >
                            <span className="min-w-0 truncate">
                              {user.name} · {user.username}
                            </span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </Field>
                )}
              </AddMemberSection>
            ) : null}

            <MemberList
              scope="workspace"
              members={members}
              isLoading={isLoading}
              isMutating={isMutating}
              canManageAdmins={canManageAdmins}
              onUpdateMemberRole={onUpdateMemberRole}
              onRemoveMember={onRemoveMember}
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
