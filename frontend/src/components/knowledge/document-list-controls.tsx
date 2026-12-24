import { LoaderCircleIcon } from "lucide-react"

import { useLanguage } from "@/contexts/language-provider"
import type { TFunction } from "@/i18n"
import type { KnowledgeDocument, KnowledgeTask } from "@/lib/api/knowledge"
import { cn } from "@/lib/utils"
import {
  documentStatusDotClassName,
  documentStatusLabel,
} from "./status-labels"

export const PROCESSING_DOCUMENT_STATUSES: Record<string, true> = {
  parse_queued: true,
  parsing: true,
  index_queued: true,
  indexing: true,
}

function documentStatusText(
  document: KnowledgeDocument,
  tasks: KnowledgeTask[],
  modelId: string | null,
  t: TFunction
) {
  if (
    document.status === "indexed" &&
    document.meta.indexed_model_id &&
    document.meta.indexed_model_id !== modelId
  ) {
    return t("需重新向量化")
  }
  if (document.status === "indexing") {
    const indexTask = tasks.find(
      (task) =>
        task.document_id === document.id &&
        task.task_type === "index" &&
        task.total_items > 0
    )
    if (indexTask) {
      return t("向量化中 {done}/{total}", {
        done: indexTask.processed_items,
        total: indexTask.total_items,
      })
    }
  }

  return documentStatusLabel(document.status, t)
}

export function DocumentStatus({
  document,
  tasks,
  modelId,
}: {
  document: KnowledgeDocument
  tasks: KnowledgeTask[]
  modelId: string | null
}) {
  const { t } = useLanguage()
  return (
    <>
      {PROCESSING_DOCUMENT_STATUSES[document.status] ? (
        <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-primary" />
      ) : (
        <span
          className={cn(
            "size-2 shrink-0 rounded-full",
            documentStatusDotClassName(document.status)
          )}
        />
      )}
      <span className="truncate">
        {documentStatusText(document, tasks, modelId, t)}
      </span>
    </>
  )
}

export function DocumentActiveSwitch({
  document,
  disabled,
  onToggle,
  phone = false,
}: {
  document: KnowledgeDocument
  disabled: boolean
  onToggle: (document: KnowledgeDocument) => void
  phone?: boolean
}) {
  const { t } = useLanguage()
  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={document.is_active}
        aria-label={t(document.is_active ? "停用 {value}" : "启用 {value}", {
          value: document.filename,
        })}
        disabled={disabled || Boolean(document.meta.replaces_document_id)}
        onClick={() => onToggle(document)}
        className={cn(
          "relative h-5 w-9 cursor-pointer rounded-full transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
          phone && "shrink-0 after:absolute after:-inset-2 after:content-['']",
          document.is_active ? "bg-primary" : "bg-muted-foreground/35"
        )}
      >
        <span
          className={cn(
            "block size-4 rounded-full bg-background shadow-sm transition-transform",
            document.is_active ? "translate-x-[18px]" : "translate-x-0.5"
          )}
        />
      </button>
      <span className={phone ? undefined : "text-xs text-muted-foreground"}>
        {t(document.is_active ? "已启用" : "已停用")}
      </span>
    </>
  )
}
