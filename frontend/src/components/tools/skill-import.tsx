"use client"

import * as React from "react"
import { FolderOpenIcon, LoaderCircleIcon, UploadIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { useLanguage } from "@/contexts/language-provider"
import { cn } from "@/lib/utils"

export function SkillImport({
  busy,
  onChoose,
  onFiles,
  onCancel,
  replacing,
  error,
}: {
  busy: boolean
  onChoose: () => void
  onFiles: (source: File[] | DataTransfer) => void
  onCancel: () => void
  replacing: boolean
  error: string | null
}) {
  const { t } = useLanguage()
  const folder = React.useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = React.useState(false)
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("导入技能")}</DialogTitle>
        <DialogDescription>
          {t(
            "支持 SKILL.md、ZIP 或包含 SKILL.md 的文件夹。最多 64 个文件，合计不超过 2 MiB。"
          )}
        </DialogDescription>
      </DialogHeader>
      <div
        className={cn(
          "flex flex-col items-center gap-4 rounded-lg border border-dashed px-3 py-8 text-center text-sm",
          dragging ? "border-primary bg-accent" : "border-input bg-muted/20"
        )}
        onDragOver={(event) => {
          event.preventDefault()
          if (!busy) setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setDragging(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          if (!busy) onFiles(event.dataTransfer)
        }}
      >
        {busy ? (
          <LoaderCircleIcon className="size-6 animate-spin motion-reduce:animate-none" />
        ) : (
          <UploadIcon className="size-6 text-muted-foreground" />
        )}
        <p role="status">{t(busy ? "导入中" : "拖入文件或文件夹")}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button disabled={busy} onClick={onChoose}>
            {t("选择文件")}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => folder.current?.click()}
          >
            <FolderOpenIcon />
            {t("选择文件夹")}
          </Button>
        </div>
        <input
          ref={(input) => {
            folder.current = input
            input?.setAttribute("webkitdirectory", "")
          }}
          hidden
          type="file"
          multiple
          aria-label={t("上传文件夹")}
          disabled={busy}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ""
            if (files.length) onFiles(files)
          }}
        />
      </div>
      {replacing && (
        <p className="text-sm text-muted-foreground">
          {t("导入将替换当前指令和包文件，保存后生效。")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Button
        variant="outline"
        className="justify-self-end"
        disabled={busy}
        onClick={onCancel}
      >
        {t("取消")}
      </Button>
    </>
  )
}
