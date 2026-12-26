/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"

import { DocumentOrganizationDialog } from "@/components/knowledge/document-organization-dialog"
import { KnowledgeBaseDialogs } from "@/components/knowledge/knowledge-base-dialogs"
import { KnowledgeMoveDialog } from "@/components/knowledge/knowledge-move-dialog"
import { KnowledgeWebDialog } from "@/components/knowledge/knowledge-web-dialog"
import type {
  KnowledgeBase,
  KnowledgeBasePermissionForm,
  KnowledgeDocument,
  KnowledgeDocumentPage,
} from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { WorkspaceMember } from "@/lib/api/system"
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
    chunk_count: 3,
    last_error: null,
    created_by_user_id: "u-1",
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

function makeDocPage(
  items: KnowledgeDocument[],
  total = items.length
): KnowledgeDocumentPage {
  return {
    items,
    total,
    summary: {
      total,
      indexed: items.length,
      indexing: 0,
      failed: 0,
      pending: 0,
      processing: 0,
    },
    active_rebuild_task: null,
    document_tasks: [],
  }
}

const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

afterEach(() => {
  cleanup()
  resetFetch()
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
})

describe("DocumentOrganizationDialog", () => {
  test("creates a nested folder, handles errors, and closes on escape", async () => {
    const requests: Array<{ url: string; body: unknown }> = []
    let shouldFail = true
    withFetch((url, init) => {
      requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
      if (shouldFail) return jsonResponse({ detail: "duplicate folder" }, 400)
      return new Response(null, { status: 204 })
    })
    const changed: Array<[string[], string | undefined]> = []
    let closed = 0

    renderPage(
      <DocumentOrganizationDialog
        token="tok"
        base={makeBase()}
        dialog={{ action: "create_folder" }}
        folders={["docs"]}
        current="docs"
        onClose={() => {
          closed += 1
        }}
        onChanged={(ids, folder) => {
          changed.push([ids, folder])
        }}
      />
    )

    const input = screen.getByPlaceholderText("文件夹名称")
    fireEvent.change(input, { target: { value: "  api  " } })
    fireEvent.submit(input.closest("form")!)

    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(closed).toBe(0)

    shouldFail = false
    fireEvent.submit(input.closest("form")!)

    await waitFor(() => expect(closed).toBe(1))
    expect(requests.at(-1)?.body).toEqual({
      action: "create_folder",
      document_ids: [],
      folder: "docs/api",
    })
    expect(changed).toEqual([[[], "docs/api"]])
  })

  test("moves more than 200 documents in batches to a selected folder", async () => {
    const batches: unknown[] = []
    withFetch((url, init) => {
      if (url.endsWith("/organize")) {
        batches.push(JSON.parse(String(init?.body)))
        return new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })
    const changedBatches: string[][] = []
    let closed = 0
    const ids = Array.from({ length: 205 }, (_, i) => `doc-${i + 1}`)

    renderPage(
      <DocumentOrganizationDialog
        token="tok"
        base={makeBase()}
        dialog={{ action: "move", ids }}
        folders={["guides", "archive"]}
        current=""
        onClose={() => {
          closed += 1
        }}
        onChanged={(batchIds) => {
          changedBatches.push(batchIds)
        }}
      />
    )

    const moveButtons = screen.getAllByRole("button", { name: "移动到文件夹" })
    fireEvent.pointerDown(moveButtons[0])
    fireEvent.click(await screen.findByRole("menuitem", { name: "archive" }))
    fireEvent.submit(moveButtons[1].closest("form")!)

    await waitFor(() => expect(closed).toBe(1))
    expect(batches).toHaveLength(2)
    expect((batches[0] as { document_ids: string[]; folder: string }).document_ids).toHaveLength(200)
    expect((batches[0] as { folder: string }).folder).toBe("archive")
    expect((batches[1] as { document_ids: string[] }).document_ids).toHaveLength(5)
    expect(changedBatches.map((b) => b.length)).toEqual([200, 5])
  })

  test("closes dialog via Escape when idle", async () => {
    let closed = 0
    renderPage(
      <DocumentOrganizationDialog
        token="tok"
        base={makeBase()}
        dialog={{ action: "create_folder" }}
        folders={[]}
        onClose={() => {
          closed += 1
        }}
        onChanged={() => undefined}
      />
    )
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(closed).toBe(1))
  })

  test("lists versions, downloads original, cancels and confirms rollback, and paginates", async () => {
    URL.createObjectURL = () => "blob:mock-doc"
    URL.revokeObjectURL = () => undefined

    const page1Docs = [
      makeDoc({
        id: "doc-v2",
        filename: "guide.md",
        is_active: true,
        status: "indexed",
        meta: { version_group: "vg-1", folder: "specs" },
      }),
      makeDoc({
        id: "doc-v1",
        filename: "guide.md",
        is_active: false,
        status: "indexed",
        meta: { version_group: "vg-1" },
      }),
    ]
    const page2Docs = [
      makeDoc({
        id: "doc-v0",
        filename: "guide.md",
        is_active: false,
        status: "parsed",
        meta: { version_group: "vg-1" },
      }),
    ]

    let page2Empty = false
    const organizeCalls: unknown[] = []
    let downloadedId = ""

    withFetch((url, init) => {
      if (url.includes("/documents/page?")) {
        const parsed = new URL(url, "http://test.local")
        const offset = Number(parsed.searchParams.get("offset") ?? "0")
        expect(parsed.searchParams.get("version_group")).toBe("vg-1")
        if (offset === 10) {
          return jsonResponse(makeDocPage(page2Empty ? [] : page2Docs, 12))
        }
        return jsonResponse(makeDocPage(page1Docs, 12))
      }
      if (url.includes("/documents/doc-v2/download")) {
        downloadedId = "doc-v2"
        return new Response("file-bytes", { status: 200 })
      }
      if (url.endsWith("/organize") && init?.method === "POST") {
        organizeCalls.push(JSON.parse(String(init.body)))
        return new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })

    const changed: string[][] = []
    renderPage(
      <DocumentOrganizationDialog
        token="tok"
        base={makeBase()}
        dialog={{ action: "versions", document: page1Docs[0] }}
        folders={["specs"]}
        onClose={() => undefined}
        onChanged={(ids) => changed.push(ids)}
      />
    )

    expect(await screen.findByText("specs")).toBeTruthy()
    expect(screen.getByText(/已启用/)).toBeTruthy()

    // Download original
    const downloadButtons = screen.getAllByRole("button", { name: "下载原文" })
    fireEvent.click(downloadButtons[0])
    await waitFor(() => expect(downloadedId).toBe("doc-v2"))

    // Paginate to page 2 then back to page 1
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "上一页" }) as HTMLButtonElement).disabled
      ).toBe(false)
    )
    fireEvent.click(screen.getByRole("button", { name: "上一页" }))
    await screen.findByText("specs")

    // Paginate to an empty page 2 so offset falls back to 0
    page2Empty = true
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("specs")

    // Rollback: cancel first, then confirm
    fireEvent.click(screen.getByRole("button", { name: "恢复版本" }))
    const confirmDialog1 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirmDialog1).getByRole("button", { name: "取消" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "确认操作" })).toBeNull()
    )
    expect(organizeCalls).toHaveLength(0)

    fireEvent.click(screen.getByRole("button", { name: "恢复版本" }))
    const confirmDialog2 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirmDialog2).getByRole("button", { name: "恢复版本" }))
    await waitFor(() => expect(organizeCalls).toHaveLength(1))
    expect(organizeCalls[0]).toEqual({
      action: "rollback",
      document_ids: ["doc-v1"],
      folder: "",
    })
    expect(changed).toEqual([["doc-v1"]])
  })

  test("handles trash listing, empty state, load error, restore, and permanent purge", async () => {
    const trashed = [
      makeDoc({ id: "doc-trash-1", filename: "old.md", meta: { folder: "legacy" } }),
    ]
    let mode: "error" | "list" | "empty" = "error"
    const organizeCalls: unknown[] = []
    const deletedUrls: string[] = []

    withFetch((url, init) => {
      if (url.includes("/documents/page?")) {
        if (mode === "error") return jsonResponse({ detail: "load failed" }, 500)
        if (mode === "empty") return jsonResponse(makeDocPage([], 0))
        return jsonResponse(makeDocPage(trashed, 1))
      }
      if (url.endsWith("/organize") && init?.method === "POST") {
        organizeCalls.push(JSON.parse(String(init.body)))
        return new Response(null, { status: 204 })
      }
      if (init?.method === "DELETE") {
        deletedUrls.push(url)
        return new Response(null, { status: 204 })
      }
      return jsonResponse({})
    })

    // First verify error path on initial load
    const view = renderPage(
      <DocumentOrganizationDialog
        token="tok"
        base={makeBase()}
        dialog={{ action: "trash" }}
        folders={[]}
        onClose={() => undefined}
        onChanged={() => undefined}
      />
    )
    expect(await screen.findByRole("alert")).toBeTruthy()
    view.unmount()

    // Now render with items: restore & purge (cancel then confirm)
    mode = "list"
    const changed: string[][] = []
    renderPage(
      <DocumentOrganizationDialog
        token="tok"
        base={makeBase()}
        dialog={{ action: "trash" }}
        folders={[]}
        onClose={() => undefined}
        onChanged={(ids) => changed.push(ids)}
      />
    )

    expect(await screen.findByText("old.md")).toBeTruthy()
    expect(screen.getByText("legacy")).toBeTruthy()

    // Restore
    fireEvent.click(screen.getByRole("button", { name: "恢复" }))
    await waitFor(() => expect(organizeCalls).toHaveLength(1))
    expect(organizeCalls[0]).toEqual({
      action: "restore",
      document_ids: ["doc-trash-1"],
      folder: "",
    })

    // Purge: cancel first, then confirm (and transition to empty state)
    await screen.findByText("old.md")
    fireEvent.click(screen.getByRole("button", { name: "永久删除" }))
    const confirm1 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirm1).getByRole("button", { name: "取消" }))
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "确认操作" })).toBeNull()
    )
    expect(deletedUrls).toHaveLength(0)

    mode = "empty"
    fireEvent.click(screen.getByRole("button", { name: "永久删除" }))
    const confirm2 = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirm2).getByRole("button", { name: "永久删除" }))
    await waitFor(() => expect(deletedUrls).toHaveLength(1))
    expect(deletedUrls[0]).toContain("/documents/doc-trash-1")
    expect(await screen.findByText("暂无文档")).toBeTruthy()
    expect(changed).toEqual([["doc-trash-1"], ["doc-trash-1"]])
  })

  test("falls back to source.id when version_group is absent", async () => {
    let seenVersionGroup: string | null = null
    const doc = makeDoc({ id: "doc-solo", meta: {} })
    withFetch((url) => {
      if (url.includes("/documents/page?")) {
        seenVersionGroup = new URL(url, "http://test.local").searchParams.get("version_group")
        return jsonResponse(makeDocPage([doc], 1))
      }
      return jsonResponse({})
    })
    renderPage(
      <DocumentOrganizationDialog
        token="tok"
        base={makeBase()}
        dialog={{ action: "versions", document: doc }}
        folders={[]}
        onClose={() => undefined}
        onChanged={() => undefined}
      />
    )
    await screen.findByText("guide.md")
    expect(seenVersionGroup as unknown as string).toBe("doc-solo")
  })
})

describe("KnowledgeMoveDialog", () => {
  test("shows load error when listing knowledge bases fails", async () => {
    withFetch(() => jsonResponse({ detail: "cannot load" }, 500))
    let closed = 0
    renderPage(
      <KnowledgeMoveDialog
        token="tok"
        source={makeBase()}
        documents={[makeDoc()]}
        onMoved={() => undefined}
        onClose={() => {
          closed += 1
        }}
      />
    )
    expect(await screen.findByRole("alert")).toBeTruthy()
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(closed).toBe(1))
  })

  test("shows empty message when no other editable active knowledge bases exist", async () => {
    withFetch(() =>
      jsonResponse([
        makeBase({ id: "kb-1" }),
        makeBase({ id: "kb-ro", permission: "view" }),
        makeBase({ id: "kb-arch", status: "archived" }),
      ])
    )
    renderPage(
      <KnowledgeMoveDialog
        token="tok"
        source={makeBase()}
        documents={[makeDoc()]}
        onMoved={() => undefined}
        onClose={() => undefined}
      />
    )
    expect(await screen.findByText("没有其他可编辑的知识库")).toBeTruthy()
  })

  test("renders single document filename, filters >6 targets, warns on different indexed_model_id, and moves", async () => {
    const targets = Array.from({ length: 7 }, (_, i) =>
      makeBase({
        id: `kb-t-${i + 1}`,
        name: i === 6 ? "Target Special" : `Target ${i + 1}`,
        embedding_model_id: "emb-1",
      })
    )
    const movePayloads: unknown[] = []
    withFetch((url, init) => {
      if (url.includes("/knowledge-bases?")) return jsonResponse(targets)
      if (url.endsWith("/move") && init?.method === "POST") {
        movePayloads.push(JSON.parse(String(init.body)))
        return jsonResponse(makeDoc({ status: "parsed" }))
      }
      return jsonResponse({})
    })

    const moved: Array<[string[], string]> = []
    let closed = 0
    renderPage(
      <KnowledgeMoveDialog
        token="tok"
        source={makeBase({ embedding_model_id: "emb-1" })}
        documents={[
          makeDoc({
            id: "doc-1",
            filename: "single-doc.md",
            status: "indexed",
            meta: { indexed_model_id: "emb-old" },
          }),
        ]}
        onMoved={(ids, message) => moved.push([ids, message])}
        onClose={() => {
          closed += 1
        }}
      />
    )

    expect(await screen.findByText("single-doc.md")).toBeTruthy()
    const searchInput = screen.getByLabelText("按名称搜索")
    fireEvent.change(searchInput, { target: { value: "NoSuchBase" } })
    expect(screen.getByText("没有匹配的知识库")).toBeTruthy()

    fireEvent.change(searchInput, { target: { value: "Special" } })
    const radio = screen.getByRole("radio")
    fireEvent.click(radio)
    expect(screen.getByRole("alert").textContent).toContain("向量模型不同或未设置")

    fireEvent.click(screen.getByRole("button", { name: "确认迁移" }))
    await waitFor(() => expect(closed).toBe(1))
    expect(movePayloads).toHaveLength(1)
    expect(moved[0]?.[0]).toEqual(["doc-1"])
    expect(moved[0]?.[1]).toContain("手动向量化")
  })
})

describe("KnowledgeWebDialog", () => {
  test("displays error on sync failure, succeeds on retry, and closes on escape", async () => {
    let fail = true
    withFetch((url, init) => {
      if (url.endsWith("/sync-web") && init?.method === "POST") {
        if (fail) return jsonResponse({ detail: "unreachable" }, 502)
        return jsonResponse({ document_id: "doc-web", changed: true })
      }
      return jsonResponse({})
    })

    const synced: boolean[] = []
    let closed = 0
    renderPage(
      <KnowledgeWebDialog
        token="tok"
        base={makeBase()}
        source={{ url: "", folder: "web" }}
        onClose={() => {
          closed += 1
        }}
        onSynced={(changed) => synced.push(changed)}
      />
    )

    const urlInput = screen.getByLabelText("网页地址")
    fireEvent.change(urlInput, { target: { value: "https://example.com/docs" } })
    fireEvent.submit(urlInput.closest("form")!)

    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(synced).toEqual([])

    fail = false
    fireEvent.submit(urlInput.closest("form")!)
    await waitFor(() => expect(synced).toEqual([true]))

    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() => expect(closed).toBe(1))
  })
})

describe("KnowledgeBaseDialogs permission controls", () => {
  test("selects user and permission level and renders saving spinner", async () => {
    const memberA: WorkspaceMember = {
      user: {
        id: "u-a",
        username: "alice",
        email: "alice@app.local",
        name: "Alice",
        is_global_admin: false,
        must_change_password: false,
        is_active: true,
        created_at: TS,
        workspaces: [],
        teams: [],
      },
      role: "member",
    }
    const memberB: WorkspaceMember = {
      user: { ...memberA.user, id: "u-b", username: "bob", name: "Bob" },
      role: "member",
    }
    const models: RegisteredModel[] = []
    const updates: Array<KnowledgeBasePermissionForm | null> = []

    let currentForm: KnowledgeBasePermissionForm | null = {
      knowledgeBase: makeBase(),
      userId: "u-a",
      permission: "view",
    }

    const view = renderPage(
      <KnowledgeBaseDialogs
        form={{
          name: "",
          description: "",
          embedding_model_id: null,
          reranker_model_id: null,
        }}
        setForm={() => undefined}
        editForm={null}
        setEditForm={() => undefined}
        permissionForm={currentForm}
        setPermissionForm={(updater) => {
          currentForm =
            typeof updater === "function" ? updater(currentForm) : updater
          updates.push(currentForm)
        }}
        shareTargets={[memberA, memberB]}
        permissions={[]}
        registeredModels={models}
        isDialogOpen={false}
        setIsDialogOpen={() => undefined}
        isSaving={true}
        handleCreate={(e) => e.preventDefault()}
        handleUpdate={(e) => e.preventDefault()}
        handleGrantPermission={(e) => e.preventDefault()}
        handleRevokePermission={() => undefined}
      />
    )

    // Saving spinner rendered in submit button
    const saveButton = screen.getByRole("button", { name: "保存授权" })
    expect(saveButton.getAttribute("aria-busy")).toBe("true")
    expect(saveButton.querySelector(".animate-spin")).toBeTruthy()

    // Select Bob in user dropdown
    const userTrigger = document.getElementById("knowledge-base-permission-user")!
    fireEvent.pointerDown(userTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "Bob / bob" }))

    // Select 可编辑 in permission dropdown
    const permTrigger = document.getElementById("knowledge-base-permission")!
    fireEvent.pointerDown(permTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "可编辑" }))

    expect(updates).toHaveLength(2)
    expect(updates[0]?.userId).toBe("u-b")
    expect(updates[1]?.permission).toBe("edit")

    await act(async () => {
      view.unmount()
    })
  })
})
