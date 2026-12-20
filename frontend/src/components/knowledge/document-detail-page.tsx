import * as React from "react"
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  FileTextIcon,
  LoaderCircleIcon,
} from "lucide-react"
import { useParams, useRouter } from "next/navigation"
import type { AppNotification } from "@/lib/notifications"
import { useSession } from "@/contexts/session-context"
import { useLanguage } from "@/contexts/language-provider"
import { DetailLoading } from "@/components/app/detail-loading"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  getKnowledgeBase,
  listKnowledgeDocumentChunks,
  getKnowledgeDocument,
  listKnowledgeTasks,
  loadKnowledgeDocumentMarkdown,
} from "@/lib/api/knowledge"
import { KnowledgeChunkEditor } from "./knowledge-chunk-editor"
import { ChunkPreviewList } from "@/components/knowledge/chunk-preview-list"
import { MarkdownContent } from "@/components/knowledge/markdown-content"
import {
  documentStatusDotClassName,
  documentStatusLabel,
  formatBytes,
  taskStatusDotClassName,
  taskStatusLabel,
  taskTypeLabel,
} from "@/components/knowledge/status-labels"
import type {
  KnowledgeBase,
  KnowledgeDocument,
  KnowledgeDocumentChunk,
  KnowledgeTask,
} from "@/lib/api/knowledge"
import { ApiError, type AccessToken } from "@/lib/api-client"
import { formatDateTime } from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import { cn } from "@/lib/utils"
import { languageLocales } from "@/i18n"

const PROCESSING_DOCUMENT_STATUSES: Record<string, true> = {
  parse_queued: true,
  parsing: true,
  index_queued: true,
  indexing: true,
}

const PROCESSING_TASK_STATUSES: Record<string, true> = {
  queued: true,
  running: true,
}

function isProcessing(doc: KnowledgeDocument | null, tasks: KnowledgeTask[]) {
  return Boolean(
    PROCESSING_DOCUMENT_STATUSES[doc?.status ?? ""] ||
    tasks.some((task) => PROCESSING_TASK_STATUSES[task.status])
  )
}

function missingAsNull(error: unknown) {
  if (error instanceof ApiError && error.status === 404) return null
  throw error
}

/**
 * Renders the document detail page for the authenticated session.
 */
export function DocumentDetailPage() {
  const { getToken, isAuthenticated, selectedWorkspaceId, notify } =
    useSession()
  const { id, docId } = useParams<{ id: string; docId: string }>()
  const token = isAuthenticated ? getToken : null

  if (!token) {
    return null
  }

  return (
    <DocumentDetailPageContent
      key={JSON.stringify([selectedWorkspaceId, id, docId])}
      knowledgeBaseId={id}
      documentId={docId}
      token={token}
      selectedWorkspaceId={selectedWorkspaceId}
      notify={notify}
    />
  )
}

/**
 * Renders the document detail page with metadata, processing status, chunks, and task history.
 *
 * @param selectedWorkspaceId - The workspace containing the document, or `null` when no workspace is selected.
 * @returns The document detail page content.
 */
function DocumentDetailPageContent({
  knowledgeBaseId,
  documentId,
  token,
  selectedWorkspaceId,
  notify,
}: {
  knowledgeBaseId: string
  documentId: string
  token: AccessToken
  selectedWorkspaceId: string | null
  notify: (kind: AppNotification["kind"], message: string) => void
}) {
  const router = useRouter()
  const { language, t } = useLanguage()
  const locale = languageLocales[language]
  const [knowledgeBase, setKnowledgeBase] =
    React.useState<KnowledgeBase | null>(null)
  const [document, setDocument] = React.useState<KnowledgeDocument | null>(null)
  const [showEditor, setShowEditor] = React.useState(() =>
    typeof window !== "undefined" && window.location.hash.startsWith("#chunk-")
  )
  const [chunks, setChunks] = React.useState<KnowledgeDocumentChunk[]>([])
  const [tasks, setTasks] = React.useState<KnowledgeTask[]>([])
  const [markdownContent, setMarkdownContent] = React.useState<string | null>(
    null
  )
  const [isLoading, setIsLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string | null>(null)

  const pending = React.useRef(false)
  const load = React.useCallback(
    async (silent = false) => {
      if (!selectedWorkspaceId) {
        setLoadError(t("请选择工作空间"))
        setIsLoading(false)
        return
      }
      if (pending.current) return
      pending.current = true
      if (!silent) {
        setIsLoading(true)
        setLoadError(null)
      }
      const args = [
        token,
        selectedWorkspaceId,
        knowledgeBaseId,
        documentId,
      ] as const
      const readContent = () =>
        Promise.all([
          listKnowledgeDocumentChunks(...args),
          loadKnowledgeDocumentMarkdown(...args).catch(missingAsNull),
        ])
      try {
        const [base, loadedDocument, taskResult, contentResult] =
          await Promise.allSettled([
            silent
              ? null
              : getKnowledgeBase(
                  token,
                  selectedWorkspaceId,
                  knowledgeBaseId
                ).catch(missingAsNull),
            getKnowledgeDocument(...args).catch(missingAsNull),
            listKnowledgeTasks(...args),
            silent ? null : readContent(),
          ])
        if (
          (loadedDocument.status === "fulfilled" && !loadedDocument.value) ||
          (!silent && base.status === "fulfilled" && !base.value)
        ) {
          setDocument(null)
          setTasks([])
          return
        }
        if (base.status === "rejected") throw base.reason
        if (loadedDocument.status === "rejected") throw loadedDocument.reason
        if (taskResult.status === "rejected") throw taskResult.reason
        if (contentResult.status === "rejected") throw contentResult.reason
        // Chunks and Markdown can be large. Refresh them once when processing finishes.
        const content =
          contentResult.value ??
          (isProcessing(loadedDocument.value, taskResult.value)
            ? null
            : await readContent())
        if (base.value) setKnowledgeBase(base.value)
        setDocument(loadedDocument.value)
        setTasks(taskResult.value)
        if (content) {
          setChunks(content[0])
          setMarkdownContent(content[1])
        }
      } catch (error) {
        if (silent) notify("error", getErrorMessage(error, t))
        else setLoadError(getErrorMessage(error, t))
      } finally {
        pending.current = false
        if (!silent) setIsLoading(false)
      }
    },
    [documentId, knowledgeBaseId, notify, selectedWorkspaceId, t, token]
  )

  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const isDocumentProcessing = isProcessing(document, tasks)

  React.useEffect(() => {
    if (!isDocumentProcessing) {
      return
    }

    const poll = () => {
      if (window.document.visibilityState === "visible") {
        void load(true)
      }
    }
    const timer = window.setInterval(poll, 3000)
    window.document.addEventListener("visibilitychange", poll)
    return () => {
      window.clearInterval(timer)
      window.document.removeEventListener("visibilitychange", poll)
    }
  }, [isDocumentProcessing, load])

  if (isLoading) return <DetailLoading />

  if (loadError || !knowledgeBase || !document) {
    return (
      <section className="flex min-h-[calc(100svh-6.5rem)] items-center justify-center bg-background p-6">
        <div className="flex w-full max-w-sm flex-col items-center gap-4 rounded-lg border bg-background p-6 text-center">
          <span className="flex size-10 items-center justify-center rounded-lg bg-muted">
            <FileTextIcon className="size-5 text-muted-foreground" />
          </span>
          <p role="alert" className="text-sm text-muted-foreground">
            {loadError ?? t("文档不存在或已被删除")}
          </p>
          {loadError && selectedWorkspaceId ? (
            <Button type="button" onClick={() => void load()}>
              {t("重试")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              router.push(
                selectedWorkspaceId
                  ? `/app/knowledge/${knowledgeBaseId}`
                  : "/app/knowledge"
              )
            }
          >
            <ArrowLeftIcon data-icon="inline-start" />
            {t("返回知识库")}
          </Button>
        </div>
      </section>
    )
  }

  const isFailed = document.status.endsWith("_failed")
  const isPending =
    document.status.endsWith("_queued") ||
    document.status === "parsing" ||
    document.status === "indexing"
  const hasChunkAssets = chunks.some((chunk) => chunk.images.length > 0)

  return (
    <section className="min-h-[calc(100svh-6.5rem)] bg-background">
      <div className="border-b px-4 py-4 lg:px-8">
        <div className="flex flex-col gap-3">
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0"
              aria-label={t("返回知识库")}
              title={t("返回知识库")}
              onClick={() => router.push(`/app/knowledge/${knowledgeBaseId}`)}
            >
              <ArrowLeftIcon />
            </Button>
            <button
              type="button"
              className="max-w-28 truncate rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:max-w-48"
              title={knowledgeBase.name}
              onClick={() => router.push(`/app/knowledge/${knowledgeBaseId}`)}
            >
              {knowledgeBase.name}
            </button>
            <span className="shrink-0 text-muted-foreground" aria-hidden="true">
              /
            </span>
            <span className="min-w-0 flex-1 truncate font-medium">
              {document.filename}
            </span>
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h1
                  className="truncate text-xl font-semibold max-sm:break-words max-sm:whitespace-normal"
                  title={document.filename}
                >
                  {document.filename}
                </h1>
                <span
                  className={cn(
                    "size-2.5 shrink-0 rounded-full",
                    documentStatusDotClassName(document.status)
                  )}
                />
                <Badge variant="outline">
                  {documentStatusLabel(document.status, t)}
                </Badge>
                {!document.is_active ? (
                  <Badge variant="outline">{t("已停用")}</Badge>
                ) : null}
              </div>
              <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <div className="flex items-center gap-1">
                  <dt>{t("大小")}</dt>
                  <dd>{formatBytes(document.size_bytes)}</dd>
                </div>
                <div className="flex items-center gap-1">
                  <dt>{t("分段")}</dt>
                  <dd>{chunks.length}</dd>
                </div>
                <div className="flex items-center gap-1">
                  <dt>{t("创建时间")}</dt>
                  <dd>{formatDateTime(document.created_at, locale)}</dd>
                </div>
                <div className="flex items-center gap-1">
                  <dt>{t("更新时间")}</dt>
                  <dd>{formatDateTime(document.updated_at, locale)}</dd>
                </div>
              </dl>
            </div>
          </div>
        </div>
      </div>

      <div className="px-4 py-4 lg:px-8">
        {chunks.length ? (
          <div className="mb-4 flex flex-wrap gap-2">
            <Button size="sm" aria-pressed={!showEditor} variant={showEditor ? "ghost" : "secondary"} onClick={() => setShowEditor(false)}>{t("原文预览")}</Button>
            <Button size="sm" aria-pressed={showEditor} variant={showEditor ? "secondary" : "ghost"} onClick={() => setShowEditor(true)}>{t("检索分段")}</Button>
          </div>
        ) : null}
        {showEditor && chunks.length ? (
          <KnowledgeChunkEditor
            token={token} document={document} chunks={chunks}
            canEdit={knowledgeBase.permission === "edit" && knowledgeBase.status === "active" && !isDocumentProcessing}
            onChanged={() => load()}
          />
        ) : isFailed ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-8 text-center text-sm text-destructive">
            <AlertCircleIcon className="size-5" />
            <p className="break-words">
              {document.last_error
                ? getErrorMessage(new Error(document.last_error), t)
                : t("解析失败")}
            </p>
          </div>
        ) : markdownContent && !hasChunkAssets ? (
          <section className="overflow-hidden rounded-lg border bg-background">
            <MarkdownContent
              content={markdownContent}
              className="px-5 py-5 text-[15px] leading-7 break-words sm:px-6 sm:py-6"
            />
          </section>
        ) : chunks.length ? (
          <ChunkPreviewList
            chunks={chunks}
            fileName={document.filename}
            token={token}
            workspaceId={selectedWorkspaceId ?? document.workspace_id}
            knowledgeBaseId={knowledgeBaseId}
          />
        ) : (
          <div className="flex min-h-72 flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 text-center text-sm text-muted-foreground">
            {isPending ? (
              <LoaderCircleIcon className="size-5 animate-spin" />
            ) : (
              <FileTextIcon className="size-5" />
            )}
            <p>
              {isPending
                ? t("正在处理中，请稍后刷新")
                : t("暂无分段，点击重新分段生成预览")}
            </p>
          </div>
        )}

        {tasks.length ? (
          <section className="mt-6 rounded-lg border bg-background">
            <div className="border-b px-4 py-3">
              <h2 className="text-sm font-semibold">{t("文档任务")}</h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {t("解析、向量化和失败重试状态")}
              </p>
            </div>
            <div className="divide-y">
              {tasks.map((task) => (
                <div
                  key={task.id}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 text-sm"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="font-medium">
                      {taskTypeLabel(task.task_type, t)}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {formatDateTime(task.created_at, locale)}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
                    <span>
                      {task.processed_items}/{task.total_items}
                    </span>
                    <span className="flex items-center gap-2">
                      <span
                        className={cn(
                          "size-2.5 rounded-full",
                          taskStatusDotClassName(task.status)
                        )}
                      />
                      {taskStatusLabel(task.status, t)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}
      </div>
    </section>
  )
}
