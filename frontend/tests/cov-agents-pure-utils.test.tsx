/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import ExcelJS from "exceljs"
import JSZip from "jszip"
import type { DragEvent } from "react"

import { conditionalStyles } from "@/components/agents/artifacts/preview-runtime/spreadsheet-formatting"
import {
  renderDrawing,
  spreadsheetDrawings,
} from "@/components/agents/artifacts/preview-runtime/spreadsheet-drawings"
import { openSpreadsheet } from "@/components/agents/artifacts/preview-runtime/spreadsheet"
import { openMarkdown } from "@/components/agents/artifacts/preview-runtime/markdown"
import {
  openArchive,
  validateOfficeArchive,
} from "@/components/agents/artifacts/preview-runtime/archive"
import {
  mergeAgentRunStreamEvent,
} from "@/components/agents/agent-run-events"
import { mergeAgentProcessEvent } from "@/lib/agent-process-stream"
import { questionSteps } from "@/lib/agent-questions"
import { sessionInputsAfterAnswerHandoff } from "@/lib/agent-session-handoff"
import { artifactContentUrl } from "@/lib/agent-artifacts"
import { readPromptMarkdown } from "@/components/agents/prompt-markdown"
import { useAgentFileDrop } from "@/components/agents/use-agent-file-drop"
import type { AgentQuestion, AgentRun, AgentRunEvent } from "@/lib/api/agents"

afterEach(() => {
  cleanup()
})

function makeRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: "run-1",
    workspace_id: "ws-1",
    agent_id: "agent-1",
    requested_by_user_id: "u-1",
    conversation_id: "conv-1",
    goal: "goal",
    model_id: "m-1",
    model_name: "Model",
    status: "running",
    plan: [],
    events: [],
    result: "",
    model_usage: {},
    last_error: null,
    planned_at: null,
    started_at: "2026-08-01T00:00:00Z",
    finished_at: null,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    trace_id: "tr-1",
    ...overrides,
  }
}

function makeEvent(overrides: Partial<AgentRunEvent> = {}): AgentRunEvent {
  return {
    type: "tool",
    turn: 1,
    tool_name: "search",
    status: "running",
    summary: "agent.running_tool",
    call_id: "c1",
    tool_label: "Search",
    tool_kind: "mcp",
    server_name: "",
    input: {},
    output: null,
    duration_ms: 0,
    ...overrides,
  }
}

describe("spreadsheet-formatting conditionalStyles", () => {
  test("evaluates cellIs operators, expression rules, dataBar, colorScale and threshold variants", () => {
    const wb = new ExcelJS.Workbook()
    const sheet = wb.addWorksheet("Data")
    // Populate 30 columns so AA (27) is within sheet.columnCount
    for (let r = 1; r <= 4; r++) {
      sheet.getCell(r, 1).value = r * 10 // 10, 20, 30, 40
      sheet.getCell(r, 27).value = r * 10 // AA1..AA4
    }
    sheet.getCell(1, 2).value = "text"

    type SheetWithCF = typeof sheet & {
      conditionalFormattings: Array<{ ref: string; rules: Array<Record<string, unknown>> }>
    }
    const s = sheet as SheetWithCF
    s.conditionalFormattings = [
      // cellIs with all operators + styles
      {
        ref: "A1:A4",
        rules: [
          {
            type: "cellIs",
            operator: "lessThan",
            formulae: ["20"],
            priority: 1,
            style: {
              font: { bold: true, color: { argb: "FF112233" } },
              fill: {
                type: "pattern",
                pattern: "solid",
                fgColor: { argb: "FFAABBCC" },
              },
            },
          },
          {
            type: "cellIs",
            operator: "greaterThan",
            formulae: ["30"],
            priority: 2,
            style: { font: { color: { argb: "FF445566" } } },
          },
          {
            type: "cellIs",
            operator: "greaterThanOrEqual",
            formulae: ["30"],
            priority: 3,
            style: { font: { bold: true } },
          },
          {
            type: "cellIs",
            operator: "lessThanOrEqual",
            formulae: ["20"],
            priority: 4,
            style: { font: { color: { argb: "FF000000" } } },
          },
          {
            type: "cellIs",
            operator: "equal",
            formulae: ["20"],
            priority: 5,
            style: { font: { bold: true } },
          },
          {
            type: "cellIs",
            operator: "notEqual",
            formulae: ["20"],
            priority: 6,
            style: { font: { bold: true } },
          },
          // Non-numeric formulae rejected
          {
            type: "cellIs",
            operator: "equal",
            formulae: ["not-a-number"],
            priority: 7,
            style: { font: { bold: true } },
          },
          // Expression with 2-letter column $AA1>=20
          {
            type: "expression",
            formulae: ["$AA1>=20"],
            priority: 8,
            style: { font: { bold: true } },
          },
        ],
      },
      // Expression with mismatched firstRow (ignored) and unsupported rule type
      {
        ref: "AA1:AA4",
        rules: [
          {
            type: "expression",
            formulae: ["$AA2=20"],
            priority: 9,
            style: { font: { bold: true } },
          },
          {
            type: "top10",
            priority: 10,
          },
          // dataBar with min/max
          {
            type: "dataBar",
            priority: 11,
            cfvo: [{ type: "min" }, { type: "max" }],
            color: { argb: "FF0088FF" },
          },
          // dataBar invalid (no color, negative stop, 3 cfvos)
          {
            type: "dataBar",
            priority: 12,
            cfvo: [{ type: "num", value: -5 }, { type: "max" }],
            color: { argb: "FF0088FF" },
          },
          // colorScale 3-stop with num, percent, percentile
          {
            type: "colorScale",
            priority: 13,
            cfvo: [
              { type: "num", value: 10 },
              { type: "percent", value: 50 },
              { type: "percentile", value: 90 },
            ],
            color: [
              { argb: "FFFF0000" },
              { argb: "FF00FF00" },
              { argb: "FF0000FF" },
            ],
          },
          // Invalid thresholds: null value, out-of-range percent, unknown type, equal stops, invalid color
          {
            type: "colorScale",
            priority: 14,
            cfvo: [{ type: "num" }, { type: "max" }],
            color: [{ argb: "FFFF0000" }, { argb: "FF0000FF" }],
          },
          {
            type: "colorScale",
            priority: 15,
            cfvo: [{ type: "percent", value: 120 }, { type: "max" }],
            color: [{ argb: "FFFF0000" }, { argb: "FF0000FF" }],
          },
          {
            type: "colorScale",
            priority: 16,
            cfvo: [{ type: "formula", value: 1 }, { type: "max" }],
            color: [{ argb: "FFFF0000" }, { argb: "FF0000FF" }],
          },
        ],
      },
      // Invalid ref and out-of-bounds ref
      {
        ref: "INVALID",
        rules: [{ type: "cellIs", operator: "equal", formulae: ["10"], priority: 20 }],
      },
      {
        ref: "A4:A1",
        rules: [{ type: "cellIs", operator: "equal", formulae: ["10"], priority: 21 }],
      },
      // colorScale with invalid color & bad cfvo length & equal stops
      {
        ref: "A1:A4",
        rules: [
          {
            type: "colorScale",
            priority: 22,
            cfvo: [{ type: "min" }],
            color: [{ argb: "FFFF0000" }],
          },
          {
            type: "colorScale",
            priority: 23,
            cfvo: [{ type: "num", value: 10 }, { type: "num", value: 10 }],
            color: [{ argb: "FFFF0000" }, { argb: "FF0000FF" }],
          },
          {
            type: "colorScale",
            priority: 24,
            cfvo: [{ type: "min" }, { type: "max" }],
            color: [{ argb: "BAD" }, { argb: "FF0000FF" }],
          },
        ],
      },
    ]

    const styles = conditionalStyles(s as never)
    // Row 1 Col 1 (10): lessThan 20 applies fontWeight 700, color #112233, backgroundColor #AABBCC
    expect(styles.get(1)?.backgroundColor).toBe("#AABBCC")
    expect(styles.get(1)?.fontWeight).toBe("700")
    // Row 4 Col 1 (40): greaterThan 30 applies color #445566
    expect(styles.get(3 * 50 + 1)?.color).toBe("#445566")
    // AA column (col 27) gets dataBar backgroundImage and colorScale backgroundColor
    expect(styles.get(27)?.backgroundImage).toContain("linear-gradient")
    expect(styles.get(3 * 50 + 27)?.backgroundColor).toMatch(/^rgb\(/)
  })
})

describe("spreadsheet-drawings & openSpreadsheet", () => {
  test("spreadsheetDrawings handles external links, invalid XML, missing media, JPEG and pie/bar charts", async () => {
    const zip = new JSZip()
    zip.file(
      "xl/workbook.xml",
      `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S'1" r:id="rId1"/><sheet name="Skip" r:id="rIdMissing"/></sheets></workbook>`
    )
    zip.file(
      "xl/_rels/workbook.xml.rels",
      `<Relationships><Relationship Id="rId1" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="rIdExt" Target="https://evil.test" TargetMode="External"/></Relationships>`
    )
    zip.file(
      "xl/worksheets/_rels/sheet1.xml.rels",
      `<Relationships><Relationship Id="rIdD" Target="../drawings/drawing1.xml"/></Relationships>`
    )
    zip.file(
      "xl/drawings/drawing1.xml",
      `<wsDr xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <blip r:embed="rIdJpg"/>
        <blip r:embed="rIdMissingImg"/>
        <chart r:id="rIdPie"/>
        <chart r:id="rIdBar"/>
        <chart r:id="rIdZeroPie"/>
        <chart r:id="rIdBadRange"/>
        <chart r:id="rIdNeg"/>
      </wsDr>`
    )
    zip.file(
      "xl/drawings/_rels/drawing1.xml.rels",
      `<Relationships>
        <Relationship Id="rIdJpg" Target="../media/photo.jpg"/>
        <Relationship Id="rIdMissingImg" Target="../media/missing.png"/>
        <Relationship Id="rIdPie" Target="../charts/chart1.xml"/>
        <Relationship Id="rIdBar" Target="../charts/chart2.xml"/>
        <Relationship Id="rIdZeroPie" Target="../charts/chart3.xml"/>
        <Relationship Id="rIdBadRange" Target="../charts/chart4.xml"/>
        <Relationship Id="rIdNeg" Target="../charts/chart5.xml"/>
      </Relationships>`
    )
    zip.file("xl/media/photo.jpg", "abc")
    zip.file(
      "xl/charts/chart1.xml",
      `<chartSpace><chart><pieChart><ser><tx><strRef><f>'S''1'!$A$1</f></strRef></tx><cat><strRef><f>'S''1'!$A$2:$A$3</f></strRef></cat><val><numRef><f>'S''1'!$B$2:$B$3</f></numRef></val></ser></pieChart></chart></chartSpace>`
    )
    zip.file(
      "xl/charts/chart2.xml",
      `<chartSpace><chart><title><t>Bar Title</t></title><barChart><ser><val><numRef><f>'S''1'!$B$2:$B$3</f></numRef></val></ser></barChart></chart></chartSpace>`
    )
    zip.file(
      "xl/charts/chart3.xml",
      `<chartSpace><chart><pieChart><ser><val><numRef><f>'S''1'!$C$2:$C$3</f></numRef></val></ser></pieChart></chart></chartSpace>`
    )
    zip.file(
      "xl/charts/chart4.xml",
      `<chartSpace><chart><barChart><ser><val><numRef><f>'S''1'!$B$1:$B$999</f></numRef></val></ser></barChart></chart></chartSpace>`
    )
    zip.file(
      "xl/charts/chart5.xml",
      `<chartSpace><chart><barChart><ser><val><numRef><f>'S''1'!$D$2:$D$3</f></numRef></val></ser></barChart></chart></chartSpace>`
    )

    const drawings = await spreadsheetDrawings(zip)
    const items = drawings.get("S'1") ?? []
    expect(items.length).toBe(6)

    const wb = new ExcelJS.Workbook()
    const sheet = wb.addWorksheet("S'1")
    sheet.getCell("A1").value = "Sales"
    sheet.getCell("A2").value = "Q1"
    sheet.getCell("A3").value = "Q2"
    sheet.getCell("B2").value = 30
    sheet.getCell("B3").value = 70
    sheet.getCell("C2").value = 0
    sheet.getCell("C3").value = 0
    sheet.getCell("D2").value = -5
    sheet.getCell("D3").value = 10

    const rendered = items.map((d) => renderDrawing(sheet, d))
    // JPEG image
    expect((rendered[0] as HTMLImageElement).src).toContain("data:image/jpeg;base64,")
    // Pie chart with series tx title
    expect(rendered[1]?.querySelector("figcaption")?.textContent).toBe("Sales")
    // Bar chart without categories uses 1, 2
    expect(rendered[2]?.textContent).toContain("Bar Title")
    // Zero-total pie returns undefined
    expect(rendered[3]).toBeUndefined()
    // Out-of-bounds range returns undefined
    expect(rendered[4]).toBeUndefined()
    // Negative number returns undefined
    expect(rendered[5]).toBeUndefined()

    // DOCTYPE XML is rejected
    const badZip = new JSZip()
    badZip.file("xl/drawings/drawing1.xml", "<a/>")
    badZip.file("xl/workbook.xml", "<!DOCTYPE foo><workbook/>")
    expect((await spreadsheetDrawings(badZip)).size).toBe(0)
  })

  test("openSpreadsheet renders richText, hyperlink, error, formula, unknown object, merges, empty sheet, and rejects hidden-only workbook", async () => {
    const wb = new ExcelJS.Workbook()
    const sheet = wb.addWorksheet("Main")
    sheet.getCell("A1").value = new Date("2026-08-10T00:00:00.000Z")
    sheet.getCell("B1").value = 1234.5
    sheet.getCell("B1").numFmt = "#,##0.00"
    sheet.getCell("B2").value = 5678.9
    sheet.getCell("B2").numFmt = "#,##0.00"
    sheet.getCell("C1").value = 0.25
    sheet.getCell("C1").numFmt = "0%"
    sheet.getCell("D1").value = { richText: [{ text: "Hi " }, { text: "there" }] }
    sheet.getCell("E1").value = { text: "Click", hyperlink: "https://example.com" }
    sheet.getCell("F1").value = { error: "#REF!" } as never
    sheet.getCell("G1").value = { formula: "SUM(1,2)", result: 3 }
    sheet.getCell("H1").value = { unknown: true } as never
    sheet.getCell("A1").alignment = { horizontal: "center" }
    sheet.getCell("A1").font = { bold: true, italic: true, color: { argb: "FF112233" } }
    sheet.getCell("A1").fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFEEEEEE" },
    }
    sheet.mergeCells("A2:A3")
    sheet.mergeCells("C2:D2")

    wb.addWorksheet("Empty")

    const rawBuf = new Uint8Array(await wb.xlsx.writeBuffer())
    const buf = rawBuf.buffer.slice(rawBuf.byteOffset, rawBuf.byteOffset + rawBuf.byteLength)
    const container = document.createElement("div")
    const viewer = await openSpreadsheet(container, buf, "Empty sheet")
    viewer.render({ page: 1, sheet: 0, zoom: 1.25 })
    // Second render on same sheet index hits early-return cache
    viewer.render({ page: 1, sheet: 0, zoom: 1.5 })
    expect(container.textContent).toContain("2026-08-10")
    expect(container.textContent).toContain("1,234.50")
    expect(container.textContent).toContain("25%")
    expect(container.textContent).toContain("Hi there")
    expect(container.textContent).toContain("Click")
    expect(container.textContent).toContain("#REF!")
    expect(container.textContent).toContain("3")

    // Switch to Empty sheet
    viewer.render({ page: 1, sheet: 1, zoom: 1 })
    expect(container.textContent).toBe("Empty sheet")
    viewer.destroy()
    expect(container.classList.contains("workbook")).toBe(false)

    // Hidden-only workbook throws
    const hiddenWb = new ExcelJS.Workbook()
    const hiddenSheet = hiddenWb.addWorksheet("Hidden")
    hiddenSheet.state = "hidden"
    const hiddenRaw = new Uint8Array(await hiddenWb.xlsx.writeBuffer())
    const hiddenBuf = hiddenRaw.buffer.slice(
      hiddenRaw.byteOffset,
      hiddenRaw.byteOffset + hiddenRaw.byteLength
    )
    await expect(
      openSpreadsheet(document.createElement("div"), hiddenBuf, "Empty")
    ).rejects.toThrow("No visible worksheets")
  })
})

describe("markdown, archive, prompt-markdown, agent-artifacts, handoff, questions, process-stream, run-events", () => {
  test("openMarkdown renders links/images safely and cleans up", () => {
    const container = document.createElement("div")
    const bytes = new TextEncoder().encode("[label](https://a.test) ![alt](x.png)").buffer
    const viewer = openMarkdown(container, bytes)
    viewer.render({ page: 1, sheet: 0, zoom: 1.2 })
    expect(container.textContent).toContain("label")
    expect(container.textContent).toContain("alt")
    viewer.destroy()
    expect(container.classList.contains("markdown")).toBe(false)
  })

  test("archive rejects corrupt central directory entry and deep/null ZIP paths", async () => {
    // 1. Corrupt central directory signature
    const zip = new JSZip()
    zip.file("a.txt", "hi")
    const raw = new Uint8Array(await zip.generateAsync({ type: "arraybuffer" }))
    // Find central directory header 0x02014b50 and corrupt it
    const view = new DataView(raw.buffer)
    for (let i = 0; i < raw.length - 4; i++) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i, 0xdeadbeef, true)
        break
      }
    }
    expect(() => validateOfficeArchive(raw.buffer)).toThrow("Invalid ZIP entry")

    // 2. Too-deep path (> 32 segments)
    const deepZip = new JSZip()
    deepZip.file(`${Array.from({ length: 34 }, (_, i) => `d${i}`).join("/")}/f.txt`, "x")
    const deepBuf = await deepZip.generateAsync({ type: "arraybuffer" })
    expect(() => openArchive(document.createElement("div"), deepBuf)).toThrow(
      "Invalid ZIP path"
    )
  })

  test("readPromptMarkdown returns data-image markdown", () => {
    const div = document.createElement("div")
    const span = document.createElement("span")
    span.dataset.image = "![diagram](https://example.com/a.png)"
    span.textContent = "diagram"
    div.append(span)
    expect(readPromptMarkdown(div)).toBe("![diagram](https://example.com/a.png)")
  })

  test("artifactContentUrl validates UUIDs", () => {
    expect(
      artifactContentUrl({
        artifact_id: "11111111-1111-4111-8111-111111111111",
      })
    ).toBe("/api/v1/artifacts/11111111-1111-4111-8111-111111111111/content")
    expect(artifactContentUrl({ artifact_id: "not-a-uuid" })).toBeNull()
  })

  test("sessionInputsAfterAnswerHandoff only attaches previous_answer to the first applied input", () => {
    const out = sessionInputsAfterAnswerHandoff(
      {
        id: "r1",
        result: "first answer",
        session_inputs: [
          {
            input_id: "in-1",
            mode: "follow_up",
            content: "q1",
            sequence: 1,
            run_id: "r1",
            status: "queued",
            previous_answer: null,
          },
          {
            input_id: "in-2",
            mode: "follow_up",
            content: "q2",
            sequence: 2,
            run_id: "r1",
            status: "queued",
            previous_answer: "kept",
          },
        ],
      },
      [
        { input_id: "in-1", mode: "follow_up", content: "q1", sequence: 1, previous_answer_turn: 2 },
        { input_id: "in-2", mode: "follow_up", content: "q2", sequence: 2, previous_answer_turn: 3 },
      ]
    )
    expect(out[0]?.previous_answer).toBe("first answer")
    expect(out[1]?.previous_answer).toBe("kept")
  })

  test("questionSteps inserts answered question before later turn when ask_user call is absent", () => {
    const later = { type: "tool", turn: 3, tool_name: "search", status: "succeeded" }
    const q: AgentQuestion = {
      id: "q1",
      turn: 1,
      question: "Which env?",
      options: [],
      answer: "prod",
    }
    const steps = questionSteps([later], [later], [q], true)
    expect(steps).toEqual([q, later])
  })

  test("mergeAgentProcessEvent protects completed step from unversioned running event and merges missing live_sequence", () => {
    const done: Record<string, unknown> & {
      turn: number
      status: string
      reasoning?: string
      live_sequence?: string
      stream_epoch?: string
      sequence?: number
    } = {
      turn: 1,
      status: "succeeded",
      reasoning: "full thoughts",
      live_sequence: "10-0",
      stream_epoch: "e1",
    }
    expect(
      mergeAgentProcessEvent(done, { turn: 1, status: "running" })
    ).toBe(done)

    const mergedKeep = mergeAgentProcessEvent(
      { ...done, sequence: 1 },
      { turn: 1, status: "succeeded", sequence: 2, reasoning: "full" }
    ) as typeof done
    expect(mergedKeep.reasoning).toBe("full thoughts")
    expect(mergedKeep.live_sequence).toBe("10-0")

    const mergedReplace = mergeAgentProcessEvent(
      { ...done, sequence: 1 },
      { turn: 1, status: "succeeded", sequence: 2, reasoning: "different" }
    )
    expect(mergedReplace.reasoning).toBe("different")
  })

  test("mergeAgentRunStreamEvent covers preparing_tool_call prefix preservation, stale cursors, answer_reset, approval_resolved, session_input, complete, error and unknown", () => {
    // 1. preparing_tool_call keeps longer prefix input
    const prepRun = makeRun({
      live_stream_epoch: "e1",
      live_stream_cursor: "5-0",
      events: [
        makeEvent({
          summary: "agent.preparing_tool_call",
          input: { query: "longer query", extra: "keep" },
        }),
      ],
    })
    const afterProcess = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "process",
      sequence: 2,
      event: makeEvent({
        summary: "agent.running_tool",
        input: { query: "longer" },
      }),
    })
    expect(afterProcess[0].events[0].input).toEqual({
      query: "longer query",
      extra: "keep",
    })

    // 2. Stale tool_input_delta cursor is ignored
    const afterStaleToolDelta = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "tool_input_delta",
      turn: 1,
      call_id: "c1",
      tool_name: "search",
      field: "query",
      delta: "ignored",
      replace: false,
      stream_epoch: "e1",
      live_sequence: "4-0",
    })
    expect(afterStaleToolDelta[0]).toBe(prepRun)

    // 3. tool_input_delta with replace=true and new stream_epoch
    const afterReplaceToolDelta = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "tool_input_delta",
      turn: 1,
      call_id: "c1",
      tool_name: "search",
      field: "query",
      delta: "replaced",
      replace: true,
      stream_epoch: "e2",
      live_sequence: "1-0",
    })
    expect(afterReplaceToolDelta[0].events[0].input).toEqual({
      query: "replaced",
    })

    // 4. Stale reasoning_delta cursor is ignored
    const afterStaleReason = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "reasoning_delta",
      turn: 1,
      delta: "ignored",
      stream_epoch: "e1",
      live_sequence: "5-0",
    })
    expect(afterStaleReason[0]).toBe(prepRun)

    // 5. answer_reset: stale cursor ignored, fresh cursor resets result and applies inputs
    const ansRun = makeRun({
      result: "partial",
      live_stream_epoch: "e1",
      live_stream_cursor: "5-0",
    })
    expect(
      mergeAgentRunStreamEvent([ansRun], "run-1", {
        type: "answer_reset",
        stream_epoch: "e1",
        live_sequence: "3-0",
        applied_inputs: [],
      })[0]
    ).toBe(ansRun)

    const afterReset = mergeAgentRunStreamEvent([ansRun], "run-1", {
      type: "answer_reset",
      stream_epoch: "e1",
      live_sequence: "6-0",
      applied_inputs: [
        {
          input_id: "in-1",
          mode: "follow_up",
          content: "next",
          sequence: 1,
          previous_answer_turn: 1,
        },
      ],
    })
    expect(afterReset[0].result).toBe("")
    expect(afterReset[0].session_inputs?.[0]?.previous_answer).toBe("partial")

    // 6. approval_resolved transitions awaiting_approval -> queued
    const awaitingRun = makeRun({ status: "awaiting_approval" })
    expect(
      mergeAgentRunStreamEvent([awaitingRun], "run-1", {
        type: "approval_resolved",
        call_id: "c1",
        decision: "approve",
      } as never)[0].status
    ).toBe("queued")

    // 7. session_input updates existing item
    const withInput = makeRun({
      session_inputs: [
        {
          input_id: "in-1",
          mode: "follow_up",
          content: "old",
          sequence: 1,
          run_id: "run-1",
          status: "applied",
          previous_answer: "prev",
        },
      ],
    })
    const updatedInput = mergeAgentRunStreamEvent([withInput], "run-1", {
      type: "session_input",
      input_id: "in-1",
      content: "updated",
      sequence: 2,
    } as never)
    expect(updatedInput[0].session_inputs?.[0]?.content).toBe("updated")
    expect(updatedInput[0].session_inputs?.[0]?.status).toBe("applied")

    // 8. complete forces succeeded; error preserves cancelled or forces failed; unknown ignored
    const afterComplete = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "complete",
      sequence: 10,
      run: makeRun({ status: "running", result: "done" }),
    })
    expect(afterComplete[0].status).toBe("succeeded")

    const afterErrRunning = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "error",
      sequence: 11,
      run: makeRun({ status: "running", last_error: "err" }),
    })
    expect(afterErrRunning[0].status).toBe("failed")

    const afterErrCancelled = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "error",
      sequence: 12,
      run: makeRun({ status: "cancelled" }),
    })
    expect(afterErrCancelled[0].status).toBe("cancelled")

    const afterUnknown = mergeAgentRunStreamEvent([prepRun], "run-1", {
      type: "future_event",
    } as never)
    expect(afterUnknown).toEqual([prepRun])
  })

  test("useAgentFileDrop reports errors and supports cancel", async () => {
    const errors: number[] = []
    function DropHarness() {
      const { onDrop, cancel, isReadingFiles } = useAgentFileDrop(
        "scope-1",
        false,
        () => {},
        () => errors.push(1)
      )
      return (
        <div>
          <span data-testid="reading">{String(isReadingFiles)}</span>
          <button
            type="button"
            onClick={() =>
              void onDrop({
                preventDefault() {},
                dataTransfer: {
                  get items() {
                    throw new Error("bad drop")
                  },
                },
              } as unknown as DragEvent)
            }
          >
            drop
          </button>
          <button type="button" onClick={cancel}>
            cancel
          </button>
        </div>
      )
    }

    render(<DropHarness />)
    await act(async () => {
      fireEvent.click(screen.getByText("drop"))
    })
    expect(errors).toEqual([1])
    fireEvent.click(screen.getByText("cancel"))
    expect(screen.getByTestId("reading").textContent).toBe("false")
  })
})
