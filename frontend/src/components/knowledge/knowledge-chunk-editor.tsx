"use client"

import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import { getErrorMessage } from "@/lib/errors"
import type { AccessToken } from "@/lib/api-client"
import {
  editKnowledgeChunks,
  type KnowledgeDocument,
  type KnowledgeDocumentChunk,
  type ChunkAction,
} from "@/lib/api/knowledge"

export function KnowledgeChunkEditor({
  token,
  document,
  chunks,
  canEdit,
  onChanged,
}: {
  token: AccessToken
  document: KnowledgeDocument
  chunks: KnowledgeDocumentChunk[]
  canEdit: boolean
  onChanged: () => Promise<void>
}) {
  const { t } = useLanguage()
  const [search, setSearch] = React.useState("")
  const [editing, setEditing] = React.useState<{
    action: ChunkAction
    chunk: KnowledgeDocumentChunk
    nextId?: string
  }>()
  const firstText = React.useRef<HTMLTextAreaElement>(null)
  const [content, setContent] = React.useState("")
  const [second, setSecond] = React.useState("")
  const [question, setQuestion] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState("")
  const labels = {
    update: t("编辑"),
    split: t("拆分"),
    merge: t("与下一段合并"),
    add: t("新增分段"),
    delete: t("删除"),
    disable: t("停用"),
    enable: t("启用"),
  }
  const textAction =
    editing && ["update", "split", "merge", "add"].includes(editing.action)

  React.useEffect(() => {
    const target = window.location.hash.slice(1)
    if (target.startsWith("chunk-"))
      window.document.getElementById(target)?.scrollIntoView?.()
  }, [])

  function open(action: ChunkAction, index: number) {
    const chunk = chunks[index]
    const next = chunks[index + 1]
    setError("")
    setEditing({ action, chunk, nextId: next?.id })
    setQuestion(action === "add" ? "" : (chunk.question ?? ""))
    setContent(
      action === "add"
        ? ""
        : action === "merge"
          ? chunk.content + "\n\n" + next.content
          : chunk.content
    )
    setSecond("")
  }

  async function save() {
    if (!editing) return
    setBusy(true)
    try {
      await editKnowledgeChunks(token, document, {
        action: editing.action,
        chunk_id: editing.chunk.id,
        next_id: editing.nextId,
        updated_at: document.updated_at,
        content: textAction ? content : "",
        second,
        question,
      })
      setEditing(undefined)
      await onChanged()
    } catch (reason) {
      setError(getErrorMessage(reason, t))
    } finally {
      setBusy(false)
    }
  }

  const query = search.trim().toLowerCase()
  const matches = chunks.flatMap((chunk, index) =>
    [chunk.question, chunk.content].some((text) =>
      text?.toLowerCase().includes(query)
    )
      ? [index]
      : []
  )

  return (
    <section className="grid gap-3">
      <Input
        type="search"
        aria-label={t("搜索分段内容")}
        placeholder={t("搜索分段内容")}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {!matches.length ? (
        <p className="text-sm text-muted-foreground">{t("暂无匹配的分段")}</p>
      ) : null}
      {matches.map((index) => {
        const chunk = chunks[index]
        const next = chunks[index + 1]
        const actions: ChunkAction[] = ["update", "add"]
        if (chunk.kind !== "qa") {
          actions.push("split")
          if (
            !query &&
            next &&
            !chunk.disabled &&
            !next.disabled &&
            !next.images.length
          )
            actions.push("merge")
        }
        actions.push(chunk.disabled ? "enable" : "disable")
        if (chunks.length > 1 && !chunk.images.length) actions.push("delete")
        return (
          <article
            key={chunk.id}
            id={"chunk-" + chunk.id}
            className="scroll-mt-4 rounded-lg border p-4 target:border-primary"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                {t("分段 {value}", { value: chunk.chunk_index + 1 })}{" "}
                {chunk.disabled ? t("已停用") : ""}
              </span>
              {canEdit ? (
                <div className="flex flex-wrap gap-1">
                  {actions.map((action) => (
                    <Button
                      key={action}
                      variant="ghost"
                      size="sm"
                      className={action === "delete" ? "text-destructive" : ""}
                      onClick={() => open(action, index)}
                    >
                      {labels[action]}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
            {chunk.question ? (
              <p className="mt-2 font-medium">{chunk.question}</p>
            ) : null}
            <p className="mt-2 text-sm leading-relaxed break-words whitespace-pre-wrap">
              {chunk.content}
            </p>
          </article>
        )
      })}
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open && !busy) setEditing(undefined)
        }}
      >
        <DialogContent className="max-h-[85svh] overflow-auto sm:max-w-xl">
          {editing ? (
            <>
              <DialogHeader>
                <DialogTitle>{labels[editing.action]}</DialogTitle>
                <DialogDescription>
                  {t("仅修改检索分段。重新解析原文件会覆盖手动修改。")}
                  {textAction && document.status === "indexed"
                    ? t("保存后将重新向量化修改的分段。")
                    : ""}
                </DialogDescription>
              </DialogHeader>
              {textAction ? (
                <>
                  {editing.chunk.kind === "qa" ? (
                    <Input
                      aria-label={t("问题")}
                      maxLength={2000}
                      value={question}
                      onChange={(event) => setQuestion(event.target.value)}
                    />
                  ) : null}
                  <textarea
                    ref={firstText}
                    aria-label={t("内容")}
                    className="min-h-44 rounded-md border p-3 text-sm"
                    maxLength={16000}
                    value={content}
                    onChange={(event) => setContent(event.target.value)}
                  />
                  {editing.action === "split" ? (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        className="justify-self-start"
                        onClick={() => {
                          const offset = firstText.current?.selectionStart ?? 0
                          if (offset > 0 && offset < content.length) {
                            setSecond(content.slice(offset) + second)
                            setContent(content.slice(0, offset))
                          }
                        }}
                      >
                        {t("在光标处拆分")}
                      </Button>
                      <textarea
                        aria-label={t("第二段")}
                        placeholder={t("第二段")}
                        className="min-h-32 rounded-md border p-3 text-sm"
                        maxLength={16000}
                        value={second}
                        onChange={(event) => setSecond(event.target.value)}
                      />
                    </>
                  ) : null}
                </>
              ) : (
                <p className="line-clamp-5 text-sm break-words">
                  {editing.chunk.content}
                </p>
              )}
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  disabled={busy}
                  variant="outline"
                  onClick={() => setEditing(undefined)}
                >
                  {t("取消")}
                </Button>
                <Button
                  variant={
                    editing.action === "delete" ? "destructive" : "default"
                  }
                  onClick={() => void save()}
                  disabled={
                    busy ||
                    Boolean(
                      textAction &&
                      (!content.trim() ||
                        content.length > 16000 ||
                        (editing.chunk.kind === "qa" && !question.trim()) ||
                        (editing.action === "split" &&
                          (!second.trim() || second.length > 16000)))
                    )
                  }
                >
                  {textAction ? t("保存") : labels[editing.action]}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  )
}
