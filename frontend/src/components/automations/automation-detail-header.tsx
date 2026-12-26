"use client"

import Link from "next/link"
import {
  ArrowLeftIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  RefreshCwIcon,
} from "lucide-react"

import {
  AutomationStatusBadge,
  automationVersionLabel,
  formatScheduleSummary,
} from "@/components/automations/automation-badges"
import { AutomationDeleteButton } from "@/components/automations/automation-delete"
import { Button } from "@/components/ui/button"
import { DisabledButtonHint } from "@/components/ui/disabled-button-hint"
import type { TFunction } from "@/i18n"
import type { Automation } from "@/lib/api/automations"
import { formatDateTime } from "@/lib/display"
import { navigateTabs } from "@/lib/tab-navigation"
import { cn } from "@/lib/utils"

export type AutomationDetailTab = "executions" | "config"

export function AutomationDetailHeader({
  automation,
  activeTab,
  totalExecutions,
  needsActionCount,
  disabledReason,
  hasActiveExecution,
  locale,
  isBusy,
  onTabChange,
  onRefresh,
  onEdit,
  onDelete,
  onTogglePause,
  onExecuteNow,
  t,
}: {
  automation: Automation | null
  activeTab: AutomationDetailTab
  totalExecutions: number
  needsActionCount: number
  disabledReason?: string
  hasActiveExecution: boolean
  locale: string
  isBusy: boolean
  onTabChange: (tab: AutomationDetailTab) => void
  onRefresh: () => void
  onEdit: () => void
  onDelete: () => void
  onTogglePause: () => void
  onExecuteNow: () => void
  t: TFunction
}) {
  return (
    <header className="shrink-0 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:text-foreground"
            asChild
          >
            <Link
              href="/app/automations"
              aria-label={t("返回自动化列表")}
              title={t("返回自动化列表")}
            >
              <ArrowLeftIcon />
            </Link>
          </Button>

          <h1
            className="truncate text-lg font-semibold tracking-tight"
            title={automation?.name}
          >
            {automation ? automation.name : t("自动化详情")}
          </h1>

          {automation ? (
            <AutomationStatusBadge status={automation.status} t={t} />
          ) : null}
        </div>

        {automation ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
            <div
              role="tablist"
              onKeyDown={navigateTabs}
              aria-label={t("自动化详情")}
              className="inline-flex max-w-full items-center rounded-lg bg-muted p-0.5 max-sm:w-full max-sm:[&>button]:flex-1 max-sm:[&>button]:justify-center"
            >
              <button
                type="button"
                role="tab"
                aria-controls="automation-panel"
                aria-selected={activeTab === "executions"}
                tabIndex={activeTab === "executions" ? 0 : -1}
                onClick={() => onTabChange("executions")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  activeTab === "executions"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>{t("执行记录")}</span>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {totalExecutions}
                </span>
                {needsActionCount > 0 ? (
                  <span
                    className="size-1.5 rounded-full bg-amber-500"
                    aria-hidden="true"
                  />
                ) : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-controls="automation-panel"
                aria-selected={activeTab === "config"}
                tabIndex={activeTab === "config" ? 0 : -1}
                onClick={() => onTabChange("config")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  activeTab === "config"
                    ? "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <span>{t("配置与接入")}</span>
              </button>
            </div>

            <span
              aria-hidden="true"
              className="hidden h-4 w-px bg-border sm:block"
            />

            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("刷新")}
              title={t("刷新")}
              disabled={isBusy}
              onClick={onRefresh}
            >
              <RefreshCwIcon />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t("编辑")}
              title={t("编辑")}
              disabled={isBusy || automation.publication_scope_changed}
              onClick={onEdit}
            >
              <PencilIcon />
            </Button>
            <AutomationDeleteButton
              busy={isBusy}
              hasActiveExecution={hasActiveExecution}
              onDelete={onDelete}
            />
            {automation.status !== "completed" ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  isBusy ||
                  (automation.status === "paused" &&
                    automation.publication_scope_changed)
                }
                onClick={onTogglePause}
              >
                {automation.status === "paused" ? <PlayIcon /> : <PauseIcon />}
                <span>
                  {t(automation.status === "paused" ? "恢复运行" : "暂停")}
                </span>
              </Button>
            ) : null}
            <DisabledButtonHint reason={disabledReason}>
              <Button
                type="button"
                size="sm"
                disabled={isBusy || Boolean(disabledReason)}
                aria-description={disabledReason}
                onClick={onExecuteNow}
              >
                <PlayIcon />
                <span>{t("立即执行")}</span>
              </Button>
            </DisabledButtonHint>
          </div>
        ) : null}
      </div>

      {automation ? (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground tabular-nums sm:pl-[calc(var(--theme-control-small-height)+0.625rem)]">
          <span
            className="max-w-full truncate"
            title={automation.target_app_name}
          >
            {automation.target_app_name} {automationVersionLabel(automation, t)}
          </span>
          <span aria-hidden="true">·</span>
          <span>{formatScheduleSummary(automation, locale, t)}</span>
          {automation.publication_scope_changed ? (
            <span className="text-destructive">{disabledReason}</span>
          ) : automation.status === "active" &&
            automation.next_run_at &&
            automation.trigger_type !== "webhook" &&
            automation.trigger_type !== "once" ? (
            <span>
              <span aria-hidden="true">· </span>
              {t("下次执行时间")}{" "}
              {formatDateTime(automation.next_run_at, locale, {
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </span>
          ) : null}
        </div>
      ) : null}
    </header>
  )
}
