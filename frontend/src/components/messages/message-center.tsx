"use client"

import * as React from "react"
import {
  ArrowRightIcon,
  BellIcon,
  CheckCheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  MegaphoneIcon,
  PinIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useRouter } from "next/navigation"

import { TopLoadingBar } from "@/components/app/top-progress"
import { MarkdownContent } from "@/components/knowledge/markdown-content"
import {
  SystemPagination,
  type SystemPageSize,
} from "@/components/system/pagination-footer"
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useLanguage } from "@/contexts/language-provider"
import {
  useMessageCenter,
  useOptionalMessageCenter,
} from "@/contexts/message-center-context"
import { useSession } from "@/contexts/session-context"
import { languageLocales, type TFunction } from "@/i18n"
import { listMessages, type MessageItem } from "@/lib/api/messages"
import { formatDateTime } from "@/lib/display"
import { cn } from "@/lib/utils"

function messageTitle(message: MessageItem, t: TFunction) {
  if (message.kind !== "notification") return message.title
  const key = {
    succeeded: "自动化任务已完成：{name}",
    failed: "自动化任务执行失败：{name}",
    cancelled: "自动化任务已取消：{name}",
    awaiting_approval: "自动化任务等待审批：{name}",
    awaiting_input: "自动化任务等待输入：{name}",
  } as const
  return t(key[message.event_type], {
    name: message.automation_name ?? t("自动化任务"),
  })
}

function messageBody(message: MessageItem, t: TFunction) {
  if (message.kind !== "notification") return message.body
  const key = {
    succeeded: "自动化任务已完成。",
    failed: "自动化任务执行失败，请查看运行详情。",
    cancelled: "本次自动化执行已被取消。",
    awaiting_approval:
      "运行过程中触发了需要人工审批的工具调用，请前往执行详情处理。",
    awaiting_input: "工作流正等待补充表单输入，请前往执行详情提交后继续运行。",
  } as const
  return t(key[message.event_type])
}

function messageScopeLabel(message: MessageItem, t: TFunction) {
  if (message.scope_type === "global") return t("单条全局公告")
  if (message.scope_type === "personal") return t("自动化任务")
  return t("单条工作空间公告")
}

function formatMessageTime(value: string, locale: string) {
  return formatDateTime(value, locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function automationTarget(automationId: string, executionId: string | null) {
  return executionId
    ? `/app/automations/${encodeURIComponent(automationId)}?execution=${encodeURIComponent(executionId)}`
    : `/app/automations/${encodeURIComponent(automationId)}`
}

type MessageVisual = {
  icon: typeof CircleCheckIcon
  tileClass: string
}

const NOTIFICATION_VISUALS = {
  succeeded: {
    icon: CircleCheckIcon,
    tileClass:
      "bg-emerald-500/10 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-400",
  },
  failed: {
    icon: CircleAlertIcon,
    tileClass: "bg-destructive/10 text-destructive",
  },
  cancelled: {
    icon: CircleSlashIcon,
    tileClass: "bg-muted text-muted-foreground",
  },
  awaiting_approval: {
    icon: TriangleAlertIcon,
    tileClass:
      "bg-amber-500/10 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400",
  },
  awaiting_input: {
    icon: TriangleAlertIcon,
    tileClass:
      "bg-amber-500/10 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400",
  },
} as const satisfies Record<
  Extract<MessageItem, { kind: "notification" }>["event_type"],
  MessageVisual
>

const ANNOUNCEMENT_VISUALS = {
  info: {
    icon: MegaphoneIcon,
    tileClass: "bg-sky-500/10 text-sky-600 dark:bg-sky-400/15 dark:text-sky-400",
  },
  warning: {
    icon: TriangleAlertIcon,
    tileClass:
      "bg-amber-500/10 text-amber-600 dark:bg-amber-400/15 dark:text-amber-400",
  },
  critical: {
    icon: CircleAlertIcon,
    tileClass: "bg-destructive/10 text-destructive",
  },
} as const satisfies Record<MessageItem["severity"], MessageVisual>

function MessageIconBadge({
  message,
  size = "md",
}: {
  message: MessageItem
  size?: "sm" | "md" | "lg"
}) {
  const visual =
    message.kind === "notification"
      ? NOTIFICATION_VISUALS[message.event_type]
      : ANNOUNCEMENT_VISUALS[message.severity]
  const Icon = visual.icon
  const boxClass =
    size === "sm"
      ? "size-7 rounded-lg"
      : size === "lg"
        ? "size-9 rounded-xl"
        : "size-8 rounded-lg"
  const iconClass =
    size === "sm" ? "size-3.5" : size === "lg" ? "size-4.5" : "size-4"

  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center",
        boxClass,
        visual.tileClass
      )}
      aria-hidden="true"
    >
      <Icon className={iconClass} />
    </span>
  )
}

function MessagePreview({
  message,
  onSelect,
}: {
  message: MessageItem
  onSelect: () => void
}) {
  const { language, t } = useLanguage()
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      className={cn(
        "cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 whitespace-normal transition-colors",
        !message.is_read && "bg-primary/[0.04] dark:bg-primary/[0.08]"
      )}
    >
      <MessageIconBadge message={message} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="flex items-start gap-1.5">
          <span
            className={cn(
              "line-clamp-2 min-w-0 flex-1 text-[13px] leading-5",
              message.is_read
                ? "font-medium text-foreground/85"
                : "font-semibold text-foreground"
            )}
          >
            {messageTitle(message, t)}
          </span>
          {!message.is_read ? (
            <>
              <span
                className="mt-1.5 size-1.5 shrink-0 rounded-full bg-primary"
                aria-hidden="true"
              />
              <span className="sr-only">{t("未读消息")}</span>
            </>
          ) : null}
        </span>
        <span className="mt-1 flex items-center justify-between gap-2 text-[11px] leading-4 text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5 truncate">
            <span className="truncate">{messageScopeLabel(message, t)}</span>
            {message.pinned ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-muted px-1 py-0.25 text-[10px] text-foreground/75">
                <PinIcon className="size-2.5" />
                {t("置顶")}
              </span>
            ) : null}
          </span>
          <span className="shrink-0 tabular-nums">
            {formatMessageTime(message.published_at, languageLocales[language])}
          </span>
        </span>
      </span>
    </DropdownMenuItem>
  )
}

function MessageDetailsDialog({
  message,
  onOpenChange,
}: {
  message: MessageItem | null
  onOpenChange: (open: boolean) => void
}) {
  const { language, t } = useLanguage()

  return (
    <Dialog open={Boolean(message)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(80svh,48rem)] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        {message ? (
          <>
            <DialogHeader className="border-b px-6 py-5">
              <div className="flex items-start gap-3.5 pr-6">
                <MessageIconBadge message={message} size="lg" />
                <div className="min-w-0 flex-1">
                  <DialogTitle className="text-lg leading-snug sm:text-xl">
                    {messageTitle(message, t)}
                  </DialogTitle>
                  <DialogDescription className="mt-2 flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      {messageScopeLabel(message, t)}
                    </Badge>
                    <Badge variant="secondary">
                      {t(
                        message.severity === "info"
                          ? "信息"
                          : message.severity === "warning"
                            ? "警告"
                            : "严重"
                      )}
                    </Badge>
                    {message.pinned ? (
                      <Badge variant="outline">{t("置顶")}</Badge>
                    ) : null}
                    <span className="text-xs tabular-nums">
                      {formatMessageTime(
                        message.published_at,
                        languageLocales[language]
                      )}
                    </span>
                  </DialogDescription>
                </div>
              </div>
            </DialogHeader>
            <div className="min-h-0 overflow-y-auto px-6 py-5">
              <MarkdownContent content={messageBody(message, t)} />
            </div>
            <DialogFooter className="border-t px-6 py-4">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                {t("关闭")}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function MessageCenter() {
  const { t } = useLanguage()
  const router = useRouter()
  const messageCenter = useOptionalMessageCenter()
  const [selectedMessage, setSelectedMessage] =
    React.useState<MessageItem | null>(null)

  const navigateToAutomation = React.useCallback(
    (automationId: string, executionId: string | null) => {
      router.push(automationTarget(automationId, executionId))
    },
    [router]
  )

  if (!messageCenter) return null

  const { messages, unreadCount, isLoading, error, markRead, markAllRead } =
    messageCenter

  const handleMessageSelect = (message: MessageItem) => {
    void markRead(message.id).catch(() => undefined)
    if (message.kind === "notification" && message.automation_id) {
      navigateToAutomation(message.automation_id, message.execution_id)
      return
    }
    setSelectedMessage(message)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-lg"
            className="relative text-muted-foreground hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground"
            aria-label={t("打开消息中心")}
            title={t("打开消息中心")}
          >
            <BellIcon className="size-4" />
            {unreadCount > 0 ? (
              <Badge
                variant="destructive"
                className="absolute -top-0.5 -right-0.5 h-[18px] min-w-[18px] justify-center rounded-full px-1 py-0 text-[10px] leading-none ring-2 ring-background"
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </Badge>
            ) : null}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          className="flex w-[min(21rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-xl p-0 shadow-lg"
        >
          <DropdownMenuLabel className="flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
            <span className="text-sm font-semibold">{t("消息中心")}</span>
            {error || isLoading ? null : unreadCount > 0 ? (
              <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary tabular-nums">
                {t("{value} 条未读", { value: unreadCount })}
              </span>
            ) : (
              <span className="text-xs font-normal text-muted-foreground">
                {t("已全部读")}
              </span>
            )}
          </DropdownMenuLabel>

          <div className="max-h-[min(23rem,calc(100svh-14rem))] overflow-y-auto p-1.5">
            {error ? (
              <p
                role="alert"
                className="rounded-lg bg-destructive/5 px-3 py-3 text-sm text-destructive"
              >
                {t("消息加载失败，请稍后重试。")}
              </p>
            ) : null}
            {messages.length ? (
              <DropdownMenuGroup className="space-y-0.5">
                {messages.slice(0, 5).map((message) => (
                  <MessagePreview
                    key={message.id}
                    message={message}
                    onSelect={() => handleMessageSelect(message)}
                  />
                ))}
              </DropdownMenuGroup>
            ) : error ? null : (
              <div className="flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
                <span className="flex size-10 items-center justify-center rounded-xl bg-muted/70 text-muted-foreground">
                  <BellIcon className="size-4" />
                </span>
                <p className="text-sm text-muted-foreground">
                  {isLoading ? t("正在加载消息") : t("暂无消息")}
                </p>
              </div>
            )}
          </div>

          <DropdownMenuGroup className="grid grid-cols-2 gap-1 border-t bg-muted/25 p-1.5">
            <DropdownMenuItem
              disabled={unreadCount === 0}
              onSelect={() => void markAllRead().catch(() => undefined)}
              className="cursor-pointer justify-center rounded-lg py-2 text-xs font-medium text-muted-foreground focus:text-foreground"
            >
              <CheckCheckIcon className="size-3.5" />
              {t("全部标为已读")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => router.push("/app/messages")}
              className="cursor-pointer justify-center rounded-lg py-2 text-xs font-medium text-foreground"
            >
              {t("查看全部消息")}
              <ArrowRightIcon className="size-3.5" />
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <MessageDetailsDialog
        message={selectedMessage}
        onOpenChange={(open) => {
          if (!open) setSelectedMessage(null)
        }}
      />
    </>
  )
}

export function MessagesPage() {
  const { language, t } = useLanguage()
  const router = useRouter()
  const { getToken, isAuthenticated, selectedWorkspaceId, mustChangePassword } =
    useSession()
  const token = isAuthenticated ? getToken : null
  const [selectedMessage, setSelectedMessage] =
    React.useState<MessageItem | null>(null)
  const [pageMessages, setPageMessages] = React.useState<MessageItem[]>([])
  const [page, setPage] = React.useState(1)
  const [pageSize, setPageSize] = React.useState<SystemPageSize>(20)
  const [total, setTotal] = React.useState(0)
  const [isPageLoading, setIsPageLoading] = React.useState(true)
  const [pageError, setPageError] = React.useState<Error | null>(null)
  const requestId = React.useRef(0)
  const {
    unreadCount,
    isLoading,
    error,
    refresh,
    refreshVersion,
    markRead,
    markAllRead,
  } = useMessageCenter()

  const loadPage = React.useCallback(async () => {
    if (!token || mustChangePassword) {
      requestId.current += 1
      setPageMessages([])
      setTotal(0)
      setIsPageLoading(false)
      setPageError(null)
      return
    }
    const currentRequestId = requestId.current + 1
    requestId.current = currentRequestId
    setIsPageLoading(true)
    setPageError(null)
    try {
      const result = await listMessages(token, selectedWorkspaceId, {
        limit: pageSize,
        offset: (page - 1) * pageSize,
      })
      if (currentRequestId !== requestId.current) return
      const lastPage = Math.max(1, Math.ceil(result.total / pageSize))
      if (page > lastPage) {
        setPage(lastPage)
        return
      }
      setPageMessages(result.items)
      setTotal(result.total)
      setPageError(null)
    } catch (cause) {
      if (currentRequestId === requestId.current) {
        setPageError(cause instanceof Error ? cause : new Error(String(cause)))
      }
    } finally {
      if (currentRequestId === requestId.current) setIsPageLoading(false)
    }
  }, [mustChangePassword, page, pageSize, selectedWorkspaceId, token])

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadPage()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [loadPage, refreshVersion])

  const handleMessageSelect = (message: MessageItem) => {
    if (!message.is_read) {
      const readAt = new Date().toISOString()
      setPageMessages((items) =>
        items.map((item) =>
          item.id === message.id
            ? { ...item, is_read: true, read_at: readAt }
            : item
        )
      )
      void markRead(message.id).catch(() => {
        void loadPage()
      })
    }
    if (message.kind === "notification" && message.automation_id) {
      router.push(automationTarget(message.automation_id, message.execution_id))
      return
    }
    setSelectedMessage(message)
  }

  const handleMarkAllRead = () => {
    const readAt = new Date().toISOString()
    setPageMessages((items) =>
      items.map((message) =>
        message.is_read
          ? message
          : { ...message, is_read: true, read_at: readAt }
      )
    )
    void markAllRead().catch(() => {
      void loadPage()
    })
  }

  const loading = isLoading || isPageLoading
  const loadError = error ?? pageError
  const locale = languageLocales[language]

  return (
    <>
      {loading && pageMessages.length > 0 ? <TopLoadingBar /> : null}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight">
              {t("消息中心")}
            </h1>
            {!loadError && unreadCount > 0 ? (
              <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary tabular-nums">
                {t("{value} 条未读", { value: unreadCount })}
              </span>
            ) : null}
          </div>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            {t("查看全局、工作空间公告和自动化任务通知。")}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            aria-label={t("刷新")}
            title={t("刷新")}
            onClick={() => void refresh()}
            disabled={loading}
          >
            <RefreshCwIcon
              className={loading ? "motion-safe:animate-spin" : undefined}
            />
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={handleMarkAllRead}
            disabled={unreadCount === 0 || loading}
          >
            <CheckCheckIcon data-icon="inline-start" />
            {t("全部标为已读")}
          </Button>
        </div>
      </header>

      <div aria-busy={loading} className="flex min-w-0 flex-col gap-4">
        {loadError ? (
          <div
            role="alert"
            className="rounded-xl border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
          >
            {t("消息加载失败，请稍后重试。")}
          </div>
        ) : null}

        {pageMessages.length ? (
          <>
            <section
              aria-label={t("消息中心")}
              className="overflow-hidden rounded-xl border bg-card p-1.5"
            >
              <ul className="space-y-0.5">
                {pageMessages.map((message) => {
                  const opensDialog =
                    message.kind !== "notification" || !message.automation_id
                  const formattedTime = formatMessageTime(
                    message.published_at,
                    locale
                  )
                  const scopeLabel = messageScopeLabel(message, t)
                  return (
                    <li key={message.id}>
                      <button
                        type="button"
                        aria-haspopup={opensDialog ? "dialog" : undefined}
                        className={cn(
                          "group flex w-full cursor-pointer items-center gap-3.5 rounded-lg px-3 py-3 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-3.5",
                          !message.is_read &&
                            "bg-primary/[0.035] dark:bg-primary/[0.07]"
                        )}
                        onClick={() => handleMessageSelect(message)}
                      >
                        <MessageIconBadge message={message} size="md" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span
                              className={cn(
                                "truncate text-sm leading-5",
                                message.is_read
                                  ? "font-medium text-foreground/85"
                                  : "font-semibold text-foreground"
                              )}
                            >
                              {messageTitle(message, t)}
                            </span>
                            {!message.is_read ? (
                              <>
                                <span
                                  className="size-1.5 shrink-0 rounded-full bg-primary"
                                  aria-hidden="true"
                                />
                                <span className="sr-only">{t("未读")}</span>
                              </>
                            ) : null}
                            {message.pinned ? (
                              <Badge
                                variant="outline"
                                className="h-5 shrink-0 gap-1 rounded-full px-2 text-[11px] font-normal"
                              >
                                <PinIcon className="size-2.5" />
                                {t("置顶")}
                              </Badge>
                            ) : null}
                          </span>
                          <span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground sm:hidden">
                            <span className="truncate">{scopeLabel}</span>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0 tabular-nums">
                              {formattedTime}
                            </span>
                          </span>
                        </span>
                        <span className="hidden shrink-0 items-center gap-3 sm:flex">
                          <span className="rounded-md bg-muted/70 px-2 py-0.5 text-xs text-muted-foreground">
                            {scopeLabel}
                          </span>
                          <span className="min-w-[6.5rem] text-right text-xs text-muted-foreground tabular-nums">
                            {formattedTime}
                          </span>
                          <ChevronRightIcon
                            className="size-4 text-muted-foreground/45 transition-transform group-hover:translate-x-0.5 group-hover:text-muted-foreground"
                            aria-hidden="true"
                          />
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
            <SystemPagination
              page={page}
              pageSize={pageSize}
              itemCount={pageMessages.length}
              total={total}
              hasNext={page * pageSize < total}
              onPageChange={setPage}
              onPageSizeChange={(nextPageSize) => {
                setPageSize(nextPageSize)
                setPage(1)
              }}
            />
          </>
        ) : !loadError ? (
          <div className="mx-auto flex min-h-[320px] w-full max-w-xl flex-col items-center justify-center gap-4 p-6 text-center">
            <span className="flex size-14 items-center justify-center rounded-xl bg-muted">
              <BellIcon className="size-5 text-muted-foreground" />
            </span>
            <div className="flex flex-col gap-1.5">
              <h2 className="text-base font-semibold">
                {isPageLoading ? t("正在加载消息") : t("暂无消息")}
              </h2>
              {!isPageLoading ? (
                <p className="text-sm leading-6 text-muted-foreground">
                  {t("新的系统公告和自动化任务通知会显示在这里。")}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <MessageDetailsDialog
        message={selectedMessage}
        onOpenChange={(open) => {
          if (!open) setSelectedMessage(null)
        }}
      />
    </>
  )
}
