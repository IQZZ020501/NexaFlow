import * as React from "react"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { TeamCandidateSearch } from "@/components/system/team-candidate-search"
import { useLanguage } from "@/contexts/language-provider"
import type { Team, TeamMember, WorkspaceMember } from "@/lib/api/system"
import { displayTeamName } from "@/lib/display"
import { isEventFromDropdownMenu } from "@/lib/dom"
import { AddMemberSection, MemberList } from "./member-sections"

type TeamMembersDialogProps = {
  team: Team | null
  setTeam: React.Dispatch<React.SetStateAction<Team | null>>
  members: TeamMember[]
  workspaceMembers: WorkspaceMember[]
  isLoading: boolean
  isMutating: boolean
  canManageTeamAdmins: boolean
  onAddMember: (userId: string, role: string) => Promise<void>
  onUpdateMemberRole: (userId: string, role: string) => Promise<void>
  onRemoveMember: (userId: string) => Promise<void>
}

/**
 * Manages the members and roles of the selected team.
 *
 * @param team - The team whose members are managed, or `null` when the dialog is closed
 * @param setTeam - Updates the selected team and closes the dialog when set to `null`
 * @param members - The current members of the selected team
 * @param workspaceMembers - Members available from the current workspace
 * @param isLoading - Whether team members are loading
 * @param isMutating - Whether a member mutation is in progress
 * @param canManageTeamAdmins - Whether the user can assign and manage administrator roles
 * @param onAddMember - Adds a workspace member to the team with the selected role
 * @param onUpdateMemberRole - Updates a team member's role
 * @param onRemoveMember - Removes a member from the team
 */
export function TeamMembersDialog({
  team,
  setTeam,
  members,
  workspaceMembers,
  isLoading,
  isMutating,
  canManageTeamAdmins,
  onAddMember,
  onUpdateMemberRole,
  onRemoveMember,
}: TeamMembersDialogProps) {
  const { t } = useLanguage()
  const memberIds = React.useMemo(
    () => new Set(members.map((member) => member.user.id)),
    [members]
  )
  const candidates = React.useMemo(
    () =>
      workspaceMembers.filter(
        (member) =>
          member.user.is_active &&
          !memberIds.has(member.user.id) &&
          (canManageTeamAdmins || !member.user.is_global_admin)
      ),
    [canManageTeamAdmins, memberIds, workspaceMembers]
  )

  return (
    <Dialog
      open={Boolean(team)}
      onOpenChange={(open) => {
        if (!open) {
          setTeam(null)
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
          <DialogTitle>{t("管理团队成员")}</DialogTitle>
          <DialogDescription>
            {team ? displayTeamName(team, t) : t("管理团队成员")}
          </DialogDescription>
        </DialogHeader>

        {team ? (
          <div className="flex min-h-0 flex-1 flex-col gap-5">
            <AddMemberSection
              key={team.id}
              scope="team"
              isLoading={isLoading}
              isMutating={isMutating}
              canManageAdmins={canManageTeamAdmins}
              onAddMember={onAddMember}
            >
              {(value, onChange) => (
                <Field>
                  <FieldLabel htmlFor="teamMemberUser">{t("成员")}</FieldLabel>
                  <TeamCandidateSearch
                    id="teamMemberUser"
                    candidates={candidates}
                    value={value}
                    onChange={onChange}
                    isLoading={isLoading}
                    disabled={isMutating}
                  />
                </Field>
              )}
            </AddMemberSection>

            <MemberList
              scope="team"
              members={members}
              isLoading={isLoading}
              isMutating={isMutating}
              canManageAdmins={canManageTeamAdmins}
              onUpdateMemberRole={onUpdateMemberRole}
              onRemoveMember={onRemoveMember}
            />
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
