import type { Viewer } from "../preview-protocol"

/** Read the bounded central directory only. Never inflate ZIP contents for a listing. */
function directoryOffsets(view: DataView) {
  let end = view.byteLength - 22
  const minimum = Math.max(0, end - 65535)
  for (; end >= minimum; end--) {
    if (
      view.getUint32(end, true) === 0x06054b50 &&
      end + 22 + view.getUint16(end + 20, true) === view.byteLength
    )
      break
  }
  if (end < minimum) throw new Error("Invalid ZIP archive")
  const count = view.getUint16(end + 10, true)
  const directorySize = view.getUint32(end + 12, true)
  let offset = view.getUint32(end + 16, true)
  const directoryEnd = offset + directorySize
  if (
    view.getUint32(end + 4, true) !== 0 ||
    view.getUint16(end + 8, true) !== count ||
    count > 2500 ||
    directoryEnd !== end
  )
    throw new Error("Unsupported ZIP archive")
  const offsets: number[] = []
  for (let entry = 0; entry < count; entry++) {
    if (
      offset + 46 > directoryEnd ||
      view.getUint32(offset, true) !== 0x02014b50
    )
      throw new Error("Invalid ZIP entry")
    offsets.push(offset)
    offset +=
      46 +
      view.getUint16(offset + 28, true) +
      view.getUint16(offset + 30, true) +
      view.getUint16(offset + 32, true)
  }
  if (offset !== directoryEnd) throw new Error("Invalid ZIP directory")
  return offsets
}

/** Bound Office ZIP expansion before handing it to document libraries. */
export function validateOfficeArchive(bytes: ArrayBuffer) {
  const view = new DataView(bytes)
  const offsets = directoryOffsets(view)
  if (!offsets.length) throw new Error("Unsupported Office archive")
  let expanded = 0
  for (const offset of offsets) {
    const size = view.getUint32(offset + 24, true)
    const compressed = view.getUint32(offset + 20, true)
    const method = view.getUint16(offset + 10, true)
    expanded += size
    if (
      view.getUint16(offset + 8, true) & 1 ||
      ![0, 8].includes(method) ||
      size > 16 * 1024 * 1024 ||
      expanded > 64 * 1024 * 1024 ||
      compressed > bytes.byteLength
    )
      throw new Error("Office archive exceeds preview limits")
  }
}

export function openArchive(
  container: HTMLElement,
  bytes: ArrayBuffer
): Viewer {
  const view = new DataView(bytes)
  const decoder = new TextDecoder("utf-8", { fatal: true })
  const tree = document.createElement("div")
  tree.className = "archive"
  const style = document.createElement("style")
  style.textContent = `
    #preview:has(>.archive){background:white}
    .archive{font-size:14px;line-height:1.6;min-width:14em;overflow-wrap:anywhere}
    .archive summary{margin-left:-1em;padding:4px 0;cursor:pointer;font-weight:500}
    .archive details{padding-left:1em}
    .archive div{display:flex;justify-content:space-between;gap:1em;padding:4px 0}
    .archive small{white-space:nowrap;color:#52525b;font-variant-numeric:tabular-nums}
  `
  tree.append(style)
  const folders = new Map<string, HTMLElement>()
  let fileCount = 0
  for (const offset of directoryOffsets(view)) {
    const length = view.getUint16(offset + 28, true)
    const size = view.getUint32(offset + 24, true)
    if (length > 4096 || size === 0xffffffff)
      throw new Error("Unsupported ZIP entry")
    const path = decoder.decode(new Uint8Array(bytes, offset + 46, length))
    const parts = path.replaceAll("\\", "/").split("/")
    const filename = parts.pop()
    if (!path || parts.length > 32 || path.includes("\0"))
      throw new Error("Invalid ZIP path")
    let parent: HTMLElement = tree
    let prefix = ""
    for (const part of parts) {
      if (!part || part === ".") continue
      prefix += part + "/"
      let folder = folders.get(prefix)
      if (!folder) {
        if (folders.size >= 2500) throw new Error("Too many ZIP directories")
        const details = document.createElement("details")
        details.open = true
        const summary = document.createElement("summary")
        summary.textContent = part
        details.append(summary)
        parent.append(details)
        folders.set(prefix, details)
        folder = details
      }
      parent = folder
    }
    if (!filename) continue
    const row = document.createElement("div")
    const label = document.createElement("span")
    label.textContent = filename
    const amount = document.createElement("small")
    amount.textContent = size.toLocaleString() + " B"
    row.append(label, amount)
    parent.append(row)
    fileCount++
  }
  container.append(tree)
  return {
    metadata: { pageCount: 0, sheets: [], truncated: false, fileCount },
    render({ zoom }) {
      tree.style.zoom = String(zoom)
    },
    destroy() {
      tree.remove()
    },
  }
}
