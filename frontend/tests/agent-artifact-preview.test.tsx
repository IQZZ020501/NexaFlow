/* @jsxImportSource react */
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { act, useState, type ReactElement, type ReactNode } from "react"

import {
  AgentArtifactPreviewPanel,
  AgentArtifactPreviews,
} from "@/components/agents/artifacts/agent-artifact-previews"
import {
  AgentArtifactPreviewContext,
  useAgentArtifactPreview,
} from "@/components/agents/artifacts/agent-artifact-preview-context"
import { AgentAnswer } from "@/components/agents/agent-source-references"
import { useLanguage } from "@/contexts/language-provider"
import {
  previewArtifactsForEvents,
  separateArtifactDownloads,
  htmlPreviewDocument,
  MAX_PREVIEW_BYTES,
  PREVIEW_MIME_TYPES,
  matchesPreviewType,
  type ArtifactEvent,
} from "@/lib/agent-artifacts"
import {
  cleanup,
  fireEvent,
  renderPage as renderWithLanguage,
  screen,
  waitFor,
  withFetch,
  within,
} from "./helpers/dom"
import {
  filePreviewDocument,
  validateOfficeArchive,
} from "@/components/agents/artifacts/preview-protocol"
import { openMarkdown } from "@/components/agents/artifacts/preview-runtime/markdown"
import { openSpreadsheet } from "@/components/agents/artifacts/preview-runtime/spreadsheet"
import { renderDrawing } from "@/components/agents/artifacts/preview-runtime/spreadsheet-drawings"
import ExcelJS from "exceljs"
import JSZip from "jszip"

function PreviewWorkspace({
  children,
  scope = "conversation-1",
}: {
  children: ReactNode
  scope?: string
}) {
  const preview = useAgentArtifactPreview(scope)
  return (
    <AgentArtifactPreviewContext value={preview}>
      <section>{children}</section>
      <AgentArtifactPreviewPanel />
    </AgentArtifactPreviewContext>
  )
}

function renderPage(ui: ReactElement) {
  return renderWithLanguage(<PreviewWorkspace>{ui}</PreviewWorkspace>)
}

const originalFetch = globalThis.fetch
beforeEach(() => {
  const testWindow = window as unknown as {
    happyDOM: {
      setURL: (url: string) => void
      settings: { handleDisabledFileLoadingAsSuccess: boolean }
    }
  }
  testWindow.happyDOM.setURL("https://nexaflow.example/")
  testWindow.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true
})
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

test("uses the matching decorative icon for each generated file in a bundle", async () => {
  const files = [
    ["report.PDF", "pdf"],
    ["plan.docx", "word"],
    ["sales.xlsx", "excel"],
    ["slides.pptx", "powerpoint"],
    ["dashboard.html", "html"],
    ["index.HTM", "html"],
    ["report.MD", "text"],
    ["notes.markdown", "text"],
    ["readme.txt", "text"],
    ["events.log", "text"],
    ["totals.csv", "table"],
    ["totals.tsv", "table"],
    ["data.json", "code"],
    ["rows.jsonl", "code"],
    ["photo.jpeg", "image"],
    ["logo.svg", "image"],
    ["flow.mermaid", "code"],
    ["bundle.zip", "archive"],
    ["settings.yml", "code"],
    ["query.sql", "code"],
    ["run.sh", "code"],
    ["main.go", "code"],
  ] as const
  renderPage(
    <AgentArtifactPreviews
      events={[
        {
          tool_name: "bash",
          status: "succeeded",
          output: {
            artifacts: files.map(([filename], index) => ({
              filename,
              download_url: `/api/v1/artifacts/file-${index}`,
            })),
          },
        },
      ]}
    />
  )
  for (const [filename, icon] of files) {
    const button = await screen.findByRole("button", {
      name: `预览文件：${filename}`,
    })
    const shape = button.querySelector("use")
    expect(shape?.getAttribute("href")).toBe(`/file-icons.svg#${icon}`)
    expect(shape?.closest("svg")?.getAttribute("aria-hidden")).toBe("true")
  }
})

test.each([
  ["md", "create_artifact"],
  ["pdf", "pdf_skill"],
  ["docx", "documents_skill"],
  ["xlsx", "spreadsheets_skill"],
  ["pptx", "pptx_skill"],
] as const)(
  "opens %s in the right panel only on request, with a scoped byte transfer",
  async (format, tool) => {
    let loads = 0
    withFetch(() => {
      loads++
      return new Response("fixture", {
        headers: {
          "Content-Type":
            format === "md"
              ? "text/markdown; charset=utf-8"
              : PREVIEW_MIME_TYPES[format],
        },
      })
    })
    renderPage(
      <AgentArtifactPreviews
        events={[
          {
            tool_name: tool,
            status: "succeeded",
            output: {
              filename: `report.${format}`,
              download_url: "/api/v1/artifacts/file-token",
            },
          },
        ]}
      />
    )
    expect(loads).toBe(0)
    fireEvent.click(
      screen.getByRole("button", { name: `预览文件：report.${format}` })
    )
    const frame = (await screen.findByTitle(
      `文件预览：report.${format}`
    )) as HTMLIFrameElement
    expect(
      screen
        .getByRole("complementary", {
          name: `文件预览：report.${format}`,
        })
        .contains(frame)
    ).toBe(true)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(frame.srcdoc).not.toContain("file-token")
    await act(async () => {})
    const channel = /data-channel="([^"]+)"/.exec(frame.srcdoc)![1]
    const send = spyOn(frame.contentWindow!, "postMessage").mockImplementation(
      () => {}
    )
    const receive = (
      type: string,
      overrides: Record<string, unknown> = {},
      source: Window | null = frame.contentWindow
    ) => {
      act(() => {
        window.dispatchEvent(
          new window.MessageEvent("message", {
            source,
            origin: "null",
            data: { channel, type, ...overrides },
          })
        )
      })
    }
    receive("ready", { channel: "wrong-channel" })
    receive("ready", {}, window)
    expect(send).not.toHaveBeenCalled()
    receive("ready")
    receive("ready")
    expect(send).toHaveBeenCalledTimes(1)
    const message = send.mock.calls[0][0] as {
      bytes: ArrayBuffer
      format: string
    }
    expect(message.format).toBe(format)
    expect(new TextDecoder().decode(message.bytes)).toBe("fixture")
    expect(JSON.stringify(message)).not.toContain("file-token")
    receive("rendered", {
      metadata: {
        pageCount: 2,
        sheets: ["Summary", "Detail"],
        truncated: true,
      },
    })
    await screen.findByText("1 / 2")
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    expect(screen.getByText("2 / 2")).toBeTruthy()
    fireEvent.change(screen.getByLabelText("选择工作表"), {
      target: { value: "1" },
    })
    fireEvent.click(screen.getByRole("button", { name: "放大" }))
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "position",
      position: { page: 2, sheet: 1, zoom: 1.25 },
    })
    fireEvent.click(screen.getByRole("button", { name: "重置缩放" }))
    expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
      type: "position",
      position: { page: 2, sheet: 1, zoom: 1 },
    })
    expect(screen.getByTitle(`文件预览：report.${format}`) === frame).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
    expect(document.querySelector("iframe")).toBeNull()
    expect(loads).toBe(1)
    send.mockRestore()
  }
)

test("the isolated viewer uses thin scrollbars for documents and nested tables", () => {
  const doc = filePreviewDocument("https://app.example", "channel-123")
  expect(doc).toMatch(/\*\s*\{[^}]*scrollbar-width:\s*thin/)
})

test("viewer CSP allows only its bundled assets and rejects invalid channels", () => {
  const doc = filePreviewDocument("https://app.example", "channel-123")
  expect(doc).toContain("connect-src https://app.example/file-preview/ blob:")
  expect(doc).toContain("default-src 'none'")
  expect(doc).toContain("frame-src 'none'")
  expect(doc).not.toContain("'unsafe-eval'")
  expect(doc).not.toContain("allow-same-origin")
  expect(() =>
    filePreviewDocument("https://app.example", '"><script>')
  ).toThrow()
})

test("renders Markdown with tables and code but no active HTML, links or images", () => {
  const container = document.createElement("div")
  const bytes = new TextEncoder().encode(
    [
      "# 周报",
      "",
      "| 状态 |",
      "| --- |",
      "| **完成** |",
      "",
      "```js",
      "const a = 1",
      "```",
      "",
      "[参考](https://example.org) ![插图](https://example.org/diagram.png)",
      "",
      "<script>window.injected = true</script>",
    ].join("\n")
  )
  let viewer!: ReturnType<typeof openMarkdown>
  act(() => {
    viewer = openMarkdown(container, bytes.buffer)
  })
  expect(container.querySelector("h1")?.textContent).toBe("周报")
  expect(container.querySelector("td strong")?.textContent).toBe("完成")
  expect(container.querySelector("pre code")?.textContent).toContain(
    "const a = 1"
  )
  expect(container.textContent).toContain("参考 插图")
  expect(container.querySelector("script, a, img")).toBeNull()
  viewer.render({ page: 1, sheet: 0, zoom: 1.25 })
  expect(container.querySelector("article")?.style.zoom).toBe("1.25")
  act(() => viewer.destroy())
  expect(container.childElementCount).toBe(0)
  expect(() => openMarkdown(container, new Uint8Array([0xff]).buffer)).toThrow()
})

test("Office archive guard rejects excessive expansion, encryption and malformed packages", async () => {
  const workbook = new ExcelJS.Workbook()
  workbook.addWorksheet("Sheet1").addRow(["Test"])
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer()).buffer
  expect(() => validateOfficeArchive(bytes)).not.toThrow()
  expect(() => validateOfficeArchive(new ArrayBuffer(2))).toThrow()
  const oversized = bytes.slice(0)
  const view = new DataView(oversized)
  const directory = view.getUint32(oversized.byteLength - 6, true)
  view.setUint32(directory + 24, 64 * 1024 * 1024, true)
  expect(() => validateOfficeArchive(oversized)).toThrow()
  const encrypted = bytes.slice(0)
  new DataView(encrypted).setUint16(directory + 8, 1, true)
  expect(() => validateOfficeArchive(encrypted)).toThrow()
})

test("renders worksheet values as text, uses cached formulas, switches sheets and bounds the table", async () => {
  const workbook = new ExcelJS.Workbook()
  const first = workbook.addWorksheet("Summary")
  first.addRow([
    "<script>window.injected=1</script>",
    { formula: "1+2", result: 3 },
  ])
  first.getCell("A501").value = "Employee 500"
  first.getCell("A502").value = "Beyond preview"
  workbook.addWorksheet("Detail").addRow(["Second sheet"])
  workbook.addWorksheet("Private", { state: "hidden" }).addRow(["Hidden"])
  const container = document.createElement("div")
  const viewer = await openSpreadsheet(
    container,
    new Uint8Array(await workbook.xlsx.writeBuffer()).buffer,
    "Empty"
  )
  viewer.render({ page: 1, sheet: 0, zoom: 1 })
  expect(viewer.metadata.sheets).toEqual(["Summary", "Detail"])
  expect(container.querySelector("script")).toBeNull()
  expect(container.textContent).toContain("<script>")
  expect(
    container.querySelector("tbody tr td:nth-of-type(2)")?.textContent
  ).toBe("3")
  expect(container.querySelectorAll("tbody tr")).toHaveLength(501)
  expect(container.textContent).toContain("Employee 500")
  expect(container.textContent).not.toContain("Beyond preview")
  expect(viewer.metadata.truncated).toBe(true)
  viewer.render({ page: 1, sheet: 1, zoom: 1.25 })
  expect(container.textContent).toContain("Second sheet")
  expect(viewer.metadata.truncated).toBe(false)
  viewer.destroy()
  expect(container.childElementCount).toBe(0)
})

test("keeps wide worksheet columns, merged cells and numeric values readable", async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet("Employees")
  sheet.getColumn(1).width = 28
  sheet.mergeCells("A1:P2")
  sheet.getCell("A1").value = "Annual report"
  sheet.getCell("A3").value = "EMP0001"
  sheet.getCell("B3").value = new Date("2024-01-01")
  sheet.getCell("C3").value = { formula: "1/8", result: 0.125 }
  sheet.views = [{ showGridLines: false }]
  sheet.getCell("C3").numFmt = "0.0%"
  sheet.getCell("C3").font = { size: 19 }
  sheet.getRow(3).height = 38
  sheet.getCell("P3").value = 691701.1
  sheet.getCell("P3").numFmt = "#,##0.00"
  const container = document.createElement("div")
  const viewer = await openSpreadsheet(
    container,
    new Uint8Array(await workbook.xlsx.writeBuffer()).buffer,
    "Empty"
  )
  viewer.render({ page: 1, sheet: 0, zoom: 1 })
  const table = container.querySelector("table")!
  expect(parseInt(table.style.minWidth)).toBeGreaterThan(1200)
  expect(table.querySelector("td")!.colSpan).toBe(16)
  expect(table.querySelector("td")!.rowSpan).toBe(2)
  expect(table.querySelectorAll("tbody td")).toHaveLength(17)
  expect(table.textContent).toContain("2024-01-01")
  expect(table.textContent).toContain("12.5%")
  const row = table.querySelector<HTMLTableRowElement>("tbody tr:last-child")!
  expect(row.style.height).toBe("38pt")
  expect(row.querySelectorAll("td")[2].style.fontSize).toBe("19pt")
  expect(row.querySelectorAll("td")[2].style.border).toContain("none")
  expect(table.textContent).toContain("691,701.10")
  expect(
    table
      .querySelector("tbody tr:last-child td:last-child")!
      .getAttribute("style")
  ).toContain("nowrap")
  viewer.destroy()
})

test("dashboard charts read bounded cached values only on visible sheets in this file", () => {
  const book = new ExcelJS.Workbook()
  const summary = book.addWorksheet("概览")
  const detail = book.addWorksheet("门店'明细")
  detail.getCell("A2").value = "滨江"
  detail.getCell("B2").value = { formula: "2*3", result: 6 }
  const chart = (name: string) =>
    new DOMParser().parseFromString(
      `<chart><barChart><ser><cat><f>'${name}'!$A$2</f></cat><val><f>'${name}'!$B$2</f></val></ser></barChart></chart>`,
      "application/xml"
    )
  const local = chart("门店''明细")
  const drawing = renderDrawing(summary, local)
  expect(drawing?.querySelector("meter")?.getAttribute("value")).toBe("6")
  expect(drawing?.textContent).toContain("滨江")
  expect(
    renderDrawing(summary, chart("[Other.xlsx]门店''明细"))
  ).toBeUndefined()
  detail.state = "hidden"
  expect(renderDrawing(summary, local)).toBeUndefined()
  detail.state = "veryHidden"
  expect(renderDrawing(summary, local)).toBeUndefined()
})

test("shows single-series pies using only local worksheet values", async () => {
  const archive = await JSZip.loadAsync(
    await Bun.file(
      new URL("./fixtures/openpyxl-chart.xlsx", import.meta.url)
    ).arrayBuffer()
  )
  const path = "xl/charts/chart1.xml"
  const worksheet = "xl/worksheets/sheet1.xml"
  archive.file(
    worksheet,
    (await archive.file(worksheet)!.async("string")).replace(
      "<f>SUM(B2:B2)</f><v></v>",
      "<f>10-B2</f><v>3</v>"
    )
  )
  const chart = (await archive.file(path)!.async("string"))
    .replaceAll("barChart", "pieChart")
    .replace("$B$2", "$B$2:$B$3")
    .replace(
      "<val>",
      "<cat><strRef><f>'Summary'!$A$2:$A$3</f></strRef></cat><val>"
    )
  for (const external of [false, true]) {
    archive.file(path, external ? chart.replaceAll("Summary", "Other") : chart)
    const container = document.createElement("div")
    const viewer = await openSpreadsheet(
      container,
      await archive.generateAsync({ type: "arraybuffer" }),
      "Empty"
    )
    viewer.render({ page: 1, sheet: 0, zoom: 1 })
    expect(container.querySelectorAll("figure li")).toHaveLength(
      external ? 0 : 2
    )
    if (!external) {
      expect(container.querySelector("figure li")!.textContent).toContain(
        "00123"
      )
      expect(container.querySelector("figure li")!.textContent).toContain("70%")
      expect(container.querySelector("figure meter")).toBeNull()
    }
    viewer.destroy()
  }
})

test("renders bounded numeric conditional formats and ignores unsupported expressions", async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet("Metrics")
  sheet.addRows([
    [1, 10, 5],
    [2, 20, 20],
  ])
  sheet.addConditionalFormatting({
    ref: "B1:B2",
    rules: [
      {
        type: "colorScale",
        priority: 1,
        cfvo: [{ type: "min" }, { type: "max" }],
        color: [{ argb: "FFFF0000" }, { argb: "FF0000FF" }],
      },
    ],
  })
  sheet.addConditionalFormatting({
    ref: "C1:C2",
    rules: [
      {
        type: "dataBar",
        priority: 2,
        cfvo: [{ type: "num", value: 0 }, { type: "max" }],
        color: { argb: "FF224488" },
      } as ExcelJS.DataBarRuleType,
    ],
  })
  sheet.addConditionalFormatting({
    ref: "A1:A2",
    rules: [
      {
        type: "expression",
        priority: 3,
        formulae: ["$B1>=20"],
        style: { font: { bold: true } },
      },
      {
        type: "expression",
        priority: 4,
        formulae: ["OTHER!A1>0"],
        style: { font: { italic: true } },
      },
    ],
  })
  const container = document.createElement("div")
  const viewer = await openSpreadsheet(
    container,
    new Uint8Array(await workbook.xlsx.writeBuffer()).buffer,
    "Empty"
  )
  viewer.render({ page: 1, sheet: 0, zoom: 1 })
  const cells = container.querySelectorAll("td")
  expect(cells[1].style.backgroundColor).not.toBe("")
  expect(cells[1].style.backgroundColor).not.toBe(
    cells[4].style.backgroundColor
  )
  expect(cells[2].getAttribute("style")).toContain("linear-gradient")
  expect(cells[0].style.fontWeight).toBe("400")
  expect(cells[3].style.fontWeight).toBe("700")
  expect(cells[3].style.fontStyle).toBe("normal")
  viewer.destroy()
})

test("previews openpyxl workbooks containing charts without modifying the source bytes", async () => {
  // openpyxl uses the valid default spreadsheetDrawing namespace; ExcelJS's
  // drawing parser expects the literal xdr: prefix and otherwise fails to load.
  const bytes = await Bun.file(
    new URL("./fixtures/openpyxl-chart.xlsx", import.meta.url)
  ).arrayBuffer()
  const original = bytes.slice(0)
  validateOfficeArchive(bytes)
  const container = document.createElement("div")
  const viewer = await openSpreadsheet(container, bytes, "Empty")
  viewer.render({ page: 1, sheet: 0, zoom: 1 })
  expect(viewer.metadata.sheets).toEqual(["Summary"])
  expect(container.querySelector("figure meter")?.getAttribute("value")).toBe(
    "7"
  )
  expect(container.querySelectorAll("tbody tr")).toHaveLength(3)
  expect(container.querySelector("tbody tr:nth-child(2) td")?.textContent).toBe(
    "00123"
  )
  expect(
    container.querySelector("tbody tr:nth-child(2) td:nth-of-type(2)")
      ?.textContent
  ).toBe("7")
  expect(new Uint8Array(bytes)).toEqual(new Uint8Array(original))
  viewer.destroy()
})

test("previews cell values in workbooks with images and comments", async () => {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet("Notes")
  sheet.getCell("A1").value = "00123"
  sheet.getCell("A1").note = "Source comment"
  sheet.getCell("B1").value = { formula: "1+2", result: 3 }
  const imageId = workbook.addImage({
    base64:
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDVkAAAAASUVORK5CYII=",
    extension: "png",
  })
  sheet.addImage(imageId, "D1:E2")
  const bytes = new Uint8Array(await workbook.xlsx.writeBuffer()).buffer
  const container = document.createElement("div")
  const viewer = await openSpreadsheet(container, bytes, "Empty")
  viewer.render({ page: 1, sheet: 0, zoom: 1 })
  expect(container.querySelector("tbody tr td")?.textContent).toBe("00123")
  expect(container.querySelector("img")?.getAttribute("src")).toStartWith(
    "data:image/png;base64,"
  )
  expect(
    container.querySelector("tbody tr td:nth-of-type(2)")?.textContent
  ).toBe("3")
  viewer.destroy()
})

const file = {
  filename: "page.html",
  download_url: "/api/v1/artifacts/signed-token",
}
const event: ArtifactEvent = {
  tool_name: "create_artifact",
  status: "succeeded",
  output: file,
}
const html =
  "<!doctype html><html><head><style>body { color: red }</style></head><body><button onclick=\"this.textContent='done'\">Try</button></body></html>"
const htmlResponse = () =>
  new Response(html, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  })

test("selects only platform HTML files from successful file tools, including bundles", () => {
  const results = previewArtifactsForEvents([
    event,
    {
      ...event,
      tool_name: "bash",
      output: {
        artifacts: [
          file,
          { filename: "demo.HTM", download_url: "/api/v1/artifacts/other" },
          null,
        ],
      },
    },
    {
      ...event,
      tool_name: "run_skill_script",
      output: {
        artifacts: [{ ...file, download_url: "/api/v1/artifacts/rewrite" }],
      },
    },
    {
      ...event,
      output: {
        filename: "archive.bin",
        download_url: "/api/v1/artifacts/text",
      },
    },
    { ...event, status: "running" },
    { ...event, status: "failed" },
    {
      ...event,
      tool_name: "remote_mcp",
      output: { ...file, filename: "remote.html" },
    },
    { ...event, output: null },
    { ...event, output: "page.html" },
  ])
  expect(results).toEqual([
    {
      filename: "page.html",
      downloadUrl: "/api/v1/artifacts/rewrite",
      format: "html",
    },
    {
      filename: "demo.HTM",
      downloadUrl: "/api/v1/artifacts/other",
      format: "html",
    },
  ])
})

test("recognizes generated text, tables, images, diagrams and archives by extension", () => {
  const formats = [
    "txt",
    "log",
    "csv",
    "tsv",
    "json",
    "jsonl",
    "png",
    "jpg",
    "webp",
    "gif",
    "svg",
    "md",
    "py",
    "js",
    "ts",
    "java",
    "go",
    "rs",
    "cpp",
    "c",
    "h",
    "cs",
    "rb",
    "php",
    "swift",
    "kt",
    "jsx",
    "tsx",
    "vue",
    "css",
    "yaml",
    "toml",
    "ini",
    "xml",
    "sql",
    "sh",
    "ps1",
    "bat",
    "mmd",
    "zip",
  ] as const
  const extensions = [
    ...formats,
    "MARKDOWN",
    "JPEG",
    "yml",
    "mermaid",
    "exe",
    "mp4",
    "doc",
  ]
  const artifacts = extensions.map((ext) => ({
    filename: `sample.${ext}`,
    download_url: `/api/v1/artifacts/test-${ext}`,
  }))
  const files = previewArtifactsForEvents([
    { tool_name: "bash", status: "succeeded", output: { artifacts } },
  ])
  expect(files.map((item) => item.format)).toEqual([
    ...formats,
    "md",
    "jpg",
    "yaml",
    "mmd",
  ])
})

test("accepts historical type guesses only for their own source formats", () => {
  expect(matchesPreviewType("ts", "main.ts", "video/mp2t")).toBe(true)
  expect(
    matchesPreviewType(
      "mmd",
      "flow.mmd",
      "application/vnd.chipnuts.karaoke-mmd"
    )
  ).toBe(true)
  expect(
    matchesPreviewType("md", "notes.markdown", "application/octet-stream")
  ).toBe(true)
  expect(matchesPreviewType("ts", "main.ts", "text/html")).toBe(false)
  expect(matchesPreviewType("md", "notes.md", "application/octet-stream")).toBe(
    false
  )
  expect(
    matchesPreviewType("zip", "files.zip", "application/octet-stream")
  ).toBe(false)
  expect(matchesPreviewType("jpg", "photo.jpg", "image/svg+xml")).toBe(false)
})

test("keeps same-named paths separate and old versions immutable with stable identities", () => {
  const ids = [
    "23291174-58e4-42ad-9656-2ee0aad1328a",
    "1995b1ae-864c-478e-8736-8be80bc99c56",
    "d570e6ec-c271-431b-8f58-b39a95fca211",
  ]
  const files = ids.map((artifact_id, index) => ({
    tool_name: "bash",
    status: "succeeded",
    output: {
      artifacts: [
        {
          artifact_id,
          filename: "report.html",
          relative_path: index === 1 ? "b/report.html" : "a/report.html",
          download_url: `/api/v1/artifacts/expired-${index}`,
        },
      ],
    },
  }))
  const original = previewArtifactsForEvents([files[0]!])
  const latest = previewArtifactsForEvents(files)
  expect(latest.map((file) => file.relativePath)).toEqual([
    "a/report.html",
    "b/report.html",
  ])
  expect(latest[0]?.downloadUrl).toBe(`/api/v1/artifacts/${ids[2]}/content`)
  expect(original[0]?.downloadUrl).toBe(`/api/v1/artifacts/${ids[0]}/content`)
})

test("rejects external, ambiguous, or non-download URLs even when labeled HTML", () => {
  for (const url of [
    "https://evil.test/api/v1/artifacts/token",
    "//evil.test/page.html",
    "javascript:alert(1)",
    "/api/v1/artifacts/token/preview",
    "/api/v1/artifacts/../users",
    "/api/v1/artifacts/token?redirect=evil",
    "/api/v1/artifacts/",
    "/api/v1/artifacts/token#fragment",
  ]) {
    expect(
      previewArtifactsForEvents([
        { ...event, output: { ...file, download_url: url } },
      ])
    ).toEqual([])
  }
  expect(
    previewArtifactsForEvents([
      event,
      { ...event, output: { ...file, filename: "alias.html" } },
    ])
  ).toHaveLength(1)
})

test("places the restrictive CSP before all generated markup and anchors locally", () => {
  const doc = htmlPreviewDocument(
    '<script>window.x=1</script><meta http-equiv="Content-Security-Policy" content="default-src *">'
  )
  expect(doc.indexOf("default-src 'none'")).toBeLessThan(
    doc.indexOf("<script>")
  )
  for (const rule of [
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
    "form-action 'none'",
    "script-src 'unsafe-inline'",
  ])
    expect(doc).toContain(rule)
  expect(doc).toContain('<base href="about:srcdoc">')
  expect(doc).toContain('name="referrer" content="no-referrer"')
  expect(doc).not.toContain("unsafe-eval")
})

test("loads signed HTML without cookies and renders only in an opaque sandbox", async () => {
  let loads = 0
  withFetch((url, init) => {
    expect(url).toBe("/api/v1/artifacts/download")
    expect(init?.method).toBe("POST")
    expect(init?.credentials).toBe("omit")
    expect(JSON.parse(String(init?.body))).toEqual({ token: "signed-token" })
    loads++
    return htmlResponse()
  })
  renderPage(<AgentArtifactPreviews events={[event]} />)
  expect(document.querySelector("iframe")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  const frame = await screen.findByTitle("文件预览：page.html")
  expect(frame.tagName).toBe("IFRAME")
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
  expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer")
  expect(frame.getAttribute("srcdoc")).toContain(html)
  expect(frame.getAttribute("srcdoc")).not.toContain("signed-token")
  expect(document.querySelector("button[onclick]")).toBeNull()
  expect(
    within(screen.getByRole("complementary"))
      .getByRole("link", { name: "下载原文" })
      .getAttribute("download")
  ).toBe("")

  expect(
    screen.getByRole("complementary", { name: "文件预览：page.html" })
  ).toBeTruthy()
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(document.querySelector("[data-slot='dialog-overlay']")).toBeNull()
  for (const iframe of screen.getAllByTitle("文件预览：page.html"))
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts")
  fireEvent.click(screen.getByRole("button", { name: "关闭" }))
  await waitFor(() => expect(screen.queryByRole("complementary")).toBeNull())
  expect(document.querySelector("iframe")).toBeNull()
  expect(loads).toBe(1)
})

test("shows an expired page without mounting content, and keeps its download link", async () => {
  withFetch(() => new Response("not found", { status: 404 }))
  renderPage(<AgentArtifactPreviews events={[event]} />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  expect(
    await screen.findByText("文件已过期或不可用，请重新生成。")
  ).toBeTruthy()
  expect(document.querySelector("iframe")).toBeNull()
  expect(
    within(screen.getByRole("complementary")).getByRole("link", {
      name: "下载原文",
    })
  ).toBeTruthy()
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull()
})

test("switches between original HTML and preview without mounting markup or reloading", async () => {
  let loads = 0
  withFetch(() => {
    loads++
    return htmlResponse()
  })
  renderPage(<AgentArtifactPreviews events={[event]} />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  const frame = await screen.findByTitle("文件预览：page.html")
  const panel = within(screen.getByRole("complementary"))
  const source = panel.getByRole("button", { name: "源码" })
  fireEvent.click(source)
  expect(source.getAttribute("aria-pressed")).toBe("true")
  expect(frame.hidden).toBe(true)
  expect(document.querySelector("pre code")?.textContent).toBe(html)
  expect(document.querySelector("button[onclick]")).toBeNull()
  expect(panel.getByRole("button", { name: "复制源码" })).toBeTruthy()
  fireEvent.click(panel.getByRole("button", { name: "预览" }))
  expect(frame.hidden).toBe(false)
  expect(screen.getByTitle("文件预览：page.html") === frame).toBe(true)
  expect(loads).toBe(1)
})

function viewerMessage(
  frame: HTMLIFrameElement,
  type: string,
  metadata?: object
) {
  const channel = /data-channel="([^"]+)"/.exec(frame.srcdoc)![1]
  act(() => {
    window.dispatchEvent(
      new window.MessageEvent("message", {
        source: frame.contentWindow,
        origin: "null",
        data: { channel, type, metadata },
      })
    )
  })
}

test("shares the original text between source, copy and fallback without reloading", async () => {
  const source = 'name,value\n"unfinished,<img src=x>'
  let loads = 0
  withFetch(() => {
    loads++
    return new Response(source, {
      headers: { "Content-Type": "text/csv; charset=utf-8" },
    })
  })
  renderPage(
    <AgentArtifactPreviews
      events={[{ ...event, output: { ...file, filename: "data.csv" } }]}
    />
  )
  fireEvent.click(screen.getByRole("button", { name: "预览文件：data.csv" }))
  const frame = (await screen.findByTitle(
    "文件预览：data.csv"
  )) as HTMLIFrameElement
  expect(frame.srcdoc).not.toContain("unfinished")
  fireEvent.click(screen.getByRole("button", { name: "源码" }))
  expect(screen.getByLabelText("源码", { selector: "pre" }).textContent).toBe(
    source
  )
  expect(screen.getByRole("button", { name: "复制源码" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "预览" }))
  expect(screen.getByTitle("文件预览：data.csv")).toBe(frame)
  viewerMessage(frame, "ready")
  viewerMessage(frame, "failed")
  expect(screen.getByText("无法渲染预览，已显示原文。")).toBeTruthy()
  expect(document.querySelector("pre code")?.textContent).toBe(source)
  expect(document.querySelector("iframe, img[src=x]")).toBeNull()
  expect(loads).toBe(1)
})

test("shows the ZIP file count only for valid viewer metadata and offers no source mode", async () => {
  withFetch(
    () =>
      new Response("zip", { headers: { "Content-Type": "application/zip" } })
  )
  renderPage(
    <AgentArtifactPreviews
      events={[{ ...event, output: { ...file, filename: "data.zip" } }]}
    />
  )
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "预览文件：data.zip" }))
  })
  const frame = (await screen.findByTitle(
    "文件预览：data.zip"
  )) as HTMLIFrameElement
  viewerMessage(frame, "ready")
  const meta = { pageCount: 0, sheets: [], truncated: false }
  viewerMessage(frame, "rendered", { ...meta, fileCount: -1 })
  expect(screen.queryByText("文件数量：-1")).toBeNull()
  viewerMessage(frame, "rendered", { ...meta, fileCount: 5 })
  expect(screen.getByText("文件数量：5")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "源码" })).toBeNull()
})

test("rejects binary content with text extensions before preview or source display", async () => {
  for (const data of [new Uint8Array([0xff]), new Uint8Array([0, 65])]) {
    withFetch(
      () =>
        new Response(data, {
          headers: { "Content-Type": "application/octet-stream" },
        })
    )
    renderPage(
      <AgentArtifactPreviews
        events={[{ ...event, output: { ...file, filename: "main.ts" } }]}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "预览文件：main.ts" }))
    await screen.findByText("文件预览失败，可重试或下载原文件查看。")
    expect(document.querySelector("iframe, pre")).toBeNull()
    expect(screen.queryByRole("button", { name: "源码" })).toBeNull()
    cleanup()
  }
})

test("switches only within the selected answer and returns focus to the new card", async () => {
  const tokens: string[] = []
  withFetch((_url, init) => {
    tokens.push(JSON.parse(String(init?.body)).token)
    return htmlResponse()
  })
  const bundle = {
    ...event,
    tool_name: "bash",
    output: {
      artifacts: ["a", "b"].map((folder) => ({
        ...file,
        relative_path: `${folder}/page.html`,
        download_url: `/api/v1/artifacts/${folder}`,
      })),
    },
  }
  renderPage(
    <>
      <AgentArtifactPreviews
        events={[
          event,
          {
            ...event,
            output: {
              ...file,
              download_url: "/api/v1/artifacts/a",
              relative_path: "shared/page.html",
            },
          },
        ]}
      />
      <AgentArtifactPreviews events={[bundle]} />
    </>
  )
  const first = screen.getByRole("button", { name: "预览文件：a/page.html" })
  const second = screen.getByRole("button", { name: "预览文件：b/page.html" })
  fireEvent.click(first)
  await screen.findByTitle("文件预览：page.html")
  expect(
    screen
      .getByRole("button", { name: "预览文件：shared/page.html" })
      .getAttribute("aria-expanded")
  ).toBe("false")
  fireEvent.click(screen.getByRole("button", { name: "源码" }))
  fireEvent.pointerDown(screen.getByRole("button", { name: "切换预览文件" }), {
    button: 0,
    ctrlKey: false,
  })
  const items = await screen.findAllByRole("menuitem")
  expect(items.map((item) => item.textContent)).toEqual([
    "a/page.html",
    "b/page.html",
  ])
  expect(tokens).toEqual(["a"])
  fireEvent.click(items[1]!)
  await waitFor(() => expect(tokens).toEqual(["a", "b"]))
  expect(second.getAttribute("aria-expanded")).toBe("true")
  expect(first.getAttribute("aria-expanded")).toBe("false")
  expect((await screen.findByTitle("文件预览：page.html")).hidden).toBe(false)
  expect(document.querySelectorAll("iframe")).toHaveLength(1)
  fireEvent.click(screen.getByRole("button", { name: "关闭" }))
  await waitFor(() => expect(document.activeElement === second).toBe(true))
})

test("expands in place and restores the split width before closing on Escape", async () => {
  let loads = 0
  withFetch(() => {
    loads++
    return htmlResponse()
  })
  renderPage(<AgentArtifactPreviews events={[event]} />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  const frame = await screen.findByTitle("文件预览：page.html")
  const panel = screen.getByRole("complementary")
  const handle = screen.getByRole("separator", { name: "调整文件预览宽度" })
  fireEvent.keyDown(handle, { key: "ArrowRight" })
  const width = panel.style.getPropertyValue("--artifact-preview-width")
  fireEvent.click(screen.getByRole("button", { name: "展开预览" }))
  expect(
    screen.queryByRole("separator", { name: "调整文件预览宽度" })
  ).toBeNull()
  expect(panel.style.getPropertyValue("--artifact-preview-width")).toBe("100%")
  fireEvent.keyDown(screen.getByRole("button", { name: "恢复分栏" }), {
    key: "Escape",
  })
  expect(panel.style.getPropertyValue("--artifact-preview-width")).toBe(width)
  expect(screen.getByTitle("文件预览：page.html") === frame).toBe(true)
  expect(loads).toBe(1)
  fireEvent.keyDown(panel, { key: "Escape" })
  expect(screen.queryByRole("complementary")).toBeNull()
})

test("allows retry after a transient preview load failure", async () => {
  let loads = 0
  withFetch(() =>
    ++loads === 1
      ? new Response("unavailable", { status: 503 })
      : htmlResponse()
  )
  renderPage(<AgentArtifactPreviews events={[event]} />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  expect(
    await screen.findByText("文件预览失败，可重试或下载原文件查看。")
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  expect(await screen.findByTitle("文件预览：page.html")).toBeTruthy()
  expect(loads).toBe(2)
})

test("rejects mislabeled and oversized files before executing a preview", async () => {
  for (const response of [
    new Response(html, { headers: { "Content-Type": "text/plain" } }),
    new Response("x".repeat(MAX_PREVIEW_BYTES + 1), {
      headers: { "Content-Type": "text/html" },
    }),
  ]) {
    withFetch(() => response)
    renderPage(<AgentArtifactPreviews events={[event]} />)
    fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
    expect(
      await screen.findByText("文件预览失败，可重试或下载原文件查看。")
    ).toBeTruthy()
    expect(document.querySelector("iframe")).toBeNull()
    cleanup()
  }
})

test("removes delivery headings only when cards replace the entire section", () => {
  const link = "[page.html](/api/v1/artifacts/signed-token)"
  for (const title of ["交付文件", "交付檔案", "Deliverables", "生成的文件"]) {
    const content = `Done\n\n## ${title}\n\n- ${link}`
    expect(separateArtifactDownloads(content, [event]).body).toBe("Done")
    expect(
      separateArtifactDownloads(content + "\nNotes", [event]).body
    ).toContain(title)
  }
  expect(
    previewArtifactsForEvents([
      {
        tool_name: "bash",
        status: "failed",
        output: { exit_code: 1, artifacts: [file] },
      },
    ])
  ).toHaveLength(1)
})

test("preserves mixed download sections and fenced examples", () => {
  const code =
    "~~~md\n## 下载\n[page.html](/api/v1/artifacts/signed-token)\n~~~"
  const other = "[archive.zip](/api/v1/artifacts/zip)"
  const { body } = separateArtifactDownloads(
    "## 下载\n\n[page.html](/api/v1/artifacts/signed-token)\n" +
      other +
      "\n\n" +
      code,
    [event]
  )
  expect(body).toBe("## 下载\n\n" + other + "\n\n" + code)
})

test("shows measured PNG dimensions per image and distinguishes a missed target", async () => {
  const images = [
    { actual_size: "1024x1536", requested_size: "2048x1152" },
    { actual_size: "3840x2160", requested_size: "3840x2160" },
    { actual_size: "1312x1199", requested_size: "auto" },
    { actual_size: "bad", requested_size: "2048x1152" },
    {},
  ].map((metadata, index) => ({
    tool_name: "generate_image",
    status: "succeeded",
    output: {
      ...metadata,
      filename: "mountain.png",
      download_url: `/api/v1/artifacts/generated-${index}`,
      preview_url: `/api/v1/artifacts/generated-${index}/preview`,
    },
  }))
  function Answer() {
    const { t } = useLanguage()
    return (
      <AgentAnswer
        t={t}
        events={images}
        content={images
          .map(({ output }) => `![mountain](${output.preview_url})`)
          .join("\n\n")}
      />
    )
  }
  renderPage(<Answer />)
  expect(
    await screen.findAllByRole("button", { name: "预览：mountain" })
  ).toHaveLength(5)
  expect(
    screen.getByText("实际 1024×1536 像素，目标 2048×1152 像素")
  ).toBeTruthy()
  expect(screen.getByText("实际 3840×2160 像素")).toBeTruthy()
  expect(screen.getByText("实际 1312×1199 像素")).toBeTruthy()
  expect(screen.getAllByText(/实际 .*像素/)).toHaveLength(3)
})

test("shows file descriptions on cards without duplicate links or an empty download section", () => {
  function Answer() {
    const { t } = useLanguage()
    return (
      <AgentAnswer
        t={t}
        events={[event]}
        content={[
          "## 下载",
          "",
          "- [page.html](/api/v1/artifacts/signed-token) — 12 KB",
          "",
          "## 重新读取后的校验结果",
          "Saved 500 records.",
          "",
          "## 说明",
          "See [page.html](/api/v1/artifacts/signed-token) and [archive.zip](/api/v1/artifacts/zip).",
        ].join("\n")}
      />
    )
  }
  renderPage(<Answer />)
  expect(screen.queryByRole("heading", { name: "下载" })).toBeNull()
  const details = screen.getByText("重新读取后的校验结果").closest("details")!
  expect(details.open).toBe(false)
  expect(details.textContent).toContain("Saved 500 records.")
  expect(screen.getByRole("heading", { name: "说明" })).toBeTruthy()
  expect(
    screen.getByRole("button", { name: "预览文件：page.html" }).textContent
  ).toContain("12 KB")
  expect(screen.getByRole("link", { name: "archive.zip" })).toBeTruthy()
  expect(
    document.querySelectorAll('a[href="/api/v1/artifacts/signed-token"]')
  ).toHaveLength(1)
})

test("keeps the loaded frame stable while answer text streams and does not execute code fences", async () => {
  let loads = 0
  withFetch(() => {
    loads++
    return htmlResponse()
  })
  function StreamingAnswer() {
    const { t } = useLanguage()
    const [content, setContent] = useState("First")
    return (
      <>
        <button onClick={() => setContent("First second")}>append</button>
        <AgentAnswer content={content} events={[event]} t={t} />
      </>
    )
  }
  renderPage(<StreamingAnswer />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  const frame = await screen.findByTitle("文件预览：page.html")
  fireEvent.click(screen.getByText("append"))
  expect(screen.getByTitle("文件预览：page.html")).toBe(frame)
  expect(loads).toBe(1)
  cleanup()
  function CodeAnswer() {
    const { t } = useLanguage()
    return (
      <AgentAnswer content={"```html\n<script>alert(1)</script>\n```"} t={t} />
    )
  }
  renderPage(<CodeAnswer />)
  expect(document.querySelector("iframe")).toBeNull()
})

test("aborts an obsolete file request and ignores its late result after a rewrite", async () => {
  let finish: ((response: Response) => void) | undefined
  let signal: AbortSignal | undefined
  withFetch((_url, init) => {
    if (String(init?.body).includes("signed-token")) {
      signal = init?.signal ?? undefined
      return new Promise<Response>((resolve) => {
        finish = resolve
      })
    }
    return new Response("<h1>Updated</h1>", {
      headers: { "Content-Type": "text/html" },
    })
  })
  function RewritingPage() {
    const [rewritten, setRewritten] = useState(false)
    return (
      <>
        <button onClick={() => setRewritten(true)}>rewrite</button>
        <AgentArtifactPreviews
          events={[
            {
              ...event,
              output: rewritten
                ? { ...file, download_url: "/api/v1/artifacts/rewritten" }
                : file,
            },
          ]}
        />
      </>
    )
  }
  renderPage(<RewritingPage />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  fireEvent.click(screen.getByText("rewrite"))
  await waitFor(() => expect(signal?.aborted).toBe(true))
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  const frame = await screen.findByTitle("文件预览：page.html")
  finish?.(htmlResponse())
  await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain("Updated"))
})

test("shares a single non-modal preview across answers and leaves the composer usable", async () => {
  withFetch(() => htmlResponse())
  let sent = ""
  function Chat() {
    const [draft, setDraft] = useState("")
    return (
      <>
        <AgentArtifactPreviews events={[event]} />
        <AgentArtifactPreviews
          events={[
            {
              ...event,
              output: {
                filename: "other.html",
                download_url: "/api/v1/artifacts/other",
              },
            },
          ]}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault()
            sent = draft
          }}
        >
          <textarea
            aria-label="Question"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit">Send</button>
        </form>
      </>
    )
  }
  renderPage(<Chat />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  const firstFrame = await screen.findByTitle("文件预览：page.html")
  const input = screen.getByRole("textbox", { name: "Question" })
  input.focus()
  expect(document.activeElement).toBe(input)
  expect(input.closest("[aria-hidden='true'], [inert]")).toBeNull()
  fireEvent.change(input, { target: { value: "Make the heading bigger" } })
  fireEvent.click(screen.getByRole("button", { name: "Send" }))
  expect(sent).toBe("Make the heading bigger")
  expect(screen.getByTitle("文件预览：page.html")).toBe(firstFrame)
  const second = screen.getByRole("button", { name: "预览文件：other.html" })
  fireEvent.click(second)
  await screen.findByTitle("文件预览：other.html")
  expect(document.querySelectorAll("iframe")).toHaveLength(1)
  expect(screen.getAllByRole("complementary")).toHaveLength(1)
  expect(screen.queryByTitle("文件预览：page.html")).toBeNull()
  fireEvent.keyDown(screen.getByRole("heading", { name: "other.html" }), {
    key: "Escape",
  })
  // Avoid serializing happy-dom trees while waiting for the focus animation frame.
  await waitFor(() => expect(document.activeElement === second).toBe(true))
  expect(screen.queryByRole("complementary")).toBeNull()
  expect((input as HTMLTextAreaElement).value).toBe("Make the heading bigger")
})

test("resizes the preview with a captured pointer, bounds both panes and keeps the loaded frame", async () => {
  let loads = 0
  withFetch(() => {
    loads++
    return htmlResponse()
  })
  const bounds = spyOn(
    HTMLElement.prototype,
    "getBoundingClientRect"
  ).mockReturnValue(new DOMRect(100, 0, 1200, 800))
  try {
    renderPage(<AgentArtifactPreviews events={[event]} />)
    fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
    const frame = await screen.findByTitle("文件预览：page.html")
    const panel = screen.getByRole("complementary")
    const handle = screen.getByRole("separator", { name: "调整文件预览宽度" })
    const capture = spyOn(handle, "setPointerCapture")
    const move = (clientX: number, pointerId = 1) =>
      fireEvent.pointerMove(handle, { clientX, pointerId })

    move(460)
    expect(handle.getAttribute("aria-valuenow")).toBe("60")
    fireEvent.pointerDown(handle, { button: 2, pointerId: 1 })
    move(460)
    expect(capture).not.toHaveBeenCalled()
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1 })
    expect(capture).toHaveBeenCalledWith(1)
    move(1100, 2)
    expect(handle.getAttribute("aria-valuenow")).toBe("60")
    move(460)
    expect(panel.style.getPropertyValue("--artifact-preview-width")).toBe("70%")
    move(-1000)
    expect(Number(handle.getAttribute("aria-valuenow"))).toBe(73)
    move(3000)
    expect(Number(handle.getAttribute("aria-valuenow"))).toBe(27)
    move(700)
    fireEvent.pointerUp(handle, { pointerId: 1 })
    move(460)
    expect(panel.style.getPropertyValue("--artifact-preview-width")).toBe("50%")
    expect(screen.getByTitle("文件预览：page.html") === frame).toBe(true)
    expect(loads).toBe(1)
  } finally {
    bounds.mockRestore()
  }
})

test("supports keyboard resizing and releases resizing after pointer cancellation or capture loss", async () => {
  withFetch(() => htmlResponse())
  const bounds = spyOn(
    HTMLElement.prototype,
    "getBoundingClientRect"
  ).mockReturnValue(new DOMRect(0, 0, 800, 600))
  try {
    renderPage(<AgentArtifactPreviews events={[event]} />)
    fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
    await screen.findByTitle("文件预览：page.html")
    const handle = screen.getByRole("separator", { name: "调整文件预览宽度" })
    expect(handle.getAttribute("aria-controls")).toBe(
      screen.getByRole("complementary").id
    )
    fireEvent.keyDown(handle, { key: "ArrowRight" })
    expect(handle.getAttribute("aria-valuenow")).toBe("55")
    fireEvent.keyDown(handle, { key: "ArrowLeft" })
    expect(handle.getAttribute("aria-valuenow")).toBe("60")
    fireEvent.keyDown(handle, { key: "Home" })
    expect(handle.getAttribute("aria-valuenow")).toBe("40")
    fireEvent.keyDown(handle, { key: "End" })
    expect(handle.getAttribute("aria-valuenow")).toBe("60")
    for (const end of [fireEvent.pointerCancel, fireEvent.lostPointerCapture]) {
      fireEvent.pointerDown(handle, { button: 0, pointerId: 1 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 400 })
      end(handle, { pointerId: 1 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 320 })
      expect(handle.getAttribute("aria-valuenow")).toBe("50")
      expect(handle.getAttribute("data-resizing")).toBe("false")
    }
  } finally {
    bounds.mockRestore()
  }
})

test("keeps a loaded preview when a follow-up moves its card into a previous answer", async () => {
  let loads = 0
  withFetch(() => {
    loads++
    return htmlResponse()
  })
  function Handoff() {
    const [handedOff, setHandedOff] = useState(false)
    return (
      <>
        <button onClick={() => setHandedOff(true)}>Follow up</button>
        {handedOff ? (
          <article>
            <AgentArtifactPreviews events={[event]} />
          </article>
        ) : null}
        <AgentArtifactPreviews events={handedOff ? [] : [event]} />
      </>
    )
  }
  renderPage(<Handoff />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  const frame = await screen.findByTitle("文件预览：page.html")
  fireEvent.click(screen.getByRole("button", { name: "Follow up" }))
  await act(async () => {})
  expect(screen.getByTitle("文件预览：page.html")).toBe(frame)
  expect(loads).toBe(1)
  const newCard = screen.getByRole("button", { name: "预览文件：page.html" })
  expect(newCard.getAttribute("aria-expanded")).toBe("true")
  fireEvent.click(screen.getByRole("button", { name: "关闭" }))
  await waitFor(() => expect(document.activeElement === newCard).toBe(true))
})

test("discards previews and cancels loading on a conversation change without restoring stale state", async () => {
  let signal: AbortSignal | null | undefined
  withFetch((_url, init) => {
    signal = init?.signal
    return new Promise<Response>(() => {})
  })
  function Conversations() {
    const [scope, setScope] = useState("one")
    return (
      <PreviewWorkspace scope={scope}>
        <button
          onClick={() => setScope((value) => (value === "one" ? "two" : "one"))}
        >
          Switch
        </button>
        <AgentArtifactPreviews events={[event]} />
      </PreviewWorkspace>
    )
  }
  renderWithLanguage(<Conversations />)
  fireEvent.click(screen.getByRole("button", { name: "预览文件：page.html" }))
  expect(screen.getByText("正在加载文件预览")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Switch" }))
  expect(signal?.aborted).toBe(true)
  expect(screen.queryByRole("complementary")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Switch" }))
  expect(screen.queryByRole("complementary")).toBeNull()
})
