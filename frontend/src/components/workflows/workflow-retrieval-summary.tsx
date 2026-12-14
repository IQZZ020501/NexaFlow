import { ChevronRightIcon } from "lucide-react"

import { KnowledgeIcon } from "@/components/knowledge/knowledge-icon"
import type { TFunction } from "@/i18n"
import type { WorkflowNodeExecution } from "@/lib/api/workflows"

// The retrieval engine appends this marker when a passage exceeds its text budget.
const truncationMarker = "\n[… evidence truncated …]"

export function WorkflowRetrievalSummary({
  executions,
  t,
}: {
  executions: WorkflowNodeExecution[]
  t: TFunction
}) {
  const lists = executions
    .filter(
      (item) => item.node_type === "knowledge" && item.status === "succeeded"
    )
    .map(({ outputs }) => outputs.paragraph_list)
  if (!lists.length) return null
  // Partial or missing execution data is not evidence of an empty search.
  if (lists.every((list) => Array.isArray(list) && !list.length)) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <KnowledgeIcon className="size-3.5 shrink-0" />
        {t("知识库未检索到相关资料")}
      </p>
    )
  }

  const passages: { document: string; content: string }[] = []
  for (const list of lists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      if (!item || typeof item !== "object") continue
      const document =
        typeof item.document === "string" ? item.document.trim() : ""
      const content = typeof item.content === "string" ? item.content : ""
      if (document || content.trim()) passages.push({ document, content })
    }
  }

  if (!passages.length) return null

  return (
    <details className="group/retrieval min-w-0">
      <summary className="flex w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-md py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <KnowledgeIcon className="size-3.5 shrink-0" />
        {t("检索到 {count} 段资料", { count: passages.length })}
        <ChevronRightIcon
          aria-hidden="true"
          className="size-3.5 shrink-0 transition-transform group-open/retrieval:rotate-90 motion-reduce:transition-none"
        />
      </summary>
      <ol
        tabIndex={0}
        aria-label={t("检索结果")}
        className="mt-1 max-h-64 space-y-3 overflow-y-auto rounded-lg bg-muted/40 p-3 text-xs leading-5 [overflow-wrap:anywhere] outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {passages.map(({ document, content }, index) => {
          const truncated = content.endsWith(truncationMarker)
          const text = truncated
            ? content.slice(0, -truncationMarker.length)
            : content
          return (
            <li key={index}>
              <p className="font-medium">{document || t("未知文档")}</p>
              <p className="whitespace-pre-wrap text-muted-foreground">
                {text || t("暂无内容")}
              </p>
              {truncated ? (
                <p className="text-muted-foreground">{t("内容过长已截断")}</p>
              ) : null}
            </li>
          )
        })}
      </ol>
    </details>
  )
}
