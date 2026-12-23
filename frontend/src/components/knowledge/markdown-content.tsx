"use client"

import * as React from "react"
import { XIcon } from "lucide-react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly"
import remarkGfm from "remark-gfm"

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { IconButton } from "@/components/ui/icon-button"
import { MarkdownCodeBlock } from "@/components/knowledge/markdown-code-block"
import { cn } from "@/lib/utils"
import { useLanguage } from "@/contexts/language-provider"
import { useOptionalSession } from "@/contexts/session-context"
import { requestBlob } from "@/lib/api-client"

const REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly]

type MarkdownContentProps = {
  content: string
  className?: string
  components?: Components
}

/**
 * Removes the Markdown parser's internal node property from component props.
 *
 * @param props - Component props that may include a Markdown parser node
 * @returns A copy of the props without the `node` property
 */
function omitMarkdownNode<T extends { node?: unknown }>(props: T) {
  const nextProps = { ...props }
  delete nextProps.node
  return nextProps
}

/**
 * Renders a Markdown image or a localized placeholder for unsupported image sources.
 *
 * @param props - Image attributes parsed from the Markdown content.
 * @returns A same-origin image or a localized placeholder.
 */
export function MarkdownImage({
  onPreview,
  ...props
}: React.ImgHTMLAttributes<HTMLImageElement> & {
  node?: unknown
  onPreview?: (opener: HTMLButtonElement) => void
}) {
  const { t } = useLanguage()
  const [previewOpen, setPreviewOpen] = React.useState(false)
  const src = String(props.src ?? "")
  const imageLabel = props.alt || t("图片")
  if (
    !src.startsWith("/") ||
    src.startsWith("//") ||
    src.includes("\\") ||
    Array.from(src).some((char) => char.charCodeAt(0) <= 32)
  ) {
    return (
      <span className="text-xs text-muted-foreground">{t("图片")}</span>
    )
  }
  const { className, ...restProps } = omitMarkdownNode(props)
  const image = (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      className={cn(
        "my-2 max-h-64 max-w-full rounded border object-contain",
        className
      )}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      {...restProps}
    />
  )
  if (!/^\/api\/v1\/artifacts\/[A-Za-z0-9._~-]+\/preview$/.test(src)) {
    return image
  }
  return (
    <>
      <button
        type="button"
        aria-label={`${t("预览")}：${imageLabel}`}
        className="inline-block max-w-full cursor-zoom-in rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        onClick={(event) =>
          onPreview ? onPreview(event.currentTarget) : setPreviewOpen(true)
        }
      >
        {image}
      </button>
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent
          aria-describedby={undefined}
          className="max-h-[calc(100svh-1rem)] w-fit max-w-[calc(100vw-1rem)] gap-0 overflow-hidden bg-card p-0 text-card-foreground shadow-xl sm:max-w-5xl"
        >
          <DialogHeader className="flex-row items-center justify-between gap-3 border-b bg-card px-3 py-2.5 text-left sm:px-4">
            <DialogTitle className="min-w-0 truncate text-sm leading-5 font-medium">
              {imageLabel}
            </DialogTitle>
            <IconButton
              label={t("关闭")}
              className="-mr-1 size-7 text-muted-foreground"
              onClick={() => setPreviewOpen(false)}
            >
              <XIcon className="size-4" />
            </IconButton>
          </DialogHeader>
          <div className="flex min-h-0 items-center justify-center bg-muted/40 p-2 sm:p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={src}
              alt={imageLabel}
              className="max-h-[calc(100svh-6.5rem)] max-w-[calc(100vw-2rem)] rounded-md border bg-background object-contain shadow-sm sm:max-w-[calc(100vw-4rem)]"
            />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

/**
 * Renders Markdown code blocks with extracted language metadata and source text.
 *
 * Falls back to a standard `<pre>` element when the expected code child is absent.
 *
 * @returns A rendered code block or preformatted element.
 */
function MarkdownPre(
  props: React.HTMLAttributes<HTMLPreElement> & { node?: unknown },
) {
  const child = React.Children.toArray(props.children)[0]
  if (
    !React.isValidElement<{
      className?: string
      children?: React.ReactNode
    }>(child)
  ) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <pre
        className={cn("overflow-x-auto break-normal", className)}
        {...restProps}
      />
    )
  }
  const language =
    /(?:^|\s)language-([^\s]+)/.exec(child.props.className ?? "")?.[1]
      ?.toLowerCase()
      .slice(0, 64) ?? ""
  const code = React.Children.toArray(child.props.children)
    .map((value) =>
      typeof value === "string" || typeof value === "number" ? value : ""
    )
    .join("")
    .replace(/\n$/, "")
  return <MarkdownCodeBlock code={code} language={language} />
}

function markdownText(children: React.ReactNode) {
  return React.Children.toArray(children)
    .filter((child): child is string | number =>
      typeof child === "string" || typeof child === "number"
    )
    .join("")
    .trim()
}

export function ArtifactDownloadLink({
  href,
  children,
  className,
  filename: suppliedFilename,
}: {
  href: string
  children?: React.ReactNode
  className?: string
  filename?: string
}) {
  const { t } = useLanguage()
  const [isDownloading, setIsDownloading] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const filename = suppliedFilename || markdownText(children) || "download"
  const token = href.slice("/api/v1/artifacts/".length)
  const session = useOptionalSession()

  async function handleDownload(event: React.MouseEvent<HTMLAnchorElement>) {
    event.preventDefault()
    if (isDownloading) return
    setIsDownloading(true)
    setFailed(false)
    try {
      const stable =
        /^\/api\/v1\/artifacts\/[a-f0-9-]+\/content$/i.test(href) ||
        /^\/api\/v1\/public\/agents\/[a-f0-9-]+\/projects\/[a-f0-9-]+\/files\/[a-f0-9-]+\/content$/i.test(
          href
        )
      const blob = await requestBlob(
        stable ? href : "/api/v1/artifacts/download",
        {
          token: stable && session?.isAuthenticated ? session.getToken : undefined,
          method: stable ? "GET" : "POST",
          headers: { "Content-Type": "application/json" },
          body: stable ? undefined : JSON.stringify({ token }),
        }
      )
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = objectUrl
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(objectUrl)
    } catch {
      setFailed(true)
    } finally {
      setIsDownloading(false)
    }
  }

  return (
    <a
      className={cn(
        "font-medium text-sky-600 underline decoration-sky-600/40 underline-offset-4 hover:text-sky-700 max-sm:break-all dark:text-sky-400 dark:decoration-sky-400/50 dark:hover:text-sky-300",
        isDownloading && "cursor-wait opacity-70",
        className
      )}
      href={href}
      download=""
      aria-busy={isDownloading}
      title={failed ? t("请求失败") : t("下载原文")}
      onClick={(event) => void handleDownload(event)}
    >
      {children}
    </a>
  )
}

export function MarkdownLink(
  props: React.ComponentPropsWithoutRef<"a"> & { node?: unknown }
) {
  const { className, href, ...restProps } = omitMarkdownNode(props)
  const isArtifact = href?.startsWith("/api/v1/artifacts/") ?? false
  if (isArtifact && href) {
    return (
      <ArtifactDownloadLink href={href} className={className}>
        {restProps.children}
      </ArtifactDownloadLink>
    )
  }
  return (
    <a
      className={cn(
        isArtifact
          ? "font-medium text-sky-600 underline decoration-sky-600/40 underline-offset-4 hover:text-sky-700 max-sm:break-all dark:text-sky-400 dark:decoration-sky-400/50 dark:hover:text-sky-300"
          : "font-medium text-primary underline-offset-4 hover:underline max-sm:break-all",
        className
      )}
      href={href}
      download={isArtifact ? "" : undefined}
      target={isArtifact ? undefined : "_blank"}
      rel={isArtifact ? undefined : "noreferrer"}
      {...restProps}
    />
  )
}

const markdownComponents: Components = {
  h1(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <h1
        className={cn("mb-3 mt-4 text-xl font-semibold first:mt-0", className)}
        {...restProps}
      />
    )
  },
  h2(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <h2
        className={cn("mb-3 mt-4 text-lg font-semibold first:mt-0", className)}
        {...restProps}
      />
    )
  },
  h3(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <h3
        className={cn("mb-2 mt-3 text-base font-semibold first:mt-0", className)}
        {...restProps}
      />
    )
  },
  p(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <p className={cn("my-2 first:mt-0 last:mb-0", className)} {...restProps} />
    )
  },
  a: MarkdownLink,
  ul(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return <ul className={cn("my-2 list-disc pl-5", className)} {...restProps} />
  },
  ol(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <ol className={cn("my-2 list-decimal pl-5", className)} {...restProps} />
    )
  },
  li(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return <li className={cn("my-1", className)} {...restProps} />
  },
  blockquote(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <blockquote
        className={cn("my-3 border-l-2 pl-3 text-muted-foreground", className)}
        {...restProps}
      />
    )
  },
  code(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <code
        className={cn(
          "rounded bg-muted px-1 py-0.5 font-mono text-[0.9em] max-sm:break-all",
          className
        )}
        {...restProps}
      />
    )
  },
  pre: MarkdownPre,
  table(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <div className="my-3 max-w-full overflow-x-auto">
        <table
          className={cn(
            "w-full border-collapse text-left text-sm",
            className
          )}
          {...restProps}
        />
      </div>
    )
  },
  th(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <th
        className={cn("border bg-muted/60 px-2 py-1 font-semibold", className)}
        {...restProps}
      />
    )
  },
  td(props) {
    const { className, ...restProps } = omitMarkdownNode(props)
    return (
      <td
        className={cn("border px-2 py-1 align-top", className)}
        {...restProps}
      />
    )
  },
}

/**
 * Renders Markdown content with styled elements and localized empty-content messaging.
 *
 * @param content - The Markdown content to render
 * @param className - Optional CSS class name applied to the rendered content
 */
export const MarkdownContent = React.memo(function MarkdownContent({
  content,
  className,
  components: componentOverrides,
}: MarkdownContentProps) {
  const { t } = useLanguage()
  const value = content.trim()
  const components = React.useMemo<Components>(
    () => ({
      ...markdownComponents,
      img: MarkdownImage,
      ...componentOverrides,
    }),
    [componentOverrides],
  )

  if (!value) {
    return (
      <p className={cn("text-sm text-muted-foreground", className)}>
        {t("暂无内容")}
      </p>
    )
  }

  return (
    <div
      className={cn(
        "min-w-0 max-w-full text-sm leading-6 text-foreground",
        className
      )}
    >
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        components={components}
      >
        {value}
      </ReactMarkdown>
    </div>
  )
})
