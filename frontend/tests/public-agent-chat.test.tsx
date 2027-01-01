/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import {
  act,
  cleanup,
  configure,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"

import {
  PublicAgentChat,
  cancelPublicAgentStream,
  hasPublicToolDetails,
  mergePublicRunEvent,
  splitPublicRunProgress,
  publicToolName,
  unrenderedPublicToolCalls,
  visiblePublicToolProgress,
} from "@/components/agents/public-agent-chat"
import { AgentAnswer } from "@/components/agents/agent-source-references"
import { PublicApplicationChat } from "@/components/apps/public-application-chat"
import { PublicWorkflowChat } from "@/components/workflows/public-workflow-chat"
import { LanguageProvider } from "@/contexts/language-provider"
import { ApiError } from "@/lib/api-client"
import {
  applyToolDecision,
  mergeToolCallApprovals,
} from "@/lib/agent-tool-approval"
import { copyText } from "@/lib/clipboard"
import {
  displayTeamName,
  displayWorkspaceName,
  formatDateTime,
  getMembershipRole,
  hasWorkspaceMembership,
  initials,
  modelLabel,
} from "@/lib/display"
import { getErrorMessage } from "@/lib/errors"
import type { TFunction } from "@/i18n"
import type { MeResponse } from "@/lib/api/auth"
import type { AgentToolCall } from "@/lib/api/agents"
import type { RegisteredModel } from "@/lib/api/llm"
import {
  getPublicAgentRun,
  listPublicAgentRuns,
  listPublicAgentRunToolCalls,
  observePublicAgentRun,
  resolvePublicAgentRunToolCall,
  streamPublicAgentRun,
  uploadPublicAgentFiles,
  type ExternalAgentProgressEvent,
  type ExternalAgentRun,
  type PublicAgentConversation,
  type PublicAgentProfile,
} from "@/lib/api/public-agents"
import {
  createPublicWorkflowRun,
  getPublicWorkflowProfile,
  getWorkflowApiDocumentation,
  initializePublicWorkflow,
  listPublicWorkflowRuns,
  observePublicWorkflowRun,
  submitPublicWorkflowForm,
  uploadPublicWorkflowFiles,
} from "@/lib/api/public-workflows"

import {
  jsonResponse,
  makeSession,
  mockNextImage,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  type FetchHandler,
} from "./helpers/dom"
import { sseFrame, sseResponse, sseStreamResponse } from "./helpers/run-stream"

const t = ((key: string) => key) as TFunction

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PROFILE: PublicAgentProfile = {
  id: "agent-1",
  name: "公开助手",
  description: "这是一个公开助手。",
  interaction_config: {
    prologue: "",
    tts_type: "BROWSER",
    file_upload: true,
    file_upload_setting: { file_upload_type: ["document", "image"] },
    user_input_title: "",
  },
}

function conversation(id: string, question: string): PublicAgentConversation {
  return {
    conversation_id: id,
    question,
    status: "completed",
    result: "",
    run_count: 1,
    created_at: "2026-08-10T00:00:00Z",
    updated_at: "2026-08-10T00:00:00Z",
  }
}

function run(overrides: Partial<ExternalAgentRun> = {}): ExternalAgentRun {
  return {
    id: "run-1",
    conversation_id: "conv-1",
    question: "你好",
    status: "succeeded",
    result: "回答内容",
    error: null,
    progress: [],
    created_at: "2026-08-10T00:00:00Z",
    started_at: "2026-08-10T00:00:00Z",
    finished_at: "2026-08-10T00:00:01Z",
    updated_at: "2026-08-10T00:00:01Z",
    ...overrides,
  }
}

function knowledgeEvent(
  id: string,
  status: ExternalAgentProgressEvent["status"],
  overrides: Partial<ExternalAgentProgressEvent> = {}
): ExternalAgentProgressEvent {
  return {
    id,
    type: "knowledge",
    status,
    stage: status,
    turn: 1,
    count: null,
    hits: [],
    ...overrides,
  }
}

function toolEvent(
  id: string,
  status: ExternalAgentProgressEvent["status"],
  overrides: Partial<ExternalAgentProgressEvent> = {}
): ExternalAgentProgressEvent {
  return {
    id,
    type: "tool",
    status,
    stage: status,
    turn: 1,
    count: null,
    tool_name: "",
    tool_label: "",
    tool_kind: "unknown",
    server_name: "",
    input: {},
    output: null,
    hits: [],
    ...overrides,
  }
}

/** A rich execution timeline exercising every PublicExecutionProcess branch. */
const FULL_PROGRESS: ExternalAgentProgressEvent[] = [
  {
    id: "reasoning-1",
    type: "analysis",
    status: "running",
    stage: "analyzing",
    turn: 1,
    count: null,
    reasoning: "让我想想\n继续想",
    hits: [],
  },
  {
    id: "rev-1",
    type: "analysis",
    status: "succeeded",
    stage: "reviewing",
    turn: 2,
    count: null,
    hits: [],
  },
  {
    id: "done-1",
    type: "analysis",
    status: "succeeded",
    stage: "completed",
    turn: 3,
    count: null,
    hits: [],
  },
  {
    id: "preparing-1",
    type: "analysis",
    status: "running",
    stage: "running",
    turn: 4,
    count: null,
    hits: [],
  },
  knowledgeEvent("k1", "running"),
  knowledgeEvent("k2", "succeeded", {
    count: 2,
    hits: [
      {
        knowledge_base: "kb-1",
        document: "doc-1",
        content: "片段内容",
      },
    ],
  }),
  knowledgeEvent("k3", "succeeded", { count: 0 }),
  toolEvent("t1", "running", {
    tool_name: "search",
    tool_label: "Search",
    tool_kind: "mcp",
    server_name: "Tavily",
    input: { q: "x" },
  }),
  toolEvent("t2", "succeeded", {
    tool_name: "web_search",
    tool_label: "Web search",
    tool_kind: "mcp",
    server_name: "Tavily",
    input: { query: "NexaFlow" },
    output: { results: ["r1"] },
  }),
  toolEvent("github", "succeeded", {
    tool_name: `github_list_repos_${"a".repeat(32)}`,
    tool_kind: "integration",
    output: { repositories: [] },
  }),
  toolEvent("f1", "failed", {
    tool_name: "db_query",
    tool_label: "DB Query",
    tool_kind: "unknown",
  }),
  toolEvent("g1", "succeeded"),
  {
    id: "a1",
    type: "answer",
    status: "running",
    stage: "analyzing",
    turn: 1,
    count: null,
    hits: [],
  },
  {
    id: "a2",
    type: "answer",
    status: "succeeded",
    stage: "succeeded",
    turn: 1,
    count: null,
    hits: [],
  },
]

// Finish the initial observer while the Run is still paused. The response
// after the user's decision belongs to the resumed observer.
function pausedApprovalResponse(id = "run-1") {
  return sseResponse([
    {
      type: "complete",
      sequence: 1,
      run: run({ id, status: "awaiting_approval", result: "" }),
    },
  ])
}

function workflowProfile() {
  return {
    id: "wf-1",
    name: "公开流程",
    description: "流程描述",
    interaction_config: {
      prologue: "",
      tts_type: "BROWSER",
      file_upload: true,
      file_upload_setting: { file_upload_type: ["document"] },
      user_input_title: "",
    },
  }
}

function workflowRun(overrides: Record<string, unknown> = {}) {
  return {
    id: "wf-run-1",
    conversation_id: "conv-1",
    inputs: {},
    outputs: {},
    status: "succeeded",
    error: null,
    progress: [],
    created_at: "2026-08-10T00:00:00Z",
    started_at: "2026-08-10T00:00:00Z",
    finished_at: "2026-08-10T00:00:01Z",
    updated_at: "2026-08-10T00:00:01Z",
    pending_form: null,
    ...overrides,
  }
}

function meResponse(overrides: Partial<MeResponse> = {}): MeResponse {
  return {
    user: {
      id: "u-1",
      username: "u",
      email: "u@x.co",
      name: "U",
      is_global_admin: false,
      must_change_password: false,
      is_active: true,
      created_at: "2026-08-10T00:00:00Z",
      workspaces: [],
      teams: [],
    },
    memberships: [],
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Test harness: session + router + fetch stub
// ---------------------------------------------------------------------------

const session = makeSession()
mockUseSession(session)
mockNextImage()
const replaced: string[] = []
mockNextNavigation({ replace: (href: string) => replaced.push(href) })

let fetchHandler: FetchHandler = () => jsonResponse({})
const originalFetch = globalThis.fetch

const originalClipboard = navigator.clipboard
const originalSetTimeout = globalThis.setTimeout

afterEach(() => {
  // React can flush pending effects during unmount. Keep the fetch stub active.
  cleanup()
  Object.defineProperty(navigator, "clipboard", {
    value: originalClipboard,
    configurable: true,
  })
  globalThis.setTimeout = originalSetTimeout
  globalThis.fetch = originalFetch
})
beforeEach(() => {
  Object.assign(session, { token: "test-token", isSessionRestored: true })
  replaced.length = 0
  // Re-install the fetch stub after the previous test restored it. Requests
  // are dispatched through `fetchHandler`, which every test replaces.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url
    return Promise.resolve(fetchHandler(url, init))
  }) as typeof fetch
})

type AgentFetchRoutes = {
  profile?: unknown
  conversations?: { items: PublicAgentConversation[] }
  history?: { items: ExternalAgentRun[] } | (() => Response | Promise<Response>)
  createRun?: (body: Record<string, unknown>) => Response | Promise<Response>
  cancelRun?: () => Response | Promise<Response>
  streamResponses?: Array<() => Response | Promise<Response>>
  toolCalls?: () => Response | Promise<Response>
  resolveRun?: () => Response | Promise<Response>
  answer?: (body: Record<string, unknown>) => Response | Promise<Response>
  sessionInput?: (body: Record<string, unknown>) => Response | Promise<Response>
  uploads?: unknown
}

function agentFetchHandler(routes: AgentFetchRoutes, requests: string[] = []) {
  let streamCalls = 0
  return (url: string, init?: RequestInit): Response | Promise<Response> => {
    const method = init?.method ?? "GET"
    requests.push(`${method} ${url}`)
    if (url.endsWith("/profile")) {
      return jsonResponse(routes.profile ?? PROFILE)
    }
    if (url.endsWith("/interest-suggestions")) {
      return jsonResponse({ items: [], processing: false })
    }
    if (url.includes("/conversations")) {
      return jsonResponse(routes.conversations ?? { items: [] })
    }
    if (url.includes("/uploads")) {
      return jsonResponse(routes.uploads ?? [])
    }
    if (url.endsWith("/cancel")) {
      return routes.cancelRun ? routes.cancelRun() : jsonResponse({})
    }
    if (url.includes("/stream")) {
      const responses = routes.streamResponses ?? []
      const response = responses[streamCalls]
      streamCalls += 1
      return response
        ? response()
        : sseResponse([
            {
              type: "complete",
              sequence: 1,
              run: run({ status: "succeeded", result: "完成" }),
            },
          ])
    }
    const decision = url.match(/\/tool-calls\/([^/]+)\/(approve|reject)$/)
    if (decision) {
      const respond =
        routes.resolveRun ??
        (() => jsonResponse(run({ status: "running", result: "" })))
      return respond()
    }
    if (url.includes("/tool-calls")) {
      const respond = routes.toolCalls ?? (() => jsonResponse([]))
      return respond()
    }
    if (method === "POST" && url.endsWith("/answers") && routes.answer) {
      return routes.answer(JSON.parse(String(init?.body ?? "{}")))
    }
    if (method === "POST" && url.endsWith("/inputs")) {
      return routes.sessionInput
        ? routes.sessionInput(JSON.parse(String(init?.body ?? "{}")))
        : jsonResponse({})
    }
    if (method === "POST" && url.includes("/runs")) {
      const create =
        routes.createRun ??
        ((body: Record<string, unknown>) =>
          jsonResponse(
            run({ status: "running", question: String(body.goal), result: "" }),
            201
          ))
      return create(JSON.parse(String(init?.body ?? "{}")))
    }
    if (url.includes("/runs")) {
      const history = routes.history
      return typeof history === "function"
        ? history()
        : jsonResponse(
            history ?? { items: [], total: 0, offset: 0, limit: 200 }
          )
    }
    return jsonResponse({})
  }
}

const TOOL_CALL = {
  call_id: "call-1",
  turn: 1,
  tool_name: "web_search",
  tool_kind: "mcp",
  server_name: "Tavily",
  arguments: { query: "NexaFlow" },
  status: "awaiting_approval",
  approval_required: true,
  last_error: null,
  approved_at: null,
  started_at: null,
  finished_at: null,
} satisfies AgentToolCall

function sendMessage(text: string) {
  const textarea = screen.getByLabelText("请输入问题")
  fireEvent.change(textarea, { target: { value: text } })
  // Enter (without Shift or composition) submits the form directly.
  fireEvent.keyDown(textarea, { key: "Enter" })
}

// ---------------------------------------------------------------------------
// Pure helpers: display / clipboard / errors
// ---------------------------------------------------------------------------

describe("display helpers", () => {
  test("formats model labels and initials", () => {
    expect(modelLabel({ name: "deepseek-chat" } as RegisteredModel)).toBe(
      "deepseek-chat"
    )
    expect(initials("NexaFlow Admin")).toBe("NE")
    expect(initials("  ")).toBe("NE")
    expect(initials("ab")).toBe("AB")
  })

  test("formats datetimes for a locale", () => {
    expect(formatDateTime("2026-08-10T00:00:00Z", "zh-CN")).toContain(
      "08:00:00"
    )
  })

  test("translates the default workspace and team names", () => {
    expect(
      displayWorkspaceName({ name: "Default Workspace", is_default: true }, t)
    ).toBe("默认工作空间")
    expect(
      displayWorkspaceName({ name: "研发空间", is_default: true }, t)
    ).toBe("研发空间")
    expect(displayTeamName({ name: "Default Team", is_default: true }, t)).toBe(
      "默认团队"
    )
    expect(displayTeamName({ name: "数据组", is_default: false }, t)).toBe(
      "数据组"
    )
  })

  test("detects workspace membership", () => {
    expect(hasWorkspaceMembership(null, "ws-1")).toBe(false)
    expect(hasWorkspaceMembership(meResponse(), "ws-1")).toBe(false)
    expect(
      hasWorkspaceMembership(
        meResponse({ user: { ...meResponse().user, is_global_admin: true } }),
        "ws-1"
      )
    ).toBe(true)
    expect(
      hasWorkspaceMembership(
        meResponse({ memberships: [{ workspace_id: "ws-1", role: "editor" }] }),
        "ws-1"
      )
    ).toBe(true)
  })

  test("resolves membership roles", () => {
    expect(getMembershipRole(null, "ws-1")).toBeNull()
    expect(getMembershipRole(meResponse(), null)).toBeNull()
    expect(
      getMembershipRole(
        meResponse({ user: { ...meResponse().user, is_global_admin: true } }),
        "ws-1"
      )
    ).toBe("admin")
    expect(
      getMembershipRole(
        meResponse({ memberships: [{ workspace_id: "ws-1", role: "editor" }] }),
        "ws-1"
      )
    ).toBe("editor")
    expect(getMembershipRole(meResponse(), "ws-9")).toBeNull()
  })
})

describe("clipboard", () => {
  test("copies through the clipboard API when available", async () => {
    const written: string[] = []
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          written.push(value)
        },
      },
      configurable: true,
    })

    await copyText("hello")

    expect(written).toEqual(["hello"])
  })

  test("falls back to execCommand when the clipboard API is missing", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    })
    const execCalls: string[] = []
    document.execCommand = ((command: string) => {
      execCalls.push(command)
      return true
    }) as typeof document.execCommand

    await copyText("fallback")

    expect(execCalls).toEqual(["copy"])
    expect(document.body.querySelector("textarea")).toBeNull()
  })

  test("rejects when the execCommand fallback fails", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    })
    document.execCommand = (() => false) as typeof document.execCommand

    try {
      await copyText("nope")
      throw new Error("copyText should reject")
    } catch (error) {
      expect((error as Error).message).toBe("Copy failed")
    }
  })
})

describe("getErrorMessage", () => {
  test("maps ApiError, plain errors, and unknown values", () => {
    expect(getErrorMessage(new ApiError(401, "expired"), t)).toBe("请重新登录")
    expect(getErrorMessage(new ApiError(401, "Invalid credentials."), t)).toBe(
      "账号或密码错误"
    )
    expect(getErrorMessage(new ApiError(403, "forbidden"), t)).toBe(
      "资源不存在或无权访问"
    )
    expect(getErrorMessage(new ApiError(404, "找不到"), t)).toBe(
      "资源不存在或无权访问"
    )
    expect(getErrorMessage(new ApiError(503, "离线"), t)).toBe("离线")
    expect(
      getErrorMessage(
        new ApiError(422, "Vision model is not configured for this workspace."),
        t
      )
    ).toBe("视觉模型尚未配置，暂时不支持图片解析")
    expect(getErrorMessage(new TypeError("Failed to fetch"), t)).toBe(
      "网络连接失败，请稍后重试"
    )
    expect(getErrorMessage(new Error("崩溃"), t)).toBe("崩溃")
    expect(getErrorMessage("意外值", t)).toBe("请求失败")
    expect(getErrorMessage(null, t)).toBe("请求失败")
  })
})

// ---------------------------------------------------------------------------
// Public agent API
// ---------------------------------------------------------------------------

describe("public agent API", () => {
  test("lists runs with limit, offset and conversation filter", async () => {
    const requests: string[] = []
    fetchHandler = (url, init) => {
      requests.push(`${init?.method ?? "GET"} ${url}`)
      return jsonResponse({ items: [], total: 0, offset: 0, limit: 50 })
    }

    await listPublicAgentRuns("agent-1", "conv-9", "token", {
      limit: 50,
      offset: 10,
    })

    expect(requests[0]).toContain(
      "/runs?limit=50&offset=10&conversation_id=conv-9"
    )
  })

  test("uploads files as a multipart form", async () => {
    const requests: Array<{ url: string; body: unknown }> = []
    fetchHandler = (url, init) => {
      requests.push({ url, body: init?.body })
      return jsonResponse(
        [
          {
            id: "f1",
            filename: "a.txt",
            content_type: "text/plain",
            size_bytes: 1,
            category: "document",
          },
        ],
        201
      )
    }
    const file = new File(["x"], "a.txt", { type: "text/plain" })

    const uploaded = await uploadPublicAgentFiles("agent-1", "token", [file])

    expect(requests[0]?.url).toContain("/uploads")
    const body = requests[0]?.body
    expect(body).toBeInstanceOf(FormData)
    expect((body as FormData).getAll("files")).toHaveLength(1)
    expect(uploaded[0]?.id).toBe("f1")
  })

  test("fetches a single public run", async () => {
    const requests: string[] = []
    fetchHandler = (url) => {
      requests.push(url)
      return jsonResponse(run())
    }

    await getPublicAgentRun("agent-1", "token", "run-1")

    expect(requests[0]).toContain("/runs/run-1")
  })

  test("lists tool calls for a run", async () => {
    const requests: string[] = []
    fetchHandler = (url) => {
      requests.push(url)
      return jsonResponse([])
    }

    await listPublicAgentRunToolCalls("agent-1", "token", "run-1")

    expect(requests[0]).toContain("/runs/run-1/tool-calls")
  })

  test("resolves tool calls with approve or reject", async () => {
    const calls: string[] = []
    fetchHandler = (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${url}`)
      return jsonResponse(run())
    }

    await resolvePublicAgentRunToolCall(
      "agent-1",
      "token",
      "run-1",
      "call-1",
      "approve"
    )
    await resolvePublicAgentRunToolCall(
      "agent-1",
      "token",
      "run-1",
      "call-1",
      "reject"
    )

    expect(calls[0]).toContain("/tool-calls/call-1/approve")
    expect(calls[1]).toContain("/tool-calls/call-1/reject")
    expect(calls.every((call) => call.startsWith("POST"))).toBe(true)
  })

  test("reconnects a public stream using the durable cursor", async () => {
    const urls: string[] = []
    let streamCalls = 0
    fetchHandler = (url) => {
      urls.push(url)
      streamCalls += 1
      if (streamCalls === 1) {
        return sseResponse([
          { type: "answer_delta", sequence: 9, delta: "part" },
        ])
      }
      return sseResponse([
        {
          type: "complete",
          sequence: 10,
          run: run({ status: "succeeded", result: "done" }),
        },
      ])
    }

    const events: string[] = []
    await observePublicAgentRun("agent-1", "token", "run-1", (event) =>
      events.push(event.type)
    )

    expect(events).toEqual(["answer_delta", "complete"])
    expect(urls[1]).toContain("after=9")
  })

  test("normalizes an immediately failed public run into an error event", async () => {
    fetchHandler = () =>
      jsonResponse(run({ status: "failed", result: "", error: "早失败" }), 201)

    const events: string[] = []
    await streamPublicAgentRun("agent-1", "token", "q", (event) =>
      events.push(event.type)
    )

    expect(events).toEqual(["run", "error"])
  })
})

// ---------------------------------------------------------------------------
// Public workflow API
// ---------------------------------------------------------------------------

describe("public workflow API", () => {
  test("loads a workflow profile", async () => {
    let requestedUrl = ""
    fetchHandler = (url) => {
      requestedUrl = url
      return jsonResponse(workflowProfile())
    }

    const profile = await getPublicWorkflowProfile("wf-1", "token")

    expect(requestedUrl).toContain("/workflows/wf-1/profile")
    expect(profile.name).toBe("公开流程")
  })

  test("initializes profile and conversations together", async () => {
    const requests: string[] = []
    fetchHandler = (url) => {
      requests.push(url)
      return url.includes("/conversations")
        ? jsonResponse({ items: [] })
        : jsonResponse(workflowProfile())
    }

    const result = await initializePublicWorkflow("wf-1", "token")

    expect(
      requests.map((url) =>
        url.includes("/conversations") ? "conv" : "profile"
      )
    ).toEqual(["profile", "conv"])
    expect(result.conversations.items).toEqual([])
  })

  test("lists workflow runs with a conversation filter", async () => {
    const requests: string[] = []
    fetchHandler = (url) => {
      requests.push(url)
      return jsonResponse({ items: [workflowRun()] })
    }

    const result = await listPublicWorkflowRuns("wf-1", "conv-1", "token")

    expect(requests[0]).toContain("/runs?limit=200&conversation_id=conv-1")
    expect(result.items[0]?.id).toBe("wf-run-1")
  })

  test("creates a workflow run with question, files and conversation", async () => {
    let body = ""
    fetchHandler = (url, init) => {
      body = String(init?.body ?? "")
      return jsonResponse(workflowRun(), 201)
    }

    await createPublicWorkflowRun("wf-1", "token", "问题", "conv-1", ["f1"])

    expect(JSON.parse(body)).toEqual({
      question: "问题",
      file_ids: ["f1"],
      conversation_id: "conv-1",
    })
  })

  test("uploads workflow files as multipart form data", async () => {
    const requests: Array<{ url: string; body: unknown }> = []
    fetchHandler = (url, init) => {
      requests.push({ url, body: init?.body })
      return jsonResponse(
        [
          {
            id: "wf-f1",
            filename: "b.pdf",
            content_type: "application/pdf",
            size_bytes: 2,
            category: "document",
          },
        ],
        201
      )
    }
    const file = new File(["y"], "b.pdf", { type: "application/pdf" })

    const uploaded = await uploadPublicWorkflowFiles("wf-1", "token", [file])

    expect(requests[0]?.url).toContain("/uploads")
    const body = requests[0]?.body
    expect(body).toBeInstanceOf(FormData)
    expect((body as FormData).getAll("files")).toHaveLength(1)
    expect(uploaded[0]?.id).toBe("wf-f1")
  })

  test("submits a pending workflow form", async () => {
    let body = ""
    fetchHandler = (url, init) => {
      body = String(init?.body ?? "")
      return jsonResponse(workflowRun())
    }

    await submitPublicWorkflowForm("wf-1", "token", "run-1", "node-2", {
      answer: "42",
    })

    expect(JSON.parse(body)).toEqual({
      runtime_node_id: "node-2",
      form_data: { answer: "42" },
    })
  })

  test("observes a workflow run stream with authorization", async () => {
    const requests: Array<{ url: string; auth: string | null }> = []
    fetchHandler = (url, init) => {
      requests.push({
        url,
        auth: new Headers(init?.headers).get("Authorization"),
      })
      return sseResponse([
        {
          type: "complete",
          sequence: 1,
          run: workflowRun(),
        },
      ])
    }

    const events: string[] = []
    await observePublicWorkflowRun("wf-1", "token", "wf-run-1", (event) =>
      events.push(event.type)
    )

    expect(events).toEqual(["complete"])
    expect(requests[0]?.url).toContain("/runs/wf-run-1/stream?after=0")
    expect(requests[0]?.auth).toBe("Bearer token")
  })

  test("fetches workflow API documentation with an API key", async () => {
    let auth = ""
    fetchHandler = (url, init) => {
      auth = new Headers(init?.headers).get("Authorization") ?? ""
      return jsonResponse({
        id: "wf-1",
        name: "公开流程",
        application_type: "workflow",
      })
    }

    await getWorkflowApiDocumentation("wf-1", "nxf_key")

    expect(auth).toBe("Bearer nxf_key")
  })
})

// ---------------------------------------------------------------------------
// run-stream edge cases
// ---------------------------------------------------------------------------

describe("observeSseStream edge cases", () => {
  test("backs off retryable failures and completes", async () => {
    const delays: number[] = []
    globalThis.setTimeout = ((callback: () => void, delay?: number) => {
      delays.push(delay ?? 0)
      queueMicrotask(callback)
      return 1
    }) as typeof setTimeout
    let streamCalls = 0
    fetchHandler = (url) => {
      if (!url.includes("/stream")) return jsonResponse({})
      streamCalls += 1
      if (streamCalls < 3) return new Response("", { status: 503 })
      return sseResponse([
        { type: "complete", sequence: 1, run: workflowRun() },
      ])
    }

    await observePublicWorkflowRun("wf-1", "token", "wf-run-1", () => {})

    expect(delays).toEqual([250, 500])
  })

  test("rejects on non-retryable stream responses", async () => {
    fetchHandler = () => new Response("", { status: 403 })

    try {
      await observePublicAgentRun("agent-1", "token", "run-1", () => {})
      throw new Error("observePublicAgentRun should reject")
    } catch (error) {
      expect((error as Error).message).toContain("status 403")
    }
  })

  test("rejects immediately when the signal aborts during a retry wait", async () => {
    const controller = new AbortController()
    let callCount = 0
    fetchHandler = () => {
      callCount += 1
      if (callCount === 1) {
        setTimeout(() => controller.abort(), 5)
      }
      return new Response("", { status: 503 })
    }

    await expect(
      observePublicAgentRun(
        "agent-1",
        "token",
        "run-1",
        () => {},
        controller.signal
      )
    ).rejects.toThrow(/abort/i)
  })

  test("rejects when the signal is already aborted on retry", async () => {
    const controller = new AbortController()
    fetchHandler = () => {
      controller.abort()
      return new Response("", { status: 503 })
    }

    await expect(
      observePublicAgentRun(
        "agent-1",
        "token",
        "run-1",
        () => {},
        controller.signal
      )
    ).rejects.toThrow(/abort/i)
  })

  test("rejects when the stream response has no body", async () => {
    const controller = new AbortController()
    fetchHandler = () => {
      controller.abort()
      return sseStreamResponse(null)
    }

    await expect(
      observePublicWorkflowRun(
        "wf-1",
        "token",
        "wf-run-1",
        () => {},
        controller.signal
      )
    ).rejects.toThrow(/abort/i)
  })

  test("rejects invalid JSON in an SSE data field", async () => {
    const controller = new AbortController()
    fetchHandler = () => {
      controller.abort()
      return sseStreamResponse("data: not-json\n\n")
    }

    await expect(
      observePublicAgentRun(
        "agent-1",
        "token",
        "run-1",
        () => {},
        controller.signal
      )
    ).rejects.toThrow(/abort/i)
  })

  test("reconnects without dispatching a final SSE event missing its blank line", async () => {
    const urls: string[] = []
    const events: string[] = []
    const complete = { type: "complete", sequence: 4, run: workflowRun() }
    let streamCalls = 0
    fetchHandler = (url) => {
      urls.push(url)
      streamCalls += 1
      if (streamCalls === 1) {
        return sseStreamResponse(
          sseFrame({
            type: "answer_delta",
            sequence: 3,
            live_sequence: "1700000000000-0",
            node_id: "n1",
            delta: "部分",
          }) + sseFrame(complete).slice(0, -1)
        )
      }
      return sseResponse([complete])
    }

    await observePublicWorkflowRun("wf-1", "token", "wf-run-1", (event) =>
      events.push(event.type)
    )

    expect(events).toEqual(["answer_delta", "complete"])
    expect(urls[1]).toContain("after=3")
    expect(urls[1]).toContain("live_after=1700000000000-0")
  })
})

// ---------------------------------------------------------------------------
// public-agent-chat pure helpers
// ---------------------------------------------------------------------------

describe("public-agent-chat helpers", () => {
  test("derives tool names and expandability", () => {
    expect(
      publicToolName({
        id: "t1",
        type: "tool",
        status: "succeeded",
        stage: "succeeded",
        turn: 1,
        count: null,
        tool_label: "Web search",
        tool_name: "web_search",
        hits: [],
      })
    ).toBe("Web search")
    expect(
      publicToolName({
        id: "t2",
        type: "tool",
        status: "succeeded",
        stage: "succeeded",
        turn: 1,
        count: null,
        tool_name: "web_search",
        hits: [],
      })
    ).toBe("web_search")
    expect(
      publicToolName(
        {
          id: "t3",
          type: "tool",
          status: "succeeded",
          stage: "succeeded",
          turn: 1,
          count: null,
          tool_label: "Create document or page",
          tool_name: "create_artifact",
          hits: [],
        },
        t
      )
    ).toBe("创建文件")
    expect(
      hasPublicToolDetails({
        id: "k1",
        type: "knowledge",
        status: "succeeded",
        stage: "succeeded",
        turn: 1,
        count: null,
        hits: [],
      })
    ).toBe(true)
    expect(
      hasPublicToolDetails({
        id: "k2",
        type: "knowledge",
        status: "running",
        stage: "running",
        turn: 1,
        count: null,
        hits: [],
      })
    ).toBe(false)
    expect(
      hasPublicToolDetails({
        id: "t3",
        type: "tool",
        status: "succeeded",
        stage: "succeeded",
        turn: 1,
        count: null,
        input: {},
        output: null,
        hits: [],
      })
    ).toBe(false)
  })

  test("merges a run snapshot over the placeholder", () => {
    const placeholder = run({
      id: "pending-1",
      status: "running",
      result: "",
      progress: [knowledgeEvent("k1", "running")],
    })
    const merged = mergePublicRunEvent(
      [placeholder],
      "run-1",
      {
        type: "run",
        sequence: 0,
        run: run({
          id: "run-1",
          status: "running",
          result: "开场",
          progress: [],
        }),
      },
      "pending-1"
    )[0]

    expect(merged.id).toBe("run-1")
    expect(merged.result).toBe("开场")
    // Progress is kept from the placeholder until the snapshot supplies one.
    expect(merged.progress).toHaveLength(1)
    expect(merged.live_stream_epoch).toBeUndefined()
  })

  test("keeps only the matching run on approval_required", () => {
    const other = run({ id: "run-2", status: "running" })
    const target = run({ id: "run-1", status: "running" })
    const merged = mergePublicRunEvent(
      [other, target],
      "run-1",
      { type: "approval_required", call_id: "call-1", reason: "确认" },
      "pending-1"
    )

    expect(merged[0]?.status).toBe("running")
    expect(merged[1]?.status).toBe("awaiting_approval")
  })

  test("keeps approvals distinct across turns and ignores late approval snapshots", () => {
    const call = {
      ...TOOL_CALL,
      tool_name: "update_automation",
      tool_kind: "builtin",
    } satisfies AgentToolCall
    const next = { ...call, turn: 2 }
    const approved = applyToolDecision([call, next], "1:call-1", "approve")
    expect(approved.map((item) => item.status)).toEqual([
      "approved",
      "awaiting_approval",
    ])
    expect(mergeToolCallApprovals(approved, [call, next])).toEqual(approved)
    const uncertain = { ...call, status: "uncertain" as const }
    expect(mergeToolCallApprovals(approved, [uncertain])).toEqual([uncertain])
    expect(applyToolDecision([uncertain], "1:call-1", "approve")).toEqual([
      uncertain,
    ])
    const rejected = applyToolDecision([uncertain], "1:call-1", "reject")
    expect(mergeToolCallApprovals(rejected, [uncertain])[0]?.status).toBe(
      "rejected"
    )
  })

  test("keeps an approval visible beside its streamed preparing row", () => {
    const preparing = toolEvent("preparing-call-1", "running", {
      stage: "preparing",
      tool_name: "web_search",
      tool_kind: "mcp",
      server_name: "Tavily",
    })

    expect(unrenderedPublicToolCalls([preparing], [TOOL_CALL])).toEqual([
      TOOL_CALL,
    ])
    expect(visiblePublicToolProgress([preparing], [TOOL_CALL])).toEqual([])
    expect(
      unrenderedPublicToolCalls(
        [preparing],
        [{ ...TOOL_CALL, status: "running" }]
      )
    ).toEqual([])
    const executing = {
      ...preparing,
      id: "running-call-1",
      stage: "running" as const,
    }
    const approved = { ...TOOL_CALL, status: "approved" as const }
    expect(unrenderedPublicToolCalls([preparing], [approved])).toEqual([
      approved,
    ])
    expect(
      unrenderedPublicToolCalls([preparing, executing], [approved])
    ).toEqual([])
    expect(
      visiblePublicToolProgress([preparing, executing], [TOOL_CALL])
    ).toEqual([executing])
  })

  test("leaves unrelated runs untouched for terminal events", () => {
    const merged = mergePublicRunEvent(
      [run({ id: "run-1", status: "running" })],
      "run-1",
      {
        type: "complete",
        sequence: 1,
        run: run({ id: "run-9", status: "succeeded" }),
      },
      "pending-1"
    )[0]

    expect(merged.id).toBe("run-1")
    expect(merged.status).toBe("running")
  })

  test("keeps non-matching runs when a run snapshot arrives", () => {
    const placeholder = run({ id: "pending-1", status: "running", result: "" })
    const other = run({ id: "run-2", status: "running" })
    const merged = mergePublicRunEvent(
      [placeholder, other],
      "run-1",
      {
        type: "run",
        sequence: 0,
        run: run({ id: "run-1", status: "running", result: "开场" }),
      },
      "pending-1"
    )

    expect(merged[0]?.id).toBe("run-1")
    expect(merged[1]?.id).toBe("run-2")
    expect(merged[1]?.status).toBe("running")
  })

  test("moves answer reasoning off the analysis progress", () => {
    const base = run({
      id: "run-1",
      status: "running",
      result: "",
      progress: [
        {
          id: "analysis-1",
          type: "analysis",
          status: "running",
          stage: "analyzing",
          turn: 1,
          count: null,
          reasoning: "思考中",
          hits: [],
        },
      ],
    })
    const merged = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "progress",
        sequence: 1,
        event: {
          id: "answer-1",
          type: "answer",
          status: "succeeded",
          stage: "succeeded",
          turn: 1,
          count: null,
          reasoning: "思考中",
          hits: [],
        },
      },
      "pending-1"
    )[0]

    expect(merged.progress).toHaveLength(2)
    expect(merged.progress[0]).toMatchObject({
      type: "analysis",
      reasoning: "",
    })
    expect(merged.progress[1]).toMatchObject({
      type: "answer",
      reasoning: "思考中",
    })
  })

  test("ignores stale reasoning deltas and unrelated answer deltas", () => {
    const base = run({
      id: "run-1",
      status: "running",
      result: "Hello",
      live_stream_epoch: "worker-1",
      live_stream_cursor: "1700000000000-1",
    })
    const other = run({ id: "run-2", status: "running", result: "Keep" })

    const staleReasoning = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "reasoning_delta",
        stream_epoch: "worker-1",
        live_sequence: "1700000000000-1",
        turn: 1,
        delta: " old",
      },
      "pending-1"
    )[0]
    expect(staleReasoning.result).toBe("Hello")
    expect(staleReasoning.progress).toEqual([])

    const merged = mergePublicRunEvent(
      [base, other],
      "run-1",
      {
        type: "answer_delta",
        stream_epoch: "worker-1",
        live_sequence: "1700000000000-1",
        delta: " dup",
      },
      "pending-1"
    )
    expect(merged[0]?.result).toBe("Hello")
    expect(merged[1]?.result).toBe("Keep")
  })

  test("ignores stale answer deltas and resets text on worker takeover", () => {
    const base = run({
      id: "run-1",
      status: "running",
      result: "Hello",
      live_stream_epoch: "worker-1",
      live_stream_cursor: "1700000000000-1",
    })
    const stale = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "answer_delta",
        stream_epoch: "worker-1",
        live_sequence: "1700000000000-1",
        delta: " dup",
      },
      "pending-1"
    )[0]
    expect(stale.result).toBe("Hello")

    const takenOver = mergePublicRunEvent(
      [base],
      "run-1",
      {
        type: "answer_delta",
        stream_epoch: "worker-2",
        live_sequence: "1700000000001-0",
        delta: "New",
      },
      "pending-1"
    )[0]
    expect(takenOver.result).toBe("New")
    expect(takenOver.live_stream_epoch).toBe("worker-2")
    expect(takenOver.live_stream_cursor).toBe("1700000000001-0")

    const reset = mergePublicRunEvent(
      [takenOver],
      "run-1",
      {
        type: "answer_reset",
        stream_epoch: "worker-2",
        live_sequence: "1700000000002-0",
      },
      "pending-1"
    )[0]
    expect(reset.result).toBe("")
    expect(reset.live_stream_cursor).toBe("1700000000002-0")

    const settled = mergePublicRunEvent(
      [
        run({
          id: "run-1",
          status: "running",
          result: "First answer",
          session_inputs: [
            {
              sequence: 42,
              run_id: "run-1",
              input_id: "follow",
              mode: "follow_up",
              content: "Second question",
              status: "queued",
              previous_answer: null,
            },
          ],
        }),
      ],
      "run-1",
      {
        type: "answer_reset",
        applied_inputs: [
          {
            sequence: 42,
            input_id: "follow",
            mode: "follow_up",
            content: "Second question",
            previous_answer_turn: 3,
          },
        ],
      },
      "pending-1"
    )[0]
    expect(settled.result).toBe("")
    expect(settled.session_inputs?.[0]).toMatchObject({
      sequence: 42,
      status: "applied",
      previous_answer: "First answer",
      previous_answer_turn: 3,
    })

    const handoffBeforeInputResponse = mergePublicRunEvent(
      [run({ id: "run-1", status: "running", result: "First answer" })],
      "run-1",
      {
        type: "answer_reset",
        applied_inputs: [
          {
            sequence: 42,
            input_id: "follow",
            mode: "follow_up",
            content: "Second question",
            previous_answer_turn: 3,
          },
        ],
      },
      "pending-1"
    )[0]
    expect(handoffBeforeInputResponse.session_inputs?.[0]).toMatchObject({
      input_id: "follow",
      previous_answer: "First answer",
      previous_answer_turn: 3,
      status: "applied",
    })
  })

  test("keeps provisional answer and tool work with the completed question", () => {
    const progress = [
      { id: "draft", type: "answer", turn: 1 },
      { id: "tool", type: "tool", turn: 2 },
      { id: "final", type: "answer", turn: 3 },
      { id: "follow-up", type: "analysis", turn: 4 },
    ] as ReturnType<typeof run>["progress"]
    const segments = splitPublicRunProgress(
      run({
        progress,
        session_inputs: [
          {
            sequence: 42,
            run_id: "run-1",
            input_id: "follow",
            mode: "follow_up",
            content: "Second question",
            status: "applied",
            previous_answer: "First answer",
            previous_answer_turn: 3,
          },
        ],
      })
    )
    expect(segments.map((segment) => segment.map((event) => event.id))).toEqual(
      [["draft", "tool", "final"], ["follow-up"]]
    )
  })

  test("cancels the active public stream", () => {
    const controller = new AbortController()
    const ref = { current: controller }

    cancelPublicAgentStream(ref)

    expect(ref.current).toBeNull()
    expect(controller.signal.aborted).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Background conversations
// ---------------------------------------------------------------------------

test.each(["agent", "workflow"])(
  "previews the %s answer on keyboard focus only in the desktop history",
  async (kind) => {
    const question = "会议安排"
    const answer = "明天上午九点开会。"
    const isAgent = kind === "agent"
    const item = isAgent
      ? { ...conversation("conv-1", question), result: answer }
      : workflowRun({ inputs: { question }, outputs: { answer } })
    fetchHandler = (url) => {
      if (url.endsWith("/profile"))
        return jsonResponse(isAgent ? PROFILE : workflowProfile())
      if (url.includes("/conversations")) return jsonResponse({ items: [item] })
      return jsonResponse({ items: [] })
    }
    renderPage(
      isAgent ? (
        <PublicAgentChat agentId="agent-1" />
      ) : (
        <PublicWorkflowChat workflowId="wf-1" />
      )
    )
    const chat = await screen.findByRole("button", { name: question })
    const title = within(chat).getByText(question)
    expect(title.classList.contains("text-sm")).toBe(true)
    expect(title.classList.contains("font-normal")).toBe(true)
    fireEvent.focus(chat)
    const preview = await screen.findByRole("tooltip")
    expect(preview.textContent).toContain(answer)
    expect(preview.textContent).toContain(isAgent ? "公开助手" : "公开流程")
    expect(preview.querySelector("time")).toBeTruthy()
    fireEvent.blur(chat)
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull())
    fireEvent.click(screen.getByLabelText("打开历史记录"))
    const drawer = within(await screen.findByRole("dialog"))
    fireEvent.focus(drawer.getByRole("button", { name: question }))
    expect(screen.queryByRole("tooltip")).toBeNull()
  }
)

test.each(["agent", "workflow"])(
  "keeps the first %s reply spinning in history after starting a new chat",
  async (kind) => {
    const pending = Promise.withResolvers<Response>()
    const question = "分析项目成本"
    const live = { status: "running", finished_at: null }
    const started =
      kind === "agent"
        ? run({ ...live, question, result: "" })
        : workflowRun({ ...live, inputs: { question } })
    const requests: string[] = []
    let finished = false
    fetchHandler = (url) => {
      requests.push(url)
      if (url.endsWith("/profile"))
        return jsonResponse(kind === "agent" ? PROFILE : workflowProfile())
      if (url.includes("/conversations"))
        return jsonResponse({
          items: finished ? [{ ...started, status: "succeeded", run_count: 1 }] : [],
        })
      if (url.endsWith("/runs")) return jsonResponse(started, 201)
      if (url.includes("/stream")) return pending.promise
      return jsonResponse({ items: [] })
    }
    renderPage(
      kind === "agent" ? (
        <PublicAgentChat agentId="agent-1" />
      ) : (
        <PublicWorkflowChat workflowId="wf-1" />
      )
    )
    await screen.findByLabelText("请输入问题")
    sendMessage(question)
    await waitFor(() =>
      expect(requests.some((url) => url.includes("/stream"))).toBe(true)
    )
    const history = within(document.querySelector("aside")!)
    fireEvent.click(history.getByRole("button", { name: "新建对话" }))
    const oldChat = history.getByRole("button", { name: question })
    const row = within(oldChat.parentElement!)
    const spinner = row.getByRole("status", { name: "正在生成回答" })
    expect(spinner.querySelector(".animate-spin")).toBeTruthy()
    expect(row.getByRole("button", { name: "更多" })).toBeTruthy()
    const input = screen.getByLabelText("请输入问题") as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: "下一条草稿" } })
    finished = true
    fireEvent(document, new Event("visibilitychange"))
    await waitFor(() => expect(row.queryAllByRole("status")).toHaveLength(0))
    expect(input.value).toBe("下一条草稿")
    expect(
      requests.some((url) =>
        url.endsWith("/conversations?conversation_id=conv-1")
      )
    ).toBe(true)
    expect(requests.some((url) => url.endsWith("/cancel"))).toBe(false)
    expect(history.getByRole("button", { name: question })).toBeTruthy()
    pending.resolve(sseResponse([]))
  }
)

test("tracks only background work across a restored history and the mobile drawer", async () => {
  const items = [
    { ...conversation("c1", "独立分析"), status: "awaiting_child_v2" },
    { ...conversation("c2", "排队问题"), status: "queued" },
    { ...conversation("c3", "等待确认"), status: "awaiting_approval_v2" },
    { ...conversation("c4", "等待补充"), status: "awaiting_input" },
    { ...conversation("c5", "当前问题"), status: "running_v2" },
  ]
  const requests: string[] = []
  fetchHandler = agentFetchHandler({ conversations: { items } }, requests)
  renderPage(<PublicAgentChat agentId="agent-1" initialConversationId="c5" />)
  await screen.findByRole("button", { name: "独立分析" })
  fireEvent.click(screen.getByLabelText("打开历史记录"))
  const drawer = within(await screen.findByRole("dialog"))
  expect(drawer.getAllByRole("status")).toHaveLength(2)
  expect(drawer.getByRole("status", { name: "等待子任务" })).toBeTruthy()
  expect(drawer.getByRole("status", { name: "等待执行" })).toBeTruthy()
  items[0].status = "failed"
  items[1].status = "cancelled"
  await act(async () => {
    fireEvent(document, new Event("visibilitychange"))
  })
  await waitFor(() => expect(drawer.queryAllByRole("status")).toHaveLength(0))
  fireEvent(document, new Event("visibilitychange"))
  expect(requests.filter((url) => url.includes("/conversations?"))).toEqual([
    "GET /api/v1/public/agents/agent-1/conversations?conversation_id=c1&conversation_id=c2",
  ])
  expect(
    drawer.getByRole("button", { name: "当前问题" }).getAttribute("aria-current")
  ).toBe("page")
})

test("discards a late background response after reopening a running chat", async () => {
  const pending = Promise.withResolvers<Response>()
  const refresh = Promise.withResolvers<Response>()
  const item = conversation("conv-1", "已有对话")
  const history = agentFetchHandler({
    conversations: { items: [item] },
    history: { items: [run({ status: "running", result: "回答中" })] },
    streamResponses: [() => pending.promise, () => pending.promise],
  })
  const signals: AbortSignal[] = []
  fetchHandler = (url, init) => {
    if (!url.includes("/conversations?")) return history(url, init)
    signals.push(init!.signal!)
    return refresh.promise
  }
  renderPage(<PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />)
  await screen.findByText("回答中")
  const sidebar = within(document.querySelector("aside")!)
  const newChat = sidebar.getByRole("button", { name: "新建对话" })
  fireEvent.click(newChat)
  expect(sidebar.getByRole("status", { name: "正在生成回答" })).toBeTruthy()
  fireEvent(document, new Event("visibilitychange"))
  fireEvent(document, new Event("visibilitychange"))
  expect(signals).toHaveLength(1)
  fireEvent.click(sidebar.getByRole("button", { name: "已有对话" }))
  expect(signals[0].aborted).toBe(true)
  expect(sidebar.queryByRole("status")).toBeNull()
  await screen.findByText("回答中")
  fireEvent.click(newChat)
  await act(async () => {
    refresh.resolve(jsonResponse({ items: [item] }))
  })
  expect(sidebar.getByRole("status", { name: "正在生成回答" })).toBeTruthy()
  pending.resolve(sseResponse([]))
})

describe("PublicWorkflowChat", () => {
  beforeEach(() => {
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL("https://nexaflow.example/chat/wf-1")
  })

  test("reuses the workflow profile after the Agent lookup returns 404", async () => {
    const requests: string[] = []
    fetchHandler = (url) => {
      requests.push(url)
      if (url.includes("/agents/")) return jsonResponse({}, 404)
      if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
      if (url.endsWith("/runs")) return jsonResponse(workflowRun())
      return jsonResponse({ items: [] })
    }
    renderPage(
      <PublicApplicationChat
        applicationId="wf-1"
        initialConversationId={null}
      />
    )
    await screen.findByRole("heading", { name: "公开流程" })
    expect(screen.queryByText("接入微信")).toBeNull()
    expect(requests).toEqual([
      "/api/v1/public/agents/wf-1/profile",
      "/api/v1/public/workflows/wf-1/profile",
      "/api/v1/public/workflows/wf-1/conversations",
    ])
    sendMessage("流程内容")
    await waitFor(() =>
      expect(
        requests.filter((url) => url.endsWith("/conversations"))
      ).toHaveLength(2)
    )
    expect(requests.filter((url) => url.endsWith("/profile"))).toHaveLength(2)
  })

  test("keeps a deep-linked run visible when the conversation list finishes last", async () => {
    const conversations = Promise.withResolvers<Response>()
    fetchHandler = (url) => {
      if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
      if (url.endsWith("/conversations")) return conversations.promise
      return jsonResponse({
        items: [workflowRun({ inputs: { question: "已加载的问题" } })],
      })
    }
    await act(async () => {
      renderPage(
        <PublicWorkflowChat workflowId="wf-1" initialConversationId="conv-1" />
      )
    })
    await act(async () => {
      conversations.resolve(jsonResponse({ items: [] }))
    })
    expect(screen.getByText("已加载的问题")).toBeTruthy()
    expect(
      (screen.getByLabelText("请输入问题") as HTMLTextAreaElement).disabled
    ).toBe(false)
  })

  test("ignores a late run creation after switching to a different conversation", async () => {
    const creation = Promise.withResolvers<Response>()
    let creating = false
    fetchHandler = (url) => {
      if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
      if (url.endsWith("/conversations")) {
        return jsonResponse({
          items: [
            { conversation_id: "conv-1", inputs: { question: "之前的流程" } },
          ],
        })
      }
      if (url.endsWith("/runs")) {
        creating = true
        return creation.promise
      }
      return jsonResponse({ items: [] })
    }
    renderPage(<PublicWorkflowChat workflowId="wf-1" />)
    const input = (await screen.findByLabelText(
      "请输入问题"
    )) as HTMLTextAreaElement
    sendMessage("开始新流程")
    await waitFor(() => expect(creating).toBe(true))
    fireEvent.click(screen.getByRole("button", { name: "之前的流程" }))
    await waitFor(() => expect(input.disabled).toBe(false))
    expect(window.location.search).toBe("?conversation_id=conv-1")
    fireEvent.change(input, { target: { value: "新的草稿" } })
    await act(async () => {
      creation.resolve(jsonResponse(workflowRun({ conversation_id: "conv-2" })))
    })
    expect(window.location.search).toBe("?conversation_id=conv-1")
    expect(input.value).toBe("新的草稿")
  })

  test("does not create a run after leaving a pending upload", async () => {
    const upload = Promise.withResolvers<Response>()
    const posts: string[] = []
    fetchHandler = (url, init) => {
      if (init?.method === "POST") posts.push(url)
      if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
      if (url.endsWith("/uploads")) return upload.promise
      return jsonResponse({ items: [] })
    }
    renderPage(<PublicWorkflowChat workflowId="wf-1" />)
    const input = (await screen.findByLabelText(
      "请输入问题"
    )) as HTMLTextAreaElement
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(["a"], "a.pdf")] },
    })
    sendMessage("上传文件")
    await waitFor(() => expect(posts).toHaveLength(1))
    fireEvent.click(screen.getAllByRole("button", { name: "新建对话" })[0])
    fireEvent.change(input, { target: { value: "新对话" } })
    await act(async () => {
      upload.resolve(jsonResponse([{ id: "file-1" }]))
    })
    expect(posts).toEqual(["/api/v1/public/workflows/wf-1/uploads"])
    expect(input.value).toBe("新对话")
    expect(input.disabled).toBe(false)
  })

  test("switches conversations without remounting the public chat page", async () => {
    const workflowConversation = (
      conversationId: string,
      question: string
    ) => ({
      conversation_id: conversationId,
      inputs: { question },
      outputs: {},
      status: "succeeded",
      run_count: 1,
      created_at: "2026-08-10T00:00:00Z",
      updated_at: "2026-08-10T00:00:01Z",
    })
    fetchHandler = (url) => {
      if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
      if (url.includes("/conversations")) {
        return jsonResponse({
          items: [
            workflowConversation("conv-1", "第一个流程"),
            workflowConversation("conv-2", "第二个流程"),
          ],
        })
      }
      if (url.includes("/runs?")) return jsonResponse({ items: [] })
      return jsonResponse({})
    }

    renderPage(<PublicWorkflowChat workflowId="wf-1" />)
    expect(
      await screen.findByRole("heading", { name: "公开流程" })
    ).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: /第二个流程/ }))

    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: /第二个流程/ })
          .getAttribute("aria-current")
      ).toBe("page")
    )
    expect(
      new URLSearchParams(window.location.search).get("conversation_id")
    ).toBe("conv-2")
    expect(replaced).toEqual([])
    const input = screen.getByLabelText("请输入问题") as HTMLTextAreaElement
    await waitFor(() => expect(input.disabled).toBe(false))
    fireEvent.change(input, { target: { value: "保留草稿" } })
    fireEvent.click(screen.getByRole("button", { name: /第二个流程/ }))
    expect(input.disabled).toBe(false)
    expect(input.value).toBe("保留草稿")
  })

  test("shows accumulated attachments and lets users remove them", async () => {
    fetchHandler = (url) => {
      if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
      if (url.includes("/conversations")) return jsonResponse({ items: [] })
      return jsonResponse({})
    }

    renderPage(<PublicWorkflowChat workflowId="wf-1" />)
    await screen.findByRole("heading", { name: "公开流程" })

    const input = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    fireEvent.change(input, {
      target: {
        files: [new File(["a"], "a.pdf", { type: "application/pdf" })],
      },
    })
    fireEvent.change(input, {
      target: {
        files: [new File(["b"], "b.pdf", { type: "application/pdf" })],
      },
    })

    expect(screen.getByText("a.pdf")).toBeTruthy()
    expect(screen.getByText("b.pdf")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("移除 a.pdf"))
    expect(screen.queryByText("a.pdf")).toBeNull()
    expect(screen.getByText("b.pdf")).toBeTruthy()
  })

  test("shows voice input only when the workflow has enabled it", async () => {
    let voiceEnabled = false
    fetchHandler = (url) => {
      if (url.endsWith("/profile")) {
        const profile = workflowProfile()
        return jsonResponse({
          ...profile,
          interaction_config: {
            ...profile.interaction_config,
            ...(voiceEnabled ? { stt_type: "BROWSER" } : {}),
          },
        })
      }
      if (url.includes("/conversations")) return jsonResponse({ items: [] })
      return jsonResponse({})
    }

    renderPage(<PublicWorkflowChat workflowId="wf-1" />)
    await screen.findByRole("heading", { name: "公开流程" })
    expect(screen.queryByRole("button", { name: "开始语音输入" })).toBeNull()
    cleanup()

    voiceEnabled = true
    renderPage(<PublicWorkflowChat workflowId="wf-1" />)
    await screen.findByRole("heading", { name: "公开流程" })
    expect(screen.getByRole("button", { name: "开始语音输入" })).toBeTruthy()
  })

  test("renders workflow runs as chat messages with an expandable node process", async () => {
    fetchHandler = (url) => {
      if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
      if (url.includes("/conversations")) {
        return jsonResponse({
          items: [
            {
              conversation_id: "conv-1",
              inputs: { question: "查一下流程" },
              outputs: { answer: "流程已完成" },
              status: "succeeded",
              run_count: 1,
              created_at: "2026-08-10T00:00:00Z",
              updated_at: "2026-08-10T00:00:01Z",
            },
          ],
        })
      }
      if (url.includes("/runs?")) {
        return jsonResponse({
          items: [
            workflowRun({
              inputs: { question: "查一下流程" },
              outputs: { answer: "流程已完成" },
              progress: [
                {
                  id: "node-start",
                  node_id: "start",
                  node_title: "接收问题",
                  node_type: "start",
                  status: "succeeded",
                  error: null,
                  duration_ms: 12,
                  inputs: { question: "查一下流程" },
                  outputs: { question: "查一下流程" },
                },
              ],
            }),
          ],
        })
      }
      return jsonResponse({})
    }

    renderPage(
      <PublicWorkflowChat workflowId="wf-1" initialConversationId="conv-1" />
    )

    expect(
      await screen.findByRole("heading", { name: "公开流程" })
    ).toBeTruthy()
    expect(screen.getAllByText("查一下流程").length).toBeGreaterThan(0)
    expect(screen.getAllByText("流程已完成").length).toBeGreaterThan(0)
    expect(screen.getByText("接收问题")).toBeTruthy()
    expect(screen.getByText("执行过程")).toBeTruthy()
    expect(screen.getByText("12 毫秒")).toBeTruthy()
    expect(screen.queryByText('{"answer":"流程已完成"}')).toBeNull()
    fireEvent.click(screen.getByText("接收问题"))
    expect(screen.getByText("输入内容")).toBeTruthy()
    expect(
      screen.getAllByText(/"question": "查一下流程"/).length
    ).toBeGreaterThan(0)
    expect(screen.getByText("输出内容")).toBeTruthy()
    expect(screen.getByLabelText("请输入问题")).toBeTruthy()
    expect(screen.getByLabelText("发送问题")).toBeTruthy()
    expect(screen.queryByText("运行工作流")).toBeNull()
  })
})

describe("PublicAgentChat", () => {
  test("removes a stale scope explicitly and never carries references into a new chat", async () => {
    const routes = agentFetchHandler({
      conversations: {
        items: [{ ...conversation("prior", "Notes"), status: "succeeded" }],
      },
    })
    let bases = [{ id: "kb", name: "Office" }]
    fetchHandler = (url, init) =>
      url.endsWith("/chat-knowledge-bases")
        ? jsonResponse(bases)
        : routes(url, init)
    renderPage(<PublicAgentChat agentId="agent-1" />)
    async function open(name: string) {
      fireEvent.keyDown(await screen.findByLabelText("添加附件"), {
        key: "ArrowDown",
      })
      fireEvent.click(await screen.findByRole("menuitem", { name }))
      return within(await screen.findByRole("dialog", { name }))
    }
    let picker = await open("本轮知识库")
    fireEvent.click(picker.getByLabelText("指定知识库"))
    fireEvent.click(await picker.findByLabelText("Office"))
    fireEvent.click(picker.getByText("确认"))
    bases = []
    picker = await open("本轮知识库")
    await picker.findByText("所选知识库不可用，请重新选择。")
    expect(picker.getByText("确认").hasAttribute("disabled")).toBe(true)
    fireEvent.click(picker.getByText("取消"))
    expect(screen.getByLabelText("移除 知识库 · Office")).toBeTruthy()
    picker = await open("本轮知识库")
    fireEvent.click(picker.getByLabelText("全部"))
    fireEvent.click(picker.getByText("确认"))
    expect(screen.queryByText("知识库 · Office")).toBeNull()
    const history = await open("引用对话")
    fireEvent.click(await history.findByLabelText("Notes"))
    fireEvent.click(history.getByText("确认"))
    expect(screen.getByText("引用 · Notes")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "新建对话" }))
    expect(screen.queryByText("引用 · Notes")).toBeNull()
  })

  test("limits one-off references, keeps failed selections and sends an explicit empty knowledge scope", async () => {
    const bodies: Record<string, unknown>[] = []
    const items = [
      "current",
      "wx:1",
      "fs:2",
      "one",
      "two",
      "three",
      "four",
    ].map((id) => ({ ...conversation(id, id), status: "succeeded" }))
    items.push({ ...conversation("pending", "pending"), status: "running" })
    const routes = agentFetchHandler({
      conversations: { items },
      history: { items: [] },
      createRun(body) {
        bodies.push(body)
        if (bodies.length === 1) {
          return jsonResponse(
            { detail: "Referenced conversation is unavailable." },
            422
          )
        }
        return jsonResponse(
          run({
            conversation_id: "current",
            question: String(body.goal),
            knowledge_scope: [],
            conversation_references: [
              { conversation_id: "one", title: "First chat" },
            ],
            used_skills: ["pdf_skill"],
          }),
          201
        )
      },
    })
    let calls = 0
    fetchHandler = (url, init) => {
      if (url === "/api/v1/public/agents/agent-1/chat-knowledge-bases") {
        return ++calls === 1
          ? jsonResponse({}, 503)
          : jsonResponse([{ id: "base-id", name: "Base name" }])
      }
      return routes(url, init)
    }
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="current" />
    )
    async function open(name: string) {
      const add = await screen.findByLabelText("添加附件")
      await waitFor(() => expect(add.hasAttribute("disabled")).toBe(false))
      fireEvent.keyDown(add, { key: "ArrowDown" })
      fireEvent.click(await screen.findByRole("menuitem", { name }))
      return within(await screen.findByRole("dialog", { name }))
    }
    const kb = await open("本轮知识库")
    fireEvent.click(kb.getByLabelText("指定知识库"))
    fireEvent.click(await kb.findByText("重试"))
    fireEvent.click(await kb.findByLabelText("Base name"))
    fireEvent.click(kb.getByLabelText("关闭"))
    fireEvent.click(kb.getByText("确认"))
    const chats = await open("引用对话")
    await chats.findByLabelText("one")
    expect(chats.getAllByRole("checkbox")).toHaveLength(4)
    for (const title of ["one", "two", "three"]) {
      fireEvent.click(chats.getByLabelText(title))
    }
    expect(chats.getByLabelText("four").hasAttribute("disabled")).toBe(true)
    fireEvent.change(chats.getByRole("searchbox"), {
      target: { value: "none" },
    })
    expect(chats.getByText("没有匹配的对话")).toBeTruthy()
    fireEvent.click(chats.getByText("确认"))
    fireEvent.click(screen.getByLabelText("移除 引用 · three"))
    sendMessage("Summarize")
    await screen.findByText("引用的对话不可用，请重新选择或移除引用。")
    expect(screen.getByDisplayValue("Summarize")).toBeTruthy()
    expect(bodies[0].conversation_references).toEqual(["one", "two"])
    fireEvent.click(screen.getByLabelText("移除 引用 · two"))
    fireEvent.click(screen.getByLabelText("发送问题"))
    await screen.findByText("使用的技能 · 生成 PDF")
    expect(bodies[1].knowledge_base_ids).toEqual([])
    expect(bodies[1].conversation_references).toEqual(["one"])
    expect(screen.getByText("引用 · First chat")).toBeTruthy()
    expect(screen.getByText("本轮不检索知识库")).toBeTruthy()
    expect(screen.queryByLabelText("移除 本轮不检索知识库")).toBeNull()
  })

  function expectWelcome(composer: HTMLElement) {
    const welcome = composer.previousElementSibling
    const icon = welcome?.querySelector(
      '[data-slot="nexaflow-bot-avatar"][aria-hidden="true"]'
    )
    const greeting = welcome?.querySelector("h2")
    expect(greeting?.textContent).toBeTruthy()
    expect(icon?.nextElementSibling === greeting).toBe(true)
  }

  test("ignores legacy greetings and fills a starter without submitting", async () => {
    const requests: string[] = []
    const task = { title: "Plan", prompt: "Prepare a meeting agenda." }
    fetchHandler = agentFetchHandler(
      {
        profile: {
          ...PROFILE,
          model_name: "DeepSeek Chat",
          interaction_config: {
            ...PROFILE.interaction_config,
            prologue: "Welcome to meeting planning.",
            quick_tasks: [task],
            stt_type: "RECORDING",
          },
        },
      },
      requests
    )
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const composer = await screen.findByRole("form", { name: "开始新对话" })
    expectWelcome(composer)
    expect(screen.queryByText("Welcome to meeting planning.")).toBeNull()
    expect(screen.queryByText("开始新对话")).toBeNull()
    const toolbar = within(composer)
    const attach = toolbar.getByLabelText("添加附件")
    const approval = toolbar.getByLabelText("执行权限：请求批准")
    const mic = toolbar.getByLabelText("开始语音输入")
    const model = toolbar.getByText("DeepSeek Chat")
    expect(attach.parentElement?.nextElementSibling).toBe(approval)
    expect(mic.parentElement?.nextElementSibling).toBe(model)
    expect(model.nextElementSibling).toBe(toolbar.getByLabelText("发送问题"))
    expect(model.title).toBe("DeepSeek Chat")
    fireEvent.click(screen.getByRole("button", { name: task.title }))
    const input = screen.getByLabelText("请输入问题") as HTMLTextAreaElement
    expect(input.value).toBe(task.prompt)
    expect(document.activeElement === input).toBe(true)
    expect(requests.some((url) => url.startsWith("POST "))).toBe(false)
  })

  test("centers starter pills in one scrollable row and preserves full prompts", async () => {
    const requests: string[] = []
    const titles = [
      "生成月度销售 Excel 报表",
      "起草项目方案 Word 文档",
      "制作产品介绍 PPT",
      "生成一份项目周报 Word",
    ]
    const tasks = titles.map((title) => ({
      title,
      prompt: title + "，请先询问时间范围。",
    }))
    fetchHandler = agentFetchHandler(
      {
        profile: {
          ...PROFILE,
          description: "",
          model_name: "DeepSeek Chat",
          interaction_config: {
            ...PROFILE.interaction_config,
            quick_tasks: tasks,
          },
        },
      },
      requests
    )
    renderPage(<PublicAgentChat agentId="agent-1" />)
    const group = await screen.findByRole("group", { name: "对话引导" })
    const input = screen.getByLabelText("请输入问题") as HTMLTextAreaElement
    expect(input.form?.hasAttribute("data-welcome")).toBe(true)
    expect(input.form?.hasAttribute("data-debug")).toBe(false)
    expect(input.form?.nextElementSibling === group).toBe(true)
    expect(group.classList.contains("flex-nowrap")).toBe(true)
    expect(group.classList.contains("justify-center-safe")).toBe(true)
    expect(group.classList.contains("overflow-x-auto")).toBe(true)
    expect(screen.queryByText("输入问题，Agent 会为你生成回答。")).toBeNull()
    const welcome = input.form?.previousElementSibling
    const greeting = welcome?.querySelector("h2")
    expect(greeting?.textContent?.endsWith("？")).toBe(true)
    expect(
      welcome
        ?.querySelector('[data-slot="nexaflow-bot-avatar"]')
        ?.classList.contains("@lg:size-20")
    ).toBe(true)
    expect(greeting?.classList.contains("@lg:text-[1.75rem]")).toBe(true)
    expect(greeting?.classList.contains("leading-tight")).toBe(true)
    expect(greeting?.classList.contains("font-medium")).toBe(true)
    expect(greeting?.classList.contains("tracking-tight")).toBe(false)
    expect(within(group).getAllByRole("button")).toHaveLength(4)
    for (const task of tasks) {
      const button = within(group).getByRole("button", { name: task.title })
      expect(button.classList.contains("rounded-full")).toBe(true)
      expect(button.classList.contains("w-fit")).toBe(true)
      expect(button.title).toBe(task.title)
      expect(button.querySelector("img")).toBeNull()
      expect(button.querySelector('svg[aria-hidden="true"]')).toBeTruthy()
      fireEvent.click(button)
      expect(input.value).toBe(task.prompt)
      expect(document.activeElement === input).toBe(true)
    }
    expect(requests.some((url) => url.startsWith("POST "))).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "发送问题" }))
    await waitFor(() => expect(group.isConnected).toBe(false))
    expect(welcome?.isConnected).toBe(false)
    expect(screen.queryByText("开始新对话")).toBeNull()
    expect(input.isConnected).toBe(true)
    expect(input.form?.hasAttribute("data-welcome")).toBe(false)
    expect(input.form?.contains(screen.getByText("DeepSeek Chat"))).toBe(true)
  })

  test("shows only the latest answer's private interest and allows dismissal", async () => {
    const history = agentFetchHandler({
      history: { items: [run(), run({ id: "previous" })] },
    })
    const calls: string[] = []
    let decision
    const updated = "2026-12-20T10:00:00+08:00"
    fetchHandler = (url, init) => {
      if (!url.includes("interest-suggestions")) return history(url, init)
      calls.push(url)
      if (init?.method === "PUT") {
        decision = JSON.parse(String(init.body))
        return new Response(null, { status: 204 })
      }
      return jsonResponse({
        items: [
          { id: "topic-1", topic: "Docker", conversation_count: 3, updated_at: updated },
        ],
        processing: false,
      })
    }
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const title = "将“Docker”加入兴趣主题吗？"
    await screen.findByText(title)
    fireEvent.click(screen.getByRole("button", { name: "不感兴趣" }))
    await waitFor(() => expect(screen.queryByText(title) === null).toBe(true))
    const base = "/api/v1/public/agents/agent-1/runs/run-1/interest-suggestions"
    expect(calls).toEqual([base, `${base}/topic-1`])
    expect(decision).toEqual({ status: "dismissed", expected_updated_at: updated })
  })

  test("keeps read groups separate across analysis steps in saved history", async () => {
    const read = (id: string) =>
      toolEvent(id, "succeeded", {
        tool_kind: "builtin",
        tool_name: "read_tool_result",
        output: `page-${id}`,
      })
    const progress = [
      read("1"),
      read("2"),
      toolEvent("analysis", "succeeded", { type: "analysis", stage: "completed" }),
      read("3"),
      read("4"),
      read("5"),
    ]
    fetchHandler = agentFetchHandler({
      history: { items: [run({ progress })] },
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    fireEvent.click(await screen.findByText("执行过程"))
    expect(screen.getByText("读取工具结果 × 2")).toBeTruthy()
    expect(screen.getByText("已完成分析")).toBeTruthy()
    fireEvent.click(screen.getByText("读取工具结果 × 3"))
    expect(screen.queryByText("page-2")).toBeNull()
    expect(screen.getByText("page-3")).toBeTruthy()
    expect(screen.getByText("page-5")).toBeTruthy()
  })

  test("keeps matching tool names on different MCP servers separate", async () => {
    const query = (id: string, server_name: string) =>
      toolEvent(id, "succeeded", {
        tool_kind: "mcp",
        tool_name: "query",
        tool_label: "Query",
        server_name,
        output: `result-${id}`,
      })
    const progress = [query("1", "A"), query("2", "A"), query("3", "B")]
    fetchHandler = agentFetchHandler({
      history: { items: [run({ progress })] },
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    fireEvent.click(await screen.findByText("执行过程"))
    const group = screen.getByText("Query × 2").closest("button")!
    expect(group.querySelector("use")?.getAttribute("href")).toBe(
      "/process-icons.svg#mcp"
    )
    expect(within(group).getByText("@ A")).toBeTruthy()
    expect(screen.getByText("@ B")).toBeTruthy()
    fireEvent.click(group)
    expect(screen.getByText("result-2")).toBeTruthy()
    expect(screen.queryByText("result-3")).toBeNull()
  })

  test("keeps failed commands visible between successful commands", async () => {
    const progress = [0, 7, 0, 0].map((exit_code, index) =>
      toolEvent(`command-${index}`, "succeeded", {
        tool_kind: "builtin",
        tool_name: "bash",
        output: { exit_code },
      })
    )
    fetchHandler = agentFetchHandler({
      history: { items: [run({ progress })] },
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    fireEvent.click(await screen.findByText("执行过程"))
    expect(screen.getAllByText("运行命令")).toHaveLength(2)
    expect(screen.getByText("命令失败，退出码 7")).toBeTruthy()
    expect(screen.getByText("运行命令 × 2")).toBeTruthy()
    expect(
      document.querySelectorAll('use[href="/process-icons.svg#terminal"]')
    ).toHaveLength(3)
  })

  test("localizes integration errors in both the tool row and expanded output", async () => {
    const output =
      "The integration platform rejected the request. (code 99991672)"
    const event = toolEvent("feishu", "failed", {
      tool_kind: "integration",
      tool_name: "feishu_read_api",
      output,
    })
    fetchHandler = agentFetchHandler({
      history: { items: [run({ progress: [event] })] },
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    fireEvent.click(await screen.findByText("执行过程"))
    const message = "集成平台拒绝了请求。（错误码 99991672）"
    fireEvent.click(screen.getByText(message))
    expect(screen.getByText(message, { selector: "pre" })).toBeTruthy()
    expect(screen.queryByText(output)).toBeNull()
  })

  test.each([
    ["worker", "等待执行"],
    ["model_capacity", "等待模型调用名额"],
  ] as const)(
    "shows one %s wait across process toggles",
    async (reason, label) => {
      fetchHandler = agentFetchHandler({
        history: {
          items: [run({ status: "queued", result: "", waiting: { reason } })],
        },
        streamResponses: [() => sseStreamResponse(new ReadableStream())],
      })
      renderPage(
        <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
      )
      const heading = await screen.findByText("执行过程")
      const process = heading.closest("details")!
      expect(screen.getAllByText(/等待执行|等待模型调用名额/)).toHaveLength(1)
      const status = within(process).getByRole("status")
      expect(status.textContent).toBe(label)
      expect(status.querySelector(".animate-spin")).toBeTruthy()

      fireEvent.click(heading)
      await waitFor(() =>
        expect(screen.getByText(label).closest("details")).toBeNull()
      )
      fireEvent.click(heading)
      await waitFor(() =>
        expect(screen.getByText(label).closest("details")).toBe(process)
      )
    }
  )

  test.each([
    ["running", "正在压缩历史对话"],
    ["succeeded", "历史对话已压缩"],
    ["failed", "历史对话压缩未完成"],
  ] as const)("renders %s history compaction", async (status, title) => {
    fetchHandler = agentFetchHandler({
      history: {
        items: [
          run({
            status: "running",
            result: "",
            progress: [
              {
                id: "compaction-0",
                type: "compaction",
                status,
                stage: status,
                turn: 0,
                count: null,
                hits: [],
              },
            ],
          }),
        ],
      },
      streamResponses: [() => sseStreamResponse(new ReadableStream())],
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    expect(await screen.findByText(title)).toBeTruthy()
    expect(screen.queryByText("正在生成回答")).toBeNull()
  })

  test("enables related questions before the conversation list refresh finishes", async () => {
    const refresh = Promise.withResolvers<Response>()
    const replies = [
      run({ suggested_questions: ["What next?"] }),
      run({ id: "run-2", question: "What next?", result: "Next steps" }),
    ]
    let turn = 0
    let refreshing = false
    const handler = agentFetchHandler({
      createRun: () => {
        const { id, question } = replies[turn++]
        return jsonResponse(
          run({ id, question, status: "running", result: "" }),
          201
        )
      },
      streamResponses: replies.map(
        (reply) => () =>
          sseResponse([{ type: "complete", sequence: 1, run: reply }])
      ),
    })
    fetchHandler = (url, init) => {
      if (url.includes("/conversations")) {
        if (turn === 1) {
          refreshing = true
          return refresh.promise
        }
        if (turn === 2) {
          return jsonResponse({
            items: [conversation("conv-1", "Latest title")],
          })
        }
      }
      return handler(url, init)
    }
    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByLabelText("请输入问题")
    sendMessage("你好")
    const next = await screen.findByRole("button", { name: "What next?" })
    expect(refreshing).toBe(true)
    expect(next.hasAttribute("disabled")).toBe(false)
    fireEvent.click(next)
    await screen.findByText("Next steps")
    const latest = await screen.findByRole("button", { name: "Latest title" })
    await act(async () => refresh.resolve(jsonResponse({ items: [] })))
    expect(latest.isConnected).toBe(true)
  })

  test("sends a saved related question in the same conversation without sending the draft or files", async () => {
    const submitted: Record<string, unknown>[] = []
    fetchHandler = agentFetchHandler({
      history: {
        items: [
          run({ suggested_questions: ["How do I apply?", "Who qualifies?"] }),
        ],
      },
      createRun: (body) => {
        submitted.push(body)
        return jsonResponse(
          run({
            id: "run-2",
            question: String(body.goal),
            status: "running",
            result: "",
          }),
          201
        )
      },
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "complete",
              sequence: 1,
              run: run({
                id: "run-2",
                question: "Who qualifies?",
                result: "Eligibility details",
                suggested_questions: ["Which documents do I need?"],
              }),
            },
          ]),
      ],
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const suggestion = await screen.findByRole("button", {
      name: "Who qualifies?",
    })
    const composer = screen.getByRole("textbox", { name: "请输入问题" })
    fireEvent.change(composer, { target: { value: "My unfinished draft" } })
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: {
        files: [new File(["draft"], "draft.txt", { type: "text/plain" })],
      },
    })
    fireEvent.click(suggestion)
    expect(await screen.findByText("Eligibility details")).toBeTruthy()
    expect(submitted).toHaveLength(1)
    expect(submitted[0]).toMatchObject({
      goal: "Who qualifies?",
      conversation_id: "conv-1",
    })
    expect(submitted[0].file_ids ?? []).toEqual([])
    expect((composer as HTMLTextAreaElement).value).toBe("My unfinished draft")
    expect(screen.getByText("draft.txt")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Who qualifies?" })).toBeNull()
    expect(
      screen.getByRole("button", { name: "Which documents do I need?" })
    ).toBeTruthy()
  })

  test("submits only the confirmed choice from a streamed question on the same public Run", async () => {
    const question = {
      id: "q1",
      question: "面向谁？",
      options: ["公司高管", "部门同事", "外部客户"],
      answer: null,
    }
    let finishAnswer!: (response: Response) => void
    const answers: unknown[] = []
    const requests: string[] = []
    const events = [
      {
        type: "progress",
        sequence: 1,
        event: toolEvent("stream-id", "running", {
          tool_name: "ask_user",
          stage: "preparing",
        }),
      },
      { type: "question", question, sequence: 2 },
    ]
    fetchHandler = agentFetchHandler(
      {
        streamResponses: [
          () =>
            sseStreamResponse(
              new ReadableStream({
                start(controller) {
                  for (const event of events)
                    controller.enqueue(
                      new TextEncoder().encode(sseFrame(event))
                    )
                },
              })
            ),
        ],
        answer(body) {
          answers.push(body)
          return new Promise<Response>((resolve) => {
            finishAnswer = resolve
          })
        },
      },
      requests
    )
    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("生成 PPT")
    const group = await screen.findByRole("group", { name: question.question })
    // The first Run is still streaming, before the next history refresh.
    const sidebar = within(document.querySelector("aside")!)
    expect(sidebar.getByText("等待回答")).toBeTruthy()
    const handle = fetchHandler
    fetchHandler = (url, init) =>
      url.endsWith("/conversations/conv-1") && init?.method === "PATCH"
        ? jsonResponse({ title: "汇报草稿", pinned: true })
        : handle(url, init)
    fireEvent.pointerDown(sidebar.getByRole("button", { name: "更多" }), {
      button: 0,
    })
    fireEvent.click(await screen.findByRole("menuitem", { name: "置顶对话" }))
    await sidebar.findByLabelText("置顶")
    const choices = within(group).getAllByRole("checkbox") as HTMLInputElement[]
    expect(group.closest("details")).toBeNull()
    expect(choices.map((choice) => choice.value)).toEqual(question.options)
    expect(within(group).getByRole("checkbox", { name: "1、公司高管" })).toBe(
      choices[0]
    )
    const submit = within(group).getByRole("button", {
      name: "提交回答",
    }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    expect(screen.getByLabelText("输入你的回答")).toBeTruthy()
    fireEvent.click(choices[1])
    expect(choices[1].checked).toBe(true)
    fireEvent.click(within(group).getByText("公司高管"))
    expect(choices[1].checked).toBe(true)
    expect(choices[0].checked).toBe(true)
    expect(within(group).getByText("已选择 2 项")).toBeTruthy()
    fireEvent.click(within(group).getByText("2"))
    expect(choices[1].checked).toBe(false)
    expect(within(group).getByText("已选择 1 项")).toBeTruthy()
    expect(submit.disabled).toBe(false)
    expect(answers).toEqual([])
    fireEvent.click(submit)
    fireEvent.click(submit)
    await waitFor(() => expect(answers).toHaveLength(1))
    expect(submit.disabled).toBe(true)
    finishAnswer(jsonResponse({ ...question, answer: "公司高管" }))
    await waitFor(() =>
      expect(
        screen.queryByRole("group", { name: question.question })
      ).toBeNull()
    )
    expect(sidebar.queryByText("需要处理")).toBeNull()
    expect(sidebar.getByLabelText("置顶")).toBeTruthy()
    expect(sidebar.getByRole("button", { name: "汇报草稿" })).toBeTruthy()
    const answered = screen.getByRole("button", { name: "已回答 · 公司高管" })
    expect(answered.closest("details")).toBeTruthy()
    expect(screen.queryByText("询问用户")).toBeNull()
    expect(screen.queryByText(question.question)).toBeNull()
    fireEvent.click(answered)
    expect(screen.getByText(question.question)).toBeTruthy()
    expect(screen.getByText("公司高管")).toBeTruthy()
    fireEvent.click(answered)
    expect(screen.queryByText(question.question)).toBeNull()
    expect(answers).toEqual([{ question_id: "q1", answer: "公司高管" }])
    expect(requests.some((url) => url.endsWith("/runs/run-1/answers"))).toBe(
      true
    )
  })

  test("restores each answer in place before later work without repeating the form", async () => {
    const questions = [
      { id: "q1", question: "面向谁？", options: [], answer: "外部客户" },
      { id: "q2", question: "几页？", options: [], answer: "十页", turn: 2 },
    ]
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "生成 PPT")] },
      history: {
        items: [
          run({
            questions,
            progress: [
              toolEvent("public-1", "succeeded", {
                tool_name: "ask_user",
                input: { question: questions[0].question },
                output: { answer: questions[0].answer },
              }),
              toolEvent("public-2", "succeeded", {
                turn: 2,
                tool_name: "ask_user",
              }),
              toolEvent("public-3", "succeeded", {
                turn: 3,
                tool_name: "bash",
              }),
            ],
          }),
        ],
      },
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const summary = await screen.findByText("执行过程")
    const process = summary.closest("details")!
    expect(process.open).toBe(false)
    fireEvent.click(summary)
    const rows = within(process).getAllByRole("button")
    expect(rows.map((item) => item.textContent)).toEqual([
      "已回答 · 外部客户",
      "已回答 · 十页",
    ])
    expect(process.textContent).toMatch(/已回答 · 十页.*运行命令/)
    expect(screen.queryByText("询问用户")).toBeNull()
    expect(screen.queryByText("面向谁？")).toBeNull()
    fireEvent.click(rows[1])
    expect(within(process).getByText("几页？")).toBeTruthy()
    expect(screen.queryByText("面向谁？")).toBeNull()
    expect(screen.queryByText("调用输入")).toBeNull()
  })

  test("keeps a selected mailbox operation for retry and clears it after sending one public message", async () => {
    const submitted: Record<string, unknown>[] = []
    const agent = agentFetchHandler({
      profile: {
        ...PROFILE,
        workspace_id: "ws-1",
        integrations: [{ provider: "mailbox", operations: ["read_email"] }],
      },
      createRun(body) {
        submitted.push(body)
        if (submitted.length === 1)
          return jsonResponse({ detail: "Please retry" }, 409)
        return jsonResponse(
          run({
            id: `run-${submitted.length}`,
            question: String(body.goal),
            result: `Reply ${submitted.length}`,
          }),
          201
        )
      },
    })
    fetchHandler = (url, init) =>
      url === "/api/v1/workspaces/ws-1/integrations"
        ? jsonResponse([
            { provider: "mailbox", status: "connected", configured: true },
          ])
        : agent(url, init)
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const add = await screen.findByRole("button", { name: "添加" })
    fireEvent.keyDown(add, { key: "ArrowDown" })
    expect(
      await screen.findByRole("menuitem", { name: "接入微信" })
    ).toBeTruthy()
    fireEvent.click(await screen.findByRole("menuitem", { name: "邮箱" }))
    fireEvent.click(await screen.findByRole("button", { name: "阅读邮件" }))
    expect(screen.getByText("邮箱 · 阅读邮件")).toBeTruthy()
    expect(submitted).toHaveLength(0)

    sendMessage("Read my email")
    await screen.findByDisplayValue("Read my email")
    expect(screen.getByText("邮箱 · 阅读邮件")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("发送问题"))
    await screen.findByText("Reply 2")
    expect(screen.queryByLabelText("移除集成工具")).toBeNull()
    sendMessage("Hello")
    await screen.findByText("Reply 3")
    expect(submitted).toHaveLength(3)
    for (const request of submitted.slice(0, 2)) {
      expect(request.goal).toBe("Read my email")
      expect(request.integration).toEqual({
        provider: "mailbox",
        operation: "read_email",
      })
    }
    expect(submitted[2].goal).toBe("Hello")
    expect(submitted[2]).not.toHaveProperty("integration")
  })

  test("shared mailbox consent reloads a changed account and only resumes on explicit confirmation", async () => {
    const question = {
      id: "q1",
      question: "mailbox",
      integration: "mailbox" as const,
      operations: ["list_emails", "read_email"],
      consumer_id: "u-1",
      workspace_id: "ws-1",
      options: [],
      answer: null,
    }
    const answers: unknown[] = []
    const agent = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "查看邮件")] },
      history: {
        items: [
          run({ status: "awaiting_input", result: "", questions: [question] }),
        ],
      },
      streamResponses: [() => new Promise<Response>(() => undefined)],
      answer(body) {
        answers.push(body)
        return answers.length === 1
          ? jsonResponse(
              {
                detail:
                  "Integration connection has changed. Confirm the account again.",
              },
              409
            )
          : jsonResponse({ ...question, answer: body.answer })
      },
    })
    fetchHandler = (url, init) =>
      url === "/api/v1/workspaces/ws-1/integrations"
        ? jsonResponse([
            {
              provider: "mailbox",
              status: "connected",
              generation: answers.length + 1,
              mailbox_email: answers.length
                ? "second@example.org"
                : "first@example.org",
            },
          ])
        : agent(url, init)
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("first@example.org")
    expect(
      screen.getByLabelText("请在上方确认是否使用集成").hasAttribute("disabled")
    ).toBe(true)
    expect(screen.queryByLabelText("邮箱授权码")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "允许并继续" }))
    await screen.findByText("集成连接已变更，请重新确认账号。")
    await screen.findByText("second@example.org")
    expect(screen.queryByText("first@example.org")).toBeNull()
    expect(answers).toHaveLength(1)
    fireEvent.click(screen.getByRole("button", { name: "允许并继续" }))
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "允许并继续" })).toBeNull()
    )
    expect(answers).toEqual([
      { question_id: "q1", answer: "connect", connection_generation: 1 },
      { question_id: "q1", answer: "connect", connection_generation: 2 },
    ])
  })

  test("retries a restored question with choices in display order and the user's note", async () => {
    const question = {
      id: "q1",
      question: "需要哪些格式？",
      options: ["Word", "PDF", "Markdown"],
      answer: null,
    }
    const answers: unknown[] = []
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "生成 PPT")] },
      history: {
        items: [
          run({ status: "awaiting_input", result: "", questions: [question] }),
        ],
      },
      streamResponses: [() => new Promise<Response>(() => undefined)],
      answer(body) {
        answers.push(body)
        return answers.length === 1
          ? jsonResponse({ detail: "服务暂不可用" }, 503)
          : jsonResponse({ ...question, answer: body.answer })
      },
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const form = within(
      await screen.findByRole("group", { name: question.question })
    )
    const word = form.getByRole("checkbox", { name: "1、Word" })
    const markdown = form.getByRole("checkbox", { name: "3、Markdown" })
    const note = form.getByRole("textbox", {
      name: "输入你的想法",
    }) as HTMLTextAreaElement
    const submit = form.getByRole("button", {
      name: "提交回答",
    }) as HTMLButtonElement
    fireEvent.click(markdown)
    fireEvent.click(word)
    fireEvent.change(note, { target: { value: "  保留目录\n附上来源  " } })
    expect(answers).toEqual([])
    fireEvent.click(submit)
    expect(await screen.findByText("服务暂不可用")).toBeTruthy()
    expect(form.getAllByRole("checkbox", { checked: true })).toEqual([
      word,
      markdown,
    ])
    expect(note.value).toBe("  保留目录\n附上来源  ")
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    await waitFor(() =>
      expect(screen.queryByLabelText("输入你的想法")).toBeNull()
    )
    expect(screen.queryByText("服务暂不可用")).toBeNull()
    const body = {
      question_id: "q1",
      answer: "Word\nMarkdown\n\n保留目录\n附上来源",
    }
    expect(answers).toEqual([body, body])
    fireEvent.click(
      screen.getByRole("button", {
        name: "已回答 · Word Markdown 保留目录 附上来源",
      })
    )
    expect(
      screen.getByText("Word Markdown 保留目录 附上来源").textContent
    ).toBe(body.answer)
  })

  test.each(["queued", "running", "awaiting_approval"] as const)(
    "resumes a %s history Run without creating another Run",
    async (status) => {
      const requests: string[] = []
      fetchHandler = agentFetchHandler(
        {
          conversations: { items: [conversation("conv-1", "恢复会话")] },
          history: { items: [run({ id: "existing-run", status, result: "" })] },
          streamResponses: [
            () =>
              sseResponse([
                {
                  type: "recovering",
                  run: run({
                    id: "existing-run",
                    status: "running",
                    result: "",
                  }),
                },
                {
                  type: "complete",
                  run: run({ id: "existing-run", result: "恢复后的回答" }),
                },
              ]),
          ],
        },
        requests
      )
      renderPage(
        <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
      )
      expect(await screen.findByText("恢复后的回答")).toBeTruthy()
      expect(
        requests.some((request) =>
          request.includes("/runs/existing-run/stream")
        )
      ).toBe(true)
      expect(
        requests.some(
          (request) => request.startsWith("POST ") && request.endsWith("/runs")
        )
      ).toBe(false)
    }
  )

  test("shows the loading state while the profile loads", () => {
    fetchHandler = () => new Promise<Response>(() => {})

    renderPage(<PublicAgentChat agentId="agent-1" />)

    expect(screen.getByText("正在加载")).toBeTruthy()
  })

  test("shows a fatal error when the agent is unavailable", async () => {
    fetchHandler = (url) =>
      url.includes("/profile")
        ? jsonResponse({ detail: "not found" }, 404)
        : jsonResponse({})

    renderPage(<PublicAgentChat agentId="agent-1" />)

    expect(await screen.findByText("无法打开 Agent 对话")).toBeTruthy()
    expect(screen.getByText("此 Agent 未发布或不可访问。")).toBeTruthy()
  })

  test("redirects to login when no session is restored", () => {
    Object.assign(session, { token: null, isSessionRestored: true })

    renderPage(<PublicAgentChat agentId="agent-1" />)

    expect(replaced).toEqual(["/login?next=%2Fchat%2Fagent-1"])
    expect(screen.getByText("正在加载")).toBeTruthy()
    expect(screen.queryByText("接入微信")).toBeNull()
  })

  test("changing login closes WeChat setup without starting it for the next user", async () => {
    const requests: AbortSignal[] = []
    const chat = agentFetchHandler({
      profile: { ...PROFILE, workspace_id: "shared" },
    })
    fetchHandler = (url, init) => {
      if (!url.endsWith("/integrations/weixin")) return chat(url, init)
      requests.push(init!.signal!)
      return new Promise<Response>(() => {})
    }
    const { rerender } = renderPage(<PublicAgentChat agentId={PROFILE.id} />)
    const add = await screen.findByRole("button", { name: "添加" })
    fireEvent.keyDown(add, { key: "ArrowDown" })
    fireEvent.click(await screen.findByRole("menuitem", { name: "接入微信" }))
    await screen.findByRole("dialog")
    const original = session.getToken
    try {
      session.getToken = () => "another-session"
      await act(async () => {
        rerender(
          <LanguageProvider defaultLanguage="zh-Hans">
            <PublicAgentChat agentId={PROFILE.id} />
          </LanguageProvider>
        )
      })
      expect(requests).toHaveLength(1)
      expect(requests[0].aborted).toBe(true)
      expect(screen.queryByRole("dialog")).toBeNull()
    } finally {
      session.getToken = original
    }
  })

  test("opens one QR for this Agent from the plus menu without submitting the draft", async () => {
    const root = "/api/v1/workspaces/shared/integrations/weixin"
    const calls: string[] = []
    const requests: string[] = []
    const poll = Promise.withResolvers<Response>()
    const chat = agentFetchHandler(
      { profile: { ...PROFILE, description: "", workspace_id: "shared" } },
      requests
    )
    fetchHandler = (url, init) => {
      if (!url.includes("/integrations/weixin")) return chat(url, init)
      calls.push(url)
      if (url === root)
        return jsonResponse({
          agents: [{ id: "first", name: "其他助手" }, PROFILE],
          agent_id: null,
          status: "disconnected",
          last_error: null,
        })
      if (url === root + "/qr") {
        expect(JSON.parse(String(init?.body))).toEqual({ agent_id: PROFILE.id })
        return jsonResponse({ state: "attempt", content: "test-qr" })
      }
      if (url === root + "/poll")
        return JSON.parse(String(init?.body)).pin
          ? jsonResponse({ status: "pin" })
          : poll.promise
      return new Response(null, { status: 204 })
    }
    configure({ reactStrictMode: true })
    try {
      renderPage(<PublicAgentChat agentId={PROFILE.id} />)
      const add = await screen.findByRole("button", { name: "添加" })
      expect(screen.queryByText("接入微信")).toBeNull()
      fireEvent.change(screen.getByLabelText("请输入问题"), {
        target: { value: "未发送的草稿" },
      })
      fireEvent.keyDown(add, { key: "ArrowDown" })
      const connect = await screen.findByRole("menuitem", { name: "接入微信" })
      expect(screen.getByRole("menuitem", { name: "选择文件" })).toBeTruthy()
      expect(screen.getByRole("menuitem", { name: "选择文件夹" })).toBeTruthy()
      expect(calls).toEqual([])
      fireEvent.click(connect)
      await screen.findByAltText("微信绑定二维码")
      expect(screen.queryByRole("menu")).toBeNull()
      // Strict Mode can restart the settings read. It must not issue a second QR.
      expect(calls[0]).toBe(root)
      expect(calls.filter((url) => url !== root)).toEqual([
        root + "/qr",
        root + "/poll",
      ])
      expect(
        within(screen.getByRole("dialog")).getByText(/公开助手/)
      ).toBeTruthy()
      expect(
        screen.queryByRole("button", { name: "绑定已发布的 Agent" })
      ).toBeNull()
      poll.resolve(jsonResponse({ status: "pin" }))
      const pin = await screen.findByLabelText("输入微信显示的验证码")
      fireEvent.change(pin, { target: { value: "1234" } })
      fireEvent.submit(pin.closest("form")!)
      await screen.findByText("验证码不正确，请核对手机上的数字。")
      fireEvent.click(screen.getByRole("button", { name: "取消" }))
      await waitFor(() => expect(calls.at(-1)).toBe(root + "/cancel"))
      expect(screen.queryByRole("dialog")).toBeNull()
      await waitFor(() => expect(document.activeElement === add).toBe(true))
      expect(screen.getByDisplayValue("未发送的草稿")).toBeTruthy()
      expect(requests.some((url) => url.startsWith("POST "))).toBe(false)
      expect(replaced).toEqual([])
    } finally {
      configure({ reactStrictMode: false })
    }
  })

  test("renders the empty conversation state", async () => {
    fetchHandler = agentFetchHandler({ conversations: { items: [] } })

    renderPage(<PublicAgentChat agentId="agent-1" />)

    const composer = await screen.findByRole("form", { name: "开始新对话" })
    expectWelcome(composer)
    expect(
      document.querySelectorAll('[data-slot="nexaflow-bot-avatar"]')
    ).toHaveLength(1)
    expect(screen.getByRole("heading", { name: "公开助手" })).toBeTruthy()
    expect(
      screen.getByText("这是一个公开助手。").closest("header")
    ).toBeTruthy()
    expect(screen.queryByRole("group", { name: "对话引导" })).toBeNull()
    expect(screen.getByText("暂无历史记录")).toBeTruthy()
    expect(within(composer).getByLabelText("请输入问题")).toBeTruthy()
    expect(composer?.className).toContain("max-w-3xl")
    expect(composer?.className).toContain("border-input")
    expect(composer?.className).toContain("bg-card")
    expect(composer?.className).toContain("shadow-sm")
    expect(composer?.closest("main")?.className).toContain("h-dvh")
    expect(composer?.closest("main")?.className).toContain("overflow-hidden")
    expect(composer?.closest("main")?.className).toContain(
      "lg:grid-cols-[240px_minmax(0,1fr)]"
    )
    expect(
      screen.getByLabelText("发送问题").parentElement?.parentElement?.className
    ).toContain("justify-between")
    expect(screen.getByLabelText("打开历史记录").className).toContain(
      "lg:hidden"
    )
    expect(
      (screen.getByLabelText("发送问题") as HTMLButtonElement).disabled
    ).toBe(true)
    expect(replaced).toEqual([])
  })

  test("uses the published Agent avatar in the sidebar and chat header", async () => {
    const avatar = "data:image/webp;base64,AAAA"
    fetchHandler = agentFetchHandler({
      profile: { ...PROFILE, avatar_data: avatar },
    })
    const { container } = renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("heading", { name: PROFILE.name })
    for (const area of ["aside", "header"]) {
      expect(container.querySelector(`${area} img`)?.getAttribute("src")).toBe(
        avatar
      )
    }
  })

  test("gives an active conversation a full draft row and a compact toolbar row", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "已有问题")] },
      history: {
        items: [run({ conversation_id: "conv-1", question: "已有问题" })],
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    await waitFor(() =>
      expect(screen.queryByRole("form", { name: "开始新对话" })).toBeNull()
    )
    const input = (await screen.findByLabelText(
      "请输入问题"
    )) as HTMLTextAreaElement
    const composer = input.form
    expect(composer).toBeTruthy()
    expect(composer?.hasAttribute("data-welcome")).toBe(false)
    expect(composer?.querySelector(".bui-prompt-input")).toBe(input)
    const toolbar = composer?.querySelector(".bui-prompt-toolbar")
    expect(toolbar?.classList.contains("justify-between")).toBe(true)
    expect(toolbar?.querySelector(".bui-prompt-actions")).toBeTruthy()
  })

  test("initializes under React Strict Mode", async () => {
    configure({ reactStrictMode: true })
    fetchHandler = agentFetchHandler({ conversations: { items: [] } })

    try {
      renderPage(<PublicAgentChat agentId="agent-1" />)

      expect(
        await screen.findByRole("form", { name: "开始新对话" })
      ).toBeTruthy()
      expect(Boolean(screen.queryByText("正在加载"))).toBe(false)
    } finally {
      configure({ reactStrictMode: false })
    }
  })

  test("a shared mailbox write asks for confirmation with the actual recipient before dispatch", async () => {
    const requests: string[] = []
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [conversation("conv-1", "发送邮件")] },
        streamResponses: [() => sseStreamResponse(new ReadableStream())],
        history: {
          items: [
            run({
              status: "awaiting_approval",
              result: "",
              approval_mode: "full_access",
            }),
          ],
        },
        toolCalls: () =>
          jsonResponse([
            {
              ...TOOL_CALL,
              tool_kind: "integration",
              tool_name: "mailbox_send_email",
              server_name: "Mailbox",
              arguments: {
                to: "team@example.org",
                subject: "周报",
                body: "本周进度",
              },
            },
          ]),
      },
      requests
    )
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText(/team@example.org/)
    expect(screen.getByText(/本周进度/)).toBeTruthy()
    expect(requests.some((request) => request.endsWith("/approve"))).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))
    await waitFor(() =>
      expect(
        requests.some((request) =>
          request.endsWith("/tool-calls/call-1/approve")
        )
      ).toBe(true)
    )
  })

  test("reviews the published Agent schedule and approves the exact turn", async () => {
    const requests: string[] = []
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [conversation("conv-1", "会议周报")] },
        streamResponses: [() => sseStreamResponse(new ReadableStream())],
        history: {
          items: [run({ status: "awaiting_approval", result: "" })],
          total: 1,
          offset: 0,
          limit: 200,
        },
        toolCalls: () =>
          jsonResponse([
            {
              ...TOOL_CALL,
              turn: 4,
              tool_kind: "builtin",
              tool_name: "create_automation",
              server_name: "",
              arguments: {
                name: "会议周报",
                prompt: "获取并整理本周腾讯会议纪要",
                target_app_name: "会议助手",
                target_version_number: 2,
                trigger_type: "weekly",
                trigger_config: { weekdays: [5], hour: 18, minute: 0 },
                approval_mode: "ask_risky",
              },
            },
          ]),
      },
      requests
    )
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    expect(await screen.findByText("会议助手 v2")).toBeTruthy()
    expect(screen.getByText(/周五 · 18:00/)).toBeTruthy()
    expect(screen.getByText("获取并整理本周腾讯会议纪要")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))
    await waitFor(() =>
      expect(
        requests.some((request) =>
          request.endsWith("/tool-calls/4:call-1/approve")
        )
      ).toBe(true)
    )
  })

  test.each(["approve", "reject"] as const)(
    "removes the automation approval card on %s while the run is still streaming",
    async (decision) => {
      const requests: string[] = []
      let controller!: ReadableStreamDefaultController<Uint8Array>
      const emit = (event: unknown) =>
        controller.enqueue(new TextEncoder().encode(sseFrame(event)))
      const call = {
        ...TOOL_CALL,
        turn: 4,
        tool_name: "update_automation",
        tool_kind: "builtin",
        server_name: "",
        arguments: {
          current_name: "会议周报",
          target_app_name: "会议助手",
          target_version_number: 2,
          trigger_type: "weekly",
          trigger_config: { weekdays: [5], hour: 17, minute: 0 },
        },
      } satisfies AgentToolCall
      fetchHandler = agentFetchHandler(
        {
          conversations: { items: [] },
          streamResponses: [
            () =>
              sseStreamResponse(
                new ReadableStream<Uint8Array>({
                  start(value) {
                    controller = value
                    emit({
                      type: "approval_required",
                      call_id: "4:call-1",
                      reason: "需要确认",
                    })
                  },
                })
              ),
          ],
          toolCalls: () =>
            jsonResponse([{ ...call, turn: 2, status: "succeeded" }, call]),
        },
        requests
      )
      renderPage(<PublicAgentChat agentId="agent-1" />)
      await screen.findByRole("form", { name: "开始新对话" })
      sendMessage("将会议周报改到每周五 17 点")
      const label = decision === "approve" ? "批准并执行" : "拒绝"
      fireEvent.click(await screen.findByRole("button", { name: label }))
      await waitFor(() =>
        expect(Boolean(screen.queryByText("工具调用需要确认"))).toBe(false)
      )
      expect(screen.queryByRole("button", { name: "批准并执行" })).toBeNull()
      expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull()
      expect(
        requests.filter((path) =>
          path.endsWith(`/tool-calls/4:call-1/${decision}`)
        )
      ).toHaveLength(1)
      if (decision === "approve") {
        expect(screen.getByText("等待执行")).toBeTruthy()
        emit({
          type: "progress",
          event: toolEvent("4:call-1", "succeeded", {
            turn: call.turn,
            tool_kind: call.tool_kind,
            tool_name: call.tool_name,
          }),
        })
        await waitFor(() =>
          expect(Boolean(screen.queryByText("等待执行"))).toBe(false)
        )
      } else {
        expect(screen.queryByText("等待执行")).toBeNull()
      }
      controller.close()
    }
  )

  test("links a scheduled automation from the signed-in chat history", async () => {
    const id = "ac3e3661-e5e2-4529-a84f-6c18da57acee"
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "会议周报")] },
      history: {
        items: [
          run({
            result: "已安排每周五整理。",
            progress: [
              toolEvent("create", "succeeded", {
                tool_name: "create_automation",
                tool_kind: "builtin",
                output: { id },
              }),
            ],
          }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const link = await screen.findByRole("link", { name: "自动化详情" })
    expect(link.getAttribute("href")).toBe(`/app/automations/${id}`)
  })

  test("uses a single file card for generated document downloads", async () => {
    const downloadUrl = "/api/v1/artifacts/signed-token"
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL("https://nexaflow.example/chat/agent-1")
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "生成制度文件")] },
      history: {
        items: [
          run({
            result: `📄 下载地址：\`${downloadUrl}\``,
            progress: [
              toolEvent("artifact-1", "succeeded", {
                tool_name: "create_artifact",
                output: {
                  filename: "公司内部管理制度汇编.docx",
                  download_url: downloadUrl,
                },
              }),
            ],
          }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    const link = await screen.findByRole("link", {
      name: "下载原文",
    })
    expect(link.getAttribute("href")).toBe(downloadUrl)
    expect(
      screen.getByRole("button", {
        name: "预览文件：公司内部管理制度汇编.docx",
      })
    ).toBeTruthy()
    expect(screen.queryByText("暂无内容")).toBeNull()
    expect(document.querySelectorAll(`a[href="${downloadUrl}"]`)).toHaveLength(
      1
    )
    expect(link.hasAttribute("download")).toBe(true)
    expect(link.getAttribute("target")).toBeNull()
    expect(screen.queryByText(downloadUrl)).toBeNull()
  })

  test("renders answer source chips with chunk details", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "社保怎么补缴？")] },
      history: {
        items: [
          run({
            result:
              "可以按规定补缴。[source](#nexaflow-source-fedcba9876543210)\n\n再次说明。[source](#nexaflow-source-fedcba9876543210)",
            sources: [
              {
                source_ref: "fedcba9876543210",
                knowledge_base: "制度库",
                document: "社保制度.pdf",
                parent_title: "",
                section_path: [],
                chunk_index: 2,
                content: "不足十五年时可以补缴。",
              },
            ],
          }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    const source = await screen.findByRole("button", {
      name: "来源：社保制度.pdf · 片段 3",
    })
    expect(source.textContent).toBe("社保制度.pdf")
    expect(
      screen.getAllByRole("button", {
        name: "来源：社保制度.pdf · 片段 3",
      })
    ).toHaveLength(1)
    expect(source.closest("p")?.textContent).toContain("可以按规定补缴。")
    fireEvent.click(source)
    await waitFor(() =>
      expect(screen.getByText("不足十五年时可以补缴。")).toBeTruthy()
    )
  })

  test("recovers misspelled internal source links", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "社保怎么补缴？")] },
      history: {
        items: [
          run({
            result:
              "可以按规定补缴。[source](#nexfaow-source-fedcba9876543210)",
            sources: [
              {
                source_ref: "fedcba9876543210",
                knowledge_base: "制度库",
                document: "社保制度.pdf",
                parent_title: "",
                section_path: [],
                chunk_index: 2,
                content: "不足十五年时可以补缴。",
              },
            ],
          }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    const source = await screen.findByRole("button", {
      name: "来源：社保制度.pdf · 片段 3",
    })
    expect(source.closest("p")?.textContent).toBe(
      "可以按规定补缴。社保制度.pdf"
    )
    expect(screen.queryByText("source")).toBeNull()
  })

  test("renders legacy source refs and markdown links with spacing", () => {
    renderPage(
      <AgentAnswer
        content={
          "依据该规定处理。[source] (#nexaflow-source-legacy-source-key)" +
          "[source](https://example.test/#nexaflow-source-legacy-source-key)"
        }
        sources={[
          {
            source_ref: "legacy-source-key",
            knowledge_base: "制度库",
            document: "劳动制度.pdf",
            parent_title: "处理流程",
            section_path: [],
            chunk_index: 1,
            content: "依据该规定处理。",
          },
        ]}
        t={t}
      />
    )

    const source = screen.getByRole("button", {
      name: "来源：劳动制度.pdf · 处理流程",
    })
    expect(
      screen.getAllByRole("button", {
        name: "来源：劳动制度.pdf · 处理流程",
      })
    ).toHaveLength(1)
    expect(source.textContent).toBe("劳动制度.pdf")
    expect(source.closest("p")?.textContent).toBe(
      "依据该规定处理。劳动制度.pdf"
    )
    expect(screen.queryByText("source")).toBeNull()
  })

  test("moves an inline source after sentence-final punctuation", () => {
    renderPage(
      <AgentAnswer
        content="婚后工资属于共同财产[source](#nexaflow-source-law-key)。"
        sources={[
          {
            source_ref: "law-key",
            knowledge_base: "法律法规",
            document: "中华人民共和国民法典.pdf",
            parent_title: "夫妻关系",
            section_path: [],
            chunk_index: 1,
            content: "婚姻关系存续期间所得的工资属于夫妻共同财产。",
          },
        ]}
        t={t}
      />
    )

    const source = screen.getByRole("button", {
      name: "来源：中华人民共和国民法典.pdf · 夫妻关系",
    })
    expect(source.closest("p")?.textContent).toBe(
      "婚后工资属于共同财产。中华人民共和国民法典.pdf"
    )
  })

  test("does not expose an unresolvable internal source link", () => {
    renderPage(
      <AgentAnswer
        content={
          "依据该规定处理。[source](#nexaflow-source-550e8400-e29b-41d4-a716-446655440000)" +
          "[source](https://example.test/#nexaflow-source-550e8400-e29b-41d4-a716-446655440000)"
        }
        sources={[
          {
            source_ref: "legacy-source-key",
            knowledge_base: "制度库",
            document: "劳动制度.pdf",
            parent_title: "处理流程",
            section_path: [],
            chunk_index: 1,
            content: "依据该规定处理。",
          },
        ]}
        t={t}
      />
    )

    expect(screen.queryByRole("link", { name: "source" })).toBeNull()
    expect(
      screen.queryByRole("button", {
        name: "来源：劳动制度.pdf · 处理流程",
      })
    ).toBeNull()
  })

  test("does not flash an incomplete source marker during streaming", () => {
    renderPage(
      <AgentAnswer
        content="依据该规定处理。[source](#nexaflow-source-legacy-source-key"
        sources={[
          {
            source_ref: "legacy-source-key",
            knowledge_base: "制度库",
            document: "劳动制度.pdf",
            parent_title: "处理流程",
            section_path: [],
            chunk_index: 1,
            content: "依据该规定处理。",
          },
        ]}
        t={t}
      />
    )

    expect(screen.queryByText("source")).toBeNull()
    expect(
      screen.queryByRole("button", {
        name: "来源：劳动制度.pdf · 处理流程",
      })
    ).toBeNull()
  })

  test("shows an interrupted comparison without turning unrelated hits into citations", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "调研两个平台")] },
      history: {
        items: [
          run({
            status: "failed",
            error: "模型超时",
            result: "NexaFlow 与 MaxKB 的对比",
            sources: [
              {
                source_ref: "unused",
                knowledge_base: "法律条文",
                document: "电子商务法.md",
                parent_title: "",
                section_path: [],
                chunk_index: 0,
                content: "电子商务平台经营者",
              },
            ],
          }),
        ],
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    expect(await screen.findByText("NexaFlow 与 MaxKB 的对比")).toBeTruthy()
    expect(screen.queryByText("电子商务法.md")).toBeNull()
    expect(
      screen.getByText("以下是中断前生成的内容，回答尚未完成。")
    ).toBeTruthy()
  })

  test("edits and resends only the latest user message", async () => {
    let regenerateBody: unknown
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      if (url.endsWith("/profile")) return jsonResponse(PROFILE)
      if (url.includes("/conversations")) {
        return jsonResponse({
          items: [conversation("conv-1", "First question")],
        })
      }
      if (url.includes("/runs/run-edited/stream")) {
        return sseResponse([
          {
            type: "complete",
            sequence: 1,
            run: run({
              id: "run-edited",
              question: "Edited second question",
              result: "Edited answer",
            }),
          },
        ])
      }
      if (method === "POST" && url.endsWith("/runs/run-2/regenerate")) {
        regenerateBody = JSON.parse(String(init?.body))
        return jsonResponse(
          run({
            id: "run-edited",
            question: "Edited second question",
            result: "Edited answer",
          })
        )
      }
      if (url.includes("/runs")) {
        return jsonResponse({
          items: [
            run({
              id: "run-2",
              question: "Second question",
              result: "Second answer",
            }),
            run({
              id: "run-1",
              question: "First question",
              result: "First answer",
            }),
          ],
          total: 2,
          offset: 0,
          limit: 200,
        })
      }
      return jsonResponse({})
    }

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    await screen.findByText("Second answer")
    expect(screen.getAllByRole("button", { name: "编辑消息" })).toHaveLength(1)
    fireEvent.click(screen.getByRole("button", { name: "编辑消息" }))
    fireEvent.change(screen.getByLabelText("编辑消息"), {
      target: { value: "Edited second question" },
    })
    fireEvent.click(screen.getByRole("button", { name: "重新发送" }))

    await screen.findByText("Edited answer")
    expect(regenerateBody).toEqual({
      goal: "Edited second question",
      request_id: expect.any(String),
    })
    expect(screen.getAllByText("First question").length).toBeGreaterThan(0)
  })

  test("renders history runs, selects conversations, and starts fresh", async () => {
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL("https://nexaflow.example/chat/agent-1")
    const historyByConversation: Record<string, ExternalAgentRun[]> = {
      "conv-1": [
        run({
          id: "r-md",
          question: "第一个问题",
          result: "## 历史回答\n列表",
        }),
        run({
          id: "r-fail",
          question: "失败问题",
          status: "failed",
          result: "",
          error: "历史失败",
        }),
        run({
          id: "r-cancel",
          question: "取消问题",
          status: "cancelled",
          result: "",
        }),
        run({
          id: "r-queued",
          question: "排队问题",
          status: "queued",
          result: "",
        }),
        run({
          id: "r-running",
          question: "进行中问题",
          status: "running",
          result: "",
        }),
        run({
          id: "r-ans",
          question: "回答阶段",
          result: "",
          status: "succeeded",
          progress: [
            {
              id: "ans-1",
              type: "answer",
              status: "succeeded",
              stage: "succeeded",
              turn: 1,
              count: null,
              hits: [],
            },
            knowledgeEvent("k-h", "succeeded", { count: 1 }),
          ],
        }),
      ],
      "conv-2": [
        run({
          id: "r2",
          question: "第二个会话的问题",
          result: "第二回答",
        }),
      ],
    }
    fetchHandler = (url, init) => {
      if (url.endsWith("/profile")) return jsonResponse(PROFILE)
      if (url.includes("/conversations")) {
        return jsonResponse({
          items: [
            conversation("conv-1", "第一个会话"),
            conversation("conv-2", "第二个会话"),
          ],
        })
      }
      if (url.includes("/runs") && (init?.method ?? "GET") === "GET") {
        const conversationId = new URL(
          url,
          "http://localhost"
        ).searchParams.get("conversation_id")
        return jsonResponse({
          items: historyByConversation[conversationId ?? ""] ?? [],
          total: 0,
          offset: 0,
          limit: 200,
        })
      }
      return jsonResponse({})
    }

    renderPage(<PublicAgentChat agentId="agent-1" />)

    expect(await screen.findByRole("form", { name: "开始新对话" })).toBeTruthy()
    expect(screen.queryByText("第一个问题")).toBeNull()
    expect(window.location.search).toBe("")

    fireEvent.click(screen.getByRole("button", { name: /第一个会话/ }))

    expect(
      await screen.findByRole("heading", { name: "历史回答" })
    ).toBeTruthy()
    expect(screen.getByText("列表")).toBeTruthy()
    expect(screen.getByText("历史失败")).toBeTruthy()
    expect(screen.getByText("运行已取消")).toBeTruthy()
    expect(screen.getByText("等待执行")).toBeTruthy()
    // Every run without progress shows the generating hint (queued excepted).
    expect(screen.getAllByText("正在生成回答").length).toBeGreaterThanOrEqual(1)
    // An answer-only timeline synthesizes an analysis step before it.
    expect(screen.getByText("已完成分析")).toBeTruthy()
    expect(screen.getByText("回答已生成")).toBeTruthy()
    expect(
      new URLSearchParams(window.location.search).get("conversation_id")
    ).toBe("conv-1")
    const currentConversationButton = screen
      .getByText("第一个会话")
      .closest("button")!
    expect(currentConversationButton.getAttribute("aria-current")).toBe("page")

    // Selecting the current conversation keeps its already-loaded messages.
    fireEvent.click(currentConversationButton)
    expect(Boolean(screen.queryByText("正在加载"))).toBe(false)
    expect(screen.getByText("第一个问题")).toBeTruthy()

    // Switch to the second conversation.
    fireEvent.click(screen.getByRole("button", { name: /第二个会话/ }))
    expect(await screen.findByText("第二个会话的问题")).toBeTruthy()
    expect(screen.queryByText("第一个问题")).toBeNull()
    expect(
      new URLSearchParams(window.location.search).get("conversation_id")
    ).toBe("conv-2")

    // Start a brand-new conversation.
    fireEvent.click(screen.getByRole("button", { name: "新建对话" }))
    expect(await screen.findByRole("form", { name: "开始新对话" })).toBeTruthy()
    expect(window.location.pathname).toBe("/chat/agent-1")
    expect(window.location.search).toBe("")
  })

  test.each(["agent", "workflow"])(
    "keeps the reader's position during %s streaming and follows again at the bottom",
    async (kind) => {
      let controller: ReadableStreamDefaultController<Uint8Array>
      const encoder = new TextEncoder()
      const stream = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value
        },
      })
      const agentHandler = agentFetchHandler({
        conversations: { items: [conversation("conv-1", "A long answer")] },
        history: {
          items: [
            run({
              status: "running",
              result: "First chunk",
              live_stream_epoch: "w1",
            }),
          ],
        },
        streamResponses: [() => sseStreamResponse(stream)],
      })
      fetchHandler =
        kind === "agent"
          ? agentHandler
          : (url, init) => {
              if (url.endsWith("/profile"))
                return jsonResponse(workflowProfile())
              if (url.includes("/conversations"))
                return jsonResponse({ items: [] })
              if (url.includes("/stream")) return sseStreamResponse(stream)
              const current = workflowRun({
                status: "running",
                outputs: { result: "First chunk" },
                live_stream_epoch: "w1",
              })
              if (url.includes("/runs") && init?.method === "POST")
                return jsonResponse(current, 201)
              if (url.includes("/runs"))
                return jsonResponse({ items: [current] })
              return jsonResponse({})
            }
      const view = renderPage(
        kind === "agent" ? (
          <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
        ) : (
          <PublicWorkflowChat workflowId="wf-1" />
        )
      )
      try {
        if (kind === "workflow") {
          await screen.findByRole("heading", { name: "公开流程" })
          sendMessage("A long answer")
        }
        const answer = await screen.findByText("First chunk")
        const host = answer.closest(".overflow-y-auto") as HTMLDivElement
        let height = 1000
        let top = 800
        Object.defineProperties(host, {
          scrollHeight: { configurable: true, get: () => height },
          clientHeight: { configurable: true, value: 200 },
          scrollTop: {
            configurable: true,
            get: () => top,
            set: (value: number) => {
              top = Math.max(0, Math.min(value, height - 200))
            },
          },
        })
        const emit = (delta: string, sequence: string) =>
          controller.enqueue(
            encoder.encode(
              sseFrame({
                type: "answer_delta",
                delta,
                stream_epoch: "w1",
                live_sequence: sequence,
              })
            )
          )

        height = 1200
        emit(" second chunk", "1-0")
        await screen.findByText(/second chunk/)
        await waitFor(() => expect(top).toBe(1000))

        fireEvent.wheel(host, { deltaY: -20 })
        host.scrollTop = 980
        fireEvent.scroll(host)
        height = 1300
        emit(" third chunk", "2-0")
        await screen.findByText(/third chunk/)
        expect(top).toBe(980)

        host.scrollTop = 100
        fireEvent.scroll(host)
        height = 1400
        emit(" fourth chunk", "3-0")
        await screen.findByText(/fourth chunk/)
        expect(top).toBe(100)

        host.scrollTop = 1200
        fireEvent.scroll(host)
        height = 1500
        emit(" fifth chunk", "4-0")
        await screen.findByText(/fifth chunk/)
        await waitFor(() => expect(top).toBe(1300))
      } finally {
        view.unmount()
        controller!.close()
      }
    }
  )

  test("streams a full run and renders the execution timeline", async () => {
    const requests: string[] = []
    const createBodies: Array<Record<string, unknown>> = []
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [conversation("conv-1", "第一个会话")] },
        history: { items: [], total: 0, offset: 0, limit: 200 },
        createRun: (body) => {
          createBodies.push(body)
          return jsonResponse(
            run({
              status: "running",
              question: String(body.goal),
              result: "",
            }),
            201
          )
        },
        streamResponses: [
          () =>
            sseResponse([
              {
                type: "run",
                sequence: 0,
                run: run({
                  status: "running",
                  question: "什么是 NexaFlow？",
                  result: "",
                }),
              },
              {
                type: "reasoning_delta",
                turn: 1,
                delta: "让我想想",
                stream_epoch: "w1",
                live_sequence: "1-0",
              },
              {
                type: "reasoning_delta",
                turn: 1,
                delta: "\n继续想",
                stream_epoch: "w1",
                live_sequence: "2-0",
              },
              {
                type: "progress",
                sequence: 1,
                event: knowledgeEvent("k1", "running"),
              },
              {
                type: "progress",
                sequence: 2,
                event: knowledgeEvent("k2", "succeeded", {
                  count: 2,
                  hits: [
                    {
                      knowledge_base: "kb-1",
                      document: "doc-1",
                      content: "片段内容",
                    },
                  ],
                }),
              },
              {
                type: "progress",
                sequence: 3,
                event: knowledgeEvent("k3", "succeeded", { count: 0 }),
              },
              {
                type: "progress",
                sequence: 4,
                event: toolEvent("t1", "running", {
                  tool_name: "search",
                  tool_label: "Search",
                  tool_kind: "mcp",
                  server_name: "Tavily",
                  input: { q: "x" },
                }),
              },
              {
                type: "progress",
                sequence: 5,
                event: toolEvent("t2", "succeeded", {
                  tool_name: "web_search",
                  tool_label: "Web search",
                  tool_kind: "mcp",
                  server_name: "Tavily",
                  input: { query: "NexaFlow" },
                  output: { results: ["r1"] },
                }),
              },
              {
                type: "progress",
                sequence: 6,
                event: toolEvent("f1", "failed", {
                  tool_name: "db_query",
                  tool_label: "DB Query",
                }),
              },
              {
                type: "progress",
                sequence: 7,
                event: toolEvent("g1", "succeeded"),
              },
              {
                type: "progress",
                sequence: 8,
                event: {
                  id: "a1",
                  type: "answer",
                  status: "running",
                  stage: "analyzing",
                  turn: 1,
                  count: null,
                  hits: [],
                },
              },
              {
                type: "progress",
                sequence: 9,
                event: {
                  id: "a2",
                  type: "answer",
                  status: "succeeded",
                  stage: "succeeded",
                  turn: 1,
                  count: null,
                  hits: [],
                },
              },
              {
                type: "answer_delta",
                delta: "## 回答标题\n**加粗**内容",
                stream_epoch: "w1",
                live_sequence: "3-0",
              },
              {
                type: "complete",
                sequence: 10,
                run: run({
                  status: "succeeded",
                  question: "什么是 NexaFlow？",
                  result: "## 回答标题\n**加粗**内容",
                  progress: FULL_PROGRESS,
                }),
              },
            ]),
        ],
      },
      requests
    )

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByRole("form", { name: "开始新对话" })

    sendMessage("什么是 NexaFlow？")

    expect(
      await screen.findByRole("heading", { name: "回答标题" })
    ).toBeTruthy()
    expect(screen.getByText("加粗")).toBeTruthy()
    const process = screen.getByText("执行过程").closest("details")!
    expect(process.open).toBe(false)
    expect(screen.queryByText(/让我想想/)).toBeNull()
    fireEvent.click(screen.getByText("执行过程"))
    const reasoningStep = screen.getByRole("button", { name: "已完成分析" })
    expect(reasoningStep.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(reasoningStep)
    expect(screen.getByText(/让我想想/)).toBeTruthy()
    expect(screen.queryByText("正在分析问题")).toBeNull()
    expect(screen.getByText("正在整理工具结果")).toBeTruthy()
    expect(screen.getAllByText("已完成分析")).toHaveLength(3)
    expect(screen.queryByText("正在准备工具调用")).toBeNull()
    expect(screen.queryAllByText("运行中")).toHaveLength(0)
    expect(
      process.querySelectorAll(".animate-spin, .bui-thinking-busy")
    ).toHaveLength(0)
    expect(screen.getByText("已检索 2 个知识片段")).toBeTruthy()
    expect(screen.getByText("已检索 0 个知识片段")).toBeTruthy()
    expect(screen.getByText("Search")).toBeTruthy()
    expect(screen.getByText("搜索网页")).toBeTruthy()
    expect(
      screen
        .getByRole("button", { name: /查看 GitHub 仓库列表/ })
        .querySelector('img[src="/integration-icons/github.svg"]')
    ).toBeTruthy()
    expect(screen.getAllByText("完成").length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText("调用失败")).toBeTruthy()
    expect(screen.getByText("DB Query")).toBeTruthy()
    expect(screen.getByText("工具")).toBeTruthy()
    expect(screen.queryByText("正在生成回答")).toBeNull()
    expect(screen.getAllByText("回答已生成")).toHaveLength(2)
    expect(
      process.querySelector('use[href="/process-icons.svg#chat"]')
    ).toBeTruthy()
    expect(screen.getByText("什么是 NexaFlow？")).toBeTruthy()
    expect(
      (screen.getByLabelText("请输入问题") as HTMLTextAreaElement).value
    ).toBe("")
    expect(screen.getAllByRole("button", { name: "复制" }).length).toBe(2)

    // Expand the successful knowledge row to reveal its hits.
    expect(
      screen
        .getByRole("button", { name: /已检索 2 个知识片段/ })
        .querySelector('[data-slot="knowledge-icon"]')
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /已检索 2 个知识片段/ }))
    expect(screen.getByText("doc-1")).toBeTruthy()
    expect(screen.getByText("kb-1")).toBeTruthy()
    expect(screen.getByText("片段内容")).toBeTruthy()

    // Expand the empty knowledge row.
    fireEvent.click(screen.getByRole("button", { name: /已检索 0 个知识片段/ }))
    expect(screen.getByText("未检索到相关知识片段")).toBeTruthy()

    // Expand the succeeded tool row to reveal input and output.
    expect(
      screen
        .getByRole("button", { name: /搜索网页/ })
        .querySelector('use[href="/process-icons.svg#search"]')
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /搜索网页/ }))
    expect(screen.getByText("web_search")).toBeTruthy()
    expect(screen.getByText("调用输入")).toBeTruthy()
    expect(screen.queryByText(/内容过长已截断/)).toBeNull()
    expect(screen.getByText(/query/)).toBeTruthy()
    expect(screen.getByText(/r1/)).toBeTruthy()

    // A tool row without input or output is not expandable.
    expect(screen.queryByRole("button", { name: /^工具$/ })).toBeNull()

    // Reasoning box follows its own scroll.
    fireEvent.scroll(screen.getByText(/让我想想/), {
      target: { scrollTop: 200 },
    })

    // The execution process can be collapsed.
    fireEvent.click(screen.getByText("执行过程"))
    expect(
      (screen.getByText("执行过程").closest("details") as HTMLDetailsElement)
        .open
    ).toBe(false)

    // The create request carried the goal and conversation.
    expect(createBodies[0]).toEqual({
      request_id: expect.any(String),
      goal: "什么是 NexaFlow？",
      conversation_id: "conv-1",
      approval_mode: "always_ask",
    })
    expect(
      requests.some(
        (request) => request.startsWith("POST") && request.includes("/runs")
      )
    ).toBe(true)
    expect(
      requests.some((request) =>
        request.includes("/stream?after=0&live_after=0-0")
      )
    ).toBe(true)
  })

  test("starts a conversation from the empty state and records the new id", async () => {
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL("https://nexaflow.example/chat/agent-1")
    const createBodies: Array<Record<string, unknown>> = []
    fetchHandler = agentFetchHandler({
      conversations: { items: [] },
      history: () =>
        jsonResponse({
          items: [
            run({
              id: "run-new",
              conversation_id: "conv-new",
              question: "开始吧",
              status: "succeeded",
              result: "新会话回答",
            }),
          ],
          total: 1,
          offset: 0,
          limit: 200,
        }),
      createRun: (body) => {
        createBodies.push(body)
        return jsonResponse(
          run({
            id: "run-new",
            conversation_id: "conv-new",
            status: "running",
            question: String(body.goal),
            result: "",
          }),
          201
        )
      },
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "run",
              sequence: 0,
              run: run({
                id: "run-new",
                conversation_id: "conv-new",
                status: "running",
                result: "",
              }),
            },
            {
              type: "complete",
              sequence: 1,
              run: run({
                id: "run-new",
                conversation_id: "conv-new",
                status: "succeeded",
                result: "新会话回答",
              }),
            },
          ]),
      ],
    })

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "执行权限：请求批准" })
    )
    fireEvent.click(await screen.findByRole("menuitem", { name: /完全访问/ }))
    fireEvent.click(await screen.findByRole("button", { name: "启用完全访问" }))
    sendMessage("开始吧")

    expect(await screen.findByText("新会话回答")).toBeTruthy()
    expect(createBodies[0]).toEqual({
      request_id: expect.any(String),
      goal: "开始吧",
      approval_mode: "full_access",
    })
    expect(
      new URLSearchParams(window.location.search).get("conversation_id")
    ).toBe("conv-new")
  })

  test("surfaces stream errors only in the run bubble", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "run",
              sequence: 0,
              run: run({ status: "running", result: "" }),
            },
            {
              type: "error",
              sequence: 1,
              run: run({ status: "failed", result: "", error: "模型超时" }),
            },
          ]),
      ],
    })

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })

    sendMessage("会失败的请求")

    await waitFor(() => expect(screen.getByText("模型超时")).toBeTruthy())
    expect(screen.getAllByText("模型超时")).toHaveLength(1)
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("shows a streamed provider HTTP 402 once in the failed reply without exposing the upstream detail", async () => {
    const question = "Summarize the report"
    fetchHandler = agentFetchHandler({
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "error",
              sequence: 1,
              run: run({
                question,
                status: "failed",
                result: "",
                error: "Provider returned status 402: insufficient quota.",
              }),
            },
          ]),
      ],
    })
    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage(question)

    const reason = await screen.findByText(/余额或额度不足/)
    expect(reason.textContent).toContain("HTTP 402")
    expect(reason.closest("article")?.textContent).toContain(question)
    expect(screen.queryByText(/^(请求失败|请求错误)$/)).toBeNull()
    expect(
      screen.queryByText(/Provider returned status|insufficient quota/)
    ).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("ends empty progress on failure and preserves a partial delivery explanation", async () => {
    fetchHandler = agentFetchHandler({
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "run",
              sequence: 0,
              run: run({ status: "running", result: "", progress: [] }),
            },
            {
              type: "error",
              sequence: 1,
              run: run({
                status: "failed",
                result: "The deck was not saved.",
                error: "Agent file delivery incomplete.",
                progress: [],
              }),
            },
          ]),
      ],
    })
    const { container } = renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("Create slides")
    expect(await screen.findByText("The deck was not saved.")).toBeTruthy()
    expect(
      screen.getByText("部分文件未交付，已生成的文件仍可下载。")
    ).toBeTruthy()
    expect(screen.queryByText("正在生成回答")).toBeNull()
    expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
  })

  test("does not label a truncated public response as generated", async () => {
    const progress: ExternalAgentProgressEvent[] = [
      {
        id: "answer-truncated",
        type: "answer",
        status: "running",
        stage: "running",
        turn: 1,
        count: null,
        hits: [],
      },
    ]
    fetchHandler = agentFetchHandler({
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "run",
              sequence: 0,
              run: run({ status: "running", result: "", progress }),
            },
            {
              type: "error",
              sequence: 1,
              run: run({
                status: "failed",
                result: "",
                error: "Agent response was truncated.",
                progress,
              }),
            },
          ]),
      ],
    })
    const { container } = renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("会截断的请求")
    expect(await screen.findByText("模型回答被截断，请重试。")).toBeTruthy()
    expect(screen.getByText("Agent 回答失败")).toBeTruthy()
    expect(Boolean(screen.queryByText("回答已生成"))).toBe(false)
    expect(Boolean(screen.queryByText("正在生成回答"))).toBe(false)
    expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
  })

  test.each(["failed", "cancelled"] as const)(
    "preserves a completed public answer when follow-up is %s",
    async (status) => {
      const progress: ExternalAgentProgressEvent[] = [1, 2].map((turn) => ({
        id: "answer-" + turn,
        type: "answer",
        status: "failed",
        stage: "failed",
        turn,
        count: null,
        hits: [],
      }))
      fetchHandler = agentFetchHandler({
        streamResponses: [
          () =>
            sseResponse([
              {
                type: "run",
                sequence: 0,
                run: run({ status: "running", result: "" }),
              },
              {
                type: "error",
                sequence: 1,
                run: run({
                  status,
                  result: "",
                  error: "Agent response was truncated.",
                  progress,
                  session_inputs: [
                    {
                      input_id: "follow-up",
                      mode: "follow_up",
                      content: "Second question",
                      sequence: 1,
                      run_id: "run-1",
                      status: "applied",
                      previous_answer: "First answer remains valid",
                      previous_answer_turn: 1,
                    },
                  ],
                }),
              },
            ]),
        ],
      })
      const { container } = renderPage(<PublicAgentChat agentId="agent-1" />)
      await screen.findByRole("form", { name: "开始新对话" })
      sendMessage("First question")
      expect(await screen.findByText("First answer remains valid")).toBeTruthy()
      expect(screen.getAllByText("回答已生成")).toHaveLength(1)
      expect(
        screen.getByText(status === "failed" ? "Agent 回答失败" : "已停止")
      ).toBeTruthy()
      expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
    }
  )

  test("shows a failed bubble when creating the run fails", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      history: {
        items: [run({ result: "历史内容" })],
        total: 1,
        offset: 0,
        limit: 200,
      },
      createRun: () => jsonResponse({ detail: "创建失败" }, 500),
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("历史内容")

    sendMessage("无法创建")

    await screen.findByText("创建失败")
    expect(screen.getAllByText("创建失败")).toHaveLength(1)
    expect(screen.queryByRole("alert")).toBeNull()
    // Earlier history is untouched by the failed send.
    expect(screen.getByText("历史内容")).toBeTruthy()
    // The send button returns to its idle state after the failure.
    expect(screen.queryByLabelText("停止生成")).toBeNull()
  })

  test("cancels a running generation", async () => {
    const requests: string[] = []
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [] },
        createRun: () =>
          jsonResponse(
            run({ id: "run-1", status: "running", result: "" }),
            201
          ),
        cancelRun: () =>
          jsonResponse(
            run({
              id: "run-1",
              status: "cancelled",
              result: "",
              error: "Agent run was cancelled.",
              progress: [
                {
                  id: "analysis-1",
                  type: "analysis",
                  status: "running",
                  stage: "analyzing",
                  turn: 1,
                  count: null,
                  reasoning: "仍在思考",
                  hits: [],
                },
                {
                  id: "answer-1",
                  type: "answer",
                  status: "failed",
                  stage: "failed",
                  turn: 1,
                  count: null,
                  hits: [],
                },
              ],
            })
          ),
        streamResponses: [() => new Promise<Response>(() => {})],
      },
      requests
    )

    const { container } = renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("慢慢来")
    expect(await screen.findByLabelText("停止生成")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("停止生成"))

    await waitFor(() => expect(screen.getByLabelText("发送问题")).toBeTruthy())
    await waitFor(() =>
      expect(
        requests.some(
          (request) => request.includes("POST") && request.endsWith("/cancel")
        )
      ).toBe(true)
    )
    await waitFor(() =>
      expect(screen.getAllByText("运行已取消").length).toBeGreaterThan(0)
    )
    expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
    expect(screen.queryByText("正在生成回答")).toBeNull()
    expect(
      (screen.getByLabelText("请输入问题") as HTMLTextAreaElement).disabled
    ).toBe(false)
  })

  test("stops an approved tool waiting for execution when the run is cancelled", async () => {
    const call = {
      ...TOOL_CALL,
      turn: 2,
      tool_kind: "integration",
      tool_name: "tencent_meeting_list_meetings",
      server_name: "",
      arguments: {},
    } satisfies AgentToolCall
    const progress = [
      toolEvent("activate", "succeeded", { tool_name: "activate_tools" }),
      toolEvent("previous", "failed", {
        tool_kind: call.tool_kind,
        tool_name: call.tool_name,
        output: "Integration CLI execution failed.",
      }),
    ]
    fetchHandler = agentFetchHandler({
      history: { items: [run({ status: "awaiting_approval", result: "" })] },
      streamResponses: [() => sseStreamResponse(new ReadableStream())],
      toolCalls: () => jsonResponse([call]),
      cancelRun: () =>
        jsonResponse(run({ status: "cancelled", result: "", progress })),
    })
    const { container } = renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    fireEvent.click(await screen.findByRole("button", { name: "批准并执行" }))
    await screen.findByText("等待执行")
    expect(screen.getByText("查看腾讯会议列表")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("停止生成"))
    await screen.findByText("运行已取消")
    expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
    expect(screen.queryByText("等待执行")).toBeNull()
    expect(screen.getByText("完成")).toBeTruthy()
    expect(screen.getByText("集成 CLI 执行失败。")).toBeTruthy()
  })

  test("cancels a run when the server response arrives after stop", async () => {
    const requests: string[] = []
    let resolveCreate!: (response: Response) => void
    const createResponse = new Promise<Response>((resolve) => {
      resolveCreate = resolve
    })
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [] },
        createRun: () => createResponse,
        cancelRun: () =>
          jsonResponse(
            run({
              id: "run-late",
              status: "cancelled",
              result: "",
              error: "Agent run was cancelled.",
            })
          ),
        streamResponses: [() => sseStreamResponse(null)],
      },
      requests
    )

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("先停一下")
    await screen.findByLabelText("停止生成")
    fireEvent.click(screen.getByLabelText("停止生成"))

    expect(
      requests.some(
        (request) => request.includes("POST") && request.endsWith("/cancel")
      )
    ).toBe(false)
    resolveCreate(
      jsonResponse(run({ id: "run-late", status: "running", result: "" }), 201)
    )

    await waitFor(() =>
      expect(
        requests.some(
          (request) => request.includes("POST") && request.endsWith("/cancel")
        )
      ).toBe(true)
    )
    await waitFor(() => expect(screen.getByText("运行已取消")).toBeTruthy())
  })

  test("ends an uncertain image approval on failure while retaining its details", async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>
    const image = {
      ...TOOL_CALL,
      tool_kind: "builtin",
      tool_name: "generate_image",
      server_name: "",
      status: "uncertain",
    } satisfies AgentToolCall
    const progress = [
      toolEvent(image.call_id, "running", {
        tool_name: image.tool_name,
        tool_kind: image.tool_kind,
        input: { filename: "sample.png" },
      }),
    ]
    fetchHandler = agentFetchHandler({
      history: {
        items: [run({ status: "awaiting_approval", result: "", progress })],
      },
      streamResponses: [
        () =>
          sseStreamResponse(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller
              },
            })
          ),
      ],
      toolCalls: () => jsonResponse([image]),
    })
    const { container } = renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("工具执行结果无法确认，请先核对外部服务的结果。")
    const event = {
      type: "error",
      sequence: 1,
      run: run({
        status: "failed",
        error:
          "Tool outcome is uncertain. Check the external service before retrying.",
        result: "",
        waiting: { reason: "worker" },
        progress,
      }),
    }
    stream.enqueue(new TextEncoder().encode(sseFrame(event)))
    stream.close()
    await screen.findByLabelText("发送问题")
    expect(
      screen.getByText("工具执行结果无法确认，请先核对外部服务的结果。")
    ).toBeTruthy()
    expect(screen.queryAllByText(/不重试并继续|等待执行/)).toHaveLength(0)
    expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
    fireEvent.click(screen.getByText("图片生成"))
    expect(screen.getByText(/sample\.png/)).toBeTruthy()
  })

  test("identifies a timed out research call and warns against blind retries", async () => {
    const error =
      "MCP tool tavily_research timed out. Tool outcome is uncertain. Check the external service before retrying."
    fetchHandler = agentFetchHandler({
      history: {
        items: [
          run({
            status: "failed",
            error,
            result: "",
            progress: [
              toolEvent("research", "failed", {
                tool_name: "mcp_tavily_research_a1b2c3d4",
                tool_kind: "mcp",
                output: error,
              }),
            ],
          }),
        ],
      },
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("Tavily 深度研究")
    expect(
      screen.getAllByText(
        "工具 tavily_research 调用超时，可能已在外部服务执行。请先核对结果再重试。"
      ).length
    ).toBeGreaterThan(0)
    expect(screen.queryAllByText(/不重试并继续|批准并执行/)).toHaveLength(0)
  })

  test("shows a read-only notice for an old uncertain image approval", async () => {
    fetchHandler = agentFetchHandler({
      history: {
        items: [run({ status: "awaiting_approval", result: "" })],
      },
      toolCalls: () =>
        jsonResponse([
          {
            ...TOOL_CALL,
            tool_name: "generate_image",
            tool_kind: "builtin",
            server_name: "",
            status: "uncertain",
            last_error: "Tool invocation deadline expired.",
          },
        ]),
      streamResponses: [() => pausedApprovalResponse()],
    })
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("工具执行结果无法确认，请先核对外部服务的结果。")
    expect(screen.queryAllByText(/拒绝|批准并执行|不重试并继续/)).toHaveLength(0)
  })

  test("replaces running image progress when its ledger outcome becomes uncertain", () => {
    const progress = [
      toolEvent("image-call", "running", { tool_name: "generate_image" }),
    ]
    const calls = [
      {
        ...TOOL_CALL,
        call_id: "image-call",
        tool_name: "generate_image",
        server_name: "",
        status: "uncertain" as const,
      },
    ]
    expect(visiblePublicToolProgress(progress, calls)).toEqual([])
    expect(unrenderedPublicToolCalls(progress, calls)).toEqual(calls)
  })

  test("refreshes a stale approval after the server reports an uncertain outcome", async () => {
    const requests: string[] = []
    let conflicted = false
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [conversation("conv-1", "生图任务")] },
        streamResponses: [() => pausedApprovalResponse()],
        history: {
          items: [run({ status: "awaiting_approval", result: "" })],
        },
        toolCalls: () =>
          jsonResponse([
            {
              ...TOOL_CALL,
              status: conflicted ? "uncertain" : "awaiting_approval",
            },
          ]),
        resolveRun: () => {
          conflicted = true
          return jsonResponse(
            {
              detail:
                "Tool outcome is uncertain. Check the external service before retrying.",
            },
            409
          )
        },
      },
      requests
    )
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    fireEvent.click(await screen.findByRole("button", { name: "批准并执行" }))
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "工具执行结果无法确认，请先核对外部服务的结果。"
      )
    )
    await waitFor(() =>
      expect(screen.queryAllByText(/拒绝|批准并执行|不重试并继续/)).toHaveLength(0)
    )
    expect(
      requests.filter((request) => request.endsWith("/approve"))
    ).toHaveLength(1)
    expect(requests.some((request) => request.endsWith("/reject"))).toBe(false)
  })

  test("approves a tool call and resumes observing the run", async () => {
    const requests: string[] = []
    let approved = false
    let approvalStream: ReadableStreamDefaultController<Uint8Array> | null =
      null
    const encoder = new TextEncoder()
    const pushEvent = (event: object) =>
      approvalStream?.enqueue(encoder.encode(sseFrame(event)))
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [] },
        // After the stream ends, the conversation is refreshed from history,
        // which still shows the run awaiting approval.
        history: () =>
          jsonResponse({
            items: [
              run({
                id: "run-1",
                status: approved ? "succeeded" : "awaiting_approval",
                result: approved ? "批准后的回答" : "",
              }),
              run({ id: "run-2", status: "succeeded", result: "并行回答" }),
            ],
            total: 2,
            offset: 0,
            limit: 200,
          }),
        createRun: (body) =>
          jsonResponse(
            run({ status: "running", question: String(body.goal), result: "" }),
            201
          ),
        streamResponses: [
          () =>
            sseStreamResponse(
              new ReadableStream({
                start(controller) {
                  approvalStream = controller
                  for (const event of [
                    {
                      type: "run",
                      sequence: 0,
                      run: run({ status: "running", result: "" }),
                    },
                    {
                      type: "progress",
                      event: toolEvent("preparing-call-1", "running", {
                        stage: "preparing",
                        tool_name: "web_search",
                        tool_kind: "mcp",
                        server_name: "Tavily",
                      }),
                    },
                    {
                      type: "approval_required",
                      call_id: "call-1",
                      reason: "需要确认",
                    },
                  ])
                    pushEvent(event)
                },
              })
            ),
        ],
        toolCalls: () => jsonResponse(approved ? [] : [TOOL_CALL]),
        resolveRun: () => {
          approved = true
          const { promise, resolve } = Promise.withResolvers<Response>()
          setTimeout(() => {
            resolve(jsonResponse(run({ status: "running", result: "" })))
            pushEvent({
              type: "answer_delta",
              delta: "批准后的回答",
              stream_epoch: "w1",
              live_sequence: "1-0",
            })
            pushEvent({
              type: "complete",
              sequence: 2,
              run: run({ status: "succeeded", result: "批准后的回答" }),
            })
            approvalStream?.close()
          }, 30)
          return promise
        },
      },
      requests
    )

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })

    sendMessage("需要审批的任务")

    const approvalCard = (await screen.findByText("工具调用需要确认")).closest(
      "section"
    )
    expect(approvalCard).toBeTruthy()
    expect(
      within(approvalCard as HTMLElement).getByText(/web_search/)
    ).toBeTruthy()
    expect(screen.getAllByText(/web_search/)).toHaveLength(1)

    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))

    // While resolving, the decision buttons are disabled.
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: "批准并执行",
          }) as HTMLButtonElement
        ).disabled
      ).toBe(true)
    )

    expect(await screen.findByText("批准后的回答")).toBeTruthy()
    await waitFor(() =>
      expect(screen.queryByText("工具调用需要确认")).toBeNull()
    )
    expect(
      requests.some((request) => request.includes("/tool-calls/call-1/approve"))
    ).toBe(true)
  })

  test("keeps an approved tool visible and the composer usable while execution continues", async () => {
    const encoder = new TextEncoder()
    let streamController: ReadableStreamDefaultController<Uint8Array> | null =
      null
    const inputs: Array<Record<string, unknown>> = []
    fetchHandler = agentFetchHandler({
      conversations: { items: [] },
      createRun: () =>
        jsonResponse(run({ id: "run-1", status: "running", result: "" }), 201),
      streamResponses: [
        () =>
          sseStreamResponse(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streamController = controller
                controller.enqueue(
                  encoder.encode(
                    sseFrame({
                      type: "approval_required",
                      call_id: "call-1",
                      reason: "需要确认",
                    })
                  )
                )
              },
            })
          ),
      ],
      toolCalls: () => jsonResponse([TOOL_CALL]),
      resolveRun: () =>
        jsonResponse(run({ id: "run-1", status: "running", result: "" })),
      sessionInput: (body) => {
        inputs.push(body)
        return jsonResponse(
          {
            ...body,
            run_id: "run-1",
            sequence: inputs.length,
            status: "queued",
          },
          202
        )
      },
    })

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("生成一张图片")

    expect(await screen.findByText("工具调用需要确认")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))

    await waitFor(() =>
      expect(screen.queryByText("工具调用需要确认") === null).toBe(true)
    )
    expect(screen.getByText("搜索网页")).toBeTruthy()
    expect(
      (screen.getByLabelText("请输入问题") as HTMLTextAreaElement).disabled
    ).toBe(false)
    const textarea = screen.getByLabelText("请输入问题") as HTMLTextAreaElement
    expect(screen.getByLabelText("停止生成")).toBeTruthy()
    expect(screen.queryByLabelText("追加后续任务") === null).toBe(true)
    fireEvent.change(textarea, { target: { value: "然后解释图片" } })
    expect(screen.queryByLabelText("停止生成") === null).toBe(true)
    expect(screen.getByLabelText("追加后续任务")).toBeTruthy()
    fireEvent.keyDown(textarea, { key: "Enter" })
    await waitFor(() => expect(inputs).toHaveLength(1))
    expect(inputs[0]?.mode).toBe("follow_up")
    const followUp = screen.getByText("然后解释图片")
    const articleText = followUp.closest("article")?.textContent ?? ""
    expect(articleText.indexOf("然后解释图片")).toBeGreaterThan(
      articleText.indexOf("搜索网页")
    )
    await waitFor(() => expect(textarea.value).toBe(""))
    expect(screen.getByLabelText("停止生成")).toBeTruthy()
    expect(screen.queryByLabelText("追加后续任务") === null).toBe(true)

    fireEvent.change(textarea, { target: { value: "草稿" } })
    expect(screen.queryByLabelText("停止生成") === null).toBe(true)
    fireEvent.change(textarea, { target: { value: " \n " } })
    expect(screen.getByLabelText("停止生成")).toBeTruthy()
    expect(screen.queryByLabelText("追加后续任务") === null).toBe(true)

    streamController?.close()
  }, 10_000)

  test("updates an approved image call from waiting to running on execution progress", async () => {
    const imageCall = {
      ...TOOL_CALL,
      call_id: "image-call",
      tool_name: "generate_image",
      tool_kind: "builtin",
      server_name: "",
    } satisfies AgentToolCall
    const encoder = new TextEncoder()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const emit = (event: unknown) =>
      controller.enqueue(encoder.encode(sseFrame(event)))
    fetchHandler = agentFetchHandler({
      conversations: { items: [] },
      createRun: () =>
        jsonResponse(run({ status: "running", result: "" }), 201),
      streamResponses: [
        () =>
          sseStreamResponse(
            new ReadableStream<Uint8Array>({
              start(value) {
                controller = value
                emit({
                  type: "approval_required",
                  call_id: imageCall.call_id,
                  reason: "需要确认",
                })
              },
            })
          ),
      ],
      toolCalls: () => jsonResponse([imageCall]),
      resolveRun: () => jsonResponse(run({ status: "running", result: "" })),
    })
    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("生成一张图片")
    fireEvent.click(await screen.findByRole("button", { name: "批准并执行" }))
    await screen.findByText("等待执行")

    emit({
      type: "progress",
      event: toolEvent(imageCall.call_id, "running", {
        stage: "running",
        tool_name: imageCall.tool_name,
        tool_kind: imageCall.tool_kind,
        input: { filename: "林念全身镜头" },
      }),
    })
    expect(await screen.findByText("运行中")).toBeTruthy()
    expect(screen.queryByText("等待执行")).toBeNull()

    emit({
      type: "progress",
      event: toolEvent(imageCall.call_id, "succeeded", {
        tool_name: imageCall.tool_name,
        tool_kind: imageCall.tool_kind,
      }),
    })
    emit({
      type: "complete",
      run: run({
        status: "succeeded",
        result: "图片已生成，请下载。",
        progress: [
          toolEvent(imageCall.call_id, "succeeded", {
            tool_name: imageCall.tool_name,
          }),
        ],
      }),
    })
    expect(await screen.findByText("图片已生成，请下载。")).toBeTruthy()
    expect(screen.queryByText("运行中")).toBeNull()
    expect(screen.queryByText("等待执行")).toBeNull()
    expect(screen.queryByLabelText("停止生成")).toBeNull()
  })

  test("does not revive an approved image call after a streamed RAG handoff", async () => {
    let secondCall = false
    const imageCall = {
      ...TOOL_CALL,
      call_id: "image-call",
      tool_name: "generate_image",
      tool_kind: "builtin",
      server_name: "",
    } satisfies AgentToolCall
    const encoder = new TextEncoder()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const emit = (event: unknown) =>
      controller.enqueue(encoder.encode(sseFrame(event)))
    fetchHandler = agentFetchHandler({
      conversations: { items: [] },
      createRun: () =>
        jsonResponse(run({ status: "running", result: "" }), 201),
      streamResponses: [
        () =>
          sseStreamResponse(
            new ReadableStream<Uint8Array>({
              start(value) {
                controller = value
                emit({
                  type: "approval_required",
                  call_id: "image-call",
                  reason: "需要确认",
                })
              },
            })
          ),
      ],
      toolCalls: () =>
        jsonResponse(
          secondCall
            ? [
                { ...imageCall, status: "approved" },
                { ...imageCall, call_id: "second-image-call", turn: 4 },
              ]
            : [imageCall]
        ),
      resolveRun: () => jsonResponse(run({ status: "running", result: "" })),
    })
    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })
    sendMessage("生成一张图片")
    fireEvent.click(await screen.findByRole("button", { name: "批准并执行" }))
    await waitFor(() =>
      expect(screen.queryByText("工具调用需要确认") === null).toBe(true)
    )
    expect(screen.getByText("等待执行")).toBeTruthy()

    // Keep the approval cache stale, just as it is during a real live run.
    emit({
      type: "progress",
      event: toolEvent("image-call", "succeeded", {
        tool_name: "generate_image",
        tool_kind: "builtin",
      }),
    })
    emit({ type: "answer_delta", delta: "图片已生成。" })
    await screen.findByText("图片已生成。")
    emit({
      type: "answer_reset",
      applied_inputs: [
        {
          sequence: 42,
          input_id: "follow-up",
          mode: "follow_up",
          content: "关于租房的条例有哪些",
          previous_answer_turn: 2,
        },
      ],
    })
    emit({
      type: "progress",
      event: knowledgeEvent("rag-call", "succeeded", { turn: 3, count: 6 }),
    })
    emit({ type: "answer_delta", delta: "正在回答租房问题" })
    const answer = await screen.findByText("正在回答租房问题")
    const followUpAnswer = answer.closest(".rounded-2xl") as HTMLElement
    expect(within(followUpAnswer).getByText("查阅知识库")).toBeTruthy()
    expect(within(followUpAnswer).queryByText("图片生成") === null).toBe(true)
    expect(screen.getAllByText("图片生成")).toHaveLength(1)

    // A genuinely new image call in the follow-up must still request approval.
    secondCall = true
    emit({
      type: "approval_required",
      call_id: "second-image-call",
      reason: "需要确认",
    })
    const approve = await within(followUpAnswer).findByRole("button", {
      name: "批准并执行",
    })
    fireEvent.click(approve)
    await waitFor(() =>
      expect(
        within(followUpAnswer).queryByText("工具调用需要确认") === null
      ).toBe(true)
    )
    expect(within(followUpAnswer).getAllByText("图片生成")).toHaveLength(1)
    emit({
      type: "progress",
      event: toolEvent("second-image-call", "running", {
        turn: 4,
        tool_name: "generate_image",
        tool_kind: "builtin",
      }),
    })
    await waitFor(() =>
      expect(within(followUpAnswer).getAllByText("图片生成")).toHaveLength(1)
    )
    controller.close()
  }, 10_000)

  test("keeps the first process and answer before a follow-up in public history", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一问")] },
      history: {
        items: [
          run({
            id: "run-1",
            conversation_id: "conv-1",
            question: "第一问",
            result: "第二个回答",
            status: "succeeded",
            session_inputs: [
              {
                input_id: "input-1",
                mode: "follow_up",
                content: "第二问",
                sequence: 1,
                run_id: "run-1",
                status: "applied",
                previous_answer: "第一个回答",
              },
            ],
            progress: [
              {
                id: "analysis-1",
                type: "analysis",
                status: "succeeded",
                stage: "analyzing",
                turn: 1,
                count: null,
                reasoning: "首问思维",
                hits: [],
              },
              {
                id: "answer-1",
                type: "answer",
                status: "succeeded",
                stage: "succeeded",
                turn: 1,
                count: null,
                hits: [],
              },
              {
                id: "analysis-2",
                type: "analysis",
                status: "succeeded",
                stage: "analyzing",
                turn: 2,
                count: null,
                reasoning: "追问思维",
                hits: [],
              },
              {
                id: "answer-2",
                type: "answer",
                status: "succeeded",
                stage: "succeeded",
                turn: 2,
                count: null,
                hits: [],
              },
            ],
          }),
        ],
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const article = (await screen.findByText("第一个回答")).closest("article")!
    expect(
      article.querySelectorAll(
        '[data-slot="nexaflow-bot-avatar"][data-state="idle"]'
      )
    ).toHaveLength(2)
    await waitFor(() =>
      expect(within(article).getAllByText("执行过程")).toHaveLength(2)
    )
    const processes = within(article)
      .getAllByText("执行过程")
      .map((heading) => heading.closest("details")!)
    for (const process of processes) {
      expect(process.open).toBe(false)
      fireEvent.click(process.querySelector("summary")!)
      fireEvent.click(
        within(process).getByRole("button", { name: "正在分析问题" })
      )
    }
    expect(within(processes[0]).getByText("首问思维")).toBeTruthy()
    expect(within(processes[0]).queryByText("追问思维")).toBeNull()
    expect(within(processes[1]).getByText("追问思维")).toBeTruthy()
    expect(within(processes[1]).queryByText("首问思维")).toBeNull()
    expect(within(article).getByText("第二问")).toBeTruthy()
  })

  test("previews current and historical public HTML exports in their own answers", async () => {
    const historyFetch = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "Generate a page")] },
      history: {
        items: [
          run({
            result: "New page generated",
            session_inputs: [
              {
                input_id: "input-1",
                mode: "follow_up",
                content: "Another page",
                sequence: 1,
                run_id: "run-1",
                status: "applied",
                previous_answer: "First page generated",
                previous_answer_turn: 2,
              },
            ],
            progress: [
              toolEvent("page-1", "succeeded", {
                turn: 1,
                tool_name: "create_artifact",
                output: {
                  filename: "first.html",
                  download_url: "/api/v1/artifacts/first-token",
                },
              }),
              {
                id: "answer-1",
                type: "answer",
                status: "succeeded",
                stage: "succeeded",
                turn: 2,
                count: null,
                hits: [],
              },
              toolEvent("page-2", "succeeded", {
                turn: 3,
                tool_name: "run_skill_script",
                output: {
                  artifacts: [
                    {
                      filename: "second.html",
                      download_url: "/api/v1/artifacts/second-token",
                    },
                  ],
                },
              }),
              {
                id: "answer-2",
                type: "answer",
                status: "succeeded",
                stage: "succeeded",
                turn: 4,
                count: null,
                hits: [],
              },
            ],
          }),
        ],
      },
    })
    fetchHandler = (url, init) =>
      url.includes("/api/v1/artifacts/download")
        ? new Response("<h1>Public page</h1>", {
            headers: { "Content-Type": "text/html" },
          })
        : historyFetch(url, init)
    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    const first = await screen.findByRole("button", {
      name: "预览文件：first.html",
    })
    const second = await screen.findByRole("button", {
      name: "预览文件：second.html",
    })
    const previousAnswer = screen
      .getByText("First page generated")
      .closest(".rounded-2xl")!
    const currentAnswer = screen
      .getByText("New page generated")
      .closest(".rounded-2xl")!
    expect(previousAnswer.contains(first)).toBe(true)
    expect(previousAnswer.contains(second)).toBe(false)
    expect(currentAnswer.contains(second)).toBe(true)
    expect(currentAnswer.contains(first)).toBe(false)
    fireEvent.click(first)
    expect(await screen.findByTitle("文件预览：first.html")).toBeTruthy()
    expect(screen.queryByRole("dialog")).toBeNull()
    const composer = screen.getByRole("textbox", { name: "请输入问题" })
    composer.focus()
    expect(document.activeElement).toBe(composer)
    fireEvent.change(composer, { target: { value: "Adjust the page" } })
    fireEvent.click(second)
    expect(await screen.findByTitle("文件预览：second.html")).toBeTruthy()
    expect(screen.queryByTitle("文件预览：first.html")).toBeNull()
    expect(document.querySelectorAll("iframe")).toHaveLength(1)
    fireEvent.click(screen.getByRole("button", { name: "关闭" }))
    expect((composer as HTMLTextAreaElement).value).toBe("Adjust the page")
    fireEvent.click(first)
    expect(await screen.findByTitle("文件预览：first.html")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "新建对话" }))
    await waitFor(() =>
      expect(screen.queryByTitle("文件预览：first.html")).toBeNull()
    )
  })

  test("resolves a follow-up citation from an earlier search without citing it in the first answer", async () => {
    const downloadUrl = "/api/v1/artifacts/83ccbf9c-7c17-4d78-a46d-637bb88ef48e"
    const source = {
      source_ref: "law-source",
      knowledge_base: "法律条文",
      document: "中华人民共和国刑法.docx",
      parent_title: "死刑",
      section_path: [],
      chunk_index: 1,
      content: "死刑只适用于罪行极其严重的犯罪分子。",
    }
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "生成一张图片")] },
      history: {
        items: [
          run({
            result:
              "死刑只适用于罪行极其严重的犯罪分子。[source](#nexaflow-source-law-source)",
            sources: [source],
            session_inputs: [
              {
                input_id: "input-1",
                mode: "follow_up",
                content: "帮我检索一下什么罪会被判死刑",
                sequence: 1,
                run_id: "run-1",
                status: "applied",
                previous_answer: "图片已生成。",
                previous_answer_turn: 2,
              },
            ],
            progress: [
              toolEvent("image", "succeeded", {
                turn: 1,
                tool_name: "generate_image",
                output: {
                  artifact_id: "83ccbf9c-7c17-4d78-a46d-637bb88ef48e",
                  filename: "generated-image.png",
                  download_url: downloadUrl,
                  preview_url: `${downloadUrl}/preview`,
                },
              }),
              knowledgeEvent("knowledge", "succeeded", {
                turn: 1,
                count: 1,
                hits: [
                  {
                    knowledge_base: source.knowledge_base,
                    document: source.document,
                    content: source.content,
                  },
                ],
              }),
              {
                id: "answer-1",
                type: "answer",
                status: "succeeded",
                stage: "succeeded",
                turn: 2,
                count: null,
                hits: [],
              },
              {
                id: "answer-2",
                type: "answer",
                status: "succeeded",
                stage: "succeeded",
                turn: 4,
                count: null,
                hits: [],
              },
            ],
          }),
        ],
      },
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    const imageAnswer = (await screen.findByText("图片已生成。")).closest(
      ".rounded-2xl"
    )!
    const legalAnswer = screen
      .getByText("死刑只适用于罪行极其严重的犯罪分子。")
      .closest(".rounded-2xl")!
    expect(
      within(imageAnswer).getByRole("button", {
        name: "预览：generated-image.png",
      })
    ).toBeTruthy()
    expect(
      within(imageAnswer).queryByRole("button", {
        name: "来源：中华人民共和国刑法.docx · 死刑",
      })
    ).toBeNull()
    expect(
      within(legalAnswer).getByRole("button", {
        name: "来源：中华人民共和国刑法.docx · 死刑",
      })
    ).toBeTruthy()
    expect(
      within(legalAnswer).queryByRole("button", {
        name: "预览：generated-image.png",
      })
    ).toBeNull()
  })

  test("rejects a tool call and reports resolve failures", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [] },
      history: () =>
        jsonResponse({
          items: [
            run({ id: "run-1", status: "awaiting_approval", result: "" }),
          ],
          total: 1,
          offset: 0,
          limit: 200,
        }),
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "run",
              sequence: 0,
              run: run({ status: "running", result: "" }),
            },
            {
              type: "approval_required",
              call_id: "call-1",
              reason: "需要确认",
            },
            {
              type: "complete",
              sequence: 1,
              run: run({ status: "awaiting_approval", result: "" }),
            },
          ]),
        () => sseStreamResponse(new ReadableStream()),
      ],
      toolCalls: () => jsonResponse([TOOL_CALL]),
      resolveRun: () => jsonResponse({ detail: "拒绝失败" }, 500),
    })

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })

    sendMessage("拒绝这个工具")

    expect(await screen.findByText("工具调用需要确认")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }))

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("拒绝失败")
    )
  })

  test("reports access denial while observing a resumed run", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      history: {
        items: [
          run({ id: "run-paused", status: "awaiting_approval", result: "" }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
      toolCalls: () => jsonResponse([TOOL_CALL]),
      resolveRun: () =>
        jsonResponse(run({ id: "run-paused", status: "running", result: "" })),
      streamResponses: [
        () => pausedApprovalResponse("run-paused"),
        () => new Response("", { status: 403 }),
      ],
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    expect(await screen.findByText("工具调用需要确认")).toBeTruthy()

    // Finish the paused stream before testing the newly resumed stream's error.
    await waitFor(() => expect(screen.queryByLabelText("停止生成")).toBeNull())
    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("资源不存在或无权访问")
    )
  })

  test("shows resumed run errors only in the run bubble", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      history: {
        items: [
          run({ id: "run-paused", status: "awaiting_approval", result: "" }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
      toolCalls: () => jsonResponse([TOOL_CALL]),
      resolveRun: () =>
        jsonResponse(run({ id: "run-paused", status: "running", result: "" })),
      streamResponses: [
        () => pausedApprovalResponse("run-paused"),
        () =>
          sseResponse([
            {
              type: "run",
              sequence: 0,
              run: run({ id: "run-paused", status: "running", result: "" }),
            },
            {
              type: "error",
              sequence: 1,
              run: run({
                id: "run-paused",
                status: "failed",
                result: "",
                error: "观察到的错误",
              }),
            },
          ]),
      ],
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    expect(await screen.findByText("工具调用需要确认")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))

    await screen.findByText("观察到的错误")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("shows the generic error event fallback only in the run bubble", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      history: {
        items: [
          run({ id: "run-paused", status: "awaiting_approval", result: "" }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
      toolCalls: () => jsonResponse([TOOL_CALL]),
      resolveRun: () =>
        jsonResponse(run({ id: "run-paused", status: "running", result: "" })),
      streamResponses: [
        () => pausedApprovalResponse("run-paused"),
        () =>
          sseResponse([
            {
              type: "run",
              sequence: 0,
              run: run({ id: "run-paused", status: "running", result: "" }),
            },
            {
              type: "error",
              sequence: 1,
              run: run({ id: "run-paused", status: "failed", result: "" }),
            },
          ]),
      ],
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    expect(await screen.findByText("工具调用需要确认")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))

    await screen.findByText("回答失败，请稍后重试。")
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("shows attachment upload failures in the failed bubble", async () => {
    const requests: string[] = []
    fetchHandler = (url, init) => {
      const method = init?.method ?? "GET"
      requests.push(`${method} ${url}`)
      if (url.endsWith("/profile")) return jsonResponse(PROFILE)
      if (url.includes("/conversations")) {
        return jsonResponse({
          items: [conversation("conv-1", "第一个会话")],
        })
      }
      if (url.includes("/uploads")) {
        return jsonResponse({ detail: "文件上传失败" }, 500)
      }
      if (url.includes("/runs") && method === "GET") {
        return jsonResponse({
          items: [
            run({
              id: "run-1",
              conversation_id: "conv-1",
              status: "succeeded",
              result: "历史回答",
            }),
          ],
          total: 1,
          offset: 0,
          limit: 200,
        })
      }
      return jsonResponse({})
    }

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("历史回答")

    const fileInput = document.querySelector('input[type="file"]')
    fireEvent.change(fileInput as HTMLInputElement, {
      target: {
        files: [new File(["x"], "broken.txt", { type: "text/plain" })],
      },
    })
    sendMessage("带附件发送")

    await screen.findByText("文件上传失败")
    expect(screen.getByLabelText("移除 broken.txt")).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
    // The failed upload aborts the send before any run is created.
    expect(
      requests.some(
        (request) => request.startsWith("POST") && request.includes("/runs")
      )
    ).toBe(false)
    expect(screen.queryByLabelText("停止生成")).toBeNull()
  })

  test("shows an error when loading history fails", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      history: () => jsonResponse({ detail: "历史加载失败" }, 500),
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("历史加载失败")
    )
    expect(screen.getByRole("form", { name: "开始新对话" })).toBeTruthy()
  })

  test("loads tool calls for paused runs from history and ignores failures", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      history: {
        items: [
          run({
            id: "run-paused",
            status: "awaiting_approval",
            result: "",
            progress: [],
          }),
        ],
        total: 1,
        offset: 0,
        limit: 200,
      },
      toolCalls: () => jsonResponse({ detail: "boom" }, 500),
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )

    // A failed tool-call fetch is silent: no approval card, no error banner.
    expect(await screen.findByText("你好")).toBeTruthy()
    expect(screen.queryByText("工具调用需要确认")).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  test("uploads attachments and sends their file ids", async () => {
    const requests: string[] = []
    const createBodies: Array<Record<string, unknown>> = []
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [] },
        history: () =>
          jsonResponse({
            items: [
              run({
                id: "run-1",
                conversation_id: "conv-1",
                status: "succeeded",
                result: "已处理附件",
                attachments: [
                  {
                    filename: "notes.md",
                    content_type: "text/markdown",
                    size_bytes: 9,
                    category: "document",
                  },
                ],
              }),
            ],
            total: 1,
            offset: 0,
            limit: 200,
          }),
        createRun: (body) => {
          createBodies.push(body)
          return jsonResponse(
            run({ status: "running", question: String(body.goal), result: "" }),
            201
          )
        },
        streamResponses: [
          () =>
            sseResponse([
              {
                type: "run",
                sequence: 0,
                run: run({
                  status: "running",
                  result: "",
                  attachments: [
                    {
                      filename: "notes.md",
                      content_type: "text/markdown",
                      size_bytes: 9,
                      category: "document",
                    },
                  ],
                }),
              },
              {
                type: "complete",
                sequence: 1,
                run: run({
                  status: "succeeded",
                  result: "已处理附件",
                  attachments: [
                    {
                      filename: "notes.md",
                      content_type: "text/markdown",
                      size_bytes: 9,
                      category: "document",
                    },
                  ],
                }),
              },
            ]),
        ],
        uploads: [
          {
            id: "f1",
            filename: "notes.md",
            content_type: "text/markdown",
            size_bytes: 9,
            category: "document",
          },
        ],
      },
      requests
    )

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })

    const fileInput = document.querySelector('input[type="file"]')
    const file = new File(["# 标题"], "notes.md", { type: "text/markdown" })
    fireEvent.click(screen.getByLabelText("添加附件"))
    fireEvent.change(fileInput as HTMLInputElement, {
      target: { files: [file] },
    })
    expect(screen.getByText("notes.md")).toBeTruthy()

    sendMessage("带上附件")

    expect(await screen.findByText("已处理附件")).toBeTruthy()
    await waitFor(() => expect(screen.getAllByText("notes.md")).toHaveLength(1))
    expect(screen.getByText("notes.md").closest("li")?.className).toContain(
      "max-w-[min(22rem,78vw)]"
    )
    expect(
      requests.some(
        (request) => request.startsWith("POST") && request.includes("/uploads")
      )
    ).toBe(true)
    expect(createBodies[0]?.file_ids).toEqual(["f1"])
  })

  test("sends pasted text as a file and loads the full original on demand", async () => {
    const text =
      "  **原文**\r\n" + "你好".repeat(12000) + "\n<ruby>末尾</ruby>  "
    let upload: File | undefined
    const uploading = Promise.withResolvers<Response>()
    let reads = 0
    const bodies: Record<string, unknown>[] = []
    const routes = agentFetchHandler({
      conversations: { items: [] },
      createRun: (body) => {
        bodies.push(body)
        return jsonResponse(
          run({ status: "running", question: String(body.goal), result: "" }),
          201
        )
      },
      streamResponses: [
        () =>
          sseResponse([
            {
              type: "complete",
              sequence: 1,
              run: run({
                id: "run-1",
                status: "succeeded",
                question: "",
                result: "已读",
                attachments: [
                  {
                    filename: upload!.name,
                    content_type: "text/plain",
                    category: "document",
                    size_bytes: upload!.size,
                  },
                ],
              }),
            },
          ]),
      ],
    })
    fetchHandler = (url, init) => {
      if (url.endsWith("/uploads")) {
        if (!(init?.body instanceof FormData))
          throw new Error("Expected multipart upload")
        upload = init.body.get("files") as File
        return uploading.promise
      }
      if (
        url.endsWith("/public/agents/agent-1/runs/run-1/attachments/0/text")
      ) {
        reads++
        return reads === 1 ? jsonResponse({}, 503) : jsonResponse({ text })
      }
      return routes(url, init)
    }
    renderPage(<PublicAgentChat agentId="agent-1" />)
    const input = (await screen.findByLabelText(
      "请输入问题"
    )) as HTMLTextAreaElement
    fireEvent.paste(input, { clipboardData: { getData: () => text } })
    expect(input.value).toBe("")
    expect(input.placeholder).toBe("请输入问题")
    fireEvent.click(screen.getByText("显示更多"))
    await waitFor(() =>
      expect(document.querySelector("form pre")?.textContent).toBe(text)
    )
    expect(upload).toBeUndefined()
    fireEvent.click(screen.getByText("收起"))
    fireEvent.click(screen.getByLabelText("发送问题"))
    expect(document.querySelector("form .bui-prompt-files")).toBeNull()
    expect(screen.getByText("显示更多").closest("article")).toBeTruthy()
    expect(input.value).toBe("")
    uploading.resolve(jsonResponse([{ id: "paste-id" }]))
    await screen.findByText("已读")
    expect(
      document.querySelector("article .rounded-tr-md.bg-primary")
    ).toBeNull()
    expect(upload?.type).toBe("text/plain")
    expect(await upload?.text()).toBe(text)
    expect(bodies[0]?.file_ids).toEqual(["paste-id"])
    expect(bodies[0]?.goal).toBe("")
    expect(reads).toBe(0)
    fireEvent.click(screen.getByText("显示更多"))
    fireEvent.click(await screen.findByText("重试"))
    await waitFor(() =>
      expect(document.querySelector("article pre")?.textContent).toBe(text)
    )
    expect(document.querySelector("ruby")).toBeNull()
    fireEvent.click(screen.getByText("收起"))
    expect(document.querySelector("article pre")).toBeNull()
  })

  test("appends pasted, dropped, and separately selected public attachments", async () => {
    fetchHandler = agentFetchHandler({ conversations: { items: [] } })
    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })

    const textarea = screen.getByLabelText("请输入问题")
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

  test("removes an attachment before sending", async () => {
    const requests: string[] = []
    fetchHandler = agentFetchHandler(
      {
        conversations: { items: [] },
        history: () =>
          jsonResponse({
            items: [
              run({
                id: "run-1",
                conversation_id: "conv-1",
                status: "succeeded",
                result: "无附件",
              }),
            ],
            total: 1,
            offset: 0,
            limit: 200,
          }),
        streamResponses: [
          () =>
            sseResponse([
              {
                type: "run",
                sequence: 0,
                run: run({ status: "running", result: "" }),
              },
              {
                type: "complete",
                sequence: 1,
                run: run({ status: "succeeded", result: "无附件" }),
              },
            ]),
        ],
      },
      requests
    )

    renderPage(<PublicAgentChat agentId="agent-1" />)
    await screen.findByRole("form", { name: "开始新对话" })

    const fileInput = document.querySelector('input[type="file"]')
    fireEvent.change(fileInput as HTMLInputElement, {
      target: {
        files: [new File(["x"], "draft.txt", { type: "text/plain" })],
      },
    })
    fireEvent.click(screen.getByLabelText("移除 draft.txt"))
    expect(screen.queryByText("draft.txt")).toBeNull()

    sendMessage("发送纯文本")

    expect(await screen.findByText("无附件")).toBeTruthy()
    expect(requests.some((request) => request.includes("/uploads"))).toBe(false)
  })

  test("copies messages and reflects success or failure", async () => {
    fetchHandler = agentFetchHandler({
      conversations: { items: [conversation("conv-1", "第一个会话")] },
      history: {
        items: [run({ result: "可复制的回答" })],
        total: 1,
        offset: 0,
        limit: 200,
      },
    })

    const written: string[] = []
    let shouldReject = true
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (value: string) => {
          if (shouldReject) throw new Error("denied")
          written.push(value)
        },
      },
      configurable: true,
    })

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("可复制的回答")

    // Failure is visible and leaves the answer copy action available.
    const questionCopy = screen.getAllByRole("button", { name: "复制" })[0]
    fireEvent.click(questionCopy)
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "复制失败" })).toBeTruthy()
    )
    expect(written).toEqual([])

    // Success flips the label to 已复制.
    shouldReject = false
    const resultCopy = screen.getByRole("button", { name: "复制" })
    fireEvent.click(resultCopy)
    await waitFor(() => expect(written).toEqual(["可复制的回答"]))
    expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy()
  })

  test("opens the mobile history dialog and selects a conversation", async () => {
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL("https://nexaflow.example/chat/agent-1")
    const historyByConversation: Record<string, ExternalAgentRun[]> = {
      "conv-1": [run({ result: "来自对话的记录" })],
      "conv-2": [
        run({
          id: "run-2",
          question: "第二个问题",
          result: "第二个会话的记录",
        }),
      ],
    }
    fetchHandler = (url, init) => {
      if (url.endsWith("/profile")) return jsonResponse(PROFILE)
      if (url.includes("/conversations")) {
        return jsonResponse({
          items: [
            conversation("conv-1", "第一个会话"),
            conversation("conv-2", "第二个会话"),
          ],
        })
      }
      if (url.includes("/runs") && (init?.method ?? "GET") === "GET") {
        const conversationId = new URL(
          url,
          "http://localhost"
        ).searchParams.get("conversation_id")
        return jsonResponse({
          items: historyByConversation[conversationId ?? ""] ?? [],
          total: 0,
          offset: 0,
          limit: 200,
        })
      }
      return jsonResponse({})
    }

    renderPage(
      <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
    )
    await screen.findByText("来自对话的记录")

    fireEvent.click(screen.getByLabelText("打开历史记录"))

    // The dialog renders in a portal; the rest of the page is aria-hidden.
    expect(await screen.findByText("选择或新建对话")).toBeTruthy()
    const dialogContent = document.querySelector(
      '[data-slot="dialog-content"]'
    ) as HTMLElement
    expect(dialogContent).toBeTruthy()
    expect(dialogContent.className).toContain("overflow-hidden")
    expect(dialogContent.className).toContain("max-sm:max-w-none")
    expect(
      within(dialogContent).getByRole("button", { name: "关闭" })
    ).toBeTruthy()

    fireEvent.click(
      within(dialogContent).getByRole("button", { name: /第二个会话/ })
    )

    expect(await screen.findByText("第二个会话的记录")).toBeTruthy()
    await waitFor(() =>
      expect(document.querySelector('[data-slot="dialog-content"]')).toBeNull()
    )
    expect(
      new URLSearchParams(window.location.search).get("conversation_id")
    ).toBe("conv-2")
  })
})

test("restores delegated work and updates a single public progress row", async () => {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  const event = toolEvent("opaque", "running", {
    tool_name: "spawn_agent",
    tool_kind: "builtin",
    output: { agent_id: "opaque", role: "资料核对", status: "queued", tools: [] },
  })
  fetchHandler = agentFetchHandler({
    history: {
      items: [run({ status: "awaiting_child", progress: [event], result: "" })],
    },
    streamResponses: [
      () =>
        sseStreamResponse(
          new ReadableStream<Uint8Array>({
            start(next) {
              controller = next
            },
          })
        ),
    ],
  })
  renderPage(<PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />)
  await screen.findByText("已结束 0/1")
  const identity = () => {
    const row = screen
      .getByText("资料核对")
      .closest<HTMLElement>(".bui-tool-trigger")!
    expect(row.textContent).not.toContain("opaque")
    return {
      name: within(row).getByText(/^[A-Z][a-z]+$/).textContent,
      avatar: row.querySelector('svg[shape-rendering="crispEdges"]')!.outerHTML,
    }
  }
  const queued = identity()
  await waitFor(() => expect(controller).toBeDefined())
  const completed = {
    ...event,
    status: "succeeded",
    stage: "succeeded",
    output: {
      agent_id: "opaque",
      role: "资料核对",
      status: "succeeded",
      tools: [{ name: "web_search", label: "Web search", status: "succeeded" }],
      result: "核对完毕",
    },
  }
  controller?.enqueue(
    new TextEncoder().encode(
      sseFrame({ type: "progress", sequence: 12, event: completed })
    )
  )
  await screen.findByText("已结束 1/1")
  expect(identity()).toEqual(queued)
  fireEvent.click(screen.getByText("资料核对"))
  expect(screen.getByText("搜索网页")).toBeTruthy()
  expect(screen.getByText("核对完毕")).toBeTruthy()
  const progress = (sequence: number, next: typeof event | typeof completed) =>
    controller?.enqueue(
      new TextEncoder().encode(
        sseFrame({ type: "progress", sequence, event: next })
      )
    )
  progress(13, event)
  await screen.findByText("已结束 0/1")
  expect(screen.queryByText("核对完毕")).toBeNull()
  expect(identity()).toEqual(queued)
  progress(14, {
    ...completed,
    output: { ...completed.output, result: "已补充核对" },
  })
  await screen.findByText("已结束 1/1")
  expect(identity()).toEqual(queued)
  expect(screen.getByText("已补充核对")).toBeTruthy()
  controller?.close()
})

for (const kind of ["agent", "workflow"] as const) {
  test(`${kind} waiting preserves the visible answer and permits cancellation`, async () => {
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    let cancellations = 0
    const current =
      kind === "agent"
        ? run({ status: "running", result: "已有回答" })
        : {
            ...run({ status: "running" }),
            inputs: { question: "你好" },
            outputs: { result: "已有回答" },
            progress: [],
            pending_form: null,
          }
    const stream = () =>
      sseStreamResponse(
        new ReadableStream<Uint8Array>({
          start(next) {
            controller = next
          },
        })
      )
    const cancelRun = () => {
      cancellations += 1
      return jsonResponse({ ...current, status: "cancelled", waiting: null })
    }
    fetchHandler =
      kind === "agent"
        ? agentFetchHandler({
            history: { items: [current as ExternalAgentRun] },
            streamResponses: [stream],
            cancelRun,
          })
        : (url) => {
            if (url.endsWith("/profile")) return jsonResponse(workflowProfile())
            if (url.includes("/conversations"))
              return jsonResponse({ items: [] })
            if (url.includes("/cancel")) return cancelRun()
            if (url.includes("/stream")) return stream()
            if (url.includes("/runs"))
              return jsonResponse({ items: [current], total: 1 })
            return jsonResponse({})
          }
    renderPage(
      kind === "agent" ? (
        <PublicAgentChat agentId="agent-1" initialConversationId="conv-1" />
      ) : (
        <PublicWorkflowChat workflowId="wf-1" initialConversationId="conv-1" />
      )
    )
    const answer = await screen.findByText("已有回答")
    await waitFor(() => expect(controller).toBeDefined())
    controller?.enqueue(
      new TextEncoder().encode(
        sseFrame({
          type: "waiting",
          sequence: 12,
          status: "queued",
          waiting: { reason: "model_capacity" },
        })
      )
    )
    await screen.findByText("等待模型调用名额")
    expect(screen.getByText("已有回答")).toBe(answer)
    fireEvent.click(screen.getByLabelText("停止生成"))
    await waitFor(() => expect(cancellations).toBe(1))
    await waitFor(() =>
      expect(screen.queryByText("等待模型调用名额")).toBeNull()
    )
    controller?.close()
  })
}
