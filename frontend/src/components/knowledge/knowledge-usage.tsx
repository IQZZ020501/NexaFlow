"use client"

import * as React from "react"
import Link from "next/link"
import { useLanguage } from "@/contexts/language-provider"
import { Button } from "@/components/ui/button"
import {
  getKnowledgeUsage,
  type KnowledgeBase,
  type KnowledgeUsage,
} from "@/lib/api/knowledge"
import type { AccessToken } from "@/lib/api-client"
import { appViewPath } from "@/lib/agent-views"
import { getErrorMessage } from "@/lib/errors"

export function KnowledgeUsagePanel({
  token,
  base,
  onTest,
}: {
  token: AccessToken
  base: KnowledgeBase
  onTest: (question: string) => void
}) {
  const { t } = useLanguage()
  const [usage, setUsage] = React.useState<KnowledgeUsage>()
  const [error, setError] = React.useState("")
  const [revision, setRevision] = React.useState(0)

  React.useEffect(() => {
    let cancelled = false
    void getKnowledgeUsage(token, base)
      .then((result) => {
        if (!cancelled) setUsage(result)
      })
      .catch((reason) => {
        if (!cancelled) setError(getErrorMessage(reason, t))
      })
    return () => {
      cancelled = true
    }
  }, [token, base, revision, t])

  if (error)
    return (
      <div className="grid justify-items-start gap-3 p-6">
        <p role="alert" className="text-destructive">
          {error}
        </p>
        <Button
          variant="outline"
          onClick={() => {
            setError("")
            setRevision(revision + 1)
          }}
        >
          {t("重试")}
        </Button>
      </div>
    )
  if (!usage)
    return (
      <p role="status" className="p-6 text-sm text-muted-foreground">
        {t("加载中")}
      </p>
    )
  const stats = [
    [t("检索次数"), usage.queries],
    [
      t("命中率"),
      usage.queries
        ? ((100 * usage.hits) / usage.queries).toFixed(1) + "%"
        : "—",
    ],
    [t("未命中次数"), usage.queries - usage.hits],
    [t("平均耗时"), usage.queries ? usage.average_ms + " ms" : "—"],
  ]
  return (
    <section className="grid min-w-0 gap-5 p-4 lg:p-6">
      <header>
        <h1 className="text-xl font-semibold">{t("使用统计")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("近 30 天，统计应用和 API 的成功检索，排除测试和评测。")}
        </p>
      </header>
      <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 xl:grid-cols-4">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid min-w-0 gap-4 xl:grid-cols-2">
        <section className="min-w-0 rounded-lg border p-4">
          <h2 className="mb-2 font-semibold">{t("首位命中文档")}</h2>
          {usage.documents.length ? (
            usage.documents.map((doc) => (
              <Link
                key={doc.id}
                href={`/app/knowledge/${base.id}/documents/${doc.id}`}
                className="flex justify-between gap-3 border-b py-3 text-sm last:border-0 hover:text-primary"
              >
                <span className="truncate" title={doc.filename}>
                  {doc.filename}
                </span>
                <span className="tabular-nums">{doc.count}</span>
              </Link>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">{t("暂无命中文档")}</p>
          )}
        </section>
        <section className="min-w-0 rounded-lg border p-4">
          <h2 className="mb-2 font-semibold">{t("我的未命中问题")}</h2>
          {usage.misses.length ? (
            usage.misses.map((item) => (
              <div
                key={item.question}
                className="flex items-center gap-3 border-b py-2 text-sm last:border-0"
              >
                <span className="min-w-0 flex-1 break-words">
                  {item.question}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {item.count}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onTest(item.question)}
                >
                  {t("复测")}
                </Button>
              </div>
            ))
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("暂无未命中问题")}
            </p>
          )}
        </section>
      </div>
      <section className="min-w-0 rounded-lg border p-4">
        <h2 className="mb-2 font-semibold">{t("关联应用")}</h2>
        {usage.applications.length ? (
          usage.applications.map((app) => (
            <Link
              key={app.id}
              href={appViewPath(app.id, app.app_type, "overview")}
              className="flex items-center justify-between gap-3 border-b py-3 text-sm last:border-0 hover:text-primary"
            >
              <span className="truncate">{app.name}</span>
              <span className="shrink-0 text-muted-foreground">
                {app.app_type === "workflow" ? t("工作流") : t("智能体")}
              </span>
            </Link>
          ))
        ) : (
          <p className="text-sm text-muted-foreground">
            {t("暂无可见的关联应用")}
          </p>
        )}
      </section>
      <p className="text-sm text-muted-foreground">
        {t("当前启用的索引约含 {count} 个 Token", {
          count: usage.indexed_tokens,
        })}
      </p>
    </section>
  )
}
