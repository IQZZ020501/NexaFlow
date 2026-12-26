"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import {
  BoxesIcon,
  CheckIcon,
  ChevronDownIcon,
  LoaderCircleIcon,
  SparklesIcon,
  UserRoundIcon,
  WrenchIcon,
} from "lucide-react"

import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import { StatusBadge } from "@/components/knowledge/status-badges"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import {
  grantAgentPermission,
  listAllAgents,
  revokeAgentPermission,
  type Agent,
} from "@/lib/api/agents"
import {
  listAllKnowledgeBases,
  revokeKnowledgeBasePermission,
  upsertKnowledgeBasePermission,
  type KnowledgeBaseListItem,
} from "@/lib/api/knowledge"
import {
  getToolSourcePermission,
  listAllToolPermissions,
  listAllTools,
  revokeToolPermission,
  setToolPermission,
  setToolSourcePermission,
  type ToolSummary,
} from "@/lib/api/tools"
import {
  listAllWorkspaceMembers,
  listMemberResourcePermissions,
  type WorkspaceMember,
} from "@/lib/api/system"
import { displayWorkspaceName, getMembershipRole } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { ApiError } from "@/lib/api-client"
import type { TFunction } from "@/i18n"
import { groupTools, toolGroupName } from "@/lib/tool-groups"
import { cn } from "@/lib/utils"

export type ResourcePermissionPageType = "apps" | "knowledge" | "tools"
type PermissionValue = "none" | "view" | "manage"
type ResourceGrant = {
  value: PermissionValue | "mixed"
  toolIds?: string[]
}

type ResourceRow = {
  id: string
  name: string
  description?: string
  status: string
  ownerId: string | null
  toolSource?: { id: string; count: number }
}

const PAGE_CONFIG = {
  apps: { label: "应用", icon: SparklesIcon, color: "text-violet-600" },
  knowledge: { label: "知识库", icon: KnowledgeIcon, color: "text-blue-600" },
  tools: { label: "工具", icon: WrenchIcon, color: "text-emerald-600" },
} as const

const RESOURCE_PERMISSION_TYPES: ResourcePermissionPageType[] = [
  "apps",
  "knowledge",
  "tools",
]

const PERMISSION_TABLE_COLUMNS =
  "gap-4 md:grid-cols-[minmax(0,1fr)_minmax(250px,0.8fr)] md:px-6"

export function ResourcePermissionNavGroup({
  activeType,
  onSelect,
}: {
  activeType?: ResourcePermissionPageType
  onSelect: (
    event: React.MouseEvent<HTMLAnchorElement>,
    type: ResourcePermissionPageType
  ) => void
}) {
  const { t } = useLanguage()

  return (
    <details
      className="group max-sm:flex max-sm:min-w-0 max-sm:items-center max-sm:gap-1"
      open={Boolean(activeType)}
    >
      <summary
        className={cn(
          "flex min-w-32 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-3 py-1.5 text-left text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground max-sm:min-h-11 max-sm:w-auto max-sm:shrink-0 max-sm:snap-start max-sm:whitespace-nowrap lg:min-w-0 [&::-webkit-details-marker]:hidden",
          activeType &&
            "bg-foreground text-background hover:bg-foreground hover:text-background"
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <BoxesIcon className="size-4 shrink-0" />
          <span>{t("资源授权")}</span>
        </span>
        <ChevronDownIcon className="size-4 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <div className="mt-1 space-y-0.5 border-l pl-3 max-sm:mt-0 max-sm:flex max-sm:min-w-0 max-sm:shrink-0 max-sm:gap-1 max-sm:space-y-0 max-sm:border-l-0 max-sm:pl-0 lg:ml-3">
        {RESOURCE_PERMISSION_TYPES.map((type) => {
          const config = PAGE_CONFIG[type]
          const Icon = config.icon
          return (
            <a
              key={type}
              href={`/system/permissions?type=${type}`}
              aria-current={activeType === type ? "page" : undefined}
              onClick={(event) => onSelect(event, type)}
              className={cn(
                "flex w-full items-center justify-start gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-sm:w-auto max-sm:shrink-0 max-sm:snap-start max-sm:whitespace-nowrap",
                activeType === type && "bg-primary/10 text-primary"
              )}
            >
              <Icon className="size-4 shrink-0" />
              <span>{t(config.label)}</span>
            </a>
          )
        })}
      </div>
    </details>
  )
}

function rowsForApps(items: Agent[]): ResourceRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    status: item.status,
    ownerId: item.created_by_user_id,
  }))
}

function rowsForKnowledge(items: KnowledgeBaseListItem[]): ResourceRow[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    description: item.description,
    status: item.status,
    ownerId: item.created_by_user_id,
  }))
}

function rowsForTools(items: ToolSummary[], t: TFunction): ResourceRow[] {
  // System builtins are already public and personal integrations are private.
  const shareable = items.filter(
    (tool) =>
      tool.can_manage &&
      tool.kind !== "integration" &&
      !(tool.kind === "builtin" && tool.created_by_user_id === null)
  )
  return groupTools(shareable).map((group) => {
    const tool = group.tools[0]!
    const isService = tool.kind === "mcp"
    return {
      id: isService ? group.id : tool.id,
      name: toolGroupName(group, t),
      status: group.tools.some((item) => item.status === "active")
        ? "active"
        : tool.status,
      ownerId: tool.created_by_user_id,
      toolSource: isService
        ? { id: tool.source.id, count: group.tools.length }
        : undefined,
    }
  })
}

function isPermissionLocked(
  resource: ResourceRow,
  member: WorkspaceMember,
  type: ResourcePermissionPageType
) {
  return (
    resource.ownerId === member.user.id ||
    (type === "tools" && !resource.toolSource && member.role === "admin")
  )
}

function isMissingMember(cause: unknown) {
  return (
    cause instanceof ApiError &&
    cause.status === 404 &&
    cause.message === "Workspace member not found."
  )
}

function permissionLabel(
  value: PermissionValue,
  type: ResourcePermissionPageType,
  t: TFunction
) {
  if (value === "manage") return type === "tools" ? t("使用") : t("管理")
  if (value === "view") return t("查看")
  return t("不授权")
}

export function ResourcePermissionsPage({
  type,
}: {
  type: ResourcePermissionPageType
}) {
  const { t } = useLanguage()
  const session = useSession()
  // The provider rebuilds its context value on every render, so effects and
  // callbacks must depend on the stable fields they use; depending on the
  // object itself makes each provider render (including a notification)
  // refetch every table.
  const { notify, getToken, isAuthenticated } = session
  const token = isAuthenticated ? getToken : null
  const actorId = session.me?.user.id
  const router = useRouter()
  const config = PAGE_CONFIG[type]
  const ResourceIcon = config.icon
  const [resources, setResources] = React.useState<ResourceRow[]>([])
  const [resourcesType, setResourcesType] =
    React.useState<ResourcePermissionPageType>(type)
  const [members, setMembers] = React.useState<WorkspaceMember[]>([])
  const [selectedMemberId, setSelectedMemberId] = React.useState<string | null>(
    null
  )
  const [permissionByResource, setPermissionByResource] = React.useState<
    Record<string, ResourceGrant>
  >({})
  const [memberSearch, setMemberSearch] = React.useState("")
  const [isLoading, setIsLoading] = React.useState(true)
  const [isPermissionsLoading, setIsPermissionsLoading] = React.useState(false)
  const [busyResourceId, setBusyResourceId] = React.useState<string | null>(
    null
  )
  const [error, setError] = React.useState<string | null>(null)
  const [permissionError, setPermissionError] = React.useState<string | null>(
    null
  )
  const [loadedCatalog, setLoadedCatalog] = React.useState<{
    scope: string
    requestId: number
  } | null>(null)
  const [loadedPermissionKey, setLoadedPermissionKey] =
    React.useState<string | null>(null)
  const resourcesRequestRef = React.useRef(0)
  const permissionsRequestRef = React.useRef(0)

  const manageableWorkspaces = React.useMemo(() => {
    const me = session.me
    if (!me) return []
    return session.workspaces.filter(
      (workspace) =>
        workspace.status === "active" &&
        (me.user.is_global_admin
          ? true
          : workspace.id === session.selectedWorkspaceId &&
            getMembershipRole(me, workspace.id) === "admin")
    )
  }, [session.me, session.selectedWorkspaceId, session.workspaces])
  const selectedWorkspaceId = session.selectedWorkspaceId
  const selectedWorkspace =
    manageableWorkspaces.find(
      (workspace) => workspace.id === selectedWorkspaceId
    ) ??
    manageableWorkspaces[0] ??
    null
  const canManage = Boolean(
    session.me &&
    selectedWorkspace &&
    (session.me.user.is_global_admin ||
      getMembershipRole(session.me, selectedWorkspace.id) === "admin")
  )
  const resourceScope = JSON.stringify([actorId, selectedWorkspace?.id, type])
  const hasLoadedResources = loadedCatalog?.scope === resourceScope

  React.useEffect(() => {
    if (
      session.isSessionRestored &&
      !session.isSessionLoading &&
      session.me &&
      !canManage
    ) {
      router.replace("/app/apps")
    }
  }, [
    canManage,
    router,
    session.isSessionLoading,
    session.isSessionRestored,
    session.me,
  ])

  const loadResources = React.useCallback(async () => {
    const requestId = ++resourcesRequestRef.current
    permissionsRequestRef.current += 1
    if (!token || !selectedWorkspace || !canManage) return
    setIsLoading(true)
    setError(null)
    try {
      const [nextResources, nextMembers] = await Promise.all([
        type === "apps"
          ? listAllAgents(token, selectedWorkspace.id).then(rowsForApps)
          : type === "knowledge"
            ? listAllKnowledgeBases(token, selectedWorkspace.id).then(
                rowsForKnowledge
              )
            : listAllTools(token, selectedWorkspace.id).then((items) =>
                rowsForTools(items, t)
              ),
        listAllWorkspaceMembers(token, selectedWorkspace.id),
      ])
      const activeMembers = nextMembers.filter(
        (member) => member.user.is_active
      )
      if (requestId !== resourcesRequestRef.current) return
      setResources(
        type === "tools"
          ? nextResources
          : nextResources.filter((resource) => resource.ownerId === actorId)
      )
      setResourcesType(type)
      setMembers(activeMembers)
      setSelectedMemberId((current) =>
        current && activeMembers.some((member) => member.user.id === current)
          ? current
          : (activeMembers[0]?.user.id ?? null)
      )
    } catch (cause) {
      if (requestId !== resourcesRequestRef.current) return
      setResources([])
      setMembers([])
      setSelectedMemberId(null)
      setError(getErrorMessage(cause, t))
    } finally {
      if (requestId === resourcesRequestRef.current) {
        setLoadedCatalog({ scope: resourceScope, requestId })
        setIsLoading(false)
      }
    }
  }, [actorId, canManage, resourceScope, selectedWorkspace, token, t, type])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadResources()
    return () => {
      resourcesRequestRef.current += 1
    }
  }, [loadResources])

  const selectedMember =
    hasLoadedResources
      ? members.find((member) => member.user.id === selectedMemberId) ?? null
      : null
  const permissionKey = JSON.stringify([
    resourceScope,
    selectedMember?.user.id,
    selectedMember?.role,
    resources.map((resource) => [
      resource.id,
      resource.ownerId,
      resource.toolSource?.count,
    ]),
  ])

  const removeMissingMember = React.useCallback(
    (userId: string) => {
      setMembers((current) =>
        current.filter((member) => member.user.id !== userId)
      )
      setSelectedMemberId(null)
      notify("info", t("工作空间成员已移除"))
    },
    [notify, t]
  )

  const loadPermissions = React.useCallback(async () => {
    const requestId = ++permissionsRequestRef.current
    // On tab reactivation the last catalog stays visible during its refresh.
    // Only query grants for the newest completed catalog.
    if (loadedCatalog?.requestId !== resourcesRequestRef.current) return
    setPermissionError(null)
    if (!token || !selectedWorkspace || !selectedMember) {
      setPermissionByResource({})
      setIsPermissionsLoading(false)
      return
    }
    if (resourcesType !== type) {
      // resources still belong to the previously active tab; the type switch
      // is in flight and would otherwise hit the wrong endpoint with stale ids.
      setPermissionByResource({})
      return
    }
    setIsPermissionsLoading(true)
    try {
      const entries: Array<[string, ResourceGrant]> = []
      const staleIds: string[] = []
      if (type === "tools") {
        await Promise.all(
          resources.map(async (resource) => {
            try {
              if (resource.toolSource) {
                if (isPermissionLocked(resource, selectedMember, type)) {
                  entries.push([resource.id, { value: "manage" }])
                  return
                }
                const grant = await getToolSourcePermission(
                  token,
                  selectedWorkspace.id,
                  resource.toolSource.id,
                  selectedMember.user.id
                )
                if (!grant.tool_ids.length) {
                  staleIds.push(resource.id)
                  return
                }
                entries.push([
                  resource.id,
                  {
                    value:
                      grant.permission === "use" ? "manage" : grant.permission,
                    toolIds: grant.tool_ids,
                  },
                ])
                return
              }
              const permissions = await listAllToolPermissions(
                token,
                selectedWorkspace.id,
                resource.id
              )
              const grant = permissions.find(
                (permission) => permission.user.id === selectedMember.user.id
              )
              const value =
                isPermissionLocked(resource, selectedMember, type) ||
                grant?.permission === "use"
                  ? "manage"
                  : grant
                    ? "view"
                    : "none"
              entries.push([resource.id, { value }])
            } catch (cause) {
              if (isMissingMember(cause)) throw cause
              if (cause instanceof ApiError && cause.status === 404) {
                // The resource was deleted after the list loaded; drop it
                // instead of failing the whole permission table.
                staleIds.push(resource.id)
              } else {
                throw cause
              }
            }
          })
        )
      } else {
        const grants = await listMemberResourcePermissions(
          token,
          selectedWorkspace.id,
          selectedMember.user.id,
          type === "apps" ? "agent" : "knowledge_base",
          resources.map((resource) => resource.id)
        )
        for (const resource of resources) {
          const grant = grants[resource.id]
          if (grant === undefined) {
            staleIds.push(resource.id)
            continue
          }
          const value =
            isPermissionLocked(resource, selectedMember, type) ||
            grant === "edit"
              ? "manage"
              : (grant ?? "none")
          entries.push([resource.id, { value }])
        }
      }
      if (requestId === permissionsRequestRef.current) {
        if (staleIds.length) {
          const stale = new Set(staleIds)
          setResources((current) =>
            current.filter((resource) => !stale.has(resource.id))
          )
          notify("info", t("部分资源已不存在，已从列表移除"))
        }
        setPermissionByResource(Object.fromEntries(entries))
      }
    } catch (cause) {
      if (requestId === permissionsRequestRef.current) {
        setPermissionByResource({})
        if (isMissingMember(cause)) removeMissingMember(selectedMember.user.id)
        else setPermissionError(getErrorMessage(cause, t))
      }
    } finally {
      if (requestId === permissionsRequestRef.current) {
        setLoadedPermissionKey(permissionKey)
        setIsPermissionsLoading(false)
      }
    }
  }, [
    loadedCatalog,
    notify,
    permissionKey,
    removeMissingMember,
    resources,
    resourcesType,
    selectedMember,
    selectedWorkspace,
    t,
    token,
    type,
  ])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadPermissions()
    return () => {
      permissionsRequestRef.current += 1
    }
  }, [loadPermissions])

  const filteredMembers = (hasLoadedResources ? members : []).filter((member) =>
    `${member.user.name} ${member.user.username} ${member.user.email}`
      .toLowerCase()
      .includes(memberSearch.trim().toLowerCase())
  )

  async function updatePermission(
    resource: ResourceRow,
    value: PermissionValue
  ) {
    if (!token || !selectedWorkspace || !selectedMember || busyResourceId)
      return
    if (isPermissionLocked(resource, selectedMember, type)) return
    if (type === "apps" && value === "manage") return
    const grant = permissionByResource[resource.id]
    if (!grant) return
    const requestId = permissionsRequestRef.current
    setBusyResourceId(resource.id)
    try {
      if (resource.toolSource) {
        if (!grant.toolIds?.length) return
        await setToolSourcePermission(
          token,
          selectedWorkspace.id,
          resource.toolSource.id,
          selectedMember.user.id,
          value === "manage" ? "use" : value,
          grant.toolIds
        )
      } else if (value === "none") {
        if (type === "apps")
          await revokeAgentPermission(
            token,
            selectedWorkspace.id,
            resource.id,
            selectedMember.user.id
          )
        else if (type === "knowledge")
          await revokeKnowledgeBasePermission(
            token,
            selectedWorkspace.id,
            resource.id,
            selectedMember.user.id
          )
        else
          await revokeToolPermission(
            token,
            selectedWorkspace.id,
            resource.id,
            selectedMember.user.id
          )
      } else if (type === "apps") {
        await grantAgentPermission(
          token,
          selectedWorkspace.id,
          resource.id,
          selectedMember.user.id
        )
      } else if (type === "knowledge") {
        await upsertKnowledgeBasePermission(
          token,
          selectedWorkspace.id,
          resource.id,
          selectedMember.user.id,
          value === "manage" ? "edit" : "view"
        )
      } else {
        await setToolPermission(
          token,
          selectedWorkspace.id,
          resource.id,
          selectedMember.user.id,
          value === "manage" ? "use" : "view"
        )
      }
      if (requestId !== permissionsRequestRef.current) return
      setPermissionByResource((current) => ({
        ...current,
        [resource.id]: { ...grant, value },
      }))
      notify("success", t("资源授权已更新"))
    } catch (cause) {
      if (requestId !== permissionsRequestRef.current) return
      if (isMissingMember(cause)) {
        removeMissingMember(selectedMember.user.id)
      } else if (
        resource.toolSource &&
        cause instanceof ApiError &&
        cause.status === 409
      ) {
        notify("info", t("工具列表已变更，请重新确认授权"))
        setLoadedPermissionKey(null)
        void loadResources()
      } else if (cause instanceof ApiError && cause.status === 404) {
        // The resource was deleted after the list loaded; drop it instead
        // of showing an error for a row that no longer exists.
        setResources((current) =>
          current.filter((item) => item.id !== resource.id)
        )
        notify("info", t("资源已不存在，已从列表移除"))
      } else {
        notify("error", getErrorMessage(cause, t))
      }
    } finally {
      setBusyResourceId(null)
    }
  }

  if (!session.me || !token || !canManage || !selectedWorkspace) return null

  return (
    <div
      aria-busy={!hasLoadedResources || isLoading || isPermissionsLoading}
      className="w-full min-w-0 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pr-1"
    >
      {error && hasLoadedResources ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-destructive">
            <p role="alert">{error}</p>
            <Button
              type="button"
              variant="outline"
              className="mt-3 text-foreground"
              onClick={() => {
                setLoadedCatalog(null)
                void loadResources()
              }}
            >
              {t("重试")}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 lg:h-full lg:grid-cols-[250px_minmax(0,1fr)] lg:grid-rows-1">
          <aside className="min-w-0 lg:min-h-0">
            <Card className="gap-4 py-5 lg:h-full lg:overflow-y-auto">
              <CardHeader className="shrink-0 gap-1 px-5">
                <CardTitle className="flex items-center gap-2">
                  <UserRoundIcon className="size-4" />
                  {t("工作空间")}
                </CardTitle>
                <CardDescription>{t("选择工作空间下的用户")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 px-3 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
                <FilterDropdown
                  ariaLabel={t("选择工作空间")}
                  modal={false}
                  value={selectedWorkspace.id}
                  onChange={session.selectWorkspace}
                  options={manageableWorkspaces.map((workspace) => ({
                    value: workspace.id,
                    label: displayWorkspaceName(workspace, t),
                  }))}
                  className="h-10 w-full shrink-0 justify-between px-3 font-normal"
                />
                <div className="border-t pt-4 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
                  <p className="mb-2 px-3 text-xs font-medium text-muted-foreground">
                    {t("工作空间成员")}
                  </p>
                  <Input
                    className="shrink-0"
                    value={memberSearch}
                    onChange={(event) => setMemberSearch(event.target.value)}
                    placeholder={t("搜索成员")}
                  />
                  <div className="mt-2 space-y-1 overflow-y-auto max-lg:max-h-[max(8rem,100svh-26rem)] lg:min-h-16 lg:flex-1 lg:overscroll-contain">
                    {!hasLoadedResources ? (
                      <div className="flex min-h-12 items-center justify-center gap-2 text-sm text-muted-foreground">
                        <LoaderCircleIcon className="size-4 animate-spin" />
                        {t("正在加载")}
                      </div>
                    ) : filteredMembers.length ? (
                      filteredMembers.map((member) => (
                        <button
                          key={member.user.id}
                          type="button"
                          className={cn(
                            "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left transition-colors hover:bg-muted",
                            member.user.id === selectedMemberId &&
                              "bg-primary/10 text-primary"
                          )}
                          onClick={() => setSelectedMemberId(member.user.id)}
                        >
                          <span className="min-w-0 flex-1 truncate text-sm">
                            {member.user.name}
                            <span className="block truncate text-xs text-muted-foreground">
                              {member.user.username}
                            </span>
                          </span>
                          {member.role === "admin" ? (
                            <Badge variant="secondary">{t("管理员")}</Badge>
                          ) : null}
                        </button>
                      ))
                    ) : (
                      <p className="px-3 py-2 text-sm text-muted-foreground">
                        {t("暂无成员")}
                      </p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          </aside>

          <Card className="min-w-0 gap-0 overflow-hidden py-0 lg:min-h-0">
            <CardHeader className="shrink-0 gap-1 border-b px-5 py-5">
              <CardTitle className="flex items-center gap-2">
                <ResourceIcon className={cn("size-5", config.color)} />
                {t(config.label)}
              </CardTitle>
              <CardDescription>
                {selectedMember
                  ? `${selectedMember.user.name} / ${selectedMember.user.username}`
                  : t("选择用户")}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 sm:px-0 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:overscroll-contain">
              <div
                className={cn(
                  "hidden border-b bg-[color-mix(in_oklch,var(--muted)_55%,var(--background))] py-2.5 text-xs font-medium text-muted-foreground md:grid lg:sticky lg:top-0 lg:z-10",
                  PERMISSION_TABLE_COLUMNS
                )}
              >
                <span>{t("名称")}</span>
                <span>{t("权限")}</span>
              </div>
              {!hasLoadedResources ||
              (selectedMember && loadedPermissionKey !== permissionKey) ? (
                <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-muted-foreground">
                  <LoaderCircleIcon className="size-4 animate-spin" />
                  {t("正在加载")}
                </div>
              ) : permissionError ? (
                <div className="py-10 text-center">
                  <p role="alert" className="text-sm text-destructive">
                    {permissionError}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    className="mt-3"
                    onClick={() => {
                      setLoadedPermissionKey(null)
                      void loadPermissions()
                    }}
                  >
                    {t("重试")}
                  </Button>
                </div>
              ) : resources.length ? (
                resources.map((resource) => {
                  const grant = permissionByResource[resource.id]
                  const value = grant?.value
                  const toolCount =
                    grant?.toolIds?.length ?? resource.toolSource?.count
                  const locked =
                    selectedMember &&
                    isPermissionLocked(resource, selectedMember, type)
                  const busy = busyResourceId === resource.id
                  return (
                    <div
                      key={resource.id}
                      className={cn(
                        "grid items-center max-md:mx-3 max-md:mt-3 max-md:rounded-xl max-md:border max-md:bg-background max-md:p-3 max-md:last:mb-3 md:border-b md:py-3.5 md:last:border-b-0",
                        PERMISSION_TABLE_COLUMNS
                      )}
                    >
                      <div
                        className={cn(
                          "min-w-0",
                          type === "tools" &&
                            "flex flex-wrap items-center gap-2"
                        )}
                      >
                        <p
                          className="truncate text-sm font-medium"
                          title={resource.name}
                        >
                          {resource.name}
                        </p>
                        {toolCount ? (
                          <span className="text-xs text-muted-foreground">
                            {toolCount === 1
                              ? t("1 个工具")
                              : t("{value} 个工具", { value: toolCount })}
                          </span>
                        ) : type !== "tools" ? (
                          <p className="truncate text-xs text-muted-foreground">
                            {resource.description || t("暂无描述")}
                          </p>
                        ) : null}
                        {value === "mixed" ? (
                          <Badge variant="secondary">{t("混合权限")}</Badge>
                        ) : null}
                        {resource.status !== "active" ? (
                          <StatusBadge status={resource.status} />
                        ) : null}
                      </div>
                      <div
                        role="radiogroup"
                        aria-label={resource.name}
                        className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm"
                      >
                        {(["none", "view", "manage"] as PermissionValue[]).map(
                          (permission) => (
                            <label
                              key={permission}
                              className={cn(
                                "inline-flex items-center gap-2 max-sm:min-h-11",
                                locked ||
                                  busy ||
                                  (type === "apps" && permission === "manage")
                                  ? "cursor-not-allowed opacity-60"
                                  : "cursor-pointer"
                              )}
                            >
                              <input
                                type="radio"
                                name={`${resource.id}-${selectedMember?.user.id}`}
                                checked={value === permission}
                                disabled={
                                  isLoading ||
                                  isPermissionsLoading ||
                                  !selectedMember ||
                                  !grant ||
                                  locked ||
                                  Boolean(busyResourceId) ||
                                  (type === "apps" && permission === "manage")
                                }
                                onChange={() =>
                                  void updatePermission(resource, permission)
                                }
                                className="size-4 accent-primary"
                              />
                              {permissionLabel(permission, type, t)}
                            </label>
                          )
                        )}
                        {busy ? (
                          <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" />
                        ) : locked ? (
                          <CheckIcon className="size-4 text-primary" />
                        ) : null}
                      </div>
                    </div>
                  )
                })
              ) : (
                <div className="py-16 text-center text-sm text-muted-foreground">
                  {type === "tools" ? t("暂无可授权的工具") : t("暂无数据")}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  )
}
