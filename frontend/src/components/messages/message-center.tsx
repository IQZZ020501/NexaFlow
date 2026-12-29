"use client"

import * as React from "react"
import {
  BellIcon,
  CheckCheckIcon,
  CircleAlertIcon,
  InfoIcon,
  MegaphoneIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useRouter } from "next/navigation"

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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useLanguage } from "@/contexts/language-provider"
import {
  useMessageCenter,
  useOptionalMessageCenter,
} from "@/contexts/message-center-context"
import { useSession } from "@/contexts/session-context"
import { languageLocales, type TFunction } from "@/i18n"
import {
  listMessages,
  type MessageItem,
  type MessageSeverity,
} from "@/lib/api/messages"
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

function formatMessageTime(value: string, locale: string) {
  return formatDateTime(value, locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function severityClass(severity: MessageSeverity) {
  if (severity === "critical") return "text-destructive"
  if (severity === "warning") return "text-amber-600 dark:text-amber-400"
  return "text-sky-600 dark:text-sky-400"
}

function SeverityIcon({
  severity,
  className,
}: {
  severity: MessageSeverity
  className?: string
}) {
  if (severity === "critical") return <CircleAlertIcon className={className} />
  if (severity === "warning") return <TriangleAlertIcon className={className} />
  return <InfoIcon className={className} />
}

function MessagePreview({
  message,
  onSelect,
}: {
  message: MessageItem
  onSelect: () => void
}) {
  const { t } = useLanguage()
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      className={cn(
        "items-start gap-3 rounded-lg py-3 whitespace-normal transition-colors",
        !message.is_read && "bg-muted/50"
      )}
    >
      <SeverityIcon
        severity={message.severity}
        className={cn(
          "mt-0.5 size-4 shrink-0",
          severityClass(message.severity)
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate font-medium">
            {messageTitle(message, t)}
          </span>
          {!message.is_read ? (
            <>
              <span
                className="size-1.5 shrink-0 rounded-full bg-primary"
                aria-hidden="true"
              />
              <span className="sr-only">{t("未读消息")}</span>
            </>
          ) : null}
        </span>
        {message.kind === "notification" && message.automation_name ? (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
            {t("自动化任务")} · {message.automation_name}
          </span>
        ) : null}
      </span>
    </DropdownMenuItem>
  )
}

function MessageDetailsDialog({
  message,
  onOpenChange,
  onNavigateAutomation,
}: {
  message: MessageItem | null
  onOpenChange: (open: boolean) => void
  onNavigateAutomation?: (
    automationId: string,
    executionId: string | null
  ) => void
}) {
  const { language, t } = useLanguage()

  return (
    <Dialog open={Boolean(message)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(80svh,48rem)] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        {message ? (
          <>
            <DialogHeader className="border-b px-6 py-5">
              <div className="flex items-start gap-3 pr-6">
                <SeverityIcon
                  severity={message.severity}
                  className={cn(
                    "mt-0.5 size-5 shrink-0",
                    severityClass(message.severity)
                  )}
                />
                <div className="min-w-0 flex-1">
                  <DialogTitle className="text-xl leading-snug">
                    {messageTitle(message, t)}
                  </DialogTitle>
                  <DialogDescription className="mt-2 flex flex-wrap items-center gap-2">
                    <Badge variant="outline">
                      {message.scope_type === "global"
                        ? t("单条全局公告")
                        : message.scope_type === "personal"
                          ? t("自动化任务")
                          : t("单条工作空间公告")}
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
                    <span>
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
              {message.kind === "notification" &&
              message.automation_id &&
              onNavigateAutomation ? (
                <Button
                  type="button"
                  onClick={() => {
                    const autoId = message.automation_id
                    if (!autoId) return
                    onOpenChange(false)
                    onNavigateAutomation(autoId, message.execution_id)
                  }}
                >
                  {t("查看执行详情")}
                </Button>
              ) : null}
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
      const target = executionId
        ? `/app/automations/${encodeURIComponent(automationId)}?execution=${encodeURIComponent(executionId)}`
        : `/app/automations/${encodeURIComponent(automationId)}`
      router.push(target)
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
                className="absolute -top-0.5 -right-0.5 min-w-4 justify-center rounded-full px-1 py-0 text-[10px] leading-4"
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </Badge>
            ) : null}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          className="max-h-[min(24rem,calc(100svh-9rem))] w-[min(20rem,calc(100vw-1.5rem))]"
        >
          <DropdownMenuLabel className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <MegaphoneIcon className="size-4" />
              {t("消息中心")}
            </span>
            <span className="text-xs font-normal text-muted-foreground">
              {error || isLoading ? null : unreadCount > 0
                ? t("{value} 条未读", { value: unreadCount })
                : t("已全部读")}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {error && (
            <p role="alert" className="px-3 py-4 text-sm text-destructive">
              {t("消息加载失败，请稍后重试。")}
            </p>
          )}
          {messages.length ? (
            <DropdownMenuGroup className="space-y-1 px-1">
              {messages.slice(0, 5).map((message) => (
                <MessagePreview
                  key={message.id}
                  message={message}
                  onSelect={() => handleMessageSelect(message)}
                />
              ))}
            </DropdownMenuGroup>
          ) : error ? null : (
            <div className="px-3 py-8 text-center text-sm text-muted-foreground">
              {isLoading ? t("正在加载消息") : t("暂无消息")}
            </div>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => router.push("/app/messages")}>
              <MegaphoneIcon />
              {t("查看全部消息")}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={unreadCount === 0}
              onSelect={() => void markAllRead().catch(() => undefined)}
            >
              <CheckCheckIcon />
              {t("全部标为已读")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <MessageDetailsDialog
        message={selectedMessage}
        onOpenChange={(open) => {
          if (!open) setSelectedMessage(null)
        }}
        onNavigateAutomation={navigateToAutomation}
      />
    </>
  )
}

export function MessagesPage() {
  const { t } = useLanguage()
  const router = useRouter()
  const { getToken, isAuthenticated, selectedWorkspaceId, mustChangePassword } = useSession()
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
      const target = message.execution_id
        ? `/app/automations/${encodeURIComponent(message.automation_id)}?execution=${encodeURIComponent(message.execution_id)}`
        : `/app/automations/${encodeURIComponent(message.automation_id)}`
      router.push(target)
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

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{t("消息中心")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("查看全局和当前工作空间的公告。")}
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <Button
            type="button"
            variant="outline"
            className="max-sm:flex-1"
            onClick={() => void refresh()}
            disabled={loading}
          >
            {t("刷新")}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="max-sm:flex-1"
            onClick={handleMarkAllRead}
            disabled={unreadCount === 0 || loading}
          >
            <CheckCheckIcon data-icon="inline-start" />
            {t("全部标为已读")}
          </Button>
        </div>
      </div>

      {loadError ? (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {t("消息加载失败，请稍后重试。")}
        </div>
      ) : null}

      {pageMessages.length ? (
        <div className="flex flex-col gap-2">
          {pageMessages.map((message) => (
            <article
              key={message.id}
              className={cn(
                "overflow-hidden rounded-lg border bg-card py-0 shadow-sm transition-[border-color,box-shadow] hover:border-foreground/20 hover:shadow-md",
                !message.is_read && "border-primary/40"
              )}
            >
              <button
                type="button"
                aria-haspopup="dialog"
                className="flex w-full items-center gap-3 px-4 py-4 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5"
                onClick={() => {
                  handleMessageSelect(message)
                }}
              >
                <SeverityIcon
                  severity={message.severity}
                  className={cn(
                    "size-4 shrink-0",
                    severityClass(message.severity)
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold sm:text-base">
                      {messageTitle(message, t)}
                    </span>
                    {!message.is_read ? (
                      <Badge variant="secondary" className="rounded-full">
                        {t("未读")}
                      </Badge>
                    ) : null}
                    {message.pinned ? (
                      <Badge variant="outline" className="rounded-full">
                        {t("置顶")}
                      </Badge>
                    ) : null}
                  </span>
                </span>
              </button>
            </article>
          ))}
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
        </div>
      ) : (
        !loadError && <div className="rounded-lg border border-dashed px-6 py-16 text-center text-sm text-muted-foreground">
          {isPageLoading ? t("正在加载消息") : t("暂无消息")}
        </div>
      )}
      <MessageDetailsDialog
        message={selectedMessage}
        onOpenChange={(open) => {
          if (!open) setSelectedMessage(null)
        }}
        onNavigateAutomation={(automationId, executionId) => {
          const target = executionId
            ? `/app/automations/${encodeURIComponent(automationId)}?execution=${encodeURIComponent(executionId)}`
            : `/app/automations/${encodeURIComponent(automationId)}`
          router.push(target)
        }}
      />
    </div>
  )
}
