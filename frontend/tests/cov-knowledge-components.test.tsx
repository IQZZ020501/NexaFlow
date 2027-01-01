/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"

import { ChunkPreviewList } from "@/components/knowledge/chunk-preview-list"
import { LanguageProvider } from "@/contexts/language-provider"
import { KnowledgeChunkEditor } from "@/components/knowledge/knowledge-chunk-editor"
import { KnowledgeEvaluation } from "@/components/knowledge/knowledge-evaluation"
import { KnowledgeHitTest } from "@/components/knowledge/knowledge-hit-test"
import { KnowledgeUsagePanel } from "@/components/knowledge/knowledge-usage"
import { useDocumentSelection } from "@/components/knowledge/use-document-selection"
import type {
  KnowledgeBase,
  KnowledgeDocument,
  KnowledgeDocumentChunk,
  KnowledgeDocumentOption,
  KnowledgeDocumentPage,
  KnowledgeQueryInspectResult,
  KnowledgeTask,
} from "@/lib/api/knowledge"
import {
  DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS,
  knowledgeUploadSegmentPath,
  parseKnowledgeUploadRouteState,
} from "@/lib/knowledge-upload-route"
import { PHONE_LIST_QUERY } from "@/lib/use-media-query"
import {
  cleanup,
  jsonResponse,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"

const TS = "2026-09-28T00:00:00Z"

function makeBase(overrides: Partial<KnowledgeBase> = {}): KnowledgeBase {
  return {
    id: "kb-1",
    workspace_id: "ws-1",
    name: "Product KB",
    description: "Docs",
    status: "active",
    embedding_model_id: "emb-1",
    reranker_model_id: null,
    created_by_user_id: "u-1",
    created_at: TS,
    updated_at: TS,
    permission: "edit",
    ...overrides,
  }
}

function makeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-1",
    workspace_id: "ws-1",
    knowledge_base_id: "kb-1",
    filename: "guide.md",
    content_type: "text/markdown",
    size_bytes: 1024,
    attachment_id: "att-1",
    meta: {},
    status: "indexed",
    is_active: true,
    chunk_count: 2,
    last_error: null,
    created_by_user_id: "u-1",
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

function makeChunk(
  overrides: Partial<KnowledgeDocumentChunk> = {}
): KnowledgeDocumentChunk {
  return {
    id: "chunk-1",
    workspace_id: "ws-1",
    knowledge_base_id: "kb-1",
    document_id: "doc-1",
    parent_id: null,
    parent_title: null,
    parent_index: null,
    chunk_index: 0,
    start_offset: 0,
    end_offset: 20,
    content: "First chunk content",
    kind: "document",
    question: null,
    source: null,
    row_number: null,
    char_count: 19,
    token_count: 4,
    vector_id: null,
    status: "indexed",
    images: [],
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

const originalMatchMedia = window.matchMedia
const originalHash = window.location.hash

afterEach(() => {
  cleanup()
  resetFetch()
  window.matchMedia = originalMatchMedia
  window.location.hash = originalHash
})

describe("knowledge-upload-route", () => {
  test("handles array query params, invalid chunk overlap, invalid separator, and invalid cleaning rules", () => {
    const id = "11111111-1111-4111-8111-111111111111"
    const path = knowledgeUploadSegmentPath("kb-1", [id, id], {
      ...DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS,
      segmentMode: "advanced",
    })
    expect(path).toContain(`documents=${id}`)

    // Array parameter via firstValue + overlap >= chunkSize resets both + invalid separator & cleaning
    const parsed = parseKnowledgeUploadRouteState({
      documents: [id, "other"],
      mode: "advanced",
      chunk_size: "500",
      chunk_overlap: "500",
      separator: "INVALID",
      cleaning: "trim_lines,not_a_rule",
    })
    expect(parsed.documentIds).toEqual([id])
    expect(parsed.parseSettings.chunkSize).toBe(
      DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS.chunkSize
    )
    expect(parsed.parseSettings.chunkOverlap).toBe(
      DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS.chunkOverlap
    )
    expect(parsed.parseSettings.splitSeparator).toBe(
      DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS.splitSeparator
    )
    expect(parsed.parseSettings.cleaningRules).toEqual(
      DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS.cleaningRules
    )

    // Valid separator and empty cleaning string
    const parsedValid = parseKnowledgeUploadRouteState({
      mode: "advanced",
      chunk_size: "600",
      chunk_overlap: "100",
      separator: "。",
      cleaning: "",
    })
    expect(parsedValid.parseSettings.splitSeparator).toBe("。")
    expect(parsedValid.parseSettings.cleaningRules).toEqual([])
  })
})

describe("KnowledgeUsagePanel", () => {
  test("shows error state, retries, renders populated metrics, links, and triggers onTest", async () => {
    let fail = true
    withFetch((url) => {
      if (url.endsWith("/usage")) {
        if (fail) return jsonResponse({ detail: "usage unavailable" }, 500)
        return jsonResponse({
          queries: 20,
          hits: 15,
          average_ms: 42,
          indexed_tokens: 1234,
          documents: [{ id: "doc-1", filename: "handbook.md", count: 9 }],
          misses: [{ question: "如何申请报销？", count: 3 }],
          applications: [
            { id: "app-1", name: "Support Agent", app_type: "agent" },
            { id: "app-2", name: "Approval Flow", app_type: "workflow" },
          ],
        })
      }
      return jsonResponse({})
    })

    const testedQuestions: string[] = []
    renderPage(
      <KnowledgeUsagePanel
        token="tok"
        base={makeBase()}
        onTest={(q) => testedQuestions.push(q)}
      />
    )

    // Initial error state -> click Retry
    expect(await screen.findByRole("alert")).toBeTruthy()
    fail = false
    fireEvent.click(screen.getByRole("button", { name: "重试" }))

    expect(await screen.findByText("75.0%")).toBeTruthy()
    expect(screen.getByText("42 ms")).toBeTruthy()
    expect(screen.getByText("handbook.md")).toBeTruthy()
    expect(screen.getByText("Support Agent")).toBeTruthy()
    expect(screen.getByText("智能体")).toBeTruthy()
    expect(screen.getByText("Approval Flow")).toBeTruthy()
    expect(screen.getByText("工作流")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "复测" }))
    expect(testedQuestions).toEqual(["如何申请报销？"])
  })

  test("renders zero-query dashes and empty section placeholders", async () => {
    withFetch(() =>
      jsonResponse({
        queries: 0,
        hits: 0,
        average_ms: 0,
        indexed_tokens: 0,
        documents: [],
        misses: [],
        applications: [],
      })
    )
    renderPage(
      <KnowledgeUsagePanel
        token="tok"
        base={makeBase()}
        onTest={() => undefined}
      />
    )
    expect(await screen.findByText("暂无命中文档")).toBeTruthy()
    expect(screen.getByText("暂无未命中问题")).toBeTruthy()
    expect(screen.getByText("暂无可见的关联应用")).toBeTruthy()
    expect(screen.getAllByText("—")).toHaveLength(2)
  })
})

describe("KnowledgeChunkEditor", () => {
  test("scrolls to hash target, searches chunks, edits QA and document chunks, merges, disables/enables, deletes, and handles errors", async () => {
    window.location.hash = "#chunk-c1"
    const patchPayloads: Array<Record<string, unknown>> = []
    let failNext = false
    withFetch((url, init) => {
      if (url.endsWith("/chunks") && init?.method === "PATCH") {
        if (failNext) return jsonResponse({ detail: "conflict" }, 409)
        patchPayloads.push(JSON.parse(String(init.body)))
        return new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })

    let changedCount = 0
    const chunks: KnowledgeDocumentChunk[] = [
      makeChunk({ id: "c1", chunk_index: 0, content: "Alpha text", kind: "document" }),
      makeChunk({ id: "c2", chunk_index: 1, content: "Beta text", kind: "document" }),
      makeChunk({
        id: "c3",
        chunk_index: 2,
        content: "Answer body",
        kind: "qa",
        question: "What is Q?",
        disabled: true,
      }),
    ]

    renderPage(
      <KnowledgeChunkEditor
        token="tok"
        document={makeDoc({ status: "indexed" })}
        chunks={chunks}
        canEdit={true}
        onChanged={async () => {
          changedCount += 1
        }}
      />
    )

    // Filter search to no matches, then clear
    const searchInput = screen.getByPlaceholderText("搜索分段内容")
    fireEvent.change(searchInput, { target: { value: "no-match-xyz" } })
    expect(screen.getByText("暂无匹配的分段")).toBeTruthy()
    fireEvent.change(searchInput, { target: { value: "" } })

    // Open merge on first chunk -> confirm save
    fireEvent.click(screen.getByRole("button", { name: "与下一段合并" }))
    const contentArea = screen.getByLabelText("内容") as HTMLTextAreaElement
    expect(contentArea.value).toBe("Alpha text\n\nBeta text")
    fireEvent.change(contentArea, { target: { value: "Merged alpha beta" } })
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(changedCount).toBe(1))
    expect(patchPayloads[0]).toMatchObject({
      action: "merge",
      chunk_id: "c1",
      next_id: "c2",
      content: "Merged alpha beta",
    })

    // Open add on first chunk -> cancel via button, then open QA update and test error + edit question
    fireEvent.click(screen.getAllByRole("button", { name: "新增分段" })[0])
    expect((screen.getByLabelText("内容") as HTMLTextAreaElement).value).toBe("")
    fireEvent.click(screen.getByRole("button", { name: "取消" }))

    // Edit QA chunk (index 2)
    fireEvent.click(screen.getAllByRole("button", { name: "编辑" })[2])
    const questionInput = screen.getByLabelText("问题") as HTMLInputElement
    fireEvent.change(questionInput, { target: { value: "Updated Q?" } })
    failNext = true
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    expect(await screen.findByRole("alert")).toBeTruthy()
    failNext = false
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(changedCount).toBe(2))
    expect(patchPayloads[1]).toMatchObject({
      action: "update",
      chunk_id: "c3",
      question: "Updated Q?",
    })

    // Enable disabled chunk (non-text action)
    fireEvent.click(screen.getByRole("button", { name: "启用" }))
    expect(screen.getByRole("dialog")).toBeTruthy()
    fireEvent.click(screen.getAllByRole("button", { name: "启用" }).at(-1)!)
    await waitFor(() => expect(changedCount).toBe(3))
    expect(patchPayloads[2]).toMatchObject({ action: "enable", chunk_id: "c3" })

    // Split second chunk and edit second textarea manually + close on Escape
    fireEvent.click(screen.getAllByRole("button", { name: "拆分" })[0])
    const secondArea = screen.getByLabelText("第二段") as HTMLTextAreaElement
    fireEvent.change(secondArea, { target: { value: "Second part" } })
    expect(secondArea.value).toBe("Second part")
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Delete chunk (destructive button)
    fireEvent.click(screen.getAllByRole("button", { name: "删除" })[0])
    fireEvent.click(screen.getAllByRole("button", { name: "删除" }).at(-1)!)
    await waitFor(() => expect(changedCount).toBe(4))
    expect(patchPayloads[3]).toMatchObject({ action: "delete", chunk_id: "c1" })
  })
})

describe("KnowledgeHitTest", () => {
  test("renders hit cards with long QA summary, stage timings, empty sources, and closes detail dialog", async () => {
    const longQuestion = "Q".repeat(250)
    const inspectResult: KnowledgeQueryInspectResult = {
      hits: [
        {
          chunk_id: "ch-1",
          document_id: "doc-1",
          document_filename: "faq.csv",
          parent_id: "parent-1",
          parent_title: "Section 1",
          parent_index: 0,
          chunk_index: 0,
          content: "Detailed answer",
          distance: 0.1,
          similarity: 0.9123,
          kind: "qa",
          question: longQuestion,
          source: null,
          sources: [],
          rerank_score: 0.88,
          section_path: [],
          content_truncated: false,
          evidence_start_offset: null,
          evidence_end_offset: null,
          contributing_chunk_ids: [],
        },
        {
          chunk_id: "ch-2",
          document_id: "doc-2",
          document_filename: "blank.md",
          parent_id: null,
          parent_title: null,
          parent_index: null,
          chunk_index: 1,
          content: "   ",
          distance: 0.2,
          similarity: 0.75,
          kind: "document",
          question: null,
          source: null,
          sources: ["vector"],
          rerank_score: null,
          section_path: [],
          content_truncated: false,
          evidence_start_offset: null,
          evidence_end_offset: null,
          contributing_chunk_ids: [],
        },
      ],
      trace: {
        trace_id: "tr-1",
        search_mode: "blend",
        limit: 5,
        min_similarity: 0.6,
        max_distance: 0.4,
        vector_candidates: 2,
        keyword_candidates: 1,
        fused_candidates: 2,
        rerank_status: "applied",
        returned_hits: 2,
        truncated_hits: 0,
        duration_ms: 15,
        stage_duration_ms: {
          candidates: 4,
          entities: 2,
          rerank: 5,
          assemble: 4,
          unknown_stage: 1,
        },
      },
    }

    withFetch(() => jsonResponse(inspectResult))
    renderPage(
      <KnowledgeHitTest
        token="tok"
        workspaceId="ws-1"
        knowledgeBaseId="kb-1"
        initialQuery="test query"
        reportError={() => undefined}
        onTested={() => undefined}
      />
    )

    fireEvent.submit(screen.getByLabelText("查询内容").closest("form")!)
    expect(await screen.findByText("faq.csv")).toBeTruthy()
    expect(screen.getByText(/候选召回/)).toBeTruthy()
    expect(screen.getByText(/Q{50,}\.\.\./).title).toBe(longQuestion)

    // Open details for first hit (with parent_id, rerank_score, empty sources) and close
    fireEvent.click(screen.getByText("faq.csv").closest("button")!)
    expect(await screen.findByText("parent-1")).toBeTruthy()
    expect(screen.getByText("定位到分段")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})

describe("KnowledgeEvaluation extra branches", () => {
  const docOptions: KnowledgeDocumentOption[] = [
    { id: "doc-1", filename: "guide.md", folder: "ops", is_active: true },
    { id: "doc-2", filename: "faq.md", folder: "", is_active: true },
  ]

  const baseTask: KnowledgeTask = {
    id: "task-1",
    workspace_id: "ws-1",
    knowledge_base_id: "kb-1",
    document_id: null,
    task_type: "evaluate",
    status: "succeeded",
    attempts: 1,
    max_attempts: 3,
    total_items: 1,
    processed_items: 1,
    last_error: null,
    created_by_user_id: "u-1",
    started_at: null,
    finished_at: null,
    created_at: TS,
    updated_at: TS,
  }

  test("imports cases via TSV (invalid row + valid rows + create error), compares two runs, renders phone list layout, and handles polling + errors", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query === PHONE_LIST_QUERY,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia

    const task2: KnowledgeTask = { ...baseTask, id: "task-2" }
    const createdCases: Array<Record<string, unknown>> = []
    let failSecondImport = false
    let failOpenRun = false
    let failLoad = false

    const summaryFor = (task: KnowledgeTask, hit: number, error: string | null) => ({
      task,
      count: 1,
      failed_count: error ? 1 : 0,
      mean_hit_at_k: hit,
      mean_recall_at_k: hit,
      mean_reciprocal_rank: hit,
      mean_ndcg_at_k: hit,
      p50_latency_ms: 10,
      p95_latency_ms: 20,
      results: [
        {
          id: `res-${task.id}`,
          case_id: "case-1",
          question: "How to deploy?",
          returned_document_ids: ["doc-1"],
          returned_chunk_ids: ["ch-1"],
          hit_at_k: hit,
          recall_at_k: hit,
          reciprocal_rank: hit,
          ndcg_at_k: hit,
          latency_ms: 15,
          trace: {},
          error,
          created_at: TS,
        },
      ],
    })

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (method === "GET" && url.endsWith("/evaluations/cases")) {
        if (failLoad) return jsonResponse({ detail: "load err" }, 500)
        return jsonResponse([])
      }
      if (method === "GET" && url.endsWith("/evaluations/runs")) {
        return jsonResponse([baseTask, task2])
      }
      if (method === "GET" && url.endsWith("/evaluations/runs/task-1/results")) {
        return jsonResponse(summaryFor(baseTask, 1, "Knowledge base has no indexed chunks."))
      }
      if (method === "GET" && url.endsWith("/evaluations/runs/task-2/results")) {
        if (failOpenRun) return jsonResponse({ detail: "summary err" }, 500)
        return jsonResponse(summaryFor(task2, 0.5, null))
      }
      if (method === "POST" && url.endsWith("/evaluations/cases")) {
        if (failSecondImport && createdCases.length === 1) {
          return jsonResponse({ detail: "create err" }, 500)
        }
        const body = JSON.parse(String(init?.body))
        createdCases.push(body)
        return jsonResponse(
          {
            id: `case-${createdCases.length}`,
            workspace_id: "ws-1",
            knowledge_base_id: "kb-1",
            question: body.question,
            expected_document_ids: body.expected_document_ids,
            created_by_user_id: "u-1",
            created_at: TS,
            updated_at: TS,
          },
          201
        )
      }
      if (method === "POST" && url.endsWith("/evaluations/runs")) {
        return jsonResponse({ detail: "run err" }, 500)
      }
      return jsonResponse({})
    })

    const messages: Array<[string, string]> = []
    const errors: unknown[] = []
    renderPage(
      <KnowledgeEvaluation
        token="tok"
        workspaceId="ws-1"
        knowledgeBaseId="kb-1"
        documents={docOptions}
        canEdit={true}
        reportError={(e) => errors.push(e)}
        onMessage={(kind, msg) => messages.push([kind, msg])}
      />
    )

    fireEvent.click(screen.getByRole("button", { name: "批量评测" }))
    await screen.findByText("设为对比基准")

    // Phone list layout rendered with error text
    expect(screen.getByText("How to deploy?").closest("li")).toBeTruthy()

    // Set comparison baseline on task-1, then open task-2 (error first, then success)
    fireEvent.click(screen.getByRole("button", { name: "设为对比基准" }))
    expect(screen.getByRole("button", { name: "清除对比" })).toBeTruthy()

    const runButtons = screen.getAllByRole("button", { name: /成功/ })
    failOpenRun = true
    fireEvent.click(runButtons[1])
    await waitFor(() => expect(errors.length).toBe(1))

    expect(screen.getByRole("alert")).toBeTruthy()
    expect(screen.queryByText("P95 延迟")).toBeNull()

    failOpenRun = false
    fireEvent.click(runButtons[1])
    expect(await screen.findByText(/基准 → 当前/)).toBeTruthy()

    // Clear comparison
    fireEvent.click(screen.getByRole("button", { name: "清除对比" }))
    expect(screen.getByRole("button", { name: "设为对比基准" })).toBeTruthy()

    // Batch import cases: invalid line first
    const importTextarea = screen.getByLabelText("批量添加用例")
    fireEvent.change(importTextarea, { target: { value: "Bad question\tunknown.md" } })
    fireEvent.click(screen.getByRole("button", { name: "导入用例" }))
    expect(messages.at(-1)?.[0]).toBe("error")

    // Batch import valid TSV with folder path and id, second fails
    failSecondImport = true
    fireEvent.change(importTextarea, {
      target: { value: "Q1\tops/guide.md\tdoc-2\nQ2\tfaq.md" },
    })
    fireEvent.click(screen.getByRole("button", { name: "导入用例" }))
    await waitFor(() => expect(errors.length).toBe(2))
    expect(createdCases[0]).toEqual({
      question: "Q1",
      expected_document_ids: ["doc-1", "doc-2"],
    })

    // Retry remaining row (Q2) successfully
    failSecondImport = false
    fireEvent.click(screen.getByRole("button", { name: "导入用例" }))
    await waitFor(() => expect(createdCases.length).toBe(2))
    expect(messages.some(([k, m]) => k === "success" && m === "评测用例已保存")).toBe(true)

    // Adjust batch evaluation controls: searchMode, limit, similarity, then trigger run error
    fireEvent.pointerDown(screen.getByRole("button", { name: "批量评测检索模式" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "关键词检索" }))
    fireEvent.pointerDown(screen.getByRole("button", { name: "批量评测检索模式" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "向量检索" }))
    fireEvent.change(screen.getByRole("spinbutton", { name: "返回数量" }), {
      target: { value: "8" },
    })
    fireEvent.change(screen.getByRole("spinbutton", { name: "相似度" }), {
      target: { value: "0.7" },
    })
    fireEvent.click(screen.getByRole("button", { name: /开始评测/ }))
    await waitFor(() => expect(errors.length).toBe(3))

    // Trigger refresh error
    failLoad = true
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() => expect(errors.length).toBe(4))
  })

  test("handles poll error, running->succeeded re-poll, save test error, and toggle expected document checkbox", async () => {
    let pollCount = 0
    const runningTask: KnowledgeTask = { ...baseTask, status: "running", processed_items: 0 }

    const origSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if (ms === 1000) {
        return origSetTimeout(fn, 1, ...args)
      }
      return origSetTimeout(fn, ms, ...args)
    }) as typeof setTimeout

    try {
      withFetch((url, init) => {
        const method = init?.method ?? "GET"
        if (method === "GET" && url.endsWith("/evaluations/cases")) return jsonResponse([])
        if (method === "GET" && url.endsWith("/evaluations/runs")) return jsonResponse([runningTask])
        if (method === "GET" && url.endsWith("/evaluations/runs/task-1")) {
          pollCount += 1
          if (pollCount === 1) return jsonResponse(runningTask)
          return jsonResponse({ detail: "poll boom" }, 500)
        }
        if (method === "GET" && url.endsWith("/evaluations/runs/task-1/results")) {
          return jsonResponse({
            task: runningTask,
            count: 0,
            failed_count: 0,
            mean_hit_at_k: 0,
            mean_recall_at_k: 0,
            mean_reciprocal_rank: 0,
            mean_ndcg_at_k: 0,
            p50_latency_ms: 0,
            p95_latency_ms: 0,
            results: [],
          })
        }
        if (method === "POST" && url.includes("/query/inspect")) {
          return jsonResponse({
            hits: [
              {
                chunk_id: "c-1",
                document_id: "doc-1",
                document_filename: "guide.md",
                parent_id: null,
                parent_title: null,
                parent_index: null,
                chunk_index: 0,
                content: "text",
                distance: 0.1,
                similarity: 0.9,
                kind: "document",
                question: null,
                source: null,
                sources: ["vector"],
                rerank_score: null,
              },
            ],
            trace: {
              trace_id: "t-1",
              search_mode: "blend",
              limit: 5,
              min_similarity: 0.6,
              max_distance: 0.4,
              vector_candidates: 1,
              keyword_candidates: 0,
              fused_candidates: 1,
              rerank_status: "skipped",
              returned_hits: 1,
              duration_ms: 3,
              stage_duration_ms: {},
            },
          })
        }
        if (method === "POST" && url.endsWith("/evaluations/cases")) {
          return jsonResponse({ detail: "save case failed" }, 500)
        }
        return jsonResponse({})
      })

      const errors: unknown[] = []
      renderPage(
        <KnowledgeEvaluation
          token="tok"
          workspaceId="ws-1"
          knowledgeBaseId="kb-1"
          documents={docOptions}
          canEdit={true}
          reportError={(e) => errors.push(e)}
          onMessage={() => undefined}
        />
      )

      // Wait for poll -> running -> poll error
      await waitFor(() => expect(pollCount).toBeGreaterThanOrEqual(2))
      await waitFor(() => expect(errors.length).toBeGreaterThanOrEqual(1))

      // Run a hit test, toggle expected doc checkboxes, and fail saving test case
      const queryInput = screen.getByLabelText("查询内容")
      fireEvent.change(queryInput, { target: { value: "test q" } })
      fireEvent.submit(queryInput.closest("form")!)
      await screen.findByText("保存当前检索")

      const doc1Checkbox = screen.getByLabelText("guide.md") as HTMLInputElement
      const doc2Checkbox = screen.getByLabelText("faq.md") as HTMLInputElement
      fireEvent.click(doc1Checkbox)
      expect(doc1Checkbox.checked).toBe(false)
      fireEvent.click(doc2Checkbox)
      expect(doc2Checkbox.checked).toBe(true)

      fireEvent.click(screen.getByRole("button", { name: "添加用例" }))
      await waitFor(() => expect(errors.length).toBeGreaterThanOrEqual(2))
    } finally {
      globalThis.setTimeout = origSetTimeout
    }
  })
})

describe("ChunkPreviewList overlap Highlight edge cases", () => {
  test("handles CSS.highlights when Highlight API exists and cleans up empty/non-empty ranges", () => {
    const origHighlight = (globalThis as { Highlight?: unknown }).Highlight
    const origCSS = Object.getOwnPropertyDescriptor(globalThis, "CSS")
    const map = new Map<string, unknown>()

    class FakeHighlight {
      ranges: Range[]
      constructor(...ranges: Range[]) {
        this.ranges = ranges
      }
    }
    ;(globalThis as { Highlight?: unknown }).Highlight = FakeHighlight
    Object.defineProperty(globalThis, "CSS", {
      value: { highlights: map },
      configurable: true,
      writable: true,
    })

    try {
      // Two chunks with raw markdown overlap spanning multiple DOM text nodes (bold + plain)
      const overlappingChunks = [
        makeChunk({ id: "o1", chunk_index: 0, content: "intro **overlap** here" }),
        makeChunk({
          id: "o2",
          chunk_index: 1,
          content: "**overlap** here",
        }),
      ]
      const view = renderPage(
        <ChunkPreviewList
          chunks={overlappingChunks}
          fileName="doc.md"
          token="tok"
          workspaceId="ws-1"
          knowledgeBaseId="kb-1"
        />
      )
      expect(map.size).toBe(1)

      // Rerender with non-overlapping chunks -> deletes highlight
      view.rerender(
        <LanguageProvider defaultLanguage="zh-Hans">
          <ChunkPreviewList
            chunks={[makeChunk({ id: "o3", chunk_index: 0, content: "No overlap" })]}
            fileName="doc.md"
            token="tok"
            workspaceId="ws-1"
            knowledgeBaseId="kb-1"
          />
        </LanguageProvider>
      )
      expect(map.size).toBe(0)
    } finally {
      ;(globalThis as { Highlight?: unknown }).Highlight = origHighlight
      if (origCSS) {
        Object.defineProperty(globalThis, "CSS", origCSS)
      } else {
        delete (globalThis as { CSS?: unknown }).CSS
      }
    }
  })
})

describe("useDocumentSelection edge cases", () => {
  test("notifies onListChanged when total changes or size mismatches, and handles selectAll error", async () => {
    let pageResponse: () => Response = () =>
      jsonResponse({
        items: [],
        total: 5,
        summary: { total: 5, indexed: 0, indexing: 0, failed: 0, pending: 0, processing: 0 },
        active_rebuild_task: null,
        document_tasks: [],
      } satisfies KnowledgeDocumentPage)

    withFetch(() => pageResponse())

    const errors: unknown[] = []
    let listChangedCount = 0
    let selectAllFn: () => Promise<void> = async () => undefined

    function Harness({ total }: { total: number }) {
      const hook = useDocumentSelection(
        "tok",
        "ws-1",
        "kb-1",
        "",
        undefined,
        "all",
        [makeDoc()],
        [],
        total,
        (e) => errors.push(e),
        () => {
          listChangedCount += 1
        }
      )
      selectAllFn = hook.selectAll
      return <div data-count={hook.selectedDocuments.length} />
    }

    renderPage(<Harness total={2} />)

    // Case 1: result.total !== total -> calls onListChanged
    await act(async () => {
      await selectAllFn()
    })
    expect(listChangedCount).toBe(1)

    // Case 2: duplicate id returned so next.size !== total -> calls onListChanged (line 108)
    pageResponse = () =>
      jsonResponse({
        items: [makeDoc({ id: "dup" }), makeDoc({ id: "dup" })],
        total: 2,
        summary: { total: 2, indexed: 2, indexing: 0, failed: 0, pending: 0, processing: 0 },
        active_rebuild_task: null,
        document_tasks: [],
      } satisfies KnowledgeDocumentPage)
    await act(async () => {
      await selectAllFn()
    })
    expect(listChangedCount).toBe(2)

    // Case 3: fetch rejects -> calls onError (lines 115-116)
    pageResponse = () => jsonResponse({ detail: "boom" }, 500)
    await act(async () => {
      await selectAllFn()
    })
    expect(errors).toHaveLength(1)
  })
})
