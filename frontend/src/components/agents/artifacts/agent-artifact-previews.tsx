"use client"

import * as React from "react"
import { EyeIcon, FileX2Icon, LoaderCircleIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalSession } from "@/contexts/session-context"
import {
  previewArtifactsForEvents,
  htmlPreviewDocument,
  MAX_PREVIEW_BYTES,
  PREVIEW_MIME_TYPES,
  type ArtifactEvent,
  type PreviewArtifact,
} from "@/lib/agent-artifacts"
import { ApiError, requestBlob } from "@/lib/api-client"
import {
  ArtifactIcon,
  ArtifactPreviewHeader,
  DownloadFile,
} from "./artifact-preview-header"
import { FilePreviewFrame } from "./file-preview-frame"
import { AgentArtifactPreviewContext } from "./agent-artifact-preview-context"
import { ArtifactPreviewPane } from "./artifact-preview-pane"

type PreviewState =
  | { status: "html"; document: string; source: string }
  | { status: "file"; bytes: ArrayBuffer }
  | { status: "loading" | "failed" | "unavailable" }

function usePreviewContent(artifact: PreviewArtifact) {
  const session = useOptionalSession()
  const sessionToken = session?.isAuthenticated ? session.getToken : undefined
  const [state, setState] = React.useState<PreviewState>({ status: "loading" })
  const [attempt, setAttempt] = React.useState(0)
  const fail = React.useCallback(() => setState({ status: "failed" }), [])
  React.useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      controller.abort()
      setState({ status: "failed" })
    }, 30_000)
    async function load() {
      try {
        const stable = artifact.downloadUrl.endsWith("/content")
        const blob = await requestBlob(
          stable ? artifact.downloadUrl : "/api/v1/artifacts/download",
          {
            method: stable ? "GET" : "POST",
            token: stable ? (sessionToken ?? undefined) : undefined,
            credentials: "omit",
            headers: { "Content-Type": "application/json" },
            body: stable
              ? undefined
              : JSON.stringify({
                  token: artifact.downloadUrl.slice(
                    "/api/v1/artifacts/".length
                  ),
                }),
            signal: controller.signal,
          }
        )
        if (
          !blob.size ||
          blob.size > MAX_PREVIEW_BYTES ||
          blob.type.split(";")[0] !== PREVIEW_MIME_TYPES[artifact.format]
        )
          throw new Error("Invalid preview file")
        if (artifact.format === "html") {
          const source = await blob.text()
          if (!controller.signal.aborted)
            setState({
              status: "html",
              source,
              document: htmlPreviewDocument(source),
            })
        } else {
          const bytes = await blob.arrayBuffer()
          if (!controller.signal.aborted) setState({ status: "file", bytes })
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setState({
            status:
              error instanceof ApiError && [404, 410].includes(error.status)
                ? "unavailable"
                : "failed",
          })
      } finally {
        window.clearTimeout(timeout)
      }
    }
    void load()
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [artifact.downloadUrl, artifact.format, attempt, sessionToken])

  function retry() {
    setState({ status: "loading" })
    setAttempt((value) => value + 1)
  }
  return { state, fail, retry }
}

function ArtifactPreviewBody({
  artifact,
  headerClassName,
}: {
  artifact: PreviewArtifact
  headerClassName?: string
}) {
  const { t } = useLanguage()
  const { state, fail, retry } = usePreviewContent(artifact)
  const [showSource, setShowSource] = React.useState(false)
  const title = t("文件预览：{filename}", { filename: artifact.filename })
  return (
    <>
      <ArtifactPreviewHeader
        className={headerClassName}
        source={state.status === "html" ? state.source : undefined}
        showSource={showSource}
        onSourceChange={setShowSource}
      />
      {state.status === "html" ? (
        <>
          <iframe
            title={title}
            hidden={showSource}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={state.document}
            className="min-h-0 w-full flex-1 border-0 bg-white"
          />
          {showSource && (
            <pre
              aria-label={t("源码")}
              tabIndex={0}
              className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/20 p-4 font-mono text-[13px] leading-6 whitespace-pre outline-offset-[-2px] focus-visible:outline-ring"
            >
              <code>{state.source}</code>
            </pre>
          )}
        </>
      ) : state.status === "file" && artifact.format !== "html" ? (
        <FilePreviewFrame
          bytes={state.bytes}
          format={artifact.format}
          title={title}
          onError={fail}
        />
      ) : (
        <div
          role="status"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-muted/20 p-6 text-center text-sm text-muted-foreground"
        >
          {state.status === "loading" ? (
            <>
              <LoaderCircleIcon className="size-5 animate-spin motion-reduce:animate-none" />
              {t("正在加载文件预览")}
            </>
          ) : (
            <>
              <FileX2Icon className="size-7" />
              <p>
                {state.status === "unavailable"
                  ? t("文件已过期或不可用，请重新生成。")
                  : t("文件预览失败，可重试或下载原文件查看。")}
              </p>
              {state.status === "failed" ? (
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={retry}
                >
                  {t("重试")}
                </Button>
              ) : null}
            </>
          )}
        </div>
      )}
    </>
  )
}

export function AgentArtifactPreviews({
  events,
  captions,
}: {
  events: readonly ArtifactEvent[]
  captions?: ReadonlyMap<string, string>
}) {
  const { t } = useLanguage()
  const preview = React.useContext(AgentArtifactPreviewContext)
  const ownerId = React.useId()
  const artifacts = React.useMemo(
    () => previewArtifactsForEvents(events),
    [events]
  )
  const updateSource = preview?.updateSource
  React.useEffect(() => {
    updateSource?.(ownerId, artifacts)
  }, [artifacts, ownerId, updateSource])
  React.useEffect(() => () => updateSource?.(ownerId), [ownerId, updateSource])
  if (!artifacts.length) return null
  if (!preview)
    throw new Error("Artifact previews require a conversation provider")
  return (
    <div className="mt-3 grid min-w-0 gap-2">
      {artifacts.map((artifact) => {
        return (
          <div
            key={artifact.downloadUrl}
            className="flex min-w-0 items-center gap-1 rounded-lg border bg-background p-1"
          >
            <button
              type="button"
              aria-label={t("预览文件：{filename}", {
                filename: artifact.relativePath ?? artifact.filename,
              })}
              aria-expanded={
                preview.selection?.ownerId === ownerId &&
                preview.selection.artifact.downloadUrl === artifact.downloadUrl
              }
              aria-controls={preview.selection ? preview.panelId : undefined}
              onClick={(event) => {
                preview.open(artifact, event.currentTarget, ownerId)
              }}
              className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-muted"
            >
              <ArtifactIcon format={artifact.format} className="-m-1 size-8" />
              <span className="min-w-0 flex-1 text-sm font-medium">
                <span className="block truncate">
                  {artifact.relativePath ?? artifact.filename}
                </span>
                {captions?.has(artifact.downloadUrl) && (
                  <span className="block text-xs font-normal [overflow-wrap:anywhere] text-muted-foreground">
                    {captions.get(artifact.downloadUrl)}
                  </span>
                )}
              </span>
              <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                <EyeIcon className="size-3.5" />
                {t("预览")}
              </span>
            </button>
            <DownloadFile artifact={artifact} />
          </div>
        )
      })}
    </div>
  )
}

export function AgentArtifactPreviewPanel({
  headerClassName,
}: {
  headerClassName?: string
}) {
  const { t } = useLanguage()
  const preview = React.useContext(AgentArtifactPreviewContext)
  const selected = preview?.selection?.artifact
  if (!preview?.selection || !selected) return null

  return (
    <ArtifactPreviewPane
      id={preview.panelId}
      label={t("文件预览：{filename}", { filename: selected.filename })}
      expanded={preview.selection.expanded}
      onEscape={
        preview.selection.expanded ? preview.toggleExpanded : preview.close
      }
    >
      <ArtifactPreviewBody
        key={selected.downloadUrl}
        artifact={selected}
        headerClassName={headerClassName}
      />
    </ArtifactPreviewPane>
  )
}
