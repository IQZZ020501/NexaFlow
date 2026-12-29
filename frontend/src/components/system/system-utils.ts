import { type MeResponse, type User } from "@/lib/api/auth"
import { type TFunction } from "@/i18n"
import { AUDIT_DETAIL_LABEL_KEYS, STATUS_LABEL_KEYS } from "@/lib/constants"
import { displayTeamName, displayWorkspaceName, formatDateTime } from "@/lib/display"
import type { Team, UserRoleFilter } from "@/lib/api/system"

export function canManageTeamMembers(me: MeResponse, team: Team) {
  return Boolean(
    me.user.is_global_admin ||
    me.user.workspaces.some(
      (workspace) =>
        workspace.id === team.workspace_id && workspace.role === "admin"
    ) ||
    me.user.teams.some(
      (membership) => membership.id === team.id && membership.role === "admin"
    )
  )
}

export function canAccessWorkspaceAnalytics(me: MeResponse) {
  return Boolean(
    me.user.is_global_admin ||
      me.memberships.some((membership) => membership.role === "admin") ||
      me.user.workspaces.some((workspace) => workspace.role === "admin")
  )
}

export function formatUserCreatedAt(value: string, locale: string) {
  return formatDateTime(value, locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function formatUserWorkspaces(user: User, t: TFunction) {
  if (!user.workspaces.length) {
    return "-"
  }

  return user.workspaces
    .map((workspace) => displayWorkspaceName(workspace, t))
    .join(t("列表分隔符"))
}

export function formatUserTeams(user: User, t: TFunction) {
  if (!user.teams.length) {
    return "-"
  }

  return user.teams
    .map((team) => displayTeamName(team, t))
    .join(t("列表分隔符"))
}

export function getUserRoleLabel(user: User, t: TFunction) {
  if (user.is_global_admin) {
    return t("全局管理员")
  }

  if (user.workspaces.some((workspace) => workspace.role === "admin")) {
    return t("工作空间管理员")
  }

  if (user.teams.some((team) => team.role === "admin")) {
    return t("团队管理员")
  }

  return t("普通用户")
}

export function getUserRoleKey(user: User): UserRoleFilter {
  if (user.is_global_admin) {
    return "global_admin"
  }

  if (user.workspaces.some((workspace) => workspace.role === "admin")) {
    return "workspace_admin"
  }

  if (user.teams.some((team) => team.role === "admin")) {
    return "team_admin"
  }

  return "member"
}

export function memberRoleClass(isAdmin: boolean) {
  return isAdmin
    ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
    : "border-border/80 bg-muted/60 text-muted-foreground"
}

export function getUserRoleClass(user: User) {
  const role = getUserRoleKey(user)

  if (role === "global_admin") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
  }

  if (role === "workspace_admin") {
    return "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-300"
  }

  if (role === "team_admin") {
    return "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:border-rose-400/30 dark:bg-rose-400/10 dark:text-rose-300"
  }

  return "border-border/80 bg-muted/60 text-muted-foreground"
}

export type AuditDetailEntry = {
  key: string
  label: string
  value: string
}

/**
 * Extracts populated audit detail fields with localized labels and values.
 *
 * @param details - The audit detail fields and their values
 * @param t - The localization function used for labels and delimiters
 * @returns Populated detail entries in insertion order
 */
export function getAuditDetailEntries(
  details: Record<string, unknown>,
  t: TFunction
): AuditDetailEntry[] {
  return Object.entries(details)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([key, value]) => {
      const labelKey = AUDIT_DETAIL_LABEL_KEYS[key]
      return {
        key,
        label: labelKey ? t(labelKey) : t("其他字段"),
        value: formatAuditDetailValue(key, value, t),
      }
    })
}

/**
 * Formats audit detail fields into a localized, delimiter-separated string.
 *
 * @param details - The audit detail fields and their values
 * @param t - The localization function used for labels and delimiters
 * @returns A localized representation of the populated details, or `"-"` when no values remain
 */
export function formatAuditDetails(
  details: Record<string, unknown>,
  t: TFunction
) {
  const entries = getAuditDetailEntries(details, t)
  if (!entries.length) {
    return "-"
  }

  return entries
    .map((entry) => `${entry.label}: ${entry.value}`)
    .join(t("详情分隔符"))
}

function formatAuditDetailValue(
  key: string,
  value: unknown,
  t: TFunction
): string {
  if (Array.isArray(value)) {
    return value
      .map((item) => formatAuditDetailValue(key, item, t))
      .join(t("列表分隔符"))
  }

  if (typeof value === "boolean") {
    return value ? t("是") : t("否")
  }

  if (
    (key === "network_rules" || key === "previous_network_rules") &&
    value && typeof value === "object"
  ) {
    const actions = { allow: t("始终允许"), ask: t("每次询问"), deny: t("拒绝") }
    const rules = Object.entries(value).map(([domain, action]) =>
      `${domain} (${actions[action as keyof typeof actions]})`
    )
    return rules.join(t("列表分隔符")) || t("未配置")
  }

  if (key === "status" && typeof value === "string") {
    const labelKey = STATUS_LABEL_KEYS[value]
    return labelKey ? t(labelKey) : value
  }

  return String(value)
}
