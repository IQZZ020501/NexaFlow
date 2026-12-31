"use client"

import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"
import type { Components, ExtraProps } from "react-markdown"

import { AgentArtifactPreviews } from "@/components/agents/artifacts/agent-artifact-previews"
import { AgentArtifactPreviewContext } from "@/components/agents/artifacts/agent-artifact-preview-context"
import { AgentContextCard } from "@/components/agents/agent-context-card"
import {
  MarkdownContent,
  MarkdownImage,
  MarkdownLink,
} from "@/components/knowledge/markdown-content"
import { FileIcon } from "@/components/ui/file-icon"
import type { TFunction } from "@/i18n"
import {
  deliverySections,
  inlineImagePreviews,
  separateArtifactDownloads,
  type ArtifactEvent,
} from "@/lib/agent-artifacts"
import type { AgentRunSource } from "@/lib/api/agents"
import { cn } from "@/lib/utils"

const SOURCE_HREF_PATTERN = /(?:^|#)nex(?:aflow|faow)-source-([^\s)>'"]+)$/i
const SOURCE_HREF_MARKER_PATTERN = /(?:^|#)nex(?:aflow|faow)-source-/i
const SOURCE_LINK_PATTERN =
  /[ \t]*\[[^\]\r\n]*\]\s*\(\s*(?:<\s*)?(?:[^\s<>()#"']*)?#nex(?:aflow|faow)-source-([^\s)>'"]+)\s*(?:>|(?:["'][^)]*["']))?\s*\)/gi
const INCOMPLETE_SOURCE_LINK_PATTERN =
  /[ \t]*\[(?:source|来源)\]\s*\(\s*(?:<\s*)?(?:[^)\r\n]*#nex(?:aflow|faow)-source-[^)\r\n]*)?(?=$|\r?\n)/gi
const BARE_SOURCE_LABEL_PATTERN = /[ \t]*\[(?:source|来源)\](?!\s*\()/gi
const SOURCE_LINK_BEFORE_SENTENCE_PUNCTUATION_PATTERN = new RegExp(
  `(${SOURCE_LINK_PATTERN.source})([。！？.!?]+)`,
  "gi"
)

function normalizeSourceRef(value: string) {
  let decoded = value.trim()
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // Keep the original token when a legacy answer contains malformed escapes.
  }
  return decoded.toLowerCase()
}

function sourceRefFromHref(href?: string) {
  const value = href?.trim()
  const rawSourceRef = value?.match(SOURCE_HREF_PATTERN)?.[1]
  return rawSourceRef ? normalizeSourceRef(rawSourceRef) : null
}

function isSourceHref(href?: string) {
  return SOURCE_HREF_MARKER_PATTERN.test(href?.trim() ?? "")
}

export function stripAgentSourceLinks(content: string) {
  return content.replace(SOURCE_LINK_PATTERN, "")
}

function hideIncompleteAgentSourceLinks(content: string) {
  return content
    .replace(INCOMPLETE_SOURCE_LINK_PATTERN, "")
    .replace(BARE_SOURCE_LABEL_PATTERN, "")
}

function normalizeAgentSourceLinks(
  content: string,
  sourceByRef: Map<string, AgentRunSource>
) {
  return content.replace(SOURCE_LINK_PATTERN, (_link, rawSourceRef: string) => {
    const sourceRef = normalizeSourceRef(rawSourceRef)
    if (!sourceByRef.has(sourceRef)) return _link
    return `[source](#nexaflow-source-${sourceRef})`
  })
}

function normalizeAgentSourcePlacement(content: string) {
  return content.replace(
    SOURCE_LINK_BEFORE_SENTENCE_PUNCTUATION_PATTERN,
    (_match, link: string, _sourceRef: string, punctuation: string) =>
      `${punctuation} ${link.trim()}`
  )
}

function deduplicateAgentSourceLinks(
  content: string,
  sourceByRef: Map<string, AgentRunSource>
) {
  const seen = new Set<string>()
  return content.replace(SOURCE_LINK_PATTERN, (link, sourceRef: string) => {
    const normalizedSourceRef = normalizeSourceRef(sourceRef)
    if (
      !sourceByRef.has(normalizedSourceRef) ||
      !seen.has(normalizedSourceRef)
    ) {
      seen.add(normalizedSourceRef)
      return link
    }
    return ""
  })
}

function sourceLocation(source: AgentRunSource, t: TFunction) {
  return (
    source.parent_title ||
    source.section_path.at(-1) ||
    (source.chunk_index === null
      ? ""
      : t("片段 {value}", { value: source.chunk_index + 1 }))
  )
}

function sourceLabel(source: AgentRunSource, t: TFunction) {
  const document = source.document || t("未知文档")
  const location = sourceLocation(source, t)
  return location ? `${document} · ${location}` : document
}

function AgentSourceReference({
  source,
  t,
}: {
  source: AgentRunSource
  t: TFunction
}) {
  const label = sourceLabel(source, t)
  const displayLabel = source.document || t("未知文档")
  return (
    <PopoverPrimitive.Root>
      <PopoverPrimitive.Trigger asChild>
        <button
          type="button"
          className="agent-beautiful bui-source-chip bui-source-chip-inline"
          aria-label={`${t("来源")}：${label}`}
          title={label}
        >
          <span className="bui-source-icon" aria-hidden="true">
            <FileIcon filename={displayLabel} className="size-3.5" />
          </span>
          <span className="truncate">{displayLabel}</span>
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={16}
          className="agent-beautiful bui-source-popover"
        >
          <AgentContextCard
            title={
              source.parent_title ||
              sourceLocation(source, t) ||
              source.document ||
              t("未知文档")
            }
            content={source.content}
            document={source.document || t("未知文档")}
            meta={[source.knowledge_base, sourceLocation(source, t)]
              .filter(Boolean)
              .join(" · ")}
            t={t}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

const AgentAnswerLinkContext = React.createContext<{
  sourceByRef: Map<string, AgentRunSource>
  images: ReturnType<typeof inlineImagePreviews>
  t: TFunction
  customAnchor: Components["a"]
} | null>(null)

function AgentAnswerImage(
  props: React.ComponentPropsWithoutRef<"img"> & ExtraProps
) {
  const context = React.useContext(AgentAnswerLinkContext)
  const preview = React.useContext(AgentArtifactPreviewContext)
  const image = context?.images.get(String(props.src))
  const thumbnail = (
    <MarkdownImage
      {...props}
      onPreview={
        image && preview ? (opener) => preview.open(image, opener) : undefined
      }
    />
  )
  if (!context || !image?.actualSize) return thumbnail
  const { actualSize, requestedSize } = image
  return (
    <span className="inline-flex max-w-full flex-col items-start align-top">
      {thumbnail}
      <span className="text-xs leading-5 text-muted-foreground tabular-nums">
        {requestedSize && requestedSize !== actualSize
          ? context.t("实际 {actual} 像素，目标 {target} 像素", {
              actual: actualSize,
              target: requestedSize,
            })
          : context.t("实际 {actual} 像素", { actual: actualSize })}
      </span>
    </span>
  )
}

function AgentAnswerLink(
  props: React.ComponentPropsWithoutRef<"a"> & ExtraProps
) {
  const context = React.useContext(AgentAnswerLinkContext)
  if (!context) return <MarkdownLink {...props} />
  const sourceRef = sourceRefFromHref(props.href)
  if (!sourceRef) {
    if (isSourceHref(props.href)) return null
    return context.customAnchor ? (
      React.createElement(context.customAnchor, props)
    ) : (
      <MarkdownLink {...props} />
    )
  }
  const source = context.sourceByRef.get(sourceRef)
  return source ? <AgentSourceReference source={source} t={context.t} /> : null
}

export const AgentAnswer = React.memo(function AgentAnswer({
  content,
  events = [],
  skillWorkspaceId,
  requestedBy,
  sources,
  t,
  className,
  components: customComponents,
}: {
  content: string
  events?: readonly ArtifactEvent[]
  skillWorkspaceId?: string
  requestedBy?: string
  sources?: AgentRunSource[]
  t: TFunction
  className?: string
  components?: Components
}) {
  const sourceByRef = React.useMemo(
    () =>
      new Map(
        (sources ?? []).map((source) => [
          normalizeSourceRef(source.source_ref),
          source,
        ])
      ),
    [sources]
  )
  const { body, captions, hasCards } = React.useMemo(
    () => separateArtifactDownloads(content, events),
    [content, events]
  )
  const normalizedContent = React.useMemo(
    () =>
      normalizeAgentSourceLinks(
        normalizeAgentSourcePlacement(body),
        sourceByRef
      ),
    [body, sourceByRef]
  )
  const deduplicatedContent = React.useMemo(
    () =>
      hideIncompleteAgentSourceLinks(
        deduplicateAgentSourceLinks(normalizedContent, sourceByRef)
      ),
    [normalizedContent, sourceByRef]
  )
  const sections = React.useMemo(
    () => deliverySections(deduplicatedContent, hasCards),
    [deduplicatedContent, hasCards]
  )
  const components = React.useMemo<Components>(
    () => ({
      img: AgentAnswerImage,
      ...customComponents,
      a: AgentAnswerLink,
    }),
    [customComponents]
  )
  const images = React.useMemo(() => inlineImagePreviews(events), [events])
  const linkContext = React.useMemo(
    () => ({ sourceByRef, images, t, customAnchor: customComponents?.a }),
    [sourceByRef, images, t, customComponents?.a]
  )

  return (
    <>
      <AgentAnswerLinkContext.Provider value={linkContext}>
        {sections.map(({ title, body }, index) => {
          if (!body) return null
          const markdown = (
            <MarkdownContent
              key={index}
              content={body}
              className={cn("[overflow-wrap:anywhere]", className)}
              components={components}
            />
          )
          return title ? (
            <details className="my-3 text-sm" key={index}>
              <summary className="cursor-pointer text-muted-foreground">
                {title}
              </summary>
              {markdown}
            </details>
          ) : (
            markdown
          )
        })}
      </AgentAnswerLinkContext.Provider>
      <AgentArtifactPreviews
        events={events}
        skillWorkspaceId={skillWorkspaceId}
        requestedBy={requestedBy}
        captions={captions}
        images={images}
      />
    </>
  )
})
