/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, fireEvent, screen } from "@testing-library/react"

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

const timestamp = "2026-09-28T00:00:00Z"

mockUseSession(makeSession())
mockNextNavigation({ params: { id: "kb-1", docId: "doc-1" } })

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("document detail page", () => {
  test("loads the base by ID and retries a failed auxiliary request without reporting deletion", async () => {
    let attempts = 0
    withFetch((url) => {
      if (url.endsWith("/knowledge-bases/kb-1"))
        return jsonResponse({ id: "kb-1", name: "Beyond the first page" })
      if (url.endsWith("/documents/doc-1"))
        return jsonResponse({
          filename: "existing.md",
          status: "uploaded",
          size_bytes: 10,
          created_at: timestamp,
          updated_at: timestamp,
        })
      if (url.includes("/chunks?") && ++attempts === 1)
        return jsonResponse({}, 500)
      if (url.endsWith("/content")) return new Response(null, { status: 404 })
      return jsonResponse([])
    })
    renderPage(<DocumentDetailPage />)
    const retry = await screen.findByRole("button", { name: "重试" })
    expect(screen.queryByText("文档不存在或已被删除")).toBeNull()
    fireEvent.click(retry)
    expect(await screen.findByText("Beyond the first page")).toBeTruthy()
    expect(screen.getByRole("heading", { name: "existing.md" })).toBeTruthy()
  })

  test("polls status without overlapping requests or rereading all chunks", async () => {
    const pending = Promise.withResolvers<Response>()
    let reads = 0
    let content = 0
    let chunks = 0
    const doc = (status: string) =>
      jsonResponse({
        filename: "processing.md",
        status,
        size_bytes: 20,
        created_at: timestamp,
        updated_at: timestamp,
      })
    withFetch((url) => {
      if (url.endsWith("/knowledge-bases/kb-1"))
        return jsonResponse({ name: "Docs" })
      if (url.endsWith("/documents/doc-1")) {
        reads++
        if (reads === 2) return pending.promise
        return doc(reads === 1 ? "parsing" : "parsed")
      }
      if (url.includes("/chunks?")) chunks++
      if (url.endsWith("/content")) {
        content++
        return new Response(content === 1 ? "" : "Finished")
      }
      return jsonResponse([])
    })
    await act(async () => {
      renderPage(<DocumentDetailPage />)
    })
    await screen.findByText("正在处理中，请稍后刷新")
    const poll = () => fireEvent(document, new Event("visibilitychange"))
    poll()
    poll()
    expect(reads).toBe(2)
    await act(async () => {
      pending.resolve(doc("parsing"))
    })
    expect([content, chunks]).toEqual([1, 1])
    poll()
    await screen.findByText("Finished")
    expect([content, chunks]).toEqual([2, 2])
  })

  test("shows the missing state when the document is gone", async () => {
    withFetch(() => jsonResponse({}, 404))
    renderPage(<DocumentDetailPage />)
    expect(await screen.findByText("文档不存在或已被删除")).toBeTruthy()
  })

  test.each([
    [
      "Document text extraction failed.",
      "文档内容提取失败，请检查文件是否损坏",
    ],
    ["Unexpected extractor failure", "请求失败"],
  ])("localizes persisted document errors: %s", async (error, expected) => {
    withFetch((url) => {
      if (url.endsWith("/knowledge-bases/kb-1")) {
        return jsonResponse({ id: "kb-1", name: "Product docs" })
      }
      if (url.endsWith("/documents/doc-1")) {
        return jsonResponse({
          id: "doc-1",
          workspace_id: "ws-1",
          knowledge_base_id: "kb-1",
          filename: "guide.pdf",
          content_type: "application/pdf",
          size_bytes: 1024,
          attachment_id: "attachment-1",
          meta: {},
          status: "parse_failed",
          is_active: true,
          chunk_count: 0,
          last_error: error,
          created_by_user_id: "u-1",
          created_at: timestamp,
          updated_at: timestamp,
        })
      }
      if (url.endsWith("/content")) return new Response(null, { status: 404 })
      return jsonResponse([])
    })
    renderPage(<DocumentDetailPage />)
    expect(await screen.findByText(expected)).toBeTruthy()
    expect(screen.queryByText(error)).toBeNull()
  })

  test("renders canonical Markdown and saves a chunk split at the cursor", async () => {
    let saved: Record<string, unknown> | undefined
    withFetch((url, init) => {
      if (url.endsWith("/chunks") && init?.method === "PATCH") {
        saved = JSON.parse(String(init.body))
        return new Response(null, { status: 204 })
      }
      if (url.endsWith("/knowledge-bases/kb-1")) {
        return jsonResponse({
          id: "kb-1",
          workspace_id: "ws-1",
          name: "Product docs",
          description: "",
          status: "active",
          embedding_model_id: null,
          reranker_model_id: null,
          created_by_user_id: "u-1",
          created_at: timestamp,
          updated_at: timestamp,
          permission: "edit",
          document_count: 1,
          char_count: 32,
        })
      }
      if (url.endsWith("/documents/doc-1")) {
        return jsonResponse({
          id: "doc-1",
          workspace_id: "ws-1",
          knowledge_base_id: "kb-1",
          filename: "guide.docx",
          content_type:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          size_bytes: 1024,
          attachment_id: "attachment-1",
          meta: {
            normalized_content_type: "text/markdown",
          },
          status: "parsed",
          is_active: true,
          chunk_count: 1,
          last_error: null,
          created_by_user_id: "u-1",
          created_at: timestamp,
          updated_at: timestamp,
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
            start_offset: null,
            end_offset: null,
            content: "raw chunk fallback",
            kind: "document",
            question: null,
            source: null,
            row_number: null,
            char_count: 18,
            token_count: 3,
            vector_id: null,
            status: "preview",
            images: [],
            created_at: timestamp,
            updated_at: timestamp,
          },
        ])
      }
      if (url.endsWith("/tasks")) {
        return jsonResponse([])
      }
      if (url.endsWith("/content")) {
        return new Response("# Canonical title\n\nRead the **bold** value.", {
          status: 200,
          headers: { "Content-Type": "text/markdown; charset=utf-8" },
        })
      }
      throw new Error(`Unhandled fetch: ${url}`)
    })

    renderPage(<DocumentDetailPage />)

    expect(
      await screen.findByRole("heading", { name: "Canonical title" })
    ).toBeTruthy()
    expect(screen.getByText("bold").tagName).toBe("STRONG")
    expect(screen.queryByText("raw chunk fallback")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "检索分段" }))
    fireEvent.click(screen.getByRole("button", { name: "拆分" }))
    const first = screen.getByLabelText("内容") as HTMLTextAreaElement
    first.setSelectionRange(10, 10)
    fireEvent.click(screen.getByRole("button", { name: "在光标处拆分" }))
    expect(first.value).toBe("raw chunk ")
    expect((screen.getByLabelText("第二段") as HTMLTextAreaElement).value).toBe("fallback")
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    await screen.findByText("raw chunk fallback")
    expect(saved).toMatchObject({ action: "split", chunk_id: "chunk-1", content: "raw chunk ", second: "fallback", updated_at: timestamp })
  })
})
