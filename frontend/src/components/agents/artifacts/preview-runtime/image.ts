import type { Viewer } from "../preview-protocol"

const imageTypes = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
}

async function diagram(bytes: ArrayBuffer) {
  const source = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  if (source.length > 50_000 || source.split(/[\n;]/, 501).length > 500)
    throw new Error("Diagram exceeds preview limits")
  const { renderMermaidSVG } = await import("beautiful-mermaid")
  // Drop the renderer's Google Fonts imports and use its system font fallback.
  const svg = renderMermaidSVG(source).replace(/^\s*@import url\(.*\);/gm, "")
  return new Blob([svg], { type: imageTypes.svg })
}

export async function openImage(
  container: HTMLElement,
  bytes: ArrayBuffer,
  format: keyof typeof imageTypes | "mmd"
): Promise<Viewer> {
  const blob =
    format === "mmd"
      ? await diagram(bytes)
      : new Blob([bytes], { type: imageTypes[format] })
  // Use the browser's image context even for SVG. Never mount generated markup.
  const image = document.createElement("img")
  const url = URL.createObjectURL(blob)
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error("Invalid image"))
      image.src = url
    })
    const { naturalWidth: width, naturalHeight: height } = image
    if (!width || !height || width * height > 16 * 1024 * 1024)
      throw new Error("Invalid preview dimensions")
    image.alt = ""
    image.style.cssText =
      "flex:none;margin:auto;max-width:none;background:white"
    container.style.display = "flex"
    container.append(image)
    return {
      metadata: { pageCount: 0, sheets: [], truncated: false },
      render({ zoom }) {
        const fit = Math.min(
          blob.type === imageTypes.svg ? 2 : 1,
          (container.clientWidth - 32) / width,
          (container.clientHeight - 32) / height
        )
        if (fit > 0) image.style.width = `${width * fit * zoom}px`
      },
      destroy() {
        image.remove()
        container.style.removeProperty("display")
        URL.revokeObjectURL(url)
      },
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}
