"use client"

import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import Link from "next/link"
import {
  BrainIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  PauseCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import { OperationNotification } from "@/components/app/operation-notification"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  getMemoryProfile,
  listMemoryProjects,
  updateMemoryPreferences,
  saveUserMemory,
  deleteUserMemory,
  type MemoryCategory,
  type MemoryDraft,
  type MemoryProfile,
  type MemoryProject,
  type UserMemory,
} from "@/lib/api/memories"
import { publicChatUrl } from "@/lib/api/public-chat-projects"
import { formatDate } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import type { AppNotification } from "@/lib/notifications"
import { cn } from "@/lib/utils"
import { languageLocales, type TranslationKey } from "@/i18n"
import { InterestTopics } from "./interest-topics"

const categories: Record<MemoryCategory, TranslationKey> = {
  preference: "沟通与工作偏好",
  background: "明确背景",
  goal: "长期目标",
  project: "项目记忆",
  progress: "项目进度",
  experience: "Agent 经验",
  episode: "历史任务",
}

const manualCategories: MemoryCategory[] = [
  "preference",
  "background",
  "goal",
  "project",
]
const categoryOrder: MemoryCategory[] = [
  ...manualCategories,
  "progress",
  "experience",
  "episode",
]

type CategoryFilter = "all" | MemoryCategory
type OriginFilter = "all" | UserMemory["origin"]

const emptyDraft: MemoryDraft = {
  category: "preference",
  key: "",
  content: "",
  project_id: "",
  expires_at: null,
}

const SWITCH_CLASS =
  "relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-muted-foreground/35 transition-colors outline-none after:absolute after:top-0.5 after:left-0.5 after:size-4 after:rounded-full after:bg-background after:shadow-sm after:transition-transform checked:bg-primary checked:after:translate-x-4 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:after:transition-none"

function originLabelKey(origin: UserMemory["origin"]): TranslationKey {
  if (origin === "manual") return "手动添加"
  if (origin === "explicit") return "明确要求记住"
  return "自动提取"
}

function Choice({
  label,
  children,
  disabled,
  readOnly,
}: {
  label: string
  children: React.ReactNode
  disabled?: boolean
  readOnly?: boolean
}) {
  if (readOnly)
    return <p className="break-words text-muted-foreground">{label}</p>
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          className="w-full justify-between font-normal"
        >
          <span className="truncate">{label}</span>
          <ChevronDownIcon className="shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="max-w-80">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

export type UserMemoryPageState = {
  token: AccessToken | null
  userId: string
  workspaceId: string
  profile: MemoryProfile
  projects: MemoryProject[]
}

type UserMemoryPageProps = {
  cachedState?: UserMemoryPageState | null
  onStateChange?: (state: UserMemoryPageState) => void
}

export function UserMemoryPage({
  cachedState = null,
  onStateChange,
}: UserMemoryPageProps = {}) {
  const { me, selectedWorkspaceId } = useSession()
  return (
    <MemoryPageContent
      key={`${selectedWorkspaceId ?? ""}:${me?.user.id ?? ""}`}
      workspaceId={selectedWorkspaceId}
      userId={me?.user.id ?? ""}
      cachedState={cachedState?.userId === me?.user.id ? cachedState : null}
      onStateChange={onStateChange}
    />
  )
}

function MemoryPageContent({
  workspaceId,
  userId,
  cachedState,
  onStateChange,
}: UserMemoryPageProps & { workspaceId: string | null; userId: string }) {
  const { t, language } = useLanguage()
  const { getToken, isAuthenticated, isSessionRestored } = useSession()
  const token = isAuthenticated ? getToken : null
  const [state, setState] = React.useState<UserMemoryPageState | null>(
    cachedState ?? null
  )
  const profile =
    state?.token === token && state.workspaceId === workspaceId
      ? state.profile
      : null
  const projects = React.useMemo(
    () =>
      state?.token === token && state.workspaceId === workspaceId
        ? state.projects
        : [],
    [state, token, workspaceId]
  )
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const activeLoad = React.useRef<AbortController | null>(null)
  const [attempt, retry] = React.useReducer((value) => value + 1, 0)
  const [busy, setBusy] = React.useState(false)
  const [notification, setNotification] =
    React.useState<AppNotification | null>(null)
  const [editor, setEditor] = React.useState<{
    item?: UserMemory
    draft: MemoryDraft
  } | null>(null)
  const [confirm, confirmDialog] = useConfirmDialog()
  const [categoryFilter, setCategoryFilter] =
    React.useState<CategoryFilter>("all")
  const [originFilter, setOriginFilter] = React.useState<OriginFilter>("all")
  const [projectFilter, setProjectFilter] = React.useState<string>("all")
  const [searchQuery, setSearchQuery] = React.useState("")
  const keyInputId = React.useId()
  const contentInputId = React.useId()

  React.useEffect(() => {
    if (state?.token === token && state.workspaceId === workspaceId) {
      onStateChange?.(state)
    }
  }, [onStateChange, state, token, workspaceId])

  React.useEffect(() => {
    if (!token || !workspaceId) return
    const controller = new AbortController()
    activeLoad.current = controller
    Promise.all([
      getMemoryProfile(workspaceId, token, controller.signal),
      listMemoryProjects(workspaceId, token, controller.signal),
    ])
      .then(([nextProfile, { items }]) => {
        if (!controller.signal.aborted) {
          setState({
            token,
            userId,
            workspaceId,
            profile: nextProfile,
            projects: items,
          })
          setLoadError(null)
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setLoadError(getErrorMessage(error, t))
      })
    return () => controller.abort()
  }, [workspaceId, userId, token, attempt, t])

  const projectNames = React.useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects]
  )

  const categoryCounts = React.useMemo(() => {
    const counts: Record<CategoryFilter, number> = {
      all: profile?.items.length ?? 0,
      preference: 0,
      background: 0,
      goal: 0,
      project: 0,
      progress: 0,
      experience: 0,
      episode: 0,
    }
    for (const item of profile?.items ?? []) {
      counts[item.category] += 1
    }
    return counts
  }, [profile])

  const filteredItems = React.useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase()
    return (profile?.items ?? []).filter((item) => {
      if (categoryFilter !== "all" && item.category !== categoryFilter)
        return false
      if (originFilter !== "all" && item.origin !== originFilter) return false
      if (projectFilter !== "all" && item.project_id !== projectFilter)
        return false
      if (!query) return true
      const projectName = item.project_id
        ? (projectNames.get(item.project_id) ?? "")
        : ""
      return [
        item.key,
        item.content,
        item.source_quote,
        projectName,
        item.agent_name || item.agent_id,
      ]
        .join("\n")
        .toLocaleLowerCase()
        .includes(query)
    })
  }, [
    categoryFilter,
    originFilter,
    profile,
    projectFilter,
    projectNames,
    searchQuery,
  ])

  const visibleGroups = React.useMemo(() => {
    const keys =
      categoryFilter === "all" ? categoryOrder : [categoryFilter]
    return keys
      .map((category) => ({
        category,
        items: filteredItems.filter((item) => item.category === category),
      }))
      .filter((group) => group.items.length > 0)
  }, [categoryFilter, filteredItems])

  async function mutate(
    action: () => Promise<MemoryProfile | void>,
    success = t("记忆设置已更新"),
    notify: (value: AppNotification) => void = setNotification
  ) {
    if (!token || busy) return false
    activeLoad.current?.abort()
    setBusy(true)
    try {
      const updated = await action()
      const next = updated ?? (await getMemoryProfile(workspaceId!, token))
      setState((current) =>
        current?.token === token && current.workspaceId === workspaceId
          ? { ...current, profile: next }
          : current
      )
      notify({
        id: Date.now(),
        kind: "success",
        message: success,
      })
      return true
    } catch (error) {
      notify({
        id: Date.now(),
        kind: "error",
        message: getErrorMessage(error, t),
      })
      return false
    } finally {
      setBusy(false)
    }
  }

  async function remove(item?: UserMemory) {
    if (!token || busy) return
    const accepted = await confirm({
      title: item ? t("删除记忆") : t("清空全部记忆"),
      description: item
        ? t("删除后将不再用于后续回答和推荐，历史对话仍会保留。")
        : t("将清空当前工作空间的个人记忆、兴趣主题和相关记录，历史对话仍会保留。"),
      destructive: true,
    })
    if (accepted)
      await mutate(() => deleteUserMemory(workspaceId!, token, item?.id))
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!token || !editor || busy) return
    if (
      await mutate(() =>
        saveUserMemory(workspaceId!, token, editor.draft, editor.item?.id)
      )
    )
      setEditor(null)
  }

  function change(patch: Partial<MemoryDraft>) {
    setEditor((current) =>
      current ? { ...current, draft: { ...current.draft, ...patch } } : current
    )
  }

  function openCreateDialog() {
    const initialCategory =
      categoryFilter !== "all" &&
      manualCategories.includes(categoryFilter) &&
      (categoryFilter !== "project" || projects.length > 0)
        ? categoryFilter
        : "preference"
    const initialProjectId =
      initialCategory === "project"
        ? projectFilter !== "all"
          ? projectFilter
          : (projects[0]?.id ?? "")
        : projectFilter !== "all"
          ? projectFilter
          : ""
    setEditor({
      draft: {
        ...emptyDraft,
        category: initialCategory,
        project_id: initialProjectId,
      },
    })
  }

  function scopeLabel(item: UserMemory) {
    const project = item.project_id
      ? (projectNames.get(item.project_id) ?? t("项目记忆"))
      : ""
    if (!item.agent_id) return project || t("个人记忆")
    return [
      item.agent_name || item.agent_id,
      t(item.access_source === "console" ? "控制台" : "Agent 对话"),
      project,
    ]
      .filter(Boolean)
      .join(" · ")
  }

  const taskMemory = editor?.item?.agent_id ? editor.item : null
  const locale = languageLocales[language]

  return (
    <>
      <Card className="min-w-0 gap-0 overflow-hidden border-border/70 py-0 shadow-sm lg:h-full lg:min-h-0">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-4">
          <div className="flex min-w-0 flex-1 basis-80 items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background">
              <BrainIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <h1 className="text-base leading-snug font-semibold">
                {t("记忆与个性化")}
              </h1>
              <CardDescription>
                {t(
                  "当前工作空间的 Agent 共享你的个人记忆。项目记忆仅在对应项目内使用。任务记忆按 Agent 和对话入口区分。当前要求优先。"
                )}
              </CardDescription>
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {profile ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                disabled={busy}
                onClick={() => void remove()}
              >
                <Trash2Icon className="size-4" />
                {t("清空全部记忆")}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={t("刷新")}
              title={t("刷新")}
              disabled={!profile || busy}
              onClick={() => retry()}
            >
              <RefreshCwIcon className="size-4" />
            </Button>
            {profile && workspaceId && token ? (
              <InterestTopics
                workspaceId={workspaceId}
                token={token}
                interests={profile.interests ?? []}
                busy={busy}
                mutate={mutate}
              />
            ) : null}
            {profile ? (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={openCreateDialog}
              >
                <PlusIcon className="size-4" />
                {t("添加记忆")}
              </Button>
            ) : null}
          </div>
        </CardHeader>

        {profile ? (
          <>
            <section
              aria-label={t("记忆设置")}
              className="grid gap-3 border-b bg-muted/20 px-4 py-3 md:grid-cols-2 md:gap-6"
            >
              <label className="flex cursor-pointer items-center justify-between gap-4 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{t("使用长期记忆")}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t("用于后续回答和相关问题推荐，关闭后暂停读取和更新。")}
                  </span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className={SWITCH_CLASS}
                  checked={profile.enabled}
                  disabled={busy}
                  onChange={(event) =>
                    void mutate(() =>
                      updateMemoryPreferences(workspaceId!, token!, {
                        enabled: event.target.checked,
                        automatic: profile.automatic,
                      })
                    )
                  }
                />
              </label>
              <label
                className={cn(
                  "flex items-center justify-between gap-4 text-sm",
                  profile.enabled
                    ? "cursor-pointer"
                    : "cursor-not-allowed opacity-60"
                )}
              >
                <span className="min-w-0">
                  <span className="font-medium">{t("自动记忆")}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t(
                      "从对话中提取长期记忆、建议兴趣主题，并总结任务进度和经验。关闭后仍可手动添加或明确要求记住。"
                    )}
                  </span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className={SWITCH_CLASS}
                  checked={profile.automatic}
                  disabled={busy || !profile.enabled}
                  onChange={(event) =>
                    void mutate(() =>
                      updateMemoryPreferences(workspaceId!, token!, {
                        enabled: profile.enabled,
                        automatic: event.target.checked,
                      })
                    )
                  }
                />
              </label>
            </section>

            {!profile.enabled ? (
              <div
                role="status"
                className="flex items-center gap-2 border-b bg-muted/35 px-4 py-2 text-xs text-muted-foreground"
              >
                <PauseCircleIcon className="size-3.5 shrink-0" />
                <span>{t("长期记忆已暂停，不会参与回答或更新。")}</span>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b px-4 py-2.5">
              <div
                role="group"
                aria-label={t("记忆分类")}
                className="inline-flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-muted/60 p-1"
              >
                {(
                  [
                    { key: "all" as const, label: t("全部") },
                    ...categoryOrder.map((category) => ({
                      key: category,
                      label: t(categories[category]),
                    })),
                  ] as const
                ).map((tab) => {
                  const isActive = categoryFilter === tab.key
                  const count = categoryCounts[tab.key]
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => setCategoryFilter(tab.key)}
                      className={cn(
                        "inline-flex min-h-[var(--theme-control-small-height)] max-w-full items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium whitespace-normal [overflow-wrap:anywhere] max-sm:min-h-10 transition-[background-color,color,box-shadow] duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                        isActive
                          ? "bg-background text-foreground shadow-xs ring-1 ring-border/50 dark:ring-border"
                          : "text-muted-foreground hover:bg-background/60 hover:text-foreground"
                      )}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={cn(
                          "tabular-nums",
                          isActive || count > 0
                            ? "font-semibold text-foreground"
                            : "font-normal text-muted-foreground"
                        )}
                      >
                        {count}
                      </span>
                    </button>
                  )
                })}
              </div>

              <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
                <div className="relative min-w-0 flex-1 sm:w-52 sm:flex-none">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="h-9 bg-background pl-9"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder={t("搜索记忆")}
                    aria-label={t("搜索记忆")}
                  />
                </div>
                <FilterDropdown
                  className="h-9 w-36 bg-background max-sm:w-full"
                  value={originFilter}
                  onChange={(value) => setOriginFilter(value as OriginFilter)}
                  ariaLabel={t("筛选记忆来源")}
                  options={[
                    { value: "all", label: t("全部来源") },
                    { value: "manual", label: t("手动添加或编辑") },
                    { value: "explicit", label: t("明确要求记住") },
                    { value: "automatic", label: t("自动提取") },
                  ]}
                />
                {projects.length > 0 ? (
                  <FilterDropdown
                    className="h-9 w-36 bg-background max-sm:w-full"
                    value={projectFilter}
                    onChange={setProjectFilter}
                    ariaLabel={t("筛选项目")}
                    options={[
                      { value: "all", label: t("全部项目") },
                      ...projects.map((project) => ({
                        value: project.id,
                        label: project.name,
                      })),
                    ]}
                  />
                ) : null}
              </div>
            </div>
          </>
        ) : null}

        <CardContent className="min-w-0 px-0 sm:px-0 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-hidden">
          {!isSessionRestored || (token && !profile && !loadError) ? (
            <div className="flex min-h-40 items-center justify-center lg:flex-1">
              <p
                role="status"
                className="flex items-center gap-2 text-sm text-muted-foreground"
              >
                <LoaderCircleIcon className="size-4 animate-spin" />
                {t("正在加载")}
              </p>
            </div>
          ) : !token ? (
            <div className="flex min-h-40 items-center justify-center px-4 lg:flex-1">
              <Link href="/login" className="text-sm underline">
                {t("请先登录")}
              </Link>
            </div>
          ) : !workspaceId ? (
            <div className="flex min-h-40 items-center justify-center px-4 lg:flex-1">
              <p role="status" className="text-sm text-muted-foreground">
                {t("当前没有可用工作空间")}
              </p>
            </div>
          ) : loadError ? (
            <div className="flex min-h-40 flex-wrap items-center justify-center gap-2 px-4 lg:flex-1">
              <p role="alert" className="text-sm text-destructive">
                {loadError}
              </p>
              <Button variant="outline" size="sm" onClick={() => retry()}>
                {t("重试")}
              </Button>
            </div>
          ) : profile && !profile.items.length ? (
            <div className="flex min-h-40 items-center justify-center px-4 lg:flex-1">
              <p className="text-center text-sm text-muted-foreground">
                {t("暂无长期记忆，可以手动添加，或在对话中明确要求记住。")}
              </p>
            </div>
          ) : profile && !filteredItems.length ? (
            <div className="flex min-h-40 items-center justify-center px-4 lg:flex-1">
              <p className="text-center text-sm text-muted-foreground">
                {t("暂无匹配的记忆")}
              </p>
            </div>
          ) : profile ? (
            <div
              className={cn(
                "min-w-0 overflow-y-auto overscroll-contain bg-background lg:min-h-0 lg:flex-1",
                !profile.enabled && "opacity-70"
              )}
            >
              {visibleGroups.map((group) => (
                <section key={group.category}>
                  {categoryFilter === "all" ? (
                    <h2 className="sticky top-0 z-10 flex items-center gap-2 border-b bg-[color-mix(in_oklch,var(--muted)_45%,var(--background))] px-4 py-2 text-xs font-medium text-muted-foreground">
                      <span>{t(categories[group.category])}</span>
                      <span className="tabular-nums">{group.items.length}</span>
                    </h2>
                  ) : null}
                  <div className="divide-y">
                    {group.items.map((item) => {
                      const isExpired = Boolean(
                        item.expires_at &&
                          new Date(item.expires_at).getTime() <= Date.now()
                      )

                      return (
                        <article
                          key={item.id}
                          className="min-w-0 px-4 py-3.5 transition-colors hover:bg-muted/25"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                <p className="text-sm font-medium break-words text-foreground">
                                  {item.key}
                                </p>
                                <span className="max-w-full rounded-md border border-border/70 bg-muted/50 px-1.5 py-0.5 text-[11px] font-medium break-words text-muted-foreground">
                                  {scopeLabel(item)}
                                </span>
                                <span className="inline-flex items-center rounded-md bg-muted/50 px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                  {item.agent_id && item.origin === "manual"
                                    ? t("手动编辑")
                                    : t(originLabelKey(item.origin))}
                                </span>
                                {item.expires_at ? (
                                  <span
                                    className={cn(
                                      "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] tabular-nums",
                                      isExpired
                                        ? "border border-destructive/25 bg-destructive/5 text-destructive"
                                        : "bg-muted/50 text-muted-foreground"
                                    )}
                                  >
                                    {formatDate(item.expires_at, locale)}{" "}
                                    {t(isExpired ? "已过期" : "到期")}
                                  </span>
                                ) : null}
                              </div>
                              <p className="mt-1.5 max-w-3xl text-sm leading-6 break-words whitespace-pre-wrap text-foreground/90">
                                {item.content}
                              </p>
                              {item.source_quote ? (
                                <details className="group mt-2 max-w-3xl text-xs text-muted-foreground">
                                  <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium text-muted-foreground transition-colors hover:text-foreground [&::-webkit-details-marker]:hidden">
                                    <ChevronRightIcon className="size-3.5 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" />
                                    <span>{t("查看记忆来源")}</span>
                                  </summary>
                                  <div className="mt-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
                                    <p className="break-words whitespace-pre-wrap text-foreground/85">
                                      {item.source_quote}
                                    </p>
                                    {item.access_source !== "console" &&
                                    item.source_conversation_id &&
                                    item.source_agent_id ? (
                                      <Link
                                        className="mt-1.5 inline-block font-medium text-primary underline-offset-4 hover:underline"
                                        href={publicChatUrl(
                                          item.source_agent_id,
                                          item.source_conversation_id,
                                          item.project_id || null
                                        )}
                                      >
                                        {t("打开来源对话")}
                                      </Link>
                                    ) : item.agent_id ? (
                                      <p className="mt-1.5">
                                        {t("来源对话不可用")}
                                      </p>
                                    ) : null}
                                  </div>
                                </details>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={busy}
                                aria-label={t("编辑记忆：{key}", {
                                  key: item.key,
                                })}
                                onClick={() =>
                                  setEditor({
                                    item,
                                    draft: {
                                      category: item.category,
                                      key: item.key,
                                      content: item.content,
                                      project_id: item.project_id,
                                      expires_at: item.expires_at,
                                    },
                                  })
                                }
                              >
                                {t("编辑")}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                disabled={busy}
                                aria-label={t("删除记忆：{key}", {
                                  key: item.key,
                                })}
                                onClick={() => void remove(item)}
                              >
                                <Trash2Icon className="size-4" />
                              </Button>
                            </div>
                          </div>
                        </article>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setEditor(null)
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {editor?.item ? t("编辑记忆") : t("添加记忆")}
            </DialogTitle>
            <DialogDescription>
              {t("只记录希望在后续对话中复用的信息，请勿填写密码或密钥。")}
            </DialogDescription>
          </DialogHeader>
          {editor ? (
            <form className="space-y-4" onSubmit={save}>
              <div className="space-y-1.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={keyInputId} className="font-medium">
                    {t("记忆主题")}
                  </label>
                  <span
                    aria-hidden="true"
                    className="text-xs text-muted-foreground tabular-nums"
                  >
                    {editor.draft.key.length} / 80
                  </span>
                </div>
                <Input
                  id={keyInputId}
                  value={editor.draft.key}
                  maxLength={80}
                  required
                  disabled={busy}
                  onChange={(event) => change({ key: event.target.value })}
                />
              </div>
              <div className="space-y-1.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={contentInputId} className="font-medium">
                    {t("记忆内容")}
                  </label>
                  <span
                    aria-hidden="true"
                    className="text-xs text-muted-foreground tabular-nums"
                  >
                    {editor.draft.content.length} / 600
                  </span>
                </div>
                <textarea
                  id={contentInputId}
                  className="min-h-28 w-full rounded-lg border bg-transparent p-3 text-sm leading-6 outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                  value={editor.draft.content}
                  maxLength={600}
                  required
                  disabled={busy}
                  onChange={(event) => change({ content: event.target.value })}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 text-sm">
                  <span className="font-medium">{t("记忆分类")}</span>
                  <Choice
                    label={t(categories[editor.draft.category])}
                    disabled={busy}
                    readOnly={Boolean(taskMemory)}
                  >
                    {manualCategories.map((category) => (
                      <DropdownMenuItem
                        key={category}
                        disabled={category === "project" && !projects.length}
                        onSelect={() =>
                          change({
                            category,
                            ...(category === "project" &&
                            !editor.draft.project_id
                              ? { project_id: projects[0]?.id ?? "" }
                              : {}),
                          })
                        }
                      >
                        {t(categories[category])}
                      </DropdownMenuItem>
                    ))}
                  </Choice>
                </div>
                <div className="space-y-1.5 text-sm">
                  <span className="font-medium">{t("适用范围")}</span>
                  <Choice
                    label={
                      taskMemory
                        ? scopeLabel(taskMemory)
                        : editor.draft.project_id
                          ? (projectNames.get(editor.draft.project_id) ??
                            t("项目记忆"))
                          : t("个人记忆")
                    }
                    disabled={busy}
                    readOnly={Boolean(taskMemory)}
                  >
                    <DropdownMenuItem
                      disabled={editor.draft.category === "project"}
                      onSelect={() => change({ project_id: "" })}
                    >
                      {t("个人记忆")}
                    </DropdownMenuItem>
                    {projects.map((project) => (
                      <DropdownMenuItem
                        key={project.id}
                        onSelect={() => change({ project_id: project.id })}
                      >
                        {project.name}
                      </DropdownMenuItem>
                    ))}
                  </Choice>
                </div>
              </div>
              <div className="space-y-1.5 text-sm">
                <span className="font-medium">{t("有效期")}</span>
                <Choice
                  label={
                    editor.draft.expires_at
                      ? formatDate(editor.draft.expires_at, locale)
                      : t("长期保留")
                  }
                  disabled={busy}
                >
                  <DropdownMenuItem
                    onSelect={() => change({ expires_at: null })}
                  >
                    {t("长期保留")}
                  </DropdownMenuItem>
                  {[30, 90].map((days) => (
                    <DropdownMenuItem
                      key={days}
                      onSelect={() =>
                        change({
                          expires_at: new Date(
                            Date.now() + days * 86400000
                          ).toISOString(),
                        })
                      }
                    >
                      {t("{days} 天", { days })}
                    </DropdownMenuItem>
                  ))}
                </Choice>
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => setEditor(null)}
                >
                  {t("取消")}
                </Button>
                <Button
                  type="submit"
                  disabled={
                    busy ||
                    !editor.draft.key.trim() ||
                    !editor.draft.content.trim()
                  }
                >
                  {busy ? <LoaderCircleIcon className="animate-spin" /> : null}
                  {t("保存")}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
      {confirmDialog}
      <OperationNotification
        notification={notification}
        onDismiss={() => setNotification(null)}
      />
    </>
  )
}
