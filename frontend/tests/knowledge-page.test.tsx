/* @jsxImportSource react */
import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"

import { KnowledgeBasePage } from "@/components/knowledge/knowledge-base-page"
import { KnowledgeUploadStateProvider } from "@/components/knowledge/knowledge-upload-state"
import { LanguageProvider } from "@/contexts/language-provider"
import type {
  KnowledgeBaseDetailTab,
  KnowledgeDocument,
  KnowledgeTask,
} from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { WorkspaceMember } from "@/lib/api/system"
import {
  knowledgeBaseDetailPath,
  parseKnowledgeBaseDetailTab,
} from "@/lib/knowledge-views"
import { PHONE_LIST_QUERY } from "@/lib/use-media-query"
import {
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  type FetchHandler,
} from "./helpers/dom"
import { knowledgePageResponse } from "./helpers/knowledge-pages"

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WS = "ws-1"
const KB_ID = "kb-1"

const adminUser = {
  id: "u-admin",
  username: "admin",
  email: "admin@app.local",
  name: "NexaFlow Admin",
  is_global_admin: true,
  must_change_password: false,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  workspaces: [
    { id: WS, name: "Test Workspace", is_default: true, role: "admin" },
  ],
  teams: [],
}

const memberUser = {
  ...adminUser,
  id: "u-member",
  username: "member",
  name: "Plain Member",
  is_global_admin: false,
  workspaces: [
    { id: WS, name: "Test Workspace", is_default: true, role: "member" },
  ],
}

const session = makeSession({
  me: { user: adminUser, memberships: [{ workspace_id: WS, role: "admin" }] },
})

const notifications: Array<[string, string]> = []
session.notify = ((kind: string, message: string) => {
  notifications.push([kind, message])
}) as unknown as typeof session.notify

mockUseSession(session)

const routeParams: Record<string, string> = {}
const pushes: string[] = []
const replaces: string[] = []
mockNextNavigation({
  params: routeParams,
  push: (href) => pushes.push(href),
  replace: (href) => replaces.push(href),
})

let fetchHandler: FetchHandler = () => jsonResponse([])
const originalFetch = globalThis.fetch
const originalMatchMedia = window.matchMedia
const deletedFixtureIds = new Set<string>()
function installFetchStub() {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    return Promise.resolve(fetchHandler(url, init)).then(async (response) => {
      if (response.ok && url.endsWith("/organize") && init?.method === "POST") {
        const { action, document_ids } = JSON.parse(String(init.body))
        if (action === "trash") for (const id of document_ids) deletedFixtureIds.add(id)
      }
      if (response.ok && init?.method === "DELETE") deletedFixtureIds.add(url.split("/").at(-1)!)
      if (response.ok && init?.method === "POST" && url.endsWith("/tasks/bulk-delete")) {
        const result = await response.clone().json()
        for (const id of result.deleted_task_ids ?? []) deletedFixtureIds.add(id)
      }
      return knowledgePageResponse(url, response, (path) => fetchHandler(path), deletedFixtureIds)
    })
  }) as typeof fetch
}
installFetchStub()

// Controllable IntersectionObserver so the infinite scroll hook can be driven.
class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  callback: IntersectionObserverCallback

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
    FakeIntersectionObserver.instances.push(this)
  }

  observe() {}
  unobserve() {}
  disconnect() {}

  triggerIntersect() {
    this.callback(
      [{ isIntersecting: true } as IntersectionObserverEntry],
      this as unknown as IntersectionObserver
    )
  }
}
;(
  globalThis as unknown as { IntersectionObserver: unknown }
).IntersectionObserver = FakeIntersectionObserver

function resetSession() {
  session.selectedWorkspaceId = WS
  session.token = "test-token"
  session.getToken = () => session.token
  session.me = {
    user: adminUser,
    memberships: [{ workspace_id: WS, role: "admin" }],
  }
}

async function respondToConfirm(label: string) {
  const dialog = await screen.findByRole("dialog", { name: "确认操作" })
  fireEvent.click(within(dialog).getByRole("button", { name: label }))
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "确认操作" })).toBeNull()
  )
}

afterEach(() => {
  cleanup()
  setSystemTime()
  window.matchMedia = originalMatchMedia
  notifications.length = 0
  deletedFixtureIds.clear()
  pushes.length = 0
  replaces.length = 0
  for (const key of Object.keys(routeParams)) delete routeParams[key]
  FakeIntersectionObserver.instances.length = 0
  fetchHandler = () => jsonResponse([])
  globalThis.fetch = originalFetch
  installFetchStub()
  resetSession()
})

function makeKnowledgeBase(overrides: Record<string, unknown> = {}) {
  return {
    id: KB_ID,
    workspace_id: WS,
    name: "KB Alpha",
    description: "Alpha docs",
    status: "active",
    embedding_model_id: "model-emb",
    reranker_model_id: null,
    created_by_user_id: "u-admin",
    created_by_name: "NexaFlow Admin",
    created_by_username: "admin",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    permission: "edit",
    document_count: 3,
    char_count: 1200,
    ...overrides,
  }
}

const embeddingModel: RegisteredModel = {
  id: "model-emb",
  workspace_id: WS,
  name: "text-embedding-pro",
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
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
}

const rerankerModel: RegisteredModel = {
  ...embeddingModel,
  id: "model-rerank",
  name: "rerank-pro",
  model_type: "RERANKER",
  model_name: "bge-reranker-v2-m3",
}

const models = [embeddingModel, rerankerModel]

function makeDocument(
  overrides: Record<string, unknown> = {}
): KnowledgeDocument {
  return {
    id: "doc-1",
    workspace_id: WS,
    knowledge_base_id: KB_ID,
    filename: "guide.md",
    content_type: "text/markdown",
    size_bytes: 2048,
    attachment_id: "att-1",
    meta: {},
    status: "indexed",
    is_active: true,
    chunk_count: 4,
    last_error: null,
    created_by_user_id: "u-admin",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  }
}

function makeTask(overrides: Record<string, unknown> = {}): KnowledgeTask {
  return {
    id: "task-1",
    workspace_id: WS,
    knowledge_base_id: KB_ID,
    document_id: "doc-1",
    task_type: "parse",
    status: "succeeded",
    attempts: 1,
    max_attempts: 3,
    total_items: 10,
    processed_items: 10,
    last_error: null,
    created_by_user_id: "u-admin",
    started_at: null,
    finished_at: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  }
}

const otherMember: WorkspaceMember = {
  user: {
    id: "u-other",
    username: "other",
    email: "other@app.local",
    name: "Other User",
    is_global_admin: false,
    must_change_password: false,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    workspaces: [],
    teams: [],
  },
  role: "member",
}

/** Render the page with the default list fetch fixtures. */
function renderListPage() {
  fetchHandler = (url) => {
    if (url.includes("/models")) return jsonResponse(models)
    if (url.includes("/knowledge-bases?"))
      return jsonResponse([makeKnowledgeBase()])
    return jsonResponse([])
  }
  renderPage(<KnowledgeBasePage />)
}

function openMenu(trigger: HTMLElement) {
  fireEvent.pointerDown(trigger)
}

function cardElement(kbName: string) {
  return screen.getByRole("button", { name: new RegExp(kbName) })
}

function visibleKnowledgeBaseNames() {
  return screen
    .getAllByRole("heading", { level: 2 })
    .map((heading) => heading.textContent)
}

/** Filename buttons in DOM order (they carry title but no aria-label). */
function filenameButtons() {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>("button[title]")
  ).filter((button) => !button.hasAttribute("aria-label"))
}

function visibleFilenames() {
  return filenameButtons().map((button) => button.getAttribute("title") ?? "")
}

/** Header sort buttons vs the sort dropdown trigger share labels. */
function sortHeaderButton(name: string) {
  return screen
    .getAllByRole("button", { name })
    .find((button) => !button.hasAttribute("aria-haspopup"))!
}

// ---------------------------------------------------------------------------
// List view
// ---------------------------------------------------------------------------

describe("KnowledgeBasePage list view", () => {
  test("sorts knowledge bases and shows their update time", async () => {
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([
          makeKnowledgeBase({
            id: "kb-alpha",
            name: "Alpha",
            created_at: "2026-09-02T00:00:00Z",
            updated_at: "2026-09-01T00:00:00Z",
          }),
          makeKnowledgeBase({
            id: "kb-bravo",
            name: "Bravo",
            created_at: "2026-09-01T00:00:00Z",
            updated_at: "2026-09-02T00:00:00Z",
          }),
          makeKnowledgeBase({
            id: "kb-charlie",
            name: "Charlie",
            created_at: "2026-09-03T00:00:00Z",
            updated_at: "2026-09-03T00:00:00Z",
          }),
        ])
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await screen.findByText("Charlie")
    expect(visibleKnowledgeBaseNames()).toEqual(["Charlie", "Bravo", "Alpha"])
    expect(screen.getAllByText(/创建者：\S+ · \d{4}\//)).toHaveLength(3)

    const sortTrigger = screen.getByRole("button", { name: "排序" })
    fireEvent.pointerDown(sortTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "创建时间" }))
    expect(visibleKnowledgeBaseNames()).toEqual(["Charlie", "Alpha", "Bravo"])

    fireEvent.pointerDown(sortTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "名称" }))
    expect(visibleKnowledgeBaseNames()).toEqual(["Alpha", "Bravo", "Charlie"])
  })

  test("keeps knowledge bases from folders the viewer cannot see under the root", async () => {
    session.me = {
      user: memberUser,
      memberships: [{ workspace_id: WS, role: "member" }],
    }
    fetchHandler = (url) => {
      if (url.includes("/resource-folders")) return jsonResponse([])
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([
          makeKnowledgeBase({
            id: "kb-filed-elsewhere",
            name: "Filed Elsewhere",
            folder_id: "folder-of-another-user",
          }),
        ])
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await screen.findByText("Filed Elsewhere")
    expect(visibleKnowledgeBaseNames()).toEqual(["Filed Elsewhere"])
  })

  test("lets a plain member create a folder from the tree", async () => {
    const created: Array<Record<string, unknown>> = []
    session.me = {
      user: memberUser,
      memberships: [{ workspace_id: WS, role: "member" }],
    }
    fetchHandler = (url, init) => {
      if (url.includes("/resource-folders") && init?.method === "POST") {
        created.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return jsonResponse({
          id: "folder-member",
          workspace_id: WS,
          resource_type: "knowledge",
          parent_id: null,
          name: "我的目录",
          created_by_user_id: memberUser.id,
          created_at: "2026-09-10T00:00:00Z",
          updated_at: "2026-09-10T00:00:00Z",
        })
      }
      if (url.includes("/resource-folders")) return jsonResponse([])
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([makeKnowledgeBase()])
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await screen.findByText("KB Alpha")
    fireEvent.click(screen.getByLabelText("新建子文件夹"))
    fireEvent.change(screen.getByPlaceholderText("文件夹名称"), {
      target: { value: "我的目录" },
    })
    fireEvent.submit(screen.getByPlaceholderText("文件夹名称").closest("form")!)

    await waitFor(() =>
      expect(created).toEqual([
        {
          name: "我的目录",
          resource_type: "knowledge",
          parent_id: null,
        },
      ])
    )
    expect(await screen.findByText("我的目录")).toBeTruthy()
  })

  const destinationFolder = {
    id: "folder-1",
    workspace_id: WS,
    resource_type: "knowledge",
    parent_id: null,
    name: "制度资料",
    created_by_user_id: "u-admin",
    created_at: "2026-09-05T00:00:00Z",
    updated_at: "2026-09-05T00:00:00Z",
  }

  test("keeps a single resource in place on move failure and retries the same target", async () => {
    const moves: unknown[] = []
    fetchHandler = (url, init) => {
      if (url.endsWith("/resource-folders/resources/move")) {
        moves.push(JSON.parse(String(init?.body)))
        return moves.length === 1
          ? jsonResponse({ detail: "move failed" }, 400)
          : new Response(null, { status: 204 })
      }
      if (url.includes("/resource-folders"))
        return jsonResponse([destinationFolder])
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await screen.findByText("KB Alpha")
    openMenu(within(cardElement("KB Alpha")).getByTitle("更多"))
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "移动到文件夹" })
    )
    const dialog = await screen.findByRole("dialog", { name: "移动到文件夹" })
    const destination = within(dialog).getByRole("button", { name: "制度资料" })
    fireEvent.click(destination)
    expect(
      await within(dialog).findByText("输入参数无效，请检查后重试")
    ).toBeTruthy()
    expect(screen.getByText("KB Alpha")).toBeTruthy()

    fireEvent.click(destination)
    await screen.findByText("没有匹配的知识库")
    expect(screen.queryByRole("dialog", { name: "移动到文件夹" })).toBeNull()
    const request = {
      resource_type: "knowledge",
      resource_id: "kb-1",
      folder_id: "folder-1",
    }
    expect(moves).toEqual([request, request])
    fireEvent.click(screen.getByText("制度资料"))
    expect(await screen.findByText("KB Alpha")).toBeTruthy()
  })

  test("batch moves only selected knowledge bases matching the current filter", async () => {
    const moves: unknown[] = []
    fetchHandler = (url, init) => {
      if (url.includes("/resource-folders/resources/move-batch")) {
        moves.push(JSON.parse(String(init?.body)))
        return new Response(null, { status: 204 })
      }
      if (url.includes("/resource-folders"))
        return jsonResponse([destinationFolder])
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([
          makeKnowledgeBase(),
          makeKnowledgeBase({ id: "kb-2", name: "KB Beta" }),
          makeKnowledgeBase({ id: "kb-3", name: "HR Handbook" }),
        ])
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await screen.findByText("KB Alpha")
    expect(screen.queryByRole("checkbox", { name: "选择 KB Alpha" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }))
    const alphaCard = cardElement("KB Alpha")
    const alphaCheckbox = screen.getByRole("checkbox", {
      name: "选择 KB Alpha",
    }) as HTMLInputElement

    fireEvent.click(alphaCard)
    expect(alphaCheckbox.checked).toBe(true)
    expect(screen.getByText("已选择 1 项")).toBeTruthy()

    fireEvent.click(alphaCard)
    expect(alphaCheckbox.checked).toBe(false)
    expect(screen.getByText("已选择 0 项")).toBeTruthy()

    fireEvent.click(alphaCard)
    fireEvent.keyDown(cardElement("KB Beta"), { key: " " })
    fireEvent.click(cardElement("HR Handbook"))
    expect(screen.getByText("已选择 3 项")).toBeTruthy()
    const search = screen.getByPlaceholderText("搜索知识库...")
    fireEvent.change(search, { target: { value: "KB" } })
    expect(screen.getByText("已选择 2 项")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "移动到文件夹" }))
    const dialog = await screen.findByRole("dialog", { name: "移动到文件夹" })
    fireEvent.click(within(dialog).getByRole("button", { name: "制度资料" }))

    await waitFor(() =>
      expect(moves).toEqual([
        {
          resource_type: "knowledge",
          resource_ids: ["kb-1", "kb-2"],
          folder_id: "folder-1",
        },
      ])
    )
    await screen.findByText("没有匹配的知识库")
    fireEvent.change(search, { target: { value: "" } })
    expect(visibleKnowledgeBaseNames()).toEqual(["HR Handbook"])
  })

  test("renders knowledge base cards with stats and badges", async () => {
    renderListPage()

    await waitFor(() => {
      expect(screen.getByText("KB Alpha")).toBeTruthy()
    })
    expect(screen.getByText("Alpha docs")).toBeTruthy()
    expect(screen.getByText(/^创建者：我 · /)).toBeTruthy()
    expect(screen.getByText("已启用")).toBeTruthy() // StatusBadge
    expect(screen.getByText("可编辑")).toBeTruthy() // PermissionBadge
    expect(screen.getByText("文档数")).toBeTruthy()
    expect(screen.getByText("字符数")).toBeTruthy()
    expect(screen.getByText("已加载全部")).toBeTruthy()
    // 1.2K char count (1200 / 1000 with one decimal)
    expect(screen.getByText("1.2K")).toBeTruthy()
  })

  test("shows the loading spinner while the initial fetch is pending", async () => {
    const resolvers: Array<(value: Response) => void> = []
    fetchHandler = () =>
      new Promise<Response>((resolve) => {
        resolvers.push(resolve)
      })

    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(document.querySelector(".animate-spin")).toBeTruthy()
    })
    expect(resolvers.length).toBeGreaterThanOrEqual(2) // bases + models

    for (const resolve of resolvers) {
      resolve(jsonResponse([makeKnowledgeBase()]))
    }
    await waitFor(() => {
      expect(screen.getByText("KB Alpha")).toBeTruthy()
    })
  })

  test("filters cards by search and shows no-match state", async () => {
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([
          makeKnowledgeBase(),
          makeKnowledgeBase({
            id: "kb-2",
            name: "HR Handbook",
            description: "People policy",
            created_by_user_id: "u-other",
            created_by_name: "Fuhua",
            created_by_username: "Yang",
          }),
        ])
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(screen.getByText("KB Alpha")).toBeTruthy()
    })
    const search = screen.getByPlaceholderText("搜索知识库...")
    fireEvent.change(search, { target: { value: "HR" } })
    expect(screen.getByText("HR Handbook")).toBeTruthy()
    expect(screen.getByText(/^创建者：Fuhua · Yang · /)).toBeTruthy()
    expect(screen.queryByText("KB Alpha")).toBeNull()

    fireEvent.change(search, { target: { value: "zzz" } })
    expect(screen.getByText("没有匹配的知识库")).toBeTruthy()

    fireEvent.change(search, { target: { value: "  " } })
    expect(screen.getByText("KB Alpha")).toBeTruthy()
  })

  test("renders the empty state when no knowledge bases exist", async () => {
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse([])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(screen.getByText("还没有知识库")).toBeTruthy()
    })
    expect(
      screen.getByText(
        "创建知识库后，你可以上传文档、配置检索方式，并让应用调用这些知识。"
      )
    ).toBeTruthy()
  })

  test("shows workspace placeholder when no workspace is selected", async () => {
    ;(session as { selectedWorkspaceId: string | null }).selectedWorkspaceId =
      null
    renderPage(<KnowledgeBasePage />)

    expect(screen.getByText("先选择工作空间")).toBeTruthy()
    expect(screen.getByText("新建知识库")).toBeTruthy()
  })

  test("notifies an error when the initial list fetch fails", async () => {
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse([])
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse({ detail: "boom" }, 500)
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe("服务暂时不可用，请稍后重试")
    expect(screen.queryByText("还没有知识库")).toBeNull()
    fetchHandler = () => jsonResponse([])
    fireEvent.click(within(screen.getByRole("alert")).getByText("重试"))
    await screen.findByText("还没有知识库")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("notifies an error when the response is not JSON", async () => {
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse([])
      if (url.includes("/knowledge-bases?")) {
        return new Response("not json at all", { status: 200 })
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
  })

  test("checks later pages when selecting a folder with no first-page matches", async () => {
    const offsets: number[] = []
    const bases = Array.from({ length: 101 }, (_, index) =>
      makeKnowledgeBase({
        id: `kb-${index}`,
        name: `KB ${index}`,
        folder_id: index === 50 || index === 100 ? "folder-1" : null,
      })
    )
    fetchHandler = (url) => {
      if (url.includes("/resource-folders")) {
        return jsonResponse([
          { id: "folder-1", parent_id: null, name: "Archive" },
        ])
      }
      if (url.includes("/knowledge-bases?")) {
        const offset = Number(
          new URL(url, "http://localhost").searchParams.get("offset")
        )
        offsets.push(offset)
        return jsonResponse(bases.slice(offset, offset + 50))
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    await screen.findByText("KB 0")
    expect(offsets).toEqual([0])
    fireEvent.click(await screen.findByText("Archive"))
    expect(screen.queryByText("没有匹配的知识库")).toBeNull()
    await screen.findByText("KB 100")
    expect(screen.getByText("KB 50")).toBeTruthy()
    expect(screen.queryByText("KB 0")).toBeNull()
    expect(offsets).toEqual([0, 50, 100])
  })

  test("loads more cards through the infinite scroll sentinel", async () => {
    const firstBatch = Array.from({ length: 50 }, (_, index) =>
      makeKnowledgeBase({ id: `kb-${index}`, name: `KB ${index}` })
    )
    const secondBatch = Array.from({ length: 3 }, (_, index) =>
      makeKnowledgeBase({ id: `kb-50-${index}`, name: `KB 50-${index}` })
    )
    const requestedOffsets: string[] = []
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        const offset = new URL(url, "http://localhost").searchParams.get(
          "offset"
        )
        requestedOffsets.push(offset ?? "")
        return jsonResponse(offset === "50" ? secondBatch : firstBatch)
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(screen.getByText("KB 0")).toBeTruthy()
    })
    expect(FakeIntersectionObserver.instances.length).toBeGreaterThan(0)
    FakeIntersectionObserver.instances[0].triggerIntersect()

    await waitFor(() => {
      expect(screen.getByText("KB 50-0")).toBeTruthy()
    })
    expect(requestedOffsets).toEqual(["0", "50"])
    expect(screen.getByText("已加载全部")).toBeTruthy()
  })

  test("does not load more cards when the initial batch is complete", async () => {
    let listRequests = 0
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        listRequests += 1
        return jsonResponse([makeKnowledgeBase()])
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(screen.getByText("已加载全部")).toBeTruthy()
    })
    expect(listRequests).toBe(1)
    FakeIntersectionObserver.instances[0].triggerIntersect()
    await waitFor(() => expect(listRequests).toBe(1))
  })

  test("reports an error when loading more cards fails", async () => {
    const firstBatch = Array.from({ length: 50 }, (_, index) =>
      makeKnowledgeBase({ id: `kb-${index}`, name: `KB ${index}` })
    )
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        const offset = new URL(url, "http://localhost").searchParams.get(
          "offset"
        )
        if (offset === "50") {
          return jsonResponse({ detail: "load more boom" }, 500)
        }
        return jsonResponse(firstBatch)
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("KB 0")).toBeTruthy())
    FakeIntersectionObserver.instances[0].triggerIntersect()
    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("shows the loading indicator while fetching more cards", async () => {
    const firstBatch = Array.from({ length: 50 }, (_, index) =>
      makeKnowledgeBase({ id: `kb-${index}`, name: `KB ${index}` })
    )
    let resolveMore: ((response: Response) => void) | null = null
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        const offset = new URL(url, "http://localhost").searchParams.get(
          "offset"
        )
        if (offset === "50") {
          return new Promise<Response>((resolve) => {
            resolveMore = resolve
          })
        }
        return jsonResponse(firstBatch)
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("KB 0")).toBeTruthy())
    FakeIntersectionObserver.instances[0].triggerIntersect()
    await waitFor(() => {
      expect(screen.getByText("正在加载")).toBeTruthy()
    })
    ;(resolveMore as ((response: Response) => void) | null)?.(
      jsonResponse([makeKnowledgeBase({ id: "kb-extra", name: "KB extra" })])
    )
    await waitFor(() => {
      expect(screen.getByText("KB extra")).toBeTruthy()
    })
    expect(screen.queryByText("正在加载")).toBeNull()
  })

  test("reloads the list when returning from a knowledge base detail", async () => {
    let listRequests = 0
    routeParams.id = KB_ID
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        listRequests += 1
        return jsonResponse([makeKnowledgeBase()])
      }
      if (url.includes("/documents")) return jsonResponse([])
      return jsonResponse([])
    }
    const { rerender } = renderPage(<KnowledgeBasePage />)
    await waitFor(() => {
      expect(listRequests).toBe(1)
    })

    // Returning to the list (params cleared) refreshes the list stats.
    delete routeParams.id
    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <KnowledgeBasePage />
      </LanguageProvider>
    )
    await waitFor(() => {
      expect(listRequests).toBe(2)
    })
    expect(screen.getByText("KB Alpha")).toBeTruthy()
  })

  test("reports an error when the knowledge base update fails", async () => {
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "PATCH" && url.includes("/knowledge-bases")) {
        return jsonResponse(
          { detail: "Knowledge base name already exists." },
          409
        )
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    fireEvent.click(screen.getByRole("button", { name: "编辑知识库" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByLabelText("知识库名称"), {
      target: { value: "KB X" },
    })
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "知识库名称已存在"
    )
  })

  test("does not resurrect a deleted card when an older list snapshot arrives", async () => {
    let listRequests = 0
    let holdListResponse = false
    let bearer = "test-token"
    session.getToken = () => bearer
    const late = Promise.withResolvers<Response>()
    fetchHandler = (url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 })
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        listRequests += 1
        return holdListResponse ? late.promise : jsonResponse([makeKnowledgeBase()])
      }
      return jsonResponse([])
    }
    const page = renderPage(<KnowledgeBasePage />)
    await screen.findByText("KB Alpha")
    openMenu(within(cardElement("KB Alpha")).getByTitle("更多"))
    fireEvent.click(await screen.findByText("永久删除知识库"))
    await screen.findByRole("dialog", { name: "确认操作" })
    const requestsBeforeRefresh = listRequests
    bearer = "refreshed-token"
    page.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <KnowledgeBasePage />
      </LanguageProvider>
    )
    expect(listRequests).toBe(requestsBeforeRefresh)
    routeParams.id = KB_ID
    page.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <KnowledgeBasePage />
      </LanguageProvider>
    )
    holdListResponse = true
    delete routeParams.id
    page.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <KnowledgeBasePage />
      </LanguageProvider>
    )
    await waitFor(() => expect(listRequests).toBeGreaterThan(requestsBeforeRefresh))
    await respondToConfirm("删除")
    await waitFor(() =>
      expect(notifications.some(([, msg]) => msg === "知识库已删除")).toBe(true)
    )
    late.resolve(jsonResponse([makeKnowledgeBase()]))
    await waitFor(() =>
      expect(Boolean(screen.queryByText("正在加载"))).toBe(false)
    )
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(Boolean(screen.queryByText("KB Alpha"))).toBe(false)
  })

  test("reports an error when deleting a knowledge base fails", async () => {
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "DELETE")
        return jsonResponse({ detail: "delete boom" }, 500)
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    openMenu(within(cardElement("KB Alpha")).getByTitle("更多"))
    fireEvent.click(await screen.findByText("永久删除知识库"))
    await respondToConfirm("删除")

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("creates a knowledge base from the dialog", async () => {
    const requests: Array<{ url: string; method: string; body: string }> = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      requests.push({ url, method, body: String(init?.body ?? "") })
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases") && method === "POST") {
        return jsonResponse(makeKnowledgeBase({ id: "kb-new", name: "New KB" }))
      }
      if (url.includes("/knowledge-bases?")) return jsonResponse([])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(screen.getByText("还没有知识库")).toBeTruthy()
    })
    // Header button and empty-state button both say 新建知识库.
    fireEvent.click(screen.getAllByText("新建知识库")[0])

    const dialog = await screen.findByRole("dialog")
    expect(
      within(dialog).getByText("配置知识库名称、描述和检索模型。")
    ).toBeTruthy()

    const nameInput = within(dialog).getByLabelText("知识库名称") as HTMLInputElement
    expect(nameInput.maxLength).toBe(120)
    expect((within(dialog).getByLabelText("描述") as HTMLTextAreaElement).maxLength).toBe(2000)
    fireEvent.change(nameInput, { target: { value: "   " } })
    expect((within(dialog).getByRole("button", { name: "新建知识库" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(nameInput, { target: { value: " New KB " } })
    fireEvent.change(within(dialog).getByLabelText("描述"), {
      target: { value: "Fresh docs" },
    })
    fireEvent.click(within(dialog).getByRole("button", { name: "新建知识库" }))

    await waitFor(() => {
      expect(screen.getByText("New KB")).toBeTruthy()
    })
    expect(
      notifications.some(
        ([kind, msg]) => kind === "success" && msg === "知识库已新建"
      )
    ).toBe(true)
    const create = requests.find((request) => request.method === "POST")
    expect(create?.url).toContain("/knowledge-bases")
    expect(JSON.parse(create?.body ?? "{}")).toEqual({
      name: "New KB",
      description: "Fresh docs",
      embedding_model_id: null,
      reranker_model_id: null,
    })
    // Dialog closes after success.
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull()
    })
  })

  test("reports an error when create fails", async () => {
    fetchHandler = (url, init) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases") && init?.method === "POST") {
        return jsonResponse({ detail: "name taken" }, 400)
      }
      if (url.includes("/knowledge-bases?")) return jsonResponse([])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("还没有知识库")).toBeTruthy())
    fireEvent.click(screen.getAllByText("新建知识库")[0])
    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByLabelText("知识库名称"), {
      target: { value: "New KB" },
    })
    fireEvent.click(within(dialog).getByRole("button", { name: "新建知识库" }))

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "输入参数无效，请检查后重试"
    )
  })

  test("edits a knowledge base from the card pencil button", async () => {
    const requests: Array<{ method: string; body: string }> = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      requests.push({ method, body: String(init?.body ?? "") })
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?") && method === "GET") {
        return jsonResponse([makeKnowledgeBase()])
      }
      if (url.includes("/knowledge-bases") && method === "PATCH") {
        return jsonResponse(makeKnowledgeBase({ name: "KB Renamed" }))
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    fireEvent.click(screen.getByRole("button", { name: "编辑知识库" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("更新知识库名称和描述。")).toBeTruthy()
    const nameInput = within(dialog).getByLabelText(
      "知识库名称"
    ) as HTMLInputElement
    expect(nameInput.value).toBe("KB Alpha")
    fireEvent.change(nameInput, { target: { value: "KB Renamed" } })
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))

    await waitFor(() => {
      expect(screen.getByText("KB Renamed")).toBeTruthy()
    })
    expect(notifications.some(([, msg]) => msg === "知识库已更新")).toBe(true)
    const patch = requests.find((request) => request.method === "PATCH")
    expect(JSON.parse(patch?.body ?? "{}")).toMatchObject({
      name: "KB Renamed",
    })
  })

  test("archives and restores a knowledge base from the card menu", async () => {
    const requests: Array<{ method: string; body: string }> = []
    let current = makeKnowledgeBase()
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "PATCH" && url.includes("/knowledge-bases")) {
        requests.push({ method, body: String(init?.body ?? "") })
        current = { ...current, status: JSON.parse(String(init?.body)).status }
        return jsonResponse(current)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([current])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    const card = cardElement("KB Alpha")
    openMenu(within(card).getByTitle("更多"))
    fireEvent.click(await screen.findByText("归档知识库"))

    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "知识库已归档")).toBe(true)
    })
    expect(screen.getByText("已归档")).toBeTruthy()
    expect(requests[0]).toMatchObject({ method: "PATCH" })
    expect(JSON.parse(requests[0].body)).toEqual({ status: "archived" })

    openMenu(
      within(screen.getByRole("button", { name: /KB Alpha/ })).getByTitle(
        "更多"
      )
    )
    fireEvent.click(await screen.findByText("恢复知识库"))
    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "知识库已恢复")).toBe(true)
    })
    expect(screen.getByText("已启用")).toBeTruthy()
  })

  test("reports permission errors from archive as a notification", async () => {
    fetchHandler = (url, init) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (
        url.includes("/knowledge-bases?") &&
        (init?.method ?? "GET") === "GET"
      ) {
        return jsonResponse([makeKnowledgeBase()])
      }
      if (init?.method === "PATCH")
        return jsonResponse({ detail: "没有权限" }, 403)
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    openMenu(within(cardElement("KB Alpha")).getByTitle("更多"))
    fireEvent.click(await screen.findByText("归档知识库"))

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "资源不存在或无权访问"
    )
  })

  test("deletes a knowledge base after confirmation", async () => {
    const deletes: string[] = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "DELETE") deletes.push(url)
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    openMenu(within(cardElement("KB Alpha")).getByTitle("更多"))
    fireEvent.click(await screen.findByText("永久删除知识库"))
    await respondToConfirm("取消")
    expect(deletes).toHaveLength(0)

    openMenu(within(cardElement("KB Alpha")).getByTitle("更多"))
    fireEvent.click(await screen.findByText("永久删除知识库"))
    await respondToConfirm("删除")

    await waitFor(() => {
      expect(deletes.length).toBe(1)
    })
    expect(deletes[0]).toContain("/knowledge-bases/kb-1")
    expect(notifications.some(([, msg]) => msg === "知识库已删除")).toBe(true)
    await waitFor(() => expect(screen.queryByText("KB Alpha")).toBeNull())
    expect(screen.getByText("还没有知识库")).toBeTruthy()
  })

  test("opens a knowledge base on click and on Enter key", async () => {
    renderListPage()
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    fireEvent.click(cardElement("KB Alpha"))
    expect(pushes).toContain(`/app/knowledge/${KB_ID}`)

    fireEvent.keyDown(cardElement("KB Alpha"), { key: "Enter" })
    expect(
      pushes.filter((href) => href === `/app/knowledge/${KB_ID}`).length
    ).toBe(2)
  })

  test("does not open a knowledge base when a menu item is clicked", async () => {
    renderListPage()
    await waitFor(() => expect(screen.getByText("KB Alpha")).toBeTruthy())

    openMenu(within(cardElement("KB Alpha")).getByTitle("更多"))
    fireEvent.click(await screen.findByText("资源授权"))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeTruthy())
    expect(pushes).toHaveLength(0)
  })

  test("returns null when there is no session token", () => {
    session.token = ""
    const { container } = renderPage(<KnowledgeBasePage />)
    expect(container.firstChild).toBeNull()
  })

  test("keeps the list hidden while an upload route resolves its knowledge base", async () => {
    routeParams.id = KB_ID
    const pending = Promise.withResolvers<Response>()
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return pending.promise
      if (url.includes("/documents")) return jsonResponse([])
      return jsonResponse([])
    }
    renderPage(
      <KnowledgeUploadStateProvider>
        <KnowledgeBasePage uploadStep="files" />
      </KnowledgeUploadStateProvider>
    )

    expect(screen.queryAllByText("新建知识库")).toHaveLength(0)
    expect(screen.getByRole("status")).toBeTruthy()
    pending.resolve(jsonResponse([makeKnowledgeBase()]))
    expect(await screen.findByText("选择导入文件")).toBeTruthy()
  })

  test("redirects away when an upload step is active without edit permission", async () => {
    routeParams.id = KB_ID
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([makeKnowledgeBase({ permission: "view" })])
      }
      if (url.includes("/documents")) return jsonResponse([])
      return jsonResponse([])
    }
    const { container } = renderPage(<KnowledgeBasePage uploadStep="files" />)

    await waitFor(() => {
      expect(replaces).toContain(`/app/knowledge/${KB_ID}`)
    })
    expect(container.firstChild).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Detail view — documents tab
// ---------------------------------------------------------------------------

function setPhoneListLayout(phone: boolean) {
  window.matchMedia = (query) => ({
    matches: phone && query === PHONE_LIST_QUERY,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })
}

function renderDetailPage(
  options: {
    knowledgeBases?: Array<Record<string, unknown>>
    documents?: KnowledgeDocument[]
    models?: RegisteredModel[]
    initialDetailTab?: KnowledgeBaseDetailTab
  } = {}
) {
  const knowledgeBases = options.knowledgeBases ?? [makeKnowledgeBase()]
  const documents = options.documents ?? []
  fetchHandler = (url) => {
    if (url.includes("/models")) return jsonResponse(options.models ?? models)
    if (url.includes("/knowledge-bases?")) return jsonResponse(knowledgeBases)
    if (url.includes("/documents")) return jsonResponse(documents)
    if (url.includes("/tasks")) return jsonResponse([])
    if (url.includes("/members")) return jsonResponse([])
    return jsonResponse([])
  }
  routeParams.id = KB_ID
  return renderPage(
    <KnowledgeBasePage initialDetailTab={options.initialDetailTab} />
  )
}

describe("KnowledgeBasePage documents tab", () => {
  test("opens a personal miss for testing without submitting a query", async () => {
    routeParams.id = KB_ID
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.endsWith("/usage")) return jsonResponse({
        queries: 4, hits: 3, average_ms: 20, indexed_tokens: 120,
        documents: [{ id: "doc-1", filename: "guide.md", count: 3 }],
        misses: [{ question: "How to start?", count: 1 }],
        applications: [{ id: "app-1", name: "Support", app_type: "workflow" }],
      })
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage initialDetailTab="usage" />)
    expect(await screen.findByText("75.0%")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Support 工作流" }).getAttribute("href")).toBe("/app/apps/app-1")
    fireEvent.click(screen.getByRole("button", { name: "复测" }))
    expect((await screen.findByLabelText("查询内容") as HTMLTextAreaElement).value).toBe("How to start?")
  })

  test("submits one web page from More and reports unchanged content", async () => {
    routeParams.id = KB_ID
    let submitted: unknown
    fetchHandler = (url, init) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.endsWith("/sync-web")) {
        submitted = JSON.parse(String(init?.body))
        return jsonResponse({ changed: false, document_id: "doc-1" })
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage />)
    openMenu(await screen.findByRole("button", { name: "更多操作" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "同步网页" }))
    const input = await screen.findByLabelText("网页地址")
    fireEvent.change(input, { target: { value: "https://example.com/docs" } })
    fireEvent.submit(input.closest("form")!)
    await waitFor(() => expect(notifications.some(([, msg]) => msg === "网页内容没有变化")).toBe(true))
    expect(submitted).toEqual({ url: "https://example.com/docs", folder: "" })
  })

  test("keeps the list hidden while resolving a direct link beyond the first page", async () => {
    routeParams.id = KB_ID
    const pending = Promise.withResolvers<Response>()
    let requested = false
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([makeKnowledgeBase({ id: "other", name: "Other" })])
      }
      if (url.endsWith(`/knowledge-bases/${KB_ID}`)) {
        requested = true
        return pending.promise
      }
      return jsonResponse([])
    }
    renderPage(<KnowledgeBasePage initialDetailTab="settings" />)
    expect(screen.queryAllByText("新建知识库")).toHaveLength(0)
    await waitFor(() => expect(requested).toBe(true))
    expect(screen.getByRole("status")).toBeTruthy()
    expect(screen.queryByText("Other")).toBeNull()
    expect(replaces).toHaveLength(0)
    pending.resolve(jsonResponse(makeKnowledgeBase()))
    expect(await screen.findByText("Alpha docs")).toBeTruthy()
    expect(screen.queryAllByText("新建知识库")).toHaveLength(0)
  })

  test("offers a way back if the linked knowledge base cannot be loaded", async () => {
    routeParams.id = KB_ID
    fetchHandler = (url) =>
      url.endsWith(`/knowledge-bases/${KB_ID}`)
        ? jsonResponse({ detail: "Not found" }, 404)
        : jsonResponse([])
    renderPage(<KnowledgeBasePage />)
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(screen.queryAllByText("新建知识库")).toHaveLength(0)
    fireEvent.click(screen.getByRole("button", { name: "返回" }))
    expect(pushes).toContain("/app/knowledge")
  })

  test("a detail route without a workspace does not wait indefinitely", () => {
    routeParams.id = KB_ID
    ;(session as { selectedWorkspaceId: string | null }).selectedWorkspaceId =
      null
    renderPage(<KnowledgeBasePage />)
    expect(screen.getByText("当前没有可用工作空间")).toBeTruthy()
    expect(screen.queryAllByText("新建知识库")).toHaveLength(0)
  })

  test.each([
    ["待向量化及向量化失败项", "unsuccessful"],
    ["全部重新向量化", "all"],
    ["重试向量化失败项", "failed"],
  ] as const)("queues the whole knowledge base using %s without a selection", async (label, scope) => {
    const requests: Array<{ url: string; body: unknown }> = []
    let queued = false
    fetchHandler = (url, init) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.endsWith("/documents/index") && init?.method === "POST") {
        requests.push({ url, body: JSON.parse(String(init.body)) })
        queued = true
        return jsonResponse({ queued_count: 125 })
      }
      if (url.includes("/documents/page?")) return jsonResponse({
        items: [makeDocument({ status: queued ? "index_queued" : "index_failed", last_error: queued ? null : "old provider error" })],
        total: 125,
        summary: { total: 125, indexed: 0, indexing: 0, pending: queued ? 125 : 0, failed: queued ? 0 : 125, processing: queued ? 125 : 0 },
        active_rebuild_task: null, document_tasks: [],
      })
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    await screen.findByText("请求失败")
    openMenu(screen.getByRole("button", { name: "向量化" }))
    expect(screen.queryByRole("menuitem", { name: "所选文档" })).toBeNull()
    fireEvent.click(await screen.findByRole("menuitem", { name: label }))
    if (scope === "all") await respondToConfirm("全部重新向量化")
    await waitFor(() => expect(requests).toEqual([{
      url: `/api/v1/workspaces/${WS}/knowledge-bases/${KB_ID}/documents/index`, body: { scope },
    }]))
    await waitFor(() => expect(notifications).toContainEqual(["success", "已提交 125 个向量化任务"]))
    await waitFor(() => expect(screen.queryByText("请求失败")).toBeNull())
    expect(within(screen.getByRole("button", { name: "待向量化" })).getByText("125")).toBeTruthy()
  })

  test("reports a whole-base indexing error without clearing the document error", async () => {
    fetchHandler = (url, init) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.endsWith("/documents/index") && init?.method === "POST") return jsonResponse({ detail: "queue unavailable" }, 503)
      if (url.includes("/documents")) return jsonResponse([makeDocument({ status: "index_failed", last_error: "old error" })])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    await screen.findByText("请求失败")
    openMenu(screen.getByRole("button", { name: "向量化" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "待向量化及向量化失败项" }))
    await waitFor(() => expect(notifications.some(([kind]) => kind === "error")).toBe(true))
    expect(screen.getByText("请求失败")).toBeTruthy()
  })

  test("uses server totals and searches and paginates beyond the first hundred", async () => {
    const requested: URL[] = []
    const summary = { total: 10827, indexed: 391, indexing: 2681, pending: 7755, failed: 0, processing: 10436 }
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents/page?")) {
        const parsed = new URL(url, "http://test.local")
        requested.push(parsed)
        const offset = Number(parsed.searchParams.get("offset"))
        const search = parsed.searchParams.get("search")
        return jsonResponse({
          items: [makeDocument({ id: `doc-${offset}`, filename: search ? "old-law.md" : `page-${offset}.md`, status: "parse_queued" })],
          total: search ? 1 : 10827, summary, active_rebuild_task: null, document_tasks: [],
        })
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    await screen.findByText("共 10827 条")
    expect(screen.getByText("391 / 10827")).toBeTruthy()
    expect(screen.getByText("1 / 1083")).toBeTruthy()
    expect(requested[0]?.searchParams.get("limit")).toBe("10")
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("page-10.md")
    expect(requested.at(-1)?.searchParams.get("offset")).toBe("10")
    const search = screen.getByPlaceholderText("按名称搜索")
    fireEvent.change(search, { target: { value: "old" } })
    fireEvent.change(search, { target: { value: "old-law" } })
    await screen.findByText("old-law.md")
    expect(requested).toHaveLength(3)
    expect(requested.at(-1)?.searchParams.get("search")).toBe("old-law")
    expect(requested.at(-1)?.searchParams.get("offset")).toBe("0")
    expect(screen.getByText("共 1 条")).toBeTruthy()
    expect(screen.getByText("391 / 10827")).toBeTruthy()

    const failed = screen.getByRole("button", { name: "失败" })
    fireEvent.click(failed)
    await waitFor(() => expect(requested.at(-1)?.searchParams.get("status")).toBe("failed"))
    expect(failed.getAttribute("aria-pressed")).toBe("true")
    fireEvent.click(failed)
    await waitFor(() => expect(requested.at(-1)?.searchParams.get("status")).toBeNull())

    for (const [label, status] of [
      ["处理中", "processing"],
      ["待向量化", "parsed"],
      ["失败", "failed"],
      ["可检索", "ready"],
      ["已停用", "inactive"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: label }))
      await waitFor(() =>
        expect(requested.at(-1)?.searchParams.get("status")).toBe(status)
      )
    }
    fireEvent.click(screen.getByRole("button", { name: "全部文档" }))
    await waitFor(() =>
      expect(requested.at(-1)?.searchParams.get("status")).toBeNull()
    )
  })

  test("keeps document rows visible and inert during refresh, then drops them on a base switch", async () => {
    const refresh = Promise.withResolvers<Response>()
    const other = Promise.withResolvers<Response>()
    routeParams.id = KB_ID
    fetchHandler = (url) => {
      if (url.includes("/knowledge-bases?")) {
        return jsonResponse([
          makeKnowledgeBase(),
          makeKnowledgeBase({ id: "other", name: "Other" }),
        ])
      }
      if (url.includes("/other/documents/page?")) return other.promise
      if (url.includes("/documents/page?")) {
        return url.includes("search=new")
          ? refresh.promise
          : jsonResponse([makeDocument()])
      }
      return jsonResponse([])
    }
    const page = renderPage(<KnowledgeBasePage />)
    const row = await screen.findByText("guide.md")
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("KB Alpha")
    fireEvent.click(screen.getByRole("checkbox", { name: "选择 guide.md" }))
    fireEvent.change(screen.getByPlaceholderText("按名称搜索"), {
      target: { value: "new" },
    })
    expect(row.isConnected).toBe(true)
    expect(row.closest("[inert]") !== null).toBe(true)
    expect(row.closest('[aria-busy="true"]') !== null).toBe(true)
    expect(screen.queryByRole("button", { name: /删除\(1\)/ })).toBeNull()
    refresh.resolve(jsonResponse([makeDocument({ id: "new", filename: "new.md" })]))
    const updated = await screen.findByText("new.md")
    expect(updated.closest("[inert]")).toBeNull()
    routeParams.id = "other"
    page.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <KnowledgeBasePage />
      </LanguageProvider>
    )
    expect(updated.isConnected).toBe(false)
    other.resolve(jsonResponse([makeDocument({ knowledge_base_id: "other", filename: "other.md" })]))
    await screen.findByText("other.md")
  })

  test("ignores a previous document response after the search changes", async () => {
    let resolveOld: ((response: Response) => void) | undefined
    const page = (filename: string) => ({
      items: [makeDocument({ filename })], total: 1,
      summary: { total: 1, indexed: 1, indexing: 0, pending: 0, failed: 0, processing: 0 },
      active_rebuild_task: null, document_tasks: [],
    })
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents/page?")) {
        if (url.includes("search=new")) return jsonResponse(page("new.md"))
        return new Promise<Response>((resolve) => { resolveOld = resolve })
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    await waitFor(() => expect(resolveOld).toBeDefined())
    fireEvent.change(screen.getByPlaceholderText("按名称搜索"), { target: { value: "new" } })
    await screen.findByText("new.md")
    await act(async () => { resolveOld?.(jsonResponse(page("old.md"))) })
    expect(screen.queryByText("old.md")).toBeNull()
    expect(screen.getByText("new.md")).toBeTruthy()
  })

  test("switches every knowledge base detail tab without leaving the detail page", async () => {
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL(
      `https://nexaflow.example/app/knowledge/${KB_ID}`
    )
    expect(parseKnowledgeBaseDetailTab("tasks")).toBe("tasks")
    expect(parseKnowledgeBaseDetailTab("graph")).toBeNull()
    expect(parseKnowledgeBaseDetailTab("unknown")).toBeNull()
    expect(knowledgeBaseDetailPath(KB_ID, "documents")).toBe(
      `/app/knowledge/${KB_ID}`
    )
    expect(knowledgeBaseDetailPath(KB_ID, "evaluation")).toBe(
      `/app/knowledge/${KB_ID}/evaluation`
    )
    renderDetailPage()
    expect(screen.queryByRole("button", { name: "关系图谱" })).toBeNull()
    fireEvent.click(await screen.findByText("任务"))
    expect(window.location.pathname).toBe(`/app/knowledge/${KB_ID}/tasks`)
    await waitFor(() => expect(screen.getByText("暂无任务")).toBeTruthy())

    fireEvent.click(screen.getByText("设置"))
    expect(window.location.pathname).toBe(`/app/knowledge/${KB_ID}/settings`)
    await waitFor(() => expect(screen.getByText("Alpha docs")).toBeTruthy())

    fireEvent.click(screen.getByText("文档"))
    expect(window.location.pathname).toBe(`/app/knowledge/${KB_ID}`)
    await waitFor(() => expect(screen.getByText("暂无文档")).toBeTruthy())
  })

  test("restores the detail page selected by the route", async () => {
    renderDetailPage({ initialDetailTab: "tasks" })

    await waitFor(() => expect(screen.getByText("暂无任务")).toBeTruthy())
    expect(
      screen.getByRole("button", { name: "任务" }).getAttribute("aria-current")
    ).toBe("page")
  })

  test("renders document rows with status, size, chunks and dates", async () => {
    const documents = [
      makeDocument({
        id: "doc-1",
        filename: "guide.md",
        size_bytes: 2048,
        status: "indexed",
        is_active: true,
        chunk_count: 4,
      }),
      makeDocument({
        id: "doc-2",
        filename: "notes.txt",
        size_bytes: 500,
        status: "parse_failed",
        is_active: false,
        chunk_count: 0,
        last_error: "parser crashed",
      }),
    ]
    renderDetailPage({ documents })

    await waitFor(() => {
      expect(screen.getByText("guide.md")).toBeTruthy()
    })
    expect(screen.getByText("notes.txt")).toBeTruthy()
    expect(screen.getAllByText("已向量化").length).toBe(1)
    expect(screen.getByText("解析失败")).toBeTruthy()
    expect(screen.getByText("2.0 KB")).toBeTruthy()
    expect(screen.getByText("请求失败")).toBeTruthy()
    expect(screen.getByText("已启用")).toBeTruthy()
    expect(screen.getAllByText("已停用")).toHaveLength(2)
    // Header labels
    expect(screen.getByText("文件名称")).toBeTruthy()
    expect(screen.getByText("文件状态")).toBeTruthy()
    expect(screen.getByText("启用状态")).toBeTruthy()
  })

  test("moves one document with its vectors to an editable knowledge base", async () => {
    const requests: unknown[] = []
    fetchHandler = (url, init) => {
      if (url.includes("/knowledge-bases?")) return jsonResponse([
        makeKnowledgeBase(),
        makeKnowledgeBase({ id: "view", name: "Read only", permission: "view" }),
        makeKnowledgeBase({ id: "archive", name: "Archived", status: "archived" }),
        makeKnowledgeBase({ id: "other", name: "Elsewhere", workspace_id: "elsewhere" }),
        makeKnowledgeBase({ id: "b", name: "KB Beta" }),
      ])
      if (url.endsWith("/documents/doc-1/move") && init?.method === "POST") {
        requests.push(JSON.parse(String(init.body)))
        return jsonResponse(makeDocument({ id: "new", knowledge_base_id: "b" }))
      }
      if (url.includes("/documents")) return jsonResponse(requests.length ? [] : [makeDocument()])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    openMenu(await screen.findByRole("button", { name: "操作 guide.md" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "迁移到知识库" }))
    const dialog = within(await screen.findByRole("dialog", { name: "迁移文档" }))
    const destination = await dialog.findByRole("radio", { name: "KB Beta" })
    expect(dialog.getAllByRole("radio")).toHaveLength(1)
    fireEvent.click(destination)
    expect(dialog.getByText("向量模型相同，已有向量会一起迁移。")).toBeTruthy()
    fireEvent.click(dialog.getByRole("button", { name: "确认迁移" }))
    await waitFor(() => expect(requests).toEqual([
      { target_knowledge_base_id: "b", allow_vector_reset: false },
    ]))
    await waitFor(() => expect(screen.queryAllByText("guide.md")).toHaveLength(0))
    expect(notifications).toContainEqual(["success", "已迁移 1 个文档到“KB Beta”"])
  })

  test("warns before a cross-model move and leaves duplicates in the source", async () => {
    const requests: unknown[] = []
    const items = [makeDocument(), makeDocument({ id: "doc-2", filename: "beta.md" })]
    fetchHandler = (url, init) => {
      if (url.includes("/knowledge-bases?")) return jsonResponse([
        makeKnowledgeBase(),
        makeKnowledgeBase({ id: "b", name: "KB Beta", embedding_model_id: "other" }),
      ])
      if (url.endsWith("/move")) {
        requests.push(JSON.parse(String(init?.body)))
        if (url.endsWith("/doc-1/move")) {
          return jsonResponse({ detail: "Target document already exists." }, 409)
        }
        return jsonResponse(makeDocument({ id: "new", status: "parsed" }))
      }
      if (url.includes("/documents")) return jsonResponse(requests.length ? items.slice(0, 1) : items)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    await screen.findByText("guide.md")
    fireEvent.click(screen.getByLabelText("选择所有文档"))
    fireEvent.click(screen.getByRole("button", { name: "迁移到知识库" }))
    const dialog = within(await screen.findByRole("dialog", { name: "迁移文档" }))
    fireEvent.click(await dialog.findByRole("radio", { name: "KB Beta" }))
    expect(dialog.getByRole("alert").textContent).toContain("手动向量化")
    expect(requests).toHaveLength(0)
    fireEvent.click(dialog.getByRole("button", { name: "确认迁移" }))
    await dialog.findByText("guide.md：目标知识库已有同名文档，已跳过")
    expect(requests).toEqual(Array(2).fill({ target_knowledge_base_id: "b", allow_vector_reset: true }))
    expect(notifications.some(([, message]) => message.includes("手动向量化"))).toBe(true)
    fireEvent.click(dialog.getByRole("button", { name: "关闭" }))
    await waitFor(() => expect(screen.queryAllByText("beta.md")).toHaveLength(0))
    expect(screen.getByText("guide.md")).toBeTruthy()
  })

  test("only stops selected queued and running indexing tasks", async () => {
    const stopped: string[] = []
    const tasks = [
      makeTask({ id: "queued", task_type: "index", status: "queued" }),
      makeTask({ id: "running", document_id: "doc-2", task_type: "index", status: "running" }),
      makeTask({ id: "parsing", document_id: "doc-3", status: "running" }),
      makeTask({ id: "unselected", document_id: "doc-4", task_type: "index", status: "running" }),
    ]
    fetchHandler = (url, init) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.endsWith("/stop") && init?.method === "POST") {
        stopped.push(url.split("/").at(-2)!)
        return jsonResponse(makeTask({ status: "cancelled" }))
      }
      if (url.includes("/documents/page?")) return jsonResponse({
        items: tasks.map((task) => makeDocument({
          id: task.document_id, filename: task.id + ".md", status: "indexing",
        })),
        total: 4,
        summary: { total: 4, indexed: 0, indexing: 3, queued: 1, failed: 0, pending: 1, processing: 4 },
        active_rebuild_task: null, document_tasks: tasks,
      })
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    await screen.findByText("1 个排队中")
    expect(screen.queryAllByRole("button", { name: "删除" })).toHaveLength(0)
    for (const name of ["queued", "running", "parsing"]) {
      fireEvent.click(screen.getByLabelText("选择 " + name + ".md"))
    }
    openMenu(screen.getByRole("button", { name: "向量化(3)" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "停止所选任务" }))
    await respondToConfirm("停止")
    await waitFor(() => expect(stopped).toEqual(["queued", "running"]))
  })

  test("summarizes document indexing progress", async () => {
    renderDetailPage({
      documents: [
        makeDocument({ id: "doc-1", status: "indexed" }),
        makeDocument({ id: "doc-2", status: "indexed" }),
        makeDocument({ id: "doc-3", status: "indexing" }),
        makeDocument({ id: "doc-4", status: "parsed" }),
        makeDocument({ id: "doc-5", status: "parse_failed" }),
      ],
    })

    const progress = await screen.findByRole("progressbar", { name: "进度" })
    expect(progress.getAttribute("aria-valuenow")).toBe("40")
    expect(screen.getByText("40%")).toBeTruthy()
    expect(
      within(screen.getByRole("button", { name: "可检索" })).getByText("2")
    ).toBeTruthy()
    expect(
      within(screen.getByRole("button", { name: "处理中" })).getByText("1")
    ).toBeTruthy()
    expect(
      within(screen.getByRole("button", { name: "待向量化" })).getByText("1")
    ).toBeTruthy()
    expect(
      within(screen.getByRole("button", { name: "失败" })).getByText("1")
    ).toBeTruthy()
  })

  test("shows rebuild progress from zero and keeps polling on the documents tab", async () => {
    const documents = Array.from({ length: 7 }, (_, index) =>
      makeDocument({ id: `doc-${index + 1}`, filename: `doc-${index + 1}.md` })
    )
    let rebuildQueued = false
    let taskFetches = 0
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/rebuild-index")) {
        rebuildQueued = true
        return jsonResponse(
          makeTask({
            id: "task-rebuild",
            document_id: null,
            task_type: "rebuild_index",
            status: "queued",
            total_items: 28,
            processed_items: 0,
          })
        )
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) {
        if (!rebuildQueued) return jsonResponse([])
        taskFetches += 1
        return jsonResponse([
          makeTask({
            id: "task-rebuild",
            document_id: null,
            task_type: "rebuild_index",
            status: "running",
            total_items: 28,
            processed_items: taskFetches <= 2 ? 0 : 7,
          }),
        ])
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    const progress = await screen.findByRole("progressbar", { name: "进度" })
    expect(progress.getAttribute("aria-valuenow")).toBe("100")
    openMenu(screen.getByRole("button", { name: "更多操作" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "重建索引" }))
    await respondToConfirm("重建索引")

    await waitFor(() => expect(taskFetches).toBe(2))
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
      "0"
    )
    expect(screen.getByText("0 / 28")).toBeTruthy()
    expect(
      within(screen.getByRole("button", { name: "可检索" })).getByText("7")
    ).toBeTruthy()
    expect(
      within(screen.getByRole("button", { name: "处理中" })).getByText("0")
    ).toBeTruthy()
    await waitFor(() => expect(screen.getByText("7 / 28")).toBeTruthy(), {
      timeout: 4000,
    })
  })

  test("shows empty state when there are no documents", async () => {
    renderDetailPage({ documents: [] })
    await waitFor(() => {
      expect(screen.getByText("暂无文档")).toBeTruthy()
    })
  })

  test("shows progress from tasks for indexing documents", async () => {
    const documents = [
      makeDocument({ id: "doc-1", filename: "big.pdf", status: "indexing" }),
    ]
    const tasks = [
      makeTask({
        id: "task-idx",
        document_id: "doc-1",
        task_type: "index",
        status: "running",
        total_items: 5,
        processed_items: 2,
      }),
    ]
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse(tasks)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    // Tasks are only fetched while the tasks tab is active; the documents
    // view then reuses the loaded tasks for per-document progress.
    fireEvent.click(await screen.findByText("任务"))
    await waitFor(() => {
      expect(screen.getByText("运行中")).toBeTruthy()
    })
    fireEvent.click(screen.getByText("文档"))
    await waitFor(() => {
      expect(screen.getByText("向量化中 2/5")).toBeTruthy()
    })
  })

  test("filters documents by name", async () => {
    const documents = [
      makeDocument({ id: "doc-1", filename: "alpha.md" }),
      makeDocument({ id: "doc-2", filename: "beta.txt" }),
    ]
    renderDetailPage({ documents })

    await waitFor(() => expect(screen.getByText("alpha.md")).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText("按名称搜索"), {
      target: { value: "beta" },
    })
    await waitFor(() => expect(Boolean(screen.queryByText("alpha.md"))).toBe(false))
    expect(screen.getByText("beta.txt")).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText("按名称搜索"), {
      target: { value: "zzz" },
    })
    await screen.findByText("没有匹配的文档")
  })

  test("paginates documents and changes the page size", async () => {
    const documents = Array.from({ length: 12 }, (_, index) =>
      makeDocument({
        id: `doc-${index}`,
        filename: `file-${String(index).padStart(2, "0")}.md`,
        created_at: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
        updated_at: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
      })
    )
    renderDetailPage({ documents })

    await waitFor(() => {
      expect(screen.getByText("共 12 条")).toBeTruthy()
    })
    expect(screen.getByText("1 / 2")).toBeTruthy()
    await waitFor(() => expect(visibleFilenames()).toHaveLength(10))
    expect(visibleFilenames()[0]).toBe("file-11.md") // default created_at desc

    fireEvent.click(screen.getByText("下一页"))
    await waitFor(() => expect(visibleFilenames()).toHaveLength(2))
    expect(screen.getByText("2 / 2")).toBeTruthy()
    expect(screen.getByText("file-00.md")).toBeTruthy()

    fireEvent.click(screen.getByText("上一页"))
    expect(screen.getByText("1 / 2")).toBeTruthy()

    // Page-size controls remain available when all rows fit on one page.
    const pageSizeTrigger = screen.getByRole("button", { name: /每页 10 条/ })
    openMenu(pageSizeTrigger)
    fireEvent.click(await screen.findByText("每页 20 条"))
    await waitFor(() => {
      expect(visibleFilenames()).toHaveLength(12)
    })
    expect(screen.getByRole("button", { name: /每页 20 条/ })).toBeTruthy()
    expect(screen.getByText("1 / 1")).toBeTruthy()

    openMenu(screen.getByRole("button", { name: /每页 20 条/ }))
    fireEvent.click(await screen.findByText("每页 10 条"))
    await waitFor(() => expect(visibleFilenames()).toHaveLength(10))
    expect(screen.getByText("1 / 2")).toBeTruthy()
  })

  test("clamps the page after deleting its last document", async () => {
    const documents = Array.from({ length: 11 }, (_, index) =>
      makeDocument({
        id: `doc-${index}`,
        filename: `file-${String(index).padStart(2, "0")}.md`,
        created_at: `2026-01-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
      })
    )
    const deletes: string[] = []
    fetchHandler = (url) => {
      if (url.endsWith("/organize")) deletes.push(url)
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await screen.findByText("共 11 条")
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("file-00.md")
    openMenu(screen.getByRole("button", { name: "操作 file-00.md" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    await respondToConfirm("删除")

    await waitFor(() => expect(deletes).toHaveLength(1))
    await waitFor(() => expect(screen.getByText("1 / 1")).toBeTruthy())
    await screen.findByText("file-10.md")
    expect(screen.queryByText("2 / 1")).toBeNull()
  })

  test("sorts documents by size and chunk count with direction cycling", async () => {
    const documents = [
      makeDocument({
        id: "doc-a",
        filename: "a.md",
        size_bytes: 100,
        chunk_count: 1,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      }),
      makeDocument({
        id: "doc-b",
        filename: "b.md",
        size_bytes: 500,
        chunk_count: 5,
        created_at: "2026-01-02T00:00:00Z",
        updated_at: "2026-01-02T00:00:00Z",
      }),
      makeDocument({
        id: "doc-c",
        filename: "c.md",
        size_bytes: 300,
        chunk_count: 3,
        created_at: "2026-01-03T00:00:00Z",
        updated_at: "2026-01-03T00:00:00Z",
      }),
    ]
    renderDetailPage({ documents })

    await waitFor(() => expect(visibleFilenames().length).toBe(3))
    // Default: created_at desc → c, b, a
    await waitFor(() => expect(visibleFilenames()).toEqual(["c.md", "b.md", "a.md"]))

    fireEvent.click(sortHeaderButton("大小"))
    await waitFor(() => expect(visibleFilenames()).toEqual(["b.md", "c.md", "a.md"]))
    fireEvent.click(sortHeaderButton("大小"))
    await waitFor(() => expect(visibleFilenames()).toEqual(["a.md", "c.md", "b.md"]))

    fireEvent.click(sortHeaderButton("分段"))
    await waitFor(() => expect(visibleFilenames()).toEqual(["b.md", "c.md", "a.md"]))
  })

  test("uses the shared dropdown for the document sort field", async () => {
    const documents = [
      makeDocument({ id: "doc-a", filename: "a.md", size_bytes: 100 }),
      makeDocument({ id: "doc-b", filename: "b.md", size_bytes: 500 }),
      makeDocument({ id: "doc-c", filename: "c.md", size_bytes: 300 }),
    ]
    renderDetailPage({ documents })

    await waitFor(() => expect(visibleFilenames().length).toBe(3))
    openMenu(screen.getByRole("button", { name: "排序" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "大小" }))
    await waitFor(() => expect(visibleFilenames()).toEqual(["b.md", "c.md", "a.md"]))

    openMenu(screen.getByRole("button", { name: "排序" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "大小" }))
    await waitFor(() => expect(visibleFilenames()).toEqual(["a.md", "c.md", "b.md"]))
  })

  test("selects all documents and runs bulk index and delete", async () => {
    const documents = [
      makeDocument({ id: "doc-1", filename: "a.md" }),
      makeDocument({ id: "doc-2", filename: "b.md" }),
    ]
    const requests: Array<{ url: string; method: string }> = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method !== "GET") requests.push({ url, method })
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents") && method === "DELETE")
        return jsonResponse(null, 204)
      if (url.includes("/documents") && method === "POST")
        return jsonResponse(makeTask())
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())
    expect(screen.getByText("向量化")).toBeTruthy()

    const selectAll = screen.getByLabelText("选择所有文档") as HTMLInputElement
    fireEvent.click(selectAll)
    expect(screen.getByText("向量化(2)")).toBeTruthy()
    expect(screen.getByText("删除(2)")).toBeTruthy()

    openMenu(screen.getByText("向量化(2)"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "所选文档" }))
    await waitFor(() => {
      expect(
        notifications.some(([, msg]) => msg === "已提交 2 个向量化任务")
      ).toBe(true)
    })
    const indexCalls = requests.filter(
      (request) => request.method === "POST" && request.url.includes("/index")
    )
    expect(indexCalls).toHaveLength(2)

    fireEvent.click(screen.getByText("删除(2)"))
    await respondToConfirm("删除")
    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "已将 2 个文档移入回收站")).toBe(
        true
      )
    })
    expect(
      requests.filter((request) => request.url.endsWith("/organize"))
    ).toHaveLength(2)
    await waitFor(() => {
      expect(screen.getByText("暂无文档")).toBeTruthy()
    })
  })

  test("selects matching documents across pages and applies bulk status", async () => {
    const documents = Array.from({ length: 12 }, (_, index) =>
      makeDocument({ id: String(index), filename: "doc-" + index + ".md" })
    )
    const changed: string[] = []
    fetchHandler = (url, init) => {
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (init?.method === "PATCH") {
        const id = url.split("/documents/")[1].split("/")[0]
        changed.push(id)
        const item = documents[Number(id)]
        item.is_active = JSON.parse(String(init.body)).is_active
        return jsonResponse(item)
      }
      if (url.includes("/documents")) return jsonResponse(documents)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    fireEvent.click(await screen.findByLabelText("选择 doc-0.md"))
    fireEvent.click(screen.getByText("跨页全选 12 个"))
    await screen.findByText("已选择 12 个文档")
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("doc-11.md")
    fireEvent.click(screen.getByText("批量停用"))
    await screen.findByText("doc-11.md")
    await waitFor(() => expect(new Set(changed).size).toBe(12))
    await waitFor(() => expect(screen.queryByText("批量停用")).toBeNull())
  })

  test.each([false, true])(
    "shows stale indexing and prevents toggling a replacement (phone: %s)",
    async (phone) => {
      setPhoneListLayout(phone)
      renderDetailPage({
        documents: [
          makeDocument({
            filename: "replacement.md",
            meta: { replaces_document_id: "old", indexed_model_id: "other" },
          }),
        ],
      })

      const toggle = await screen.findByRole("switch", {
        name: "停用 replacement.md",
      })
      expect(toggle.getAttribute("aria-checked")).toBe("true")
      expect((toggle as HTMLButtonElement).disabled).toBe(true)
      expect(toggle.classList.contains("after:-inset-2")).toBe(phone)
      expect(screen.getByText("需重新向量化")).toBeTruthy()
    }
  )

  test("toggles a document active state", async () => {
    const documents = [
      makeDocument({ id: "doc-1", filename: "a.md", is_active: true }),
    ]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "PATCH" && url.includes("/documents")) {
        return jsonResponse(
          makeDocument({
            id: "doc-1",
            filename: "a.md",
            is_active: JSON.parse(String(init?.body ?? "{}")).is_active,
          })
        )
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    const toggle = await screen.findByRole("switch", { name: "停用 a.md" })
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "文档已停用")).toBe(true)
    })
    expect(screen.getByRole("switch", { name: "启用 a.md" })).toBeTruthy()

    fireEvent.click(screen.getByRole("switch", { name: "启用 a.md" }))
    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "文档已启用")).toBe(true)
    })
  })

  test("opts in to PDF recognition for a single re-segmentation only", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "scan.PDF" })]
    const calls: unknown[] = []
    fetchHandler = (url, init) => {
      if (init?.method === "POST" && url.endsWith("/parse")) {
        calls.push(JSON.parse(String(init.body)))
        return jsonResponse(makeTask())
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)
    fireEvent.click(await screen.findByRole("button", { name: "重新分段 scan.PDF" }))
    const dialog = await screen.findByRole("dialog")
    const toggle = within(dialog).getByRole("switch", { name: "识别 PDF 扫描页" })
    expect(toggle.getAttribute("aria-checked")).toBe("false")
    fireEvent.click(toggle)
    fireEvent.click(within(dialog).getByRole("button", { name: "开始导入" }))
    await waitFor(() => expect(notifications).toContainEqual(["success", "已提交解析任务"]))
    expect(calls[0]).toMatchObject({ recognize_scans: true, auto_index: true })
    fireEvent.click(await screen.findByRole("button", { name: "重新分段 scan.PDF" }))
    const next = await screen.findByRole("switch", { name: "识别 PDF 扫描页" })
    expect(next.getAttribute("aria-checked")).toBe("false")
  })

  test("submits a smart segmentation task from the re-segment dialog", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    const parseCalls: Array<{ body: string }> = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/parse")) {
        parseCalls.push({ body: String(init?.body ?? "") })
        return jsonResponse(makeTask())
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(
      await screen.findByRole("button", { name: "重新分段 a.md" })
    )
    const dialog = await screen.findByRole("dialog")
    expect(
      within(dialog).getByText("先用智能规则生成预览，需要时再精调。")
    ).toBeTruthy()
    expect(within(dialog).getByText("智能分段")).toBeTruthy()
    expect(within(dialog).queryByRole("switch", { name: "识别 PDF 扫描页" })).toBeNull()

    fireEvent.click(within(dialog).getByRole("button", { name: "开始导入" }))

    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "已提交解析任务")).toBe(
        true
      )
    })
    expect(parseCalls).toHaveLength(1)
    const payload = JSON.parse(parseCalls[0].body)
    expect(payload).toMatchObject({
      strategy: "hierarchical",
      chunk_size: 1200,
      chunk_overlap: 150,
      auto_index: true,
      cleaning_rules: ["trim_lines", "remove_empty_lines"],
      split_separator: "\n\n",
    })
  })

  test("submits an advanced segmentation task with custom options", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    const parseCalls: Array<{ body: string }> = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/parse")) {
        parseCalls.push({ body: String(init?.body ?? "") })
        return jsonResponse(makeTask())
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(
      await screen.findByRole("button", { name: "重新分段 a.md" })
    )
    const dialog = await screen.findByRole("dialog")

    fireEvent.click(within(dialog).getByText("高级分段"))
    const sizeInput = within(dialog).getByLabelText(
      "片段字符"
    ) as HTMLInputElement
    const overlapInput = within(dialog).getByLabelText(
      "重叠字符"
    ) as HTMLInputElement
    expect(sizeInput.value).toBe("1200")
    expect(overlapInput.value).toBe("150")

    // Overlap >= size blocks submission and shows the hint.
    fireEvent.change(sizeInput, { target: { value: "100" } })
    expect(within(dialog).getByText("重叠字符必须小于片段字符")).toBeTruthy()
    expect(
      (
        within(dialog).getByRole("button", {
          name: "开始导入",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)

    fireEvent.change(sizeInput, { target: { value: "800" } })
    fireEvent.change(overlapInput, { target: { value: "64" } })

    // Change the split separator (menu content renders in a portal).
    openMenu(within(dialog).getByRole("button", { name: "空行（段落）" }))
    fireEvent.click(await screen.findByText("中文句号（。）"))

    // Remove one cleaning rule.
    openMenu(within(dialog).getByRole("button", { name: /去除行首尾空白/ }))
    fireEvent.click(await screen.findByText("删除空行"))

    fireEvent.click(within(dialog).getByRole("button", { name: "开始导入" }))
    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "已提交解析任务")).toBe(
        true
      )
    })
    const payload = JSON.parse(parseCalls[0].body)
    expect(payload).toMatchObject({
      strategy: "flat",
      chunk_size: 800,
      chunk_overlap: 64,
      split_separator: "。",
      cleaning_rules: ["trim_lines"],
    })
  })

  test("indexes a single document and reports errors from the index call", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    const indexCalls: Array<{ url: string }> = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/index")) {
        indexCalls.push({ url })
        return jsonResponse({ detail: "index down" }, 503)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByRole("button", { name: "向量化 a.md" }))
    await waitFor(() => {
      expect(indexCalls).toHaveLength(1)
    })
    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("downloads the original document from the row menu", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    const downloadCalls: string[] = []
    fetchHandler = (url) => {
      if (url.includes("/download")) {
        downloadCalls.push(url)
        return new Response("content", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        })
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    const menuButton = await screen.findByRole("button", { name: "操作 a.md" })
    openMenu(menuButton)
    fireEvent.click(await screen.findByText("下载原文"))

    await waitFor(() => {
      expect(downloadCalls).toHaveLength(1)
    })
    expect(downloadCalls[0]).toContain("/documents/doc-1/download")
  })

  test("deletes a single document from the row menu", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    const deletes: string[] = []
    fetchHandler = (url) => {
      if (url.endsWith("/organize")) deletes.push(url)
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    const menuButton = await screen.findByRole("button", { name: "操作 a.md" })
    openMenu(menuButton)
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    await respondToConfirm("删除")

    await waitFor(() => {
      expect(deletes).toHaveLength(1)
    })
    expect(notifications.some(([, msg]) => msg === "文档已移入回收站")).toBe(true)
    await waitFor(() => expect(screen.getByText("暂无文档")).toBeTruthy())
  })

  test("navigates to the document detail page", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    renderDetailPage({ documents })
    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())

    fireEvent.click(screen.getByText("a.md"))
    expect(pushes).toContain(`/app/knowledge/${KB_ID}/documents/doc-1`)
  })

  test("opens permissions from the compact knowledge menu for the owner", async () => {
    renderDetailPage()
    openMenu(await screen.findByRole("button", { name: "更多操作" }))
    const menu = await screen.findByRole("menu")
    expect(menu.classList.contains("min-w-56")).toBe(false)
    const items = within(menu).getAllByRole("menuitem")
    expect(items.map((item) => item.textContent)).toEqual([
      "编辑知识库",
      "资源授权",
      "同步网页",
      "回收站",
      "重建索引",
    ])
    fireEvent.click(within(menu).getByRole("menuitem", { name: "资源授权" }))
    expect(await screen.findByRole("dialog", { name: "资源授权" })).toBeTruthy()
  })

  test("lets a shared editor edit from tasks without granting access", async () => {
    renderDetailPage({
      knowledgeBases: [makeKnowledgeBase({ created_by_user_id: "u-other" })],
      initialDetailTab: "tasks",
    })
    openMenu(await screen.findByRole("button", { name: "更多操作" }))
    const edit = await screen.findByRole("menuitem", { name: "编辑知识库" })
    expect(screen.queryByRole("menuitem", { name: "资源授权" })).toBeNull()
    fireEvent.click(edit)
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByDisplayValue("KB Alpha")).toBeTruthy()
  })

  test("disables document actions without edit permission", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    renderDetailPage({
      knowledgeBases: [
        makeKnowledgeBase({
          permission: "view",
          created_by_user_id: "u-other",
        }),
      ],
      documents,
    })

    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())
    expect((screen.getByText("上传文档") as HTMLButtonElement).disabled).toBe(
      true
    )
    expect((screen.getByRole("button", { name: "更多操作" }) as HTMLButtonElement).disabled).toBe(
      true
    )
    expect(
      (screen.getByRole("switch", { name: "停用 a.md" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    // Action buttons stay rendered but disabled without edit permission.
    expect(
      (
        screen.getByRole("button", {
          name: "重新分段 a.md",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true)
    expect(
      (screen.getByRole("button", { name: "操作 a.md" }) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    expect(screen.queryByRole("button", { name: "编辑知识库" })).toBeNull()
  })

  test("notifies when document loading fails", async () => {
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents"))
        return jsonResponse({ detail: "docs down" }, 500)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
    expect(screen.queryByText("暂无文档")).toBeNull()
    fetchHandler = () => jsonResponse([])
    fireEvent.click(within(screen.getByRole("alert")).getByText("重试"))
    await screen.findByText("暂无文档")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("navigates back to the list", async () => {
    renderDetailPage({ documents: [] })
    await waitFor(() => expect(screen.getByText("暂无文档")).toBeTruthy())
    fireEvent.click(screen.getByRole("button", { name: "返回" }))
    expect(pushes).toContain("/app/knowledge")
  })

  test("keeps the knowledge directory fixed while the detail pane scrolls", async () => {
    const { container } = renderDetailPage({ documents: [] })
    await waitFor(() => expect(screen.getByText("暂无文档")).toBeTruthy())
    const aside = container.querySelector("aside")
    const layout = aside?.parentElement
    const content = aside?.nextElementSibling
    expect(layout?.className).toContain("content-start")
    expect(layout?.className).toContain("lg:content-stretch")
    expect(layout?.className).toContain("lg:h-[calc(100svh-6.5rem)]")
    expect(aside?.className).toContain("lg:h-full")
    expect(content?.className).toContain("lg:overflow-y-auto")
    expect(content?.className).toContain("lg:overscroll-contain")
  })

  test("navigates to the upload flow from the documents tab", async () => {
    renderDetailPage({ documents: [] })
    await waitFor(() => expect(screen.getByText("暂无文档")).toBeTruthy())

    fireEvent.click(screen.getByText("上传文档"))
    expect(pushes).toContain(`/app/knowledge/${KB_ID}/upload`)
  })

  test("shows a loading spinner while documents are loading", async () => {
    const resolvers: Array<(value: Response) => void> = []
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) {
        return new Promise<Response>((resolve) => {
          resolvers.push(resolve)
        })
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => {
      expect(document.querySelector(".animate-spin")).toBeTruthy()
    })
    for (const resolve of resolvers) resolve(jsonResponse([]))
    await waitFor(() => {
      expect(screen.getByText("暂无文档")).toBeTruthy()
    })
  })

  test("selects and deselects individual document rows", async () => {
    const documents = [
      makeDocument({ id: "doc-1", filename: "a.md" }),
      makeDocument({ id: "doc-2", filename: "b.md" }),
    ]
    renderDetailPage({ documents })

    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())

    // Select a single row.
    fireEvent.click(screen.getByLabelText("选择 a.md"))
    expect(screen.getByText("向量化(1)")).toBeTruthy()

    // A checked=true change for an already-selected row is a no-op.
    fireEvent.change(screen.getByLabelText("选择 a.md"), {
      target: { checked: true },
    })
    expect(screen.getByText("向量化(1)")).toBeTruthy()

    // Select all: the already-selected row stays selected.
    fireEvent.click(screen.getByLabelText("选择所有文档"))
    expect(screen.getByText("向量化(2)")).toBeTruthy()

    // Clicking an already-selected row removes it.
    fireEvent.click(screen.getByLabelText("选择 a.md"))
    expect(screen.getByText("向量化(1)")).toBeTruthy()

    // Select-all adds the missing row back.
    fireEvent.click(screen.getByLabelText("选择所有文档"))
    expect(screen.getByText("向量化(2)")).toBeTruthy()

    // Uncheck select-all clears every selection.
    fireEvent.click(screen.getByLabelText("选择所有文档"))
    expect(screen.getByText("向量化")).toBeTruthy()

    // Row checkbox toggles back on and off.
    fireEvent.click(screen.getByLabelText("选择 a.md"))
    expect(screen.getByText("向量化(1)")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("选择 a.md"))
    expect(screen.getByText("向量化")).toBeTruthy()
  })

  test("sorts documents by updated time in both directions", async () => {
    const documents = [
      makeDocument({
        id: "doc-a",
        filename: "a.md",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-03T00:00:00Z",
      }),
      makeDocument({
        id: "doc-b",
        filename: "b.md",
        created_at: "2026-01-02T00:00:00Z",
        updated_at: "2026-01-02T00:00:00Z",
      }),
      makeDocument({
        id: "doc-c",
        filename: "c.md",
        created_at: "2026-01-03T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      }),
    ]
    renderDetailPage({ documents })

    await waitFor(() => expect(visibleFilenames().length).toBe(3))
    // Default: created_at desc → c, b, a
    await waitFor(() => expect(visibleFilenames()).toEqual(["c.md", "b.md", "a.md"]))

    fireEvent.click(sortHeaderButton("更新时间"))
    await waitFor(() => expect(visibleFilenames()).toEqual(["a.md", "b.md", "c.md"]))

    fireEvent.click(sortHeaderButton("更新时间"))
    await waitFor(() => expect(visibleFilenames()).toEqual(["c.md", "b.md", "a.md"]))
  })

  test("keeps document preview on the file name only", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    renderDetailPage({ documents })
    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())

    openMenu(screen.getByRole("button", { name: "操作 a.md" }))
    await screen.findByRole("menuitem", { name: "下载原文" })
    expect(screen.queryByRole("menuitem", { name: "预览切片" })).toBeNull()
  })

  test("indexes a single document from the inline action", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    const indexCalls: string[] = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/index")) indexCalls.push(url)
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())
    fireEvent.click(screen.getByRole("button", { name: "向量化 a.md" }))

    await waitFor(() => {
      expect(indexCalls).toHaveLength(1)
    })
    expect(notifications.some(([, msg]) => msg === "已提交向量化任务")).toBe(
      true
    )
  })

  test("closes the re-segment dialog with Escape", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    renderDetailPage({ documents })

    fireEvent.click(
      await screen.findByRole("button", { name: "重新分段 a.md" })
    )
    expect(await screen.findByRole("dialog")).toBeTruthy()
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull()
    })
  })

  test("adds a cleaning rule in the advanced segmentation dialog", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    renderDetailPage({ documents })

    fireEvent.click(
      await screen.findByRole("button", { name: "重新分段 a.md" })
    )
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByText("高级分段"))

    openMenu(within(dialog).getByRole("button", { name: /去除行首尾空白/ }))
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "合并连续空白" })
    )
    await waitFor(() => {
      expect(
        within(dialog).getByRole("button", { name: /合并连续空白/ })
      ).toBeTruthy()
    })
  })

  test("keeps the page when the bulk delete confirmation is declined", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    const deletes: string[] = []
    fetchHandler = (url) => {
      if (url.endsWith("/organize")) deletes.push(url)
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("选择所有文档"))
    fireEvent.click(screen.getByText("删除(1)"))
    await respondToConfirm("取消")
    expect(deletes).toHaveLength(0)
    expect(screen.getByText("a.md")).toBeTruthy()
  })

  test("reports errors from the bulk delete call", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.endsWith("/organize")) {
        return jsonResponse({ detail: "bulk delete boom" }, 500)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("选择所有文档"))
    fireEvent.click(screen.getByText("删除(1)"))
    await respondToConfirm("删除")

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("reports errors from the document active toggle", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "PATCH" && url.includes("/documents")) {
        return jsonResponse({ detail: "toggle boom" }, 500)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByRole("switch", { name: "停用 a.md" }))
    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("reports errors from the re-segment parse", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/parse")) {
        return jsonResponse({ detail: "parse boom" }, 500)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(
      await screen.findByRole("button", { name: "重新分段 a.md" })
    )
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "开始导入" }))

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("reports errors from the rebuild index", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/rebuild-index")) {
        return jsonResponse({ detail: "rebuild boom" }, 500)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(screen.getByText("a.md")).toBeTruthy())
    openMenu(screen.getByRole("button", { name: "更多操作" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "重建索引" }))
    await respondToConfirm("重建索引")

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("reports errors from the document download", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    fetchHandler = (url) => {
      if (url.includes("/download")) {
        return new Response("download failed", { status: 500 })
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    openMenu(await screen.findByRole("button", { name: "操作 a.md" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "下载原文" }))

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("reports errors from the single document delete", async () => {
    const documents = [makeDocument({ id: "doc-1", filename: "a.md" })]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.endsWith("/organize")) {
        return jsonResponse({ detail: "delete doc boom" }, 500)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse(documents)
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    openMenu(await screen.findByRole("button", { name: "操作 a.md" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    await respondToConfirm("删除")

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("polls for document status while documents are processing", async () => {
    const documents = [
      makeDocument({ id: "doc-1", filename: "a.md", status: "parsing" }),
    ]
    let documentFetches = 0
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) {
        documentFetches += 1
        return jsonResponse(documents)
      }
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    await waitFor(() => expect(documentFetches).toBeGreaterThanOrEqual(1))
    await new Promise((resolve) => setTimeout(resolve, 3200))
    expect(documentFetches).toBeGreaterThanOrEqual(2)
  })
})

// ---------------------------------------------------------------------------
// Detail view — tasks tab
// ---------------------------------------------------------------------------

describe("KnowledgeBasePage tasks tab", () => {
  test("uses task server totals and document names and polls work outside the visible page", async () => {
    let requests = 0
    const offsets: string[] = []
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?")) return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/tasks/page?")) {
        requests += 1
        const offset = new URL(url, "http://test.local").searchParams.get("offset") ?? "0"
        offsets.push(offset)
        return jsonResponse({
          items: [makeTask({ id: `task-${offset}`, document_id: "old-doc", document_filename: "older-law.md", last_error: `第 ${offset} 页任务错误` })],
          total: 21655, has_processing: true,
        })
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage initialDetailTab="tasks" />)
    await screen.findByText("共 21655 条")
    expect(screen.getByText("1 / 2166")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "older-law.md" }))
    expect(pushes).toContain(`/app/knowledge/${KB_ID}/documents/old-doc`)
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("第 10 页任务错误")
    expect(offsets.at(-1)).toBe("10")
    const afterNavigation = requests
    await waitFor(() => expect(requests).toBeGreaterThan(afterNavigation), { timeout: 4000 })
  })

  test.each([false, true])(
    "shows linked documents, unavailable documents and execution time (phone: %s)",
    async (phone) => {
      setPhoneListLayout(phone)
      const filename = "法律条文第一册及相关司法解释汇编.pdf"
      const tasks = [
        makeTask({
          started_at: "2026-01-01T00:00:00Z",
          finished_at: "2026-01-01T00:01:23Z",
        }),
        makeTask({ id: "missing-task", document_id: "deleted-document" }),
        makeTask({ id: "detached-task", document_id: null }),
        makeTask({
          id: "whole-base-task",
          task_type: "rebuild_index",
          document_id: null,
        }),
      ]
      fetchHandler = (url) => {
        if (url.includes("/models")) return jsonResponse(models)
        if (url.includes("/knowledge-bases?"))
          return jsonResponse([makeKnowledgeBase()])
        if (url.includes("/documents"))
          return jsonResponse([makeDocument({ filename })])
        if (url.includes("/tasks")) return jsonResponse(tasks)
        return jsonResponse([])
      }
      routeParams.id = KB_ID
      const { container } = renderPage(
        <KnowledgeBasePage initialDetailTab="tasks" />
      )
      const view = within(phone ? await screen.findByRole("list") : container)
      const documentButton = await view.findByRole("button", { name: filename })

      expect(documentButton.getAttribute("title")).toBe(filename)
      fireEvent.click(documentButton)
      expect(pushes).toContain(`/app/knowledge/${KB_ID}/documents/doc-1`)
      expect(view.getByText("整个知识库")).toBeTruthy()
      expect(view.getAllByText("文档不可用")).toHaveLength(2)
      expect(view.getByText("1 分 23 秒")).toBeTruthy()
    }
  )

  test("updates running duration each second and freezes it on completion", async () => {
    const now = new Date("2026-01-01T00:00:12Z")
    setSystemTime(now)
    let task = makeTask({
      status: "running",
      started_at: "2026-01-01T00:00:00Z",
    })
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([makeDocument()])
      if (url.includes("/tasks")) return jsonResponse([task])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage initialDetailTab="tasks" />)
    await screen.findByText("12 秒")

    setSystemTime(new Date(now.getTime() + 1000))
    await screen.findByText("13 秒", {}, { timeout: 2000 })

    task = makeTask({
      started_at: "2026-01-01T00:00:00Z",
      finished_at: "2026-01-01T00:00:13Z",
    })
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await screen.findByText("成功")
    setSystemTime(new Date(now.getTime() + 60_000))
    await new Promise((resolve) => setTimeout(resolve, 1100))
    expect(screen.getByText("13 秒")).toBeTruthy()
  })

  test("polls running task progress without a processing document", async () => {
    let taskFetches = 0
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) {
        taskFetches += 1
        return jsonResponse([
          makeTask({
            id: "rebuild-progress-task",
            task_type: "rebuild_index",
            status: "running",
            total_items: 175,
            processed_items: taskFetches,
          }),
        ])
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    await screen.findByText("1/175")
    await waitFor(() => expect(screen.getByText("2/175")).toBeTruthy(), {
      timeout: 4000,
    })
  })

  test("renders task rows with type, status, progress and retry", async () => {
    const tasks = [
      makeTask({
        id: "task-1",
        document_id: null,
        task_type: "rebuild_index",
        status: "failed",
        attempts: 2,
        max_attempts: 3,
        total_items: 10,
        processed_items: 4,
        last_error: "vector store unreachable",
      }),
      makeTask({
        id: "task-2",
        document_id: "doc-1",
        task_type: "parse",
        status: "queued",
        attempts: 0,
        max_attempts: 3,
        total_items: 1,
        processed_items: 0,
      }),
      makeTask({
        id: "task-3",
        document_id: null,
        task_type: "vectorize",
        status: "succeeded",
      }),
    ]
    const retryCalls: string[] = []
    const stopCalls: string[] = []
    const deleteCalls: string[] = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/retry")) {
        retryCalls.push(url)
        return jsonResponse(makeTask({ id: "task-1", status: "queued" }))
      }
      if (method === "POST" && url.includes("/stop")) {
        stopCalls.push(url)
        return jsonResponse(makeTask({ id: "task-2", status: "cancelled" }))
      }
      if (method === "DELETE" && url.includes("/tasks/")) {
        deleteCalls.push(url)
        return new Response(null, { status: 204 })
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse(tasks)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "更多操作" })).toBeTruthy()
    })
    expect(screen.getByText("失败")).toBeTruthy()
    expect(screen.getByText("排队中")).toBeTruthy()
    expect(screen.getByText("4/10")).toBeTruthy()
    expect(screen.getByText("2/3")).toBeTruthy()
    expect(screen.getByText("请求失败")).toBeTruthy()

    expect(screen.queryByRole("menuitem", { name: "删除" })).toBeNull()
    openMenu(screen.getByRole("button", { name: "操作 task-1" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "重试" }))

    await waitFor(() => {
      expect(retryCalls).toHaveLength(1)
    })
    expect(retryCalls[0]).toContain("/tasks/task-1/retry")
    expect(notifications.some(([, msg]) => msg === "已重新提交任务")).toBe(true)

    openMenu(screen.getByRole("button", { name: "操作 task-2" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "停止" }))
    await waitFor(() => expect(stopCalls).toHaveLength(1))
    expect(stopCalls[0]).toContain("/tasks/task-2/stop")
    expect(notifications.some(([, msg]) => msg === "已停止任务")).toBe(true)

    openMenu(screen.getByRole("button", { name: "操作 task-3" }))
    expect(await screen.findByRole("menuitem", { name: "删除" })).toBeTruthy()
    expect(screen.queryByRole("menuitem", { name: "停止" })).toBeNull()
    expect(screen.queryByRole("menuitem", { name: "重试" })).toBeNull()
    fireEvent.click(await screen.findByRole("menuitem", { name: "删除" }))
    await respondToConfirm("删除")
    await waitFor(() => expect(deleteCalls).toHaveLength(1))
    expect(deleteCalls[0]).toContain("/tasks/task-3")
    expect(notifications.some(([, msg]) => msg === "已删除任务")).toBe(true)
  })

  test("bulk deletes selected terminal tasks", async () => {
    const tasks = [
      makeTask({
        id: "failed-task",
        status: "failed",
        last_error: "失败任务错误",
      }),
      makeTask({
        id: "succeeded-task",
        status: "succeeded",
        last_error: "成功任务错误",
      }),
      makeTask({
        id: "running-task",
        status: "running",
        last_error: "运行中任务错误",
      }),
    ]
    let bulkDeleteBody: { task_ids: string[] } | null = null
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.endsWith("/tasks/bulk-delete")) {
        bulkDeleteBody = JSON.parse(String(init?.body))
        return jsonResponse({
          deleted_task_ids: bulkDeleteBody?.task_ids ?? [],
        })
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse(tasks)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    await screen.findByText("失败任务错误")
    fireEvent.click(screen.getByLabelText("选择所有可删除任务"))
    expect(
      (screen.getByLabelText("选择任务 running-task") as HTMLInputElement)
        .disabled
    ).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: /批量删除/ }))
    await respondToConfirm("删除")

    await waitFor(() =>
      expect(bulkDeleteBody).toEqual({
        task_ids: ["failed-task", "succeeded-task"],
      })
    )
    expect(screen.queryByText("失败任务错误")).toBeNull()
    expect(screen.queryByText("成功任务错误")).toBeNull()
    expect(screen.getByText("运行中任务错误")).toBeTruthy()
    expect(
      notifications.some(([, message]) => message === "已删除 2 个任务")
    ).toBe(true)
  })

  test("paginates tasks and changes the page size", async () => {
    const tasks = Array.from({ length: 12 }, (_, index) =>
      makeTask({
        id: `task-${index}`,
        last_error: `任务记录 ${String(index).padStart(2, "0")}`,
      })
    )
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse(tasks)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    await screen.findByText("共 12 条")
    expect(screen.getByText("1 / 2")).toBeTruthy()
    await screen.findByText("任务记录 00")
    expect(screen.queryByText("任务记录 10")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    expect(screen.getByText("2 / 2")).toBeTruthy()
    await waitFor(() => expect(screen.queryByText("任务记录 00")).toBeNull())
    await screen.findByText("任务记录 10")

    openMenu(screen.getByRole("button", { name: /每页 10 条/ }))
    fireEvent.click(await screen.findByText("每页 20 条"))
    expect(screen.getByText("1 / 1")).toBeTruthy()
    await screen.findByText("任务记录 00")
    await screen.findByText("任务记录 11")
  })

  test("rebuilds the index from the tasks tab", async () => {
    const rebuildCalls: string[] = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/rebuild-index")) {
        rebuildCalls.push(url)
        return jsonResponse(
          makeTask({ id: "task-rb", task_type: "rebuild_index" })
        )
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    await waitFor(() => expect(screen.getByText("暂无任务")).toBeTruthy())
    openMenu(screen.getByRole("button", { name: "更多操作" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "重建索引" }))
    await respondToConfirm("重建索引")

    await waitFor(() => {
      expect(rebuildCalls).toHaveLength(1)
    })
    expect(notifications.some(([, msg]) => msg === "已提交重建索引任务")).toBe(
      true
    )
  })

  test("refreshes tasks with the refresh button", async () => {
    let taskCount = 0
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) {
        taskCount += 1
        return jsonResponse(taskCount === 1 ? [] : [makeTask()])
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    await waitFor(() => expect(screen.getByText("暂无任务")).toBeTruthy())
    fireEvent.click(screen.getByText("刷新"))
    await waitFor(() => {
      expect(screen.getByText("成功")).toBeTruthy()
    })
    expect(taskCount).toBeGreaterThanOrEqual(2)
  })

  test("notifies when the tasks fetch fails", async () => {
    fetchHandler = (url) => {
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks"))
        return jsonResponse({ detail: "tasks down" }, 500)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
    expect(screen.queryByText("暂无任务")).toBeNull()
    fetchHandler = () => jsonResponse([])
    fireEvent.click(within(screen.getByRole("alert")).getByText("重试"))
    await screen.findByText("暂无任务")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("does not start overlapping polls during refresh or a slow background request", async () => {
    const pending = Promise.withResolvers<Response>()
    const poll = Promise.withResolvers<Response>()
    const tasks = [makeTask({ status: "running" })]
    let requests = 0
    let documentRequests = 0
    fetchHandler = (url) => {
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents/page?")) documentRequests++
      if (url.includes("/tasks/page?")) {
        requests++
        if (requests === 1) return jsonResponse(tasks)
        return requests === 2 ? pending.promise : poll.promise
      }
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage initialDetailTab="tasks" />)
    await screen.findByText("共 1 条")
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
    })
    expect(requests).toBe(2)
    await act(async () => pending.resolve(jsonResponse(tasks)))
    await screen.findByText("运行中")
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"))
      document.dispatchEvent(new Event("visibilitychange"))
      poll.resolve(jsonResponse([]))
    })
    expect(requests).toBe(3)
    expect(documentRequests).toBe(3)
    await screen.findByText("暂无任务")
  })

  test("reports errors when retrying a task fails", async () => {
    const tasks = [
      makeTask({
        id: "task-1",
        task_type: "parse",
        status: "failed",
        attempts: 2,
        max_attempts: 3,
        total_items: 10,
        processed_items: 4,
      }),
    ]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/retry")) {
        return jsonResponse({ detail: "retry boom" }, 500)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse(tasks)
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("任务"))
    openMenu(await screen.findByRole("button", { name: "操作 task-1" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "重试" }))
    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })
})

// ---------------------------------------------------------------------------
// Detail view — retrieval evaluation hit test
// ---------------------------------------------------------------------------

describe("KnowledgeBasePage retrieval evaluation hit test", () => {
  test("queries the knowledge base and renders hits", async () => {
    const queryCalls: Array<{ body: string }> = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/query/inspect")) {
        queryCalls.push({ body: String(init?.body ?? "") })
        return jsonResponse({
          hits: [
            {
              chunk_id: "chunk-1",
              document_id: "doc-1",
              document_filename: "guide.md",
              parent_id: "parent-1",
              parent_title: "标题",
              parent_index: 0,
              chunk_index: 0,
              content: "## 标题\n\n正文内容",
              distance: 0.123456,
              similarity: 0.938272,
              kind: "document",
              question: null,
              source: null,
              sources: ["vector", "keywords"],
              rerank_score: 0.91,
            },
            {
              chunk_id: "chunk-2",
              document_id: "doc-1",
              document_filename: "guide.md",
              parent_id: null,
              parent_title: null,
              parent_index: null,
              chunk_index: 1,
              content: "no distance",
              distance: null,
              similarity: null,
              kind: "document",
              question: null,
              source: null,
              sources: ["keywords"],
              rerank_score: null,
            },
          ],
          trace: {
            trace_id: "trace-123",
            search_mode: "keywords",
            limit: 20,
            min_similarity: 0.8,
            max_distance: 0.4,
            vector_candidates: 4,
            keyword_candidates: 3,
            fused_candidates: 6,
            rerank_status: "applied",
            returned_hits: 2,
            duration_ms: 12.345,
          },
        })
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("检索评测"))
    await waitFor(() => expect(screen.getByText("暂无测试结果")).toBeTruthy())

    const textarea = screen.getByLabelText("查询内容") as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "what is alpha" } })
    fireEvent.pointerDown(screen.getByRole("button", { name: "检索模式" }))
    const searchModeMenu = await screen.findByRole("menu")
    fireEvent.click(within(searchModeMenu).getByText("关键词检索"))
    const similarityInput = screen.getByLabelText("相似度") as HTMLInputElement
    expect(similarityInput.value).toBe("0.6")
    fireEvent.change(similarityInput, {
      target: { value: "0.8" },
    })
    expect(screen.queryByLabelText("扩展文档引用")).toBeNull()
    expect(
      (screen.getByRole("button", { name: "测试召回" }) as HTMLButtonElement)
        .disabled
    ).toBe(false)
    const limitInput = screen.getByLabelText("返回数量") as HTMLInputElement
    fireEvent.change(limitInput, { target: { value: "99" } })
    expect(limitInput.value).toBe("99")
    expect(screen.getByText("返回数量必须是 1 到 20 之间的整数")).toBeTruthy()
    expect((screen.getByRole("button", { name: "测试召回" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(limitInput, { target: { value: "20" } })
    fireEvent.click(screen.getByRole("button", { name: "测试召回" }))

    await waitFor(() => {
      expect(screen.getAllByRole("button", { name: /guide\.md/ })).toHaveLength(
        2
      )
    })
    const [firstCard, secondCard] = screen.getAllByRole("button", {
      name: /guide\.md/,
    })
    expect(firstCard.getAttribute("aria-haspopup")).toBe("dialog")
    expect(within(firstCard).getAllByText("#1", { exact: true })).toHaveLength(
      2
    )
    expect(within(firstCard).getByText("相似度：0.9383")).toBeTruthy()
    expect(within(secondCard).getByText("相似度：-")).toBeTruthy()
    expect(within(firstCard).getByText("向量检索")).toBeTruthy()
    expect(within(firstCard).getByText("关键词检索")).toBeTruthy()
    expect(screen.queryByText("chunk-1", { exact: true })).toBeNull()
    expect(screen.queryByText("正文内容", { exact: true })).toBeNull()
    const trace = screen.getByText("检索追踪")
    expect(trace.closest("details")?.open).toBe(false)
    fireEvent.click(trace)
    expect(screen.getByText("追踪 ID：trace-123")).toBeTruthy()
    expect(screen.getByText("向量候选：4")).toBeTruthy()
    expect(screen.getByText("关键词候选：3")).toBeTruthy()
    expect(screen.getByText("融合候选：6")).toBeTruthy()
    expect(screen.getByText("重排状态：已应用")).toBeTruthy()
    expect(screen.getByText("总耗时：12.345 毫秒")).toBeTruthy()
    expect(screen.queryByText("候选召回：4.5 毫秒")).toBeNull()
    expect(JSON.parse(queryCalls[0].body)).toEqual({
      query: "what is alpha",
      limit: 20,
      search_mode: "keywords",
      similarity: 0.8,
    })

    fireEvent.click(firstCard)
    const dialog = await screen.findByRole("dialog")
    expect(
      within(dialog).getByRole("heading", { name: "guide.md / #1" })
    ).toBeTruthy()
    expect(within(dialog).getByText("chunk-1", { exact: true })).toBeTruthy()
    expect(within(dialog).getByText("parent-1", { exact: true })).toBeTruthy()
    expect(within(dialog).getByText("正文内容", { exact: true })).toBeTruthy()
    expect(dialog.textContent).toContain("相似度：0.9383")

    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(firstCard))

    fireEvent.click(secondCard)
    const secondDialog = await screen.findByRole("dialog")
    expect(
      within(secondDialog).getByRole("heading", { name: "guide.md / #2" })
    ).toBeTruthy()
    expect(
      within(secondDialog).getByText("no distance", { exact: true })
    ).toBeTruthy()
    expect(secondDialog.textContent).toContain("相似度：-")
    expect(
      within(secondDialog).getByText("重排分数", { exact: true })
    ).toBeTruthy()
    expect(
      within(secondDialog).queryByText("parent-1", { exact: true })
    ).toBeNull()
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(secondCard))

    // Invalid input stays visible so it can be corrected explicitly.
    fireEvent.change(limitInput, { target: { value: "0" } })
    expect(limitInput.value).toBe("0")
    expect(screen.getByText("返回数量必须是 1 到 20 之间的整数")).toBeTruthy()
  })

  test("does not submit an empty query", async () => {
    let queryCalls = 0
    fetchHandler = (url, init) => {
      if (init?.method === "POST" && url.includes("/query/inspect"))
        queryCalls += 1
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("检索评测"))
    const submit = screen.getByRole("button", {
      name: "测试召回",
    }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    fireEvent.click(submit)
    await waitFor(() => expect(queryCalls).toBe(0))
  })

  test("does not submit a whitespace-only query", async () => {
    let queryCalls = 0
    fetchHandler = (url, init) => {
      if (init?.method === "POST" && url.includes("/query/inspect"))
        queryCalls += 1
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("检索评测"))
    const textarea = screen.getByLabelText("查询内容") as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "   " } })
    const form = textarea.closest("form")!
    fireEvent.submit(form)
    await waitFor(() => expect(queryCalls).toBe(0))
  })

  test("reports errors from the query call", async () => {
    fetchHandler = (url, init) => {
      if (init?.method === "POST" && url.includes("/query/inspect")) {
        return jsonResponse({ detail: "query failed" }, 500)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("检索评测"))
    const textarea = screen.getByLabelText("查询内容") as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "hello" } })
    fireEvent.submit(textarea.closest("form")!)

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })
})

// ---------------------------------------------------------------------------
// Detail view — settings tab
// ---------------------------------------------------------------------------

describe("KnowledgeBasePage settings tab", () => {
  test("renders settings with model info and edit button", async () => {
    renderDetailPage({ documents: [] })

    fireEvent.click(await screen.findByText("设置"))
    await waitFor(() => {
      expect(screen.getByText("Alpha docs")).toBeTruthy()
    })
    expect(screen.getByText("text-embedding-pro")).toBeTruthy() // embedding model label
    expect(screen.getByText("未配置")).toBeTruthy() // reranker not configured

    fireEvent.click(screen.getByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("更新知识库名称和描述。")).toBeTruthy()
  })

  test("runs a successful model test", async () => {
    const testCalls: string[] = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/model-test")) {
        testCalls.push(url)
        return jsonResponse({
          embedding_model_id: "model-emb",
          embedding_dimensions: 1536,
          reranker_model_id: null,
          reranker_results: 0,
        })
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "测试模型" }))

    await waitFor(() => {
      expect(screen.getByText("模型测试通过")).toBeTruthy()
    })
    expect(screen.getByText("1536 维")).toBeTruthy()
    expect(screen.getByText("0 条")).toBeTruthy()
    expect(testCalls).toHaveLength(1)
  })

  test("renders a model test failure", async () => {
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "POST" && url.includes("/model-test")) {
        return jsonResponse({ detail: "embedding api unreachable" }, 502)
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "测试模型" }))

    await waitFor(() => {
      expect(screen.getByText("模型测试失败")).toBeTruthy()
    })
    expect(screen.getByText("服务暂时不可用，请稍后重试")).toBeTruthy()
  })

  test("grants and revokes permissions from the settings dialog", async () => {
    const requests: Array<{ url: string; method: string; body: string }> = []
    let grants = [
      {
        user: otherMember.user,
        permission: "view",
      },
    ]
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      requests.push({ url, method, body: String(init?.body ?? "") })
      if (method === "PUT" && url.includes("/permissions")) {
        const permission = JSON.parse(String(init?.body ?? "{}")).permission
        grants = [{ user: otherMember.user, permission }]
        return jsonResponse({ user: otherMember.user, permission })
      }
      if (method === "DELETE" && url.includes("/permissions")) {
        grants = []
        return jsonResponse(null, 204)
      }
      if (url.includes("/members")) {
        return jsonResponse([
          otherMember,
          {
            user: {
              ...adminUser,
              id: "u-admin",
              name: "NexaFlow Admin",
              username: "admin",
            },
            role: "admin",
          },
        ])
      }
      if (url.includes("/permissions")) return jsonResponse(grants)
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "授权" }))

    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("资源授权")).toBeTruthy()
    expect(within(dialog).getByText("Other User")).toBeTruthy()
    // Existing grant shows in the permission list (badge + dropdown trigger).
    expect(within(dialog).getAllByText("可查看").length).toBeGreaterThanOrEqual(
      2
    )

    // Switch permission to edit and save (the trigger is label-associated 权限).
    openMenu(within(dialog).getByRole("button", { name: "权限" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "可编辑" }))
    fireEvent.click(within(dialog).getByRole("button", { name: "保存授权" }))

    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "授权已保存")).toBe(true)
    })
    const put = requests.find((request) => request.method === "PUT")
    expect(put?.url).toContain("/permissions/u-other")
    expect(JSON.parse(put?.body ?? "{}")).toEqual({ permission: "edit" })

    // Revoke the grant.
    fireEvent.click(within(dialog).getByRole("button", { name: "撤销授权" }))
    await waitFor(() => {
      expect(notifications.some(([, msg]) => msg === "授权已撤销")).toBe(true)
    })
    const del = requests.filter((request) => request.method === "DELETE")
    expect(del).toHaveLength(1)
    expect(del[0].url).toContain("/permissions/u-other")
    await waitFor(() => {
      expect(within(dialog).getByText("暂无授权")).toBeTruthy()
    })
  })

  test("shows no grant target when all members already have grants", async () => {
    fetchHandler = (url) => {
      if (url.includes("/members")) {
        return jsonResponse([otherMember, { user: adminUser, role: "admin" }])
      }
      if (url.includes("/permissions")) {
        return jsonResponse([{ user: otherMember.user, permission: "view" }])
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "授权" }))

    const dialog = await screen.findByRole("dialog")
    // u-other is the first member besides me and becomes the default target.
    expect(within(dialog).getByText("Other User / other")).toBeTruthy()
    expect(
      (
        within(dialog).getByRole("button", {
          name: "保存授权",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false)
  })

  test("hides the permission button for non-admin non-owner members", async () => {
    session.me = {
      user: memberUser,
      memberships: [{ workspace_id: WS, role: "member" }],
    }
    renderDetailPage({
      knowledgeBases: [
        makeKnowledgeBase({
          permission: "view",
          created_by_user_id: "u-other",
        }),
      ],
      documents: [],
    })

    fireEvent.click(await screen.findByText("设置"))
    await waitFor(() => {
      expect(screen.getByText("Alpha docs")).toBeTruthy()
    })
    expect(screen.queryByRole("button", { name: "授权" })).toBeNull()
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull()
    expect(screen.queryByRole("button", { name: "测试模型" })).toBeNull()
  })

  test("renders a configured reranker model in settings", async () => {
    renderDetailPage({
      knowledgeBases: [
        makeKnowledgeBase({ reranker_model_id: "model-rerank" }),
      ],
      documents: [],
    })

    fireEvent.click(await screen.findByText("设置"))
    await waitFor(() => {
      expect(screen.getByText("rerank-pro")).toBeTruthy()
    })
    expect(screen.queryByText("未配置")).toBeNull()
  })

  test("reports errors when the permissions dialog fails to load", async () => {
    fetchHandler = (url) => {
      if (url.includes("/members")) {
        return jsonResponse({ detail: "members boom" }, 500)
      }
      if (url.includes("/permissions")) return jsonResponse([])
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "授权" }))
    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("reports errors when saving a grant fails", async () => {
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "PUT" && url.includes("/permissions")) {
        return jsonResponse({ detail: "grant boom" }, 500)
      }
      if (url.includes("/members")) {
        return jsonResponse([otherMember, { user: adminUser, role: "admin" }])
      }
      if (url.includes("/permissions")) return jsonResponse([])
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "授权" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "保存授权" }))

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("reports errors when revoking a grant fails", async () => {
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "DELETE" && url.includes("/permissions")) {
        return jsonResponse({ detail: "revoke boom" }, 500)
      }
      if (url.includes("/members")) {
        return jsonResponse([otherMember, { user: adminUser, role: "admin" }])
      }
      if (url.includes("/permissions")) {
        return jsonResponse([{ user: otherMember.user, permission: "view" }])
      }
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "授权" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "撤销授权" }))

    await waitFor(() => {
      expect(notifications.some(([kind]) => kind === "error")).toBe(true)
    })
    expect(notifications.find(([kind]) => kind === "error")?.[1]).toBe(
      "服务暂时不可用，请稍后重试"
    )
  })

  test("does not grant when no share target exists", async () => {
    let putCalls = 0
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (method === "PUT" && url.includes("/permissions")) putCalls += 1
      if (url.includes("/members")) {
        return jsonResponse([{ user: adminUser, role: "admin" }])
      }
      if (url.includes("/permissions")) return jsonResponse([])
      if (url.includes("/models")) return jsonResponse(models)
      if (url.includes("/knowledge-bases?"))
        return jsonResponse([makeKnowledgeBase()])
      if (url.includes("/documents")) return jsonResponse([])
      if (url.includes("/tasks")) return jsonResponse([])
      return jsonResponse([])
    }
    routeParams.id = KB_ID
    renderPage(<KnowledgeBasePage />)

    fireEvent.click(await screen.findByText("设置"))
    fireEvent.click(await screen.findByRole("button", { name: "授权" }))
    const dialog = await screen.findByRole("dialog")
    expect(within(dialog).getByText("选择用户")).toBeTruthy()

    const form = within(dialog)
      .getByRole("button", { name: "保存授权" })
      .closest("form")!
    fireEvent.submit(form)
    await waitFor(() => expect(putCalls).toBe(0))
  })
})
