/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, fireEvent, screen, waitFor } from "@testing-library/react"

import { DocumentDetailPage } from "@/components/knowledge/document-detail-page"
import {
  cleanup,
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"

const TS = "2026-09-28T00:00:00Z"

const notifications: Array<[string, string]> = []
const session = makeSession()
session.notify = ((kind: string, message: string) => {
  notifications.push([kind, message])
}) as unknown as typeof session.notify

mockUseSession(session)

const pushes: string[] = []
mockNextNavigation({
  params: { id: "kb-1", docId: "doc-1" },
  push: (href) => pushes.push(href),
})

const origHash = window.location.hash

afterEach(() => {
  cleanup()
  resetFetch()
  pushes.length = 0
  notifications.length = 0
  session.token = "test-token"
  session.selectedWorkspaceId = "ws-1"
  window.location.hash = origHash
})

describe("DocumentDetailPage extra coverage", () => {
  test("returns null when unauthenticated", () => {
    session.token = ""
    const { container } = renderPage(<DocumentDetailPage />)
    expect(container.innerHTML).toBe("")
  })

  test("shows workspace required error and navigates back to /app/knowledge", async () => {
    ;(session as { selectedWorkspaceId: string | null }).selectedWorkspaceId = null
    renderPage(<DocumentDetailPage />)
    expect(await screen.findByText("请选择工作空间")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "返回知识库" }))
    expect(pushes).toEqual(["/app/knowledge"])
  })

  test("shows non-404 error from getKnowledgeBase and navigates back to knowledge base", async () => {
    withFetch((url) => {
      if (url.endsWith("/knowledge-bases/kb-1")) {
        return jsonResponse({ detail: "db error" }, 500)
      }
      if (url.endsWith("/documents/doc-1")) {
        return jsonResponse({ detail: "db error" }, 500)
      }
      return jsonResponse([])
    })
    renderPage(<DocumentDetailPage />)
    expect(await screen.findByRole("alert")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "返回知识库" }))
    expect(pushes).toEqual(["/app/knowledge/kb-1"])
  })

  test("renders fallback parse failure message when last_error is null, inactive badge, and task history", async () => {
    withFetch((url) => {
      if (url.endsWith("/knowledge-bases/kb-1")) {
        return jsonResponse({
          id: "kb-1",
          workspace_id: "ws-1",
          name: "Ops Docs",
          description: "",
          status: "active",
          embedding_model_id: "emb-1",
          reranker_model_id: null,
          created_by_user_id: "u-1",
          created_at: TS,
          updated_at: TS,
          permission: "edit",
        })
      }
      if (url.endsWith("/documents/doc-1")) {
        return jsonResponse({
          id: "doc-1",
          workspace_id: "ws-1",
          knowledge_base_id: "kb-1",
          filename: "broken.pdf",
          content_type: "application/pdf",
          size_bytes: 512,
          attachment_id: "att-1",
          meta: {},
          status: "parse_failed",
          is_active: false,
          chunk_count: 0,
          last_error: null,
          created_by_user_id: "u-1",
          created_at: TS,
          updated_at: TS,
        })
      }
      if (url.endsWith("/tasks")) {
        return jsonResponse([
          {
            id: "task-1",
            workspace_id: "ws-1",
            knowledge_base_id: "kb-1",
            document_id: "doc-1",
            task_type: "parse",
            status: "failed",
            attempts: 1,
            max_attempts: 3,
            total_items: 5,
            processed_items: 2,
            last_error: "corrupt",
            created_by_user_id: "u-1",
            started_at: TS,
            finished_at: TS,
            created_at: TS,
            updated_at: TS,
          },
        ])
      }
      if (url.endsWith("/content")) return new Response(null, { status: 404 })
      return jsonResponse([])
    })

    renderPage(<DocumentDetailPage />)
    expect(await screen.findByText("文档任务")).toBeTruthy()
    expect(screen.getByText("已停用")).toBeTruthy()
    expect(screen.getByText("2/5")).toBeTruthy()
    // Header back button and KB name breadcrumb both navigate back
    fireEvent.click(screen.getByRole("button", { name: "返回知识库" }))
    fireEvent.click(screen.getByRole("button", { name: "Ops Docs" }))
    expect(pushes).toEqual(["/app/knowledge/kb-1", "/app/knowledge/kb-1"])
  })

  test("renders ChunkPreviewList when chunks exist without markdown content and switches tabs", async () => {
    withFetch((url) => {
      if (url.endsWith("/knowledge-bases/kb-1")) {
        return jsonResponse({
          id: "kb-1",
          workspace_id: "ws-1",
          name: "KB One",
          description: "",
          status: "active",
          embedding_model_id: "emb-1",
          reranker_model_id: null,
          created_by_user_id: "u-1",
          created_at: TS,
          updated_at: TS,
          permission: "edit",
        })
      }
      if (url.endsWith("/documents/doc-1")) {
        return jsonResponse({
          id: "doc-1",
          workspace_id: "ws-1",
          knowledge_base_id: "kb-1",
          filename: "notes.txt",
          content_type: "text/plain",
          size_bytes: 128,
          attachment_id: "att-1",
          meta: {},
          status: "indexed",
          is_active: true,
          chunk_count: 1,
          last_error: null,
          created_by_user_id: "u-1",
          created_at: TS,
          updated_at: TS,
        })
      }
      if (url.includes("/chunks?")) {
        return jsonResponse([
          {
            id: "chunk-1",
            workspace_id: "ws-1",
            knowledge_base_id: "kb-1",
            document_id: "doc-1",
            parent_id: null,
            parent_title: null,
            parent_index: null,
            chunk_index: 0,
            start_offset: 0,
            end_offset: 12,
            content: "Chunk body preview",
            kind: "document",
            question: null,
            source: null,
            row_number: null,
            char_count: 18,
            token_count: 3,
            vector_id: null,
            status: "indexed",
            images: [],
            created_at: TS,
            updated_at: TS,
          },
        ])
      }
      if (url.endsWith("/content")) return new Response(null, { status: 404 })
      return jsonResponse([])
    })

    renderPage(<DocumentDetailPage />)
    expect(await screen.findByText("Chunk body preview")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "检索分段" }))
    expect(screen.getByPlaceholderText("搜索分段内容")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "原文预览" }))
    expect(screen.getByText("Chunk body preview")).toBeTruthy()
  })

  test("notifies on silent polling failure", async () => {
    let docCalls = 0
    withFetch((url) => {
      if (url.endsWith("/knowledge-bases/kb-1")) {
        return jsonResponse({ id: "kb-1", name: "KB Poll", status: "active", permission: "edit" })
      }
      if (url.endsWith("/documents/doc-1")) {
        docCalls += 1
        if (docCalls > 1) return jsonResponse({ detail: "poll failed" }, 500)
        return jsonResponse({
          id: "doc-1",
          filename: "live.md",
          status: "indexing",
          is_active: true,
          size_bytes: 10,
          created_at: TS,
          updated_at: TS,
        })
      }
      if (url.endsWith("/content")) return new Response(null, { status: 404 })
      return jsonResponse([])
    })

    await act(async () => {
      renderPage(<DocumentDetailPage />)
    })
    await screen.findByText("正在处理中，请稍后刷新")
    fireEvent(document, new Event("visibilitychange"))
    await waitFor(() =>
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    )
  })
})
