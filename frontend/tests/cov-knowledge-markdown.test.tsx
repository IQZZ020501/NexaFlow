/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"
import { renderToStaticMarkup } from "react-dom/server"

import { MarkdownCodeBlock } from "@/components/knowledge/markdown-code-block"
import {
  ArtifactDownloadLink,
  MarkdownContent,
} from "@/components/knowledge/markdown-content"
import { LanguageProvider } from "@/contexts/language-provider"
import {
  cleanup,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"

let failShikiExtra = false
let failMermaidImport = false

mock.module("shiki/bundle/web", () => ({
  createHighlighter: async () => {
    if (failShikiExtra) throw new Error("shiki load failed")
    return {
      codeToHtml: (code: string) => `<pre class="shiki"><code>${code}</code></pre>`,
    }
  },
  codeToHtml: async (code: string) => `<pre class="shiki"><code>${code}</code></pre>`,
}))

mock.module("beautiful-mermaid", () => ({
  get renderMermaidSVG() {
    if (failMermaidImport) throw new Error("mermaid unavailable")
    return (code: string) => `<svg><text>${code}</text></svg>`
  },
}))

const origGetContext = HTMLCanvasElement.prototype.getContext
const origClipboard = navigator.clipboard
const origClipboardItem = (globalThis as { ClipboardItem?: unknown }).ClipboardItem
const origCreateObjectURL = URL.createObjectURL
const origRevokeObjectURL = URL.revokeObjectURL

afterEach(() => {
  cleanup()
  resetFetch()
  failShikiExtra = false
  failMermaidImport = false
  HTMLCanvasElement.prototype.getContext = origGetContext
  Object.defineProperty(navigator, "clipboard", {
    value: origClipboard,
    configurable: true,
    writable: true,
  })
  ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = origClipboardItem
  URL.createObjectURL = origCreateObjectURL
  URL.revokeObjectURL = origRevokeObjectURL
  document.documentElement.classList.remove("dark")
})

describe("MarkdownCodeBlock coverage", () => {
  test("recovers when createExtraHighlighter fails and retries on next dockerfile block", async () => {
    failShikiExtra = true
    const first = renderPage(<MarkdownCodeBlock code="FROM node:22" language="dockerfile" />)
    await waitFor(() => expect(screen.getByText("FROM node:22")).toBeTruthy())
    first.unmount()

    failShikiExtra = false
    renderPage(<MarkdownCodeBlock code="FROM alpine:3" language="dockerfile" />)
    await waitFor(() =>
      expect(document.querySelector(".markdown-shiki")).toBeTruthy()
    )
  })

  test("resolves token colors via 2d canvas, uses token cache, debounces mermaid updates, and handles copySvg error", async () => {
    HTMLCanvasElement.prototype.getContext = (() => ({
      fillStyle: "",
      fillRect: () => undefined,
      getImageData: () => ({ data: new Uint8ClampedArray([18, 52, 86, 255]) }),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext

    // Make ClipboardItem undefined so copySvg throws
    ;(globalThis as { ClipboardItem?: unknown }).ClipboardItem = undefined
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
      writable: true,
    })

    const origSetTimeout = window.setTimeout
    window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if (ms === 250) {
        return origSetTimeout(fn, 1, ...args)
      }
      return origSetTimeout(fn, ms, ...args)
    }) as typeof setTimeout

    try {
      const view = renderPage(
        <MarkdownCodeBlock code="graph TD; A-->B;" language="mermaid" />
      )
      await screen.findByAltText("Mermaid 图表")

      // Click copy diagram -> hits copySvg unavailable branch -> shows "复制失败"
      fireEvent.click(screen.getByRole("button", { name: "复制图表" }))
      expect(await screen.findByText("复制失败")).toBeTruthy()

      // Rerender with updated mermaid code to hit debounce timer + token color cache hit
      view.rerender(
        <LanguageProvider defaultLanguage="zh-Hans">
          <MarkdownCodeBlock code="graph TD; A-->C;" language="mermaid" />
        </LanguageProvider>
      )
      await waitFor(() =>
        expect(
          (screen.getByAltText("Mermaid 图表") as HTMLImageElement).src
        ).toContain("A--%3EC")
      )
    } finally {
      window.setTimeout = origSetTimeout
    }
  })

  test("handles mermaid SSR snapshot and render failure fallback", async () => {
    // SSR render hits server snapshot () => "light:neutral"
    const markup = renderToStaticMarkup(
      <LanguageProvider defaultLanguage="zh-Hans">
        <MarkdownCodeBlock code="graph LR; X-->Y;" language="mermaid" />
      </LanguageProvider>
    )
    expect(markup).toContain("mermaid")

    // Render failure when mermaid getter throws during import/render
    failMermaidImport = true
    renderPage(<MarkdownCodeBlock code="invalid" language="mermaid" />)
    expect(await screen.findByRole("alert")).toBeTruthy()
  })
})

describe("MarkdownContent and ArtifactDownloadLink coverage", () => {
  test("marks artifact download link as failed when requestBlob rejects", async () => {
    withFetch(() => new Response("server error", { status: 500 }))
    renderPage(
      <ArtifactDownloadLink href="/api/v1/artifacts/token-abc">
        report.pdf
      </ArtifactDownloadLink>
    )
    const link = screen.getByRole("link", { name: "report.pdf" })
    await act(async () => {
      fireEvent.click(link)
    })
    await waitFor(() => expect(link.getAttribute("title")).toBe("请求失败"))
  })

  test("renders stable artifact download link and regular markdown content", async () => {
    URL.createObjectURL = () => "blob:ok"
    URL.revokeObjectURL = () => undefined
    withFetch(() => new Response("pdf-bytes", { status: 200 }))
    renderPage(
      <MarkdownContent content="[download](/api/v1/artifacts/11111111-1111-4111-8111-111111111111/content)" />
    )
    const link = screen.getByRole("link", { name: "download" })
    await act(async () => {
      fireEvent.click(link)
    })
    await waitFor(() => expect(link.getAttribute("aria-busy")).toBe("false"))
  })
})
