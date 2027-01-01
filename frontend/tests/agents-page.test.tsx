/* @jsxImportSource react */
/**
 * DOM-level coverage for the Agent application management page
 * (components/agents/agents-page.tsx + lib/api/agents.ts through page flows).
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { Profiler } from "react"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import { cleanup } from "@testing-library/react"

import {
  AgentsPage,
  isAgentFormDirty,
  mergeAgentRunSnapshot,
  mergeAgentRunStreamEvent,
  mergeInitialAgentRun,
  type AgentFormState,
} from "@/components/agents/agents-page"
import { LanguageProvider, useLanguage } from "@/contexts/language-provider"
import { translate } from "./helpers/translations"
import { LANGUAGE_STORAGE_KEY } from "@/i18n"
import type {
  Agent,
  AgentRun,
  AgentRunEvent,
  AgentRunStreamEvent,
  AgentToolCall,
} from "@/lib/api/agents"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { McpServer } from "@/lib/api/mcp"
import type { ToolDetail, ToolSummary } from "@/lib/api/tools"
import { getAgentRun } from "@/lib/api/agents"

import {
  jsonResponse,
  makeSession,
  mockNextImage,
  mockUseSession,
  renderPage,
} from "./helpers/dom"
import { sseResponse, sseStreamResponse } from "./helpers/run-stream"

/* ------------------------------------------------------------------ */
/* Fixtures                                                           */
/* ------------------------------------------------------------------ */

const WS = "ws-1"

function model(
  id: string,
  name: string,
  modelName: string,
  status = "active",
  modelType = "LLM"
): RegisteredModel {
  return {
    id,
    workspace_id: WS,
    name,
    provider: "deepseek",
    provider_type: "openai",
    model_type: modelType,
    model_name: modelName,
    status,
    credential: {},
    api_base: "",
    has_api_key: true,
    visibility: "workspace",
    can_manage: true,
    api_key_hint: "sk-…abc",
    meta: {},
    created_by_user_id: "u-1",
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
  }
}

function knowledgeBase(
  id: string,
  name: string,
  description: string,
  status = "active"
): KnowledgeBase {
  return {
    id,
    workspace_id: WS,
    name,
    description,
    status,
    embedding_model_id: null,
    reranker_model_id: null,
    created_by_user_id: "u-1",
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    permission: "edit",
  }
}

function mcpServer(): McpServer {
  return {
    id: "server-1",
    workspace_id: WS,
    name: "Database",
    transport: "streamable_http",
    url: "https://mcp.example.com/mcp",
    tools: [
      {
        name: "search",
        description: "Search the catalog",
        input_schema: {},
        annotations: null,
        definition_hash: "h1",
        policy_mode: "read_only",
      },
      {
        name: "execute_sql",
        description: "Run SQL",
        input_schema: {},
        annotations: null,
        definition_hash: "h2",
        policy_mode: "approval_required",
      },
    ],
    status: "active",
    has_bearer_token: false,
    bearer_token_hint: null,
    last_error: null,
    created_by_user_id: "u-1",
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
  }
}

function makeTool(overrides: Partial<ToolDetail> = {}): ToolDetail {
  return {
    id: "tool-1",
    workspace_id: WS,
    kind: "mcp",
    function_name: "lookup",
    display_name: "Lookup",
    description: "Lookup data",
    current_version_id: "version-1",
    status: "active",
    availability: "available",
    source: {
      id: "source-1",
      name: "Mine",
      kind: "mcp",
      transport: null,
    },
    created_by_user_id: "u-1",
    permission: "owner",
    can_view: true,
    can_use: true,
    can_manage: true,
    version_id: "version-1",
    revision: 1,
    input_schema: { type: "object" },
    output_schema: { type: "object" },
    approval: "auto",
    effect: "pure",
    workflow_callable: true,
    parallel_safe: true,
    ...overrides,
  }
}

function builtinTool(
  functionName: string,
  overrides: Partial<ToolSummary> = {}
): ToolSummary {
  return makeTool({
    id: `tool-${functionName}`,
    kind: "builtin",
    function_name: functionName,
    current_version_id: `${functionName}-v2`,
    source: {
      id: "builtin",
      name: "Built-in",
      kind: "builtin",
      transport: null,
    },
    created_by_user_id: null,
    ...overrides,
  })
}

export function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "agent-1",
    workspace_id: WS,
    name: "Research Assistant",
    app_type: "agent",
    description: "Answers from workspace knowledge",
    interaction_config: {
      prologue: "",
      tts_type: "BROWSER",
      file_upload: false,
      file_upload_setting: { file_upload_type: ["document", "image"] },
      user_input_title: "",
    },
    instructions: "Cite the sources you use.",
    model_id: "model-1",
    knowledge_base_ids: ["knowledge-1"],
    tools: [{ tool_id: "tool-1", version_id: "version-1" }],
    tool_group_count: 1,
    status: "active",
    published: false,
    has_unpublished_changes: false,
    published_by_user_id: null,
    published_at: null,
    created_by_user_id: "u-1",
    created_by_name: "NexaFlow Admin",
    created_by_username: "admin",
    can_edit: true,
    created_at: "2026-08-03T00:00:00Z",
    updated_at: "2026-08-03T00:00:00Z",
    ...overrides,
  }
}

function makeWorkflow(overrides: Partial<Agent> = {}): Agent {
  return makeAgent({
    id: "agent-2",
    name: "Weekly Digest",
    app_type: "workflow",
    model_id: "model-1",
    knowledge_base_ids: [],
    tools: [],
    tool_group_count: 0,
    published: true,
    ...overrides,
  })
}

function makeRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: "run-1",
    workspace_id: WS,
    agent_id: "agent-1",
    requested_by_user_id: "u-1",
    conversation_id: "conversation-1",
    goal: "Summarize the latest releases",
    model_id: "model-1",
    model_name: "DeepSeek Chat",
    status: "succeeded",
    plan: [],
    events: [],
    result: "Here is the summary.",
    model_usage: { prompt_tokens: 10, completion_tokens: 20 },
    last_error: null,
    planned_at: null,
    started_at: "2026-08-04T00:00:00Z",
    finished_at: "2026-08-04T00:00:01Z",
    created_at: "2026-08-04T00:00:00Z",
    updated_at: "2026-08-04T00:00:01Z",
    trace_id: "trace-1",
    ...overrides,
  }
}

function makeToolCall(overrides: Partial<AgentToolCall> = {}): AgentToolCall {
  return {
    call_id: "call-1",
    turn: 1,
    tool_name: "execute_sql",
    tool_kind: "mcp",
    server_name: "Database",
    arguments: { query: "SELECT 1" },
    status: "awaiting_approval",
    approval_required: true,
    last_error: null,
    approved_at: null,
    started_at: null,
    finished_at: null,
    ...overrides,
  }
}

/* ------------------------------------------------------------------ */
/* Test harness helpers                                                */
/* ------------------------------------------------------------------ */

const adminMe = {
  user: {
    id: "u-1",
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
  },
  memberships: [{ workspace_id: WS, role: "admin" }],
}

const memberMe = {
  ...adminMe,
  user: { ...adminMe.user, is_global_admin: false },
  memberships: [{ workspace_id: WS, role: "member" }],
}

const notifyCalls: Array<{ kind: string; message: string }> = []
const session = makeSession({
  me: adminMe,
  notify: (kind: "success" | "error", message: string) =>
    notifyCalls.push({ kind, message }),
})
mockUseSession(session)

const navState: {
  params: Record<string, string>
  search: string
  pathname: string
  pushCalls: string[]
  replaceCalls: string[]
} = {
  params: {},
  search: "",
  pathname: "/app/apps",
  pushCalls: [],
  replaceCalls: [],
}

// NOTE: a stable router object is required — the shared mockNextNavigation
// helper returns a fresh object per call, which makes AgentsPage's runs
// effect re-run forever (its deps include `router`).
const stableRouter = {
  push: (href: string) => navState.pushCalls.push(href),
  replace: (href: string) => navState.replaceCalls.push(href),
  back: () => undefined,
  forward: () => undefined,
  prefetch: () => undefined,
  refresh: () => undefined,
}
mock.module("next/navigation", () => ({
  useParams: () => navState.params,
  useRouter: () => stableRouter,
  useSearchParams: () => new URLSearchParams(navState.search),
  usePathname: () => navState.pathname,
}))
mockNextImage()

// The workflow detail workspace is loaded via next/dynamic and would pull in
// the heavy canvas runtime; stub it so the workflow branch of AgentsPage is
// still exercised (save/delete/back handlers included).
mock.module("@/components/workflows/workflow-detail-workspace", () => ({
  WorkflowDetailWorkspace: (props: {
    agent: { id: string; name: string }
    form: AgentFormState
    setForm: (form: AgentFormState) => void
    onDelete: () => void
    onSaveApp: (event: unknown) => void
    onViewChange: (view: string) => void
    onBack: () => void
    agents?: Agent[]
    tools?: ToolDetail[]
    toolsError?: string | null
    onRetryTools?: () => void
  }) => (
    <div data-testid="workflow-stub">
      WF-STUB:<span>{props.agent.name}</span>
      <span data-testid="workflow-agent-count">
        {props.agents?.length ?? 0}
      </span>
      <span data-testid="workflow-tool-count">{props.tools?.length ?? 0}</span>
      {props.toolsError ? <span>{props.toolsError}</span> : null}
      {props.onRetryTools ? (
        <button type="button" onClick={props.onRetryTools}>
          stub-retry-tools
        </button>
      ) : null}
      <button type="button" onClick={() => props.onDelete()}>
        stub-delete
      </button>
      <button
        type="button"
        onClick={() => props.onSaveApp({ preventDefault: () => undefined })}
      >
        stub-save
      </button>
      <button type="button" onClick={() => props.onBack()}>
        stub-back
      </button>
      <button type="button" onClick={() => props.onViewChange("settings")}>
        stub-view-settings
      </button>
      <button
        type="button"
        onClick={() =>
          props.setForm({ ...props.form, name: `${props.form.name} !` })
        }
      >
        stub-make-dirty
      </button>
    </div>
  ),
}))

type Respond = (
  init?: RequestInit,
  path?: string,
  query?: URLSearchParams
) => Response | Promise<Response>
type FetchCase = {
  method: string
  pathname: string
  exact?: boolean
  respond: Respond
}

function fetchRouter(
  cases: FetchCase[],
  fallback?: (url: string, init?: RequestInit) => Response
) {
  return (url: string, init?: RequestInit) => {
    const u = new URL(url, "http://localhost")
    const method = init?.method ?? "GET"
    for (const c of cases) {
      if (c.method !== method) continue
      const matches = c.exact
        ? u.pathname === c.pathname
        : u.pathname === c.pathname || u.pathname.startsWith(`${c.pathname}/`)
      if (matches) return c.respond(init, u.pathname, u.searchParams)
    }
    if (
      method === "GET" &&
      u.pathname === `/api/v1/workspaces/${WS}/resource-folders`
    ) {
      return jsonResponse([])
    }
    if (fallback) return fallback(url, init)
    throw new Error(`Unhandled ${method} ${u.pathname}`)
  }
}

let routes: FetchCase[] = []

// The shared `withFetch` helper restores the original fetch after the first
// test, so multi-test files must manage the stub themselves.
const fetchStub = ((url: string, init?: RequestInit) =>
  fetchRouter(routes)(url, init)) as unknown as typeof fetch
const originalFetch = globalThis.fetch
const originalRandomUUID = Object.getOwnPropertyDescriptor(crypto, "randomUUID")
beforeEach(() => {
  globalThis.fetch = fetchStub
})
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  if (originalRandomUUID) {
    Object.defineProperty(crypto, "randomUUID", originalRandomUUID)
  } else {
    Reflect.deleteProperty(crypto, "randomUUID")
  }
})

function resetNav() {
  Object.keys(navState.params).forEach((key) => delete navState.params[key])
  navState.search = ""
  navState.pathname = "/app/apps"
  navState.pushCalls = []
  navState.replaceCalls = []
  notifyCalls.length = 0
  session.me = adminMe
}

function baseRoutes(
  agents: Agent[] = [makeAgent()],
  tools: ToolSummary[] = [],
  models: RegisteredModel[] = [
    model("model-1", "DeepSeek Chat", "deepseek-chat"),
  ]
) {
  return [
    {
      method: "GET",
      pathname: `/api/v1/workspaces/${WS}/agents`,
      exact: true,
      respond: () => jsonResponse(agents),
    },
    {
      method: "GET",
      pathname: `/api/v1/workspaces/${WS}/models`,
      exact: true,
      respond: () => jsonResponse(models),
    },
    {
      method: "GET",
      pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
      exact: true,
      respond: () =>
        jsonResponse([
          knowledgeBase("knowledge-1", "产品文档", "产品使用文档"),
        ]),
    },
    {
      method: "GET",
      pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
      exact: true,
      respond: () => jsonResponse([mcpServer()]),
    },
    {
      method: "GET",
      pathname: `/api/v1/workspaces/${WS}/tools`,
      exact: true,
      respond: () => jsonResponse(tools),
    },
  ]
}

function cardOf(name: string): HTMLElement {
  const heading = screen.getByText(name)
  const card = heading.closest("[role='button']")
  if (!card) throw new Error(`card not found for ${name}`)
  return card as HTMLElement
}

function visibleCardNames() {
  return Array.from(document.querySelectorAll("div[role='button'] h2")).map(
    (heading) => heading.textContent
  )
}

function openModelDropdown() {
  const trigger = screen.getByLabelText("选择模型")
  fireEvent.pointerDown(trigger)
  fireEvent.click(trigger)
}

async function renderDetail(
  opts: {
    agent?: Agent
    initialView?: string
    hasLegacyView?: boolean
    workflowCanvasMode?: boolean
    agents?: Agent[]
    tools?: ToolSummary[]
    models?: RegisteredModel[]
    extraRoutes?: FetchCase[]
    initialConversationId?: string | null
  } = {}
) {
  const agent = opts.agent ?? makeAgent()
  navState.params.id = agent.id
  routes = [
    ...baseRoutes(opts.agents ?? [agent], opts.tools, opts.models),
    ...(opts.extraRoutes ?? []),
    {
      method: "GET",
      pathname: `/api/v1/workspaces/${WS}/agents/${agent.id}`,
      exact: true,
      respond: () => jsonResponse(agent),
    },
  ]
  const viewProps = {
    ...(opts.initialView ? { initialView: opts.initialView as never } : {}),
    ...(opts.hasLegacyView ? { hasLegacyView: true } : {}),
    ...(opts.workflowCanvasMode ? { workflowCanvasMode: true } : {}),
    ...(opts.initialConversationId
      ? { initialConversationId: opts.initialConversationId }
      : {}),
  }
  const rendered = await act(async () =>
    renderPage(<AgentsPage {...viewProps} />)
  )
  await waitFor(() => expect(screen.getByText(agent.name)).toBeTruthy())
  return rendered
}

async function expectWorkflowStub(name = "Weekly Digest") {
  await waitFor(() =>
    expect(screen.getByTestId("workflow-stub").textContent).toContain(
      `WF-STUB:${name}`
    )
  )
}

/* ------------------------------------------------------------------ */
/* Tests                                                               */
/* ------------------------------------------------------------------ */

afterEach(() => {
  cleanup()
  resetNav()
})

describe("AgentsPage list view", () => {
  test("counts tool groups without expanding their child tools", async () => {
    routes = baseRoutes([makeAgent({
      tool_group_count: 10,
      tools: Array.from({ length: 102 }, (_, index) => ({
        tool_id: `child-${index}`, version_id: `version-${index}`,
      })),
    })])
    renderPage(<AgentsPage />)
    await screen.findByText("Research Assistant")
    const card = cardOf("Research Assistant")
    expect(within(card).getByText("10")).toBeTruthy()
    expect(within(card).queryByText("102")).toBeNull()
  })

  test("keeps application filters and bulk actions together above scrolling cards", async () => {
    routes = baseRoutes([makeAgent()])
    renderPage(<AgentsPage />)
    await screen.findByText("Research Assistant")

    const toolbar = screen
      .getByPlaceholderText("搜索应用...")
      .closest(".sticky")
    const sort = screen.getByRole("button", { name: "排序" })
    const manage = screen.getByRole("button", { name: "批量管理" })
    expect(toolbar?.classList.contains("top-14")).toBe(true)
    expect(toolbar?.classList.contains("lg:top-0")).toBe(true)
    expect(toolbar?.contains(sort)).toBe(true)
    expect(toolbar?.contains(manage)).toBe(true)
    expect(toolbar?.contains(cardOf("Research Assistant"))).toBe(false)
  })

  test("sorts applications and shows their update time", async () => {
    routes = baseRoutes([
      makeAgent({
        id: "agent-charlie",
        name: "Charlie",
        created_at: "2026-09-01T00:00:00Z",
        updated_at: "2026-09-03T00:00:00Z",
      }),
      makeAgent({
        id: "agent-alpha",
        name: "Alpha",
        created_at: "2026-09-03T00:00:00Z",
        updated_at: "2026-09-01T00:00:00Z",
      }),
      makeAgent({
        id: "agent-bravo",
        name: "Bravo",
        created_at: "2026-09-02T00:00:00Z",
        updated_at: "2026-09-02T00:00:00Z",
      }),
    ])
    renderPage(<AgentsPage />)

    await screen.findByText("Charlie")
    expect(visibleCardNames()).toEqual(["Charlie", "Bravo", "Alpha"])
    expect(screen.getAllByText(/创建者：\S+ · \d{4}\//)).toHaveLength(3)

    const sortTrigger = screen.getByRole("button", { name: "排序" })
    fireEvent.pointerDown(sortTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "创建时间" }))
    expect(visibleCardNames()).toEqual(["Alpha", "Bravo", "Charlie"])

    fireEvent.pointerDown(sortTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "名称" }))
    expect(visibleCardNames()).toEqual(["Alpha", "Bravo", "Charlie"])
  })

  test("duplicates editable workflows and opens the new canvas", async () => {
    let name = ""
    routes = [
      ...baseRoutes([makeWorkflow()]),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-2/clone`,
        respond: (init) => {
          name = JSON.parse(String(init?.body)).name
          return jsonResponse(makeWorkflow({ id: "clone", name, published: false }))
        },
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("Weekly Digest")
    fireEvent.pointerDown(within(cardOf("Weekly Digest")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "复制应用" }))
    await waitFor(() => expect(navState.pushCalls).toEqual(["/workflow/clone"]))
    expect(name).toBe("Weekly Digest 副本")
  })

  test("downloads only binary .nf files and uses a safe application name", async () => {
    const original = HTMLAnchorElement.prototype.click
    const downloads: string[] = []
    HTMLAnchorElement.prototype.click = function () {
      downloads.push(this.download)
    }
    try {
      const name = "Review/summary"
      let valid = false
      routes = [
        ...baseRoutes([makeAgent({ name })]),
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/export`,
          respond: () =>
            valid
              ? new Response(new Uint8Array([0, 255, 8]), {
                  headers: { "Content-Type": "application/octet-stream" },
                })
              : jsonResponse({ application: { name } }),
        },
      ]
      renderPage(<AgentsPage />)
      await screen.findByText(name)
      const trigger = within(cardOf(name)).getByTitle("更多")
      fireEvent.pointerDown(trigger)
      fireEvent.click(await screen.findByRole("menuitem", { name: "导出应用" }))
      await waitFor(() =>
        expect(notifyCalls.at(-1)?.message).toBe("未收到有效的应用文件。")
      )
      expect(downloads).toEqual([])
      valid = true
      fireEvent.pointerDown(trigger)
      fireEvent.click(await screen.findByRole("menuitem", { name: "导出应用" }))
      await waitFor(() => expect(downloads).toEqual(["Review-summary.nf"]))
      expect(notifyCalls.at(-1)?.message).toBe("导出的 .nf 文件未加密，请仅与可信人员分享。")
    } finally {
      HTMLAnchorElement.prototype.click = original
    }
  })

  test("validates .nf files and localizes preview errors without creating a draft", async () => {
    const previews: string[] = []
    routes = [
      ...baseRoutes(),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/import/preview`,
        respond: (init) => {
          const body = init?.body
          if (!(body instanceof FormData)) throw new Error("Expected FormData")
          const file = body.get("file")
          if (!(file instanceof File)) throw new Error("Expected a file")
          previews.push(file.name)
          if (file.name === "legacy.nf") {
            return jsonResponse({
              detail: "This encrypted file must be re-exported from the original deployment.",
            }, 422)
          }
          return file.name === "invalid.nf"
            ? jsonResponse({ detail: "Invalid or damaged NexaFlow application file." }, 422)
            : jsonResponse({ detail: "Application file exceeds 8 MiB." }, 413)
        },
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("Research Assistant")
    const input = screen.getByLabelText("选择导入文件")
    expect(input.getAttribute("accept")).toBe(".nf")
    function select(file: File) {
      fireEvent.change(input, { target: { files: [file] } })
    }
    select(new File(["{}"], "app.json"))
    expect(notifyCalls.at(-1)?.message).toBe("请选择 .nf 格式的应用文件。")
    select(new File([new Uint8Array(8 * 1024 * 1024 + 1)], "too-large.nf"))
    expect(notifyCalls.at(-1)?.message).toBe("应用文件不能超过 8 MiB。")
    expect(previews).toEqual([])
    select(new File(["invalid"], "invalid.nf"))
    await waitFor(() =>
      expect(notifyCalls.at(-1)?.message).toBe("应用文件无效或已损坏。")
    )
    select(new File(["legacy"], "legacy.nf"))
    await waitFor(() =>
      expect(notifyCalls.at(-1)?.message).toBe("请在原部署环境中导入此旧版加密文件，再重新导出。")
    )
    select(new File(["invalid"], "server-rejected.nf"))
    await waitFor(() =>
      expect(notifyCalls.at(-1)?.message).toBe("应用文件不能超过 8 MiB。")
    )
    expect(previews).toEqual(["invalid.nf", "legacy.nf", "server-rejected.nf"])
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(navState.pushCalls).toEqual([])
  })

  test("previews app metadata and posts the original file with model choices", async () => {
    const uploads: FormData[] = []
    routes = [
      ...baseRoutes(),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/import/preview`,
        respond: (init) => {
          uploads.push(init?.body as FormData)
          return jsonResponse({
            name: "Demo",
            app_type: "workflow",
            model_id: "old",
            image_model_id: "missing",
          })
        },
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/import`,
        respond: (init) => {
          uploads.push(init?.body as FormData)
          return jsonResponse(makeWorkflow({ id: "imported", published: false }))
        },
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("Research Assistant")
    const input = screen.getByLabelText("选择导入文件")
    fireEvent.click(screen.getByRole("button", { name: "导入应用" }))
    const file = new File([new Uint8Array([255, 0, 124])], "draft.NF")
    fireEvent.change(input, { target: { files: [file] } })
    const start = await screen.findByRole("button", { name: "开始导入" })
    expect([...uploads[0].keys()]).toEqual(["file"])
    expect(screen.getByText(/校验文件完整性和目标工作空间的资源权限/)).toBeTruthy()
    expect(start.hasAttribute("disabled")).toBe(true)
    fireEvent.change(screen.getByLabelText("工作流名称"), { target: { value: "New" } })
    expect(screen.getByLabelText("选择生图模型").textContent).toContain("未指定")
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择模型" }))
    fireEvent.click(await screen.findByRole("menuitem", { name: "DeepSeek Chat · 工作空间共享" }))
    fireEvent.click(start)
    await waitFor(() => expect(navState.pushCalls).toEqual(["/workflow/imported"]))
    expect(uploads).toHaveLength(2)
    for (const upload of uploads) {
      const uploaded = upload.get("file") as File
      expect(uploaded.name).toBe(file.name)
      expect(await uploaded.arrayBuffer()).toEqual(await file.arrayBuffer())
    }
    expect([...uploads[1].keys()]).toEqual(["file", "name", "model_id", "image_model_id"])
    expect(uploads[1].get("name")).toBe("New")
    expect(uploads[1].get("model_id")).toBe("model-1")
    expect(uploads[1].get("image_model_id")).toBe("")
  })

  test("maps missing import resources explicitly and preserves pinned versions", async () => {
    const resources = [
      { kind: "knowledge_base", id: "old-base", label: "产品文档", version_id: null },
      { kind: "tool", id: "old-tool", label: "Lookup", version_id: "source-tool-v1" },
      { kind: "skill", id: "skill-1", label: "Summarize", version_id: "pinned-v1" },
      { kind: "agent", id: "old-agent", label: "Research", version_id: "source-agent-v1" },
      { kind: "llm", id: "old-llm", label: "Writer", version_id: null },
      { kind: "reranker", id: "rerank-1", label: null, version_id: null },
    ]
    const uploads: FormData[] = []
    routes = [
      ...baseRoutes(
        [
          makeAgent({ published: true, current_published_version_id: "agent-v3" }),
          makeAgent({
            id: "private-agent",
            name: "Private Agent",
            published: true,
            publication_scope: "private",
            current_published_version_id: "agent-v4",
          }),
        ],
        [
          makeTool(),
          makeTool({ id: "forbidden", display_name: "Forbidden", can_use: false }),
          makeTool({ id: "foreign", workspace_id: "other", display_name: "Foreign" }),
        ],
        [
          model("model-1", "Main", "main"),
          model("model-2", "Writer", "writer"),
          model("rerank-1", "Rerank", "ranking", "active", "RERANKER"),
        ]
      ),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agent-skills`,
        respond: () => jsonResponse([{
          id: "skill-1",
          workspace_id: WS,
          name: "Summarize",
          current_published_version_id: "current-v2",
          can_use: true,
          status: "active",
        }]),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/import/preview`,
        respond: () => jsonResponse({
          name: "Demo", app_type: "workflow", model_id: "model-1", image_model_id: null, resources,
        }),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/import`,
        respond: (init) => {
          uploads.push(init?.body as FormData)
          return uploads.length === 1
            ? jsonResponse({ detail: "Invalid application resource mapping." }, 422)
            : jsonResponse(makeWorkflow({ id: "mapped", published: false }))
        },
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("Research Assistant")
    fireEvent.change(screen.getByLabelText("选择导入文件"), {
      target: { files: [new File(["draft"], "draft.nf")] },
    })
    const submit = await screen.findByRole("button", { name: "开始导入" })
    expect(screen.getByText(/导入前请核对目标资源和版本/)).toBeTruthy()
    expect(submit.hasAttribute("disabled")).toBe(true)
    const field = (name: RegExp) => screen.getByRole("button", { name })
    expect(field(/技能 · Summarize/).textContent).toContain("保留原版本")
    expect(field(/重排模型 · rerank-1/).textContent).toContain("Rerank")
    expect(field(/知识库 · 产品文档/).textContent).toBe("请选择目标资源")
    async function pick(label: RegExp, target: RegExp) {
      fireEvent.pointerDown(field(label))
      const choice = await screen.findByRole("menuitem", { name: target })
      expect(screen.queryByRole("menuitem", { name: /Forbidden|Foreign|Private Agent/ })).toBeNull()
      fireEvent.click(choice)
    }
    await pick(/知识库 · 产品文档/, /产品文档/)
    await pick(/工具 · Lookup/, /Mine · Lookup · 当前版本/)
    await pick(/Agent · Research/, /Research Assistant · 当前版本/)
    expect(submit.hasAttribute("disabled")).toBe(true)
    await pick(/大语言模型 · Writer/, /Writer · 工作空间共享/)
    fireEvent.click(submit)
    await waitFor(() =>
      expect(notifyCalls.at(-1)?.message).toBe("资源匹配无效，请重新选择目标资源。")
    )
    const mappings = (index: number) => JSON.parse(String(uploads[index].get("resource_mappings")))
    function change(index: number, target: string, version: string | null) {
      const source = resources[index]
      return {
        kind: source.kind,
        source_id: source.id,
        source_version_id: source.version_id,
        target_id: target,
        target_version_id: version,
      }
    }
    expect(mappings(0)).toEqual([
      change(0, "knowledge-1", null),
      change(1, "tool-1", "version-1"),
      change(3, "agent-1", "agent-v3"),
      change(4, "model-2", null),
    ])
    await pick(/技能 · Summarize/, /Summarize · 当前版本/)
    fireEvent.click(submit)
    await waitFor(() => expect(navState.pushCalls).toEqual(["/workflow/mapped"]))
    expect(mappings(1)).toContainEqual(change(2, "skill-1", "current-v2"))
  })

  test("blocks imports with no available replacement", async () => {
    routes = [
      ...baseRoutes(),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/import/preview`,
        respond: () => jsonResponse({
          name: "Demo", app_type: "agent", model_id: "model-1", image_model_id: null,
          resources: [{ kind: "tool", id: "missing", label: null, version_id: "v1" }],
        }),
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("Research Assistant")
    fireEvent.change(screen.getByLabelText("选择导入文件"), {
      target: { files: [new File(["draft"], "draft.nf")] },
    })
    await screen.findByText("当前工作空间没有可用的目标资源")
    expect(screen.getByRole("button", { name: "开始导入" }).hasAttribute("disabled")).toBe(true)
  })

  test("only the owner can open a private Agent from the card and cannot share it", async () => {
    const owned = makeAgent({ published: true, publication_scope: "private" })
    routes = baseRoutes([
      owned,
      { ...owned, id: "shared", name: "Shared", can_edit: false },
    ])
    renderPage(<AgentsPage />)
    await screen.findByText("Shared")
    expect(within(cardOf("Shared")).queryByTitle("更多")).toBeNull()
    fireEvent.pointerDown(within(cardOf(owned.name)).getByTitle("更多"))
    const open = await screen.findByRole("menuitem", { name: "打开链接" })
    expect(open.getAttribute("href")).toBe("/chat/agent-1")
    expect(screen.queryByRole("menuitem", { name: "复制链接" })).toBeNull()
  })

  test("offers public links from published application cards", async () => {
    const originalClipboard = navigator.clipboard
    const copied: string[] = []
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => void copied.push(value) },
    })
    try {
      routes = baseRoutes([makeWorkflow()])
      renderPage(<AgentsPage />)
      await screen.findByText("Weekly Digest")

      fireEvent.pointerDown(within(cardOf("Weekly Digest")).getByTitle("更多"))
      const openLink = await screen.findByRole("menuitem", {
        name: "打开链接",
      })
      expect(openLink.getAttribute("href")).toBe("/chat/agent-2")
      fireEvent.click(screen.getByRole("menuitem", { name: "复制链接" }))

      await waitFor(() =>
        expect(copied).toEqual([`${window.location.origin}/chat/agent-2`])
      )
      expect(
        notifyCalls.some(
          (call) => call.kind === "success" && call.message === "已复制"
        )
      ).toBe(true)
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: originalClipboard,
      })
    }
  })

  test("batch moves selected applications into a folder", async () => {
    const moves: unknown[] = []
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/resource-folders`,
        exact: true,
        respond: () =>
          jsonResponse([
            {
              id: "folder-1",
              workspace_id: WS,
              resource_type: "application",
              parent_id: null,
              name: "客服应用",
              created_by_user_id: "u-1",
              created_at: "2026-09-05T00:00:00Z",
              updated_at: "2026-09-05T00:00:00Z",
            },
          ]),
      },
      {
        method: "PUT",
        pathname: `/api/v1/workspaces/${WS}/resource-folders/resources/move-batch`,
        exact: true,
        respond: (init) => {
          moves.push(JSON.parse(String(init?.body)))
          return new Response(null, { status: 204 })
        },
      },
      ...baseRoutes([makeAgent(), makeWorkflow()]),
    ]
    renderPage(<AgentsPage />)

    await screen.findByText("Research Assistant")
    expect(
      screen.queryByRole("checkbox", { name: "选择 Research Assistant" })
    ).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }))
    const researchCard = cardOf("Research Assistant")
    const researchCheckbox = screen.getByRole("checkbox", {
      name: "选择 Research Assistant",
    }) as HTMLInputElement

    fireEvent.click(researchCard)
    expect(researchCheckbox.checked).toBe(true)
    expect(screen.getByText("已选择 1 项")).toBeTruthy()

    fireEvent.click(researchCard)
    expect(researchCheckbox.checked).toBe(false)
    expect(screen.getByText("已选择 0 项")).toBeTruthy()

    fireEvent.click(researchCard)
    fireEvent.keyDown(cardOf("Weekly Digest"), { key: "Enter" })
    expect(screen.getByText("已选择 2 项")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "移动到文件夹" }))
    const dialog = await screen.findByRole("dialog", { name: "移动到文件夹" })
    fireEvent.click(within(dialog).getByRole("button", { name: "客服应用" }))

    await waitFor(() =>
      expect(moves).toEqual([
        {
          resource_type: "application",
          resource_ids: ["agent-1", "agent-2"],
          folder_id: "folder-1",
        },
      ])
    )
  })

  test("renders agent and workflow cards with badges and counts", async () => {
    routes = baseRoutes([
      makeAgent(),
      makeWorkflow({
        created_by_user_id: "u-other",
        created_by_name: "Fuhua",
        created_by_username: "Yang",
      }),
      makeWorkflow({ id: "agent-3", name: "Nightly Report", published: false }),
    ])
    renderPage(<AgentsPage />)

    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    expect(screen.getByText("Weekly Digest")).toBeTruthy()
    expect(screen.getByText("已发布")).toBeTruthy()
    expect(screen.getByText("未发布")).toBeTruthy()

    const agentCard = cardOf("Research Assistant")
    expect(within(agentCard).getByText("Agent")).toBeTruthy()
    expect(within(agentCard).getByText("已启用")).toBeTruthy()
    expect(within(agentCard).getByText("DeepSeek Chat")).toBeTruthy()
    expect(within(agentCard).getByText(/^创建者：我 · /)).toBeTruthy()
    expect(
      within(agentCard).getByRole("heading", { name: "Research Assistant" })
    ).toBeTruthy()
    expect(within(agentCard).getAllByText("1").length).toBe(2)
    expect(within(agentCard).getByText("工具")).toBeTruthy()

    const workflowCard = cardOf("Weekly Digest")
    expect(within(workflowCard).getByText("工作流")).toBeTruthy()
    expect(
      within(workflowCard).getByText(/^创建者：Fuhua · Yang · /)
    ).toBeTruthy()
    expect(within(workflowCard).getAllByText("0").length).toBe(2)

    expect(screen.getByText("已加载全部")).toBeTruthy()
    expect(screen.getByText("应用")).toBeTruthy()
  })

  test("opens an agent by clicking its card", async () => {
    routes = baseRoutes([makeAgent()])
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )

    fireEvent.click(cardOf("Research Assistant"))
    expect(navState.pushCalls).toContain("/app/apps/agent-1")
  })

  test("opens an agent from the pencil edit button", async () => {
    routes = baseRoutes([makeAgent()])
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )

    fireEvent.click(
      within(cardOf("Research Assistant")).getByRole("button", {
        name: "编辑应用",
      })
    )
    expect(navState.pushCalls).toContain("/app/apps/agent-1")
  })

  test("filters cards by search across name and model", async () => {
    routes = baseRoutes([makeAgent(), makeWorkflow()])
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )

    const search = screen.getByPlaceholderText("搜索应用...")
    fireEvent.change(search, { target: { value: "digest" } })
    expect(screen.queryByText("Research Assistant")).toBeNull()
    expect(screen.getByText("Weekly Digest")).toBeTruthy()

    fireEvent.change(search, { target: { value: "deepseek" } })
    expect(screen.getByText("Research Assistant")).toBeTruthy()

    fireEvent.change(search, { target: { value: "zzz" } })
    expect(screen.getByText("没有匹配的 Agent")).toBeTruthy()
    expect(screen.queryByText("Research Assistant")).toBeNull()
  })

  test("finds apps past two pages without waiting for a scroll or showing a false empty state", async () => {
    const apps = Array.from({ length: 101 }, (_, index) =>
      makeAgent({
        id: `app-${index}`,
        name: index === 100 ? "Archive" : `App ${index}`,
      })
    )
    const offsets: number[] = []
    const second = Promise.withResolvers<Response>()
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        respond: (_init, _path, query) => {
          const offset = Number(query?.get("offset"))
          offsets.push(offset)
          return offset === 50
            ? second.promise
            : jsonResponse(apps.slice(offset, offset + 50))
        },
      },
      ...baseRoutes(),
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("App 0")
    expect(offsets).toEqual([0])
    const search = screen.getByPlaceholderText("搜索应用...")
    fireEvent.change(search, { target: { value: "archive" } })
    expect(screen.queryByText("没有匹配的 Agent")).toBeNull()
    await screen.findByText("正在加载")
    second.resolve(jsonResponse(apps.slice(50, 100)))
    await screen.findByText("Archive")
    expect(offsets).toEqual([0, 50, 100])
    fireEvent.change(search, { target: { value: "missing" } })
    expect(screen.getByText("没有匹配的 Agent")).toBeTruthy()
  })

  test("shows a loading status below the filters until the first apps arrive", async () => {
    const pending = Promise.withResolvers<Response>()
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: () => pending.promise,
      },
      ...baseRoutes([]),
    ]
    renderPage(<AgentsPage />)
    const status = screen.getByRole("status")
    expect(status.textContent).toContain("正在加载")
    expect(status.querySelector(".animate-spin")).toBeTruthy()
    expect(screen.getByPlaceholderText("搜索应用...")).toBeTruthy()
    expect(screen.queryByText("还没有应用")).toBeNull()

    pending.resolve(jsonResponse([makeAgent({ name: "First app" })]))
    await screen.findByText("First app")
    expect(status.isConnected).toBe(false)
  })

  test("shows the empty state with a create entry point", async () => {
    routes = baseRoutes([])
    renderPage(<AgentsPage />)
    await waitFor(() => expect(screen.getByText("还没有应用")).toBeTruthy())
    expect(
      screen.getByText("创建应用后，可以编排对话、检索和工具调用流程。")
    ).toBeTruthy()
    expect(screen.getByRole("button", { name: "新建应用" })).toBeTruthy()
  })

  test("shows the no-model empty state and disables creation", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(
        screen.getByText("先接入一个已启用的大语言模型，再创建 Agent。")
      ).toBeTruthy()
    )
    const createButtons = screen.getAllByRole("button", { name: "新建应用" })
    expect(createButtons.length).toBeGreaterThan(0)
    for (const button of createButtons) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
  })

  test("reports an error when workspace data fails to load", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: () => jsonResponse([], 500),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () => jsonResponse([], 500),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
    expect(screen.queryByText("还没有应用")).toBeNull()
    routes = baseRoutes([])
    fireEvent.click(within(screen.getByRole("alert")).getByText("重试"))
    await screen.findByText("还没有应用")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("loads more agents when the list end is reached", async () => {
    const fifty = Array.from({ length: 50 }, (_, index) =>
      makeAgent({ id: `agent-${index}`, name: `Agent ${index}` })
    )
    const secondBatch = [makeAgent({ id: "agent-50", name: "Agent 50" })]
    const offsets: Array<string | null> = []
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: false,
        respond: (_init, _path, query) => {
          offsets.push(query?.get("offset") ?? null)
          return jsonResponse(
            query?.get("offset") === "50" ? secondBatch : fifty
          )
        },
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
    ]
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
      trigger() {
        this.callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        )
      }
    }
    const OriginalIntersectionObserver = globalThis.IntersectionObserver
    ;(globalThis as { IntersectionObserver: unknown }).IntersectionObserver =
      FakeIntersectionObserver
    try {
      renderPage(<AgentsPage />)
      await waitFor(() => expect(screen.getByText("Agent 0")).toBeTruthy())
      expect(screen.queryByText("Agent 50")).toBeNull()
      FakeIntersectionObserver.instances.forEach((instance) =>
        instance.trigger()
      )
      await waitFor(() => expect(screen.getByText("Agent 50")).toBeTruthy())
      expect(offsets).toContain("50")
    } finally {
      globalThis.IntersectionObserver = OriginalIntersectionObserver
    }
  })

  test("reports an error when loading more agents fails", async () => {
    let offset: string | null = null
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: false,
        respond: (_init, _path, query) => {
          offset = query?.get("offset") ?? null
          if (offset === "50") return jsonResponse([], 500)
          return jsonResponse(
            Array.from({ length: 50 }, (_, index) =>
              makeAgent({ id: `agent-${index}`, name: `Agent ${index}` })
            )
          )
        },
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
    ]
    class FakeIntersectionObserver2 {
      static instances: FakeIntersectionObserver2[] = []
      callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback
        FakeIntersectionObserver2.instances.push(this)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      trigger() {
        this.callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        )
      }
    }
    const OriginalIntersectionObserver = globalThis.IntersectionObserver
    ;(globalThis as { IntersectionObserver: unknown }).IntersectionObserver =
      FakeIntersectionObserver2
    try {
      renderPage(<AgentsPage />)
      await waitFor(() => expect(screen.getByText("Agent 0")).toBeTruthy())
      FakeIntersectionObserver2.instances.forEach((instance) =>
        instance.trigger()
      )
      await waitFor(() =>
        expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
      )
    } finally {
      globalThis.IntersectionObserver = OriginalIntersectionObserver
    }
  })

  test("hides edit affordances for view-only agents", async () => {
    routes = baseRoutes([makeAgent({ can_edit: false })])
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    const card = cardOf("Research Assistant")
    expect(within(card).queryByRole("button", { name: "编辑应用" })).toBeNull()
    expect(within(card).queryByTitle("更多")).toBeNull()
  })

  test("lets view-only members open published applications", async () => {
    session.me = memberMe
    routes = baseRoutes([makeWorkflow({ can_edit: false })])
    renderPage(<AgentsPage />)
    await screen.findByText("Weekly Digest")

    const card = cardOf("Weekly Digest")
    expect(within(card).queryByRole("button", { name: "编辑应用" })).toBeNull()
    fireEvent.pointerDown(within(card).getByTitle("更多"))
    expect(
      await screen.findByRole("menuitem", { name: "打开链接" })
    ).toBeTruthy()
    expect(screen.queryByRole("menuitem", { name: "删除" })).toBeNull()
  })

  test("opens an agent with the keyboard", async () => {
    routes = baseRoutes([makeAgent()])
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    const card = cardOf("Research Assistant")
    fireEvent.keyDown(card, { key: "Enter" })
    expect(navState.pushCalls).toContain("/app/apps/agent-1")
    fireEvent.keyDown(card, { key: " " })
    expect(
      navState.pushCalls.filter((href) => href === "/app/apps/agent-1").length
    ).toBe(2)
  })

  test("shows the loading indicator while fetching more agents", async () => {
    const fifty = Array.from({ length: 50 }, (_, index) =>
      makeAgent({ id: `agent-${index}`, name: `Agent ${index}` })
    )
    let resolveBatch: (value: Response) => void = () => undefined
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: false,
        respond: (_init, _path, query) =>
          query?.get("offset") === "50"
            ? new Promise<Response>((resolve) => {
                resolveBatch = resolve
              })
            : jsonResponse(fifty),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
    ]
    class FakeIntersectionObserver3 {
      static instances: FakeIntersectionObserver3[] = []
      callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback
        FakeIntersectionObserver3.instances.push(this)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      trigger() {
        this.callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        )
      }
    }
    const OriginalIntersectionObserver = globalThis.IntersectionObserver
    ;(globalThis as { IntersectionObserver: unknown }).IntersectionObserver =
      FakeIntersectionObserver3
    try {
      renderPage(<AgentsPage />)
      await waitFor(() => expect(screen.getByText("Agent 0")).toBeTruthy())
      FakeIntersectionObserver3.instances.forEach((instance) =>
        instance.trigger()
      )
      await waitFor(() => expect(screen.getByText("正在加载")).toBeTruthy())
      resolveBatch!(
        jsonResponse([makeAgent({ id: "agent-50", name: "Agent 50" })])
      )
      await waitFor(() => expect(screen.getByText("Agent 50")).toBeTruthy())
    } finally {
      globalThis.IntersectionObserver = OriginalIntersectionObserver
    }
  })

  test("does not fetch more when the whole list is already loaded", async () => {
    const offsets: Array<string | null> = []
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: false,
        respond: (_init, _path, query) => {
          offsets.push(query?.get("offset") ?? null)
          return jsonResponse([makeAgent(), makeWorkflow()])
        },
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
    ]
    class FakeIntersectionObserver4 {
      static instances: FakeIntersectionObserver4[] = []
      callback: IntersectionObserverCallback
      constructor(callback: IntersectionObserverCallback) {
        this.callback = callback
        FakeIntersectionObserver4.instances.push(this)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      trigger() {
        this.callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        )
      }
    }
    const OriginalIntersectionObserver = globalThis.IntersectionObserver
    ;(globalThis as { IntersectionObserver: unknown }).IntersectionObserver =
      FakeIntersectionObserver4
    try {
      renderPage(<AgentsPage />)
      await waitFor(() =>
        expect(screen.getByText("Research Assistant")).toBeTruthy()
      )
      expect(screen.getByText("已加载全部")).toBeTruthy()
      FakeIntersectionObserver4.instances.forEach((instance) =>
        instance.trigger()
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(offsets).toEqual(["0"])
    } finally {
      globalThis.IntersectionObserver = OriginalIntersectionObserver
    }
  })

  test("skips data loading without a selected workspace", async () => {
    const previousWorkspaceId = session.selectedWorkspaceId
    ;(session as { selectedWorkspaceId: string | null }).selectedWorkspaceId =
      null
    try {
      routes = [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents`,
          exact: true,
          respond: () => {
            throw new Error("should not fetch")
          },
        },
      ]
      renderPage(<AgentsPage />)
      expect(screen.getByText("当前没有可用工作空间")).toBeTruthy()
      expect(screen.queryByText("还没有应用")).toBeNull()
    } finally {
      ;(session as { selectedWorkspaceId: string | null }).selectedWorkspaceId =
        previousWorkspaceId
    }
  })
})

describe("AgentsPage create flow", () => {
  test("localizes duplicate-name errors after changing the language", async () => {
    function LanguageSwitcher() {
      const { setLanguage } = useLanguage()
      return (
        <>
          <button type="button" onClick={() => setLanguage("en")}>
            English
          </button>
          <button type="button" onClick={() => setLanguage("zh-Hant")}>
            繁體中文
          </button>
        </>
      )
    }

    const previousLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY)
    localStorage.removeItem(LANGUAGE_STORAGE_KEY)
    routes = [
      ...baseRoutes([]),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: () =>
          jsonResponse({ detail: "Agent name already exists." }, 409),
      },
    ]
    try {
      renderPage(
        <>
          <LanguageSwitcher />
          <AgentsPage />
        </>
      )
      await waitFor(() => expect(screen.getByText("还没有应用")).toBeTruthy())

      for (const [language, switchLabel, expected] of [
        ["zh-Hans", null, "应用名称已存在"],
        ["en", "English", "App name already exists"],
        ["zh-Hant", "繁體中文", "應用名稱已存在"],
      ] as const) {
        if (switchLabel) {
          fireEvent.click(screen.getByRole("button", { name: switchLabel }))
        }
        fireEvent.click(
          (await screen.findAllByRole("button", {
            name: translate(language, "新建应用"),
          }))[0]
        )
        fireEvent.click(
          screen.getByText(
            translate(
              language,
              "智能对话助手，自动规划并使用模型、知识和工具。"
            )
          )
        )
        const dialog = screen.getByRole("dialog")
        const name = within(dialog).getByLabelText(
          translate(language, "Agent 名称")
        )
        fireEvent.change(name, { target: { value: "Existing application" } })
        notifyCalls.length = 0
        fireEvent.submit(name.closest("form")!)
        await waitFor(() =>
          expect(notifyCalls).toContainEqual({
            kind: "error",
            message: expected,
          })
        )
        fireEvent.click(
          within(dialog).getByRole("button", {
            name: translate(language, "取消"),
          })
        )
      }
    } finally {
      if (previousLanguage === null) {
        localStorage.removeItem(LANGUAGE_STORAGE_KEY)
      } else {
        localStorage.setItem(LANGUAGE_STORAGE_KEY, previousLanguage)
      }
    }
  })

  test("creates an agent with only the four built-in document skills selected", async () => {
    let createdBody = ""
    let createdMethod = ""
    routes = [
      ...baseRoutes([], [
        builtinTool("documents_skill"),
        builtinTool("spreadsheets_skill"),
        builtinTool("pdf_skill"),
        builtinTool("pptx_skill"),
        builtinTool("skill_creator"),
        builtinTool("generate_image"),
        makeTool({ function_name: "pdf_skill" }),
      ]),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: (init) => {
          createdMethod = init?.method ?? ""
          createdBody = String(init?.body ?? "")
          return jsonResponse(makeAgent({ id: "agent-new" }), 201)
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() => expect(screen.getByText("还没有应用")).toBeTruthy())

    fireEvent.click(screen.getAllByRole("button", { name: "新建应用" })[0])
    expect(screen.getByText("选择要创建的应用类型")).toBeTruthy()

    fireEvent.click(
      screen.getByText("智能对话助手，自动规划并使用模型、知识和工具。")
    )
    const dialog = screen.getByRole("dialog")
    expect(
      within(dialog).getAllByText("新建应用").length
    ).toBeGreaterThanOrEqual(2)

    fireEvent.change(within(dialog).getByLabelText("Agent 名称"), {
      target: { value: "Support Copilot" },
    })
    fireEvent.change(within(dialog).getByLabelText("描述"), {
      target: { value: "Answers support questions" },
    })

    openModelDropdown()
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /DeepSeek Chat/ })
    )

    const form = within(dialog).getByLabelText("Agent 名称").closest("form")
    fireEvent.submit(form!)
    await waitFor(() =>
      expect(navState.pushCalls).toContain("/app/apps/agent-new")
    )
    expect(createdMethod).toBe("POST")
    const payload = JSON.parse(createdBody)
    expect(payload.name).toBe("Support Copilot")
    expect(payload.app_type).toBe("agent")
    expect(payload.model_id).toBe("model-1")
    expect(payload.knowledge_base_ids).toEqual([])
    expect(payload.tools).toEqual([
      { tool_id: "tool-documents_skill", version_id: "documents_skill-v2" },
      { tool_id: "tool-spreadsheets_skill", version_id: "spreadsheets_skill-v2" },
      { tool_id: "tool-pdf_skill", version_id: "pdf_skill-v2" },
      { tool_id: "tool-pptx_skill", version_id: "pptx_skill-v2" },
    ])
    expect(payload.skills).toEqual([])
    expect(payload.mcp_tools).toBeUndefined()
    expect(notifyCalls.some((call) => call.message === "Agent 已创建")).toBe(
      true
    )
  })

  test("skips unavailable document skills when creating an agent", async () => {
    let createdBody = ""
    routes = [
      ...baseRoutes([], [
        builtinTool("documents_skill", { can_use: false }),
        builtinTool("spreadsheets_skill", { availability: "unavailable" }),
        builtinTool("pdf_skill", { current_version_id: null }),
        builtinTool("pptx_skill", { status: "disabled" }),
      ]),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: (init) => {
          createdBody = String(init?.body)
          return jsonResponse(makeAgent({ id: "agent-new", tools: [] }), 201)
        },
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("还没有应用")
    fireEvent.click(screen.getAllByRole("button", { name: "新建应用" })[0])
    fireEvent.click(
      screen.getByText("智能对话助手，自动规划并使用模型、知识和工具。")
    )
    const input = screen.getByLabelText("Agent 名称")
    fireEvent.change(input, { target: { value: "Assistant" } })
    fireEvent.submit(input.closest("form")!)
    await waitFor(() =>
      expect(navState.pushCalls).toContain("/app/apps/agent-new")
    )
    expect(JSON.parse(createdBody).tools).toEqual([])
  })

  test("creates a workflow with workflow payload normalization", async () => {
    let createdBody = ""
    routes = [
      ...baseRoutes(
        [],
        [builtinTool("pdf_skill")],
        [
          model("model-1", "DeepSeek Chat", "deepseek-chat"),
          model("image-1", "Seedream", "seedream-3", "active", "IMAGE"),
          model("image-2", "Flux", "flux-pro", "active", "IMAGE"),
        ]
      ),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: (init) => {
          createdBody = String(init?.body ?? "")
          return jsonResponse(makeWorkflow({ id: "wf-new" }), 201)
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() => expect(screen.getByText("还没有应用")).toBeTruthy())

    fireEvent.click(screen.getAllByRole("button", { name: "新建应用" })[0])
    fireEvent.click(
      screen.getByText("按预设步骤编排固定流程，适合确定性的处理任务。")
    )

    const dialog = screen.getByRole("dialog", { name: "新建工作流" })
    const fields = within(dialog)
    expect(fields.queryByText("基本信息")).toBeNull()
    expect(fields.getAllByRole("radio")).toHaveLength(5)
    expect(
      fields.getByRole("radio", { name: "空白工作流", checked: true })
    ).toBeTruthy()
    expect(fields.queryByLabelText("选择知识库")).toBeNull()
    expect(fields.queryByLabelText("描述")).toBeNull()
    expect(fields.queryByLabelText("选择生图模型")).toBeNull()
    const expand = fields.getByRole("button", { name: "更多设置" })
    fireEvent.click(expand)
    expect(expand.getAttribute("aria-expanded")).toBe("true")
    fireEvent.change(fields.getByLabelText("描述"), {
      target: { value: "Release checks" },
    })
    const image = fields.getByLabelText("选择生图模型")
    expect(image.textContent).toContain("Seedream")
    fireEvent.pointerDown(image)
    fireEvent.click(image)
    fireEvent.click(await screen.findByRole("menuitem", { name: /Flux/ }))
    fireEvent.click(expand)
    expect(expand.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(fields.getByRole("radio", { name: "问题分类与回复" }))
    expect(fields.getByText("识别问题类型，发送对应的预设回复。")).toBeTruthy()
    fireEvent.click(fields.getByRole("radio", { name: "空白工作流" }))
    fireEvent.change(within(dialog).getByLabelText("工作流名称"), {
      target: { value: "Release Flow" },
    })
    openModelDropdown()
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /DeepSeek Chat/ })
    )

    const form = within(dialog).getByLabelText("工作流名称").closest("form")
    fireEvent.submit(form!)
    await waitFor(() =>
      expect(navState.pushCalls).toContain("/workflow/wf-new")
    )
    const payload = JSON.parse(createdBody)
    expect(payload).toMatchObject({
      app_type: "workflow",
      name: "Release Flow",
      description: "Release checks",
      image_model_id: "image-2",
    })
    expect(payload.tools).toEqual([])
    expect(payload.mcp_tools).toBeUndefined()
    expect(payload.knowledge_base_ids).toEqual([])
    expect(notifyCalls.some((call) => call.message === "工作流已创建")).toBe(
      true
    )
  })

  test("only requires a knowledge base for knowledge Q&A and resets on cancel", async () => {
    routes = baseRoutes([]).map((route) =>
      route.pathname.endsWith("/knowledge-bases")
        ? { ...route, respond: () => jsonResponse([]) }
        : route
    )
    renderPage(<AgentsPage />)
    await screen.findByText("还没有应用")
    function openWorkflow() {
      fireEvent.click(screen.getAllByRole("button", { name: "新建应用" })[0])
      fireEvent.click(
        screen.getByText("按预设步骤编排固定流程，适合确定性的处理任务。")
      )
      return within(screen.getByRole("dialog", { name: "新建工作流" }))
    }

    const dialog = openWorkflow()
    const submit = dialog.getByRole("button", {
      name: "创建并进入画布",
    }) as HTMLButtonElement
    fireEvent.click(dialog.getByText("知识库问答"))
    expect(dialog.getByLabelText("选择知识库").textContent).toContain(
      "暂无可用知识库"
    )
    expect(submit.disabled).toBe(true)
    fireEvent.click(dialog.getByText("AI 问答"))
    expect(dialog.queryByLabelText("选择知识库")).toBeNull()
    expect(submit.disabled).toBe(false)
    fireEvent.click(dialog.getByRole("button", { name: "更多设置" }))
    fireEvent.click(dialog.getByRole("button", { name: "取消" }))
    const reopened = openWorkflow()
    expect(reopened.queryByLabelText("描述")).toBeNull()
    expect(reopened.getByDisplayValue("空白工作流")).toBeTruthy()
  })

  test("saves a knowledge template on the initial workflow draft before opening the canvas", async () => {
    let created = ""
    let saved = ""
    routes = [
      ...baseRoutes([makeAgent({ name: "知识库问答" })]),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        respond: (init) => {
          created = String(init?.body)
          return jsonResponse(makeWorkflow({ id: "wf-qa" }), 201)
        },
      },
      {
        method: "PUT",
        pathname: `/api/v1/workspaces/${WS}/workflows/wf-qa/definition`,
        respond: (init) => {
          saved = String(init?.body)
          return jsonResponse({ revision: 2 })
        },
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("知识库问答")
    fireEvent.click(screen.getByRole("button", { name: "新建应用" }))
    fireEvent.click(
      screen.getByText("按预设步骤编排固定流程，适合确定性的处理任务。")
    )
    const dialog = within(screen.getByRole("dialog"))
    fireEvent.click(dialog.getByRole("radio", { name: "知识库问答" }))
    const submit = dialog.getByRole("button", {
      name: "创建并进入画布",
    }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    const trigger = dialog.getByLabelText("选择知识库")
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "产品文档" }))
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    await waitFor(() => expect(navState.pushCalls).toContain("/workflow/wf-qa"))
    expect(JSON.parse(created)).toMatchObject({
      name: "知识库问答 2",
      model_id: "model-1",
      knowledge_base_ids: [],
    })
    const { expected_revision, graph } = JSON.parse(saved)
    expect(expected_revision).toBe(1)
    expect(graph.nodes[1].data.config).toMatchObject({
      knowledge_base_ids: ["knowledge-1"],
      search_mode: "keywords",
    })
  })

  test("keeps a created document workflow when its template save conflicts", async () => {
    const created: string[] = []
    routes = [
      ...baseRoutes([]),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        respond: (init) => {
          created.push(String(init?.body))
          return jsonResponse(makeWorkflow({ id: "wf-doc" }), 201)
        },
      },
      {
        method: "PUT",
        pathname: `/api/v1/workspaces/${WS}/workflows/wf-doc/definition`,
        respond: () => jsonResponse({ detail: "Draft changed" }, 409),
      },
    ]
    renderPage(<AgentsPage />)
    await screen.findByText("还没有应用")
    fireEvent.click(screen.getAllByRole("button", { name: "新建应用" })[0])
    fireEvent.click(
      screen.getByText("按预设步骤编排固定流程，适合确定性的处理任务。")
    )
    const dialog = within(screen.getByRole("dialog"))
    fireEvent.change(dialog.getByLabelText("工作流名称"), {
      target: { value: "My summary" },
    })
    fireEvent.click(dialog.getByText("文档总结"))
    fireEvent.click(dialog.getByRole("button", { name: "创建并进入画布" }))
    await waitFor(() =>
      expect(navState.pushCalls).toContain("/workflow/wf-doc")
    )
    expect(created).toHaveLength(1)
    expect(JSON.parse(created[0])).toMatchObject({
      name: "My summary",
      interaction_config: {
        file_upload: true,
        file_upload_setting: { file_upload_type: ["document"] },
      },
    })
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(
      notifyCalls.some(
        (call) => call.kind === "error" && call.message.includes("工作流已创建")
      )
    ).toBe(true)
  })

  test("keeps the create dialog open when the submit fails", async () => {
    routes = [
      ...baseRoutes([]),
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() => expect(screen.getByText("还没有应用")).toBeTruthy())
    fireEvent.click(screen.getAllByRole("button", { name: "新建应用" })[0])
    fireEvent.click(
      screen.getByText("智能对话助手，自动规划并使用模型、知识和工具。")
    )
    const dialog = screen.getByRole("dialog")
    fireEvent.change(within(dialog).getByLabelText("Agent 名称"), {
      target: { value: "Broken" },
    })
    openModelDropdown()
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /DeepSeek Chat/ })
    )
    const form = within(dialog).getByLabelText("Agent 名称").closest("form")
    fireEvent.submit(form!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
    expect(screen.getByRole("dialog")).toBeTruthy()
  })

  test.each(["chooser", "agent", "workflow"])("returns focus to the initiating create button after closing %s", async (step) => {
    routes = baseRoutes([])
    renderPage(<AgentsPage />)
    await waitFor(() => expect(screen.getByText("还没有应用")).toBeTruthy())
    const trigger = screen.getByRole("button", { name: "新建应用" })
    fireEvent.click(trigger)
    if (step !== "chooser") {
      fireEvent.click(
        screen.getByText(
          step === "agent"
            ? "智能对话助手，自动规划并使用模型、知识和工具。"
            : "按预设步骤编排固定流程，适合确定性的处理任务。"
        )
      )
    }
    const dialog = screen.getByRole("dialog")
    if (step === "chooser") fireEvent.keyDown(dialog, { key: "Escape" })
    else fireEvent.click(within(dialog).getByText("取消").closest("button")!)
    expect(screen.queryByRole("dialog")).toBeNull()
    await waitFor(() => expect(document.activeElement === trigger).toBe(true))
  })
})

describe("AgentsPage detail view", () => {
  test("shows the chosen greeting and configured starters together from the first preview frame", async () => {
    const agent = makeAgent()
    agent.interaction_config.quick_tasks = [
      { title: "Agenda", prompt: "Draft the agenda." },
    ]
    navState.params.id = agent.id
    routes = baseRoutes([agent])
    const frames: string[] = []
    const random = Math.random
    Math.random = () => 0.5
    try {
      await act(async () => {
        renderPage(
          <Profiler
            id="preview"
            onRender={() => {
              const form = document.querySelector("form[data-debug]")
              if (!form) return
              const heading = form.previousElementSibling?.querySelector("h2")
              const starters = form.nextElementSibling
              frames.push(`${heading?.textContent} / ${starters?.textContent}`)
            }}
          >
            <AgentsPage initialView="settings" />
          </Profiler>
        )
      })
      expect([...new Set(frames)]).toEqual(["今天想聊点什么？ / Agenda"])
    } finally {
      Math.random = random
    }
  })

  test("starts preview conversations on settings entry without native randomUUID", async () => {
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    })
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL("https://nexaflow.example/app/apps/agent-1")
    const loadRuns = mock(() => jsonResponse([]))
    await renderDetail({
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
          exact: false,
          respond: () =>
            jsonResponse({ items: [], total: 0, offset: 0, limit: 20 }),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: loadRuns,
        },
      ],
    })

    const settingsNavButton = screen
      .getAllByRole("button", { name: "设置" })
      .find((button) => Boolean(button.closest("nav")))
    expect(settingsNavButton).toBeTruthy()
    fireEvent.click(settingsNavButton!)
    await screen.findByLabelText("向 Agent 提问")
    const firstConversationId = new URLSearchParams(window.location.search).get(
      "conversation_id"
    )
    expect(firstConversationId).toBeTruthy()
    expect(loadRuns).not.toHaveBeenCalled()

    const logsNavButton = screen
      .getAllByRole("button", { name: "对话日志" })
      .find((button) => Boolean(button.closest("nav")))
    expect(logsNavButton).toBeTruthy()
    fireEvent.click(logsNavButton!)

    expect(await screen.findByText("暂无对话日志")).toBeTruthy()
    expect(window.location.pathname).toBe("/app/apps/agent-1/logs")
    expect(screen.queryByRole("heading", { name: "应用" })).toBeNull()

    fireEvent.click(settingsNavButton!)
    await waitFor(() =>
      expect(
        new URLSearchParams(window.location.search).get("conversation_id")
      ).not.toBe(firstConversationId)
    )
    expect(loadRuns).not.toHaveBeenCalled()
    expect(
      screen.getByRole("form", { name: "开始和 Agent 对话" })
    ).toBeTruthy()
  })

  test("starts a fresh conversation without native randomUUID or restoring the latest run", async () => {
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    })
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL(
      "https://nexaflow.example/app/apps/agent-1/settings?conversation_id=conversation-1"
    )
    await renderDetail({
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([makeRun()]),
        },
      ],
    })

    await waitFor(() =>
      expect(
        new URLSearchParams(window.location.search).get("conversation_id")
      ).toBeTruthy()
    )
    expect(
      new URLSearchParams(window.location.search).get("conversation_id")
    ).not.toBe("conversation-1")
    expect(
      screen.getByRole("form", { name: "开始和 Agent 对话" })
    ).toBeTruthy()
    expect(screen.queryByText("Here is the summary.")).toBeNull()
    expect(window.location.pathname).toBe("/app/apps/agent-1/settings")
    expect(screen.queryByRole("heading", { name: "应用" })).toBeNull()
  })

  test("surfaces a failed Tool detail in the Workflow palette and retries it", async () => {
    const workflow = makeWorkflow()
    const callableAgent = makeAgent({
      id: "agent-callable",
      current_published_version_id: "agent-version-1",
      published: true,
    })
    const tool = makeTool()
    let detailFails = true

    await renderDetail({
      agent: workflow,
      agents: [workflow, callableAgent],
      initialView: "settings",
      workflowCanvasMode: true,
      tools: [tool],
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/tools/${tool.id}`,
          exact: true,
          respond: () =>
            detailFails
              ? jsonResponse({ detail: "detail unavailable" }, 503)
              : jsonResponse(tool),
        },
      ],
    })

    await waitFor(() =>
      expect(screen.getByText("服务暂时不可用，请稍后重试")).toBeTruthy()
    )
    await waitFor(() =>
      expect(screen.getByTestId("workflow-agent-count").textContent).toBe("2")
    )
    expect(screen.getByTestId("workflow-tool-count").textContent).toBe("0")

    detailFails = false
    fireEvent.click(screen.getByRole("button", { name: "stub-retry-tools" }))
    await waitFor(() =>
      expect(screen.getByTestId("workflow-tool-count").textContent).toBe("1")
    )
    expect(screen.queryByText("服务暂时不可用，请稍后重试")).toBeNull()
  })

  test("keeps the application list out of the canvas while workspace data loads", async () => {
    const workflow = makeWorkflow()
    const pending = Promise.withResolvers<Response>()
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () => pending.promise,
      },
      ...baseRoutes([workflow]),
    ]
    navState.params.id = workflow.id
    renderPage(<AgentsPage initialView="settings" workflowCanvasMode />)
    expect(screen.queryByText("新建应用")).toBeNull()
    expect(screen.getByRole("status").textContent).toContain("正在加载")
    pending.resolve(jsonResponse([]))
    await expectWorkflowStub()
    expect(navState.replaceCalls).toEqual([])
  })

  test("waits for a workflow outside the first page before deciding to redirect", async () => {
    const workflow = makeWorkflow()
    const pending = Promise.withResolvers<Response>()
    let requested = false
    routes = [
      ...baseRoutes([makeAgent()]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/${workflow.id}`,
        exact: true,
        respond: () => {
          requested = true
          return pending.promise
        },
      },
    ]
    navState.params.id = workflow.id
    renderPage(<AgentsPage />)
    await waitFor(() => expect(requested).toBe(true))
    expect(navState.replaceCalls).toEqual([])
    expect(screen.queryByText("新建应用")).toBeNull()
    expect(screen.getByRole("status").textContent).toContain("正在加载")
    pending.resolve(jsonResponse(workflow))
    await expectWorkflowStub()
    expect(navState.replaceCalls).toEqual([])
  })

  test("loads a deep-linked agent missing from the list", async () => {
    const agent = makeAgent({ id: "agent-9", name: "Deep Linked" })
    routes = [
      ...baseRoutes([]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-9`,
        exact: true,
        respond: () => jsonResponse(agent),
      },
    ]
    navState.params.id = "agent-9"
    renderPage(<AgentsPage />)
    expect(screen.queryByText("新建应用")).toBeNull()
    await waitFor(() => expect(screen.getByText("Deep Linked")).toBeTruthy())
    expect(navState.replaceCalls).toEqual([])
    expect(screen.getByText("公开访问与 API")).toBeTruthy()
  })

  test.each([403, 404])(
    "redirects to /app/apps on a %i detail response",
    async (status) => {
      routes = [
        ...baseRoutes([]),
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/ghost`,
          exact: true,
          respond: () => jsonResponse({ detail: "unavailable" }, status),
        },
      ]
      navState.params.id = "ghost"
      renderPage(<AgentsPage />)
      await waitFor(() => expect(navState.replaceCalls).toContain("/app/apps"))
      expect(screen.queryByText("新建应用")).toBeNull()
    }
  )

  test("retries a failed application lookup without leaving the canvas route", async () => {
    const workflow = makeWorkflow()
    routes = [
      ...baseRoutes([]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/${workflow.id}`,
        exact: true,
        respond: () => jsonResponse({ detail: "unavailable" }, 503),
      },
    ]
    navState.params.id = workflow.id
    renderPage(<AgentsPage initialView="settings" workflowCanvasMode />)
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(screen.queryByText("新建应用")).toBeNull()
    routes = baseRoutes([workflow])
    fireEvent.click(screen.getByRole("button", { name: "重试" }))
    await expectWorkflowStub()
    expect(navState.replaceCalls).toEqual([])
  })

  test("loads a saved avatar in settings and drops its preview when removed", async () => {
    const agent = makeAgent()
    const avatar = {
      avatar_key: "saved-avatar",
      avatar_data: "data:image/webp;base64,AAAA",
    }
    agent.interaction_config.appearance = { avatar_key: avatar.avatar_key }
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/${agent.id}/avatar`,
          respond: () => jsonResponse(avatar),
        },
      ],
    })
    fireEvent.click(await screen.findByRole("button", { name: /外观设置/ }))
    const selector = `img[src="${avatar.avatar_data}"]`
    await waitFor(() => expect(document.querySelector(selector)).toBeTruthy())
    fireEvent.click(screen.getByRole("button", { name: "移除" }))
    expect(document.querySelector(selector)).toBeNull()
    expect(screen.getByText("上传头像")).toBeTruthy()
  })

  test("a missing saved avatar leaves the appearance editable", async () => {
    const agent = makeAgent()
    agent.interaction_config.appearance = { avatar_key: "missing-avatar" }
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/${agent.id}/avatar`,
          respond: () => jsonResponse({ detail: "Not found" }, 404),
        },
      ],
    })
    await waitFor(() => expect(notifyCalls.at(-1)?.kind).toBe("error"))
    fireEvent.click(screen.getByRole("button", { name: /外观设置/ }))
    expect(screen.getByText("更换头像").hasAttribute("disabled")).toBe(false)
  })

  test("keeps the uploaded avatar preview after saving the same key", async () => {
    const agent = makeAgent()
    const path = `/api/v1/workspaces/${WS}/agents/${agent.id}`
    const avatar = {
      avatar_key: "image-id",
      avatar_data: "data:image/webp;base64,AAAA",
    }
    let reads = 0
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "POST",
          pathname: `${path}/avatar`,
          respond: () => jsonResponse(avatar),
        },
        {
          method: "GET",
          pathname: `${path}/avatar`,
          respond: () => {
            reads++
            return jsonResponse(avatar)
          },
        },
        {
          method: "PATCH",
          pathname: path,
          respond: (init) =>
            jsonResponse({ ...agent, ...JSON.parse(String(init?.body)) }),
        },
      ],
    })
    fireEvent.click(await screen.findByRole("button", { name: /外观设置/ }))
    fireEvent.change(screen.getByLabelText("应用头像"), {
      target: {
        files: [new File(["avatar"], "image.png", { type: "image/png" })],
      },
    })
    await screen.findByText("更换头像")
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        'button[form="agent-settings-form"]'
      )!
    )
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "Agent 已更新")).toBe(
        true
      )
    )
    expect(reads).toBe(0)
    expect(
      document.querySelector(`img[src="${avatar.avatar_data}"]`)
    ).toBeTruthy()
  })

  test("edits and saves the agent via PATCH", async () => {
    const agent = makeAgent()
    let patchBody = ""
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body ?? "")
            return jsonResponse({
              ...agent,
              name: "Renamed Assistant",
              description: "Updated description",
            })
          },
        },
      ],
    })
    const settingsNavButton = screen
      .getAllByRole("button", { name: "设置" })
      .find((button) => Boolean(button.closest("nav")))
    expect(settingsNavButton).toBeTruthy()
    fireEvent.click(settingsNavButton!)
    await waitFor(() =>
      expect(screen.getByLabelText("向 Agent 提问")).toBeTruthy()
    )
    const nameInput = screen.getByLabelText("Agent 名称") as HTMLInputElement
    expect(screen.queryByText("参考文件与交付模板")).toBeNull()
    fireEvent.change(nameInput, { target: { value: "Renamed Assistant" } })
    await waitFor(() => expect(screen.getByText("未保存")).toBeTruthy())

    fireEvent.click(
      document.querySelector(
        'button[form="agent-settings-form"]'
      ) as HTMLButtonElement
    )
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "Agent 已更新")).toBe(
        true
      )
    )
    const payload = JSON.parse(patchBody)
    expect(payload.name).toBe("Renamed Assistant")
    expect(payload.app_type).toBe("agent")
    expect(payload).not.toHaveProperty("reference_uploads")
    expect(payload.interaction_config).not.toHaveProperty("reference_files")
  })

  test("pins the first active image model when the Agent selects none", async () => {
    const agent = makeAgent()
    let patchBody = ""
    await renderDetail({
      agent,
      models: [
        model("model-1", "DeepSeek Chat", "deepseek-chat"),
        model("model-image-1", "Seedream", "seedream-3", "active", "IMAGE"),
        model("model-image-2", "Flux", "flux-pro", "active", "IMAGE"),
      ],
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body ?? "")
            return jsonResponse({
              ...agent,
              name: "Renamed Assistant",
              image_model_id: "model-image-1",
            })
          },
        },
      ],
    })
    const settingsNavButton = screen
      .getAllByRole("button", { name: "设置" })
      .find((button) => Boolean(button.closest("nav")))
    fireEvent.click(settingsNavButton!)
    await waitFor(() =>
      expect(screen.getByLabelText("向 Agent 提问")).toBeTruthy()
    )

    const imageTrigger = screen.getByLabelText(
      "选择生图模型"
    ) as HTMLButtonElement
    expect(imageTrigger.textContent).toContain("Seedream")

    const nameInput = screen.getByLabelText("Agent 名称") as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: "Renamed Assistant" } })
    await waitFor(() => expect(screen.getByText("未保存")).toBeTruthy())
    fireEvent.click(
      document.querySelector(
        'button[form="agent-settings-form"]'
      ) as HTMLButtonElement
    )
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "Agent 已更新")).toBe(
        true
      )
    )
    expect(JSON.parse(patchBody).image_model_id).toBe("model-image-1")
  })

  test("omits legacy skill creator bindings from Agent settings", async () => {
    const creator = builtinTool("skill_creator")
    const pdf = builtinTool("pdf_skill")
    await renderDetail({
      agent: makeAgent({
        tools: [
          { tool_id: creator.id, version_id: "old" },
          { tool_id: pdf.id, version_id: pdf.current_version_id! },
        ],
      }),
      initialView: "settings",
      tools: [creator, pdf],
    })
    fireEvent.click((await screen.findByText("工具")).closest("button")!)
    await screen.findByText("生成 PDF")
    expect(screen.getByText("1 个工具")).toBeTruthy()
    expect(screen.queryByText("技能创建")).toBeNull()
  })

  test("edits caller mailbox operations without requiring an installed account", async () => {
    const agent = makeAgent({
      tools: [],
      integrations: [{ provider: "mailbox", operations: ["read_email"] }],
    })
    let patchBody = ""
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/integrations/catalog`,
          exact: true,
          respond: () => jsonResponse([{
            provider: "mailbox",
            operations: [
              { name: "read_email", description: "", write: false },
              { name: "send_email", description: "", write: true },
              { name: "move_email", description: "", write: true },
            ],
          }]),
        },
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/${agent.id}`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body)
            return jsonResponse({ ...agent, ...JSON.parse(patchBody) })
          },
        },
      ],
    })
    fireEvent.click((await screen.findByText("工具")).closest("button")!)
    expect(screen.getByText("1 个工具")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("工具"))
    const dialog = within(screen.getByRole("dialog"))
    fireEvent.click(await dialog.findByRole("button", { name: "集成" }))
    const provider = dialog.getByRole("checkbox", { name: "邮箱" }) as HTMLInputElement
    expect(provider.indeterminate).toBe(true)
    fireEvent.click(dialog.getByRole("button", { name: /邮箱/ }))
    expect(dialog.getByRole("checkbox", { name: "阅读邮件", checked: true })).toBeTruthy()
    fireEvent.click(dialog.getByRole("checkbox", { name: "发送邮件" }))
    expect(dialog.getByText("已选择 1 个工具")).toBeTruthy()
    fireEvent.click(dialog.getByRole("button", { name: "完成" }))
    expect(screen.getByText("未保存")).toBeTruthy()
    fireEvent.submit(document.getElementById("agent-settings-form")!)
    await waitFor(() => expect(patchBody).not.toBe(""))
    expect(JSON.parse(patchBody).tools).toEqual([])
    expect(JSON.parse(patchBody).integrations).toEqual([
      { provider: "mailbox", operations: ["read_email", "send_email"] },
    ])
  })

  test("keeps a default document skill deselected when saving settings", async () => {
    const pdf = builtinTool("pdf_skill")
    const agent = makeAgent({
      tools: [{ tool_id: pdf.id, version_id: pdf.current_version_id! }],
    })
    let patchBody = ""
    await renderDetail({
      agent,
      initialView: "settings",
      tools: [pdf, builtinTool("documents_skill")],
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/${agent.id}`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body)
            return jsonResponse({ ...agent, ...JSON.parse(patchBody) })
          },
        },
      ],
    })
    fireEvent.click(await screen.findByLabelText("工具"))
    const checkbox = await screen.findByRole("checkbox", { name: "生成 PDF" })
    expect((checkbox as HTMLInputElement).checked).toBe(true)
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole("button", { name: "完成" }))
    fireEvent.submit(document.getElementById("agent-settings-form")!)
    await waitFor(() => expect(patchBody).not.toBe(""))
    expect(JSON.parse(patchBody).tools).toEqual([])
  })

  test("saves the separate image-generation switch as an Agent Tool binding", async () => {
    const agent = makeAgent()
    const regularTool = makeTool()
    const imageTool = makeTool({
      id: "tool-image",
      kind: "builtin",
      function_name: "generate_image",
      display_name: "Generate image",
      current_version_id: "image-v1",
      version_id: "image-v1",
      source: {
        id: "source-builtin",
        name: "Builtin",
        kind: "builtin",
        transport: null,
      },
    })
    let toolDetails = 0
    let patchBody = ""
    await renderDetail({
      agent,
      tools: [regularTool, imageTool],
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/tools/tool-1`,
          exact: true,
          respond: () => {
            toolDetails++
            return jsonResponse(regularTool)
          },
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/tools/tool-image`,
          exact: true,
          respond: () => {
            toolDetails++
            return jsonResponse(imageTool)
          },
        },
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body ?? "")
            return jsonResponse({ ...agent, ...JSON.parse(patchBody) })
          },
        },
      ],
    })
    fireEvent.click(
      screen
        .getAllByRole("button", { name: "设置" })
        .find((button) => Boolean(button.closest("nav")))!
    )
    const imageSwitch = (await screen.findByRole("switch", {
      name: "图片生成",
    })) as HTMLInputElement
    await waitFor(() => expect(imageSwitch.disabled).toBe(false))
    expect(toolDetails).toBe(0)
    expect(imageSwitch.checked).toBe(false)
    fireEvent.click(imageSwitch)
    await waitFor(() => expect(screen.getByText("未保存")).toBeTruthy())
    fireEvent.click(
      document.querySelector(
        'button[form="agent-settings-form"]'
      ) as HTMLButtonElement
    )
    await waitFor(() => expect(patchBody).not.toBe(""))
    expect(JSON.parse(patchBody).tools).toEqual([
      { tool_id: "tool-1", version_id: "version-1" },
      { tool_id: "tool-image", version_id: "image-v1" },
    ])
    expect(imageSwitch.checked).toBe(true)
  })

  test("migrates legacy MCP bindings only through canonical Tool refs", async () => {
    const agent = makeAgent({
      tools: undefined,
      mcp_tools: [{ server_id: "server-1", tool_name: "search" }],
    })
    let patchBody = ""
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body ?? "")
            return jsonResponse({ ...agent, name: "Legacy renamed" })
          },
        },
      ],
    })
    const settings = screen
      .getAllByRole("button", { name: "设置" })
      .find((button) => Boolean(button.closest("nav")))
    fireEvent.click(settings!)
    await screen.findByLabelText("Agent 名称")
    fireEvent.click(screen.getByText("工具"))
    expect(
      screen.getByText(
        "此 Agent 仍绑定旧版 MCP 工具；旧绑定不会继续写入，请重新选择需要保留的工具。"
      )
    ).toBeTruthy()
    fireEvent.change(screen.getByLabelText("Agent 名称"), {
      target: { value: "Legacy renamed" },
    })
    fireEvent.click(
      document.querySelector(
        'button[form="agent-settings-form"]'
      ) as HTMLButtonElement
    )
    await waitFor(() => expect(patchBody).not.toBe(""))
    const payload = JSON.parse(patchBody)
    expect(payload.tools).toEqual([])
    expect(payload.mcp_tools).toBeUndefined()
  })

  test("publishes an unpublished agent", async () => {
    const agent = makeAgent({ published: false })
    let patchBody = ""
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body ?? "")
            return jsonResponse({ ...agent, published: true })
          },
        },
      ],
    })
    fireEvent.click(screen.getByText("发布"))
    expect(screen.getByRole("radio", { name: "私有", checked: true })).toBeTruthy()
    fireEvent.click(screen.getByRole("radio", { name: "工作空间" }))
    fireEvent.click(screen.getByText("确认发布"))
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "Agent 已发布")).toBe(
        true
      )
    )
    expect(JSON.parse(patchBody)).toEqual({
      published: true,
      publication_scope: "workspace",
    })
  })

  test("republishes an agent with unpublished changes", async () => {
    const agent = makeAgent({ published: true, has_unpublished_changes: true })
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) =>
            jsonResponse({
              ...agent,
              ...JSON.parse(String(init?.body ?? "{}")),
            }),
        },
      ],
    })
    fireEvent.click(screen.getByText("重新发布"))
    const dialog = within(screen.getByRole("dialog"))
    expect(dialog.getByRole("radio", { name: "工作空间", checked: true })).toBeTruthy()
    fireEvent.click(dialog.getByRole("button", { name: "重新发布" }))
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "Agent 已发布")).toBe(
        true
      )
    )
  })

  test("unpublishes a published agent", async () => {
    const agent = makeAgent({ published: true, has_unpublished_changes: false })
    let patchBody = ""
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body ?? "")
            return jsonResponse({ ...agent, published: false })
          },
        },
      ],
    })
    fireEvent.click(screen.getByText("发布设置"))
    fireEvent.click(screen.getByText("取消发布"))
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "Agent 已取消发布")
      ).toBe(true)
    )
    expect(JSON.parse(patchBody)).toEqual({ published: false })
  })

  test("members can privately publish and unpublish their own Agent", async () => {
    session.me = memberMe
    const agent = makeAgent()
    const patches: unknown[] = []
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            const body = JSON.parse(String(init?.body))
            patches.push(body)
            return jsonResponse({ ...agent, ...body })
          },
        },
      ],
    })
    fireEvent.click(screen.getByText("发布"))
    const workspace = screen.getByRole("radio", { name: "工作空间" })
    expect(workspace.hasAttribute("disabled")).toBe(true)
    expect(screen.getByText("仅工作空间管理员可发布到工作空间。")).toBeTruthy()
    fireEvent.click(screen.getByText("确认发布"))
    const settings = await screen.findByRole("button", { name: "发布设置" })
    expect(patches).toEqual([{ published: true, publication_scope: "private" }])
    expect(screen.getByRole("link", { name: "打开链接" }).getAttribute("href")).toBe("/chat/agent-1")
    expect(screen.queryByText("复制链接")).toBeNull()
    expect(screen.queryByText("API 访问")).toBeNull()
    expect(screen.queryByText("嵌入网站")).toBeNull()
    fireEvent.click(settings)
    fireEvent.click(screen.getByText("取消发布"))
    await screen.findByRole("button", { name: "发布" })
    expect(patches.at(-1)).toEqual({ published: false })
  })

  test("a creator can narrow a workspace release without draft edits", async () => {
    session.me = memberMe
    const agent = makeAgent({ published: true })
    let patchBody = ""
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) => {
            patchBody = String(init?.body)
            return jsonResponse({ ...agent, ...JSON.parse(patchBody) })
          },
        },
      ],
    })
    fireEvent.click(screen.getByText("发布设置"))
    expect(screen.queryByText("取消发布")).toBeNull()
    expect(screen.getByText(/改为私有后/)).toBeTruthy()
    fireEvent.click(screen.getByText("重新发布"))
    await screen.findByText("仅创建者本人登录后可使用此 Agent。")
    expect(JSON.parse(patchBody)).toEqual({ published: true, publication_scope: "private" })
  })

  test("redirects non-workflow apps in canvas mode", async () => {
    const agent = makeAgent()
    routes = baseRoutes([agent])
    navState.params.id = "agent-1"
    renderPage(<AgentsPage workflowCanvasMode />)
    await waitFor(() =>
      expect(navState.replaceCalls).toContain("/app/apps/agent-1")
    )
    expect(screen.queryByText("Research Assistant")).toBeNull()
  })

  test("canonicalizes legacy application view links", async () => {
    await renderDetail({ initialView: "logs", hasLegacyView: true })

    await waitFor(() =>
      expect(navState.replaceCalls).toContain("/app/apps/agent-1/logs")
    )
  })

  test("renders the workflow detail branch", async () => {
    const workflow = makeWorkflow()
    routes = baseRoutes([workflow])
    navState.params.id = "agent-2"
    renderPage(<AgentsPage />)
    await expectWorkflowStub()
    expect(screen.queryByText("应用")).toBeNull()
  })

  test("saves workflow changes and deletes from the workflow workspace", async () => {
    const workflow = makeWorkflow()
    let patchBody = ""
    let deleteCount = 0
    routes = [
      ...baseRoutes([workflow]),
      {
        method: "PATCH",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-2`,
        exact: true,
        respond: (init) => {
          patchBody = String(init?.body ?? "")
          return jsonResponse({ ...workflow, description: "Updated" })
        },
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-2`,
        exact: true,
        respond: () => {
          deleteCount += 1
          return new Response(null, { status: 204 })
        },
      },
    ]
    navState.params.id = "agent-2"
    await act(async () => {
      renderPage(<AgentsPage />)
    })
    await expectWorkflowStub()

    fireEvent.click(screen.getByText("stub-save").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "工作流已更新")).toBe(
        true
      )
    )
    const payload = JSON.parse(patchBody)
    expect(payload.app_type).toBe("workflow")
    expect(payload.tools).toEqual([])
    expect(payload.mcp_tools).toBeUndefined()

    fireEvent.click(screen.getByText("stub-delete").closest("button")!)
    const dialog = screen.getByRole("dialog")
    expect(within(dialog).getByText("删除工作流")).toBeTruthy()
    fireEvent.click(within(dialog).getByText("删除").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "工作流已删除")).toBe(
        true
      )
    )
    expect(deleteCount).toBe(1)
  })

  test("redirects workflow settings views to the canvas when not in canvas mode", async () => {
    const workflow = makeWorkflow()
    routes = baseRoutes([workflow])
    navState.params.id = "agent-2"
    renderPage(<AgentsPage initialView="settings" />)
    await waitFor(() =>
      expect(navState.replaceCalls).toContain("/workflow/agent-2")
    )
    expect(screen.queryByTestId("workflow-stub")).toBeNull()
  })

  test("deletes the agent from the detail action", async () => {
    const agent = makeAgent()
    let deleteCount = 0
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "DELETE",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: () => {
            deleteCount += 1
            return new Response(null, { status: 204 })
          },
        },
      ],
    })
    fireEvent.click(screen.getByLabelText("删除 Agent"))

    expect(screen.getByText("删除 Agent")).toBeTruthy()
    fireEvent.click(screen.getByText("删除").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "Agent 已删除")).toBe(
        true
      )
    )
    expect(deleteCount).toBe(1)
    await waitFor(() => expect(navState.pushCalls).toContain("/app/apps"))
  })

  test("reports an error when publishing fails", async () => {
    const agent = makeAgent({ published: false })
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: () => jsonResponse({ detail: "boom" }, 500),
        },
      ],
    })
    fireEvent.click(screen.getByText("发布"))
    fireEvent.click(screen.getByText("确认发布"))
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
    expect(screen.getByRole("dialog")).toBeTruthy()
  })

  test("confirms discarding dirty changes before leaving", async () => {
    const agent = makeAgent()
    await renderDetail({
      agent,
      extraRoutes: [
        {
          method: "PATCH",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
          exact: true,
          respond: (init) =>
            jsonResponse({
              ...agent,
              ...JSON.parse(String(init?.body ?? "{}")),
            }),
        },
      ],
    })
    const settingsNavButton = screen
      .getAllByRole("button", { name: "设置" })
      .find((button) => Boolean(button.closest("nav")))
    fireEvent.click(settingsNavButton!)
    await waitFor(() =>
      expect(screen.getByLabelText("向 Agent 提问")).toBeTruthy()
    )
    const nameInput = screen.getByLabelText("Agent 名称") as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: "Renamed" } })
    await waitFor(() => expect(screen.getByText("未保存")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("返回 Agent 列表"))
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "确认操作" })).getByRole(
        "button",
        { name: "放弃更改" }
      )
    )
    await waitFor(() => expect(navState.pushCalls).toContain("/app/apps"))
    await waitFor(() => expect(nameInput.value).toBe(agent.name))
    expect(screen.queryByText("未保存")).toBeNull()
  })

  test("stays on the page when discarding changes is declined", async () => {
    const agent = makeAgent()
    await renderDetail({ agent })
    const settingsNavButton = screen
      .getAllByRole("button", { name: "设置" })
      .find((button) => Boolean(button.closest("nav")))
    fireEvent.click(settingsNavButton!)
    await waitFor(() =>
      expect(screen.getByLabelText("向 Agent 提问")).toBeTruthy()
    )
    const nameInput = screen.getByLabelText("Agent 名称") as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: "Renamed" } })
    await waitFor(() => expect(screen.getByText("未保存")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("返回 Agent 列表"))
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "确认操作" })).getByRole(
        "button",
        { name: "取消" }
      )
    )
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "确认操作" })).toBeNull()
    )
    expect(navState.pushCalls).not.toContain("/app/apps")
  })

  test("backs to the workflow overview in canvas mode", async () => {
    const workflow = makeWorkflow()
    routes = baseRoutes([workflow])
    navState.params.id = "agent-2"
    renderPage(<AgentsPage workflowCanvasMode />)
    await expectWorkflowStub()
    fireEvent.click(screen.getByText("stub-back").closest("button")!)
    expect(navState.replaceCalls).toContain("/app/apps/agent-2")
  })

  test("routes workflow settings changes to the canvas", async () => {
    const workflow = makeWorkflow()
    routes = baseRoutes([workflow])
    navState.params.id = "agent-2"
    renderPage(<AgentsPage />)
    await expectWorkflowStub()
    fireEvent.click(screen.getByText("stub-view-settings").closest("button")!)
    await waitFor(() =>
      expect(navState.pushCalls).toContain("/workflow/agent-2")
    )
  })
})

describe("AgentsPage card menu: permissions and delete", () => {
  test("opens the permissions dialog and grants a permission", async () => {
    const agent = makeAgent()
    let putBody = ""
    routes = [
      ...baseRoutes([agent]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/members`,
        exact: false,
        respond: () =>
          jsonResponse([
            {
              user: {
                id: "u-2",
                username: "alice",
                name: "Alice",
                email: "a@x.co",
                is_global_admin: false,
                must_change_password: false,
                is_active: true,
                created_at: "",
                workspaces: [],
                teams: [],
              },
              role: "member",
            },
          ]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "PUT",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions/u-2`,
        exact: true,
        respond: (init) => {
          putBody = String(init?.body ?? "")
          return jsonResponse({
            user: {
              id: "u-2",
              username: "alice",
              name: "Alice",
              email: "a@x.co",
              is_global_admin: false,
              must_change_password: false,
              is_active: true,
              created_at: "",
              workspaces: [],
              teams: [],
            },
            permission: "view",
          })
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /资源授权/ }))

    await waitFor(() => expect(screen.getByText("Alice / alice")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("用户"))
    fireEvent.click(screen.getByText("保存授权").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "授权已保存")).toBe(
        true
      )
    )
    expect(JSON.parse(putBody)).toEqual({ permission: "view" })
  })

  test("revokes an existing permission", async () => {
    const agent = makeAgent()
    let revoked = false
    routes = [
      ...baseRoutes([agent]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/members`,
        exact: false,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions`,
        exact: true,
        respond: () =>
          jsonResponse([
            {
              user: {
                id: "u-3",
                username: "bob",
                name: "Bob",
                email: "b@x.co",
                is_global_admin: false,
                must_change_password: false,
                is_active: true,
                created_at: "",
                workspaces: [],
                teams: [],
              },
              permission: "view",
            },
          ]),
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions/u-3`,
        exact: true,
        respond: () => {
          revoked = true
          return new Response(null, { status: 204 })
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /资源授权/ }))

    await waitFor(() => expect(screen.getByText("Bob")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("撤销授权"))
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "授权已撤销")).toBe(
        true
      )
    )
    expect(revoked).toBe(true)
  })

  test("reports an error and closes the permissions dialog on load failure", async () => {
    const agent = makeAgent()
    routes = [
      ...baseRoutes([agent]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/members`,
        exact: false,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions`,
        exact: true,
        respond: () => jsonResponse([], 500),
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /资源授权/ }))
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
    expect(screen.queryByText("保存授权")).toBeNull()
  })

  test("deletes an agent from the card menu with confirmation", async () => {
    const agent = makeAgent()
    let deleteCount = 0
    let relistCount = 0
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: false,
        respond: () => {
          relistCount += 1
          return jsonResponse(relistCount > 1 ? [] : [agent])
        },
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () =>
          jsonResponse([model("model-1", "DeepSeek Chat", "deepseek-chat")]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
        exact: true,
        respond: () => {
          deleteCount += 1
          return new Response(null, { status: 204 })
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /删除/ }))

    const dialog = screen.getByRole("dialog")
    expect(
      within(dialog).getByText("确定删除 Agent“Research Assistant”吗？")
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByText("删除").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "Agent 已删除")).toBe(
        true
      )
    )
    expect(deleteCount).toBe(1)
    expect(relistCount).toBe(2)
    await waitFor(() => expect(screen.getByText("还没有应用")).toBeTruthy())
  })

  test("cancels the delete dialog without deleting", async () => {
    const agent = makeAgent()
    let deleteCount = 0
    routes = [
      ...baseRoutes([agent]),
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
        exact: true,
        respond: () => {
          deleteCount += 1
          return new Response(null, { status: 204 })
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /删除/ }))
    fireEvent.click(screen.getByText("取消").closest("button")!)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(deleteCount).toBe(0)
  })

  test("closes the delete dialog with Escape without deleting", async () => {
    const agent = makeAgent()
    let deleteCount = 0
    routes = [
      ...baseRoutes([agent]),
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
        exact: true,
        respond: () => {
          deleteCount += 1
          return new Response(null, { status: 204 })
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /删除/ }))
    expect(screen.getByRole("dialog")).toBeTruthy()
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(deleteCount).toBe(0)
  })

  test("reports an error when the delete request fails", async () => {
    const agent = makeAgent()
    routes = [
      ...baseRoutes([agent]),
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /删除/ }))
    fireEvent.click(
      within(screen.getByRole("dialog")).getByText("删除").closest("button")!
    )
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
    // The dialog stays open so the user can retry or cancel.
    expect(screen.getByRole("dialog")).toBeTruthy()
  })

  test("reports an error when relisting agents after a delete fails", async () => {
    const agent = makeAgent()
    let deleteCount = 0
    let relistCount = 0
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents`,
        exact: false,
        respond: () => {
          relistCount += 1
          return jsonResponse(
            relistCount > 1 ? { detail: "boom" } : [agent],
            relistCount > 1 ? 500 : 200
          )
        },
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/models`,
        exact: true,
        respond: () =>
          jsonResponse([model("model-1", "DeepSeek Chat", "deepseek-chat")]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/knowledge-bases`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/mcp-servers`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1`,
        exact: true,
        respond: () => {
          deleteCount += 1
          return new Response(null, { status: 204 })
        },
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /删除/ }))
    fireEvent.click(
      within(screen.getByRole("dialog")).getByText("删除").closest("button")!
    )
    await waitFor(() => expect(deleteCount).toBe(1))
    await waitFor(() =>
      expect(notifyCalls.filter((call) => call.kind === "error").length).toBe(1)
    )
    // The deleted agent is still removed from the local list.
    expect(screen.queryByText("Research Assistant")).toBeNull()
  })

  test("reports an error when granting a permission fails", async () => {
    const agent = makeAgent()
    routes = [
      ...baseRoutes([agent]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/members`,
        exact: false,
        respond: () =>
          jsonResponse([
            {
              user: {
                id: "u-2",
                username: "alice",
                name: "Alice",
                email: "a@x.co",
                is_global_admin: false,
                must_change_password: false,
                is_active: true,
                created_at: "",
                workspaces: [],
                teams: [],
              },
              role: "member",
            },
          ]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions`,
        exact: true,
        respond: () => jsonResponse([]),
      },
      {
        method: "PUT",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions/u-2`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /资源授权/ }))
    await waitFor(() => expect(screen.getByText("Alice / alice")).toBeTruthy())
    const trigger = screen.getByLabelText("用户")
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: /alice/ }))
    fireEvent.click(screen.getByText("保存授权").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("reports an error when revoking a permission fails", async () => {
    const agent = makeAgent()
    routes = [
      ...baseRoutes([agent]),
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/members`,
        exact: false,
        respond: () => jsonResponse([]),
      },
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions`,
        exact: true,
        respond: () =>
          jsonResponse([
            {
              user: {
                id: "u-3",
                username: "bob",
                name: "Bob",
                email: "b@x.co",
                is_global_admin: false,
                must_change_password: false,
                is_active: true,
                created_at: "",
                workspaces: [],
                teams: [],
              },
              permission: "view",
            },
          ]),
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/permissions/u-3`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<AgentsPage />)
    await waitFor(() =>
      expect(screen.getByText("Research Assistant")).toBeTruthy()
    )
    fireEvent.pointerDown(
      within(cardOf("Research Assistant")).getByTitle("更多")
    )
    fireEvent.click(within(cardOf("Research Assistant")).getByTitle("更多"))
    fireEvent.click(await screen.findByRole("menuitem", { name: /资源授权/ }))
    await waitFor(() => expect(screen.getByText("Bob")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("撤销授权"))
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })
})

describe("AgentsPage run flows", () => {
  test("scopes preview retrieval and chat references to one message and shows the accepted snapshot", async () => {
    const submitted: Record<string, unknown>[] = []
    const path = `/api/v1/workspaces/${WS}/agents/agent-1`
    const base = { id: "kb-1", name: "报销制度" }
    const source = { conversation_id: "earlier", title: "差旅政策" }
    await renderDetail({
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `${path}/runs`,
          respond: () => jsonResponse([]),
        },
        {
          method: "GET",
          pathname: `${path}/chat-knowledge-bases`,
          respond: () => jsonResponse([base, { id: "kb-2", name: "旧版政策" }]),
        },
        {
          method: "GET",
          pathname: `${path}/chat-conversations`,
          respond: () => jsonResponse([source]),
        },
        {
          method: "POST",
          pathname: `${path}/runs`,
          respond: (init) => {
            const body = JSON.parse(String(init?.body))
            submitted.push(body)
            return jsonResponse(
              makeRun({
                id: `run-${submitted.length}`,
                goal: body.goal,
                result: `Reply ${submitted.length}`,
                knowledge_scope: submitted.length === 1 ? [base] : null,
                conversation_references: submitted.length === 1 ? [source] : [],
                used_skills: ["documents_skill", "周报", "周报"],
              }),
              201
            )
          },
        },
      ],
    })
    async function open(label: string) {
      fireEvent.keyDown(screen.getByLabelText("添加附件"), { key: "ArrowDown" })
      fireEvent.click(await screen.findByRole("menuitem", { name: label }))
      return within(await screen.findByRole("dialog", { name: label }))
    }
    const input = await screen.findByLabelText("向 Agent 提问")
    fireEvent.change(input, { target: { value: "Summarize" } })
    const kb = await open("本轮知识库")
    fireEvent.click(kb.getByLabelText("指定知识库"))
    expect(kb.getByText("确认").hasAttribute("disabled")).toBe(true)
    fireEvent.click(await kb.findByLabelText(base.name))
    fireEvent.click(kb.getByText("确认"))
    const history = await open("引用对话")
    fireEvent.click(await history.findByLabelText(source.title))
    fireEvent.click(history.getByText("确认"))
    fireEvent.click(screen.getByLabelText("发送问题"))
    await screen.findByText("Reply 1")
    expect(submitted[0].knowledge_base_ids).toEqual([base.id])
    expect(submitted[0].conversation_references).toEqual([
      source.conversation_id,
    ])
    expect(screen.getByText("知识库 · 报销制度")).toBeTruthy()
    expect(screen.getByText("引用 · 差旅政策")).toBeTruthy()
    expect(screen.getByText("使用的技能 · 生成 Word · 周报")).toBeTruthy()
    expect(screen.queryByLabelText("移除 引用 · 差旅政策")).toBeNull()
    fireEvent.change(input, { target: { value: "Next" } })
    fireEvent.click(screen.getByLabelText("发送问题"))
    await screen.findByText("Reply 2")
    expect(submitted[1]).not.toHaveProperty("knowledge_base_ids")
    expect(submitted[1]).not.toHaveProperty("conversation_references")
  })

  test("hides retired skipped grounding events on historical runs", async () => {
    const run = makeRun({
      grounding_status: "skipped",
      grounding_meta: { reason: "no_evidence" },
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "succeeded",
          summary: "agent.grounding_skipped",
          call_id: "grounding-check",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: { reason: "no_evidence" },
          duration_ms: 0,
        },
      ],
    })
    await renderDetail({
      agent: makeAgent(),
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([run]),
        },
      ],
    })

    await waitFor(() => expect(screen.getByText(run.result)).toBeTruthy())
    expect(screen.queryByText("本次回答未使用知识依据")).toBeNull()
    expect(screen.queryByText("agent.grounding_skipped")).toBeNull()
    expect(screen.queryByText("暂时无法完成依据核验")).toBeNull()
  })

  test("hides retired inline grounding events without hiding the answer", async () => {
    const run = makeRun({
      grounding_status: "grounded",
      grounding_meta: { mode: "inline", evidence_ids: ["chunk-1"] },
      events: [
        {
          type: "thought",
          turn: 2,
          tool_name: "",
          status: "succeeded",
          summary: "agent.grounding_inline",
          call_id: "inline-grounding",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: { mode: "inline", evidence_ids: ["chunk-1"] },
          duration_ms: 0,
        },
      ],
    })
    await renderDetail({
      agent: makeAgent(),
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([run]),
        },
      ],
    })

    await waitFor(() => expect(screen.getByText(run.result)).toBeTruthy())
    expect(screen.queryByText("已基于知识依据生成回答")).toBeNull()
    expect(screen.queryByText("agent.grounding_inline")).toBeNull()
    expect(screen.queryByText("正在核验回答依据")).toBeNull()
  })

  test("asks a question and renders the streamed answer", async () => {
    const agent = makeAgent()
    const queuedRun = makeRun({ id: "run-1", status: "queued", result: "" })
    const answerReadyEvent = {
      type: "thought" as const,
      turn: 1,
      tool_name: "",
      status: "succeeded" as const,
      summary: "agent.answer_ready",
      call_id: "",
      tool_label: "",
      tool_kind: "unknown" as const,
      server_name: "",
      input: {},
      output: null,
      duration_ms: 0,
    }
    const finishedRun = makeRun({
      id: "run-1",
      status: "succeeded",
      result: "Hello from the stream",
      events: [answerReadyEvent],
    })
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse(queuedRun, 201),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () =>
            sseResponse([
              {
                type: "process",
                sequence: 1,
                event: {
                  type: "thought",
                  turn: 1,
                  tool_name: "",
                  status: "succeeded",
                  summary: "agent.answer_ready",
                  call_id: "",
                  tool_label: "",
                  tool_kind: "unknown",
                  server_name: "",
                  input: {},
                  output: null,
                  duration_ms: 0,
                },
              },
              {
                type: "answer_delta",
                sequence: 2,
                delta: "Hello from the stream",
              },
              { type: "complete", sequence: 3, run: finishedRun },
            ]),
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })

    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, {
      target: { value: "Summarize the latest releases" },
    })
    fireEvent.click(screen.getByLabelText("发送问题"))

    await waitFor(() =>
      expect(screen.getByText("Hello from the stream")).toBeTruthy()
    )
    expect(screen.getByText("Summarize the latest releases")).toBeTruthy()
    expect(screen.getByText("回答已生成")).toBeTruthy()
  })

  test("sends a preview integration once and lets the user remove an operation without losing their draft", async () => {
    const submitted: Record<string, unknown>[] = []
    const runs = `/api/v1/workspaces/${WS}/agents/agent-1/runs`
    await renderDetail({
      initialView: "settings",
      initialConversationId: "conversation-1",
      agent: makeAgent({
        integrations: [{ provider: "mailbox", operations: ["read_email"] }],
      }),
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/integrations`,
          exact: true,
          respond: () =>
            jsonResponse([
              { provider: "mailbox", status: "connected", configured: true },
            ]),
        },
        {
          method: "GET",
          pathname: runs,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: runs,
          exact: true,
          respond: (init) => {
            const body = JSON.parse(String(init?.body))
            submitted.push(body)
            return jsonResponse(
              makeRun({
                id: `run-${submitted.length}`,
                goal: body.goal,
                result: `Reply ${submitted.length}`,
              }),
              201
            )
          },
        },
      ],
    })
    async function chooseMailbox(label: string) {
      const add = screen.getByRole("button", { name: "添加" })
      fireEvent.keyDown(add, { key: "ArrowDown" })
      fireEvent.click(await screen.findByRole("menuitem", { name: "邮箱" }))
      fireEvent.click(await screen.findByRole("button", { name: label }))
    }
    const input = await screen.findByLabelText("向 Agent 提问")
    fireEvent.change(input, { target: { value: "Check my inbox" } })
    await chooseMailbox("本次使用邮箱")
    expect(screen.getByLabelText("移除集成工具")).toBeTruthy()
    expect(submitted).toHaveLength(0)
    fireEvent.click(screen.getByLabelText("发送问题"))
    await screen.findByText("Reply 1")
    expect(submitted[0].goal).toBe("Check my inbox")
    expect(submitted[0].integration).toEqual({ provider: "mailbox" })
    expect(screen.queryByLabelText("移除集成工具")).toBeNull()

    fireEvent.change(screen.getByLabelText("向 Agent 提问"), {
      target: { value: "Read my email" },
    })
    await chooseMailbox("阅读邮件")
    expect(screen.getByText("邮箱 · 阅读邮件")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("发送问题"))
    await screen.findByText("Reply 2")
    expect(submitted[1].integration).toEqual({
      provider: "mailbox",
      operation: "read_email",
    })
    expect(screen.queryByLabelText("移除集成工具")).toBeNull()

    fireEvent.change(screen.getByLabelText("向 Agent 提问"), {
      target: { value: "Hello" },
    })
    await chooseMailbox("阅读邮件")
    fireEvent.click(screen.getByLabelText("移除集成工具"))
    expect(screen.queryByText("邮箱 · 阅读邮件")).toBeNull()
    expect(screen.getByDisplayValue("Hello")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("发送问题"))
    await screen.findByText("Reply 3")
    expect(submitted).toHaveLength(3)
    expect(submitted[2].goal).toBe("Hello")
    expect(submitted[2]).not.toHaveProperty("integration")
  })

  test("sends a recommended question in the existing conversation and keeps the unsent draft", async () => {
    const submitted: Record<string, unknown>[] = []
    const previous = makeRun({ suggested_questions: ["Who qualifies?"] })
    const completed = makeRun({ id: "run-2", goal: "Who qualifies?", result: "Eligibility details", suggested_questions: ["Which documents do I need?"] })
    await renderDetail({
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([previous]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: (init) => {
            submitted.push(JSON.parse(String(init?.body)))
            return jsonResponse({ ...completed, status: "queued", result: "" }, 201)
          },
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-2/stream`,
          respond: () =>
            sseResponse([{ type: "complete", sequence: 1, run: completed }]),
        },
      ],
    })
    const suggestion = await screen.findByRole("button", { name: "Who qualifies?" })
    const composer = screen.getByLabelText("向 Agent 提问") as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: "My unfinished draft" } })
    fireEvent.click(suggestion)
    expect(await screen.findByText("Eligibility details")).toBeTruthy()
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toMatchObject({ goal: "Who qualifies?", conversation_id: "conversation-1" })
    expect(composer.value).toBe("My unfinished draft")
    expect(screen.queryByRole("button", { name: "Who qualifies?" })).toBeNull()
    expect(screen.getByRole("button", { name: "Which documents do I need?" })).toBeTruthy()
  })

  test("answers a restored question in the composer without creating a follow-up", async () => {
    const question = {
      id: "q1",
      question: "面向谁？",
      options: ["同事"],
      answer: null,
    }
    const answers: unknown[] = []
    const run = makeRun({
      status: "awaiting_input",
      result: "",
      questions: [question],
    })
    const path = `/api/v1/workspaces/${WS}/agents/agent-1/runs`
    await renderDetail({
      agent: makeAgent(),
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: path,
          exact: true,
          respond: () => jsonResponse([run]),
        },
        {
          method: "GET",
          pathname: `${path}/${run.id}/stream`,
          respond: () => new Promise<Response>(() => undefined),
        },
        {
          method: "POST",
          pathname: `${path}/${run.id}/answers`,
          exact: true,
          respond: (init) => {
            const body = JSON.parse(String(init?.body))
            answers.push(body)
            return jsonResponse({ ...question, answer: body.answer })
          },
        },
      ],
    })
    const composer = (await screen.findByLabelText(
      "输入你的回答"
    )) as HTMLTextAreaElement
    expect(screen.getByText("面向谁？")).toBeTruthy()
    fireEvent.click(screen.getByRole("checkbox", { name: "1、同事" }))
    expect(answers).toEqual([])
    fireEvent.change(composer, { target: { value: " 合作伙伴 " } })
    expect(screen.getByLabelText("提交回答")).toBeTruthy()
    fireEvent.keyDown(composer, { key: "Enter" })
    const answered = await screen.findByRole("button", {
      name: "已回答 · 合作伙伴",
    })
    expect(answered.closest("details")).toBeTruthy()
    expect(screen.queryByText(question.question)).toBeNull()
    fireEvent.click(answered)
    expect(screen.getByText(question.question)).toBeTruthy()
    expect(screen.getByText("合作伙伴")).toBeTruthy()
    expect(answers).toEqual([{ question_id: "q1", answer: "合作伙伴" }])
    expect(composer.value).toBe("")
    expect(screen.queryByRole("checkbox", { name: "1、同事" })).toBeNull()
  })

  test("resumes the same Run after explicit integration consent without submitting the draft", async () => {
    const question = {
      id: "q-connect",
      turn: 2,
      integration: "feishu" as const,
      question: "feishu",
      options: ["connect", "cancel"],
      answer: null,
    }
    const answers: unknown[] = []
    const run = makeRun({
      status: "awaiting_input",
      result: "",
      questions: [question],
    })
    const path = `/api/v1/workspaces/${WS}/agents/agent-1/runs`
    await renderDetail({
      initialView: "settings",
      initialConversationId: run.conversation_id,
      extraRoutes: [
        {
          method: "GET",
          pathname: path,
          exact: true,
          respond: () => jsonResponse([run]),
        },
        {
          method: "GET",
          pathname: `${path}/${run.id}/stream`,
          respond: () => new Promise<Response>(() => undefined),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/integrations`,
          exact: true,
          respond: () =>
            jsonResponse([
              { provider: "feishu", configured: true, status: "connected" },
            ]),
        },
        {
          method: "POST",
          pathname: `${path}/${run.id}/answers`,
          exact: true,
          respond: (init) => {
            const body = JSON.parse(String(init?.body))
            answers.push(body)
            return jsonResponse({ ...question, answer: body.answer })
          },
        },
      ],
    })
    const composer = (await screen.findByLabelText(
      "请在上方确认是否使用集成"
    )) as HTMLTextAreaElement
    expect(composer.disabled).toBe(true)
    fireEvent.change(composer, { target: { value: "connect" } })
    fireEvent.submit(composer.form!)
    expect(answers).toEqual([])
    expect(screen.getByText("允许本次任务使用飞书吗？")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "允许并继续" }))
    await screen.findByRole("button", { name: "已允许使用飞书" })
    expect(answers).toEqual([{ question_id: question.id, answer: "connect" }])
    expect(composer.disabled).toBe(false)
    expect(composer.value).toBe("connect")
    expect(screen.queryByText("允许本次任务使用飞书吗？")).toBeNull()
  })

  test("queues follow-ups with Enter on the live run without submitting another run", async () => {
    const queuedRun = makeRun({ id: "run-1", status: "queued", result: "" })
    const inputs: Array<{ input_id: string; mode: string; content: string }> =
      []
    let submitted = 0
    await renderDetail({
      agent: makeAgent(),
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => {
            submitted += 1
            return jsonResponse(queuedRun, 201)
          },
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () => new Promise<Response>(() => undefined),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/inputs`,
          exact: true,
          respond: (init) => {
            const input = JSON.parse(String(init?.body))
            inputs.push(input)
            return jsonResponse(
              {
                ...input,
                sequence: inputs.length,
                run_id: "run-1",
                status: "queued",
              },
              202
            )
          },
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "Start the task" } })
    fireEvent.click(screen.getByLabelText("发送问题"))
    await waitFor(() => expect(screen.getByLabelText("停止生成")).toBeTruthy())
    expect(screen.queryByLabelText("追加后续任务") === null).toBe(true)
    fireEvent.change(textarea, { target: { value: "Use Chinese" } })
    expect(screen.queryByLabelText("停止生成") === null).toBe(true)
    fireEvent.keyDown(textarea, { key: "Enter" })
    await waitFor(() => expect(inputs).toHaveLength(1))
    await waitFor(() => expect(textarea.value).toBe(""))
    expect(screen.getByLabelText("停止生成")).toBeTruthy()
    expect(screen.queryByLabelText("追加后续任务") === null).toBe(true)
    expect(screen.getByText("Use Chinese")).toBeTruthy()
    fireEvent.change(textarea, { target: { value: "Then summarize" } })
    expect(screen.queryByLabelText("停止生成") === null).toBe(true)
    fireEvent.click(screen.getByLabelText("追加后续任务"))
    await waitFor(() => expect(inputs).toHaveLength(2))
    await waitFor(() => expect(textarea.value).toBe(""))
    expect(screen.getByLabelText("停止生成")).toBeTruthy()
    expect(inputs.map((input) => input.mode)).toEqual([
      "follow_up",
      "follow_up",
    ])
    expect(inputs[0].input_id).not.toBe(inputs[1].input_id)
    expect(screen.getByText("Then summarize")).toBeTruthy()
    expect(submitted).toBe(1)
  })

  test("keeps each execution process with the question that produced it", async () => {
    const run = makeRun({
      id: "run-1",
      goal: "First question",
      result: "Second answer",
      session_inputs: [
        {
          input_id: "input-1",
          mode: "follow_up",
          content: "Second question",
          sequence: 1,
          run_id: "run-1",
          status: "applied",
          previous_answer: "First answer",
        },
      ],
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "succeeded",
          summary: "agent.analyzing",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "Reasoning for the first question",
        },
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "succeeded",
          summary: "agent.answer_ready",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "Reasoning for the first question",
        },
        {
          type: "thought",
          turn: 2,
          tool_name: "",
          status: "succeeded",
          summary: "agent.analyzing",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "Reasoning for the second question",
        },
        {
          type: "thought",
          turn: 2,
          tool_name: "",
          status: "succeeded",
          summary: "agent.answer_ready",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "Reasoning for the second question",
        },
      ],
    })
    await renderDetail({
      agent: makeAgent(),
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([run]),
        },
      ],
    })

    const exchange = (await screen.findByText("First question")).closest("article")!
    const processes = within(exchange)
      .getAllByText("执行过程")
      .map((heading) => heading.closest("details")!)
    expect(processes).toHaveLength(2)
    for (const process of processes) {
      expect(process.open).toBe(false)
      fireEvent.click(process.querySelector("summary")!)
      fireEvent.click(
        within(process).getByRole("button", { name: "回答已生成" })
      )
    }
    expect(
      within(processes[0]).getByText("Reasoning for the first question")
    ).toBeTruthy()
    expect(
      within(processes[0]).queryByText("Reasoning for the second question")
    ).toBeNull()
    expect(
      within(processes[1]).getByText("Reasoning for the second question")
    ).toBeTruthy()
    expect(
      within(processes[1]).queryByText("Reasoning for the first question")
    ).toBeNull()
  })

  test("stopping generation cancels the run on the backend", async () => {
    const agent = makeAgent()
    const queuedRun = makeRun({ id: "run-1", status: "queued", result: "" })
    const cancelledRun = makeRun({
      id: "run-1",
      status: "cancelled",
      result: "",
      last_error: "Cancelled by user.",
    })
    let cancelCalled = false
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse(queuedRun, 201),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          // The stream stays open; stopping must cancel regardless.
          respond: () => new Promise<Response>(() => undefined),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/cancel`,
          exact: true,
          respond: () => {
            cancelCalled = true
            return jsonResponse(cancelledRun)
          },
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    fireEvent.change(
      screen.getByLabelText("向 Agent 提问") as HTMLTextAreaElement,
      { target: { value: "Stop me please" } }
    )
    fireEvent.click(screen.getByLabelText("发送问题"))
    await waitFor(() => expect(screen.getByLabelText("停止生成")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("停止生成"))

    await waitFor(() => expect(cancelCalled).toBe(true))
    await waitFor(() => expect(screen.getByText("运行已取消")).toBeTruthy())
  })

  test("reports a run cancellation the backend refused", async () => {
    const agent = makeAgent()
    const queuedRun = makeRun({ id: "run-1", status: "queued", result: "" })
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse(queuedRun, 201),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () => new Promise<Response>(() => undefined),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/cancel`,
          exact: true,
          respond: () => jsonResponse({ detail: "取消失败" }, 500),
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    fireEvent.change(
      screen.getByLabelText("向 Agent 提问") as HTMLTextAreaElement,
      { target: { value: "Stop me please" } }
    )
    fireEvent.click(screen.getByLabelText("发送问题"))
    await waitFor(() => expect(screen.getByLabelText("停止生成")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("停止生成"))

    await waitFor(() =>
      expect(
        notifyCalls.some(
          (call) => call.kind === "error" && call.message === "取消失败"
        )
      ).toBe(true)
    )
  })

  test("uploads attachments and streams reasoning deltas", async () => {
    const agent = makeAgent()
    const attachments = [
      {
        filename: "report.pdf",
        content_type: "application/pdf",
        size_bytes: 10,
        category: "document" as const,
      },
    ]
    const queuedRun = makeRun({
      id: "run-1",
      status: "queued",
      result: "",
      attachments,
    })
    const finishedRun = makeRun({
      id: "run-1",
      status: "succeeded",
      result: "Final answer",
      attachments,
    })
    let runBody = ""
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/uploads`,
          exact: true,
          respond: () =>
            jsonResponse([
              {
                id: "up-1",
                filename: "report.pdf",
                content_type: "application/pdf",
                size_bytes: 10,
                category: "document",
              },
            ]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: (init) => {
            runBody = String(init?.body ?? "")
            return jsonResponse(queuedRun, 201)
          },
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () =>
            sseResponse([
              {
                type: "reasoning_delta",
                sequence: 1,
                live_sequence: "1000-0",
                stream_epoch: "worker-1",
                turn: 1,
                delta: "Thinking…",
              },
              {
                type: "answer_delta",
                sequence: 2,
                live_sequence: "1000-1",
                stream_epoch: "worker-1",
                delta: "Final answer",
              },
              { type: "complete", sequence: 3, run: finishedRun },
            ]),
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })

    const fileInput = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    const file = new File(["pdf"], "report.pdf", { type: "application/pdf" })
    fireEvent.change(fileInput, { target: { files: [file] } })
    await waitFor(() => expect(screen.getByText("report.pdf")).toBeTruthy())

    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "执行权限：请求批准" })
    )
    fireEvent.click(await screen.findByRole("menuitem", { name: /完全访问/ }))
    fireEvent.click(await screen.findByRole("button", { name: "启用完全访问" }))
    fireEvent.change(textarea, { target: { value: "Analyze this report" } })
    fireEvent.click(screen.getByLabelText("发送问题"))
    expect(screen.queryByLabelText("移除 report.pdf")).toBeNull()
    expect(screen.getByText("report.pdf").closest("article")).toBeTruthy()

    await waitFor(() => expect(screen.getByText("Final answer")).toBeTruthy())
    await waitFor(() => expect(JSON.parse(runBody).file_ids).toEqual(["up-1"]))
    expect(JSON.parse(runBody).approval_mode).toBe("full_access")
    expect(screen.getByText("report.pdf").closest("li")?.className).toContain(
      "max-w-[min(22rem,78vw)]"
    )
  })

  test("keeps the existing draft and makes long pastes independently removable", async () => {
    await renderDetail({ agent: makeAgent(), initialView: "settings" })
    const input = (await screen.findByLabelText(
      "向 Agent 提问"
    )) as HTMLTextAreaElement
    const paste = (text: string) =>
      fireEvent.paste(input, { clipboardData: { getData: () => text } })
    expect(paste("你".repeat(2000))).toBe(true)
    expect(paste("你".repeat(1800000))).toBe(false)
    expect(screen.queryByText("显示更多")).toBeNull()
    fireEvent.change(input, { target: { value: "a".repeat(3999) } })
    input.setSelectionRange(0, 6)
    expect(paste("短文本")).toBe(true)
    input.setSelectionRange(3999, 3999)
    expect(paste("短文本")).toBe(false)
    expect(paste("你".repeat(2001))).toBe(false)
    expect(input.value).toBe("a".repeat(3999))
    fireEvent.click(screen.getByLabelText("移除 粘贴的文本 1.txt"))
    fireEvent.click(screen.getByText("显示更多"))
    await waitFor(() =>
      expect(document.querySelector("form pre")?.textContent).toBe(
        "你".repeat(2001)
      )
    )
    fireEvent.click(screen.getByLabelText("移除 粘贴的文本 1.txt"))
    expect(screen.queryByText("显示更多")).toBeNull()
    expect(input.value).toBe("a".repeat(3999))
  })

  test("opens the original pasted file from a saved preview conversation", async () => {
    const text = "正文内容".repeat(1001)
    const saved = makeRun({
      goal: "",
      attachments: [
        {
          filename: "pasted-9af57c7e-6617-4b11-a139-752c208f265a.txt",
          category: "document",
          size_bytes: new Blob([text]).size,
          content_type: "text/plain",
        },
      ],
    })
    const path = `/api/v1/workspaces/${WS}/agents/agent-1/runs`
    await renderDetail({
      initialView: "settings",
      initialConversationId: saved.conversation_id,
      extraRoutes: [
        {
          method: "GET",
          pathname: path,
          exact: true,
          respond: () => jsonResponse([saved]),
        },
        {
          method: "GET",
          pathname: `${path}/${saved.id}/attachments/0/text`,
          exact: true,
          respond: () => jsonResponse({ text }),
        },
      ],
    })
    fireEvent.click(await screen.findByText("显示更多"))
    await waitFor(() =>
      expect(document.querySelector("article pre")?.textContent).toBe(text)
    )
    expect(screen.queryByLabelText("移除 粘贴的文本 1.txt")).toBeNull()
  })

  test("appends pasted, dropped, and separately selected preview attachments", async () => {
    await renderDetail({ agent: makeAgent(), initialView: "settings" })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })

    const textarea = screen.getByLabelText("向 Agent 提问")
    const pasted = new File(["png"], "pasted.png", { type: "image/png" })
    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [{ kind: "file", getAsFile: () => pasted }],
      },
    })
    expect(screen.getByText("pasted.png")).toBeTruthy()

    const dropped = new File(["webp"], "dropped.webp", {
      type: "image/webp",
    })
    const form = textarea.closest("form")!
    fireEvent.dragOver(form, {
      dataTransfer: { files: [dropped], types: ["Files"] },
    })
    fireEvent.drop(form, { dataTransfer: { files: [dropped] } })
    await screen.findByText("dropped.webp")

    const fileInput = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    fireEvent.change(fileInput, {
      target: {
        files: [new File(["jpg"], "selected.jpg", { type: "image/jpeg" })],
      },
    })
    fireEvent.change(fileInput, {
      target: {
        files: [new File(["pdf"], "selected.pdf", { type: "application/pdf" })],
      },
    })
    expect(screen.getByText("selected.jpg")).toBeTruthy()
    expect(screen.getByText("selected.pdf")).toBeTruthy()
  })

  test("cancels an in-flight ask and restores the question", async () => {
    const agent = makeAgent()
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: (init) =>
            new Promise<Response>((_resolve, reject) => {
              const signal = init?.signal
              if (signal?.aborted) reject(signal.reason)
              else
                signal?.addEventListener("abort", () => reject(signal.reason), {
                  once: true,
                })
            }),
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })

    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "Will this hang?" } })
    fireEvent.click(screen.getByLabelText("发送问题"))
    await waitFor(() => expect(screen.getByLabelText("停止生成")).toBeTruthy())

    fireEvent.click(screen.getByLabelText("停止生成"))
    await waitFor(() => expect(screen.getByLabelText("发送问题")).toBeTruthy())
    expect(
      (screen.getByLabelText("向 Agent 提问") as HTMLTextAreaElement).value
    ).toBe("Will this hang?")
  })

  test("reports an error when the run submission fails", async () => {
    const agent = makeAgent()
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse({ detail: "boom" }, 500),
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })

    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "This will fail" } })
    fireEvent.click(screen.getByLabelText("发送问题"))

    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
    expect(
      (screen.getByLabelText("向 Agent 提问") as HTMLTextAreaElement).value
    ).toBe("This will fail")
  })

  test("loads existing runs with an awaiting approval and resolves it", async () => {
    const agent = makeAgent()
    const pendingRun = makeRun({
      id: "run-1",
      status: "awaiting_approval",
      result: "",
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "running",
          summary: "agent.analyzing",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "",
        },
      ],
    })
    const resolvedRun = makeRun({
      id: "run-1",
      status: "succeeded",
      result: "Query executed",
    })
    const completed = Promise.withResolvers<Response>()
    let toolCallStatus = "awaiting_approval"
    let approveBody: string | null = null
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([pendingRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls`,
          exact: true,
          respond: () =>
            jsonResponse([
              makeToolCall({
                status: toolCallStatus as AgentToolCall["status"],
              }),
            ]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () => completed.promise,
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls/call-1/approve`,
          exact: true,
          respond: (init) => {
            approveBody = String(init?.body ?? "")
            toolCallStatus = "approved"
            return jsonResponse(
              makeRun({ id: "run-1", status: "queued", result: "" })
            )
          },
        },
      ],
    })
    await waitFor(() =>
      expect(screen.getByText("工具调用需要确认")).toBeTruthy()
    )
    expect(screen.getByText(/execute_sql/)).toBeTruthy()

    fireEvent.click(screen.getByText("批准并执行").closest("button")!)
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "工具调用已批准")
      ).toBe(true)
    )
    expect(approveBody ?? "").toBe("")
    completed.resolve(
      sseResponse([{ type: "complete", sequence: 5, run: resolvedRun }])
    )
    await screen.findByText("Query executed")
    expect(screen.queryByText("工具调用需要确认")).toBeNull()
  })

  test("rejects a tool call decision", async () => {
    const agent = makeAgent()
    const pendingRun = makeRun({
      id: "run-1",
      status: "awaiting_approval",
      result: "",
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "running",
          summary: "agent.analyzing",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "",
        },
      ],
    })
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([pendingRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls`,
          exact: true,
          respond: () => jsonResponse([makeToolCall()]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () => sseStreamResponse(new ReadableStream()),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls/call-1/reject`,
          exact: true,
          respond: () =>
            jsonResponse(
              makeRun({ id: "run-1", status: "queued", result: "" })
            ),
        },
      ],
    })
    await waitFor(() =>
      expect(screen.getByText("工具调用需要确认")).toBeTruthy()
    )
    fireEvent.click(screen.getByText("拒绝").closest("button")!)
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "工具调用已拒绝")
      ).toBe(true)
    )
    // The list request still contains the pre-decision snapshot.
    expect(Boolean(screen.queryByText("工具调用需要确认"))).toBe(false)
  })

  test("starts a new conversation and resets the preview without native randomUUID", async () => {
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    })
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL(
      "https://nexaflow.example/app/apps/agent-1/settings?conversation_id=conversation-1"
    )
    const agent = makeAgent()
    const succeededRun = makeRun({ status: "succeeded", result: "Old answer" })
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([succeededRun]),
        },
      ],
    })
    await waitFor(() => expect(screen.getByText("Old answer")).toBeTruthy())
    const previousConversationId = new URLSearchParams(
      window.location.search
    ).get("conversation_id")
    expect(previousConversationId).toBe("conversation-1")

    fireEvent.click(screen.getByLabelText("新建对话"))
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    expect(window.location.pathname).toBe("/app/apps/agent-1/settings")
    expect(
      new URLSearchParams(window.location.search).get("conversation_id")
    ).not.toBe(previousConversationId)
    expect(screen.queryByRole("heading", { name: "应用" })).toBeNull()
  })

  test("ignores empty ask submissions", async () => {
    const agent = makeAgent()
    let runPosts = 0
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => {
            runPosts += 1
            return jsonResponse(makeRun({ status: "queued", result: "" }), 201)
          },
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    const form = textarea.closest("form")
    fireEvent.submit(form!)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(runPosts).toBe(0)
  })

  test("edits and resends only the latest user message", async () => {
    const agent = makeAgent()
    const first = makeRun({
      id: "run-1",
      goal: "First question",
      result: "First answer",
    })
    const second = makeRun({
      id: "run-2",
      goal: "Second question",
      result: "Second answer",
    })
    let regenerateBody: unknown
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([second, first]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-2/regenerate`,
          exact: true,
          respond: (init) => {
            regenerateBody = JSON.parse(String(init?.body))
            return jsonResponse(
              makeRun({
                id: "run-edited",
                regenerated_from_run_id: "run-2",
                goal: "Edited second question",
                result: "Edited answer",
              })
            )
          },
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-edited/stream`,
          exact: false,
          respond: () =>
            sseResponse([
              {
                type: "complete",
                sequence: 1,
                run: makeRun({
                  id: "run-edited",
                  regenerated_from_run_id: "run-2",
                  goal: "Edited second question",
                  result: "Edited answer",
                }),
              },
            ]),
        },
      ],
    })

    await screen.findByText("Second answer")
    expect(screen.getAllByRole("button", { name: "编辑消息" })).toHaveLength(1)
    fireEvent.click(screen.getByRole("button", { name: "编辑消息" }))
    const editor = screen.getByLabelText("编辑消息") as HTMLTextAreaElement
    fireEvent.change(editor, { target: { value: "Edited second question" } })
    fireEvent.click(screen.getByRole("button", { name: "重新发送" }))

    await screen.findByText("Edited answer")
    expect(regenerateBody).toEqual({
      goal: "Edited second question",
      request_id: expect.any(String),
    })
    expect(screen.getByText("First question")).toBeTruthy()
  })

  test("notifies when the run stream reports an error", async () => {
    const agent = makeAgent()
    const queuedRun = makeRun({ id: "run-1", status: "queued", result: "" })
    const failedRun = makeRun({
      id: "run-1",
      status: "failed",
      result: "",
      last_error: "execution failed",
    })
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse(queuedRun, 201),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () =>
            sseResponse([
              { type: "run", sequence: 1, run: queuedRun },
              { type: "error", sequence: 2, run: failedRun },
            ]),
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "This will error" } })
    fireEvent.click(screen.getByLabelText("发送问题"))
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "Agent 回答失败")
      ).toBe(true)
    )
    await waitFor(() =>
      expect(screen.getByText("请求失败")).toBeTruthy()
    )
  })

  test("drops stream events that arrive after a new conversation", async () => {
    const agent = makeAgent()
    const queuedRun = makeRun({ id: "run-1", status: "queued", result: "" })
    const finishedRun = makeRun({
      id: "run-1",
      status: "succeeded",
      result: "Late answer",
    })
    let emitStream: (() => void) | null = null
    await renderDetail({
      agent,
      initialView: "settings",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse(queuedRun, 201),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () =>
            new Promise<Response>((resolve) => {
              emitStream = () =>
                resolve(
                  sseResponse([
                    { type: "run", sequence: 1, run: queuedRun },
                    { type: "complete", sequence: 2, run: finishedRun },
                  ])
                )
            }),
        },
      ],
    })
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "Race me" } })
    fireEvent.click(screen.getByLabelText("发送问题"))
    await waitFor(() => expect(screen.getByLabelText("停止生成")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("新建对话"))
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    emitStream!()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText("Late answer")).toBeNull()
  })

  test("clears stale regeneration when navigating to an existing conversation", async () => {
    const agent = makeAgent()
    const succeededRun = makeRun({ result: "Original answer" })
    const nextRun = makeRun({
      id: "run-2",
      conversation_id: "conversation-2",
      result: "Existing conversation answer",
    })
    let resolveRegeneration: (value: Response) => void = () => undefined
    const rendered = await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: (_init, _path, query) =>
            jsonResponse(
              query?.get("conversation_id") === "conversation-2"
                ? [nextRun]
                : [succeededRun]
            ),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/regenerate`,
          exact: true,
          respond: () =>
            new Promise<Response>((resolve) => {
              resolveRegeneration = resolve
            }),
        },
      ],
    })
    await waitFor(() =>
      expect(screen.getByText("Original answer")).toBeTruthy()
    )

    fireEvent.click(screen.getByRole("button", { name: "重新生成" }))
    rendered.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <AgentsPage
          initialView="settings"
          initialConversationId="conversation-2"
        />
      </LanguageProvider>
    )
    await waitFor(() =>
      expect(screen.getByText("Existing conversation answer")).toBeTruthy()
    )
    expect(
      (screen.getByRole("button", { name: "重新生成" }) as HTMLButtonElement)
        .disabled
    ).toBe(false)
    resolveRegeneration!(
      jsonResponse(
        makeRun({
          id: "run-regenerated",
          regenerated_from_run_id: "run-1",
          result: "Stale regenerated answer",
        })
      )
    )
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(screen.queryByText("Stale regenerated answer")).toBeNull()
    expect(notifyCalls.some((call) => call.kind === "error")).toBe(false)
  })

  test("ignores stale feedback after switching conversations", async () => {
    const agent = makeAgent()
    const succeededRun = makeRun({ result: "Original answer" })
    let resolveFeedback: (value: Response) => void = () => undefined
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([succeededRun]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/feedback`,
          exact: true,
          respond: () =>
            new Promise<Response>((resolve) => {
              resolveFeedback = resolve
            }),
        },
      ],
    })
    await waitFor(() =>
      expect(screen.getByText("Original answer")).toBeTruthy()
    )

    fireEvent.click(screen.getByRole("button", { name: "点赞" }))
    fireEvent.click(screen.getByLabelText("新建对话"))
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    resolveFeedback!(
      jsonResponse(
        makeRun({ result: "Stale feedback run", feedback: "positive" })
      )
    )
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(screen.queryByText("Stale feedback run")).toBeNull()
    expect(notifyCalls.some((call) => call.kind === "error")).toBe(false)
  })

  test("reports an error when a tool call decision fails", async () => {
    const agent = makeAgent()
    const pendingRun = makeRun({
      id: "run-1",
      status: "awaiting_approval",
      result: "",
      events: [thoughtEvent()],
    })
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([pendingRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls`,
          exact: true,
          respond: () => jsonResponse([makeToolCall()]),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls/call-1/approve`,
          exact: true,
          respond: () => jsonResponse({ detail: "boom" }, 500),
        },
      ],
    })
    await waitFor(() =>
      expect(screen.getByText("工具调用需要确认")).toBeTruthy()
    )
    fireEvent.click(screen.getByText("批准并执行").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("ignores a stale tool call resolution after switching conversations", async () => {
    const agent = makeAgent()
    const pendingRun = makeRun({
      id: "run-1",
      status: "awaiting_approval",
      result: "",
      events: [thoughtEvent()],
    })
    let resolveApprove: (value: Response) => void = () => undefined
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([pendingRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls`,
          exact: true,
          respond: () => jsonResponse([makeToolCall()]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () => sseStreamResponse(new ReadableStream()),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls/call-1/approve`,
          exact: true,
          respond: () =>
            new Promise<Response>((resolve) => {
              resolveApprove = resolve
            }),
        },
      ],
    })
    await waitFor(() =>
      expect(screen.getByText("工具调用需要确认")).toBeTruthy()
    )
    fireEvent.click(screen.getByText("批准并执行").closest("button")!)
    fireEvent.click(screen.getByLabelText("新建对话"))
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    resolveApprove!(
      jsonResponse(makeRun({ id: "run-1", status: "queued", result: "" }))
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(notifyCalls.some((call) => call.message === "工具调用已批准")).toBe(
      false
    )
  })

  test("ignores a stale tool-call list after switching conversations", async () => {
    const agent = makeAgent()
    const pendingRun = makeRun({
      id: "run-1",
      status: "awaiting_approval",
      result: "",
      events: [thoughtEvent()],
    })
    let toolCallsRequests = 0
    let callsRequested = false
    let resolveCalls: (value: Response) => void = () => undefined
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([pendingRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls`,
          exact: true,
          respond: () => {
            toolCallsRequests += 1
            if (toolCallsRequests === 1) return jsonResponse([makeToolCall()])
            callsRequested = true
            return new Promise<Response>((resolve) => {
              resolveCalls = resolve
            })
          },
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () => sseStreamResponse(new ReadableStream()),
        },
        {
          method: "POST",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls/call-1/approve`,
          exact: true,
          respond: () =>
            jsonResponse(
              makeRun({ id: "run-1", status: "queued", result: "" })
            ),
        },
      ],
    })
    await waitFor(
      () => expect(screen.getByText("工具调用需要确认")).toBeTruthy(),
      {
        timeout: 3000,
      }
    )
    fireEvent.click(screen.getByText("批准并执行").closest("button")!)
    await waitFor(() => expect(callsRequested).toBe(true))
    fireEvent.click(screen.getByLabelText("新建对话"))
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    resolveCalls!(jsonResponse([makeToolCall({ status: "approved" })]))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(notifyCalls.some((call) => call.message === "工具调用已批准")).toBe(
      false
    )
  })

  test("discards run lists that resolve after a conversation switch", async () => {
    const agent = makeAgent()
    let resolveRuns: (value: Response) => void = () => undefined
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () =>
            new Promise<Response>((resolve) => {
              resolveRuns = resolve
            }),
        },
      ],
    })
    await waitFor(() => expect(screen.getByText("正在加载")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("新建对话"))
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    resolveRuns!(
      jsonResponse([makeRun({ status: "succeeded", result: "Old answer" })])
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText("Old answer")).toBeNull()
  })

  test("reports an error when loading tool calls for an awaiting run fails", async () => {
    const agent = makeAgent()
    const pendingRun = makeRun({
      id: "run-1",
      status: "awaiting_approval",
      result: "",
      events: [thoughtEvent()],
    })
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([pendingRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls`,
          exact: true,
          respond: () => jsonResponse({ detail: "boom" }, 500),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () =>
            sseResponse([
              {
                type: "complete",
                sequence: 1,
                run: makeRun({ status: "succeeded", result: "" }),
              },
            ]),
        },
      ],
    })
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("drops observed stream events that arrive after a new conversation", async () => {
    const agent = makeAgent()
    const runningRun = makeRun({
      id: "run-1",
      status: "running",
      result: "",
      events: [],
    })
    let emitObserved: (() => void) | null = null
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([runningRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () =>
            new Promise<Response>((resolve) => {
              emitObserved = () =>
                resolve(
                  sseResponse([
                    {
                      type: "process",
                      sequence: 1,
                      event: {
                        type: "thought",
                        turn: 1,
                        tool_name: "",
                        status: "running",
                        summary: "agent.analyzing",
                        call_id: "",
                        tool_label: "",
                        tool_kind: "unknown",
                        server_name: "",
                        input: {},
                        output: null,
                        duration_ms: 0,
                      },
                    },
                  ])
                )
            }),
        },
      ],
    })
    await waitFor(() => expect(emitObserved).toBeTruthy())
    fireEvent.click(screen.getByLabelText("新建对话"))
    await screen.findByRole("form", { name: "开始和 Agent 对话" })
    emitObserved!()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByText("正在分析问题")).toBeNull()
  })

  test("loads tool calls when the stream requests approval", async () => {
    const agent = makeAgent()
    const queuedRun = makeRun({
      id: "run-1",
      status: "queued",
      result: "",
      events: [],
    })
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([queuedRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/tool-calls`,
          exact: true,
          respond: () => jsonResponse([makeToolCall()]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () =>
            sseResponse([
              {
                type: "approval_required",
                sequence: 1,
                call_id: "call-1",
                reason: "tool needs approval",
              },
            ]),
        },
      ],
    })
    await waitFor(() =>
      expect(screen.getByText("工具调用需要确认")).toBeTruthy()
    )
    expect(screen.getByText(/execute_sql/)).toBeTruthy()
  })

  test("reports an error when observing a live run fails", async () => {
    const agent = makeAgent()
    const runningRun = makeRun({
      id: "run-1",
      status: "running",
      result: "",
      events: [],
    })
    await renderDetail({
      agent,
      initialView: "settings",
      initialConversationId: "conversation-1",
      extraRoutes: [
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs`,
          exact: true,
          respond: () => jsonResponse([runningRun]),
        },
        {
          method: "GET",
          pathname: `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1/stream`,
          exact: false,
          respond: () => jsonResponse({ detail: "boom" }, 404),
        },
      ],
    })
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })
})

describe("lib/api/agents direct calls", () => {
  test("getAgentRun requests the single run endpoint", async () => {
    let requestedUrl = ""
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedUrl = String(input)
      return jsonResponse(makeRun())
    }) as unknown as typeof fetch
    const run = await getAgentRun("token", WS, "agent-1", "run-1")
    expect(run.id).toBe("run-1")
    expect(requestedUrl).toBe(
      `/api/v1/workspaces/${WS}/agents/agent-1/runs/run-1`
    )
  })
})

/* ------------------------------------------------------------------ */
/* Stream merge pure functions                                         */
/* ------------------------------------------------------------------ */

const thoughtEvent = (overrides: Record<string, unknown> = {}): AgentRunEvent =>
  ({
    type: "thought",
    turn: 1,
    tool_name: "",
    status: "running",
    summary: "agent.analyzing",
    call_id: "",
    tool_label: "",
    tool_kind: "unknown",
    server_name: "",
    input: {},
    output: null,
    duration_ms: 0,
    reasoning: "",
    ...overrides,
  }) as AgentRunEvent

function formFromAgentFixture(agent: Agent): AgentFormState {
  return {
    id: agent.id,
    appType: agent.app_type,
    name: agent.name,
    description: agent.description,
    interactionConfig: structuredClone(agent.interaction_config),
    modelId: agent.model_id,
    imageModelId: agent.image_model_id ?? "",
    instructions: agent.instructions,
    knowledgeBaseIds: [...agent.knowledge_base_ids],
    tools: (agent.tools ?? []).map((tool) => ({ ...tool })),
    status: agent.status,
  }
}

describe("run stream merge pure functions", () => {
  test("replaying the same question or an older snapshot cannot undo an answer", () => {
    const run = makeRun({ status: "running", result: "" })
    const question = {
      id: "q1",
      question: "Audience?",
      options: [],
      answer: null,
    }
    const event = { type: "question" as const, question, sequence: 1 }
    const waiting = mergeAgentRunStreamEvent([run], run.id, event)
    const answered = mergeAgentRunStreamEvent(waiting, run.id, {
      ...event,
      sequence: 2,
      question: { ...question, answer: "Team" },
    })
    expect(mergeAgentRunStreamEvent(answered, run.id, event)).toEqual(answered)
    expect(mergeAgentRunSnapshot(answered, waiting[0])).toEqual(answered)
    const cancelled = makeRun({ ...run, status: "cancelled" })
    expect(mergeAgentRunStreamEvent([cancelled], run.id, event)[0].status).toBe(
      "cancelled"
    )
  })

  test("mergeInitialAgentRun keeps live fields for in-flight runs", () => {
    const pending = makeRun({
      id: "run-1",
      status: "running",
      result: "Pending answer",
      events: [thoughtEvent()],
      live_stream_epoch: "worker-1",
      live_stream_cursor: "1000-0",
    })
    const live = makeRun({
      id: "run-1",
      status: "running",
      result: "",
      events: [],
    })
    const merged = mergeInitialAgentRun(pending, live)
    expect(merged.events).toEqual(pending.events)
    expect(merged.result).toBe("Pending answer")
    expect(merged.live_stream_epoch).toBe("worker-1")
    expect(merged.live_stream_cursor).toBe("1000-0")

    const settled = mergeInitialAgentRun(
      pending,
      makeRun({ id: "run-1", status: "succeeded", result: "Final" })
    )
    expect(settled.result).toBe("Final")
    expect(settled.live_stream_epoch).toBeUndefined()
  })

  test("mergeAgentRunSnapshot replaces the placeholder and prepends unknowns", () => {
    const placeholder = makeRun({
      id: "pending-1",
      status: "running",
      result: "draft",
    })
    const live = makeRun({ id: "run-1", status: "succeeded", result: "answer" })
    const replaced = mergeAgentRunSnapshot(
      [
        placeholder,
        makeRun({ id: "run-2", status: "succeeded", result: "other" }),
      ],
      live,
      "pending-1"
    )
    expect(replaced.map((run) => run.id)).toEqual(["run-1", "run-2"])
    expect(replaced[0].result).toBe("answer")

    const fresh = mergeAgentRunSnapshot([makeRun({ id: "run-2" })], live)
    expect(fresh.map((run) => run.id)).toEqual(["run-1", "run-2"])
  })

  test("process events append when nothing matches and replace by call id", () => {
    const run = makeRun({
      status: "running",
      result: "",
      events: [thoughtEvent()],
    })
    const appended = mergeAgentRunStreamEvent([run], "run-1", {
      type: "process",
      sequence: 2,
      event: thoughtEvent({ turn: 2 }),
    } as AgentRunStreamEvent)
    expect(appended[0].events).toHaveLength(2)
    expect(appended[0].events[1].turn).toBe(2)

    // A process event whose call id matches an existing event replaces it.
    const runWithCall = makeRun({
      status: "running",
      result: "",
      events: [thoughtEvent({ call_id: "call-x" })],
    })
    const replaced = mergeAgentRunStreamEvent([runWithCall], "run-1", {
      type: "process",
      sequence: 3,
      event: {
        ...thoughtEvent({ status: "succeeded" }),
        call_id: "call-x",
      },
    } as AgentRunStreamEvent)
    expect(replaced[0].events).toHaveLength(1)
    expect(replaced[0].events[0].status).toBe("succeeded")

    const nextTurn = mergeAgentRunStreamEvent(replaced, "run-1", {
      type: "process",
      sequence: 4,
      event: { ...replaced[0].events[0], turn: 2, status: "running" },
    })
    expect(nextTurn[0].events.map((event) => event.status)).toEqual([
      "succeeded",
      "running",
    ])
  })

  test("only the running command receives current-worker log previews", () => {
    const event = thoughtEvent({
      type: "tool", tool_name: "bash", call_id: "cmd", stream_epoch: "worker",
      status: "running", live_sequence: "4-0",
    })
    const run = makeRun({ status: "running", events: [event] })
    const log = {
      type: "command_log" as const, call_id: "cmd", stream_epoch: "worker",
      live_sequence: "5-0", tail: "ready",
    }
    const next = mergeAgentRunStreamEvent([run], run.id, log)
    expect(next[0].events[0].output).toBe("ready")
    for (const stale of [
      { stream_epoch: "old" }, { live_sequence: "4-0" }, { call_id: "other" },
    ]) {
      const ignored = mergeAgentRunStreamEvent(next, run.id, {
        ...log, live_sequence: "6-0", tail: "ignored", ...stale,
      })
      expect(ignored[0].events[0].output).toBe("ready")
    }
  })

  test("reasoning deltas append, dedupe by live cursor, and skip other runs", () => {
    const run = makeRun({
      status: "running",
      result: "",
      events: [thoughtEvent({ reasoning: "" }), thoughtEvent({ turn: 2 })],
    })
    const streamed = mergeAgentRunStreamEvent([run], "run-1", {
      type: "reasoning_delta",
      sequence: 1,
      turn: 1,
      delta: "Thinking…",
    } as AgentRunStreamEvent)
    expect(streamed[0].events[0].reasoning).toBe("Thinking…")
    // A non-thought event at the same turn passes through untouched.
    expect(streamed[0].events[1]).toEqual(run.events[1])

    const deduped = mergeAgentRunStreamEvent(
      [
        makeRun({
          status: "running",
          result: "",
          events: [],
          live_stream_epoch: "w-1",
          live_stream_cursor: "1000-5",
        }),
      ],
      "run-1",
      {
        type: "reasoning_delta",
        sequence: 2,
        live_sequence: "1000-4",
        stream_epoch: "w-1",
        turn: 1,
        delta: "old",
      } as AgentRunStreamEvent
    )
    expect(deduped[0].events).toEqual([])

    const unchanged = mergeAgentRunStreamEvent([run], "run-9", {
      type: "reasoning_delta",
      sequence: 3,
      turn: 1,
      delta: "x",
    } as AgentRunStreamEvent)
    expect(unchanged).toEqual([run])
  })

  test("answer deltas append, dedupe by live cursor, and skip other runs", () => {
    const run = makeRun({ status: "running", result: "Hello", events: [] })
    const streamed = mergeAgentRunStreamEvent([run], "run-1", {
      type: "answer_delta",
      sequence: 1,
      delta: " world",
    } as AgentRunStreamEvent)
    expect(streamed[0].result).toBe("Hello world")

    const deduped = mergeAgentRunStreamEvent(
      [
        makeRun({
          status: "running",
          result: "x",
          events: [],
          live_stream_epoch: "w-1",
          live_stream_cursor: "1000-5",
        }),
      ],
      "run-1",
      {
        type: "answer_delta",
        sequence: 2,
        live_sequence: "1000-4",
        stream_epoch: "w-1",
        delta: "stale",
      } as AgentRunStreamEvent
    )
    expect(deduped[0].result).toBe("x")

    const unchanged = mergeAgentRunStreamEvent([run], "run-9", {
      type: "answer_delta",
      sequence: 3,
      delta: "y",
    } as AgentRunStreamEvent)
    expect(unchanged).toEqual([run])
  })

  test("a new stream epoch resets the partial answer", () => {
    const run = makeRun({
      status: "running",
      result: "Partial",
      events: [thoughtEvent({ reasoning: "old" })],
      live_stream_epoch: "w-1",
    })
    const streamed = mergeAgentRunStreamEvent([run], "run-1", {
      type: "reasoning_delta",
      sequence: 1,
      stream_epoch: "w-2",
      turn: 1,
      delta: "fresh",
    } as AgentRunStreamEvent)
    expect(streamed[0].result).toBe("")
    expect(streamed[0].events[0].reasoning).toBe("fresh")
    expect(streamed[0].live_stream_epoch).toBe("w-2")
  })

  test("approval_required and approval_resolved update the run status", () => {
    const runs = [
      makeRun({ id: "run-1", status: "running", result: "", events: [] }),
      makeRun({ id: "run-2", status: "running", result: "", events: [] }),
    ]
    const required = mergeAgentRunStreamEvent(runs, "run-1", {
      type: "approval_required",
      sequence: 1,
      call_id: "call-1",
      reason: "needs confirmation",
    } as AgentRunStreamEvent)
    expect(required[0].status).toBe("awaiting_approval")
    expect(required[0].last_error).toBe("needs confirmation")
    expect(required[1].status).toBe("running")

    const resolved = mergeAgentRunStreamEvent(required, "run-1", {
      type: "approval_resolved",
      sequence: 2,
      call_id: "call-1",
      decision: "approved",
    } as AgentRunStreamEvent)
    expect(resolved[0].status).toBe("queued")
    expect(resolved[0].last_error).toBeNull()
    expect(resolved[1].status).toBe("running")
  })

  test("run events replace matching runs", () => {
    const runs = [
      makeRun({ id: "run-1", status: "running", result: "", events: [] }),
    ]
    const finished = makeRun({
      id: "run-1",
      status: "succeeded",
      result: "done",
    })
    const replaced = mergeAgentRunStreamEvent(runs, "run-1", {
      type: "complete",
      sequence: 9,
      run: finished,
    } as AgentRunStreamEvent)
    expect(replaced[0].result).toBe("done")
  })

  test("isAgentFormDirty detects per-field changes", () => {
    const agent = makeAgent()
    expect(isAgentFormDirty(formFromAgentFixture(agent), agent)).toBe(false)
    expect(
      isAgentFormDirty({ ...formFromAgentFixture(agent), name: "  " }, agent)
    ).toBe(true)
    expect(
      isAgentFormDirty(
        { ...formFromAgentFixture(agent), modelId: "model-2" },
        agent
      )
    ).toBe(true)
    expect(
      isAgentFormDirty(
        { ...formFromAgentFixture(agent), status: "disabled" },
        agent
      )
    ).toBe(true)
    expect(
      isAgentFormDirty(
        { ...formFromAgentFixture(agent), knowledgeBaseIds: [] },
        agent
      )
    ).toBe(true)
    expect(
      isAgentFormDirty({ ...formFromAgentFixture(agent), tools: [] }, agent)
    ).toBe(true)
    // Workflow app types ignore knowledge and MCP bindings.
    const workflow = makeWorkflow()
    const workflowForm: AgentFormState = {
      ...formFromAgentFixture(workflow),
      knowledgeBaseIds: ["knowledge-9"],
      tools: [{ tool_id: "tool-9", version_id: "version-9" }],
    }
    expect(isAgentFormDirty(workflowForm, workflow)).toBe(false)
  })
})
