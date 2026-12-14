"use client"

import * as React from "react"
import {
  ActivityIcon,
  BoxesIcon,
  PuzzleIcon,
  ShieldAlertIcon,
  WrenchIcon,
} from "lucide-react"

import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { useLanguage } from "@/contexts/language-provider"
import type { WorkspaceAnalytics } from "@/lib/api/analytics"
import { formatAnalyticsNumber } from "@/components/system/workspace-analytics-metrics"
import { cn } from "@/lib/utils"

const TONE_TILE = {
  primary: "bg-primary/10 text-primary",
  sky: "bg-sky-500/10 text-sky-700 dark:text-sky-400",
  violet: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
  emerald: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  amber: "bg-amber-500/10 text-amber-700 dark:text-amber-400",
} as const

/**
 * Renders one compact statistic with an optional icon and supporting detail.
 *
 * @param icon - Optional icon displayed in a tinted tile
 * @param tone - Accent used by the icon tile
 * @param label - Statistic label
 * @param value - Formatted statistic value
 * @param detail - Supporting text rendered beneath the value
 */
function StatTile({
  icon: Icon,
  tone = "primary",
  label,
  value,
  detail,
}: {
  icon?: React.ComponentType<{ className?: string }>
  tone?: keyof typeof TONE_TILE
  label: string
  value: string
  detail?: string
}) {
  return (
    <div className="flex min-w-0 items-start gap-3 rounded-lg border bg-muted/20 p-3">
      {Icon ? (
        <span
          aria-hidden="true"
          className={cn(
            "flex size-8 shrink-0 items-center justify-center rounded-lg",
            TONE_TILE[tone]
          )}
        >
          <Icon className="size-4" />
        </span>
      ) : null}
      <div className="min-w-0">
        <p className="break-words text-xs text-muted-foreground">{label}</p>
        <p className="mt-0.5 text-lg font-semibold tabular-nums">{value}</p>
        {detail ? (
          <p
            className="mt-0.5 break-words text-xs text-muted-foreground"
            title={detail}
          >
            {detail}
          </p>
        ) : null}
      </div>
    </div>
  )
}

/**
 * Displays workspace resource scale: applications, knowledge, tools, and models.
 *
 * @param inventory - Workspace resource counts
 * @param locale - Locale used to format counts
 */
export function AnalyticsInventoryPanel({
  inventory,
  locale,
}: {
  inventory: WorkspaceAnalytics["inventory"]
  locale: string
}) {
  const { t } = useLanguage()
  const count = (value: number) => formatAnalyticsNumber(value, locale)

  return (
    <Card className="min-w-0 gap-4 rounded-xl py-5 shadow-xs">
      <CardHeader className="px-5">
        <CardTitle>{t("资产概览")}</CardTitle>
        <CardDescription>
          {t(
            "统计整个工作空间的当前资源，不受日期筛选影响；个人列表仅展示有权访问的资源。"
          )}{" "}
          {t(
            "工具按内置工具（含技能）和 MCP 服务计数，每个 MCP 服务计为一个工具。"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 grid-cols-1 gap-3 px-5 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          icon={BoxesIcon}
          tone="violet"
          label={t("应用")}
          value={count(inventory.applications.total)}
          detail={t(
            "Agent {agents} · 工作流 {workflows} · 已发布 {published}",
            {
              agents: count(inventory.applications.agents),
              workflows: count(inventory.applications.workflows),
              published: count(inventory.applications.published),
            }
          )}
        />
        <StatTile
          icon={KnowledgeIcon}
          tone="emerald"
          label={t("知识库")}
          value={count(inventory.knowledge.bases)}
          detail={t("文档 {documents} · 片段 {chunks}", {
            documents: count(inventory.knowledge.documents),
            chunks: count(inventory.knowledge.chunks),
          })}
        />
        <StatTile
          icon={WrenchIcon}
          tone="amber"
          label={t("工具")}
          value={count(inventory.tools.total)}
          detail={t("MCP {mcp} · 内置 {builtin}", {
            mcp: count(inventory.tools.mcp),
            builtin: count(inventory.tools.builtin),
          })}
        />
        <StatTile
          icon={PuzzleIcon}
          tone="sky"
          label={t("模型")}
          value={count(inventory.models)}
        />
      </CardContent>
    </Card>
  )
}

/**
 * Displays tool invocation volume, success rate, and approvals.
 *
 * @param usage - Tool usage statistics for the selected period
 * @param locale - Locale used to format counts and percentages
 */
export function AnalyticsToolUsagePanel({
  usage,
  locale,
}: {
  usage: WorkspaceAnalytics["tool_usage"]
  locale: string
}) {
  const { t } = useLanguage()
  const count = (value: number) => formatAnalyticsNumber(value, locale)
  const formatRate = (value: number | null) =>
    value === null ? "—" : `${(value * 100).toFixed(1)}%`

  return (
    <Card className="min-w-0 gap-4 rounded-xl py-5 shadow-xs">
      <CardHeader className="px-5">
        <CardTitle>{t("工具调用")}</CardTitle>
        <CardDescription>
          {t(
            "所选周期内的工具执行情况与调用最多的工具（仅统计当前存在的工具）"
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 grid-cols-1 gap-3 px-5 sm:grid-cols-3">
        <StatTile
          icon={WrenchIcon}
          tone="amber"
          label={t("调用次数")}
          value={count(usage.calls.value)}
          detail={t("上期 {value} 次", {
            value: count(usage.calls.previous_value),
          })}
        />
        <StatTile
          icon={ActivityIcon}
          tone="emerald"
          label={t("调用成功率")}
          value={formatRate(usage.success_rate.value)}
          detail={t("失败 {failed} 次", { failed: count(usage.failed) })}
        />
        <StatTile
          icon={ShieldAlertIcon}
          tone="violet"
          label={t("需审批调用")}
          value={count(usage.approval_required)}
        />
      </CardContent>
    </Card>
  )
}
