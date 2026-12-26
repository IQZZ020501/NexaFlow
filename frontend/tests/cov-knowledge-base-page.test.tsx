/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"

import { KnowledgeBasePage } from "@/components/knowledge/knowledge-base-page"
import type {
  KnowledgeBase,
  KnowledgeDocument,
  KnowledgeDocumentPage,
  KnowledgeTask,
  KnowledgeTaskPage,
} from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import { PHONE_LIST_QUERY } from "@/lib/use-media-query"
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

const WS = "ws-1"
const KB_ID = "kb-1"
const TS = "2026-09-28T00:00:00Z"

const adminUser = {
  id: "u-admin",
  username: "admin",
  email: "admin@app.local",
  name: "NexaFlow Admin",
  is_global_admin: true,
  must_change_password: false,
  is_active: true,
  created_at: TS,
  workspaces: [{ id: WS, name: "Test Workspace", is_default: true, role: "admin" }],
  teams: [],
}

const viewerUser = {
  ...adminUser,
  id: "u-viewer",
  username: "viewer",
  name: "Viewer User",
  is_global_admin: false,
  workspaces: [{ id: WS, name: "Test Workspace", is_default: true, role: "member" }],
}

const notifications: Array<[string, string]> = []
const session = makeSession({
  me: { user: adminUser, memberships: [{ workspace_id: WS, role: "admin" }] },
})
session.notify = ((kind: string, message: string) => {
  notifications.push([kind, message])
}) as unknown as typeof session.notify

mockUseSession(session)

const routeParams: Record<string, string> = {}
const pushes: string[] = []
mockNextNavigation({
  params: routeParams,
  push: (href) => pushes.push(href),
})

const embModel1: RegisteredModel = {
  id: "model-emb-1",
  workspace_id: WS,
  name: "Embed One",
  provider: "openai",
  provider_type: "openai",
  model_type: "EMBEDDING",
  model_name: "text-embedding-3-small",
  status: "active",
  credential: {},
  api_base: "",
  has_api_key: true,
  visibility: "workspace",
  can_manage: true,
  api_key_hint: null,
  meta: {},
  created_by_user_id: "u-admin",
  created_at: TS,
  updated_at: TS,
}

const embModel2: RegisteredModel = {
  ...embModel1,
  id: "model-emb-2",
  name: "Embed Two",
  model_name: "text-embedding-3-large",
}

function makeBase(overrides: Partial<KnowledgeBase> = {}): KnowledgeBase {
  return {
    id: KB_ID,
    workspace_id: WS,
    name: "KB Alpha",
    description: "Docs",
    status: "active",
    embedding_model_id: "model-emb-1",
    reranker_model_id: null,
    created_by_user_id: "u-admin",
    created_at: TS,
    updated_at: TS,
    permission: "edit",
    document_count: 2,
    char_count: 500,
    ...overrides,
  } as unknown as KnowledgeBase
}

function makeDoc(overrides: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id: "doc-1",
    workspace_id: WS,
    knowledge_base_id: KB_ID,
    filename: "guide.md",
    content_type: "text/markdown",
    size_bytes: 1024,
    attachment_id: "att-1",
    meta: {},
    status: "indexed",
    is_active: true,
    chunk_count: 4,
    last_error: null,
    created_by_user_id: "u-admin",
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

function makeTask(overrides: Partial<KnowledgeTask> = {}): KnowledgeTask {
  return {
    id: "task-1",
    workspace_id: WS,
    knowledge_base_id: KB_ID,
    document_id: "doc-1",
    task_type: "index",
    status: "succeeded",
    attempts: 1,
    max_attempts: 3,
    total_items: 5,
    processed_items: 5,
    last_error: null,
    created_by_user_id: "u-admin",
    started_at: TS,
    finished_at: TS,
    created_at: TS,
    updated_at: TS,
    ...overrides,
  }
}

function makeDocPage(
  items: KnowledgeDocument[],
  overrides: Partial<KnowledgeDocumentPage> = {}
): KnowledgeDocumentPage {
  return {
    items,
    total: items.length,
    summary: {
      total: items.length,
      indexed: items.filter((d) => d.status === "indexed").length,
      indexing: items.filter((d) => d.status === "indexing").length,
      failed: items.filter((d) => d.status.endsWith("_failed")).length,
      pending: items.filter((d) => d.status === "parsed").length,
      processing: 0,
      uploaded: items.filter((d) => d.status === "uploaded").length,
      stale: 0,
      parse_failed: items.filter((d) => d.status === "parse_failed").length,
      index_failed: items.filter((d) => d.status === "index_failed").length,
    },
    active_rebuild_task: null,
    document_tasks: [],
    folders: [],
    ...overrides,
  }
}

const origMatchMedia = window.matchMedia

function setPhoneLayout(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: matches && query === PHONE_LIST_QUERY,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
}

async function confirmDialog(buttonLabel: string) {
  const dialog = await screen.findByRole("dialog", { name: "确认操作" })
  fireEvent.click(within(dialog).getByRole("button", { name: buttonLabel }))
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "确认操作" })).toBeNull()
  )
}

afterEach(() => {
  cleanup()
  resetFetch()
  window.matchMedia = origMatchMedia
  notifications.length = 0
  pushes.length = 0
  for (const key of Object.keys(routeParams)) delete routeParams[key]
  session.selectedWorkspaceId = WS
  session.token = "test-token"
  session.me = { user: adminUser, memberships: [{ workspace_id: WS, role: "admin" }] }
})

describe("KnowledgeBasePage list and settings coverage", () => {
  test("supports direct batch checkbox change, edit embedding confirmation (cancel & confirm), and view-only card rendering", async () => {
    const patches: unknown[] = []
    withFetch((url, init) => {
      if (url.includes("/models")) return jsonResponse([embModel1, embModel2])
      if (url.includes("/resource-folders")) return jsonResponse([])
      if (url.includes("/knowledge-bases?") && (!init?.method || init.method === "GET")) {
        return jsonResponse([
          makeBase({ id: "kb-1", name: "KB Alpha", embedding_model_id: "model-emb-1" }),
        ])
      }
      if (url.endsWith("/knowledge-bases/kb-1") && init?.method === "PATCH") {
        patches.push(JSON.parse(String(init.body)))
        return jsonResponse(makeBase({ id: "kb-1", name: "KB Alpha", embedding_model_id: "model-emb-2" }))
      }
      return jsonResponse([])
    })

    renderPage(<KnowledgeBasePage />)
    await screen.findByText("KB Alpha")

    // Enter batch manage mode and click checkbox directly (hits L3974-3980)
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }))
    const checkbox = screen.getByRole("checkbox", { name: "选择 KB Alpha" }) as HTMLInputElement
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "取消" }))

    // Edit KB and change embedding model -> confirmation dialog cancel then confirm (hits L1270-1273)
    fireEvent.click(screen.getByRole("button", { name: "编辑知识库" }))
    const editDialog = await screen.findByRole("dialog", { name: "编辑知识库" })
    fireEvent.pointerDown(within(editDialog).getByRole("button", { name: /Embed One/ }))
    fireEvent.click(await screen.findByRole("menuitem", { name: /Embed Two/ }))
    fireEvent.click(within(editDialog).getByRole("button", { name: "保存" }))
    await confirmDialog("取消")
    expect(patches).toHaveLength(0)

    fireEvent.click(within(editDialog).getByRole("button", { name: "保存" }))
    await confirmDialog("确认更换")
    await waitFor(() => expect(patches).toHaveLength(1))
    expect((patches[0] as { embedding_model_id: string }).embedding_model_id).toBe("model-emb-2")
  })

  test("renders view-only knowledge base card without edit actions", async () => {
    session.me = { user: viewerUser, memberships: [{ workspace_id: WS, role: "member" }] }
    withFetch((url) => {
      if (url.includes("/models")) return jsonResponse([])
      if (url.includes("/resource-folders")) return jsonResponse([])
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([
          makeBase({
            id: "kb-ro",
            name: "Read Only KB",
            permission: "view",
            created_by_user_id: "u-admin",
            embedding_model_id: null,
          }),
        ])
      }
      return jsonResponse([])
    })

    renderPage(<KnowledgeBasePage />)
    await screen.findByText("Read Only KB")
    expect(screen.queryByRole("button", { name: "编辑知识库" })).toBeNull()
  })

  test("renders unconfigured embedding in settings tab", async () => {
    routeParams.id = "kb-ro"
    const roBase = makeBase({ id: "kb-ro", name: "Read Only KB", embedding_model_id: null })
    withFetch((url) => {
      if (url.includes("/models")) return jsonResponse([])
      if (url.includes("/knowledge-bases?")) return jsonResponse([roBase])
      if (url.endsWith("/knowledge-bases/kb-ro")) return jsonResponse(roBase)
      if (url.includes("/documents/page?")) return jsonResponse(makeDocPage([]))
      if (url.includes("/tasks/page?")) {
        return jsonResponse({ items: [], total: 0, has_processing: false } satisfies KnowledgeTaskPage)
      }
      return jsonResponse([])
    })
    renderPage(<KnowledgeBasePage initialDetailTab="settings" />)
    await screen.findByText("Read Only KB")
    expect((await screen.findAllByText("未配置")).length).toBeGreaterThanOrEqual(2)
  })
})

describe("KnowledgeBasePage detail documents coverage", () => {
  test("covers folders, empty folder removal, organization dialog, web sync, summary filters, sort headers, cleaning rules, and batch error paths", async () => {
    routeParams.id = KB_ID
    const doc1 = makeDoc({
      id: "doc-1",
      filename: "alpha.md",
      status: "indexed",
      is_active: true,
      meta: { source_url: "https://example.com/a", folder: "docs", version_group: "vg-1" },
    })
    const doc2 = makeDoc({
      id: "doc-2",
      filename: "beta.md",
      status: "parsed",
      is_active: true,
      meta: { folder: "docs", version_group: "vg-1" },
    })
    const doc3 = makeDoc({
      id: "doc-3",
      filename: "gamma.md",
      status: "parse_failed",
      is_active: true,
      meta: { version_group: "vg-2" },
    })
    const runningIndexTask = makeTask({
      id: "t-idx-1",
      document_id: "doc-1",
      task_type: "index",
      status: "running",
    })

    let returnEmptyForFolder = false
    let failRemoveFolder = true
    let failBatchTrash = false
    let failSecondIndex = false
    let failSecondActive = false
    let failCancelTask = false
    let pageTotalMismatch = false

    withFetch((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.includes("/models")) return jsonResponse([embModel1])
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeBase()])
      if (url.endsWith(`/knowledge-bases/${KB_ID}`)) {
        return jsonResponse(makeBase())
      }
      if (url.includes("/documents/page?")) {
        const parsed = new URL(url, "http://test.local")
        const folderParam = parsed.searchParams.get("folder")
        if (pageTotalMismatch && parsed.searchParams.get("limit") === "200") {
          return jsonResponse(makeDocPage([], { total: 99 }))
        }
        if (returnEmptyForFolder && folderParam === "empty-dir") {
          return jsonResponse(
            makeDocPage([], {
              folders: ["docs", "empty-dir"],
              summary: {
                total: 0,
                indexed: 0,
                indexing: 0,
                failed: 0,
                pending: 0,
                processing: 0,
                uploaded: 0,
                stale: 0,
              },
            })
          )
        }
        return jsonResponse(
          makeDocPage([doc1, doc2, doc3], {
            folders: ["docs", "empty-dir"],
            document_tasks: [runningIndexTask],
            summary: {
              total: 3,
              indexed: 1,
              indexing: 0,
              failed: 1,
              pending: 1,
              processing: 0,
              uploaded: 1,
              stale: 1,
              parse_failed: 1,
              index_failed: 0,
            },
          })
        )
      }
      if (url.includes("/tasks/page?")) {
        return jsonResponse({ items: [], total: 0, has_processing: false })
      }
      if (method === "POST" && url.endsWith("/organize")) {
        const body = JSON.parse(String(init?.body))
        if (body.action === "remove_folder" && failRemoveFolder) {
          return jsonResponse({ detail: "cannot remove" }, 500)
        }
        if (body.action === "trash" && failBatchTrash) {
          return jsonResponse({ detail: "trash err" }, 500)
        }
        return new Response(null, { status: 204 })
      }
      if (method === "POST" && url.endsWith("/index-all")) {
        return jsonResponse({ queued_count: 0 })
      }
      if (method === "POST" && url.endsWith("/index")) {
        if (failSecondIndex && url.includes("doc-2")) {
          return jsonResponse({ detail: "idx err" }, 500)
        }
        return jsonResponse(makeTask({ status: "queued" }), 201)
      }
      if (method === "PATCH" && url.includes("/documents/")) {
        if (failSecondActive && url.includes("doc-2")) {
          return jsonResponse({ detail: "active err" }, 500)
        }
        return jsonResponse({ ...doc1, is_active: false })
      }
      if (method === "POST" && url.endsWith("/stop")) {
        if (failCancelTask) return jsonResponse({ detail: "cancel err" }, 500)
        return jsonResponse(makeTask({ status: "cancelling" }))
      }
      return jsonResponse([])
    })

    renderPage(<KnowledgeBasePage />)
    await screen.findByText("alpha.md")

    // 1. Uploaded filter button (L2280-2290)
    const uploadedBtn = screen.getByRole("button", { name: "1 个文档待解析" })
    fireEvent.click(uploadedBtn)
    fireEvent.click(uploadedBtn)

    // 2. Stale filter button (L2378-2389)
    const staleBtn = screen.getByRole("button", { name: /向量模型已变更/ })
    fireEvent.click(staleBtn)
    fireEvent.click(staleBtn)

    // 3. Failed filter -> parse_failed sub-filter (L2400-2401)
    const failedFilterBtn = screen.getByRole("button", { name: "失败" }) as HTMLButtonElement
    await waitFor(() => expect(failedFilterBtn.disabled).toBe(false))
    fireEvent.click(failedFilterBtn)
    const parseFailedBtn = await screen.findByRole("button", { name: /解析失败/ })
    fireEvent.click(parseFailedBtn)
    fireEvent.click(parseFailedBtn)

    // 4. Sort header buttons for name (asc & desc) and chunk_count (asc) (L2830-2833, L2864)
    const nameSort = screen.getByRole("button", { name: "文件名称" })
    fireEvent.click(nameSort)
    fireEvent.click(nameSort)
    const chunkSort = screen.getByRole("button", { name: "分段" })
    fireEvent.click(chunkSort)
    fireEvent.click(chunkSort)

    // 5. Row menu: "同步网页" (L2007-2013), "移动到文件夹" (L2021-2024), cancel "删除" (L1813)
    const rowMoreButton = screen.getByRole("button", { name: "操作 alpha.md" })
    fireEvent.pointerDown(rowMoreButton)
    fireEvent.click(await screen.findByRole("menuitem", { name: "同步网页" }))
    expect(await screen.findByRole("dialog", { name: "同步网页" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "取消" }))

    fireEvent.pointerDown(rowMoreButton)
    fireEvent.click(await screen.findByRole("menuitem", { name: "移动到文件夹" }))
    const moveDialog = await screen.findByRole("dialog", { name: "移动到文件夹" })
    fireEvent.click(within(moveDialog).getAllByRole("button", { name: "移动到文件夹" })[1])
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "移动到文件夹" })).toBeNull()
    )

    fireEvent.pointerDown(rowMoreButton)
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    await confirmDialog("取消")

    // 6. Segment dialog: uncheck all cleaning rules -> displays "不使用" (L3259)
    fireEvent.click(screen.getByRole("button", { name: "重新分段 alpha.md" }))
    const segDialog = await screen.findByRole("dialog", { name: "重新分段" })
    fireEvent.click(within(segDialog).getByRole("button", { name: /高级分段/ }))
    const cleaningTrigger = within(segDialog).getByRole("button", { name: /去除行首尾空白/ })
    fireEvent.pointerDown(cleaningTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "去除行首尾空白" }))
    fireEvent.pointerDown(cleaningTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除空行" }))
    expect(within(segDialog).getByText("不使用")).toBeTruthy()
    fireEvent.click(within(segDialog).getByRole("button", { name: "取消" }))

    // 7. Index all pending with queued_count === 0 (L1502)
    fireEvent.pointerDown(screen.getByRole("button", { name: "向量化" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "待向量化及向量化失败项" }))
    await waitFor(() =>
      expect(notifications.some(([, m]) => m === "没有需要向量化的文档")).toBe(true)
    )

    // 8. Select doc-1 and doc-2 (same version_group -> batch enable conflict L1574-1577)
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 alpha.md" }))
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 beta.md" }))

    // Trigger cross-page selectAll list changed notification (L681)
    pageTotalMismatch = true
    fireEvent.click(screen.getByRole("button", { name: /跨页全选/ }))
    await waitFor(() =>
      expect(notifications.some(([, m]) => m === "文档列表已变化，请刷新后重新选择")).toBe(true)
    )
    pageTotalMismatch = false

    fireEvent.click(screen.getByRole("button", { name: "批量启用" }))
    expect(notifications.some(([, m]) => m.includes("同一文档只能启用一个版本"))).toBe(true)

    // Batch disable partial failure (L1590)
    failSecondActive = true
    fireEvent.click(screen.getByRole("button", { name: "批量停用" }))
    await waitFor(() =>
      expect(notifications.some(([, m]) => m.includes("1 个失败"))).toBe(true)
    )
    failSecondActive = false

    // doc-1 was deselected on success; re-select alpha.md so both doc-1 and doc-2 are selected
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 alpha.md" }))

    // Batch index partial failure (L1437-1441)
    failSecondIndex = true
    fireEvent.pointerDown(screen.getByRole("button", { name: /^向量化\(2\)/ }))
    fireEvent.click(await screen.findByRole("menuitem", { name: /所选文档/ }))
    await waitFor(() =>
      expect(notifications.some(([, m]) => m.includes("1 个提交失败"))).toBe(true)
    )
    failSecondIndex = false

    // Stop selected index task failure (L1473)
    failCancelTask = true
    fireEvent.pointerDown(screen.getByRole("button", { name: /^向量化\(2\)/ }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "停止所选任务" }))
    await confirmDialog("停止")
    await waitFor(() =>
      expect(notifications.some(([, m]) => m.includes("未能停止"))).toBe(true)
    )
    failCancelTask = false

    // Batch move to folder button (L2622-2625)
    fireEvent.click(screen.getByRole("button", { name: "移动到文件夹" }))
    expect(await screen.findByRole("dialog", { name: "移动到文件夹" })).toBeTruthy()
    fireEvent.keyDown(document, { key: "Escape" })
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "移动到文件夹" })).toBeNull()
    )

    // Batch trash failure (L1637-1638)
    failBatchTrash = true
    fireEvent.click(screen.getByRole("button", { name: "删除(2)" }))
    await confirmDialog("删除")
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThanOrEqual(4)
    )
    failBatchTrash = false

    // Clear selection & switch to "可检索" (ready) filter, then toggle doc active (L1559-1560)
    fireEvent.click(screen.getByRole("button", { name: "取消选择" }))
    fireEvent.click(screen.getByRole("button", { name: /可检索/ }))
    await screen.findByText("alpha.md")
    fireEvent.click(screen.getByRole("switch", { name: /alpha\.md/ }))
    await waitFor(() =>
      expect(notifications.some(([, m]) => m === "文档已停用")).toBe(true)
    )

    // 9. Folder filter dropdown -> empty-dir -> delete empty folder (error then success) (L2578-2590, L3060-3065)
    returnEmptyForFolder = true
    const folderDropdown = screen.getByRole("button", { name: "文件夹" })
    fireEvent.pointerDown(folderDropdown)
    fireEvent.click(await screen.findByRole("menuitem", { name: "empty-dir" }))
    const deleteEmptyBtn = await screen.findByRole("button", { name: "删除空文件夹" })
    fireEvent.click(deleteEmptyBtn)
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )
    failRemoveFolder = false
    fireEvent.click(deleteEmptyBtn)
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "删除空文件夹" })).toBeNull()
    )

    // 10. Create folder via organization dialog -> hits onChanged with new path (L3074-3076)
    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }))
    const createDialog = await screen.findByRole("dialog", { name: "新建文件夹" })
    fireEvent.change(within(createDialog).getByPlaceholderText("文件夹名称"), {
      target: { value: "fresh-dir" },
    })
    fireEvent.submit(within(createDialog).getByPlaceholderText("文件夹名称").closest("form")!)
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "新建文件夹" })).toBeNull()
    )
  })
})

describe("KnowledgeBasePage phone layout & tasks tab coverage", () => {
  test("exercises phone document cards, phone empty state, desktop & phone task selection, and task mutation errors", async () => {
    setPhoneLayout(true)
    routeParams.id = KB_ID

    const docWithErr = makeDoc({
      id: "doc-p1",
      filename: "phone.md",
      status: "parse_failed",
      last_error: "Document text extraction failed.",
      meta: { folder: "mobile" },
    })
    const taskFailed = makeTask({
      id: "task-1",
      status: "failed",
      last_error: "Document text extraction failed.",
    })
    const taskRunning = makeTask({
      id: "task-2",
      status: "running",
      last_error: null,
    })

    const docsDeferred = Promise.withResolvers<Response>()
    const tasksDeferred = Promise.withResolvers<Response>()
    let docCalls = 0
    let holdTasks = false
    let emptyDocs = false
    let emptyTasks = false
    let indexed = 0

    withFetch((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.includes("/models")) return jsonResponse([embModel1])
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeBase()])
      if (url.endsWith(`/knowledge-bases/${KB_ID}`)) {
        return jsonResponse(makeBase())
      }
      if (url.includes("/documents/page?")) {
        docCalls += 1
        if (docCalls === 1) return docsDeferred.promise
        return jsonResponse(makeDocPage(emptyDocs ? [] : [docWithErr]))
      }
      if (url.includes("/tasks/page?")) {
        if (holdTasks) {
          holdTasks = false
          return tasksDeferred.promise
        }
        return jsonResponse({
          items: emptyTasks ? [] : [taskFailed, taskRunning],
          total: emptyTasks ? 0 : 2,
          has_processing: !emptyTasks,
        })
      }
      if (method === "POST" && url.endsWith("/index")) {
        indexed += 1
        return jsonResponse(makeTask({ status: "queued" }), 201)
      }
      return jsonResponse([])
    })

    renderPage(<KnowledgeBasePage />)

    // Phone documents loading spinner (L2645-2647)
    await waitFor(() => expect(document.querySelector(".animate-spin")).toBeTruthy())

    await act(async () => {
      docsDeferred.resolve(jsonResponse(makeDocPage([docWithErr])))
    })
    await screen.findByText("phone.md")
    expect(screen.getByText("mobile")).toBeTruthy()
    expect(screen.getByText("文档内容提取失败，请检查文件是否损坏")).toBeTruthy()

    // Select checkbox on phone card (L2660, L2674-2677)
    const phoneCheckbox = screen.getByRole("checkbox", { name: "选择 phone.md" }) as HTMLInputElement
    fireEvent.click(phoneCheckbox)
    expect(phoneCheckbox.checked).toBe(true)

    // Click filename button -> router.push (L2689-2691)
    fireEvent.click(screen.getByTitle("phone.md"))
    expect(pushes).toContain(`/app/knowledge/${KB_ID}/documents/doc-p1`)

    // Click re-parse button on phone card (L2762-2768)
    fireEvent.click(screen.getByRole("button", { name: "重新分段" }))
    expect(await screen.findByRole("dialog", { name: "重新分段" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "取消" }))

    // Click index button on phone card (L2781)
    fireEvent.click(screen.getAllByRole("button", { name: "向量化" }).at(-1)!)
    await waitFor(() => expect(indexed).toBe(1))

    // Trigger empty docs phone state (L2795-2800) by changing search query
    emptyDocs = true
    fireEvent.change(screen.getByPlaceholderText("按名称搜索"), {
      target: { value: "no-match" },
    })
    expect(await screen.findByText("暂无文档")).toBeTruthy()

    // Switch to Tasks tab in phone layout -> loading spinner (L3374-3376)
    holdTasks = true
    fireEvent.click(screen.getByRole("button", { name: "任务" }))
    await waitFor(() => expect(document.querySelector(".animate-spin")).toBeTruthy())
    await act(async () => {
      tasksDeferred.resolve(
        jsonResponse({ items: [taskFailed, taskRunning], total: 2, has_processing: true })
      )
    })

    // Phone task card error text & checkbox (L3389, L3409-3412, L3473-3475)
    expect(await screen.findByText("文档内容提取失败，请检查文件是否损坏")).toBeTruthy()
    const taskCheckbox = screen.getByRole("checkbox", { name: "选择任务 task-1" }) as HTMLInputElement
    fireEvent.click(taskCheckbox)
    expect(taskCheckbox.checked).toBe(true)
    fireEvent.click(taskCheckbox)
    expect(taskCheckbox.checked).toBe(false)

    // Empty tasks phone state (L3486-3488)
    emptyTasks = true
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(await screen.findByText("暂无任务")).toBeTruthy()
  })

  test("covers desktop task selection, unselect all, cancel/delete/bulk-delete errors, and evaluation options error", async () => {
    setPhoneLayout(false)
    routeParams.id = KB_ID

    const taskDone = makeTask({ id: "task-done", status: "succeeded" })
    const taskRunning = makeTask({ id: "task-run", status: "running" })
    const bulkDeleteDeferred = Promise.withResolvers<Response>()

    withFetch((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase()
      if (url.includes("/models")) return jsonResponse([embModel1])
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeBase()])
      if (url.endsWith(`/knowledge-bases/${KB_ID}`)) {
        return jsonResponse(makeBase())
      }
      if (url.includes("/documents/options")) {
        return jsonResponse({ detail: "options failed" }, 500)
      }
      if (url.includes("/documents/page?")) return jsonResponse(makeDocPage([]))
      if (url.includes("/tasks/page?")) {
        return jsonResponse({
          items: [taskDone, taskRunning],
          total: 2,
          has_processing: true,
        })
      }
      if (method === "POST" && url.endsWith("/stop")) {
        return jsonResponse({ detail: "cancel failed" }, 500)
      }
      if (method === "DELETE" && url.includes("/tasks/task-done")) {
        return jsonResponse({ detail: "delete failed" }, 500)
      }
      if (method === "POST" && url.endsWith("/tasks/bulk-delete")) {
        return bulkDeleteDeferred.promise
      }
      return jsonResponse([])
    })

    renderPage(<KnowledgeBasePage initialDetailTab="tasks" />)
    await screen.findByRole("checkbox", { name: "选择任务 task-done" })

    // Desktop single task checkbox toggle (L1150-1157, L3548-3551)
    const rowCheckbox = screen.getByRole("checkbox", { name: "选择任务 task-done" }) as HTMLInputElement
    fireEvent.click(rowCheckbox)
    expect(rowCheckbox.checked).toBe(true)

    // Refresh tasks while task is selected -> runs selection filter (L964-967)
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    const refreshedRowCheckbox = (await screen.findByRole("checkbox", {
      name: "选择任务 task-done",
    })) as HTMLInputElement
    expect(refreshedRowCheckbox.checked).toBe(true)

    // Uncheck via select-all checkbox (L1165)
    const selectAll = screen.getByRole("checkbox", { name: "选择所有可删除任务" }) as HTMLInputElement
    fireEvent.click(selectAll)
    await waitFor(() => expect(refreshedRowCheckbox.checked).toBe(false))

    // Cancel running task failure (L1711-1712)
    fireEvent.pointerDown(screen.getByRole("button", { name: "操作 task-run" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "停止" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    // Delete single task: cancel confirm (L1727), then confirm and fail (L1745-1746)
    fireEvent.pointerDown(screen.getByRole("button", { name: "操作 task-done" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    await confirmDialog("取消")
    fireEvent.pointerDown(screen.getByRole("button", { name: "操作 task-done" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    await confirmDialog("删除")
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThanOrEqual(2)
    )

    // Bulk delete tasks: select, cancel confirm (L1769), then confirm -> spinner (L3357) -> fail (L1792-1793)
    fireEvent.click(refreshedRowCheckbox)
    fireEvent.click(screen.getByRole("button", { name: /批量删除/ }))
    await confirmDialog("取消")

    fireEvent.click(screen.getByRole("button", { name: /批量删除/ }))
    await confirmDialog("删除")
    await waitFor(() => expect(document.querySelector(".animate-spin")).toBeTruthy())
    await act(async () => {
      bulkDeleteDeferred.resolve(jsonResponse({ detail: "bulk fail" }, 500))
    })
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThanOrEqual(3)
    )

    // Switch to evaluation tab -> getKnowledgeDocumentOptions fails (L1081)
    fireEvent.click(screen.getByRole("button", { name: "检索评测" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThanOrEqual(4)
    )
  })
})
