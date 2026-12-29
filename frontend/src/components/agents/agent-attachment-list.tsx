import { XIcon } from "lucide-react"
import { FileIcon } from "@/components/ui/file-icon"
import {
  agentUploadPath,
  isAgentUploadFile,
  isPastedTextFile,
  isPastedTextUpload,
  isTextOnlyUpload,
} from "@/lib/agent-upload"
import type { TFunction } from "@/i18n"
import { PastedTextCard } from "./pasted-text-card"

export type RunAttachment = {
  filename: string
  content_type: string
  size_bytes: number
  category: "document" | "image"
  localFile?: File
}

export function runAttachmentFromFile(file: File): RunAttachment {
  return {
    filename: agentUploadPath(file),
    content_type: file.type || "application/octet-stream",
    size_bytes: file.size,
    category: file.type.startsWith("image/") ? "image" : "document",
    ...(isPastedTextUpload(file) && { localFile: file }),
  }
}

export function transferredFiles(dataTransfer: DataTransfer) {
  const files = Array.from(dataTransfer.files ?? [])
  if (files.length) return files
  return Array.from(dataTransfer.items ?? [])
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
}

export function appendAttachmentFiles(current: File[], added: ArrayLike<File>) {
  return [...current, ...Array.from(added).filter(isAgentUploadFile)]
}

export function RunAttachmentCards({
  attachments,
  runId,
  agentId,
  workspaceId,
  t,
}: {
  attachments: unknown
  runId?: string
  agentId?: string
  workspaceId?: string
  t: TFunction
}) {
  if (!Array.isArray(attachments)) return null
  const files = attachments.flatMap((attachment, index) => {
    if (!attachment || typeof attachment !== "object") return []
    const value = attachment as Record<string, unknown>
    const filename = value.filename ?? value.name
    if (typeof filename !== "string" || !filename) return []
    if (
      runId &&
      agentId &&
      value.category === "document" &&
      typeof value.content_type === "string" &&
      isPastedTextFile(filename, value.content_type, Number(value.size_bytes))
    ) {
      return [
        <PastedTextCard
          key={`${runId}-${index}-${filename}`}
          source={
            value.localFile instanceof File
              ? value.localFile
              : { runId, agentId, workspaceId }
          }
          index={index}
          t={t}
        />,
      ]
    }
    return [
      <li
        key={`${filename}-${index}`}
        title={filename}
        className="flex max-w-[min(22rem,78vw)] min-w-0 items-center gap-2.5 rounded-2xl rounded-br-md border border-border/70 bg-muted/45 py-2.5 pr-4 pl-2.5 text-left shadow-xs"
      >
        <FileIcon
          filename={filename}
          contentType={
            value.category === "image"
              ? "image/*"
              : typeof value.content_type === "string"
                ? value.content_type
                : undefined
          }
          className="size-9"
        />
        <span className="min-w-0 pr-1">
          <span className="block truncate text-sm leading-5 font-medium text-foreground">
            {filename}
          </span>
          <span className="mt-px block text-[11px] leading-4 text-muted-foreground">
            {t(
              isTextOnlyUpload(filename, Number(value.size_bytes))
                ? "仅文本摘录（原文件超过 5 MiB）"
                : value.category === "image"
                  ? "图片"
                  : "文档"
            )}
          </span>
        </span>
      </li>,
    ]
  })
  return files.length ? (
    <ul className="grid w-fit max-w-full gap-1.5">{files}</ul>
  ) : null
}

/**
 * Renders attached files with localized remove controls.
 *
 * @param files - The files to display
 * @param onRemove - Called with the index of the file selected for removal
 * @returns The attachment list, or `null` when `files` is empty
 */
export function AgentAttachmentList({
  files,
  onRemove,
  t,
}: {
  files: File[]
  onRemove: (index: number) => void
  t: TFunction
}) {
  if (!files.length) return null

  return (
    <ul className="flex max-h-24 flex-wrap items-start gap-1.5 overflow-y-auto px-3 pr-24 pb-1 has-[[aria-expanded=true]]:max-h-[min(40dvh,18rem)]">
      {files.map((file, index) =>
        isPastedTextUpload(file) ? (
          <PastedTextCard
            key={file.name}
            source={file}
            index={index}
            onRemove={() => onRemove(index)}
            t={t}
          />
        ) : (
          <li
            key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
            title={
              isTextOnlyUpload(agentUploadPath(file), file.size)
                ? `${agentUploadPath(file)} · ${t("仅文本摘录（原文件超过 5 MiB）")}`
                : agentUploadPath(file)
            }
            className="flex max-w-48 items-center gap-1 rounded-md bg-muted py-0.5 pr-0.5 pl-2 text-xs text-muted-foreground"
          >
            <FileIcon
              filename={file.name}
              contentType={file.type}
              className="size-4"
            />
            <span className="truncate">
              {agentUploadPath(file)}
              {isTextOnlyUpload(agentUploadPath(file), file.size)
                ? ` · ${t("仅文本摘录（原文件超过 5 MiB）")}`
                : ""}
            </span>
            <button
              type="button"
              className="flex size-8 max-sm:size-10 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:size-6"
              aria-label={t("移除 {value}", { value: agentUploadPath(file) })}
              title={t("移除 {value}", { value: agentUploadPath(file) })}
              onClick={() => onRemove(index)}
            >
              <XIcon className="size-3" />
            </button>
          </li>
        )
      )}
    </ul>
  )
}
