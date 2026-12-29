"use client"

import type { AccessToken } from "@/lib/api-client"
import type { AgentDetailView } from "@/lib/agent-views"
import * as React from "react"
import dynamic from "next/dynamic"
import { PageLoading } from "@/components/app/page-loading"
import {
  ChartNoAxesColumnIcon,
  ClipboardIcon,
  CodeXmlIcon,
  CopyIcon,
  EyeIcon,
  ExternalLinkIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  ScrollTextIcon,
  SettingsIcon,
  ShieldCheckIcon,
  Trash2Icon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  UsersIcon,
} from "lucide-react"

import { EmbedSettingsDialog } from "@/components/agents/embed-settings-dialog"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { MarkdownContent } from "@/components/knowledge/markdown-content"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import {
  createAgentApiCredential,
  listAgentApiCredentials,
  listAgentConversationUsers,
  listAgentLogs,
  revokeAgentApiCredential,
  rotateAgentApiCredential,
  type Agent,
  type AgentApiCredential,
  type AgentConversationUser,
  type AgentLog,
  type PaginatedResponse,
} from "@/lib/api/agents"
import { applicationApiBaseUrl } from "@/lib/api/application-model"
import { copyText } from "@/lib/clipboard"
import { formatDateTime } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { withArtifactDownloadLinksInContent } from "@/lib/tool-display"
import type { TFunction } from "@/i18n"
import { useListLayout } from "@/lib/use-media-query"

type PanelProps = {
  agent: Agent
  token: AccessToken
  workspaceId: string
  t: TFunction
  notify: (kind: "success" | "error", message: string) => void
}

type AgentOverviewPanelProps = PanelProps & {
  canViewCredentials: boolean
  canManageCredentials: boolean
}

const AgentMonitoringPanel = dynamic(
  () =>
    import("@/components/agents/agent-monitoring-panel").then(
      (mod) => mod.AgentMonitoringPanel
    ),
  { ssr: false, loading: () => <PageLoading /> }
)

export function agentWorkspaceNavigation(
  activeView: AgentDetailView,
  canEdit: boolean,
  t: TFunction
) {
  const navigationItems = [
    { view: "overview" as const, label: t("概览"), icon: LayoutDashboardIcon },
    { view: "settings" as const, label: t("设置"), icon: SettingsIcon },
    { view: "logs" as const, label: t("对话日志"), icon: ScrollTextIcon },
    {
      view: "monitoring" as const,
      label: t("监控统计"),
      icon: ChartNoAxesColumnIcon,
    },
    { view: "users" as const, label: t("对话用户"), icon: UsersIcon },
  ].filter(
    (item) => canEdit || ["overview", "settings"].includes(item.view)
  )
  const active =
    navigationItems.find((item) => item.view === activeView) ?? navigationItems[0]
  return {
    navigationItems,
    visibleActiveView: active.view,
    currentViewLabel: active.label,
  }
}

export function AgentManagementPanel({
  view,
  canManagePublishing,
  ...props
}: PanelProps & {
  view: Exclude<AgentDetailView, "settings">
  canManagePublishing: boolean
}) {
  const { agent, t } = props
  const key = `${agent.id}:${view}`
  if (
    view === "overview" &&
    agent.published &&
    agent.publication_scope === "private"
  ) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <section className="mx-auto max-w-[1600px] space-y-3 rounded-xl border bg-background p-5 shadow-xs">
          <h2 className="text-base font-semibold">{t("私有")}</h2>
          <p className="text-sm text-muted-foreground">
            {t("仅创建者本人登录后可使用此 Agent。")}
          </p>
          {agent.can_edit ? (
            <Button type="button" variant="outline" size="sm" asChild>
              <a href={`/chat/${agent.id}`} target="_blank" rel="noreferrer">
                <ExternalLinkIcon data-icon="inline-start" />
                {t("打开链接")}
              </a>
            </Button>
          ) : null}
        </section>
      </div>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-muted/20">
      {view === "overview" ? (
        <AgentOverviewPanel
          key={key}
          {...props}
          canViewCredentials={agent.can_edit}
          canManageCredentials={canManagePublishing && agent.can_edit}
        />
      ) : view === "logs" ? (
        <AgentLogsPanel key={key} {...props} />
      ) : view === "monitoring" ? (
        <AgentMonitoringPanel key={key} {...props} />
      ) : (
        <AgentConversationUsersPanel key={key} {...props} />
      )}
    </div>
  )
}

const EMPTY_PAGINATION = { limit: 20, offset: 0 }

function usePaginatedList<TItem>(
  fetcher: (
    token: AccessToken,
    workspaceId: string,
    agentId: string,
    pagination: typeof EMPTY_PAGINATION
  ) => Promise<PaginatedResponse<TItem>>,
  token: AccessToken,
  workspaceId: string,
  agentId: string,
  onError: (error: unknown) => string
) {
  const [items, setItems] = React.useState<TItem[]>([])
  const [pagination, setPagination] = React.useState(EMPTY_PAGINATION)
  const [total, setTotal] = React.useState(0)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const request = React.useRef(0)

  const load = React.useCallback(async (offset: number) => {
    const id = ++request.current
    setLoading(true)
    setError(null)
    try {
      const response = await fetcher(token, workspaceId, agentId, { ...EMPTY_PAGINATION, offset })
      if (id !== request.current) return
      setItems(response.items)
      setTotal(response.total)
      setPagination({ limit: response.limit, offset: response.offset })
    } catch (cause) {
      if (id === request.current) setError(onError(cause))
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [agentId, fetcher, onError, token, workspaceId])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void load(0)
    return () => { request.current += 1 }
  }, [load])

  return { items, pagination, total, loading, error, load }
}

function localeFor(language: string) {
  return language === "en"
    ? "en-US"
    : language === "zh-Hant"
      ? "zh-TW"
      : "zh-CN"
}

function sourceLabel(source: AgentLog["access_source"], t: TFunction) {
  if (source === "automation") return t("自动化")
  if (source === "public") return t("对话页")
  if (source === "api") return t("API")
  return t("控制台")
}

/**
 * Resolves a localized label for a run status.
 *
 * @param status - The run status to label
 * @param t - The translation function used to localize recognized statuses
 * @returns The localized status label, or the original status when no label is defined
 */
function statusLabel(status: string, t: TFunction) {
  const labels: Record<string, string> = {
    queued: t("排队中"),
    running: t("运行中"),
    succeeded: t("成功"),
    failed: t("失败"),
    cancelled: t("已取消"),
    awaiting_approval: t("等待确认"),
    awaiting_input: t("等待回答"),
    awaiting_child: t("等待子任务"),
  }
  return labels[status] ?? status
}

/**
 * Renders a localized indicator for positive, negative, or absent feedback.
 *
 * @param value - The feedback classification to display
 * @param t - The translation function used for feedback labels
 */
function FeedbackIndicator({
  value,
  t,
}: {
  value?: "positive" | "negative" | null
  t: TFunction
}) {
  const label =
    value === "positive"
      ? t("点赞")
      : value === "negative"
        ? t("点踩")
        : t("暂无反馈")
  const Icon = value === "positive" ? ThumbsUpIcon : ThumbsDownIcon

  return value ? (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={`inline-flex items-center gap-1 ${value === "positive" ? "text-emerald-600 dark:text-emerald-400" : "text-destructive"}`}
    >
      <Icon className="size-4" aria-hidden="true" />
      <span>{label}</span>
    </span>
  ) : (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="text-muted-foreground"
    >
      —
    </span>
  )
}

export function AgentOverviewPanel({
  agent,
  token,
  workspaceId,
  canViewCredentials,
  canManageCredentials,
  t,
  notify,
}: AgentOverviewPanelProps) {
  const { language } = useLanguage()
  const [confirmAction, confirmDialog] = useConfirmDialog()
  const [origin, setOrigin] = React.useState("")
  const [credentials, setCredentials] = React.useState<AgentApiCredential[]>([])
  const [isEmbedOpen, setIsEmbedOpen] = React.useState(false)
  const [isKeyDialogOpen, setIsKeyDialogOpen] = React.useState(false)
  const [isLoadingKeys, setIsLoadingKeys] = React.useState(false)
  const [isKeySaving, setIsKeySaving] = React.useState(false)
  const [newKeyName, setNewKeyName] = React.useState("")
  const [oneTimeToken, setOneTimeToken] = React.useState<string | null>(null)
  const [oneTimeTokenName, setOneTimeTokenName] = React.useState("")
  const [keyAction, setKeyAction] = React.useState<string | null>(null)

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    setOrigin(window.location.origin)
  }, [])

  const loadCredentials = React.useCallback(async () => {
    if (!canViewCredentials) return
    setIsLoadingKeys(true)
    try {
      const response = await listAgentApiCredentials(
        token,
        workspaceId,
        agent.id
      )
      setCredentials(response.items)
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setIsLoadingKeys(false)
    }
  }, [agent.id, canViewCredentials, notify, t, token, workspaceId])

  const publicUrl = origin ? `${origin}/chat/${agent.id}` : `/chat/${agent.id}`
  const apiKind = agent.app_type === "workflow" ? "workflow-api" : "agent-api"
  const apiBaseUrl = applicationApiBaseUrl(origin)
  const docsUrl = origin
    ? `${origin}/${apiKind}/${agent.id}/docs`
    : `/${apiKind}/${agent.id}/docs`

  async function handleCopy(value: string, successMessage = t("已复制")) {
    try {
      await copyText(value)
      notify("success", successMessage)
    } catch {
      notify("error", t("复制失败"))
    }
  }

  async function handleCreateKey(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const name = newKeyName.trim()
    if (!name || isKeySaving) return
    setIsKeySaving(true)
    try {
      const response = await createAgentApiCredential(
        token,
        workspaceId,
        agent.id,
        name
      )
      setOneTimeToken(response.token)
      setOneTimeTokenName(response.credential.name)
      setNewKeyName("")
      setCredentials((current) => [response.credential, ...current])
      notify("success", t("API Key 已创建"))
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setIsKeySaving(false)
    }
  }

  async function handleRotateKey(credential: AgentApiCredential) {
    if (keyAction) return
    setKeyAction(credential.id)
    try {
      const response = await rotateAgentApiCredential(
        token,
        workspaceId,
        agent.id,
        credential.id
      )
      setOneTimeToken(response.token)
      setOneTimeTokenName(response.credential.name)
      setCredentials((current) =>
        current.map((item) =>
          item.id === credential.id ? response.credential : item
        )
      )
      notify("success", t("API Key 已轮换"))
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setKeyAction(null)
    }
  }

  async function handleRevokeKey(credential: AgentApiCredential) {
    if (
      keyAction ||
      !(await confirmAction({
        description: t("确定撤销此 API Key 吗？"),
        confirmLabel: t("撤销"),
        destructive: true,
      }))
    ) {
      return
    }
    setKeyAction(credential.id)
    try {
      await revokeAgentApiCredential(
        token,
        workspaceId,
        agent.id,
        credential.id
      )
      setCredentials((current) =>
        current.map((item) =>
          item.id === credential.id
            ? { ...item, revoked_at: new Date().toISOString() }
            : item
        )
      )
      notify("success", t("API Key 已撤销"))
    } catch (error) {
      notify("error", getErrorMessage(error, t))
    } finally {
      setKeyAction(null)
    }
  }

  function closeKeyDialog(open: boolean) {
    setIsKeyDialogOpen(open)
    if (!open) {
      setOneTimeToken(null)
      setOneTimeTokenName("")
      setNewKeyName("")
    }
  }

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <section className="mx-auto w-full max-w-[1600px] rounded-xl border bg-background p-5 shadow-xs">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <ShieldCheckIcon className="size-5" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold">{t("公开访问与 API")}</h2>
              <p className="mt-1 text-sm [overflow-wrap:anywhere] break-words text-muted-foreground">
                {agent.description || t("暂无描述")}
              </p>
            </div>
          </div>
          <Badge variant={agent.published ? "default" : "outline"}>
            {t(agent.published ? "已发布" : "未发布")}
          </Badge>
        </div>

        <div className="mt-5 divide-y overflow-hidden rounded-lg border xl:grid xl:grid-cols-3 xl:divide-x xl:divide-y-0">
          <div className="min-w-0 p-4 sm:p-5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <ExternalLinkIcon className="size-4 text-primary" />
              {t("公开访问链接")}
            </div>
            <p
              className="mt-3 truncate rounded-md bg-muted/50 px-3 py-2 font-mono text-xs text-foreground"
              title={publicUrl}
            >
              {publicUrl}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {!agent.published ? (
                <p className="w-full text-xs text-muted-foreground">
                  {t("发布后此链接才可访问。")}
                </p>
              ) : null}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleCopy(publicUrl)}
              >
                <CopyIcon data-icon="inline-start" />
                {t("复制链接")}
              </Button>
              <Button type="button" variant="outline" size="sm" asChild>
                <a href={publicUrl} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon data-icon="inline-start" />
                  {t("打开链接")}
                </a>
              </Button>
            </div>
          </div>

          <div className="min-w-0 p-4 sm:p-5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <CodeXmlIcon className="size-4 text-primary" />
              {t("嵌入网站")}
            </div>
            <p className="mt-3 rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {t(
                canManageCredentials
                  ? "在网页中直接显示对话或添加悬浮窗口。"
                  : "仅有应用编辑权限的工作空间管理员可设置嵌入。"
              )}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-3"
              disabled={!canManageCredentials}
              onClick={() => setIsEmbedOpen(true)}
            >
              <CodeXmlIcon data-icon="inline-start" />
              {t("获取嵌入代码")}
            </Button>
            {isEmbedOpen && canManageCredentials ? (
              <EmbedSettingsDialog
                key={agent.id}
                agent={agent}
                token={token}
                workspaceId={workspaceId}
                onClose={() => setIsEmbedOpen(false)}
                onCopy={handleCopy}
                notify={notify}
              />
            ) : null}
          </div>

          <div className="min-w-0 p-4 sm:p-5">
            <div className="flex items-center gap-2 text-sm font-medium">
              <KeyRoundIcon className="size-4 text-primary" />
              {t("API 访问")}
            </div>
            <div className="mt-3 flex items-baseline gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs">
              <span className="shrink-0 text-muted-foreground">{t("Base URL")}</span>
              <code className="min-w-0 break-all" title={apiBaseUrl}>
                {apiBaseUrl}
              </code>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" asChild>
                <a href={docsUrl} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon data-icon="inline-start" />
                  {t("API 文档")}
                </a>
              </Button>
              {canViewCredentials ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setIsKeyDialogOpen(true)
                    void loadCredentials()
                  }}
                >
                  <KeyRoundIcon data-icon="inline-start" />
                  {t(canManageCredentials ? "管理 API Key" : "查看 API Key")}
                </Button>
              ) : null}
            </div>
            {canViewCredentials ? (
              <Dialog open={isKeyDialogOpen} onOpenChange={closeKeyDialog}>
                <DialogContent className="max-h-[min(720px,calc(100svh-2rem))] overflow-y-auto sm:max-w-2xl">
                  <DialogHeader>
                    <DialogTitle>
                      {t(
                        canManageCredentials ? "管理 API Key" : "查看 API Key"
                      )}
                    </DialogTitle>
                    <DialogDescription>
                      {t(
                        canManageCredentials
                          ? "创建、轮换或撤销用于 API 访问的凭据。"
                          : "查看 API 凭据元信息。"
                      )}
                    </DialogDescription>
                  </DialogHeader>
                  {canManageCredentials && oneTimeToken ? (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
                      <p className="text-sm font-medium">
                        {t("一次性 API Key")}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t("请立即复制并妥善保存，关闭后将无法再次查看。")}
                      </p>
                      <div className="mt-3 flex items-center gap-2">
                        <code className="min-w-0 flex-1 rounded-md bg-background px-3 py-2 text-xs break-all">
                          {oneTimeToken}
                        </code>
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          aria-label={t("复制 API Key")}
                          title={t("复制 API Key")}
                          onClick={() =>
                            void handleCopy(oneTimeToken, t("API Key 已复制"))
                          }
                        >
                          <ClipboardIcon />
                        </Button>
                      </div>
                      <p className="mt-2 text-xs text-muted-foreground">
                        {oneTimeTokenName}
                      </p>
                    </div>
                  ) : null}
                  {canManageCredentials ? (
                    <form
                      className="flex flex-col gap-3 sm:flex-row sm:items-end"
                      onSubmit={handleCreateKey}
                    >
                      <label className="min-w-0 flex-1 text-sm font-medium">
                        {t("名称")}
                        <Input
                          className="mt-1.5"
                          value={newKeyName}
                          onChange={(event) =>
                            setNewKeyName(event.target.value)
                          }
                          placeholder={t("例如：生产服务")}
                          maxLength={120}
                        />
                      </label>
                      <Button
                        type="submit"
                        disabled={isKeySaving || !newKeyName.trim()}
                      >
                        {isKeySaving ? (
                          <LoaderCircleIcon className="animate-spin" />
                        ) : (
                          <KeyRoundIcon />
                        )}
                        {t("创建 Key")}
                      </Button>
                    </form>
                  ) : null}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-medium">
                        {t("已有 API Key")}
                      </h3>
                      {isLoadingKeys ? (
                        <LoaderCircleIcon className="size-4 animate-spin text-muted-foreground" />
                      ) : null}
                    </div>
                    {credentials.length === 0 && !isLoadingKeys ? (
                      <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
                        {t("暂无 API Key")}
                      </p>
                    ) : (
                      <div className="divide-y rounded-lg border">
                        {credentials.map((credential) => (
                          <div
                            key={credential.id}
                            className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium">
                                {credential.name}
                              </p>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {credential.hint} ·{" "}
                                {formatDateTime(
                                  credential.created_at,
                                  localeFor(language)
                                )}
                              </p>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {t("最近访问")}:{" "}
                                {credential.last_used_at
                                  ? formatDateTime(
                                      credential.last_used_at,
                                      localeFor(language)
                                    )
                                  : "-"}
                              </p>
                              {credential.revoked_at ? (
                                <Badge variant="secondary" className="mt-2">
                                  {t("已撤销")}
                                </Badge>
                              ) : null}
                            </div>
                            {canManageCredentials && !credential.revoked_at ? (
                              <div className="flex shrink-0 gap-2">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  disabled={Boolean(keyAction)}
                                  onClick={() =>
                                    void handleRotateKey(credential)
                                  }
                                >
                                  {keyAction === credential.id ? (
                                    <LoaderCircleIcon className="animate-spin" />
                                  ) : (
                                    <RefreshCwIcon />
                                  )}
                                  {t("轮换")}
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="text-destructive hover:text-destructive"
                                  disabled={Boolean(keyAction)}
                                  onClick={() =>
                                    void handleRevokeKey(credential)
                                  }
                                >
                                  <Trash2Icon />
                                  {t("撤销")}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <DialogFooter>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => closeKeyDialog(false)}
                    >
                      {t("关闭")}
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            ) : (
              <p className="mt-4 text-xs text-muted-foreground">
                {t("仅工作空间管理员可管理 API Key。")}
              </p>
            )}
          </div>
        </div>
      </section>
      {confirmDialog}
    </div>
  )
}

function Pagination({
  offset,
  limit,
  total,
  loading,
  onPrevious,
  onNext,
  t,
}: {
  offset: number
  limit: number
  total: number
  loading: boolean
  onPrevious: () => void
  onNext: () => void
  t: TFunction
}) {
  if (!total) return null
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-xs text-muted-foreground tabular-nums">
      <span>
        {t("显示 {from}-{to}，共 {total} 条", {
          from: total ? offset + 1 : 0,
          to: Math.min(offset + limit, total),
          total,
        })}
      </span>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || offset === 0}
          onClick={onPrevious}
        >
          {t("上一页")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading || offset + limit >= total}
          onClick={onNext}
        >
          {t("下一页")}
        </Button>
      </div>
    </div>
  )
}

/**
 * Displays paginated conversation logs for an agent and provides detailed log views.
 *
 * @param agent - The agent whose conversation logs are displayed
 * @param token - The authentication token used to load logs
 * @param workspaceId - The workspace containing the agent
 * @param t - The translation function for localized text
 * @param notify - The function used to report loading errors
 */
export function AgentLogsPanel({
  agent,
  token,
  workspaceId,
  t,
  notify,
}: PanelProps) {
  const { language } = useLanguage()
  const [selectedLog, setSelectedLog] = React.useState<AgentLog | null>(null)
  const { containerRef, showCards } = useListLayout(762)
  const handleError = React.useCallback(
    (error: unknown) => {
      const message = getErrorMessage(error, t)
      notify("error", message)
      return message
    },
    [notify, t]
  )
  const { items, pagination, total, loading, error, load } =
    usePaginatedList<AgentLog>(
      listAgentLogs, token, workspaceId, agent.id, handleError
    )
  return (
    <div ref={containerRef} className="space-y-4 p-(--theme-page-padding)">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t("对话日志")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("查看来自对话页、API、控制台和自动化的运行记录。")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void load(pagination.offset)}
        >
          <RefreshCwIcon data-icon="inline-start" className={loading ? "motion-safe:animate-spin" : undefined} />
          {t("刷新")}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div aria-busy={loading}>
        {loading && !items.length ? (
          <div className="flex min-h-40 items-center justify-center rounded-xl border bg-background text-sm text-muted-foreground">
            <LoaderCircleIcon className="mr-2 size-4 animate-spin" />
            {t("正在加载")}
          </div>
        ) : !items.length && error ? null : items.length === 0 ? (
          <p className="rounded-xl border bg-background p-8 text-center text-sm text-muted-foreground">
            {t("暂无对话日志")}
          </p>
        ) : (
          <>
            {showCards ? (
              <ul className="flex flex-col gap-2">
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      className="w-full rounded-xl border bg-background p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setSelectedLog(item)}
                    >
                      <p className="line-clamp-2 text-sm font-medium break-words">
                        {item.question || t("未提供问题")}
                      </p>
                      {item.last_error ? (
                        <p className="mt-1 line-clamp-2 text-xs break-words text-destructive">
                          {getErrorMessage(new Error(item.last_error), t)}
                        </p>
                      ) : null}
                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <Badge variant="outline">
                          {sourceLabel(item.access_source, t)}
                        </Badge>
                        <span className="min-w-0 flex-1 truncate">
                          {item.display_name || item.consumer_id}
                        </span>
                        <span>{statusLabel(item.status, t)}</span>
                        <FeedbackIndicator value={item.feedback} t={t} />
                      </div>
                      <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
                        {formatDateTime(item.created_at, localeFor(language))}
                        <EyeIcon className="size-3.5" />
                      </p>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
            <div className="overflow-x-auto rounded-xl border bg-background">
              <table className="w-full min-w-[760px] text-left text-sm">
                <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-medium">{t("问题")}</th>
                    <th className="px-4 py-3 font-medium">{t("来源")}</th>
                    <th className="px-4 py-3 font-medium">{t("用户")}</th>
                    <th className="px-4 py-3 font-medium">{t("状态")}</th>
                    <th className="px-4 py-3 font-medium">{t("反馈")}</th>
                    <th className="px-4 py-3 font-medium">{t("时间")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((item) => (
                    <tr
                      key={item.id}
                      className="cursor-pointer align-top hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                      role="button"
                      tabIndex={0}
                      aria-label={t("查看日志详情")}
                      onClick={() => setSelectedLog(item)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault()
                          setSelectedLog(item)
                        }
                      }}
                    >
                      <td className="max-w-[360px] px-4 py-3">
                        <p className="truncate" title={item.question}>
                          {item.question || t("未提供问题")}
                        </p>
                        {item.last_error ? (
                          <p
                            className="mt-1 truncate text-xs text-destructive"
                            title={getErrorMessage(new Error(item.last_error), t)}
                          >
                            {getErrorMessage(new Error(item.last_error), t)}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant="outline">
                          {sourceLabel(item.access_source, t)}
                        </Badge>
                      </td>
                      <td className="px-4 py-3">
                        {item.display_name || item.consumer_id}
                      </td>
                      <td className="px-4 py-3">
                        {statusLabel(item.status, t)}
                      </td>
                      <td className="px-4 py-3">
                        <FeedbackIndicator value={item.feedback} t={t} />
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground">
                        <span className="inline-flex items-center gap-2">
                          {formatDateTime(item.created_at, localeFor(language))}
                          <EyeIcon className="size-3.5" />
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </>
        )}
      </div>
      <Pagination
        offset={pagination.offset}
        limit={pagination.limit}
        total={total}
        loading={loading}
        onPrevious={() =>
          void load(Math.max(0, pagination.offset - pagination.limit))
        }
        onNext={() => void load(pagination.offset + pagination.limit)}
        t={t}
      />
      <Dialog
        open={Boolean(selectedLog)}
        onOpenChange={(open) => {
          if (!open) setSelectedLog(null)
        }}
      >
        <DialogContent className="max-h-[min(760px,calc(100svh-2rem))] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("对话详情")}</DialogTitle>
            <DialogDescription>
              {selectedLog
                ? `${sourceLabel(selectedLog.access_source, t)} · ${formatDateTime(selectedLog.created_at, localeFor(language))}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {selectedLog ? (
            <div className="space-y-4">
              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("问题")}
                </h3>
                <p className="mt-1 text-sm [overflow-wrap:anywhere] break-words whitespace-pre-wrap">
                  {selectedLog.question || t("未提供问题")}
                </p>
              </section>
              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("反馈")}
                </h3>
                <div className="mt-1">
                  <FeedbackIndicator value={selectedLog.feedback} t={t} />
                </div>
              </section>
              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("结果")}
                </h3>
                <div className="mt-1 rounded-lg border bg-muted/20 p-3">
                  {selectedLog.result ? (
                    <MarkdownContent
                      content={withArtifactDownloadLinksInContent(
                        selectedLog.result
                      )}
                      className="[overflow-wrap:anywhere] break-words"
                    />
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {t(
                        agent.app_type === "workflow"
                          ? "工作流未返回结果"
                          : "Agent 未返回结果"
                      )}
                    </p>
                  )}
                </div>
              </section>
              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("错误")}
                </h3>
                <p
                  className={
                    selectedLog.last_error
                      ? "mt-1 text-sm [overflow-wrap:anywhere] break-words whitespace-pre-wrap text-destructive"
                      : "mt-1 text-sm text-muted-foreground"
                  }
                >
                  {selectedLog.last_error
                    ? getErrorMessage(new Error(selectedLog.last_error), t)
                    : t("暂无错误")}
                </p>
              </section>
              <section>
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t("模型用量")}
                </h3>
                <pre className="mt-1 overflow-x-auto rounded-lg border bg-muted/30 p-3 text-xs">
                  {JSON.stringify(selectedLog.model_usage, null, 2)}
                </pre>
              </section>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  )
}

export function AgentConversationUsersPanel({
  agent,
  token,
  workspaceId,
  t,
  notify,
}: PanelProps) {
  const { language } = useLanguage()
  const { containerRef, showCards } = useListLayout(762)
  const handleError = React.useCallback(
    (error: unknown) => {
      const message = getErrorMessage(error, t)
      notify("error", message)
      return message
    },
    [notify, t]
  )
  const { items, pagination, total, loading, error, load } =
    usePaginatedList<AgentConversationUser>(
      listAgentConversationUsers, token, workspaceId, agent.id, handleError
    )
  return (
    <div ref={containerRef} className="space-y-4 p-(--theme-page-padding)">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t("对话用户")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("了解参与对话的用户和访问来源。")}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loading}
          onClick={() => void load(pagination.offset)}
        >
          <RefreshCwIcon data-icon="inline-start" className={loading ? "motion-safe:animate-spin" : undefined} />
          {t("刷新")}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div aria-busy={loading}>
        {loading && !items.length ? (
          <div className="flex min-h-40 items-center justify-center rounded-xl border bg-background text-sm text-muted-foreground">
            <LoaderCircleIcon className="mr-2 size-4 animate-spin" />
            {t("正在加载")}
          </div>
        ) : !items.length && error ? null : items.length === 0 ? (
          <p className="rounded-xl border bg-background p-8 text-center text-sm text-muted-foreground">
            {t("暂无对话用户")}
          </p>
        ) : (
          <>
            {showCards ? (
              <ul className="flex flex-col gap-2">
                {items.map((item) => (
                  <li
                    key={`${item.access_source}:${item.consumer_id}`}
                    className="rounded-xl border bg-background p-3"
                  >
                    <p className="truncate text-sm font-medium">
                      {item.display_name || t("匿名用户")}
                    </p>
                    <p className="mt-1 truncate font-mono text-xs text-muted-foreground">
                      {item.consumer_id}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <Badge variant="outline">
                        {sourceLabel(item.access_source, t)}
                      </Badge>
                      <span>
                        {t("对话 / 运行")}:{" "}
                        <span className="tabular-nums">
                          {item.conversation_count} / {item.run_count}
                        </span>
                      </span>
                    </div>
                    <dl className="mt-2 space-y-1 text-xs text-muted-foreground">
                      <div className="flex items-center justify-between gap-2">
                        <dt>{t("首次访问")}</dt>
                        <dd className="text-foreground/80">
                          {formatDateTime(
                            item.first_seen_at,
                            localeFor(language)
                          )}
                        </dd>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <dt>{t("最近访问")}</dt>
                        <dd className="text-foreground/80">
                          {formatDateTime(
                            item.last_seen_at,
                            localeFor(language)
                          )}
                        </dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            ) : (
            <div className="overflow-x-auto rounded-xl border bg-background">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="border-b bg-muted/30 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-medium">{t("用户")}</th>
                    <th className="px-4 py-3 font-medium">{t("来源")}</th>
                    <th className="px-4 py-3 font-medium">{t("首次访问")}</th>
                    <th className="px-4 py-3 font-medium">{t("最近访问")}</th>
                    <th className="px-4 py-3 font-medium">
                      {t("对话 / 运行")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {items.map((item) => (
                    <tr key={`${item.access_source}:${item.consumer_id}`}>
                      <td className="px-4 py-3">
                        <p className="font-medium">
                          {item.display_name || t("匿名用户")}
                        </p>
                        <p className="mt-1 truncate text-xs text-muted-foreground">
                          {item.consumer_id}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant="outline">
                          {sourceLabel(item.access_source, t)}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground">
                        {formatDateTime(
                          item.first_seen_at,
                          localeFor(language)
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap text-muted-foreground">
                        {formatDateTime(item.last_seen_at, localeFor(language))}
                      </td>
                      <td className="px-4 py-3 tabular-nums">
                        {item.conversation_count} / {item.run_count}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
          </>
        )}
      </div>
      <Pagination
        offset={pagination.offset}
        limit={pagination.limit}
        total={total}
        loading={loading}
        onPrevious={() =>
          void load(Math.max(0, pagination.offset - pagination.limit))
        }
        onNext={() => void load(pagination.offset + pagination.limit)}
        t={t}
      />
    </div>
  )
}
