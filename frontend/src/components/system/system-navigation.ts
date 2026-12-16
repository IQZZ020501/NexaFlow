import * as React from "react"
import { usePathname, useSearchParams } from "next/navigation"

import type { MeResponse } from "@/lib/api/auth"
import { getMembershipRole } from "@/lib/display"
import { getUserRoleKey } from "./system-utils"
import type { ResourcePermissionPageType } from "./resource-permissions-page"

const managementSections = [
  "operations",
  "security-center",
  "email",
  "identity",
  "governance",
  "security",
] as const
export type SystemGovernanceSection = (typeof managementSections)[number]

const tabs = [
  "workspaces",
  "teams",
  "team-members",
  "memories",
  "users",
  "audit",
  "permissions",
  ...managementSections,
] as const
export type SystemTab = (typeof tabs)[number]

/** Sidebar visibility and direct links must respect the same admin scope. */
export function managementAccess(me: MeResponse) {
  const global = me.user.is_global_admin
  const workspace =
    global || me.memberships.some((item) => item.role === "admin")
  return {
    operations: global,
    "security-center": global,
    email: global,
    identity: global,
    governance: workspace,
    security: workspace || me.user.teams.some((team) => team.role === "admin"),
  } satisfies Record<SystemGovernanceSection, boolean>
}

export function systemTabRedirect(
  tab: SystemTab,
  me: MeResponse,
  workspaceId: string | null
) {
  const canManageUsers =
    me.user.is_global_admin || getMembershipRole(me, workspaceId) === "admin"
  switch (tab) {
    case "teams":
    case "memories":
      return null
    case "workspaces":
      return getUserRoleKey(me.user) === "member" ? "/system/teams" : null
    case "team-members":
      return canManageUsers ||
        me.user.teams.some((team) => team.role === "admin")
        ? null
        : "/system/teams"
    case "users":
    case "audit":
    case "permissions":
      return canManageUsers ? null : "/system/teams"
    default: {
      const access = managementAccess(me)
      if (!access.security) return "/app/apps"
      return access[tab] ? null : "/system/teams"
    }
  }
}

function tabFromPath(pathname: string) {
  return tabs.find((tab) => pathname === `/system/${tab}`)
}

function permissionType(value: string | null): ResourcePermissionPageType {
  return value === "tools" || value === "knowledge" ? value : "apps"
}

export type SystemTabChange = (
  tab: SystemTab,
  type?: ResourcePermissionPageType
) => void

/** Update the panel immediately. Native history preserves the current App Router tree. */
export function useSystemNavigation(initialTab: SystemTab) {
  const pathTab = tabFromPath(usePathname()) ?? initialTab
  const pathType = permissionType(useSearchParams().get("type"))
  const [route, setRoute] = React.useState({
    pathTab,
    pathType,
    tab: pathTab,
    type: pathType,
  })
  // The router may reuse the entry page when restoring a native history entry.
  if (pathTab !== route.pathTab || pathType !== route.pathType) {
    setRoute({ pathTab, pathType, tab: pathTab, type: pathType })
  }

  const select: SystemTabChange = (tab, type = route.type) => {
    if (route.tab === tab && route.type === type) return
    const query = tab === "permissions" ? `?type=${type}` : ""
    window.history.pushState(null, "", `/system/${tab}${query}`)
    setRoute({ ...route, tab, type })
  }

  return { tab: route.tab, type: route.type, select }
}
