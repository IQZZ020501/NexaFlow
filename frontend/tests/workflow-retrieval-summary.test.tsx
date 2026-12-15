/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"

import { WorkflowRetrievalSummary } from "@/components/workflows/workflow-retrieval-summary"
import type { TFunction } from "@/i18n"
import type { WorkflowNodeExecution } from "@/lib/api/workflows"
import { cleanup, fireEvent, renderPage, screen } from "./helpers/dom"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)
afterEach(cleanup)

function search(paragraphs: unknown): WorkflowNodeExecution {
  return {
    id: "lookup",
    run_id: "run",
    node_id: "kb",
    node_type: "knowledge",
    status: "succeeded",
    sequence: 1,
    inputs: {},
    outputs: { paragraph_list: paragraphs },
    model_usage: {},
    error: null,
    started_at: null,
    finished_at: null,
    duration_ms: null,
  }
}

test("shows retrieved passages in execution order, only on demand", () => {
  const { container } = renderPage(
    <WorkflowRetrievalSummary
      t={t}
      executions={[
        search([{ document: "手册", content: "第一段" }]),
        {
          ...search([{ document: "合同", content: "<b>第二段</b>" }]),
          id: "other",
        },
        { ...search([]), status: "skipped" },
      ]}
    />
  )
  const summary = screen.getByText("检索到 2 段资料")
  const details = summary.closest("details")!
  expect(details.open).toBe(false)
  fireEvent.click(summary)
  expect(details.open).toBe(true)
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent)
  ).toEqual(["手册第一段", "合同<b>第二段</b>"])
  expect(container.querySelector("b")).toBeNull()
  expect(screen.queryByText("知识库未检索到相关资料")).toBeNull()
})

test("reports an empty search only for confirmed empty lists", () => {
  renderPage(<WorkflowRetrievalSummary t={t} executions={[search([])]} />)
  expect(screen.getByText("知识库未检索到相关资料")).toBeTruthy()
})

test("ignores skipped, incomplete and non-knowledge results", () => {
  const { container } = renderPage(
    <WorkflowRetrievalSummary
      t={t}
      executions={[
        { ...search([]), status: "skipped" },
        { ...search([]), status: "failed" },
        { ...search([{ document: "Ignored" }]), node_type: "tool" },
        search(undefined),
        search("truncated"),
        search([null, "partial", {}]),
      ]}
    />
  )
  expect(container.textContent).toBe("")
})

test("shows available fields when document metadata or text is missing", () => {
  renderPage(
    <WorkflowRetrievalSummary
      t={t}
      executions={[
        search([
          { content: "节选\n[… evidence truncated …]" },
          { document: "文档", content: null },
          null,
        ]),
      ]}
    />
  )
  fireEvent.click(screen.getByText("检索到 2 段资料"))
  expect(screen.getByText("未知文档")).toBeTruthy()
  expect(screen.getByText("节选")).toBeTruthy()
  expect(screen.getByText("内容过长已截断")).toBeTruthy()
  expect(screen.getByText("暂无内容")).toBeTruthy()
})
