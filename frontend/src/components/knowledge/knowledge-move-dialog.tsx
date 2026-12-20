"use client"

import * as React from "react"
import { AlertCircleIcon, LoaderCircleIcon } from "lucide-react"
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
import {
  listAllKnowledgeBases,
  moveKnowledgeDocument,
  type KnowledgeBase,
  type KnowledgeDocument,
} from "@/lib/api/knowledge"
import type { AccessToken } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"
import { KnowledgeIcon } from "./knowledge-icon"

export function KnowledgeMoveDialog({
  token,
  source,
  documents,
  onMoved,
  onClose,
}: {
  token: AccessToken
  source: KnowledgeBase
  documents: KnowledgeDocument[]
  onMoved: (ids: string[], message: string) => void
  onClose: () => void
}) {
  const { t } = useLanguage()
  const [bases, setBases] = React.useState<KnowledgeBase[] | null>(null)
  const [error, setError] = React.useState("")
  const [search, setSearch] = React.useState("")
  const [targetId, setTargetId] = React.useState("")
  const [progress, setProgress] = React.useState<number | null>(null)
  const [failures, setFailures] = React.useState<string[]>([])
  const mounted = React.useRef(false)
  const busy = progress !== null

  React.useEffect(() => {
    mounted.current = true
    let cancelled = false
    void listAllKnowledgeBases(token, source.workspace_id)
      .then((items) => {
        if (cancelled) return
        setBases(
          items.filter(
            (item) =>
              item.id !== source.id &&
              item.workspace_id === source.workspace_id &&
              item.permission === "edit" &&
              item.status === "active"
          )
        )
      })
      .catch((reason) => {
        if (!cancelled) setError(getErrorMessage(reason, t))
      })
    return () => {
      cancelled = true
      mounted.current = false
    }
  }, [source.id, source.workspace_id, t, token])

  const choices = bases?.filter((base) =>
    base.name.toLowerCase().includes(search.trim().toLowerCase())
  )
  const target = choices?.find((base) => base.id === targetId)
  const sameModel =
    Boolean(source.embedding_model_id) &&
    source.embedding_model_id === target?.embedding_model_id &&
    documents.every((document) =>
      document.status !== "indexed" || !document.meta.indexed_model_id ||
      document.meta.indexed_model_id === target?.embedding_model_id
    )

  async function move() {
    if (!target || busy) return
    setProgress(0)
    const moved: string[] = []
    const errors: string[] = []
    let needsIndex = false
    // Each request commits one document. Limit simultaneous object and vector copies.
    for (const document of documents) {
      if (!mounted.current) return
      try {
        const result = await moveKnowledgeDocument(
          token,
          source.workspace_id,
          source.id,
          document.id,
          target.id,
          !sameModel
        )
        moved.push(document.id)
        if (result.status === "parsed") needsIndex = true
      } catch (reason) {
        errors.push(
          t("{name}：{reason}", {
            name: document.filename,
            reason: getErrorMessage(reason, t),
          })
        )
      }
      if (!mounted.current) return
      setProgress(moved.length + errors.length)
    }
    setProgress(null)
    if (moved.length) {
      const values = { count: moved.length, name: target.name }
      onMoved(
        moved,
        needsIndex
          ? t(
              "已迁移 {count} 个文档到“{name}”，请在目标库手动向量化待处理文档",
              values
            )
          : t("已迁移 {count} 个文档到“{name}”", values)
      )
    }
    if (errors.length) setFailures(errors)
    else onClose()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="min-w-0 grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>{t("迁移文档")}</DialogTitle>
          <DialogDescription className="break-words">
            {failures.length
              ? t("{count} 个文档未迁移", { count: failures.length })
              : t("从“{name}”移出 {count} 个文档，目标库已有同名文档时跳过。", {
                  name: source.name,
                  count: documents.length,
                })}
          </DialogDescription>
        </DialogHeader>
        {failures.length ? (
          <ul
            role="alert"
            className="max-h-64 space-y-2 overflow-auto text-sm break-words text-destructive"
          >
            {failures.map((message, index) => (
              <li key={index}>{message}</li>
            ))}
          </ul>
        ) : error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : !bases ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("正在加载")}
          </p>
        ) : !bases.length ? (
          <p className="text-sm text-muted-foreground">
            {t("没有其他可编辑的知识库")}
          </p>
        ) : (
          <>
            {documents.length === 1 ? (
              <p
                className="truncate text-sm font-medium"
                title={documents[0].filename}
              >
                {documents[0].filename}
              </p>
            ) : null}
            <fieldset disabled={busy} className="min-w-0 space-y-2">
              <legend className="mb-2 text-sm font-medium">
                {t("目标知识库")}
              </legend>
              {bases.length > 6 ? (
                <Input
                  placeholder={t("按名称搜索")}
                  aria-label={t("按名称搜索")}
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value)
                    setTargetId("")
                  }}
                />
              ) : null}
              <div className="max-h-56 overflow-y-auto rounded-lg border p-1">
                {choices?.map((base) => (
                  <label
                    key={base.id}
                    className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2.5 text-sm hover:bg-muted has-checked:bg-accent"
                  >
                    <KnowledgeIcon className="size-4 shrink-0 text-blue-600 dark:text-blue-400" />
                    <span className="min-w-0 flex-1 truncate" title={base.name}>
                      {base.name}
                    </span>
                    <input
                      type="radio"
                      name="target-knowledge-base"
                      checked={base.id === targetId}
                      onChange={() => setTargetId(base.id)}
                      className="size-4 shrink-0 accent-primary"
                    />
                  </label>
                ))}
                {!choices?.length ? (
                  <p className="p-3 text-sm text-muted-foreground">
                    {t("没有匹配的知识库")}
                  </p>
                ) : null}
              </div>
            </fieldset>
            {target ? (
              sameModel ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("向量模型相同，已有向量会一起迁移。")}
                </p>
              ) : (
                <p
                  role="alert"
                  className="flex gap-2 rounded-md bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300"
                >
                  <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
                  {t(
                    "向量模型不同或未设置。仅迁移文件和分段，迁移后请在目标知识库手动向量化。"
                  )}
                </p>
              )
            ) : null}
          </>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {failures.length ? t("关闭") : t("取消")}
          </Button>
          {!failures.length && bases?.length ? (
            <Button disabled={busy || !target} onClick={() => void move()}>
              {busy ? <LoaderCircleIcon className="animate-spin" /> : null}
              {busy
                ? t("迁移中 {done}/{total}", {
                    done: progress,
                    total: documents.length,
                  })
                : t("确认迁移")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
