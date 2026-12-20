import * as React from "react"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  DownloadIcon,
  HistoryIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react"
import { useLanguage } from "@/contexts/language-provider"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { AuditLog } from "@/lib/api/system"
import { getErrorMessage } from "@/lib/errors"
import { cn } from "@/lib/utils"
import { auditActionLabel } from "@/lib/constants"
import { formatDateTime } from "@/lib/display"
import { escapeCsvCell } from "@/lib/safe-url"
import {
  formatAuditDetails,
  getAuditDetailEntries,
} from "@/components/system/system-utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import {
  SystemPagination,
  type SystemPageSize,
} from "@/components/system/pagination-footer"
import { PHONE_LIST_QUERY, useMediaQuery } from "@/lib/use-media-query"

const RETENTION_PRESET_DAYS = [30, 90, 180, 365] as const

const AUDIT_TABLE_COLUMNS =
  "grid grid-cols-[148px_minmax(88px,0.75fr)_minmax(104px,0.9fr)_minmax(116px,1.05fr)_minmax(150px,1.8fr)] gap-x-3"

function isDestructiveAuditAction(action: string) {
  return /(^|[._])(delete|remove|revoke|purge|dissolve)($|[._])/i.test(action)
}

type AuditPanelProps = {
  auditLogs: AuditLog[]
  auditError?: string | null
  isAuditLoading: boolean
  hasLoadedAuditLogs?: boolean
  locale: string
  auditSearch?: string
  setAuditSearch?: (value: string) => void
  auditAction?: string
  setAuditAction?: (value: string) => void
  onRefresh?: () => void
  hasMore?: boolean
  total?: number
  page?: number
  pageSize?: SystemPageSize
  onPageChange?: (page: number) => void
  onPageSizeChange?: (pageSize: SystemPageSize) => void
  workspaceScope?: string | null
  /** Loads every matching audit log for the CSV export; falls back to the current page when omitted. */
  loadAll?: () => Promise<AuditLog[]>
  canManageRetention?: boolean
  retentionDays?: number | null
  isRetentionLoading?: boolean
  isSavingRetention?: boolean
  onSaveRetention?: (retentionDays: number | null) => Promise<void> | void
  onRetentionValidationError?: (message: string) => void
}

/**
 * Renders a localized panel for reviewing, filtering, refreshing, paginating, and exporting audit logs.
 *
 * @param workspaceScope - Optional workspace scope displayed in the panel header.
 * @returns The localized audit-log management panel.
 */
export function AuditPanel({
  auditLogs,
  auditError,
  isAuditLoading,
  hasLoadedAuditLogs = false,
  locale,
  auditSearch = "",
  setAuditSearch = () => undefined,
  auditAction = "",
  setAuditAction = () => undefined,
  onRefresh = () => undefined,
  hasMore = false,
  total,
  page = 1,
  pageSize = 20,
  onPageChange = () => undefined,
  onPageSizeChange = () => undefined,
  workspaceScope = null,
  loadAll,
  canManageRetention = false,
  retentionDays = null,
  isRetentionLoading = false,
  isSavingRetention = false,
  onSaveRetention,
  onRetentionValidationError,
}: AuditPanelProps) {
  const { t } = useLanguage()
  const [exporting, setExporting] = React.useState(false)
  const [exportError, setExportError] = React.useState<string | null>(null)
  const isPhoneListLayout = useMediaQuery(PHONE_LIST_QUERY)
  const [isEditingCustomDays, setIsEditingCustomDays] = React.useState(false)
  const [customDaysInput, setCustomDaysInput] = React.useState("")
  const [expandedLogId, setExpandedLogId] = React.useState<string | null>(null)

  const retentionSummary =
    retentionDays === null
      ? t("保留所有")
      : t("保留 {days} 天", { days: retentionDays })

  const actionOptions = React.useMemo(
    () => [
      { value: "", label: t("全部动作") },
      ...Array.from(new Set(auditLogs.map((log) => log.action))).map(
        (action) => ({ value: action, label: auditActionLabel(action, t) })
      ),
    ],
    [auditLogs, t]
  )

  async function selectRetentionDays(nextDays: number | null) {
    setIsEditingCustomDays(false)
    if (!onSaveRetention || nextDays === retentionDays) {
      return
    }
    await onSaveRetention(nextDays)
  }

  async function handleCustomDaysSubmit(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault()
    const trimmed = customDaysInput.trim()
    const parsed = Number(trimmed)
    if (!trimmed || !Number.isInteger(parsed) || parsed < 1 || parsed > 3650) {
      onRetentionValidationError?.(t("保留天数须为 1 至 3650 之间的整数"))
      return
    }
    if (onSaveRetention && parsed !== retentionDays) {
      await onSaveRetention(parsed)
    }
    setIsEditingCustomDays(false)
  }

  async function exportLogs() {
    if (exporting) return
    setExporting(true)
    setExportError(null)
    try {
      const logs = loadAll ? await loadAll() : auditLogs
      downloadLogs(logs)
    } catch (error) {
      setExportError(getErrorMessage(error, t))
    } finally {
      setExporting(false)
    }
  }

  function downloadLogs(allLogs: AuditLog[]) {
    const rows = [
      [t("时间"), t("操作者"), t("动作"), t("对象"), t("详情")],
      ...allLogs.map((log) => [
        formatDateTime(log.created_at, locale),
        log.actor_username,
        auditActionLabel(log.action, t),
        log.resource_name,
        formatAuditDetails(log.details, t),
      ]),
    ]
    const csv = rows
      .map((row) => row.map((value) => escapeCsvCell(value)).join(","))
      .join("\n")
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" })
    )
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = "nexaflow-audit-log.csv"
    anchor.click()
    URL.revokeObjectURL(url)
  }

  function toggleExpanded(logId: string) {
    setExpandedLogId((current) => (current === logId ? null : logId))
  }

  return (
    <div
      id="system-panel-audit"
      role="tabpanel"
      aria-labelledby="system-tab-audit"
      className="grid min-w-0 gap-4 lg:h-full lg:min-h-0 lg:overflow-hidden lg:pr-1"
    >
      <Card className="min-w-0 gap-0 overflow-hidden border-border/70 py-0 shadow-sm lg:h-full lg:min-h-0">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background">
              <HistoryIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <CardTitle>{t("审计日志")}</CardTitle>
                {workspaceScope ? (
                  <span className="inline-flex max-w-full items-center rounded-md bg-muted px-2 py-0.5 text-xs font-normal break-all text-muted-foreground">
                    {t("工作空间范围")}: {workspaceScope}
                  </span>
                ) : null}
              </div>
              <CardDescription>{t("系统管理写操作")}</CardDescription>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManageRetention ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={t("保留策略")}
                    disabled={isRetentionLoading || isSavingRetention}
                  >
                    {isSavingRetention ? (
                      <LoaderCircleIcon className="size-4 animate-spin" />
                    ) : null}
                    <span>
                      {t("保留策略")}: {retentionSummary}
                    </span>
                    <ChevronDownIcon className="size-4 text-muted-foreground" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
                  <DropdownMenuItem
                    className="justify-between"
                    onSelect={() => void selectRetentionDays(null)}
                  >
                    <span>{t("保留所有")}</span>
                    {retentionDays === null ? (
                      <CircleCheckIcon className="size-4 text-primary" />
                    ) : null}
                  </DropdownMenuItem>
                  {RETENTION_PRESET_DAYS.map((days) => (
                    <DropdownMenuItem
                      key={days}
                      className="justify-between"
                      onSelect={() => void selectRetentionDays(days)}
                    >
                      <span>{t("保留 {days} 天", { days })}</span>
                      {retentionDays === days ? (
                        <CircleCheckIcon className="size-4 text-primary" />
                      ) : null}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onSelect={() => {
                      setCustomDaysInput(
                        retentionDays !== null ? String(retentionDays) : "90"
                      )
                      setIsEditingCustomDays(true)
                    }}
                  >
                    {t("自定义天数...")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            <Button
              variant="outline"
              size="sm"
              onClick={() => void exportLogs()}
              disabled={exporting || !auditLogs.length}
            >
              <DownloadIcon className="size-4" />
              {t("导出")}
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              onClick={onRefresh}
              disabled={isAuditLoading}
              aria-label={t("刷新")}
              title={t("刷新")}
            >
              <RefreshCwIcon
                className={cn("size-4", isAuditLoading && "animate-spin")}
              />
            </Button>
          </div>
        </CardHeader>

        {canManageRetention && isEditingCustomDays ? (
          <form
            onSubmit={(event) => void handleCustomDaysSubmit(event)}
            className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-2.5"
          >
            <span className="text-xs font-medium text-muted-foreground">
              {t("自定义保留天数")}
            </span>
            <Input
              type="number"
              min={1}
              max={3650}
              step={1}
              className="h-8 w-24 bg-background"
              value={customDaysInput}
              onChange={(event) => setCustomDaysInput(event.target.value)}
              placeholder="90"
              aria-label={t("自定义保留天数")}
              disabled={isSavingRetention}
            />
            <Button type="submit" size="sm" disabled={isSavingRetention}>
              {t("保存")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={isSavingRetention}
              onClick={() => setIsEditingCustomDays(false)}
            >
              {t("取消")}
            </Button>
          </form>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/20 px-4 py-2.5">
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-9 bg-background pl-9"
              value={auditSearch}
              onChange={(event) => setAuditSearch(event.target.value)}
              placeholder={t("搜索审计")}
              aria-label={t("搜索审计")}
            />
          </div>
          <FilterDropdown
            className="h-9 w-44 bg-background max-sm:w-full"
            value={auditAction}
            onChange={setAuditAction}
            ariaLabel={t("筛选动作")}
            options={actionOptions}
          />
        </div>

        <CardContent className="min-w-0 px-0 sm:px-0 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-hidden">
          {exportError && !auditError ? (
            <p role="alert" className="border-b px-4 py-2 text-sm text-destructive">
              {t("导出")} · {exportError}
            </p>
          ) : null}
          {isAuditLoading && !hasLoadedAuditLogs ? (
            <div className="flex min-h-28 items-center justify-center lg:flex-1">
              <LoaderCircleIcon className="animate-spin text-muted-foreground" />
            </div>
          ) : auditError ? (
            <div className="flex min-h-28 flex-wrap items-center justify-center gap-2 px-4 lg:flex-1">
              <p role="alert" className="text-sm text-destructive">
                {auditError}
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={isAuditLoading}
                onClick={() => onPageChange(page)}
              >
                {t("重试")}
              </Button>
            </div>
          ) : auditLogs.length ? (
            <>
              {isPhoneListLayout ? (
                <ul className="flex flex-col divide-y">
                  {auditLogs.map((log) => (
                    <li key={log.id} className="bg-background px-4 py-3.5">
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className="min-w-0 flex-1 break-all font-medium"
                          title={log.resource_name}
                        >
                          {log.resource_name}
                        </span>
                        <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                          {formatDateTime(log.created_at, locale)}
                        </span>
                      </div>
                      <div className="mt-1.5">
                        <AuditActionBadge
                          action={log.action}
                          label={auditActionLabel(log.action, t)}
                        />
                      </div>
                      <dl className="mt-2 grid gap-1 text-sm">
                        <AuditCardField
                          label={t("操作者")}
                          value={`${log.actor_name} (${log.actor_username})`}
                        />
                        <AuditCardField
                          breakAll
                          label={t("详情")}
                          value={formatAuditDetails(log.details, t)}
                        />
                      </dl>
                    </li>
                  ))}
                </ul>
              ) : (
                <div
                  role="region"
                  aria-label={t("审计日志")}
                  tabIndex={0}
                  className="min-w-0 overflow-auto overscroll-contain bg-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset lg:min-h-0 lg:flex-1"
                >
                  <div
                    role="table"
                    aria-label={t("审计日志")}
                    className="w-full min-w-0 text-sm"
                  >
                    <div
                      className={cn(
                        "sticky top-0 z-10 border-b bg-[color-mix(in_oklch,var(--muted)_55%,var(--background))] px-4 py-2.5 text-xs font-medium text-muted-foreground",
                        AUDIT_TABLE_COLUMNS
                      )}
                    >
                      <span role="columnheader">{t("时间")}</span>
                      <span role="columnheader">{t("操作者")}</span>
                      <span role="columnheader">{t("动作")}</span>
                      <span role="columnheader">{t("对象")}</span>
                      <span role="columnheader">{t("详情")}</span>
                    </div>
                    {auditLogs.map((log, index) => {
                      const actionLabel = auditActionLabel(log.action, t)
                      const detailEntries = getAuditDetailEntries(log.details, t)
                      const detailSummary = formatAuditDetails(log.details, t)
                      const isExpanded = expandedLogId === log.id

                      return (
                        <div
                          key={log.id}
                          role="row"
                          className={cn(
                            "border-b px-4 py-3 last:border-b-0 transition-colors hover:bg-muted/35",
                            index % 2 === 1 && "bg-muted/20",
                            isExpanded && "bg-muted/30"
                          )}
                        >
                          <div
                            className={cn(
                              "items-center",
                              AUDIT_TABLE_COLUMNS
                            )}
                          >
                            <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                              {formatDateTime(log.created_at, locale)}
                            </span>
                            <span
                              className="min-w-0 truncate font-medium"
                              title={`${log.actor_name} (${log.actor_username})`}
                            >
                              {log.actor_name}
                            </span>
                            <span className="min-w-0">
                              <AuditActionBadge
                                action={log.action}
                                label={actionLabel}
                              />
                            </span>
                            <span
                              className="min-w-0 truncate"
                              title={log.resource_name}
                            >
                              {log.resource_name}
                            </span>
                            <div className="flex min-w-0 items-start justify-between gap-2">
                              <span
                                className="line-clamp-2 min-w-0 flex-1 text-xs leading-5 break-words text-muted-foreground"
                                title={detailSummary}
                              >
                                {detailSummary}
                              </span>
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded ? t("收起") : t("查看详情")
                                }
                                title={isExpanded ? t("收起") : t("查看详情")}
                                onClick={() => toggleExpanded(log.id)}
                                className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                              >
                                <ChevronRightIcon
                                  className={cn(
                                    "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                                    isExpanded && "rotate-90"
                                  )}
                                />
                              </button>
                            </div>
                          </div>
                          {isExpanded ? (
                            <div className="mt-2.5 rounded-lg border border-border/60 bg-background/80 px-3 py-2.5 text-xs">
                              <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
                                <div className="min-w-0">
                                  <dt className="text-muted-foreground">
                                    {t("操作者")}
                                  </dt>
                                  <dd className="mt-0.5 font-medium break-all text-foreground">
                                    {log.actor_name} ({log.actor_username})
                                  </dd>
                                </div>
                                <div className="min-w-0">
                                  <dt className="text-muted-foreground">
                                    {t("对象")}
                                  </dt>
                                  <dd className="mt-0.5 font-medium break-all text-foreground">
                                    {log.resource_name}
                                  </dd>
                                </div>
                                {detailEntries.map((entry) => (
                                  <div key={entry.key} className="min-w-0">
                                    <dt className="text-muted-foreground">
                                      {entry.label}
                                    </dt>
                                    <dd className="mt-0.5 break-words text-foreground">
                                      {entry.value}
                                    </dd>
                                  </div>
                                ))}
                              </dl>
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="flex min-h-28 items-center justify-center bg-muted/20 px-4 lg:flex-1">
              <p className="text-sm text-muted-foreground">
                {t("暂无审计日志")}
              </p>
            </div>
          )}
          <div className="shrink-0 px-4 pb-3.5">
            <SystemPagination
              page={auditError ? 1 : page}
              pageSize={pageSize}
              itemCount={auditLogs.length}
              total={total}
              hasNext={hasMore}
              onPageChange={onPageChange}
              onPageSizeChange={onPageSizeChange}
            />
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

function AuditActionBadge({
  action,
  label,
}: {
  action: string
  label: string
}) {
  return (
    <span
      title={label}
      className={cn(
        "inline-flex max-w-full items-center truncate rounded-md border px-2 py-0.5 text-xs font-medium",
        isDestructiveAuditAction(action)
          ? "border-destructive/25 bg-destructive/5 text-destructive"
          : "border-border/70 bg-muted/50 text-foreground"
      )}
    >
      {label}
    </span>
  )
}

/**
 * Renders one `label: value` line of a phone audit card.
 *
 * @param label - Localized field label.
 * @param value - Field value; truncated unless `breakAll` is set.
 * @param breakAll - Wraps long unbroken values such as identifiers.
 */
function AuditCardField({
  label,
  value,
  breakAll = false,
}: {
  label: string
  value: string
  breakAll?: boolean
}) {
  return (
    <div className="flex min-w-0 items-start gap-1.5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd
        className={cn("min-w-0 flex-1", breakAll ? "break-all" : "truncate")}
        title={value}
      >
        {value}
      </dd>
    </div>
  )
}
