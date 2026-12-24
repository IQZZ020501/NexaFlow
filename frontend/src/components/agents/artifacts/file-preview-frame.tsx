"use client"

import * as React from "react"
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  MinusIcon,
  PlusIcon,
  SheetIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { IconButton } from "@/components/ui/icon-button"
import { useLanguage } from "@/contexts/language-provider"
import {
  filePreviewDocument,
  type PreviewMetadata,
  type PreviewPosition,
  type ViewerFormat,
} from "./preview-protocol"

export function FilePreviewFrame({
  bytes,
  format,
  title,
  onError,
}: {
  bytes: ArrayBuffer
  format: ViewerFormat
  title: string
  onError: () => void
}) {
  const { t } = useLanguage()
  const frame = React.useRef<HTMLIFrameElement>(null)
  const [channel] = React.useState(() =>
    Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) =>
      value.toString(16)
    ).join("-")
  )
  const [metadata, setMetadata] = React.useState<PreviewMetadata | null>(null)
  const [position, setPosition] = React.useState<PreviewPosition>({
    page: 1,
    sheet: 0,
    zoom: 1,
  })
  const document = React.useMemo(
    () => filePreviewDocument(window.location.origin, channel),
    [channel]
  )
  const emptyLabel = t("工作表为空")
  const emptyLabelRef = React.useRef(emptyLabel)
  const onErrorRef = React.useRef(onError)

  React.useLayoutEffect(() => {
    emptyLabelRef.current = emptyLabel
    onErrorRef.current = onError
  }, [emptyLabel, onError])

  React.useEffect(() => {
    let sent = false
    const timeout = window.setTimeout(() => onErrorRef.current(), 30_000)
    function receive(event: MessageEvent) {
      if (
        event.source !== frame.current?.contentWindow ||
        event.origin !== "null" ||
        event.data?.channel !== channel
      )
        return
      if (event.data.type === "ready" && !sent) {
        sent = true
        const copy = bytes.slice(0)
        frame.current?.contentWindow?.postMessage(
          {
            type: "open",
            channel,
            format,
            bytes: copy,
            emptyLabel: emptyLabelRef.current,
          },
          "*",
          [copy]
        )
      } else if (sent && event.data.type === "rendered") {
        const next = event.data.metadata as PreviewMetadata | undefined
        if (
          !next ||
          !Number.isSafeInteger(next.pageCount) ||
          next.pageCount < 0 ||
          (next.fileCount !== undefined &&
            (format !== "zip" ||
              !Number.isSafeInteger(next.fileCount) ||
              next.fileCount < 0 ||
              next.fileCount > 2500)) ||
          !Array.isArray(next.sheets) ||
          next.sheets.length > 2500 ||
          !next.sheets.every(
            (name) => typeof name === "string" && name.length <= 255
          ) ||
          typeof next.truncated !== "boolean"
        )
          return
        window.clearTimeout(timeout)
        setMetadata(next)
      } else if (sent && event.data.type === "failed") {
        window.clearTimeout(timeout)
        onErrorRef.current()
      }
    }
    window.addEventListener("message", receive)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener("message", receive)
    }
  }, [bytes, channel, format])

  React.useEffect(() => {
    frame.current?.contentWindow?.postMessage(
      { type: "position", channel, position },
      "*"
    )
  }, [channel, position])

  return (
    <>
      <div className="relative min-h-0 flex-1">
        {!metadata ? (
          <div
            role="status"
            className="absolute inset-0 z-10 flex items-center justify-center gap-2 bg-background text-sm text-muted-foreground"
          >
            <LoaderCircleIcon className="size-4 animate-spin motion-reduce:animate-none" />
            {t("正在加载文件预览")}
          </div>
        ) : null}
        <iframe
          ref={frame}
          title={title}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={document}
          className="block h-full w-full border-0 bg-muted/40"
        />
      </div>
      {metadata && (
        <PreviewControls
          metadata={metadata}
          position={position}
          onChange={setPosition}
        />
      )}
    </>
  )
}

function PreviewControls({
  metadata,
  position,
  onChange,
}: {
  metadata: PreviewMetadata
  position: PreviewPosition
  onChange: (position: PreviewPosition) => void
}) {
  const { t } = useLanguage()
  const { sheets, pageCount, truncated } = metadata
  const { zoom, page, sheet } = position
  return (
    <div className="shrink-0 border-t bg-background px-2 py-1.5 text-muted-foreground @md:px-3">
      {truncated && (
        <p role="status" className="px-1 pb-1.5 text-xs">
          {t("预览仅显示前 501 行、50 列，完整内容请下载文件。")}
        </p>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-1">
        {metadata.fileCount !== undefined && (
          <span className="mr-auto px-1 text-xs tabular-nums">
            {t("文件数量：{count}", { count: metadata.fileCount })}
          </span>
        )}
        {sheets.length > 0 && (
          <label className="relative mr-auto flex min-w-0 flex-1 items-center">
            <SheetIcon
              aria-hidden="true"
              className="pointer-events-none absolute left-2 size-3.5 text-emerald-600 dark:text-emerald-400"
            />
            <select
              aria-label={t("选择工作表")}
              value={sheet}
              onChange={(event) =>
                onChange({ ...position, sheet: Number(event.target.value) })
              }
              className="h-8 max-w-full min-w-0 cursor-pointer appearance-none truncate rounded-md bg-muted pr-7 pl-7 text-xs font-medium text-foreground focus-visible:outline-ring"
            >
              {sheets.map((name, index) => (
                <option key={index} value={index}>
                  {name}
                </option>
              ))}
            </select>
            <ChevronDownIcon
              aria-hidden="true"
              className="pointer-events-none -ml-5 size-3.5 shrink-0"
            />
          </label>
        )}
        {pageCount > 0 && (
          <div className="mr-auto flex items-center">
            <IconButton
              label={t("上一页")}
              className="size-8"
              disabled={page <= 1}
              onClick={() => onChange({ ...position, page: page - 1 })}
            >
              <ChevronLeftIcon />
            </IconButton>
            <span
              className="min-w-14 text-center text-xs text-foreground tabular-nums"
              aria-live="polite"
            >
              {page} / {pageCount}
            </span>
            <IconButton
              label={t("下一页")}
              className="size-8"
              disabled={page >= pageCount}
              onClick={() => onChange({ ...position, page: page + 1 })}
            >
              <ChevronRightIcon />
            </IconButton>
          </div>
        )}
        <div className="flex items-center">
          <IconButton
            label={t("缩小")}
            className="size-8"
            disabled={zoom <= 0.5}
            onClick={() => onChange({ ...position, zoom: zoom - 0.25 })}
          >
            <MinusIcon />
          </IconButton>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            title={t("重置缩放")}
            aria-label={t("重置缩放")}
            className="h-8 w-12 text-foreground tabular-nums"
            onClick={() => onChange({ ...position, zoom: 1 })}
          >
            {Math.round(zoom * 100)}%
          </Button>
          <IconButton
            label={t("放大")}
            className="size-8"
            disabled={zoom >= 2}
            onClick={() => onChange({ ...position, zoom: zoom + 0.25 })}
          >
            <PlusIcon />
          </IconButton>
        </div>
      </div>
    </div>
  )
}
