"use client"

import * as React from "react"
import {
  ActivityIcon,
  BarChart3Icon,
  Building2Icon,
  ChevronDownIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { useRouter } from "next/navigation"
import {
  Area,
  AreaChart,
  XAxis,
  YAxis,
} from "recharts"

import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Label } from "@/components/ui/label"
import { useLanguage } from "@/contexts/language-provider"
import { useSession } from "@/contexts/session-context"
import { languageLocales } from "@/i18n"
import type { MeResponse } from "@/lib/api/auth"
import {
  getWorkspaceAnalytics,
  type WorkspaceAnalytics,
} from "@/lib/api/analytics"
import type { Workspace } from "@/lib/api/system"
import {
  displayWorkspaceName,
  formatTokenCount,
  getMembershipRole,
} from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { canAccessWorkspaceAnalytics } from "@/components/system/system-utils"
import {
  getPresetAnalyticsRange,
  WorkspaceAnalyticsDateRangePicker,
  type AnalyticsRange,
  type RangePreset,
} from "@/components/system/workspace-analytics-date-range-picker"
import { formatAnalyticsHour } from "@/components/system/workspace-analytics-metrics"
import { WorkspaceAnalyticsOverview } from "@/components/system/workspace-analytics-overview"
import {
  AnalyticsInventoryPanel,
  AnalyticsToolUsagePanel,
} from "@/components/system/workspace-analytics-inventory"
import {
  AnalyticsRankingPanel,
  FrequentQuestionsPanel,
  RunDistributionPanel,
} from "@/components/system/workspace-analytics-insights"
import { MemberComparisonChart } from "@/components/system/workspace-analytics-member-trends"

export { getPresetAnalyticsRange } from "@/components/system/workspace-analytics-date-range-picker"

/**
 * Selects active workspaces that the user can administer for analytics.
 *
 * @param me - The current user's account and workspace membership information
 * @param workspaces - Workspaces to filter
 * @returns The active workspaces accessible to global or workspace administrators
 */
export function getAnalyticsWorkspaceOptions(
  me: MeResponse,
  workspaces: Workspace[]
) {
  return workspaces.filter(
    (workspace) =>
      workspace.status === "active" &&
      (me.user.is_global_admin ||
        getMembershipRole(me, workspace.id) === "admin")
  )
}

/**
 * Formats a number according to the specified locale.
 *
 * @param value - The number to format
 * @param locale - The locale used for formatting
 * @returns The locale-formatted number
 */
function formatNumber(value: number, locale: string) {
  return new Intl.NumberFormat(locale).format(value)
}

/**
 * Formats a number using compact notation for the specified locale.
 *
 * @param value - The number to format
 * @param locale - The locale used for formatting
 * @returns The locale-formatted compact number
 */
function formatCompactNumber(value: number, locale: string) {
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value)
}

/**
 * Displays a localized area chart for daily workspace runs or token consumption.
 *
 * @param title - The chart title
 * @param description - The chart description
 * @param data - The daily trend data to visualize
 * @param dataKey - The metric to plot: `runs` or `total_tokens`
 * @param locale - The locale used to format axis and tooltip values
 * @param color - The chart's stroke and gradient color
 */
/**
 * Formats a trend chart value: token series use K/M/B units, run counts stay numeric.
 *
 * @param value - The raw data point value
 * @param dataKey - The plotted metric
 * @param locale - Locale used for non-token values
 * @returns The display label for axes and tooltips
 */
export function formatTrendValue(
  value: number,
  dataKey: "runs" | "total_tokens",
  locale: string
) {
  return dataKey === "total_tokens"
    ? formatTokenCount(value)
    : formatNumber(value, locale)
}

const TrendChart = React.memo(function TrendChart({
  title,
  description,
  data,
  dataKey,
  locale,
}: {
  title: string
  description: string
  data: WorkspaceAnalytics["trends"]
  dataKey: "runs" | "total_tokens"
  locale: string
}) {
  const { t } = useLanguage()
  const seriesLabel =
    dataKey === "total_tokens" ? t("Token 消耗") : t("运行次数")
  const chartConfig = {
    [dataKey]: {
      label: seriesLabel,
      color: "var(--primary)",
    },
  } satisfies ChartConfig
  const formatValue = (value: number) =>
    formatTrendValue(value, dataKey, locale)
  const formatAxisValue = (value: number) =>
    dataKey === "total_tokens"
      ? formatTokenCount(value)
      : formatCompactNumber(value, locale)
  return (
    <Card className="min-w-0 gap-4 rounded-xl py-5 shadow-xs">
      <CardHeader className="px-6">
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 px-2 sm:px-6">
        <ChartContainer
          config={chartConfig}
          className="aspect-auto h-64 w-full"
        >
          <AreaChart data={data} accessibilityLayer desc={description}>
            <XAxis
              dataKey="date"
              fontSize={12}
              tickLine={false}
              axisLine={false}
              minTickGap={28}
              tickFormatter={(value: string) => value.slice(5)}
            />
            <YAxis
              allowDecimals={false}
              fontSize={12}
              tickLine={false}
              axisLine={false}
              width={46}
              tickFormatter={(value: number) => formatAxisValue(Number(value))}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  formatter={(value, _name, item) => (
                    <div className="flex flex-1 items-center justify-between gap-4 leading-none">
                      <span className="flex items-center gap-1.5 text-muted-foreground">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: item.color }}
                        />
                        {seriesLabel}
                      </span>
                      <span className="font-mono font-medium text-foreground tabular-nums">
                        {formatValue(Number(value ?? 0))}
                      </span>
                    </div>
                  )}
                />
              }
            />
            <Area
              type="monotone"
              dataKey={dataKey}
              stroke={`var(--color-${dataKey})`}
              fill={`var(--color-${dataKey})`}
              fillOpacity={0.15}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
})

/**
 * Displays hourly run activity for the selected analytics period.
 *
 * @param data - Hourly run counts to visualize
 * @param locale - Locale used to format chart values
 */
const HOURLY_TICKS = Array.from({ length: 24 }, (_, hour) => hour)
const ANALYTICS_CACHE_TTL_MS = 30_000
const ANALYTICS_CACHE_MAX_ENTRIES = 20

const HourlyTrendChart = React.memo(function HourlyTrendChart({
  data,
  locale,
}: {
  data: WorkspaceAnalytics["hourly_runs"]
  locale: string
}) {
  const { t } = useLanguage()
  const description = t("所选周期内各小时的运行活跃度")
  const seriesLabel = t("运行次数")
  const chartConfig = {
    runs: {
      label: seriesLabel,
      color: "var(--primary)",
    },
  } satisfies ChartConfig
  return (
    <Card className="min-w-0 gap-4 rounded-xl py-5 shadow-xs">
      <CardHeader className="px-6">
        <CardTitle>{t("时段活跃曲线")}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="min-w-0 px-2 sm:px-6">
        <ChartContainer
          config={chartConfig}
          className="aspect-auto h-[300px] w-full"
        >
          <AreaChart data={data} accessibilityLayer desc={description}>
            <XAxis
              dataKey="hour"
              type="number"
              domain={[0, 23]}
              ticks={HOURLY_TICKS}
              axisLine={false}
              tickLine={false}
              interval={0}
              height={48}
              tickFormatter={(value: number) => formatAnalyticsHour(value)}
              angle={-35}
              textAnchor="end"
              fontSize={10}
            />
            <YAxis
              allowDecimals={false}
              fontSize={12}
              tickLine={false}
              axisLine={false}
              width={46}
              tickFormatter={(value: number) =>
                formatCompactNumber(Number(value), locale)
              }
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(value) => formatAnalyticsHour(Number(value))}
                  formatter={(value, _name, item) => (
                    <div className="flex flex-1 items-center justify-between gap-4 leading-none">
                      <span className="flex items-center gap-1.5 text-muted-foreground">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                          style={{ backgroundColor: item.color }}
                        />
                        {seriesLabel}
                      </span>
                      <span className="font-mono font-medium text-foreground tabular-nums">
                        {formatNumber(Number(value ?? 0), locale)}
                      </span>
                    </div>
                  )}
                />
              }
            />
            <Area
              type="monotone"
              dataKey="runs"
              stroke="var(--color-runs)"
              fill="var(--color-runs)"
              fillOpacity={0.15}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  )
})

/**
 * Displays workspace usage, activity, and resource-consumption analytics with selectable date ranges.
 *
 * @returns The workspace analytics page.
 */
export function WorkspaceAnalyticsPage() {
  const router = useRouter()
  const session = useSession()
  const token = session.isAuthenticated ? session.getToken : null
  const { language, t } = useLanguage()
  const locale = languageLocales[language]
  const [preset, setPreset] = React.useState<RangePreset>(30)
  const [range, setRange] = React.useState<AnalyticsRange>(() =>
    getPresetAnalyticsRange(30)
  )
  const [data, setData] = React.useState<WorkspaceAnalytics | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [reloadKey, setReloadKey] = React.useState(0)
  const cacheRef = React.useRef<
    Map<string, { data: WorkspaceAnalytics; cachedAt: number }>
  >(new Map())
  const previousTokenRef = React.useRef<typeof token>(null)
  const previousWorkspaceIdRef = React.useRef<string | null>(null)
  const previousReloadKeyRef = React.useRef(0)

  const canAccess = Boolean(
    session.me && canAccessWorkspaceAnalytics(session.me)
  )
  const workspaceOptions = React.useMemo(
    () =>
      session.me
        ? getAnalyticsWorkspaceOptions(session.me, session.workspaces)
        : [],
    [session.me, session.workspaces]
  )
  const workspaceId =
    workspaceOptions.find(
      (workspace) => workspace.id === session.selectedWorkspaceId
    )?.id ??
    workspaceOptions[0]?.id ??
    null
  const selectedWorkspace =
    workspaceOptions.find((workspace) => workspace.id === workspaceId) ?? null

  React.useEffect(() => {
    if (session.me && !canAccess) router.replace("/app/apps")
  }, [canAccess, router, session.me])

  React.useEffect(() => {
    if (!canAccess || !token || !workspaceId) return

    const sessionChanged = previousTokenRef.current !== token
    const workspaceChanged = previousWorkspaceIdRef.current !== workspaceId
    previousTokenRef.current = token
    const forceReload = previousReloadKeyRef.current !== reloadKey
    previousWorkspaceIdRef.current = workspaceId
    previousReloadKeyRef.current = reloadKey

    if (sessionChanged) cacheRef.current.clear()
    if (sessionChanged || workspaceChanged) {
      // Clear the previous tenant's data before starting the next scoped request.
      setData(null)
    }

    const cacheKey = `${workspaceId}:${range.from}:${range.to}`
    if (!forceReload) {
      const cached = cacheRef.current.get(cacheKey)
      if (cached && Date.now() - cached.cachedAt < ANALYTICS_CACHE_TTL_MS) {
        setData(cached.data)
        setError(null)
        setLoading(false)
        return
      }
    }

    let current = true
    const controller = new AbortController()
    setError(null)
    setLoading(true)
    getWorkspaceAnalytics(token, workspaceId, range, controller.signal)
      .then((payload) => {
        if (!current) return
        if (cacheRef.current.size >= ANALYTICS_CACHE_MAX_ENTRIES) {
          const oldestKey = cacheRef.current.keys().next().value
          if (oldestKey !== undefined) {
            cacheRef.current.delete(oldestKey)
          }
        }
        cacheRef.current.set(cacheKey, {
          data: payload,
          cachedAt: Date.now(),
        })
        setData(payload)
      })
      .catch((loadError: unknown) => {
        if (
          current &&
          !(
            loadError instanceof DOMException && loadError.name === "AbortError"
          )
        ) {
          setError(getErrorMessage(loadError, t))
        }
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
      controller.abort()
    }
  }, [canAccess, range, reloadKey, token, t, workspaceId])

  if (!session.me || !canAccess) return null
  const hasActivity =
    data !== null &&
    data.summary.runs.value > 0

  return (
    <div className="mx-auto flex w-full max-w-[1600px] min-w-0 flex-col gap-5">
      <div className="flex flex-col gap-4 rounded-xl border bg-card p-4 shadow-xs xl:flex-row xl:items-center xl:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span
            aria-hidden="true"
            className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
          >
            <BarChart3Icon className="size-5" />
          </span>
          <div className="min-w-0 space-y-1">
            <h1 className="text-xl font-semibold tracking-tight">
              {t("数据大屏")}
            </h1>
            <p className="text-sm text-muted-foreground">
              {t("按工作空间查看使用规模、活跃度与资源消耗。")}
            </p>
          </div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
            <Label className="shrink-0">{t("工作空间")}</Label>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  className="min-w-0 flex-1 justify-between sm:w-auto sm:max-w-80 sm:flex-none"
                  aria-label={t("选择统计工作空间")}
                >
                  <span className="truncate">
                    {selectedWorkspace
                      ? displayWorkspaceName(selectedWorkspace, t)
                      : t("暂无工作空间")}
                  </span>
                  <ChevronDownIcon
                    aria-hidden="true"
                    className="size-4 text-muted-foreground"
                  />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-64">
                <DropdownMenuLabel>{t("工作空间")}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {workspaceOptions.map((workspace) => (
                  <DropdownMenuItem
                    key={workspace.id}
                    onSelect={() => session.selectWorkspace(workspace.id)}
                  >
                    <Building2Icon aria-hidden="true" />
                    <span className="truncate">
                      {displayWorkspaceName(workspace, t)}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto">
            <Label className="shrink-0">{t("统计周期")}</Label>
            <WorkspaceAnalyticsDateRangePicker
              preset={preset}
              range={range}
              onChange={(nextPreset, nextRange) => {
                setPreset(nextPreset)
                setRange(nextRange)
              }}
            />
          </div>
        </div>
      </div>

      {!workspaceId ? (
        <Card className="rounded-xl border-dashed py-12 shadow-xs">
          <CardContent className="text-center text-sm text-muted-foreground">
            {t("暂无可查看的数据工作空间")}
          </CardContent>
        </Card>
      ) : loading && !data ? (
        <Card className="rounded-xl py-16 shadow-xs">
          <CardContent className="flex items-center justify-center text-sm text-muted-foreground">
            <LoaderCircleIcon
              aria-hidden="true"
              className="mr-2 size-4 animate-spin"
            />
            {t("正在加载")}
          </CardContent>
        </Card>
      ) : error && !data ? (
        <Card className="rounded-xl border-destructive/40 py-12 shadow-xs">
          <CardContent className="flex flex-col items-center gap-3 text-center">
            <TriangleAlertIcon
              aria-hidden="true"
              className="size-6 text-destructive"
            />
            <p className="text-sm text-muted-foreground">{error}</p>
            <Button
              variant="outline"
              onClick={() => setReloadKey((value) => value + 1)}
            >
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              {t("重试")}
            </Button>
          </CardContent>
        </Card>
      ) : data ? (
        <div className="flex min-w-0 flex-col gap-5" aria-busy={loading}>
          {error ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm"
            >
              <span>{error}</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                {t("重试")}
              </Button>
            </div>
          ) : null}

          <WorkspaceAnalyticsOverview data={data} locale={locale} />

          <AnalyticsInventoryPanel inventory={data.inventory} locale={locale} />

          {hasActivity ? (
            <>
              <div className="grid min-w-0 gap-4 xl:grid-cols-2">
                <TrendChart
                  title={t("每日运行趋势")}
                  description={t("按自然日统计顶层运行")}
                  data={data.trends}
                  dataKey="runs"
                  locale={locale}
                />
                <TrendChart
                  title={t("每日 Token 趋势")}
                  description={t("Workflow 使用工作流级 Token 口径")}
                  data={data.trends}
                  dataKey="total_tokens"
                  locale={locale}
                />
              </div>

              <HourlyTrendChart data={data.hourly_runs} locale={locale} />

              <MemberComparisonChart
                key={`${workspaceId}:${range.from}:${range.to}`}
                series={data.member_trends ?? []}
                locale={locale}
              />

              <AnalyticsToolUsagePanel
                usage={data.tool_usage}
                locale={locale}
              />

              <RunDistributionPanel data={data.distributions} locale={locale} />

              <div className="grid min-w-0 gap-4 xl:grid-cols-2">
                <AnalyticsRankingPanel data={data.rankings} locale={locale} />
                <FrequentQuestionsPanel
                  key={`${workspaceId}:${range.from}:${range.to}`}
                  items={data.frequent_questions}
                  locale={locale}
                />
              </div>
            </>
          ) : (
            <>
              <AnalyticsToolUsagePanel
                usage={data.tool_usage}
                locale={locale}
              />
              <Card className="rounded-xl border-dashed py-14 shadow-xs">
                <CardContent className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
                  <ActivityIcon aria-hidden="true" className="size-6" />
                  {t("所选范围内暂无运行数据")}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      ) : null}
    </div>
  )
}
