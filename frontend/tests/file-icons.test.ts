import { expect, test } from "bun:test"

import { PREVIEW_MIME_TYPES } from "@/lib/agent-artifacts"
import { fileIconName } from "@/lib/file-icons"

const sheet = await Bun.file(
  new URL("../public/file-icons.svg", import.meta.url)
).text()

test.each([
  ["report.PDF", "pdf"],
  ["report.docx", "word"],
  ["slides.PPT", "powerpoint"],
  ["a.b/data.XLS", "excel"],
  ["data.xlsm", "excel"],
  ["data.tsv", "table"],
  ["notes.md", "text"],
  ["photo.webp", "image"],
  ["archive.tar.gz", "archive"],
  ["demo.key", "slides"],
  ["film.mov", "video"],
  ["sound.mp3", "audio"],
  ["model.glb", "model"],
  ["draft.fig", "figma"],
  ["example.py", "code"],
  ["page.htm", "html"],
  ["folder.txt/no-extension", "file"],
  ["unknown.bin", "file"],
  ["filename.constructor", "file"],
  ["__proto__", "file"],
])("matches %s to an existing file icon", (filename, icon) => {
  expect(fileIconName(filename)).toBe(icon)
  expect(sheet).toContain(`<symbol id="${icon}"`)
})

test("all preview formats have a dedicated file type", () => {
  for (const extension of Object.keys(PREVIEW_MIME_TYPES)) {
    const icon = fileIconName(`example.${extension}`)
    expect(icon).not.toBe("file")
    expect(sheet).toContain(`<symbol id="${icon}"`)
  }
})

test("MIME types fill in missing information without overriding extensions", () => {
  expect(fileIconName("mod.ts", { contentType: "video/mp2t" })).toBe("code")
  expect(fileIconName("scan", { contentType: "IMAGE/JPEG" })).toBe("image")
  expect(
    fileIconName("table", { contentType: "text/csv; charset=utf-8" })
  ).toBe("table")
  expect(fileIconName("memo", { contentType: "text/plain" })).toBe("text")
})

test.each([
  ["src/main.py", "tree-python"],
  ["components\\card.tsx", "tree-react"],
  ["src/App.test.tsx", "tree-typescript-test"],
  ["lib/package.json", "tree-npm"],
  ["config/.env.local", "tree-text"],
  ["docs/AGENTS.md", "tree-agents"],
  ["reports/plan.pptx", "powerpoint"],
  ["untitled", "file"],
])("matches %s in the project file list", (filename, icon) => {
  expect(fileIconName(filename, { project: true })).toBe(icon)
  expect(sheet).toContain(`<symbol id="${icon}"`)
})
