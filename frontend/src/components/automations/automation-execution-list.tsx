"use client"

import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  HandIcon,
  WebhookIcon,
} from "lucide-react"

import {
  dispatchStatusLabelKey,
  executionStatusDotClass,
  runStatusMeta,
  triggerSourceLabelKey,
} from "@/components/automations/automation-badges"
import {
  PageSizeMenu,
  type SystemPageSize,
} from "@/components/system/pagination-footer"
import { Button } from "@/components/ui/button"
import type { TFunction } from "@/i18n"
import type {
  AutomationExecutionFilter,
  AutomationExecutionPage,
  AutomationExecutionSummary,
} from "@/lib/api/automations"
import { formatDateTime } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { cn } from "@/lib/utils"

function TriggerSourceIcon({
  source,
}: {
  source: AutomationExecutionSummary["trigger_source"]
}) {
  if (source === "webhook") return <WebhookIcon className="size-3 shrink-0" />
  if (source === "manual") return <HandIcon className="size-3 shrink-0" />
  return <ClockIcon className="size-3 shrink-0" />
}

function executionRowStatusLabel(
  item: AutomationExecutionSummary,
  t: TFunction
) {
  if (
    !item.run_status &&
    (item.dispatch_status === "skipped" || item.dispatch_status === "rejected")
  ) {
    return t(dispatchStatusLabelKey(item.dispatch_status))
  }
  return t(runStatusMeta(item.run_status).key)
}

export function AutomationExecutionList({
  executions,
  loading,
  filter,
  counts,
  onFilterChange,
  selectedExecutionId,
  page,
  pageSize,
  total,
  locale,
  onSelectExecution,
  onPageChange,
  onPageSizeChange,
  t,
}: {
  executions: AutomationExecutionSummary[]
  loading: boolean
  filter: AutomationExecutionFilter
  counts: AutomationExecutionPage["counts"] | undefined
  onFilterChange: (filter: AutomationExecutionFilter) => void
  selectedExecutionId: string | null
  page: number
  pageSize: SystemPageSize
  total: number
  locale: string
  onSelectExecution: (executionId: string) => void
  onPageChange: (page: number) => void
  onPageSizeChange: (pageSize: SystemPageSize) => void
  t: TFunction
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const hasPrevious = page > 1
  const hasNext = page * pageSize < total

  return (
    <aside className="flex min-h-0 flex-col border-b bg-card lg:w-[300px] lg:shrink-0 lg:border-r lg:border-b-0">
      <div className="shrink-0 space-y-2 border-b px-3.5 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            {t("执行历史")}
          </h2>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {t("共 {value} 条", { value: total })}
          </span>
        </div>

        <div
          role="group"
          aria-label={t("执行历史")}
          className="flex flex-wrap items-center gap-1"
        >
          {(
            [
              { id: "all", label: t("全部"), count: null },
              {
                id: "needs_action",
                label: t("待处理"),
                count: counts?.needs_action,
              },
              { id: "failed", label: t("失败"), count: counts?.failed },
            ] as const
          ).map((option) => {
            const active = filter === option.id
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => onFilterChange(option.id)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                  active
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                )}
              >
                <span>{option.label}</span>
                {option.count ? (
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {option.count}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      </div>

      <div
        key={`${filter}:${page}:${pageSize}`}
        aria-busy={loading}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2 max-lg:max-h-[min(40svh,18rem)]"
      >
        {executions.length === 0 ? (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">
            {t(
              loading
                ? "正在加载"
                : filter === "all"
                  ? "暂无执行记录"
                  : "无匹配的执行记录"
            )}
          </p>
        ) : (
          executions.map((item) => {
            const selected = item.id === selectedExecutionId
            return (
              <button
                key={item.id}
                type="button"
                aria-current={selected ? "true" : undefined}
                onClick={() => onSelectExecution(item.id)}
                className={cn(
                  "flex w-full flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected ? "bg-muted" : "hover:bg-muted/50"
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      className={executionStatusDotClass(
                        item.dispatch_status,
                        item.run_status
                      )}
                    />
                    <span className="truncate text-[13px] font-medium text-foreground">
                      {executionRowStatusLabel(item, t)}
                    </span>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                    <TriggerSourceIcon source={item.trigger_source} />
                    <span>{t(triggerSourceLabelKey(item.trigger_source))}</span>
                  </span>
                </div>

                <p className="pl-4 text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(
                    item.scheduled_at ?? item.received_at,
                    locale
                  )}
                </p>

                {item.skip_reason ? (
                  <p className="line-clamp-2 pl-4 text-[11px] text-destructive">
                    {getErrorMessage(new Error(item.skip_reason), t)}
                  </p>
                ) : null}
              </button>
            )
          })
        )}
      </div>

      {total > 0 || page > 1 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-2 text-xs">
          <PageSizeMenu
            pageSize={pageSize}
            onPageSizeChange={onPageSizeChange}
          />

          <div className="ml-auto flex items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label={t("上一页")}
              title={t("上一页")}
              disabled={!hasPrevious}
              onClick={() => onPageChange(page - 1)}
            >
              <ChevronLeftIcon />
            </Button>
            <span className="min-w-10 text-center text-muted-foreground tabular-nums">
              {page} / {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label={t("下一页")}
              title={t("下一页")}
              disabled={!hasNext}
              onClick={() => onPageChange(page + 1)}
            >
              <ChevronRightIcon />
            </Button>
          </div>
        </div>
      ) : null}
    </aside>
  )
}
