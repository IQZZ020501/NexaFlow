import ExcelJS, { type CellValue } from "exceljs"
import JSZip from "jszip"
import { validateOfficeArchive, type Viewer } from "../preview-protocol"
import { renderDrawing, spreadsheetDrawings } from "./spreadsheet-drawings"
import {
  color,
  conditionalStyles,
  MAX_ROWS,
  MAX_COLUMNS,
} from "./spreadsheet-formatting"

function cellText(
  value: CellValue,
  format: string,
  formats: Map<string, Intl.NumberFormat>
): string {
  if (value == null) return ""
  if (value instanceof Date)
    return value.toISOString().replace("T00:00:00.000Z", "")
  if (typeof value === "number" && format) {
    const pattern = /^(#,##)?0(?:\.(0{1,10}))?(%)?$/.exec(format)
    if (pattern) {
      let formatter = formats.get(format)
      if (!formatter) {
        const digits = pattern[2]?.length ?? 0
        formatter = new Intl.NumberFormat("en-US", {
          useGrouping: !!pattern[1],
          style: pattern[3] ? "percent" : "decimal",
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
        })
        formats.set(format, formatter)
      }
      return formatter.format(value)
    }
  }
  if (typeof value !== "object") return String(value)
  if ("richText" in value)
    return value.richText.map(({ text }) => text).join("")
  if ("text" in value) return value.text
  if ("error" in value) return value.error
  if ("result" in value) return cellText(value.result, format, formats)
  return ""
}

export async function openSpreadsheet(
  container: HTMLElement,
  bytes: ArrayBuffer,
  emptyLabel: string
): Promise<Viewer> {
  validateOfficeArchive(bytes)
  // ExcelJS rejects openpyxl's default-namespace drawings. Read supported
  // visuals separately and strip them from the preview-only cell copy.
  const archive = await JSZip.loadAsync(bytes)
  const drawings = await spreadsheetDrawings(archive)
  // Keep VML drawings: ExcelJS still needs them to reconcile cell comments.
  for (const drawing of archive.file(/^xl\/drawings\/.*\.xml(?:\.rels)?$/))
    archive.remove(drawing.name)
  for (const directory of ["xl/charts", "xl/media"]) archive.remove(directory)
  const previewBytes = await archive.generateAsync({
    type: "arraybuffer",
    compression: "DEFLATE",
  })
  const workbook = new ExcelJS.Workbook()
  // ExcelJS's browser loader accepts ArrayBuffer; its declarations call this Buffer.
  await workbook.xlsx.load(
    previewBytes as unknown as Parameters<typeof workbook.xlsx.load>[0],
    { ignoreNodes: ["drawing", "picture"] }
  )
  const sheets = workbook.worksheets.filter(
    (sheet) => sheet.state === "visible"
  )
  if (!sheets.length) throw new Error("No visible worksheets")
  const content = document.createElement("div")
  const previousHeight = container.style.height
  const previousPadding = container.style.padding
  // Padding on the scrollport would let scrolled cells show through beside
  // the sticky row numbers and above the column labels.
  content.style.padding = "16px"
  container.style.padding = "0"
  container.style.height = "100vh"
  container.append(content)
  let currentSheet = -1
  const metadata = {
    pageCount: 0,
    sheets: sheets.map((sheet) => sheet.name),
    truncated: false,
  }
  return {
    metadata,
    render({ sheet: index, zoom }) {
      content.style.zoom = String(zoom)
      if (index === currentSheet) return
      const sheet = sheets[index]
      currentSheet = index
      content.replaceChildren()
      container.scrollLeft = 0
      container.scrollTop = 0
      const visuals = (drawings.get(sheet.name) ?? [])
        .map((item) => renderDrawing(sheet, item))
        .filter((item) => item !== undefined)
      metadata.truncated =
        sheet.rowCount > MAX_ROWS || sheet.columnCount > MAX_COLUMNS
      if (!sheet.actualRowCount) {
        if (visuals.length) content.append(...visuals)
        else content.textContent = emptyLabel
        return
      }
      const table = document.createElement("table")
      const conditional = conditionalStyles(sheet)
      const formats = new Map<string, Intl.NumberFormat>()
      const merged = new Map<string, HTMLTableCellElement>()
      const heading = table.createTHead().insertRow()
      const corner = document.createElement("th")
      corner.style.cssText = "left:0;z-index:2;min-width:48px"
      heading.append(corner)
      const columns = Math.min(sheet.columnCount, MAX_COLUMNS)
      let width = 48
      for (let column = 1; column <= columns; column++) {
        const source = sheet.getColumn(column)
        // Excel stores widths in character units. Let the frame scroll
        // horizontally instead of squeezing all columns into the pane.
        const pixels = Math.max(
          96,
          Math.min(400, Math.round((source.width || 12) * 8) + 20)
        )
        const th = document.createElement("th")
        th.style.minWidth = pixels + "px"
        th.style.zIndex = "1"
        width += pixels
        th.scope = "col"
        th.textContent = source.letter
        heading.append(th)
      }
      table.style.minWidth = width + "px"
      const body = table.createTBody()
      for (
        let rowIndex = 1;
        rowIndex <= Math.min(sheet.rowCount, MAX_ROWS);
        rowIndex++
      ) {
        const row = sheet.getRow(rowIndex)
        const tr = body.insertRow()
        const th = document.createElement("th")
        th.scope = "row"
        th.style.cssText = "left:0;top:auto"
        th.textContent = String(rowIndex)
        tr.append(th)
        for (let column = 1; column <= columns; column++) {
          const cell = row.getCell(column)
          if (cell.isMerged && cell.master.address !== cell.address) {
            // Count only cells inside the bounded preview, even for merges
            // that extend beyond the last displayed row or column.
            const master = merged.get(cell.master.address)
            if (master) {
              if (Number(cell.master.row) === rowIndex) master.colSpan++
              if (Number(cell.master.col) === column) master.rowSpan++
              continue
            }
          }
          const td = tr.insertCell()
          if (cell.isMerged) merged.set(cell.address, td)
          const value = cell.value
          td.textContent = cellText(value, cell.numFmt, formats)
          const scalar =
            value && typeof value === "object" && "result" in value
              ? value.result
              : value
          if (
            typeof scalar === "number" ||
            scalar instanceof Date ||
            /^\S{1,32}$/.test(td.textContent)
          ) {
            td.style.whiteSpace = "nowrap"
          }
          td.style.color = color(cell.font?.color?.argb)
          td.style.fontWeight = cell.font?.bold ? "700" : "400"
          td.style.fontStyle = cell.font?.italic ? "italic" : "normal"
          const alignment = cell.alignment?.horizontal
          if (alignment && ["left", "center", "right"].includes(alignment))
            td.style.textAlign = alignment
          const fill = cell.fill
          if (fill?.type === "pattern" && fill.pattern === "solid")
            td.style.backgroundColor = color(fill.fgColor?.argb)
          const style = conditional.get((rowIndex - 1) * MAX_COLUMNS + column)
          if (style) Object.assign(td.style, style)
        }
      }
      content.append(table, ...visuals)
    },
    destroy() {
      container.style.height = previousHeight
      container.style.padding = previousPadding
      content.remove()
    },
  }
}
