/* @jsxImportSource react */
import { expect, test } from "bun:test"
import JSZip from "jszip"

import {
  openArchive,
  validateOfficeArchive,
} from "@/components/agents/artifacts/preview-runtime/archive"
import { openDelimited } from "@/components/agents/artifacts/preview-runtime/delimited"

const bytes = (text: string) => new TextEncoder().encode(text).buffer

test("CSV preserves quoted commas, newlines, escaped quotes and literal formulas", () => {
  const container = document.createElement("div")
  const viewer = openDelimited(
    container,
    bytes(
      '\uFEFF序号,备注,合计,空列\r\n001,"a,b\r\n""line""",=1+2,\r\n002,<img src=x>,3,""\r\n'
    ),
    "csv"
  )
  expect(container.querySelector("th")?.textContent).toBe("序号")
  expect(
    Array.from(container.querySelectorAll("td"), (cell) => cell.textContent)
  ).toEqual(["001", 'a,b\r\n"line"', "=1+2", "", "002", "<img src=x>", "3", ""])
  expect(container.querySelector("img")).toBeNull()
  expect(viewer.metadata.truncated).toBe(false)
  viewer.render({ page: 1, sheet: 0, zoom: 1.5 })
  expect(container.querySelector("table")?.style.zoom).toBe("1.5")
  viewer.destroy()
  expect(container.childElementCount).toBe(0)
})

test("TSV preserves tabs in quoted fields and empty trailing cells", () => {
  const container = document.createElement("div")
  openDelimited(container, bytes('a\tb\tc\r"x\ty"\tx,y\t'), "tsv")
  expect(
    Array.from(container.querySelectorAll("td"), (cell) => cell.textContent)
  ).toEqual(["x\ty", "x,y", ""])
})

test("delimited previews bound rows and columns and allow wide tables to scroll", () => {
  const container = document.createElement("div")
  const wide = openDelimited(
    container,
    bytes("x,".repeat(50) + "extra\nend"),
    "csv"
  )
  expect(wide.metadata.truncated).toBe(true)
  expect(container.querySelectorAll("th")).toHaveLength(50)
  expect(container.querySelector("table")?.style.minWidth).toBe("4800px")
  expect(container.textContent).not.toContain("extra")
  expect(container.textContent).toContain("end")
  wide.destroy()
  const tall = openDelimited(
    container,
    bytes("line\n".repeat(501) + "extra"),
    "csv"
  )
  expect(tall.metadata.truncated).toBe(true)
  expect(container.querySelectorAll("tr")).toHaveLength(501)
  expect(container.textContent).not.toContain("extra")
  tall.destroy()
  const exact = openDelimited(container, bytes("line\n".repeat(501)), "csv")
  expect(exact.metadata.truncated).toBe(false)
})

test("malformed CSV reports an error without mounting a partial table", () => {
  const container = document.createElement("div")
  for (const invalid of ['a\n"bad', 'a,b"c', '"a"b,c']) {
    expect(() => openDelimited(container, bytes(invalid), "csv")).toThrow()
    expect(container.childElementCount).toBe(0)
  }
})

test("ZIP lists nested files, empty folders and sizes using only the directory", async () => {
  const archive = new JSZip()
  archive.file("reports/中文/a.txt", "original", { createFolders: false })
  archive.file("reports/中文/<img>.txt", "b")
  archive.folder("empty")
  const data = await archive.generateAsync({
    type: "arraybuffer",
    compression: "DEFLATE",
  })
  const view = new DataView(data)
  const directory = view.getUint32(data.byteLength - 6, true)
  new Uint8Array(data, 0, directory).fill(0)
  const container = document.createElement("div")
  const viewer = openArchive(container, data)
  expect(viewer.metadata.fileCount).toBe(2)
  expect(
    Array.from(
      container.querySelectorAll("summary"),
      (node) => node.textContent
    )
  ).toEqual(["reports", "中文", "empty"])
  expect(container.querySelector("details details span")?.textContent).toBe(
    "a.txt"
  )
  expect(container.querySelector("small")?.textContent).toBe("8 B")
  expect(container.textContent).toContain("<img>.txt")
  expect(container.querySelector("img")).toBeNull()
  viewer.render({ page: 1, sheet: 0, zoom: 1.25 })
  expect(container.querySelector<HTMLElement>(".archive")?.style.zoom).toBe(
    "1.25"
  )
  viewer.destroy()
  expect(container.childElementCount).toBe(0)
})

test("ZIP accepts empty directories but Office requires a nonempty archive", async () => {
  const empty = await new JSZip().generateAsync({ type: "arraybuffer" })
  const container = document.createElement("div")
  expect(openArchive(container, empty).metadata.fileCount).toBe(0)
  expect(() => validateOfficeArchive(empty)).toThrow()
})

test("ZIP rejects malformed and excessive directories, Office also bounds expansion", async () => {
  const container = document.createElement("div")
  const archive = new JSZip().file("a.txt", "x")
  const data = await archive.generateAsync({ type: "arraybuffer" })
  const view = new DataView(data)
  const directory = view.getUint32(data.byteLength - 6, true)
  expect(() => validateOfficeArchive(data)).not.toThrow()
  view.setUint32(directory + 24, 32 * 1024 * 1024, true)
  expect(() => validateOfficeArchive(data)).toThrow()
  expect(openArchive(container, data).metadata.fileCount).toBe(1)
  view.setUint16(directory + 28, 65000, true)
  expect(() => openArchive(container, data)).toThrow()
  view.setUint16(data.byteLength - 12, 2501, true)
  view.setUint16(data.byteLength - 14, 2501, true)
  expect(() => openArchive(container, data)).toThrow()
  expect(() => openArchive(container, bytes("no zip"))).toThrow()
  const deep = new JSZip().file("a/".repeat(33) + "file", "x", {
    createFolders: false,
  })
  const nested = await deep.generateAsync({ type: "arraybuffer" })
  expect(() => openArchive(container, nested)).toThrow()
})
