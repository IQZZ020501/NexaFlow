"use client"

import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { FilterDropdown } from "@/components/app/filter-dropdown"
import { useConfirmDialog } from "@/components/app/confirm-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import type { AccessToken } from "@/lib/api-client"
import {
  deleteKnowledgeDocument,
  downloadKnowledgeDocument,
  getKnowledgeDocumentPage,
  organizeDocuments,
  type KnowledgeBase,
  type KnowledgeDocument,
  type KnowledgeDocumentPage,
} from "@/lib/api/knowledge"
import { getErrorMessage } from "@/lib/errors"

export type OrganizationDialog =
  | { action: "trash" | "create_folder" }
  | { action: "versions"; document: KnowledgeDocument }
  | { action: "move"; ids: string[] }

export function DocumentOrganizationDialog({
  token,
  base,
  dialog,
  folders,
  current,
  onClose,
  onChanged,
}: {
  token: AccessToken
  base: KnowledgeBase
  dialog: OrganizationDialog
  folders: string[]
  current?: string
  onClose: () => void
  onChanged: (ids: string[], folder?: string) => void
}) {
  const { t, language } = useLanguage()
  const [confirm, confirmation] = useConfirmDialog()
  const [name, setName] = React.useState("")
  const [destination, setDestination] = React.useState(current ?? "")
  const [page, setPage] = React.useState<KnowledgeDocumentPage>()
  const [offset, setOffset] = React.useState(0)
  const [revision, setRevision] = React.useState(0)
  const [error, setError] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const { action } = dialog
  const source = dialog.action === "versions" ? dialog.document : null
  const title = {
    trash: t("回收站"),
    versions: t("历史版本"),
    move: t("移动到文件夹"),
    create_folder: t("新建文件夹"),
  }[action]
  const args = [token, base.workspace_id, base.id] as const

  React.useEffect(() => {
    if (!source && action !== "trash") return
    let cancelled = false
    void getKnowledgeDocumentPage(token, base.workspace_id, base.id, {
      limit: 10,
      offset,
      trash: action === "trash",
      versionGroup: source
        ? String(source.meta.version_group ?? source.id)
        : undefined,
      sortBy: source ? "created_at" : "updated_at",
      sortDirection: "desc",
    })
      .then((result) => {
        if (cancelled) return
        if (!result.items.length && offset) setOffset(offset - 10)
        else setPage(result)
      })
      .catch((reason) => {
        if (!cancelled) setError(getErrorMessage(reason, t))
      })
    return () => {
      cancelled = true
    }
  }, [token, base.workspace_id, base.id, action, source, offset, revision, t])

  async function run(operation: () => Promise<void>) {
    setBusy(true)
    setError("")
    try {
      await operation()
    } catch (reason) {
      setError(getErrorMessage(reason, t))
    } finally {
      setBusy(false)
    }
  }

  async function applyFolder() {
    if (dialog.action === "create_folder") {
      const path = [current, name.trim()].filter(Boolean).join("/")
      await organizeDocuments(...args, "create_folder", [], path)
      onChanged([], path)
    } else if (dialog.action === "move") {
      for (let i = 0; i < dialog.ids.length; i += 200) {
        const ids = dialog.ids.slice(i, i + 200)
        await organizeDocuments(...args, "move", ids, destination)
        onChanged(ids)
      }
    }
    onClose()
  }

  async function modify(
    document: KnowledgeDocument,
    operation: "restore" | "rollback" | "purge"
  ) {
    if (operation === "purge") {
      if (
        !(await confirm({
          description: t("永久删除 {name}？此操作不可恢复。", {
            name: document.filename,
          }),
          confirmLabel: t("永久删除"),
          destructive: true,
        }))
      )
        return
      await deleteKnowledgeDocument(...args, document.id, true)
    } else {
      if (
        operation === "rollback" &&
        !(await confirm({
          description: t("将启用此版本并停用当前版本。"),
          confirmLabel: t("恢复版本"),
        }))
      )
        return
      await organizeDocuments(...args, operation, [document.id])
    }
    onChanged([document.id])
    setPage(undefined)
    setRevision((value) => value + 1)
  }

  function paginate(next: number) {
    setOffset(next)
    setPage(undefined)
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-h-[85svh] overflow-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="break-all">
            {source?.filename ?? base.name}
          </DialogDescription>
        </DialogHeader>
        {action === "create_folder" || action === "move" ? (
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              void run(applyFolder)
            }}
          >
            {action === "create_folder" ? (
              <Input
                autoFocus
                maxLength={120}
                disabled={busy}
                aria-label={title}
                placeholder={t("文件夹名称")}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            ) : (
              <FilterDropdown
                ariaLabel={title}
                disabled={busy}
                value={destination}
                options={[
                  { value: "", label: t("根目录") },
                  ...folders.map((path) => ({ value: path, label: path })),
                ]}
                onChange={setDestination}
              />
            )}
            <Button
              disabled={busy || (action === "create_folder" && !name.trim())}
            >
              {title}
            </Button>
          </form>
        ) : (
          <div aria-busy={busy || !page} className="grid min-w-0 gap-2">
            {page?.items.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center gap-2 border-b py-2"
              >
                <div className="min-w-0 flex-1 basis-40">
                  <p className="truncate text-sm" title={item.filename}>
                    {item.filename}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {new Date(
                      source ? item.created_at : item.updated_at
                    ).toLocaleString(language)}
                    {source && item.is_active ? " · " + t("已启用") : ""}
                  </p>
                  {item.meta.folder ? (
                    <p className="truncate text-xs">
                      {String(item.meta.folder)}
                    </p>
                  ) : null}
                </div>
                {source ? (
                  <>
                    <Button
                      disabled={busy}
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        void run(() =>
                          downloadKnowledgeDocument(
                            ...args,
                            item.id,
                            item.filename
                          )
                        )
                      }
                    >
                      {t("下载原文")}
                    </Button>
                    {!item.is_active && item.status === "indexed" ? (
                      <Button
                        disabled={busy}
                        size="sm"
                        variant="outline"
                        onClick={() => void run(() => modify(item, "rollback"))}
                      >
                        {t("恢复版本")}
                      </Button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <Button
                      disabled={busy}
                      variant="outline"
                      size="sm"
                      onClick={() => void run(() => modify(item, "restore"))}
                    >
                      {t("恢复")}
                    </Button>
                    <Button
                      disabled={busy}
                      className="text-destructive"
                      variant="ghost"
                      size="sm"
                      onClick={() => void run(() => modify(item, "purge"))}
                    >
                      {t("永久删除")}
                    </Button>
                  </>
                )}
              </div>
            ))}
            {page && !page.total ? (
              <p className="text-sm text-muted-foreground">{t("暂无文档")}</p>
            ) : null}
            {page && page.total > 10 ? (
              <div className="flex justify-end gap-2">
                <Button
                  disabled={busy || !offset}
                  variant="outline"
                  onClick={() => paginate(offset - 10)}
                >
                  {t("上一页")}
                </Button>
                <Button
                  disabled={busy || offset + 10 >= page.total}
                  variant="outline"
                  onClick={() => paginate(offset + 10)}
                >
                  {t("下一页")}
                </Button>
              </div>
            ) : null}
          </div>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {confirmation}
      </DialogContent>
    </Dialog>
  )
}
