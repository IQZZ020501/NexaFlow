"use client"

import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import { LoaderCircleIcon, TargetIcon } from "lucide-react"
import { FilterDropdown } from "@/components/app/filter-dropdown"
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
import { Input } from "@/components/ui/input"
import { useLanguage } from "@/contexts/language-provider"
import { inspectKnowledgeBase } from "@/lib/api/knowledge"
import type {
  KnowledgeQueryInspectResult,
  KnowledgeQueryHit,
  KnowledgeRetrievalSource,
  KnowledgeRetrievalTrace,
  KnowledgeSearchMode,
} from "@/lib/api/knowledge"
import type { TFunction, TranslationKey } from "@/i18n"
import { MarkdownContent } from "@/components/knowledge/markdown-content"

type KnowledgeHitTestProps = {
  initialQuery?: string
  token: AccessToken
  workspaceId: string
  knowledgeBaseId: string
  reportError: (error: unknown) => void
  onTested: (payload: {
    query: string
    result: KnowledgeQueryInspectResult
    limit: number
    searchMode: KnowledgeSearchMode
    similarity: number
  }) => void
}

const stageLabels: Record<string, TranslationKey> = {
  candidates: "候选召回",
  entities: "数据过滤",
  rerank: "重排",
  assemble: "结果组装",
}

/**
 * Formats a finite number with a configurable number of decimal places.
 *
 * @param value - The number to format, or `null`
 * @param digits - The maximum number of decimal places
 * @returns The formatted number, or `"-"` when `value` is `null` or not finite
 */
function formatNumber(value: number | null, digits = 3) {
  if (value === null || !Number.isFinite(value)) return "-"
  return Number(value.toFixed(digits)).toString()
}

/**
 * Creates a compact summary of a knowledge-query hit.
 *
 * @param hit - The hit whose question or content provides the summary text
 * @returns A normalized summary truncated to 220 characters, or `"-"` when no text is available
 */
function hitSummary(hit: KnowledgeQueryHit) {
  const source = hit.kind === "qa" && hit.question ? hit.question : hit.content
  const summary = source.replace(/\s+/g, " ").trim()
  if (!summary) return "-"
  if (summary.length <= 220) return summary
  return `${summary.slice(0, 217).trimEnd()}...`
}

/**
 * Translates a retrieval source identifier into its localized label.
 *
 * @param source - The retrieval source to label
 * @returns The localized source label
 */
function sourceLabel(
  t: TFunction,
  source: KnowledgeRetrievalSource
) {
  return t(source === "vector" ? "向量检索" : "关键词检索")
}

/**
 * Translates a retrieval reranking status into a localized label.
 *
 * @param status - The reranking status to label
 * @returns The localized status label
 */
function rerankStatusLabel(
  t: TFunction,
  status: KnowledgeRetrievalTrace["rerank_status"]
) {
  if (status === "not_configured") return t("未配置")
  if (status === "applied") return t("已应用")
  if (status === "fallback") return t("已回退")
  return t("已跳过")
}

/**
 * Provides an interactive interface for testing knowledge-base retrieval and inspecting ranked hits.
 *
 * @param token - Authentication token for the knowledge-base request
 * @param workspaceId - Workspace containing the knowledge base
 * @param knowledgeBaseId - Knowledge base to query
 * @param reportError - Reports errors encountered during retrieval
 * @param onTested - Called after a successful test with the query settings and results
 * @returns The knowledge-base retrieval test interface
 */
export function KnowledgeHitTest({
  token,
  workspaceId,
  initialQuery,
  knowledgeBaseId,
  reportError,
  onTested,
}: KnowledgeHitTestProps) {
  const { t } = useLanguage()
  const [queryText, setQueryText] = React.useState(initialQuery ?? "")
  const [queryLimit, setQueryLimit] = React.useState("5")
  const [searchMode, setSearchMode] =
    React.useState<KnowledgeSearchMode>("blend")
  const [minSimilarity, setMinSimilarity] = React.useState("0.6")
  const limit = Number(queryLimit)
  const similarity = Number(minSimilarity)
  const invalidLimit =
    !queryLimit.trim() || !Number.isInteger(limit) || limit < 1 || limit > 20
  const invalidSimilarity =
    !minSimilarity.trim() ||
    !Number.isFinite(similarity) ||
    similarity < 0 ||
    similarity > 1
  const [result, setResult] =
    React.useState<KnowledgeQueryInspectResult | null>(null)
  const [isQuerying, setIsQuerying] = React.useState(false)
  const [selectedHit, setSelectedHit] =
    React.useState<KnowledgeQueryHit | null>(null)
  const selectedTriggerRef = React.useRef<HTMLButtonElement | null>(null)

  function openHitDetails(
    hit: KnowledgeQueryHit,
    event: React.MouseEvent<HTMLButtonElement>
  ) {
    selectedTriggerRef.current = event.currentTarget
    setSelectedHit(hit)
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const query = queryText.trim()
    if (!query || invalidLimit || invalidSimilarity) return

    setSelectedHit(null)
    setIsQuerying(true)
    try {
      const nextResult = await inspectKnowledgeBase(
        token,
        workspaceId,
        knowledgeBaseId,
        {
          query,
          limit,
          search_mode: searchMode,
          similarity,
        }
      )
      setResult(nextResult)
      onTested({
        query,
        result: nextResult,
        limit,
        searchMode,
        similarity,
      })
    } catch (error) {
      setResult(null)
      setSelectedHit(null)
      reportError(error)
    } finally {
      setIsQuerying(false)
    }
  }

  const trace = result?.trace
  return (
    <>
      <section className="mt-4 rounded-lg border p-4">
        <h2 className="text-sm font-semibold">{t("命中测试")}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("使用当前知识库的向量索引和权威切片状态验证召回结果")}
        </p>

        <form
          className="mt-3"
          noValidate
          onSubmit={(event) => void handleSubmit(event)}
        >
          <label className="text-sm font-medium" htmlFor="query-text">
            {t("查询内容")}
          </label>
          <textarea
            id="query-text"
            value={queryText}
            onChange={(event) => setQueryText(event.target.value)}
            className="mt-2 min-h-28 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            placeholder={t("输入要测试的检索问题")}
          />
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="grid gap-1 text-sm font-medium">
              <span>{t("检索模式")}</span>
              <div className="[&_button]:h-9">
                <FilterDropdown
                  ariaLabel={t("检索模式")}
                  value={searchMode}
                  options={[
                    { value: "blend", label: t("混合检索") },
                    { value: "embedding", label: t("向量检索") },
                    { value: "keywords", label: t("关键词检索") },
                  ]}
                  onChange={(value) =>
                    setSearchMode(value as KnowledgeSearchMode)
                  }
                />
              </div>
            </div>
            <label
              className="grid gap-1 text-sm font-medium"
              htmlFor="query-similarity"
            >
              {t("相似度")}
              <Input
                id="query-similarity"
                type="number"
                min={0}
                max={1}
                step="any"
                value={minSimilarity}
                aria-invalid={invalidSimilarity}
                aria-describedby={
                  invalidSimilarity ? "query-similarity-error" : undefined
                }
                onChange={(event) => setMinSimilarity(event.target.value)}
              />
              {invalidSimilarity ? (
                <span
                  id="query-similarity-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {t("相似度必须是 0 到 1 之间的数字")}
                </span>
              ) : null}
            </label>
            <label
              className="grid gap-1 text-sm font-medium"
              htmlFor="query-limit"
            >
              {t("返回数量")}
              <Input
                id="query-limit"
                type="number"
                min={1}
                max={20}
                value={queryLimit}
                aria-invalid={invalidLimit}
                aria-describedby={
                  invalidLimit ? "query-limit-error" : undefined
                }
                onChange={(event) => setQueryLimit(event.target.value)}
              />
              {invalidLimit ? (
                <span
                  id="query-limit-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {t("返回数量必须是 1 到 20 之间的整数")}
                </span>
              ) : null}
            </label>
          </div>
          <Button
            type="submit"
            className="mt-3"
            disabled={
              !queryText.trim() ||
              isQuerying ||
              invalidLimit ||
              invalidSimilarity
            }
          >
            {isQuerying ? (
              <LoaderCircleIcon
                className="animate-spin"
                data-icon="inline-start"
              />
            ) : (
              <TargetIcon data-icon="inline-start" />
            )}
            {t("测试召回")}
          </Button>
        </form>
      </section>

      {trace ? (
        <details key={trace.trace_id} className="mt-4 rounded-lg border bg-background p-4">
          <summary className="cursor-pointer text-sm font-semibold">
            {t("检索追踪")}
          </summary>
          <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3 [&>span]:min-w-0 [&>span]:break-words">
            <span>
              {t("{label}：{value}", {
                label: t("追踪 ID"),
                value: trace.trace_id,
              })}
            </span>
            <span>
              {t("{label}：{value}", {
                label: t("向量候选"),
                value: trace.vector_candidates,
              })}
            </span>
            <span>
              {t("{label}：{value}", {
                label: t("关键词候选"),
                value: trace.keyword_candidates,
              })}
            </span>
            <span>
              {t("{label}：{value}", {
                label: t("融合候选"),
                value: trace.fused_candidates,
              })}
            </span>
            <span>
              {t("{label}：{value}", {
                label: t("重排状态"),
                value: rerankStatusLabel(t, trace.rerank_status),
              })}
            </span>
            <span>
              {t("{label}：{value}", {
                label: t("总耗时"),
                value: t("{value} 毫秒", {
                  value: formatNumber(trace.duration_ms),
                }),
              })}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {Object.entries(trace.stage_duration_ms ?? {}).map(
              ([stage, duration]) => {
                const label = stageLabels[stage]
                return label ? (
                  <span key={stage}>
                    {t("{label}：{value}", {
                      label: t(label),
                      value: t("{value} 毫秒", {
                        value: formatNumber(duration),
                      }),
                    })}
                  </span>
                ) : null
              }
            )}
          </div>
        </details>
      ) : null}

      <section className="mt-4 rounded-lg border bg-background">
        <div className="border-b px-4 py-3">
          <h2 className="text-sm font-semibold">{t("召回结果")}</h2>
        </div>
        {result?.hits.length ? (
          <div className="grid gap-3 p-4 md:grid-cols-2">
            {result.hits.map((hit, index) => (
              <button
                key={hit.chunk_id}
                type="button"
                aria-haspopup="dialog"
                className="group flex min-h-44 min-w-0 flex-col rounded-lg border p-4 text-left transition-colors outline-none hover:border-primary/50 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                onClick={(event) => openHitDetails(hit, event)}
              >
                <div className="flex min-w-0 items-start gap-2">
                  <span className="shrink-0 rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold text-primary tabular-nums">
                    #{index + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                    {hit.document_filename}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    #{hit.chunk_index + 1}
                  </span>
                </div>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
                  <span>
                    {t("{label}：{value}", {
                      label: t("相似度"),
                      value: formatNumber(hit.similarity, 4),
                    })}
                  </span>
                  {hit.rerank_score !== null ? (
                    <span>
                      {t("{label}：{value}", {
                        label: t("重排分数"),
                        value: formatNumber(hit.rerank_score),
                      })}
                    </span>
                  ) : null}
                </div>
                <div className="mt-3 flex min-h-6 flex-wrap items-center gap-1.5">
                  {hit.sources.length ? (
                    hit.sources.map((source) => (
                      <Badge key={source} variant="outline">
                        {sourceLabel(t, source)}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-xs text-muted-foreground">-</span>
                  )}
                </div>
                <p className="mt-3 line-clamp-3 text-sm leading-5 text-muted-foreground">
                  {hitSummary(hit)}
                </p>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex min-h-40 items-center justify-center px-4 text-sm text-muted-foreground">
            {result ? t("未命中。请检查文档是否启用并已向量化，或降低相似度后重试。") : t("暂无测试结果")}
          </div>
        )}
      </section>

      <Dialog
        open={selectedHit !== null}
        onOpenChange={(open) => {
          if (!open) setSelectedHit(null)
        }}
      >
        <DialogContent
          className="grid max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] max-w-3xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            selectedTriggerRef.current?.focus()
          }}
        >
          {selectedHit ? (
            <>
              <DialogHeader className="border-b px-4 py-5 sm:px-6">
                <DialogTitle className="break-words">
                  {selectedHit.document_filename} / #
                  {selectedHit.chunk_index + 1}
                </DialogTitle>
                <DialogDescription className="tabular-nums">
                  {t("{label}：{value}", {
                    label: t("排名"),
                    value: `#${
                      (result?.hits.findIndex(
                        (hit) => hit.chunk_id === selectedHit.chunk_id
                      ) ?? -1) + 1
                    }`,
                  })}
                  {" · "}
                  {t("{label}：{value}", {
                    label: t("相似度"),
                    value: formatNumber(selectedHit.similarity, 4),
                  })}
                  {selectedHit.rerank_score !== null
                    ? ` · ${t("{label}：{value}", {
                        label: t("重排分数"),
                        value: formatNumber(selectedHit.rerank_score),
                      })}`
                    : null}
                </DialogDescription>
              </DialogHeader>
              <div className="min-h-0 overflow-y-auto px-4 py-5 sm:px-6">
                <details>
                  <summary className="cursor-pointer text-sm text-muted-foreground">{t("技术详情")}</summary>
                  <dl className="mt-3 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">
                      {t("分段 ID")}
                    </dt>
                    <dd className="mt-1 font-mono text-xs break-all">
                      {selectedHit.chunk_id}
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-xs text-muted-foreground">
                      {t("文档 ID")}
                    </dt>
                    <dd className="mt-1 font-mono text-xs break-all">
                      {selectedHit.document_id}
                    </dd>
                  </div>
                  {selectedHit.parent_id ? (
                    <div className="min-w-0">
                      <dt className="text-xs text-muted-foreground">
                        {t("父分段 ID")}
                      </dt>
                      <dd className="mt-1 font-mono text-xs break-all">
                        {selectedHit.parent_id}
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t("来源")}
                    </dt>
                    <dd className="mt-1 flex flex-wrap gap-1.5">
                      {selectedHit.sources.length
                        ? selectedHit.sources.map((source) => (
                            <Badge key={source} variant="outline">
                              {sourceLabel(t, source)}
                            </Badge>
                          ))
                        : "-"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t("相似度")}
                    </dt>
                    <dd className="mt-1 tabular-nums">
                      {formatNumber(selectedHit.similarity, 4)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">
                      {t("重排分数")}
                    </dt>
                    <dd className="mt-1 tabular-nums">
                      {formatNumber(selectedHit.rerank_score)}
                    </dd>
                  </div>
                  </dl>
                </details>
                <div className="mt-6 border-t pt-5">
                  <h3 className="text-sm font-semibold">{t("内容")}</h3>
                  <MarkdownContent
                    content={selectedHit.content}
                    className="mt-3"
                  />
                </div>
              </div>
              <DialogFooter className="border-t px-4 py-4 sm:px-6">
                <Button asChild>
                  <a href={`/app/knowledge/${knowledgeBaseId}/documents/${selectedHit.document_id}#chunk-${selectedHit.chunk_id}`}>
                    {t("定位到分段")}
                  </a>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setSelectedHit(null)}
                >
                  {t("关闭")}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}
