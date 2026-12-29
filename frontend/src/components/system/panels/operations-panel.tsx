"use client"

import * as React from "react"
import {
  ActivityIcon,
  FileTextIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
} from "lucide-react"

import { FilterDropdown } from "@/components/app/filter-dropdown"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { languageLocales } from "@/i18n"
import {
  getAdminHealth,
  listAllSystemLogs,
  listSystemLogsPage,
  type AdminHealth,
  type SystemLog,
} from "@/lib/api/system"
import {
  systemLogEventLabel,
  systemLogLevelLabel,
  systemLogMessage,
} from "@/lib/constants"
import { getErrorMessage } from "@/lib/errors"
import { formatDateTime } from "@/lib/display"
import { escapeCsvCell } from "@/lib/safe-url"
import { cn } from "@/lib/utils"
import { SystemPagination, type SystemPageSize } from "../pagination-footer"
import { SystemLogList } from "../system-log-list"
import {
  useGovernanceContext,
  usePanelRequest,
  type SystemPanelProps,
} from "../system-panel"

type LogQuery = {
  level: string
  event: string
  search: string
  offset: number
  limit: SystemPageSize
}

type OperationsSnapshot = {
  health?: AdminHealth | null
  page?: { query: LogQuery; items: SystemLog[]; total: number }
}

const healthComponents = [
  { name: "database", label: "数据库" },
  { name: "redis", label: "Redis" },
  { name: "qdrant", label: "向量数据库" },
  { name: "storage", label: "文件存储" },
  { name: "worker", label: "后台 Worker" },
] as const

/**
 * Displays system health metrics and filtered operation logs for administrators.
 *
 * @returns The operations dashboard with health status, log filters, and CSV export controls.
 */
export function OperationsPanel({
  snapshot,
  onSnapshot,
}: SystemPanelProps<OperationsSnapshot>) {
  const { t, language } = useLanguage()
  const { token, reportError } = useGovernanceContext()
  const [result, setResult] = React.useState(snapshot)
  const [query, setQuery] = React.useState<LogQuery>(
    snapshot?.page?.query ?? {
      level: "",
      event: "",
      search: "",
      offset: 0,
      limit: 20,
    }
  )
  const [logsError, setLogsError] = React.useState<string | null>(null)
  const [settledQuery, setSettledQuery] = React.useState<LogQuery>()
  const [healthLoading, setHealthLoading] = React.useState(true)
  const healthRequestRef = usePanelRequest()
  const logsRequestRef = usePanelRequest()
  const { level, event, search, offset, limit } = query
  const health = result?.health
  // Keep each confirmed page paired with the exact filters that produced it.
  const page = result?.page?.query === query ? result.page : undefined
  const logs = page?.items ?? []
  const logsLoading = settledQuery !== query
  const loading = healthLoading || logsLoading

  React.useEffect(() => {
    if (result) onSnapshot?.(result)
  }, [onSnapshot, result])

  const loadHealth = React.useCallback(
    async (reportFailure: boolean) => {
      if (!token) return
      const requestId = ++healthRequestRef.current
      if (reportFailure) setHealthLoading(true)
      try {
        const nextHealth = await getAdminHealth(token)
        if (requestId !== healthRequestRef.current) return
        setResult((current) => ({ ...current, health: nextHealth }))
      } catch (error) {
        if (requestId !== healthRequestRef.current) return
        setResult((current) => ({ ...current, health: null }))
        if (reportFailure) reportError(error)
      } finally {
        if (requestId === healthRequestRef.current) setHealthLoading(false)
      }
    },
    [healthRequestRef, reportError, token]
  )

  const loadLogs = React.useCallback(async () => {
    if (!token) return
    const requestId = ++logsRequestRef.current
    setSettledQuery(undefined)
    setLogsError(null)
    try {
      const next = await listSystemLogsPage(token, query)
      if (requestId !== logsRequestRef.current) return
      setResult((current) => ({ ...current, page: { query, ...next } }))
    } catch (error) {
      if (requestId === logsRequestRef.current) {
        setLogsError(getErrorMessage(error, t))
        reportError(error)
      }
    } finally {
      if (requestId === logsRequestRef.current) setSettledQuery(query)
    }
  }, [logsRequestRef, query, reportError, t, token])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadLogs()
  }, [loadLogs])

  React.useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect
    void loadHealth(true)
    const timer = window.setInterval(() => {
      void loadHealth(false)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [loadHealth])

  async function exportLogs() {
    if (!token) return
    const allLogs = await listAllSystemLogs(token, {
      level: level || undefined,
      event: event || undefined,
      search: search || undefined,
    })
    const header = [t("时间"), t("级别"), t("事件"), t("消息"), t("状态")]
    const rows = allLogs.map((log) => [
      formatDateTime(log.created_at, languageLocales[language]),
      systemLogLevelLabel(log.level, t),
      systemLogEventLabel(log.event, t),
      systemLogMessage(log, t),
      String(log.status_code ?? ""),
    ])
    const csv = [header, ...rows]
      .map((row) => row.map((value) => escapeCsvCell(value)).join(","))
      .join("\n")
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" })
    )
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = "nexaflow-system-logs.csv"
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="grid min-w-0 gap-4">
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-4">
          <div>
            <CardTitle className="flex items-center gap-2">
              <ActivityIcon className="size-4" />
              {t("系统运行")}
            </CardTitle>
            <CardDescription className="text-xs">
              {t("每 30 秒自动刷新")} · {t("最后检查")}：
              {health
                ? formatDateTime(health.checked_at, languageLocales[language])
                : t("未知")}
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void loadHealth(true)
              void loadLogs()
            }}
            disabled={loading}
          >
            <RefreshCwIcon
              className={cn("size-4", loading && "animate-spin")}
            />
            {t("刷新")}
          </Button>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {healthComponents.map(({ name, label }) => {
            const component = health?.components[name]
            const componentStatus = component?.status ?? "unknown"
            return (
              <div key={name} className="rounded-lg border bg-muted/20 p-3">
                <div className="text-sm font-medium">{t(label)}</div>
                <Badge
                  variant={
                    componentStatus === "error"
                      ? "destructive"
                      : componentStatus === "ok"
                        ? "secondary"
                        : "outline"
                  }
                  className="mt-2"
                >
                  {componentStatus === "ok"
                    ? t("正常")
                    : componentStatus === "error"
                      ? t("异常")
                      : componentStatus === "not_configured"
                        ? t("未配置")
                        : t("未知")}
                </Badge>
                {componentStatus === "error" ? (
                  <div className="mt-1 text-xs text-muted-foreground">
                    {component?.detail === "timeout"
                      ? t("检查超时")
                      : t("服务不可用")}
                  </div>
                ) : null}
              </div>
            )
          })}
        </CardContent>
        <CardContent className="grid gap-3 pt-0 sm:grid-cols-2">
          <div className="rounded-lg border bg-muted/20 p-3">
            <div className="text-sm font-medium">{t("待处理任务")}</div>
            <div className="mt-2 text-2xl font-semibold tabular-nums [overflow-wrap:anywhere]">
              {health?.pending_tasks ?? "—"}
            </div>
          </div>
          <div className="rounded-lg border bg-muted/20 p-3">
            <div className="text-sm font-medium">{t("近 24 小时错误")}</div>
            <div className="mt-2 text-2xl font-semibold tabular-nums [overflow-wrap:anywhere]">
              {health?.failed_logs_24h ?? "—"}
            </div>
          </div>
        </CardContent>
      </Card>
      <Card className="min-w-0">
        <CardHeader className="flex-row flex-wrap items-end justify-between gap-3">
          <div>
            <CardTitle>{t("系统运行日志")}</CardTitle>
            <CardDescription>
              {t("仅系统管理员可见，敏感字段已脱敏")}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              className="w-48"
              value={search}
              onChange={(event) =>
                setQuery({ ...query, search: event.target.value, offset: 0 })
              }
              aria-label={t("搜索日志")}
              placeholder={t("搜索日志")}
            />
            <FilterDropdown
              className="h-9 w-32"
              value={level}
              onChange={(level) => setQuery({ ...query, level, offset: 0 })}
              ariaLabel={t("级别")}
              options={[
                { value: "", label: t("全部级别") },
                ...["critical", "error", "warning", "info", "debug"].map(
                  (item) => ({
                    value: item,
                    label: systemLogLevelLabel(item, t),
                  })
                ),
              ]}
            />
            <FilterDropdown
              className="h-9 w-52"
              value={event}
              onChange={(event) => setQuery({ ...query, event, offset: 0 })}
              ariaLabel={t("筛选事件")}
              options={[
                { value: "", label: t("全部事件") },
                ...Array.from(new Set(logs.map((log) => log.event))).map(
                  (item) => ({
                    value: item,
                    label: systemLogEventLabel(item, t),
                  })
                ),
              ]}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => void exportLogs()}
            >
              <FileTextIcon className="size-4" />
              {t("导出")}
            </Button>
          </div>
        </CardHeader>
        <CardContent aria-busy={logsLoading}>
          {logsError && !logsLoading && (
            <p role="alert" className="p-4 text-center text-sm text-destructive">{logsError}</p>
          )}
          {logsLoading && !page ? (
            <LoaderCircleIcon className="mx-auto my-10 animate-spin" />
          ) : logs.length ? (
            <div className="grid gap-2">
              <SystemLogList logs={logs} />
            </div>
          ) : logsError ? null : (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              {t("暂无运行日志")}
            </div>
          )}
          {page && (
            <SystemPagination
              page={Math.floor(offset / limit) + 1}
              pageSize={limit}
              itemCount={logs.length}
              total={page.total}
              hasNext={offset + logs.length < page.total}
              onPageChange={(nextPage) =>
                setQuery({ ...query, offset: (nextPage - 1) * limit })
              }
              onPageSizeChange={(limit) =>
                setQuery({ ...query, limit, offset: 0 })
              }
            />
          )}
        </CardContent>
      </Card>
    </div>
  )
}
