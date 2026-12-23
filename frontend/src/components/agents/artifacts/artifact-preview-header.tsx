"use client"

import * as React from "react"
import Image from "next/image"
import {
  CheckIcon,
  ChevronDownIcon,
  CodeXmlIcon,
  DownloadIcon,
  EyeIcon,
  Maximize2Icon,
  Minimize2Icon,
  XIcon,
} from "lucide-react"

import { ArtifactDownloadLink } from "@/components/knowledge/markdown-content"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/ui/copy-button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { IconButton } from "@/components/ui/icon-button"
import { useLanguage } from "@/contexts/language-provider"
import type { PreviewArtifact, PreviewFormat } from "@/lib/agent-artifacts"
import { cn } from "@/lib/utils"
import { AgentArtifactPreviewContext } from "./agent-artifact-preview-context"

const ARTIFACT_ICONS = {
  docx: "/artifact-icons/word.svg",
  xlsx: "/artifact-icons/excel.svg",
  pptx: "/artifact-icons/powerpoint.svg",
  pdf: "/skill-icons/pdf.png",
  html: "/artifact-icons/html.svg",
} satisfies Record<PreviewFormat, string>

export function ArtifactIcon({
  format,
  className,
}: {
  format: PreviewFormat
  className?: string
}) {
  return (
    <Image
      src={ARTIFACT_ICONS[format]}
      alt=""
      aria-hidden="true"
      width={32}
      height={32}
      unoptimized
      className={cn("size-5 shrink-0 object-contain", className)}
    />
  )
}

export function DownloadFile({ artifact }: { artifact: PreviewArtifact }) {
  const { t } = useLanguage()
  return (
    <ArtifactDownloadLink
      href={artifact.downloadUrl}
      filename={artifact.filename}
      className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground no-underline hover:bg-muted hover:text-foreground focus-visible:outline-ring dark:text-muted-foreground dark:hover:text-foreground"
    >
      <DownloadIcon className="size-4" />
      <span className="sr-only">{t("下载原文")}</span>
    </ArtifactDownloadLink>
  )
}

function HtmlViewControls({
  source,
  showSource,
  onChange,
}: {
  source: string
  showSource: boolean
  onChange: (source: boolean) => void
}) {
  const { t } = useLanguage()
  return (
    <div className="flex items-center gap-1 @max-sm:order-last @max-sm:w-full @max-sm:justify-between @max-sm:px-1 @max-sm:pb-1">
      <div className="flex shrink-0 rounded-lg bg-muted p-0.5">
        {(
          [
            [false, "预览", EyeIcon],
            [true, "源码", CodeXmlIcon],
          ] as const
        ).map(([isSource, label, Icon]) => (
          <Button
            key={label}
            type="button"
            size="xs"
            variant="ghost"
            title={t(label)}
            aria-label={t(label)}
            aria-pressed={showSource === isSource}
            className="h-7 min-w-8 px-1.5 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs @md:px-2.5"
            onClick={() => onChange(isSource)}
          >
            <Icon className="size-3.5" />
            <span className="@sm:@max-lg:hidden">{t(label)}</span>
          </Button>
        ))}
      </div>
      {showSource && <CopyButton value={source} label={t("复制源码")} t={t} />}
    </div>
  )
}

export function ArtifactPreviewHeader({
  className,
  source,
  showSource,
  onSourceChange,
}: {
  className?: string
  source?: string
  showSource: boolean
  onSourceChange: (source: boolean) => void
}) {
  const { t } = useLanguage()
  const preview = React.useContext(AgentArtifactPreviewContext)
  const heading = React.useRef<HTMLHeadingElement>(null)
  React.useEffect(() => {
    heading.current?.focus({ preventScroll: true })
  }, [])
  if (!preview?.selection) return null
  const { artifact, files, expanded } = preview.selection
  const title = (
    <>
      <ArtifactIcon format={artifact.format} className="size-6" />
      <span className="truncate">{artifact.filename}</span>
    </>
  )
  return (
    <header
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-1 border-b bg-background px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-muted-foreground @md:px-3",
        className
      )}
    >
      <h2
        ref={heading}
        tabIndex={-1}
        className="min-w-0 flex-1 text-sm font-medium text-foreground outline-none"
      >
        {files.length > 1 ? (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger
              aria-label={t("切换预览文件")}
              aria-description={artifact.relativePath ?? artifact.filename}
              title={artifact.relativePath ?? artifact.filename}
              className="flex h-9 max-w-full items-center gap-1.5 rounded-lg px-1 hover:bg-muted focus-visible:outline-ring data-[state=open]:bg-muted"
            >
              {title}
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              {files.map((file) => {
                const active = file.downloadUrl === artifact.downloadUrl
                return (
                  <DropdownMenuItem
                    key={file.downloadUrl}
                    aria-current={active}
                    onSelect={() => preview.selectFile(file)}
                  >
                    <ArtifactIcon format={file.format} />
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {file.relativePath ?? file.filename}
                    </span>
                    {active && <CheckIcon className="size-4" />}
                  </DropdownMenuItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span
            className="flex items-center gap-1.5 px-1"
            title={artifact.relativePath ?? artifact.filename}
          >
            {title}
          </span>
        )}
      </h2>
      {source !== undefined && (
        <HtmlViewControls
          source={source}
          showSource={showSource}
          onChange={onSourceChange}
        />
      )}
      <DownloadFile artifact={artifact} />
      <IconButton
        label={t(expanded ? "恢复分栏" : "展开预览")}
        className="hidden size-8 md:inline-flex"
        onClick={preview.toggleExpanded}
      >
        {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
      </IconButton>
      <IconButton label={t("关闭")} className="size-9" onClick={preview.close}>
        <XIcon />
      </IconButton>
    </header>
  )
}
