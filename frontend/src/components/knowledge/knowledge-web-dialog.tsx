"use client"

import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import { syncKnowledgeWebPage, type KnowledgeBase } from "@/lib/api/knowledge"
import type { AccessToken } from "@/lib/api-client"
import { getErrorMessage } from "@/lib/errors"

export function KnowledgeWebDialog({
  token,
  base,
  source,
  onClose,
  onSynced,
}: {
  token: AccessToken
  base: KnowledgeBase
  source: { url: string; folder: string }
  onClose: () => void
  onSynced: (changed: boolean) => void
}) {
  const { t } = useLanguage()
  const [url, setUrl] = React.useState(source.url)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState("")

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || !url.trim()) return
    setBusy(true)
    setError("")
    try {
      const result = await syncKnowledgeWebPage(
        token,
        base,
        url.trim(),
        source.folder
      )
      onSynced(result.changed)
    } catch (reason) {
      setError(getErrorMessage(reason, t))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("同步网页")}</DialogTitle>
          <DialogDescription>
            {t(
              "手动同步单个公开 HTTPS 网页。内容有变化时创建新版本，索引成功后切换。"
            )}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-4">
          <label className="grid gap-2 text-sm font-medium">
            {t("网页地址")}
            <Input
              type="url"
              required
              maxLength={2048}
              value={url}
              disabled={busy}
              readOnly={Boolean(source.url)}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            {t(
              "仅支持 UTF-8 网页或文本，最大 2 MB。请使用不带参数的最终地址。"
            )}
          </p>
          <p className="text-sm break-words">
            {[base.name, source.folder].filter(Boolean).join(" / ")}
          </p>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={onClose}
            >
              {t("取消")}
            </Button>
            <Button disabled={busy || !url.trim()}>
              {busy ? t("同步中") : t("开始同步")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
