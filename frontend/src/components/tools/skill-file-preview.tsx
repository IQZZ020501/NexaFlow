"use client"

import * as React from "react"
import { FileIcon, ReplaceIcon, Trash2Icon } from "lucide-react"
import { FilePreviewFrame } from "@/components/agents/artifacts/file-preview-frame"
import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import { formatBytes } from "@/components/knowledge/status-labels"
import {
  artifactPreviewFormat,
  isTextPreview,
  type PreviewFormat,
} from "@/lib/agent-artifacts"
import { fileBytes } from "./skill-files"

export function SkillTextPreview({
  source,
  title,
  format,
}: {
  source: string
  title: string
  format: PreviewFormat
}) {
  const [failed, setFailed] = React.useState(false)
  const bytes = React.useMemo(
    () => new TextEncoder().encode(source).buffer,
    [source]
  )
  if (failed || format === "html" || format === "txt") {
    return (
      <pre
        tabIndex={0}
        aria-label={title}
        className="min-h-0 flex-1 overflow-auto p-3 font-mono text-sm break-words whitespace-pre-wrap"
      >
        {source}
      </pre>
    )
  }
  return (
    <FilePreviewFrame
      bytes={bytes}
      format={format}
      title={title}
      onError={() => setFailed(true)}
    />
  )
}

function readText(encoded: string) {
  const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

export function SkillFilePreview({
  path,
  encoded,
  readOnly,
  busy,
  onDelete,
  onReplace,
}: {
  path: string
  encoded: string
  readOnly: boolean
  busy: boolean
  onDelete: () => void
  onReplace: () => void
}) {
  const { t } = useLanguage()
  const [showSource, setShowSource] = React.useState(false)
  const { extension, format, source } = React.useMemo(() => {
    const filename = path.split("/").at(-1)!
    const extension = filename.includes(".") ? filename.split(".").at(-1)! : ""
    const format = artifactPreviewFormat(extension)
    return {
      extension,
      format,
      source: format && isTextPreview(format) ? readText(encoded) : null,
    }
  }, [encoded, path])
  return (
    <div className="flex min-h-64 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium break-all">{path}</h3>
          <p className="text-xs text-muted-foreground">
            {extension && <>{extension.toUpperCase()} · </>}
            {formatBytes(fileBytes(encoded))}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {source !== null && format !== "txt" && format !== "html" && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setShowSource(!showSource)}
            >
              {t(showSource ? "预览" : "源码")}
            </Button>
          )}
          {!readOnly && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={onReplace}
              >
                <ReplaceIcon />
                {t("替换文件")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive"
                disabled={busy}
                onClick={onDelete}
              >
                <Trash2Icon />
                {t("删除文件")}
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="flex min-h-48 flex-1 flex-col overflow-hidden rounded-lg border">
        {source === null || !format ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-sm text-muted-foreground">
            <FileIcon className="size-6" />
            {t("此文件无法作为文本预览。")}
          </div>
        ) : (
          <SkillTextPreview
            title={t("预览文件：{filename}", { filename: path })}
            format={showSource ? "txt" : format}
            source={source}
          />
        )}
      </div>
    </div>
  )
}
