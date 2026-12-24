import { init } from "pptx-preview"
import type { Viewer } from "../preview-protocol"

export async function openPresentation(
  container: HTMLElement,
  bytes: ArrayBuffer
): Promise<Viewer> {
  const content = document.createElement("div")
  container.append(content)
  const presentation = init(content, { width: 960, mode: "slide" })
  let width: number
  let height: number
  try {
    await presentation.load(bytes)
    if (!presentation.slideCount) throw new Error("Empty presentation")
    ;({ width, height } = presentation.htmlRender.renderPort)
    if (![width, height].every((size) => Number.isFinite(size) && size > 0))
      throw new Error("Invalid slide size")
  } catch (error) {
    presentation.destroy()
    content.remove()
    throw error
  }
  // The renderer positions slides absolutely, so reserve their actual aspect ratio.
  content.style.width = `${width}px`
  content.style.height = `${height}px`
  container.classList.add("slides")
  let currentPage = 0
  return {
    metadata: {
      pageCount: presentation.slideCount,
      sheets: [],
      truncated: false,
    },
    render({ page, zoom }) {
      if (page !== currentPage) {
        presentation.renderSingleSlide(page - 1)
        currentPage = page
        container.scrollTop = container.scrollLeft = 0
      }
      const fit = Math.min(
        (container.clientWidth - 32) / width,
        (container.clientHeight - 32) / height
      )
      if (fit > 0) content.style.zoom = String(fit * zoom)
    },
    destroy() {
      presentation.destroy()
      container.classList.remove("slides")
      content.remove()
    },
  }
}
