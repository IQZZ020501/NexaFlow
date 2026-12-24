import type { Viewer } from "../preview-protocol"
import { MAX_COLUMNS, MAX_ROWS } from "./spreadsheet-formatting"

export function openDelimited(
  container: HTMLElement,
  bytes: ArrayBuffer,
  format: "csv" | "tsv"
): Viewer {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  const separator = format === "csv" ? "," : "\t"
  const table = document.createElement("table")
  const head = table.createTHead()
  const body = table.createTBody()
  let cursor = 0
  let rows = 0
  let columns = 0

  // Scan a field at a time so embedded line breaks are preserved and wide
  // records don't allocate cells outside the preview.
  while (cursor < text.length && rows < MAX_ROWS) {
    const row = (rows === 0 ? head : body).insertRow()
    let column = 0
    for (;;) {
      const quoted = text[cursor] === '"'
      if (quoted) cursor++
      const start = cursor
      if (quoted) {
        for (;;) {
          cursor = text.indexOf('"', cursor)
          if (cursor < 0) throw new Error("Unclosed quoted field")
          if (text[cursor + 1] !== '"') break
          cursor += 2
        }
      } else {
        while (
          cursor < text.length &&
          text[cursor] !== separator &&
          text[cursor] !== "\n" &&
          text[cursor] !== "\r"
        ) {
          if (text[cursor] === '"') throw new Error("Unexpected quote")
          cursor++
        }
      }
      if (column++ < MAX_COLUMNS) {
        const value = text.slice(start, cursor)
        const cell = document.createElement(rows === 0 ? "th" : "td")
        if (rows === 0) cell.scope = "col"
        cell.textContent = quoted ? value.replaceAll('""', '"') : value
        row.append(cell)
      }
      if (quoted) cursor++
      if (cursor === text.length) break
      const delimiter = text[cursor++]
      if (delimiter === separator) continue
      if (delimiter !== "\r" && delimiter !== "\n")
        throw new Error("Unexpected text after quoted field")
      if (delimiter === "\r" && text[cursor] === "\n") cursor++
      break
    }
    columns = Math.max(columns, column)
    rows++
  }
  table.style.minWidth = Math.min(columns, MAX_COLUMNS) * 96 + "px"
  container.classList.add("workbook")
  container.append(table)
  return {
    metadata: {
      pageCount: 0,
      sheets: [],
      truncated: cursor < text.length || columns > MAX_COLUMNS,
    },
    render({ zoom }) {
      table.style.zoom = String(zoom)
    },
    destroy() {
      table.remove()
      container.classList.remove("workbook")
    },
  }
}
