import type { Worksheet } from "exceljs"
import type JSZip from "jszip"

// Preview only embedded raster images and single-series bar charts. Never
// attach Office XML to the document, evaluate a formula or resolve a URL.
type Drawing = Document | HTMLImageElement

function tags(root: Document | Element, name: string) {
  return Array.from(root.getElementsByTagName("*")).filter(
    (el) => el.localName === name
  )
}

async function xml(archive: JSZip, path: string) {
  const text = await archive.file(path)?.async("string")
  if (!text || text.length > 512 * 1024 || /<!DOCTYPE/i.test(text)) return
  return new DOMParser().parseFromString(text, "application/xml")
}

async function relationships(archive: JSZip, path: string) {
  const doc = await xml(archive, path)
  const parts = new Map<string, string>()
  if (!doc) return parts
  for (const rel of tags(doc, "Relationship")) {
    const id = rel.getAttribute("Id")
    const target = rel.getAttribute("Target")
    if (!id || !target || rel.getAttribute("TargetMode") === "External")
      continue
    // Paths are resolved only against the workbook ZIP. Both absolute and
    // relative targets are common in openpyxl and ExcelJS respectively.
    parts.set(id, target.replace(/^(?:\/xl\/|\.\.\/)/, ""))
  }
  return parts
}

export async function spreadsheetDrawings(archive: JSZip) {
  const bySheet = new Map<string, Drawing[]>()
  if (!archive.file(/^xl\/drawings\/drawing\d+\.xml$/).length) return bySheet
  const workbook = await xml(archive, "xl/workbook.xml")
  if (!workbook) return bySheet
  const sheets = await relationships(archive, "xl/_rels/workbook.xml.rels")
  let remaining = 24
  for (const sheet of tags(workbook, "sheet")) {
    const name = sheet.getAttribute("name")
    const path = sheets.get(sheet.getAttribute("r:id") ?? "")
    if (
      !name ||
      !path ||
      !/^worksheets\/sheet\d+\.xml$/.test(path) ||
      !remaining
    )
      continue
    const links = await relationships(
      archive,
      path.replace("worksheets/", "xl/worksheets/_rels/") + ".rels"
    )
    const drawing = Array.from(links.values()).find((part) =>
      /^drawings\/drawing\d+\.xml$/.test(part)
    )
    if (!drawing) continue
    const doc = await xml(archive, "xl/" + drawing)
    if (!doc) continue
    const parts = await relationships(
      archive,
      drawing.replace("drawings/", "xl/drawings/_rels/") + ".rels"
    )
    const items: Drawing[] = []
    for (const el of Array.from(doc.getElementsByTagName("*"))) {
      if (!remaining) break
      const id =
        el.localName === "blip"
          ? el.getAttribute("r:embed")
          : el.localName === "chart"
            ? el.getAttribute("r:id")
            : null
      const file = id && parts.get(id)
      if (!file) continue
      remaining--
      if (/^charts\/chart\d+\.xml$/.test(file)) {
        const chart = await xml(archive, "xl/" + file)
        if (chart) items.push(chart)
      } else if (/^media\/[\w.-]+\.(png|jpe?g)$/i.test(file)) {
        const data = await archive.file("xl/" + file)?.async("base64")
        if (!data) continue
        const image = document.createElement("img")
        image.alt = name
        image.loading = "lazy"
        image.style.cssText = "display:block;margin:16px auto;height:auto"
        image.src =
          "data:image/" +
          (/\.png$/i.test(file) ? "png" : "jpeg") +
          ";base64," +
          data
        items.push(image)
      }
    }
    if (items.length) bySheet.set(name, items)
  }
  return bySheet
}

// Only read same-sheet column ranges, using stored values (including cached
// formula results). Unsupported charts leave the underlying table readable.
function seriesCells(sheet: Worksheet, node?: Element) {
  if (!node) return []
  const formula = tags(node, "f")[0]?.textContent
  const match = formula?.match(
    /^(.+)!\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?\2\$?(\d{1,7}))?$/
  )
  if (
    !match ||
    (match[1] !== sheet.name &&
      match[1] !== "'" + sheet.name.replaceAll("'", "''") + "'")
  )
    return []
  const first = Number(match[3])
  const last = Number(match[4] ?? match[3])
  if (
    !first ||
    last < first ||
    last > 500 ||
    last - first >= 50 ||
    !/^(?:[A-Z]|A[A-X])$/.test(match[2])
  )
    return []
  return Array.from({ length: last - first + 1 }, (_, i) =>
    sheet.getCell(match[2] + (first + i))
  )
}

export function renderDrawing(sheet: Worksheet, drawing: Drawing) {
  if (drawing instanceof HTMLImageElement) return drawing
  const bars = tags(drawing, "barChart")[0]
  if (!bars || tags(drawing, "ser").length !== 1) return
  const values = seriesCells(sheet, tags(bars, "val")[0])
  const category = tags(bars, "cat")[0]
  const labels = seriesCells(sheet, category)
  if (!values.length || (category && labels.length !== values.length)) return
  const amounts = values.map((cell) => cell.result ?? cell.value)
  if (
    !amounts.every(
      (n): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0
    )
  )
    return
  const maximum = Math.max(1, ...amounts)
  const figure = document.createElement("figure")
  figure.style.cssText =
    "margin:16px 0;padding:16px;background:white;max-width:820px"
  const title = tags(drawing, "title")[0]
  const caption = document.createElement("figcaption")
  caption.textContent = title
    ? tags(title, "t")
        .map((t) => t.textContent)
        .join("")
    : (seriesCells(sheet, tags(bars, "tx")[0])[0]?.text ?? "")
  figure.append(caption)
  for (const [index, value] of amounts.entries()) {
    const row = document.createElement("label")
    row.style.cssText =
      "display:grid;grid-template-columns: minmax(65px, 22%) 1fr auto;gap:10px;align-items:center;font-size:13px;margin-top:8px"
    const meter = document.createElement("meter")
    meter.style.width = "100%"
    meter.setAttribute("max", String(maximum))
    meter.setAttribute("value", String(value))
    row.append(
      labels[index]?.text ?? String(index + 1),
      meter,
      value.toLocaleString()
    )
    figure.append(row)
  }
  return figure
}
