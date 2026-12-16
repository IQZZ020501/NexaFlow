import * as React from "react"
import {
  ChevronDownIcon,
  CircleCheckIcon,
  DownloadIcon,
  HistoryIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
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
import { formatAuditDetails } from "@/components/system/system-utils"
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

  const retentionSummary =
    retentionDays === null
      ? t("保留所有")
      : t("保留 {days} 天", { days: retentionDays })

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
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = "nexaflow-audit-log.csv"
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div
      id="system-panel-audit"
      role="tabpanel"
      aria-labelledby="system-tab-audit"
      className="grid min-w-0 gap-4 lg:h-full lg:min-h-0 lg:overflow-hidden lg:pr-1"
    >
      <Card className="min-w-0 gap-0 overflow-hidden border-border/70 py-0 shadow-sm lg:h-full lg:min-h-0">
        <CardHeader className="flex-row flex-wrap items-end justify-between gap-4 border-b px-4 py-4 sm:px-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background">
              <HistoryIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <CardTitle>{t("审计日志")}</CardTitle>
              <CardDescription>{t("系统管理写操作")}</CardDescription>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {workspaceScope ? <span className="min-w-0 text-xs break-all text-muted-foreground">{t("工作空间范围")}: {workspaceScope}</span> : null}
            <Input
              className="w-44 max-sm:w-full"
              value={auditSearch}
              onChange={(event) => setAuditSearch(event.target.value)}
              placeholder={t("搜索审计")}
              aria-label={t("搜索审计")}
            />
            <FilterDropdown
              className="h-9 w-44 max-sm:w-full"
              value={auditAction}
              onChange={setAuditAction}
              ariaLabel={t("筛选动作")}
              options={[
                { value: "", label: t("全部动作") },
                ...Array.from(new Set(auditLogs.map((log) => log.action))).map(
                  (action) => ({ value: action, label: auditActionLabel(action, t) })
                ),
              ]}
            />
            <Button variant="outline" size="icon" onClick={onRefresh} disabled={isAuditLoading} aria-label={t("刷新")} title={t("刷新")}>
              <RefreshCwIcon className={cn("size-4", isAuditLoading && "animate-spin")} />
            </Button>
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
            {canManageRetention && isEditingCustomDays ? (
              <form
                onSubmit={(event) => void handleCustomDaysSubmit(event)}
                className="flex items-center gap-1.5"
              >
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  step={1}
                  className="h-8 w-24"
                  value={customDaysInput}
                  onChange={(event) => setCustomDaysInput(event.target.value)}
                  placeholder="90"
                  aria-label={t("自定义保留天数")}
                  disabled={isSavingRetention}
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={isSavingRetention}
                >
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
            <Button variant="outline" size="sm" onClick={() => void exportLogs()} disabled={exporting || !auditLogs.length}>
              <DownloadIcon className="size-4" />{t("导出")}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="min-w-0 px-0 sm:px-0 lg:flex lg:min-h-0 lg:flex-1 lg:flex-col lg:overflow-hidden">
          {exportError && !auditError && (
            <p role="alert" className="px-4 py-2 text-sm text-destructive">
              {t("导出")} · {exportError}
            </p>
          )}
          {isAuditLoading && !hasLoadedAuditLogs ? (
            <div className="flex min-h-28 items-center justify-center">
              <LoaderCircleIcon className="animate-spin text-muted-foreground" />
            </div>
          ) : auditError ? (
            <div className="flex min-h-28 flex-wrap items-center justify-center gap-2 px-4">
              <p role="alert" className="text-sm text-destructive">{auditError}</p>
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
              {/* phones: stacked rows instead of the 1700px grid */}
              {isPhoneListLayout ? (
                <ul className="flex flex-col divide-y">
                {auditLogs.map((log) => (
                  <li
                    key={log.id}
                    className="bg-background px-4 py-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className="min-w-0 flex-1 break-all font-medium"
                        title={log.resource_name}
                      >
                        {log.resource_name}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground whitespace-nowrap">
                        {formatDateTime(log.created_at, locale)}
                      </span>
                    </div>
                    <div className="mt-1 text-sm font-medium">
                      {auditActionLabel(log.action, t)}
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
                className="min-w-0 overflow-auto bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:min-h-0 lg:flex-1"
              >
                <div
                  role="table"
                  aria-label={t("审计日志")}
                  className="w-max min-w-[1700px] text-sm"
                >
                  <div className="sticky top-0 z-10 grid grid-cols-[180px_150px_160px_220px_minmax(950px,max-content)] border-b bg-muted px-4 py-3 font-semibold text-muted-foreground">
                    <span role="columnheader">{t("时间")}</span>
                    <span role="columnheader">{t("操作者")}</span>
                    <span role="columnheader">{t("动作")}</span>
                    <span role="columnheader">{t("对象")}</span>
                    <span role="columnheader">{t("详情")}</span>
                  </div>
                  {auditLogs.map((log, index) => (
                    <div
                      key={log.id}
                      role="row"
                      className={cn(
                        "grid grid-cols-[180px_150px_160px_220px_minmax(950px,max-content)] items-center border-b px-4 py-4 last:border-b-0 hover:bg-muted/40",
                        index % 2 === 1 && "bg-muted/20"
                      )}
                    >
                      <span className="whitespace-nowrap text-muted-foreground">
                        {formatDateTime(log.created_at, locale)}
                      </span>
                      <span
                        className="truncate"
                        title={`${log.actor_name} (${log.actor_username})`}
                      >
                        {log.actor_name}
                      </span>
                      <span
                        className="truncate"
                        title={auditActionLabel(log.action, t)}
                      >
                        {auditActionLabel(log.action, t)}
                      </span>
                      <span className="truncate" title={log.resource_name}>
                        {log.resource_name}
                      </span>
                      <span
                        className="whitespace-nowrap text-muted-foreground"
                        title={formatAuditDetails(log.details, t)}
                      >
                        {formatAuditDetails(log.details, t)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              )}
            </>
          ) : (
            <div className="flex min-h-28 items-center justify-center bg-muted/20 px-4">
              <p className="text-sm text-muted-foreground">
                {t("暂无审计日志")}
              </p>
            </div>
          )}
          <div className="shrink-0 px-4 pb-4">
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
