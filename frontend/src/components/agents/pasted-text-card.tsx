"use client"

import * as React from "react"
import { ChevronDownIcon, XIcon } from "lucide-react"
import { FileIcon } from "@/components/ui/file-icon"
import { useSession } from "@/contexts/session-context"
import type { TFunction } from "@/i18n"
import { getAgentAttachmentText } from "@/lib/api/agents"
import { getPublicAgentAttachmentText } from "@/lib/api/public-agents"
import { cn } from "@/lib/utils"

type SentAttachment = {
  workspaceId?: string
  agentId: string
  runId: string
}

export function PastedTextCard({
  source,
  index,
  onRemove,
  t,
}: {
  source: File | SentAttachment
  index: number
  onRemove?: () => void
  t: TFunction
}) {
  const { getToken } = useSession()
  const [expanded, setExpanded] = React.useState(false)
  const [text, setText] = React.useState<string>()
  const [failed, setFailed] = React.useState(false)
  const request = React.useRef<AbortController | null>(null)
  const id = React.useId()
  const name = t("粘贴的文本 {number}.txt", { number: index + 1 })

  React.useEffect(() => () => request.current?.abort(), [])

  async function load() {
    setFailed(false)
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    try {
      if (source instanceof File) {
        const content = await source.text()
        if (!signal.aborted) setText(content)
        return
      }
      const { workspaceId, agentId, runId } = source
      const result = workspaceId
        ? await getAgentAttachmentText(
            getToken,
            workspaceId,
            agentId,
            runId,
            index,
            signal
          )
        : await getPublicAgentAttachmentText(
            agentId,
            getToken,
            runId,
            index,
            signal
          )
      if (!signal.aborted) setText(result.text)
    } catch {
      if (!signal.aborted) setFailed(true)
    }
  }

  return (
    <li
      className={cn(
        "max-w-full min-w-0 rounded-lg bg-muted text-left text-sm",
        onRemove
          ? "p-1 text-xs"
          : "rounded-2xl rounded-br-md border border-border/70 bg-muted/45 p-2 shadow-xs",
        expanded && (onRemove ? "w-full" : "w-[min(36rem,70vw)]")
      )}
    >
      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => {
            if (expanded) request.current?.abort()
            else if (text === undefined) void load()
            setExpanded(!expanded)
          }}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 text-left hover:bg-background/60 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <FileIcon
            filename={name}
            contentType="text/plain"
            className={onRemove ? "size-5" : "size-8"}
          />
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {name}
          </span>
          <span className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
            {t(expanded ? "收起" : "显示更多")}
            <ChevronDownIcon
              className={cn("size-3.5", expanded && "rotate-180")}
            />
          </span>
        </button>
        {onRemove && (
          <button
            type="button"
            aria-label={t("移除 {value}", { value: name })}
            title={t("移除 {value}", { value: name })}
            className="flex size-10 shrink-0 items-center justify-center rounded-md hover:bg-background focus-visible:ring-2 focus-visible:ring-ring sm:size-6"
            onClick={onRemove}
          >
            <XIcon className="size-3.5" />
          </button>
        )}
      </div>
      <div id={id} hidden={!expanded}>
        {expanded &&
          (failed ? (
            <div
              role="alert"
              className="flex items-center gap-2 px-2 py-1 text-xs"
            >
              {t("无法读取该文件。")}
              <button type="button" className="underline" onClick={load}>
                {t("重试")}
              </button>
            </div>
          ) : text === undefined ? (
            <div role="status" className="px-2 py-1 text-xs">
              {t("加载中")}
            </div>
          ) : (
            <pre
              tabIndex={0}
              aria-label={name}
              className={cn(
                "mt-1 overflow-auto overscroll-contain rounded-md bg-background p-3 font-sans text-sm leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap text-foreground",
                onRemove
                  ? "max-h-[min(30dvh,14rem)]"
                  : "max-h-[min(50dvh,30rem)]"
              )}
            >
              {text}
            </pre>
          ))}
      </div>
    </li>
  )
}
