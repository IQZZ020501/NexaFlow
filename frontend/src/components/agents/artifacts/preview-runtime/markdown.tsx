import { flushSync } from "react-dom"
import { createRoot } from "react-dom/client"
import Markdown from "react-markdown"
import remarkCjkFriendly from "remark-cjk-friendly/parseOnly"
import remarkGfm from "remark-gfm"
import type { Viewer } from "../preview-protocol"

export function openMarkdown(
  container: HTMLElement,
  bytes: ArrayBuffer
): Viewer {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  const root = createRoot(container)
  // Keep raw HTML as text and show link and image labels without loading URLs.
  flushSync(() => {
    root.render(
      <article>
        <Markdown
          remarkPlugins={[remarkGfm, remarkCjkFriendly]}
          components={{
            a: ({ children }) => children,
            img: ({ alt }) => alt,
          }}
        >
          {source}
        </Markdown>
      </article>
    )
  })
  const article = container.querySelector("article")
  if (!article) {
    root.unmount()
    throw new Error("Markdown rendering failed")
  }
  container.classList.add("markdown")
  return {
    metadata: { pageCount: 0, sheets: [], truncated: false },
    render({ zoom }) {
      article.style.zoom = String(zoom)
    },
    destroy() {
      root.unmount()
      container.classList.remove("markdown")
    },
  }
}
