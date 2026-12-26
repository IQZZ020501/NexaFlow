/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"

import { KnowledgeUploadFlow } from "@/components/knowledge/knowledge-upload-flow"
import { KnowledgeUploadStateProvider } from "@/components/knowledge/knowledge-upload-state"
import { LanguageProvider } from "@/contexts/language-provider"
import type {
  KnowledgeAttachment,
  KnowledgeBase,
  KnowledgeDocument,
  KnowledgeDocumentChunk,
  KnowledgeTask,
} from "@/lib/api/knowledge"
import {
  DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS,
  type KnowledgeUploadRouteState,
  type KnowledgeUploadStep,
} from "@/lib/knowledge-upload-route"
import { cleanup, jsonResponse, render, resetFetch, withFetch } from "./helpers/dom"

const TS = "2026-09-28T00:00:00Z"

const BASE: KnowledgeBase = {
  id: "kb-1",
  workspace_id: "ws-1",
  name: "KB Upload",
  description: "",
  status: "active",
  embedding_model_id: "emb-1",
  reranker_model_id: null,
  created_by_user_id: "u-1",
  created_at: TS,
  updated_at: TS,
  permission: "edit",
}

const SMART_SETTINGS = {
  ...DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS,
  cleaningRules: [...DEFAULT_KNOWLEDGE_UPLOAD_PARSE_SETTINGS.cleaningRules],
}

function makeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-1",
    workspace_id: "ws-1",
    knowledge_base_id: "kb-1",
    filename: "guide.md",
    content_type: "text/markdown",
    size_bytes: 100,
    attachment_id: "att-1",
    meta: { staged: true },
    status: "uploaded",
    is_active: true,
    chunk_count: 0,
    last_error: null,
    created_by_user_id: "u-1",
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

function makeChunk(overrides: Partial<KnowledgeDocumentChunk> = {}): KnowledgeDocumentChunk {
  return {
    id: "ch-1",
    workspace_id: "ws-1",
    knowledge_base_id: "kb-1",
    document_id: "doc-1",
    parent_id: null,
    parent_title: null,
    parent_index: null,
    chunk_index: 0,
    start_offset: 0,
    end_offset: 10,
    content: "hello text",
    kind: "document",
    question: null,
    source: null,
    row_number: null,
    char_count: 10,
    token_count: 2,
    vector_id: null,
    status: "parsed",
    images: [],
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

function makeTask(overrides: Partial<KnowledgeTask> = {}): KnowledgeTask {
  return {
    id: "task-1",
    workspace_id: "ws-1",
    knowledge_base_id: "kb-1",
    document_id: "doc-1",
    task_type: "parse",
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
    ...overrides,
  }
}

function renderUpload(props: {
  step: KnowledgeUploadStep
  routeState?: KnowledgeUploadRouteState
  onCancel?: () => void
  onRouteSegment?: (s: KnowledgeUploadRouteState) => void
  onBackToFiles?: () => void
  onDone?: () => Promise<void>
  onNotify?: (kind: "success" | "error" | "info", msg: string) => void
}) {
  return render(
    <LanguageProvider defaultLanguage="zh-Hans">
      <KnowledgeUploadStateProvider>
        <KnowledgeUploadFlow
          token="tok"
          workspaceId="ws-1"
          knowledgeBase={BASE}
          step={props.step}
          routeState={props.routeState}
          onCancel={props.onCancel ?? (() => undefined)}
          onRouteSegment={props.onRouteSegment ?? (() => undefined)}
          onBackToFiles={props.onBackToFiles ?? (() => undefined)}
          onDone={props.onDone ?? (async () => undefined)}
          onNotify={props.onNotify ?? (() => undefined)}
        />
      </KnowledgeUploadStateProvider>
    </LanguageProvider>
  )
}

afterEach(() => {
  cleanup()
  resetFetch()
  window.history.replaceState({}, "", "/")
})

describe("KnowledgeUploadFlow extra coverage", () => {
  test("detects duplicate content across distinct filenames, sends targetFolder, and handles quick import error", async () => {
    const createBodies: unknown[] = []
    let failCreate = true
    let attIdx = 0

    withFetch((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.endsWith("/documents/options")) return jsonResponse([])
      if (method === "POST" && url.endsWith("/attachments")) {
        attIdx += 1
        const body = init?.body as FormData
        const file = body.get("file") as File
        const att: KnowledgeAttachment = {
          id: `att-${attIdx}`,
          workspace_id: "ws-1",
          knowledge_base_id: "kb-1",
          filename: file.name,
          content_type: file.type || "text/plain",
          size_bytes: file.size,
          status: "stored",
          created_by_user_id: "u-1",
          created_at: TS,
          updated_at: TS,
        }
        return jsonResponse(att, 201)
      }
      if (method === "POST" && url.endsWith("/documents")) {
        createBodies.push(JSON.parse(String(init?.body)))
        if (failCreate) return jsonResponse({ detail: "create failed" }, 500)
        return jsonResponse([makeDoc({ id: "doc-a" }), makeDoc({ id: "doc-b" })], 201)
      }
      return jsonResponse([])
    })

    window.history.replaceState({}, "", "/?folder=team/docs")
    const notices: Array<[string, string]> = []
    let doneCount = 0
    const { container } = renderUpload({
      step: "files",
      onDone: async () => {
        doneCount += 1
      },
      onNotify: (k, m) => notices.push([k, m]),
    })

    // Select two files with identical content and relative folder paths
    const fileA = new File(["identical payload"], "a.txt", { type: "text/plain" })
    const fileB = new File(["identical payload"], "b.txt", { type: "text/plain" })
    Object.defineProperty(fileA, "webkitRelativePath", { value: "team/docs/a.txt" })
    Object.defineProperty(fileB, "webkitRelativePath", { value: "team/docs/b.txt" })
    const fileInput = container.querySelector('input[type="file"]')!
    fireEvent.change(fileInput, {
      target: {
        files: [fileA, fileB],
      },
    })

    const quickBtn = screen.getByRole("button", { name: "快速导入" })
    fireEvent.click(quickBtn)

    // Should surface duplicate warning and pause until user clicks again
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(createBodies).toHaveLength(0)

    // Second click proceeds with allowDuplicates=true, hits folders mapping and create failure catch
    fireEvent.click(quickBtn)
    await waitFor(() => expect(createBodies).toHaveLength(1))
    expect(createBodies[0]).toMatchObject({
      folders: { "att-1": "team/docs", "att-2": "team/docs" },
    })
    await waitFor(() => expect(notices.some(([k]) => k === "error")).toBe(true))

    // Third click succeeds
    failCreate = false
    fireEvent.click(quickBtn)
    await waitFor(() => expect(doneCount).toBe(1))
  })

  test("handles ambiguous duplicate filenames, unchecking replace checkbox, and dataTransfer.items drop", async () => {
    withFetch((url) => {
      if (url.endsWith("/documents/options")) {
        return jsonResponse([
          { id: "d1", filename: "dup.md", folder: "", is_active: true },
          { id: "d2", filename: "dup.md", folder: "", is_active: true },
          { id: "d3", filename: "single.md", folder: "", is_active: true },
        ])
      }
      return jsonResponse([])
    })

    const { container } = renderUpload({ step: "files" })
    const dropzone = container.querySelector(".border-dashed")!

    // Drop via dataTransfer.items path (L1299)
    const droppedFile = new File(["hello"], "dup.md", { type: "text/markdown" })
    const singleFile = new File(["world"], "single.md", { type: "text/markdown" })
    fireEvent.drop(dropzone, {
      dataTransfer: {
        items: [
          {
            kind: "file",
            webkitGetAsEntry: () => null,
            getAsFile: () => droppedFile,
          },
          {
            kind: "file",
            webkitGetAsEntry: () => null,
            getAsFile: () => singleFile,
          },
        ],
        files: [droppedFile, singleFile],
      },
    })

    await screen.findByText("dup.md")
    fireEvent.click(screen.getByRole("button", { name: "快速导入" }))

    // Ambiguous duplicate shows "存在多个同名文档，已跳过" (L1930-1932)
    expect(await screen.findByText("存在多个同名文档，已跳过")).toBeTruthy()

    // Check then uncheck "替换同名文档" (hits L1396)
    const replaceCheckbox = screen.getByRole("checkbox", { name: "替换同名文档" }) as HTMLInputElement
    fireEvent.click(replaceCheckbox)
    expect(replaceCheckbox.checked).toBe(true)
    fireEvent.click(replaceCheckbox)
    expect(replaceCheckbox.checked).toBe(false)
  })

  test("fetches overflow routed document beyond 100 list items and resumes preview for uploaded docs", async () => {
    const hundredDocs = Array.from({ length: 100 }, (_, i) =>
      makeDoc({ id: `other-${i}`, filename: `other-${i}.txt`, meta: {} })
    )
    const targetDoc = makeDoc({
      id: "doc-overflow",
      filename: "overflow.txt",
      status: "uploaded",
      meta: { staged: true },
    })

    const parsedIds: string[] = []
    const origSetTimeout = window.setTimeout
    window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if (ms === 2000) {
        fn(...args)
        return 0 as unknown as ReturnType<typeof setTimeout>
      }
      return origSetTimeout(fn, ms, ...args)
    }) as typeof setTimeout

    try {
      withFetch((url, init) => {
        const method = (init?.method ?? "GET").toUpperCase()
        if (method === "GET" && url.includes("/documents?include_staged=true")) {
          return jsonResponse(hundredDocs)
        }
        if (method === "GET" && url.endsWith("/documents/doc-overflow")) {
          return jsonResponse(targetDoc)
        }
        if (method === "GET" && url.endsWith("/documents/doc-missing")) {
          return jsonResponse({ detail: "not found" }, 404)
        }
        if (method === "POST" && url.endsWith("/documents/doc-overflow/parse")) {
          parsedIds.push("doc-overflow")
          return jsonResponse(makeTask({ document_id: "doc-overflow", status: "queued" }), 201)
        }
        if (method === "GET" && url.endsWith("/documents/doc-overflow/tasks")) {
          return jsonResponse([makeTask({ document_id: "doc-overflow", status: "succeeded" })])
        }
        if (method === "GET" && url.includes("/documents/doc-overflow/chunks")) {
          return jsonResponse([makeChunk({ document_id: "doc-overflow" })])
        }
        return jsonResponse([])
      })

      renderUpload({
        step: "segment",
        routeState: {
          documentIds: ["doc-overflow", "doc-missing"],
          parseSettings: SMART_SETTINGS,
        },
      })

      await waitFor(() => expect(parsedIds).toEqual(["doc-overflow"]))
      expect(await screen.findByText("hello text")).toBeTruthy()
    } finally {
      window.setTimeout = origSetTimeout
    }
  })

  test("retries only failed document while keeping already parsed document intact", async () => {
    const parsedDoc = makeDoc({
      id: "doc-ok",
      filename: "ok.md",
      status: "parsed",
      meta: { staged: true },
    })
    const failedDoc = makeDoc({
      id: "doc-fail",
      filename: "fail.md",
      status: "parse_failed",
      last_error: "oops",
      meta: { staged: true },
    })

    const parseCalls: string[] = []
    const origSetTimeout = window.setTimeout
    window.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      if (ms === 2000) {
        fn(...args)
        return 0 as unknown as ReturnType<typeof setTimeout>
      }
      return origSetTimeout(fn, ms, ...args)
    }) as typeof setTimeout

    try {
      withFetch((url, init) => {
        const method = (init?.method ?? "GET").toUpperCase()
        if (method === "GET" && url.includes("/documents?include_staged=true")) {
          return jsonResponse([parsedDoc, failedDoc])
        }
        if (method === "GET" && url.includes("/documents/doc-ok/chunks")) {
          return jsonResponse([makeChunk({ id: "c-ok", document_id: "doc-ok", content: "OK chunk" })])
        }
        if (method === "GET" && url.includes("/documents/doc-fail/chunks")) {
          return jsonResponse([makeChunk({ id: "c-fail", document_id: "doc-fail", content: "Retried chunk" })])
        }
        if (method === "POST" && url.endsWith("/documents/doc-fail/parse")) {
          parseCalls.push("doc-fail")
          return jsonResponse(makeTask({ document_id: "doc-fail", status: "queued" }), 201)
        }
        if (method === "GET" && url.endsWith("/documents/doc-fail/tasks")) {
          return jsonResponse([makeTask({ document_id: "doc-fail", status: "succeeded" })])
        }
        return jsonResponse([])
      })

      renderUpload({
        step: "segment",
        routeState: {
          documentIds: ["doc-ok", "doc-fail"],
          parseSettings: SMART_SETTINGS,
        },
      })

      const retryBtn = await screen.findByRole("button", { name: "重试分段失败项" })
      fireEvent.click(retryBtn)

      await waitFor(() => expect(parseCalls).toEqual(["doc-fail"]))
      expect(await screen.findByText("OK chunk")).toBeTruthy()
    } finally {
      window.setTimeout = origSetTimeout
    }
  })

  test("backs out and notifies when preparing staged upload in segment step fails", async () => {
    withFetch((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.endsWith("/documents/options")) return jsonResponse([])
      if (method === "POST" && url.endsWith("/attachments")) {
        return jsonResponse({ detail: "storage down" }, 500)
      }
      return jsonResponse([])
    })

    const notices: Array<[string, string]> = []
    let routedState: KnowledgeUploadRouteState | undefined
    let backCount = 0

    const view = render(
      <LanguageProvider defaultLanguage="zh-Hans">
        <KnowledgeUploadStateProvider>
          <KnowledgeUploadFlow
            token="tok"
            workspaceId="ws-1"
            knowledgeBase={BASE}
            step="files"
            onCancel={() => undefined}
            onRouteSegment={(state) => {
              routedState = state
            }}
            onBackToFiles={() => {
              backCount += 1
            }}
            onDone={async () => undefined}
            onNotify={(k, m) => notices.push([k, m])}
          />
        </KnowledgeUploadStateProvider>
      </LanguageProvider>
    )

    fireEvent.change(view.container.querySelector('input[type="file"]')!, {
      target: { files: [new File(["abc"], "a.txt", { type: "text/plain" })] },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "自定义导入" }))
    })
    expect(routedState).toBeTruthy()

    // Transition to segment step where attachment upload fails -> catches and calls onBackToFiles
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <KnowledgeUploadStateProvider>
          <KnowledgeUploadFlow
            token="tok"
            workspaceId="ws-1"
            knowledgeBase={BASE}
            step="segment"
            routeState={routedState}
            onCancel={() => undefined}
            onRouteSegment={() => undefined}
            onBackToFiles={() => {
              backCount += 1
            }}
            onDone={async () => undefined}
            onNotify={(k, m) => notices.push([k, m])}
          />
        </KnowledgeUploadStateProvider>
      </LanguageProvider>
    )

    await waitFor(() => expect(backCount).toBe(1))
    expect(notices.some(([k]) => k === "error")).toBe(true)
  })
})
