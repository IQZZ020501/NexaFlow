import type { AccessToken } from "@/lib/api-client"
import * as React from "react"
import { Badge } from "@/components/ui/badge"
import { useLanguage } from "@/contexts/language-provider"
import { findChunkOverlapLength } from "@/lib/chunk-overlap"
import { MarkdownContent } from "@/components/knowledge/markdown-content"
import { loadKnowledgeAsset } from "@/lib/api/knowledge"
import type {
  KnowledgeAsset,
  KnowledgeDocumentChunk,
} from "@/lib/api/knowledge"

const CHUNK_OVERLAP_HIGHLIGHT_NAME = "knowledge-chunk-overlap"
const CHUNK_OVERLAP_HIGHLIGHT_STYLE = `::highlight(${CHUNK_OVERLAP_HIGHLIGHT_NAME}) {
  background-color: var(--chunk-overlap-highlight);
  color: inherit;
}`

/**
 * Displays a knowledge asset image with loading and failure states.
 *
 * @param asset - The asset to load and display.
 */
function AssetImage({
  token,
  workspaceId,
  knowledgeBaseId,
  documentId,
  asset,
}: {
  token: AccessToken
  workspaceId: string
  knowledgeBaseId: string
  documentId: string
  asset: KnowledgeAsset
}) {
  const { t } = useLanguage()
  const [objectUrl, setObjectUrl] = React.useState<string | null>(null)
  const [failed, setFailed] = React.useState(false)
  const tokenRef = React.useRef(token)
  const hasToken = Boolean(token)

  React.useLayoutEffect(() => {
    tokenRef.current = token
  }, [token])

  React.useEffect(() => {
    const currentToken = tokenRef.current
    if (!hasToken || !currentToken) return
    let cancelled = false
    let createdUrl: string | null = null
    loadKnowledgeAsset(
      currentToken,
      workspaceId,
      knowledgeBaseId,
      documentId,
      asset.id,
    )
      .then((blob) => {
        if (cancelled) {
          return
        }
        createdUrl = URL.createObjectURL(blob)
        setObjectUrl(createdUrl)
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true)
        }
      })
    return () => {
      cancelled = true
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl)
      }
    }
  }, [asset.id, documentId, hasToken, knowledgeBaseId, workspaceId])

  if (failed) {
    return (
      <span className="text-xs text-muted-foreground">
        {t("图片加载失败")}
      </span>
    )
  }
  if (!objectUrl) {
    return <div className="h-24 w-32 animate-pulse rounded bg-muted" />
  }
  return (
    // Private blob URLs cannot be passed through Next's image optimizer.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={objectUrl}
      alt={asset.alt_text || asset.filename}
      className="max-h-64 max-w-full rounded border object-contain"
      loading="lazy"
      decoding="async"
    />
  )
}

/**
 * Creates a text range covering the leading characters within an element.
 *
 * @param root - The element whose text nodes provide the range contents
 * @param charCount - The number of leading characters to include
 * @returns A range covering the requested characters, or `null` when the element contains no text
 */
function createLeadingTextRange(root: HTMLElement, charCount: number) {
  const walker = window.document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const firstNode = walker.nextNode() as Text | null
  if (!firstNode) {
    return null
  }

  const range = new Range()
  range.setStart(firstNode, 0)
  let currentNode: Text | null = firstNode
  let remainingChars = charCount

  while (currentNode) {
    if (remainingChars <= currentNode.length) {
      range.setEnd(currentNode, remainingChars)
      return range
    }
    remainingChars -= currentNode.length
    const nextNode: Text | null = walker.nextNode() as Text | null
    if (!nextNode) {
      range.setEnd(currentNode, currentNode.length)
      return range
    }
    currentNode = nextNode
  }

  return null
}

/**
 * Renders document chunks as standard previews or question-and-answer cards.
 *
 * @param chunks - The document chunks to display
 * @param fileName - The document name used for chunks without a parent section
 * @param token - The authentication token used to load chunk images
 * @param workspaceId - The workspace containing the document
 * @param knowledgeBaseId - The knowledge base containing the document
 */
export function ChunkPreviewList({
  chunks,
  fileName,
  token,
  workspaceId,
  knowledgeBaseId,
}: {
  chunks: KnowledgeDocumentChunk[]
  fileName: string
  token: AccessToken
  workspaceId: string
  knowledgeBaseId: string
}) {
  const { t } = useLanguage()
  const previewRef = React.useRef<HTMLDivElement>(null)
  const isQaPreview =
    chunks.length > 0 && chunks.every((chunk) => chunk.kind === "qa")
  const overlapLengths = React.useMemo(
    () =>
      chunks.map((chunk, index) => {
        const previousChunk = chunks[index - 1]
        return chunk.kind === "qa" ||
          !previousChunk ||
          previousChunk.parent_id !== chunk.parent_id
          ? 0
          : findChunkOverlapLength(previousChunk.content, chunk.content)
      }),
    [chunks]
  )
  React.useEffect(() => {
    const previewRoot = previewRef.current
    if (!previewRoot || typeof Highlight === "undefined" || !CSS.highlights) {
      return
    }

    const ranges = overlapLengths.flatMap((overlapLength, index) => {
      if (!overlapLength) {
        return []
      }
      const chunkContent = previewRoot.querySelector<HTMLElement>(
        `[data-overlap-chunk="${index}"]`
      )
      const range = chunkContent
        ? createLeadingTextRange(chunkContent, overlapLength)
        : null
      return range ? [range] : []
    })

    if (!ranges.length) {
      CSS.highlights.delete(CHUNK_OVERLAP_HIGHLIGHT_NAME)
      return
    }

    const highlight = new Highlight(...ranges)
    CSS.highlights.set(CHUNK_OVERLAP_HIGHLIGHT_NAME, highlight)
    return () => {
      if (CSS.highlights.get(CHUNK_OVERLAP_HIGHLIGHT_NAME) === highlight) {
        CSS.highlights.delete(CHUNK_OVERLAP_HIGHLIGHT_NAME)
      }
    }
  }, [overlapLengths])

  if (isQaPreview) {
    return (
      <div className="space-y-3">
        {chunks.map((chunk) => (
          <article
            key={chunk.id}
            className="overflow-hidden rounded-lg border bg-background"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b bg-muted/20 px-4 py-2">
              <h3 className="min-w-0 text-sm font-semibold text-foreground">
                {t("行 {value}", {
                  value: chunk.row_number ?? chunk.chunk_index + 1,
                })}
              </h3>
              {chunk.source ? (
                <Badge
                  variant="outline"
                  className="max-w-full whitespace-normal break-words"
                >
                  {t("来源")}：{chunk.source}
                </Badge>
              ) : null}
            </div>
            <dl className="grid gap-4 px-4 py-3">
              <div>
                <dt className="text-xs font-medium text-muted-foreground">
                  {t("问题")}
                </dt>
                <dd className="mt-1 text-sm font-medium text-foreground break-words whitespace-pre-wrap">
                  {chunk.question}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-muted-foreground">
                  {t("答案")}
                </dt>
                <dd className="mt-1">
                  <MarkdownContent
                    content={chunk.content}
                    className="text-[15px] leading-7 break-words"
                  />
                </dd>
              </div>
            </dl>
          </article>
        ))}
      </div>
    )
  }

  function renderChunk(
    chunk: KnowledgeDocumentChunk,
    index: number,
    title: string
  ) {
    const overlapLength = overlapLengths[index] ?? 0
    return (
      <article
        key={chunk.id}
        className="overflow-hidden rounded-lg border bg-background"
      >
        <div className="flex flex-col gap-1 border-b bg-muted/20 px-4 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-3">
          <h3
            className="min-w-0 truncate text-sm font-semibold text-foreground"
            title={title}
          >
            {title}
          </h3>
          <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 sm:justify-end">
            {overlapLength ? (
              <Badge variant="secondary">
                {t("重叠 {value} 字符", { value: overlapLength })}
              </Badge>
            ) : null}
            <span className="text-xs text-muted-foreground">
              {t("{chars} 字符 / {tokens} tokens", {
                chars: chunk.char_count,
                tokens: chunk.token_count,
              })}
            </span>
          </div>
        </div>
        <div data-overlap-chunk={index} className="min-w-0">
          <MarkdownContent
            content={chunk.content}
            className="px-4 py-3 text-[15px] leading-7 break-words"
          />
          {chunk.images.length ? (
            <div className="flex flex-wrap gap-3 border-t px-4 py-3">
              {chunk.images.map((asset) => (
                <AssetImage
                  key={asset.id}
                  token={token}
                  workspaceId={workspaceId}
                  knowledgeBaseId={knowledgeBaseId}
                  documentId={chunk.document_id}
                  asset={asset}
                />
              ))}
            </div>
          ) : null}
        </div>
      </article>
    )
  }

  return (
    <>
      <style>{CHUNK_OVERLAP_HIGHLIGHT_STYLE}</style>
      <div ref={previewRef} className="space-y-3">
        {chunks.map((chunk, index) =>
          renderChunk(
            chunk,
            index,
            chunk.parent_id
              ? t("分段 {value}", { value: chunk.chunk_index + 1 })
              : fileName
          )
        )}
      </div>
    </>
  )
}
