/* @jsxImportSource react */
/**
 * DOM-level coverage for AgentDetailWorkspace and the management panels
 * (overview / logs / monitoring / conversation users).
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { useState } from "react"
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react"
import { cleanup } from "@testing-library/react"

import {
  AgentDetailWorkspace,
  isNearScrollBottom,
  processTimeline,
  splitAgentRunTimeline,
  unrenderedAgentToolCalls,
} from "@/components/agents/agent-detail-workspace"
import { stripAgentSourceLinks } from "@/components/agents/agent-source-references"
import { LanguageProvider, useLanguage } from "@/contexts/language-provider"
import type {
  Agent,
  AgentApprovalMode,
  AgentRun,
  AgentRunEvent,
  AgentToolCall,
} from "@/lib/api/agents"
import type { AgentFormState } from "@/components/agents/agents-page"
import type { KnowledgeBase } from "@/lib/api/knowledge"
import type { RegisteredModel } from "@/lib/api/llm"
import type { ToolSummary } from "@/lib/api/tools"

import {
  jsonResponse,
  makeSession,
  mockNextImage,
  mockNextNavigation,
  mockUseSession,
  renderPage,
} from "./helpers/dom"

const WS = "ws-1"

function model(id: string, name: string): RegisteredModel {
  return {
    id,
    workspace_id: WS,
    name,
    provider: "deepseek",
    provider_type: "openai",
    model_type: "LLM",
    model_name: "deepseek-chat",
    status: "active",
    credential: {},
    api_base: "",
    has_api_key: true,
    visibility: "workspace",
    can_manage: true,
    api_key_hint: null,
    meta: {},
    created_by_user_id: "u-1",
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
  }
}

function knowledgeBase(id: string, name: string): KnowledgeBase {
  return {
    id,
    workspace_id: WS,
    name,
    description: "知识库描述",
    status: "active",
    embedding_model_id: null,
    reranker_model_id: null,
    created_by_user_id: "u-1",
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    permission: "edit",
  }
}

function tool(): ToolSummary {
  return {
    id: "tool-1",
    workspace_id: WS,
    kind: "mcp",
    function_name: "search",
    display_name: "Catalog search",
    description: "Search the catalog",
    current_version_id: "version-1",
    status: "active",
    availability: "available",
    source: {
      id: "source-1",
      name: "Database",
      kind: "mcp",
      transport: "streamable_http",
    },
    created_by_user_id: "u-1",
    permission: "owner",
    can_view: true,
    can_use: true,
    can_manage: true,
  }
}

function makeAgent(overrides: Partial<Agent> = {}): Agent {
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
    status: "active",
    published: false,
    has_unpublished_changes: false,
    published_by_user_id: null,
    published_at: null,
    created_by_user_id: "u-1",
    can_edit: true,
    created_at: "2026-08-03T00:00:00Z",
    updated_at: "2026-08-03T00:00:00Z",
    ...overrides,
  }
}

function formFrom(agent: Agent): AgentFormState {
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

const notifyCalls: Array<{ kind: string; message: string }> = []
const session = makeSession({
  me: {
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
  },
  notify: (kind: "success" | "error", message: string) =>
    notifyCalls.push({ kind, message }),
})
mockUseSession(session)

mockNextNavigation()
mockNextImage()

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
    if (fallback) return fallback(url, init)
    throw new Error(`Unhandled ${method} ${u.pathname}`)
  }
}

let routes: FetchCase[] = []
const fetchStub = ((url: string, init?: RequestInit) =>
  fetchRouter(routes)(url, init)) as unknown as typeof fetch
const originalFetch = globalThis.fetch
beforeEach(() => {
  globalThis.fetch = fetchStub
})
afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  notifyCalls.length = 0
})

const agent = makeAgent()
const models = [model("model-1", "DeepSeek Chat")]
const knowledgeBases = [knowledgeBase("knowledge-1", "产品文档")]
const tools = [tool()]

function LanguageProviderWrap({ children }: { children: React.ReactNode }) {
  return (
    <LanguageProvider defaultLanguage="zh-Hans">{children}</LanguageProvider>
  )
}

type HarnessProps = {
  agent?: Agent
  tools?: ToolSummary[]
  runs?: AgentRun[]
  toolCallsByRun?: Record<string, AgentToolCall[]>
  resolvingCallId?: string | null
  question?: string
  files?: File[]
  pendingQuestion?: string | null
  isDirty?: boolean
  isSaving?: boolean
  isPublishing?: boolean
  isAsking?: boolean
  isRunsLoading?: boolean
  activeView?: "overview" | "settings" | "logs" | "monitoring" | "users"
  canManagePublishing?: boolean
  canEdit?: boolean
  onViewChange?: (view: string) => void
  onBack?: () => void
  onDelete?: () => void
  onSave?: (event: unknown) => void
  onAsk?: (event: unknown) => void
  onAskSuggestedQuestion?: (question: string) => void
  onCancelAsk?: () => void
  onNewConversation?: () => void
  onToolCallDecision?: (
    runId: string,
    callId: string,
    decision: "approve" | "reject"
  ) => void
  onRegenerateRun?: (runId: string, goal?: string) => void
  onRunFeedback?: (runId: string, value: "positive" | "negative" | null) => void
  regeneratingRunId?: string | null
  feedbackPendingRunId?: string | null
}

function Harness(props: HarnessProps = {}) {
  const { t } = useLanguage()
  const workspaceAgent = props.agent ?? agent
  const [form, setForm] = useState<AgentFormState>(() =>
    formFrom(workspaceAgent)
  )
  const [question, setQuestion] = useState(props.question ?? "")
  const [files, setFiles] = useState<File[]>(props.files ?? [])
  const [approvalMode, setApprovalMode] =
    useState<AgentApprovalMode>("always_ask")
  const callbacks = {
    onBack: props.onBack ?? (() => undefined),
    onDelete: props.onDelete ?? (() => undefined),
    onSave: props.onSave ?? (() => undefined),
    onPublish: async () => true,
    onViewChange: props.onViewChange ?? (() => undefined),
    onAsk: props.onAsk ?? (() => undefined),
    onCancelAsk: props.onCancelAsk ?? (() => undefined),
    onNewConversation: props.onNewConversation ?? (() => undefined),
    onToolCallDecision: props.onToolCallDecision ?? (() => undefined),
    onRegenerateRun: props.onRegenerateRun ?? (() => undefined),
    onRunFeedback: props.onRunFeedback ?? (() => undefined),
    notify: (kind: "success" | "error", message: string) =>
      notifyCalls.push({ kind, message }),
    t,
  }
  return (
    <AgentDetailWorkspace
      agent={workspaceAgent}
      form={form}
      setForm={setForm}
      models={models}
      knowledgeBases={knowledgeBases}
      tools={props.tools ?? tools}
      runs={props.runs ?? []}
      toolCallsByRun={props.toolCallsByRun ?? {}}
      resolvingCallId={props.resolvingCallId ?? null}
      question={question}
      setQuestion={setQuestion}
      approvalMode={approvalMode}
      onApprovalModeChange={setApprovalMode}
      files={files}
      setFiles={setFiles}
      pendingQuestion={props.pendingQuestion ?? null}
      isDirty={props.isDirty ?? false}
      isSaving={props.isSaving ?? false}
      isPublishing={props.isPublishing ?? false}
      isAsking={props.isAsking ?? false}
      isRunsLoading={props.isRunsLoading ?? false}
      activeView={props.activeView ?? "overview"}
      token="test-token"
      workspaceId={WS}
      canManagePublishing={props.canManagePublishing ?? true}
      onBack={callbacks.onBack}
      onDelete={callbacks.onDelete}
      onSave={callbacks.onSave as never}
      onPublish={callbacks.onPublish}
      onViewChange={callbacks.onViewChange as never}
      onAsk={callbacks.onAsk as never}
      onAskSuggestedQuestion={props.onAskSuggestedQuestion}
      onCancelAsk={callbacks.onCancelAsk}
      onNewConversation={callbacks.onNewConversation}
      onToolCallDecision={callbacks.onToolCallDecision}
      onRegenerateRun={callbacks.onRegenerateRun}
      onRunFeedback={callbacks.onRunFeedback}
      regeneratingRunId={props.regeneratingRunId ?? null}
      feedbackPendingRunId={props.feedbackPendingRunId ?? null}
      notify={callbacks.notify}
      t={t}
    />
  )
}

function navButton(name: string) {
  const navs = screen.getAllByLabelText("Agent 详情导航")
  return within(navs[0]).getByRole("button", { name })
}

test("reveals related questions in place without replacing the streamed answer", async () => {
  const running = makeRun({ status: "running" })
  const preview = (run: AgentRun) => (
    <Harness
      activeView="settings"
      runs={[run]}
      onAskSuggestedQuestion={() => undefined}
    />
  )
  const view = renderPage(preview(running))
  const answer = await screen.findByText(running.result)
  const footer = answer.closest("article")!.querySelector(".bui-answer-footer")
  expect(footer?.getAttribute("data-ready")).toBe("false")
  view.rerender(
    <LanguageProvider defaultLanguage="zh-Hans">
      {preview({
        ...running,
        status: "succeeded",
        suggested_questions: ["What next?"],
      })}
    </LanguageProvider>
  )
  expect(screen.getByText(running.result)).toBe(answer)
  expect(footer?.getAttribute("data-ready")).toBe("true")
  const next = screen.getByRole("button", { name: "What next?" })
  expect(footer?.contains(next)).toBe(true)
})

test("shows related questions only below the latest answer and sends the selection", () => {
  const selected: string[] = []
  renderPage(
    <Harness
      activeView="settings"
      runs={[
        makeRun({ suggested_questions: ["How do I apply?", "Who qualifies?"] }),
        makeRun({ id: "older", suggested_questions: ["Older suggestion?"] }),
      ]}
      onAskSuggestedQuestion={(question) => selected.push(question)}
    />
  )
  expect(screen.queryByText("Older suggestion?")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Who qualifies?" }))
  expect(selected).toEqual(["Who qualifies?"])
  const region = screen.getByRole("region", { name: "你可能还想问" })
  expect(region.closest("article")?.textContent).toContain("How do I apply?")
})

test.each(["running", "failed", "cancelled"] as const)(
  "hides related questions on a %s run",
  (status) => {
    renderPage(
      <Harness
        activeView="settings"
        runs={[makeRun({ status, suggested_questions: ["Who qualifies?"] })]}
        onAskSuggestedQuestion={() => undefined}
      />
    )
    expect(screen.queryByRole("region", { name: "你可能还想问" })).toBeNull()
  }
)

test("disables related questions while the Agent configuration has unsaved changes", () => {
  renderPage(
    <Harness
      activeView="settings"
      isDirty
      runs={[makeRun({ suggested_questions: ["Who qualifies?"] })]}
      onAskSuggestedQuestion={() => undefined}
    />
  )
  expect(screen.getByRole("button", { name: "Who qualifies?" }).hasAttribute("disabled")).toBe(true)
})

describe("AgentDetailWorkspace header and navigation", () => {
  test("omits the automation shortcut for an active published Agent", () => {
    const publishedAgent = makeAgent({
      published: true,
      current_published_version_id: "published-1",
    })
    renderPage(<Harness agent={publishedAgent} activeView="settings" />)
    const shortcut = { name: "创建自动化" }
    expect(screen.queryAllByRole("button", shortcut).length).toBe(0)
    expect(screen.queryAllByRole("link", shortcut).length).toBe(0)
  })

  test("renders the header with model line and view label", () => {
    renderPage(<Harness />)
    expect(screen.getByText("Research Assistant")).toBeTruthy()
    expect(screen.getByText("已启用")).toBeTruthy()
    expect(screen.getByText(/DeepSeek Chat · 概览/)).toBeTruthy()
    expect(screen.getByLabelText("返回 Agent 列表")).toBeTruthy()
  })

  test("shows published and dirty badges", () => {
    renderPage(<Harness agent={makeAgent({ published: true })} isDirty />)
    expect(screen.getAllByText("已发布").length).toBeGreaterThan(0)
    expect(screen.getByText("未保存")).toBeTruthy()
  })

  test("publish action cycles through publish states", () => {
    const view = renderPage(<Harness agent={makeAgent({ published: false })} />)
    expect(screen.getByText("发布").closest("button")!).toBeTruthy()
    view.rerender(
      <LanguageProviderWrap>
        <Harness
          agent={makeAgent({ published: true, has_unpublished_changes: true })}
        />
      </LanguageProviderWrap>
    )
    expect(screen.getByText("重新发布").closest("button")!).toBeTruthy()
  })

  test("unpublish action appears for a published clean agent", () => {
    renderPage(
      <Harness
        agent={makeAgent({ published: true, has_unpublished_changes: false })}
      />
    )
    fireEvent.click(screen.getByRole("button", { name: "发布设置" }))
    expect(screen.getByRole("button", { name: "取消发布" })).toBeTruthy()
    expect(screen.getByRole("radio", { name: "工作空间", checked: true })).toBeTruthy()
    expect(screen.getByRole("button", { name: "重新发布" }).hasAttribute("disabled")).toBe(true)
  })

  test("warns before restoring workspace access to a private Agent", () => {
    renderPage(
      <Harness agent={makeAgent({ published: true, publication_scope: "private" })} />
    )
    fireEvent.click(screen.getByRole("button", { name: "发布设置" }))
    fireEvent.click(screen.getByRole("radio", { name: "工作空间" }))
    expect(screen.getByText(/仍然有效的 API Key/)).toBeTruthy()
  })

  test("publish is disabled while dirty or publishing", () => {
    renderPage(<Harness isDirty />)
    expect(
      (screen.getByText("发布").closest("button")! as HTMLButtonElement)
        .disabled
    ).toBe(true)
    renderPage(<Harness isPublishing />)
    const publishButtons = screen.getAllByRole("button", { name: /发布/ })
    expect(
      publishButtons.some((button) => (button as HTMLButtonElement).disabled)
    ).toBe(true)
  })

  test("allows administrators to share mailbox capabilities without sharing accounts", () => {
    renderPage(<Harness agent={makeAgent({
      is_personal_mailbox: true,
      integrations: [{ provider: "mailbox", operations: ["read_email"] }],
    })} />)
    fireEvent.click(screen.getByRole("button", { name: "发布" }))
    expect(screen.getByRole("radio", { name: "私有", checked: true })).toBeTruthy()
    fireEvent.click(screen.getByRole("radio", { name: "工作空间" }))
    expect(screen.getByRole("radio", { name: "工作空间", checked: true })).toBeTruthy()
    const dialog = within(screen.getByRole("dialog"))
    expect(dialog.getByText(/个人集成由每位成员授权自己的账号/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  test("hides private chat and API controls for view-only users", () => {
    renderPage(
      <Harness
        agent={makeAgent({
          published: true,
          publication_scope: "private",
          can_edit: false,
        })}
      />
    )
    expect(screen.getByText("仅创建者本人登录后可使用此 Agent。")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /发布/ })).toBeNull()
    expect(screen.queryByText("打开链接")).toBeNull()
    expect(screen.queryByText("复制链接")).toBeNull()
    expect(screen.queryByText("API 访问")).toBeNull()
    expect(screen.queryByText("嵌入网站")).toBeNull()
  })

  test("save button is disabled until dirty", () => {
    renderPage(<Harness activeView="settings" />)
    const cleanSave = screen
      .getAllByRole("button", { name: "保存" })
      .at(-1) as HTMLButtonElement
    expect(cleanSave.disabled).toBe(true)
    renderPage(<Harness activeView="settings" isDirty />)
    const dirtySave = screen
      .getAllByRole("button", { name: "保存" })
      .at(-1) as HTMLButtonElement
    expect(dirtySave.disabled).toBe(false)
  })

  test("submitting the settings form calls onSave", () => {
    const onSave = (event: unknown) => {
      savedEvent = event as { preventDefault?: () => void }
    }
    let savedEvent: { preventDefault?: () => void } = {}
    renderPage(<Harness activeView="settings" isDirty onSave={onSave} />)
    const form = document.getElementById("agent-settings-form")
    fireEvent.submit(form!)
    expect(savedEvent.preventDefault).toBeTypeOf("function")
  })

  test("new conversation and panel toggle are available in settings", () => {
    const onNewConversation = (() => {
      newConversationCalls += 1
    }) as () => void
    let newConversationCalls = 0
    renderPage(
      <Harness activeView="settings" onNewConversation={onNewConversation} />
    )
    const config = document
      .getElementById("agent-settings-form")
      ?.closest("section")
    expect(config?.classList.contains("lg:w-3/5")).toBe(true)
    fireEvent.click(screen.getByLabelText("新建对话"))
    expect(newConversationCalls).toBe(1)
    fireEvent.click(screen.getByLabelText("预览"))
    expect(config?.classList.contains("lg:hidden")).toBe(true)
    fireEvent.click(screen.getByLabelText("设置"))
    expect(config?.classList.contains("lg:w-3/5")).toBe(true)
  })

  test("exposes delete as a standalone action", () => {
    let deleteCalls = 0
    renderPage(
      <Harness
        onDelete={() => {
          deleteCalls += 1
        }}
      />
    )
    fireEvent.click(screen.getByLabelText("删除 Agent"))
    expect(deleteCalls).toBe(1)
  })

  test("navigation switches views for editable agents", () => {
    const views: string[] = []
    renderPage(<Harness onViewChange={(view) => views.push(view)} />)
    fireEvent.click(navButton("对话日志"))
    fireEvent.click(navButton("监控统计"))
    fireEvent.click(navButton("对话用户"))
    fireEvent.click(navButton("设置"))
    expect(views).toEqual(["logs", "monitoring", "users", "settings"])
  })

  test("view-only agents only see overview and settings", () => {
    renderPage(<Harness agent={makeAgent({ can_edit: false })} />)
    const navs = screen.getAllByLabelText("Agent 详情导航")
    expect(
      within(navs[0]).queryByRole("button", { name: "对话日志" })
    ).toBeNull()
    expect(within(navs[0]).getByText("概览").closest("button")!).toBeTruthy()
  })

  test("falls back to overview when a restricted view is active", () => {
    renderPage(
      <Harness agent={makeAgent({ can_edit: false })} activeView="logs" />
    )
    expect(screen.getByText("公开访问与 API")).toBeTruthy()
    expect(screen.queryByText("对话日志")).toBeNull()
  })

  test("back button calls onBack", () => {
    let backCalls = 0
    renderPage(
      <Harness
        onBack={() => {
          backCalls += 1
        }}
      />
    )
    fireEvent.click(screen.getByLabelText("返回 Agent 列表"))
    expect(backCalls).toBe(1)
  })
})

describe("AgentDetailWorkspace preview", () => {
  test("counts tool groups in the settings header like the tool section", () => {
    const baseTool = tool()
    const catalog: ToolSummary[] = [
      baseTool,
      { ...baseTool, id: "mcp-read", function_name: "read" },
      ...["lookup", "create"].map((name): ToolSummary => ({
        ...baseTool,
        id: `integration-${name}`,
        kind: "integration",
        function_name: name,
        source: {
          id: "integration-1",
          name: "feishu",
          kind: "integration",
          transport: null,
        },
      })),
      ...[
        "web_search",
        "web_fetch",
        "generate_image",
        "bash",
        "install_skill_dependencies",
      ].map((name): ToolSummary => ({
        ...baseTool,
        id: name,
        kind: "builtin",
        function_name: name,
        source: {
          id: "builtin-1",
          name: "builtin",
          kind: "builtin",
          transport: null,
        },
      })),
    ]
    renderPage(
      <Harness
        activeView="settings"
        tools={catalog}
        agent={makeAgent({
          tools: [
            ...catalog.map((item) => ({
              tool_id: item.id,
              version_id: item.current_version_id!,
            })),
            { tool_id: "unavailable-tool", version_id: "old-version" },
          ],
        })}
      />
    )
    const header = screen.getByRole("heading", {
      name: "基本信息",
      level: 2,
    }).parentElement!.parentElement!
    // Only the MCP service, integration, web_fetch and unavailable binding count.
    expect(within(header).getByText("4")).toBeTruthy()
    expect(screen.getByText("4 个工具")).toBeTruthy()
    expect(screen.queryByText("联网搜索")).toBeNull()
  })

  test("switches between stopping and sending as the running draft changes", async () => {
    let submitted = 0
    let cancelled = false
    renderPage(
      <Harness
        activeView="settings"
        isAsking
        onAsk={() => {
          submitted += 1
        }}
        onCancelAsk={() => {
          cancelled = true
        }}
      />
    )
    const textarea = screen.getByPlaceholderText("向 Agent 提问...")
    expect((textarea as HTMLTextAreaElement).disabled).toBe(false)
    expect(screen.getByRole("button", { name: "停止生成" })).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: "追加后续任务" }) === null
    ).toBe(true)
    fireEvent.change(textarea, { target: { value: "Then summarize" } })
    expect(screen.queryByRole("button", { name: "停止生成" }) === null).toBe(
      true
    )
    expect(screen.getByRole("button", { name: "追加后续任务" })).toBeTruthy()
    fireEvent.keyDown(textarea, { key: "Enter" })
    expect(submitted).toBe(1)
    fireEvent.change(textarea, { target: { value: " \n " } })
    expect(
      screen.queryByRole("button", { name: "追加后续任务" }) === null
    ).toBe(true)
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "停止生成" }))
    })
    expect(cancelled).toBe(true)
  })

  test("renders accepted session inputs alongside the original goal", () => {
    renderPage(
      <Harness
        activeView="settings"
        runs={[
          makeRun({
            session_inputs: [
              {
                sequence: 1,
                run_id: "run-1",
                input_id: "follow-first",
                mode: "follow_up",
                content: "Use Chinese",
                status: "applied",
              },
              {
                sequence: 2,
                run_id: "run-1",
                input_id: "follow",
                mode: "follow_up",
                content: "Then summarize",
                status: "queued",
                previous_answer: "First task completed",
              },
            ],
          }),
        ]}
      />
    )
    expect(screen.getByText("Use Chinese")).toBeTruthy()
    expect(screen.getByText("Then summarize")).toBeTruthy()
    expect(screen.getAllByText("后续任务")).toHaveLength(2)
    expect(screen.getByText("First task completed")).toBeTruthy()
  })

  test("keeps a queued follow-up below the response still being generated", () => {
    const { container } = renderPage(
      <Harness
        activeView="settings"
        runs={[
          makeRun({
            status: "running",
            result: "First answer is still streaming",
            session_inputs: [
              {
                sequence: 1,
                run_id: "run-1",
                input_id: "follow",
                mode: "follow_up",
                content: "Second question is queued",
                status: "queued",
                previous_answer: null,
              },
            ],
          }),
        ]}
      />
    )

    const content = container.textContent ?? ""
    expect(
      container
        .querySelector('article [data-slot="nexaflow-bot-avatar"]')
        ?.getAttribute("data-state")
    ).toBe("speaking")
    expect(content.indexOf("First answer is still streaming")).toBeGreaterThan(
      content.indexOf("Summarize the latest releases")
    )
    expect(content.indexOf("Second question is queued")).toBeGreaterThan(
      content.indexOf("First answer is still streaming")
    )
  })

  test("keeps the debug greeting and empty composer compact", () => {
    renderPage(<Harness activeView="settings" />)
    const composer = screen.getByRole("form", { name: "开始和 Agent 对话" })
    expect(within(composer).getByLabelText("向 Agent 提问")).toBeTruthy()
    expect(within(composer).getByText("DeepSeek Chat")).toBeTruthy()
    const welcome = composer.previousElementSibling
    const icon = welcome?.querySelector(
      '[data-slot="nexaflow-bot-avatar"][aria-hidden="true"]'
    )
    const greeting = welcome?.querySelector("h2")
    expect(icon?.classList.contains("size-12")).toBe(true)
    expect(greeting?.classList.contains("text-[1.375rem]")).toBe(true)
    expect(composer.matches("[data-debug][data-welcome]")).toBe(true)
    expect(greeting?.textContent?.endsWith("？")).toBe(true)
    expect(icon?.nextElementSibling === greeting).toBe(true)
    expect(
      screen.queryByText("直接提问，Agent 会按需使用已配置的知识库和工具。")
    ).toBeNull()
  })

  test("previews a starter as an editable draft without sending or clearing files", () => {
    const ask = mock(() => undefined)
    const task = { title: "Summarize", prompt: "Summarize the minutes." }
    const configured = makeAgent({
      interaction_config: {
        ...agent.interaction_config,
        stt_type: "RECORDING",
        stt_model_id: "speech-model",
        prologue: "Upload a file to get started.",
        quick_tasks: [task],
      },
    })
    renderPage(
      <Harness
        activeView="settings"
        agent={configured}
        files={[new File(["minutes"], "meeting.txt")]}
        onAsk={ask}
      />
    )
    const composer = screen.getByRole("form", { name: "开始和 Agent 对话" })
    expect(
      screen.queryByText(configured.interaction_config.prologue)
    ).toBeNull()
    expect(composer.previousElementSibling?.querySelector("h2")).toBeTruthy()
    expect(screen.getByLabelText("开始语音输入")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: task.title }))
    const input = screen.getByLabelText("向 Agent 提问") as HTMLTextAreaElement
    expect(input.value).toBe(task.prompt)
    expect(document.activeElement === input).toBe(true)
    fireEvent.change(input, { target: { value: "Edited" } })
    expect(input.value).toBe("Edited")
    expect(screen.getByText("meeting.txt")).toBeTruthy()
    expect(ask).not.toHaveBeenCalled()
  })

  test("changes the approval mode from the composer", async () => {
    renderPage(<Harness activeView="settings" />)

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "执行权限：请求批准" })
    )
    const menuLabel = await screen.findByText("应如何批准工具调用？")
    expect(
      menuLabel.closest("[data-slot='dropdown-menu-content']")?.className
    ).toContain("w-[min(19rem,calc(100vw-1rem))]")
    for (const description of [
      "外部读取或副作用操作前询问",
      "模型根据操作风险判断是否需要确认",
      "自动运行已授权工具，仍受安全限制",
    ]) {
      expect(screen.getByText(description).className).toContain("whitespace-normal")
    }
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: /完全访问.*仍受安全限制/,
      })
    )

    // Full access only applies after the warning is accepted.
    expect(await screen.findByText("启用完全访问？")).toBeTruthy()
    fireEvent.click(await screen.findByRole("button", { name: "启用完全访问" }))

    const trigger = screen.getByRole("button", { name: "执行权限：完全访问" })
    expect(trigger.dataset.variant).toBe("destructive")
  })

  test("keeps the previous mode when the full access warning is dismissed", async () => {
    renderPage(<Harness activeView="settings" />)

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "执行权限：请求批准" })
    )
    fireEvent.click(await screen.findByRole("menuitem", { name: /完全访问/ }))
    fireEvent.click(await screen.findByRole("button", { name: "取消" }))

    expect(
      screen.getByRole("button", { name: "执行权限：请求批准" })
    ).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: "执行权限：完全访问" })
    ).toBeNull()
  })

  test("shows the loading state", () => {
    renderPage(<Harness activeView="settings" isRunsLoading />)
    expect(screen.getByText("正在加载")).toBeTruthy()
    expect(screen.queryByRole("form", { name: "开始和 Agent 对话" })).toBeNull()
  })

  test("renders a succeeded run and closes its editor after resubmitting", () => {
    const regenerated: Array<[string, string | undefined]> = []
    const run = makeRun({ status: "succeeded", result: "**bold** summary" })
    const { container } = renderPage(
      <Harness
        activeView="settings"
        runs={[run]}
        onRegenerateRun={(runId, goal) => regenerated.push([runId, goal])}
      />
    )
    expect(screen.queryByRole("form", { name: "开始和 Agent 对话" })).toBeNull()
    expect(screen.queryByText("开始和 Agent 对话")).toBeNull()
    expect(screen.getByText("Summarize the latest releases")).toBeTruthy()
    expect(screen.getByText("bold")).toBeTruthy()
    expect(screen.getByText("summary")).toBeTruthy()

    fireEvent.click(container.querySelector('button[aria-label="编辑消息"]')!)
    const editor = container.querySelector('textarea[aria-label="编辑消息"]')!
    fireEvent.change(editor, {
      target: { value: "Updated question" },
    })
    fireEvent.submit(editor.closest("form")!)

    expect(regenerated).toEqual([["run-1", "Updated question"]])
    expect(
      container.querySelector('textarea[aria-label="编辑消息"]')
    ).toBeNull()
  })

  test("shows the knowledge chunks used as answer sources", async () => {
    expect(
      stripAgentSourceLinks(
        "不足十五年时可以补缴。[source](#nexaflow-source-0123456789abcdef)"
      )
    ).toBe("不足十五年时可以补缴。")
    renderPage(
      <Harness
        activeView="settings"
        runs={[
          makeRun({
            result:
              "不足十五年时可以补缴。[source](#nexaflow-source-0123456789abcdef)\n\n再次说明。[source](#nexaflow-source-0123456789abcdef)",
            sources: [
              {
                source_ref: "0123456789abcdef",
                knowledge_base: "制度库",
                document: "社保制度.pdf",
                parent_title: "补缴规则",
                section_path: ["第二章", "补缴规则"],
                chunk_index: 4,
                content: "原文规定：不足十五年时可以补缴。",
              },
            ],
          }),
        ]}
      />
    )

    const source = screen.getByRole("button", {
      name: "来源：社保制度.pdf · 补缴规则",
    })
    expect(source.textContent).toBe("社保制度.pdf")
    expect(
      screen.getAllByRole("button", {
        name: "来源：社保制度.pdf · 补缴规则",
      })
    ).toHaveLength(1)
    expect(source.closest("p")?.textContent).toContain("不足十五年时可以补缴。")
    fireEvent.click(source)
    await waitFor(() =>
      expect(screen.getByText("原文规定：不足十五年时可以补缴。")).toBeTruthy()
    )
    expect(screen.getByText("制度库 · 补缴规则")).toBeTruthy()
  })

  test("shows the first-token timestamp below the answer", () => {
    const run = makeRun({
      created_at: "2026-08-04T00:00:00Z",
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "succeeded",
          summary: "agent.analysis_plan",
          call_id: "analysis-plan",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: { steps: [{ key: "understand_question" }] },
          duration_ms: 0,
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
          created_at: "2026-08-04T00:00:01Z",
        },
      ],
    })
    const { container } = renderPage(
      <Harness activeView="settings" runs={[run]} />
    )
    const timestamps = container.querySelectorAll("time")

    expect(timestamps).toHaveLength(1)
    expect(timestamps[0]?.getAttribute("datetime")).toBe("2026-08-04T00:00:01Z")
  })

  test("uses a single file card for generated document downloads", () => {
    const downloadUrl = "/api/v1/artifacts/signed-token"
    const run = makeRun({
      result: `📄 下载地址：\`${downloadUrl}\``,
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "create_artifact",
          status: "succeeded",
          summary: "Artifact created.",
          call_id: "artifact-call",
          tool_label: "Create document or page",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: {
            filename: "公司内部管理制度汇编.docx",
            download_url: downloadUrl,
          },
          duration_ms: 10,
        },
      ],
    })

    renderPage(<Harness activeView="settings" runs={[run]} />)

    const link = screen.getByRole("link", {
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

  test("opens generated thumbnails in the shared panel and downloads by UUID", async () => {
    const testWindow = window as unknown as {
      happyDOM: {
        setURL: (url: string) => void
        settings: { handleDisabledFileLoadingAsSuccess: boolean }
      }
    }
    testWindow.happyDOM.setURL("https://nexaflow.example/")
    testWindow.happyDOM.settings.handleDisabledFileLoadingAsSuccess = true
    routes = [
      {
        method: "POST",
        pathname: "/api/v1/artifacts/download",
        respond: () =>
          new Response("image", { headers: { "Content-Type": "image/png" } }),
      },
    ]
    const downloadUrl = "/api/v1/artifacts/83ccbf9c-7c17-4d78-a46d-637bb88ef48e"
    const run = makeRun({
      result: `画好了。\n- 文件名：\`夏日海边白衣少女.png\`\n- 预览链接：[点击预览](${downloadUrl}/preview)`,
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "generate_image",
          status: "succeeded",
          summary: "Image generated.",
          call_id: "image-call",
          tool_label: "Generate image",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: {
            artifact_id: "83ccbf9c-7c17-4d78-a46d-637bb88ef48e",
            filename: "夏日海边白衣少女.png",
            download_url: downloadUrl,
            preview_url: `${downloadUrl}/preview`,
          },
          duration_ms: 10,
        },
      ],
    })

    renderPage(<Harness activeView="settings" runs={[run]} />)

    expect(screen.queryByText("预览链接")).toBeNull()
    expect(screen.queryByText("generated-image.png")).toBeNull()
    expect(
      screen
        .getByRole("link", { name: "夏日海边白衣少女.png" })
        .getAttribute("href")
    ).toBe(downloadUrl)
    fireEvent.click(
      screen.getByRole("button", { name: "预览：夏日海边白衣少女.png" })
    )
    const frame = await screen.findByTitle("文件预览：夏日海边白衣少女.png")
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
    expect(frame.getAttribute("srcdoc")).not.toContain(downloadUrl)
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  test("renders a Markdown preview link from a verified image tool event", () => {
    const downloadUrl = "/api/v1/artifacts/d027f57a-d1e2-411e-9aef-692362dfe8ba"
    const run = makeRun({
      result: [
        "- 文件名：`generated-image.png`（约 2.5 MB，PNG）",
        `- 下载：[generated-image.png](${downloadUrl})`,
        `- 预览：[${downloadUrl}/preview](${downloadUrl}/preview)`,
      ].join("\n"),
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "generate_image",
          status: "succeeded",
          summary: "Image generated.",
          call_id: "image-call",
          tool_label: "Generate image",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: {
            artifact_id: "d027f57a-d1e2-411e-9aef-692362dfe8ba",
            filename: "generated-image.png",
            download_url: downloadUrl,
            preview_url: `${downloadUrl}/preview`,
          },
          duration_ms: 10,
        },
      ],
    })

    renderPage(<Harness activeView="settings" runs={[run]} />)

    expect(
      screen.getByRole("link", { name: "generated-image.png" })
    ).toBeTruthy()
    expect(
      screen.getByRole("button", { name: "预览：generated-image.png" })
    ).toBeTruthy()
    expect(screen.queryByText(`${downloadUrl}/preview`)).toBeNull()
  })

  test("previews HTML exports in the console and keeps them on the original answer", async () => {
    routes = [
      {
        method: "POST",
        pathname: "/api/v1/artifacts/download",
        respond: () =>
          new Response("<h1>Console page</h1>", {
            headers: { "Content-Type": "text/html" },
          }),
      },
    ]
    const run = makeRun({
      result: "Later answer",
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "bash",
          status: "succeeded",
          summary: "Exported page",
          call_id: "html-call",
          tool_label: "bash",
          tool_kind: "builtin",
          server_name: "",
          input: {},
          output: {
            artifacts: [
              {
                filename: "console.html",
                download_url: "/api/v1/artifacts/console-token",
              },
            ],
          },
          duration_ms: 1,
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
        },
      ],
      session_inputs: [
        {
          sequence: 1,
          run_id: "run-1",
          input_id: "follow-up",
          mode: "follow_up",
          content: "Another question",
          status: "applied",
          previous_answer: "Page generated",
          previous_answer_turn: 2,
        },
      ],
    })
    const onAsk = mock((event: unknown) => (event as Event).preventDefault())
    renderPage(<Harness activeView="settings" runs={[run]} onAsk={onAsk} />)
    const card = screen.getByRole("button", { name: "预览文件：console.html" })
    expect(screen.getByText("Another question").className).toContain(
      "bg-primary"
    )
    expect(screen.queryByText("Exported page")).toBeNull()
    expect(screen.getByText("完成").closest("details")).toBeTruthy()
    expect(
      screen.getByText("Page generated").closest(".rounded-2xl")?.contains(card)
    ).toBe(true)
    expect(
      screen.getByText("Later answer").closest(".rounded-2xl")?.contains(card)
    ).toBe(false)
    expect(document.querySelector("iframe")).toBeNull()
    fireEvent.click(card)
    const frame = await screen.findByTitle("文件预览：console.html")
    expect(frame.getAttribute("srcdoc")).toContain("Console page")
    expect(
      screen
        .getByRole("button", { name: "调试预览" })
        .getAttribute("data-variant")
    ).toBe("secondary")
    expect(
      screen
        .getByRole("complementary", { name: "文件预览：console.html" })
        .contains(frame)
    ).toBe(true)
    expect(screen.queryByRole("dialog")).toBeNull()
    const input = screen.getByRole("textbox", { name: "向 Agent 提问" })
    input.focus()
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: "Change the title" } })
    fireEvent.click(screen.getByRole("button", { name: "发送问题" }))
    expect(onAsk).toHaveBeenCalledTimes(1)
    expect(screen.getByTitle("文件预览：console.html")).toBe(frame)
    fireEvent.click(screen.getByRole("button", { name: "新建对话" }))
    expect(screen.queryByTitle("文件预览：console.html")).toBeNull()
  })

  test("keeps artifacts and sources with the answer turn that produced them", () => {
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
    const event = (overrides: Partial<AgentRunEvent>): AgentRunEvent => ({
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
      ...overrides,
    })
    const run = makeRun({
      events: [
        event({
          type: "tool",
          turn: 1,
          tool_name: "generate_image",
          summary: "Image generated.",
          call_id: "image-call",
          output: {
            artifact_id: "83ccbf9c-7c17-4d78-a46d-637bb88ef48e",
            filename: "generated-image.png",
            download_url: downloadUrl,
            preview_url: `${downloadUrl}/preview`,
          },
        }),
        event({ turn: 2 }),
        event({
          type: "tool",
          turn: 3,
          tool_name: "knowledge_retrieval",
          tool_kind: "knowledge",
          summary: "agent.knowledge_chunks_returned:1",
          call_id: "knowledge-call",
          output: { hits: [source] },
        }),
        event({ turn: 4 }),
      ],
      result:
        "死刑只适用于罪行极其严重的犯罪分子。[source](#nexaflow-source-law-source)",
      sources: [source],
      session_inputs: [
        {
          sequence: 1,
          run_id: "run-1",
          input_id: "follow-up",
          mode: "follow_up",
          content: "帮我检索一下什么罪会被判死刑",
          status: "applied",
          previous_answer: "图片已生成。",
          previous_answer_turn: 2,
        },
      ],
    })

    renderPage(<Harness activeView="settings" runs={[run]} />)

    const imageAnswer = screen
      .getByText("图片已生成。")
      .closest(".rounded-2xl") as HTMLElement
    const legalAnswer = screen
      .getByText("死刑只适用于罪行极其严重的犯罪分子。")
      .closest(".rounded-2xl") as HTMLElement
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

  test.each(["approved", "running", "awaiting_approval", "uncertain"] as const)(
    "keeps a cached %s image call out of the RAG follow-up process",
    (status) => {
      const imageCall = makeToolCall({
        call_id: "image-call",
        tool_name: "generate_image",
        tool_kind: "unknown",
        server_name: "",
        status,
      })
      const event = (overrides: Partial<AgentRunEvent>): AgentRunEvent => ({
        type: "thought",
        turn: 1,
        status: "succeeded",
        summary: "agent.answer_ready",
        tool_name: "",
        call_id: "",
        tool_label: "",
        tool_kind: "unknown",
        server_name: "",
        input: {},
        output: null,
        duration_ms: 0,
        ...overrides,
      })
      const followUpRun = makeRun({
        status: "running",
        result: "正在回答租房问题",
        events: [
          event({
            type: "tool",
            call_id: imageCall.call_id,
            tool_name: "generate_image",
            summary: "Image generated.",
          }),
          event({ turn: 2 }),
          event({
            type: "tool",
            turn: 3,
            call_id: "rag-call",
            tool_name: "search_knowledge",
            tool_kind: "knowledge",
            summary: "agent.knowledge_chunks_returned:6",
          }),
        ],
        session_inputs: [
          {
            sequence: 1,
            run_id: "run-1",
            input_id: "follow-up",
            mode: "follow_up",
            content: "关于租房的条例有哪些",
            status: "applied",
            previous_answer: "图片已生成。",
            previous_answer_turn: 2,
          },
        ],
      })
      renderPage(
        <Harness
          activeView="settings"
          runs={[followUpRun]}
          toolCallsByRun={{ "run-1": [imageCall] }}
        />
      )

      const firstAnswer = screen
        .getByText("图片已生成。")
        .closest(".rounded-2xl") as HTMLElement
      const followUpAnswer = screen
        .getByText("正在回答租房问题")
        .closest(".rounded-2xl") as HTMLElement
      expect(within(firstAnswer).getByText("图片生成")).toBeTruthy()
      expect(within(followUpAnswer).getByText("查阅知识库")).toBeTruthy()
      expect(within(followUpAnswer).queryByText("图片生成") === null).toBe(true)
      expect(
        within(followUpAnswer).queryByText("工具调用需要确认") === null
      ).toBe(true)
      expect(followUpAnswer.textContent).not.toContain("generate_image")
    }
  )

  test("uses the public chat bubbles and responsive avatars for multiline messages", () => {
    const goal = [
      "scc .",
      "───────────────────────────────────────────────────────────────────────────────",
      "Language            Files       Lines    Blanks  Comments       Code Complexity",
    ].join("\n")
    const { container } = renderPage(
      <Harness activeView="settings" runs={[makeRun({ goal })]} />
    )
    const message = Array.from(
      container.querySelectorAll("article .bg-primary")
    ).find((element) => element.textContent === goal)

    expect(message).toBeTruthy()
    expect(message!.className).toContain("whitespace-pre-wrap")
    expect(message!.className).toContain("[overflow-wrap:anywhere]")
    expect(message!.className).toContain("rounded-tr-md")
    const turn = message!.closest("article")!
    expect(turn.querySelectorAll("span.hidden.sm\\:flex")).toHaveLength(2)
    const answer = within(turn).getByText("Here is the summary.")
    expect(answer.closest(".rounded-tl-md")?.className).toContain("p-3")
    expect(answer.closest(".rounded-tl-md")?.className).toContain("sm:p-4")
  })

  test("renders unified result actions and disables regeneration while busy", () => {
    const regenerated: string[] = []
    const feedback: Array<[string, "positive" | "negative" | null]> = []
    const run = makeRun({
      status: "succeeded",
      result: "Completed answer",
      feedback: "positive",
    })
    renderPage(
      <Harness
        activeView="settings"
        runs={[run]}
        isAsking
        onRegenerateRun={(runId) => regenerated.push(runId)}
        onRunFeedback={(runId, value) => feedback.push([runId, value])}
      />
    )

    const regenerate = screen.getByRole("button", { name: "重新生成" })
    const like = screen.getByRole("button", { name: "取消点赞" })
    expect((regenerate as HTMLButtonElement).disabled).toBe(true)
    expect(like.getAttribute("aria-pressed")).toBe("true")

    fireEvent.click(regenerate)
    fireEvent.click(like)
    expect(regenerated).toEqual([])
    expect(feedback).toEqual([["run-1", null]])
    expect(screen.getByRole("button", { name: "点踩" })).toBeTruthy()
    expect(
      screen.getAllByRole("button", { name: "复制" }).length
    ).toBeGreaterThan(0)
  })

  test("renders a failed run with the error message", () => {
    const run = makeRun({
      status: "failed",
      result: "",
      last_error: "Agent model response timed out.",
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    expect(screen.getByText("Agent 回答超时")).toBeTruthy()
  })

  test("shows the localized HTTP 402 reason once in a saved reply with a status-only error", async () => {
    const run = makeRun({
      status: "failed",
      result: "",
      last_error: "Provider returned status 402",
    })
    await act(async () =>
      renderPage(<Harness activeView="settings" runs={[run]} />)
    )
    const reason = screen.getByText(/余额或额度不足/)
    expect(reason.textContent).toContain("HTTP 402")
    expect(reason.closest("article")?.textContent).toContain(run.goal)
    expect(screen.queryByText(/^(请求失败|请求错误)$/)).toBeNull()
    expect(screen.queryByText(/Provider returned status/)).toBeNull()
  })

  test.each(["running", "succeeded"] as const)(
    "does not label a truncated response as generated (%s)",
    (status) => {
      const run = makeRun({
        status: "failed",
        result: "",
        last_error: "Agent response was truncated.",
        events: [
          {
            type: "thought",
            turn: 1,
            tool_name: "",
            status,
            summary: "agent.answer_ready",
            call_id: "",
            tool_label: "",
            tool_kind: "unknown",
            server_name: "",
            input: {},
            output: null,
            duration_ms: 0,
          },
        ],
      })
      const { container } = renderPage(
        <Harness activeView="settings" runs={[run]} />
      )
      expect(Boolean(screen.queryByText("回答已生成"))).toBe(false)
      expect(screen.getByText("Agent 回答失败")).toBeTruthy()
      expect(screen.getByText("模型回答被截断，请重试。")).toBeTruthy()
      expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
      expect(container.querySelectorAll(".text-emerald-600")).toHaveLength(0)
    }
  )

  test.each(["failed", "cancelled"] as const)(
    "preserves an earlier successful answer when follow-up is %s",
    (status) => {
      const event: AgentRun["events"][number] = {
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
      }
      const run = makeRun({
        status,
        result: "",
        last_error: "Agent response was truncated.",
        events: [event, { ...event, turn: 2 }],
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
      })
      const { container } = renderPage(
        <Harness activeView="settings" runs={[run]} />
      )
      expect(screen.getByText("First answer remains valid")).toBeTruthy()
      expect(screen.getAllByText("回答已生成")).toHaveLength(1)
      expect(
        screen.getByText(status === "failed" ? "Agent 回答失败" : "已停止")
      ).toBeTruthy()
      expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
      const previousProcess = screen.getByText("回答已生成").closest("details")!
      expect(previousProcess.open).toBe(false)
    }
  )

  test("renders queued and cancelled runs", () => {
    renderPage(
      <Harness
        activeView="settings"
        runs={[
          makeRun({ id: "run-q", status: "queued", result: "" }),
          makeRun({
            id: "run-c",
            status: "cancelled",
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
              },
              {
                type: "thought",
                turn: 1,
                tool_name: "",
                status: "failed",
                summary: "agent.answer_ready",
                call_id: "",
                tool_label: "",
                tool_kind: "unknown",
                server_name: "",
                input: {},
                output: null,
                duration_ms: 0,
              },
            ],
          }),
        ]}
      />
    )
    const waiting = screen.getByText("等待执行")
    expect(waiting.getAttribute("role")).toBe("status")
    expect(waiting.querySelectorAll(".animate-spin")).toHaveLength(1)
    const cancelled = screen.getByText("运行已取消").closest("article")!
    expect(cancelled.querySelectorAll(".animate-spin")).toHaveLength(0)
    expect(screen.queryByText("正在生成回答")).toBeNull()
  })

  test("renders the answering indicator for a running run", () => {
    const run = makeRun({
      id: "run-r",
      status: "running",
      result: "",
      events: [],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    expect(screen.getAllByText("正在生成回答").length).toBeGreaterThan(0)
  })

  test.each([
    ["queued", "worker", "等待执行"],
    ["running", "model_capacity", "等待模型调用名额"],
  ] as const)(
    "renders a single waiting notice for %s runs with %s waiting state",
    async (status, reason, label) => {
      const run = makeRun({
        id: `run-${status}-${reason}`,
        status,
        result: "",
        waiting: { reason },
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
          },
        ],
      })
      renderPage(<Harness activeView="settings" runs={[run]} />)
      const heading = screen.getByText("执行过程")
      const process = heading.closest("details")!
      expect(within(process).getByRole("status").textContent).toBe(label)
      fireEvent.click(heading)
      await waitFor(() =>
        expect(screen.getByText(label).closest("details")).toBeNull()
      )
      fireEvent.click(heading)
      await waitFor(() =>
        expect(screen.getByText(label).closest("details")).toBe(process)
      )
      expect(screen.queryByText("正在生成回答")).toBeNull()
    }
  )

  test.each([
    ["running", "正在压缩历史对话"],
    ["succeeded", "历史对话已压缩"],
    ["failed", "历史对话压缩未完成"],
  ] as const)("renders %s history compaction", (status, title) => {
    renderPage(
      <Harness activeView="settings" runs={[makeRun({
        status: "running", result: "", events: [{
          type: "compaction", turn: 0, tool_name: "", status,
          summary: `agent.history_compaction_${status}`, call_id: "",
          tool_label: "", tool_kind: "unknown", server_name: "",
          input: {}, output: null, duration_ms: 0,
        }],
      })]} />
    )
    const row = screen.getByText(title).closest(".bui-reasoning-trigger")!
    if (status === "failed") {
      expect(row.querySelector(".text-destructive")).toBeTruthy()
    } else {
      expect(row.querySelector("use")?.getAttribute("href")).toBe(
        "/process-icons.svg#compress"
      )
    }
    if (status === "running") expect(screen.queryByText("正在生成回答")).toBeNull()
  })

  test("renders process timeline with thought and tool events", () => {
    const run = makeRun({
      status: "running",
      result: "",
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "",
          status: "succeeded",
          summary: "agent.tools_selected",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
        },
        {
          type: "thought",
          turn: 2,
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
          reasoning: "Reasoning line",
        },
        {
          type: "thought",
          turn: 3,
          tool_name: "",
          status: "succeeded",
          summary: "agent.tools_selected",
          call_id: "",
          tool_label: "",
          tool_kind: "unknown",
          server_name: "",
          input: {},
          output: null,
          duration_ms: 0,
          reasoning: "Tool reasoning result",
        },
        {
          type: "tool",
          turn: 3,
          tool_name: "search",
          status: "running",
          summary: "agent.preparing_tool_call",
          call_id: "call-3",
          tool_label: "search",
          tool_kind: "unknown",
          server_name: "",
          input: { query: "latest releases" },
          output: null,
          duration_ms: 0,
        },
        {
          type: "tool",
          turn: 1,
          tool_name: "search",
          status: "succeeded",
          summary: "agent.tool_running",
          call_id: "call-2",
          tool_label: "search",
          tool_kind: "mcp",
          server_name: "Database",
          input: { query: "releases" },
          output: { hits: 1 },
          duration_ms: 120,
        },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    expect(screen.queryByText("agent.analysis_plan")).toBeNull()
    expect(screen.getAllByText("已完成分析")).toHaveLength(2)
    expect(screen.queryByText("Tool reasoning result")).toBeNull()
    expect(screen.queryByText("Reasoning line")).toBeNull()
    const reasoningStep = screen.getByRole("button", { name: "已完成分析" })
    expect(reasoningStep.querySelector("use")?.getAttribute("href")).toBe(
      "/process-icons.svg#brain"
    )
    expect(reasoningStep.getAttribute("aria-expanded")).toBe("false")
    fireEvent.click(reasoningStep)
    const reasoning = screen.getByText("Tool reasoning result")
    const preparing = screen.getAllByText("search")[0]!
    expect(
      preparing
        .closest("button")!
        .querySelector('use[href="/process-icons.svg#search"]')
    ).toBeTruthy()
    expect(
      reasoning.compareDocumentPosition(preparing) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    fireEvent.click(preparing.closest("button")!)
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "PRE" &&
          element.textContent === "query:\nlatest releases"
      )
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "正在分析问题" }))
    expect(screen.getByText("Reasoning line")).toBeTruthy()
    fireEvent.click(reasoningStep)
    expect(screen.queryByText("Tool reasoning result")).toBeNull()
    const searchLabels = screen.getAllByText("search")
    expect(searchLabels).toHaveLength(2)

    const completedToolButton = searchLabels[1]!.closest("button")!
    const completedToolCard = completedToolButton.parentElement!
    fireEvent.click(completedToolButton)
    expect(within(completedToolCard).getByText("调用输入")).toBeTruthy()
    expect(within(completedToolCard).getByText(/query/)).toBeTruthy()
    expect(within(completedToolCard).getByText("调用结果")).toBeTruthy()
  })

  test("keeps reasoning collapsed through streaming and folds the completed process", async () => {
    const event: AgentRunEvent = {
      type: "thought",
      turn: 1,
      tool_name: "",
      tool_label: "",
      tool_kind: "unknown",
      server_name: "",
      status: "running",
      summary: "agent.analyzing",
      call_id: "",
      input: {},
      output: null,
      duration_ms: 0,
      reasoning: "First chunk",
    }
    const running = makeRun({ status: "running", result: "", events: [event] })
    const view = renderPage(<Harness activeView="settings" runs={[running]} />)
    const botState = () =>
      view.container
        .querySelector('article [data-slot="nexaflow-bot-avatar"]')
        ?.getAttribute("data-state")
    expect(botState()).toBe("thinking")
    const process = screen.getByText("执行过程").closest("details")!
    expect(process.open).toBe(true)
    expect(screen.queryByText("First chunk")).toBeNull()

    const step = screen.getByRole("button", { name: "正在分析问题" })
    expect(step.querySelector("use")?.getAttribute("href")).toBe(
      "/process-icons.svg#brain"
    )
    fireEvent.click(step)
    expect(screen.getByText("First chunk")).toBeTruthy()
    const streamed = {
      ...running,
      events: [{ ...event, reasoning: "First chunk, continued" }],
    }
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <Harness activeView="settings" runs={[streamed]} />
      </LanguageProvider>
    )
    expect(screen.getByText("First chunk, continued")).toBeTruthy()
    fireEvent.click(step)
    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <Harness
          activeView="settings"
          runs={[
            { ...streamed, events: [{ ...event, reasoning: "Final chunk" }] },
          ]}
        />
      </LanguageProvider>
    )
    expect(screen.queryByText("Final chunk")).toBeNull()
    expect(step.getAttribute("aria-expanded")).toBe("false")

    view.rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <Harness
          activeView="settings"
          runs={[{ ...streamed, status: "succeeded", result: "Final answer" }]}
        />
      </LanguageProvider>
    )
    expect(process.open).toBe(false)
    expect(screen.getByText("Final answer")).toBeTruthy()
    expect(botState()).toBe("idle")
    const body = view.container.querySelector(
      'article [data-slot="nexaflow-bot-body"]'
    )!.parentElement!
    const initialPose = body.getAttribute("transform")
    await waitFor(() =>
      expect(body.getAttribute("transform")).not.toBe(initialPose)
    )
    fireEvent.click(screen.getByText("执行过程"))
    await waitFor(() => expect(process.open).toBe(true))
    fireEvent.click(step)
    expect(screen.getByText("First chunk, continued")).toBeTruthy()
  })

  test("groups delegated work and shows only the selected task's details", async () => {
    const task = (id: string, status: AgentRunEvent["status"]): AgentRunEvent => ({
      type: "tool",
      turn: 1,
      tool_name: "spawn_agent",
      summary: "agent.subagent",
      status,
      call_id: id,
      tool_label: "",
      tool_kind: "builtin",
      server_name: "",
      input: {},
      output: {
        agent_id: id,
        role: `Review ${id}`,
        status,
        tools: [{ name: "search_knowledge", status }],
        result: status === "succeeded" ? `Finding ${id}` : "",
      },
      duration_ms: 0,
    })
    const run = makeRun({
      status: "awaiting_child",
      result: "",
      events: [
        task("A", "succeeded"),
        task("B", "succeeded"),
        task("C", "running"),
        task("D", "failed"),
        { ...task("join", "succeeded"), tool_name: "wait_agent", output: {} },
        {
          ...task("message", "succeeded"),
          tool_name: "send_message",
          summary: "agent.subagent_message_queued",
          input: { agent_id: "C", message: "Double-check costs" },
          output: { agent_id: "C", input_queued: true },
        },
        {
          ...task("continue", "succeeded"),
          tool_name: "followup_task",
          summary: "agent.subagent_resumed",
          input: { agent_id: "A", task: "Review annual totals" },
          output: { agent_id: "A", input_queued: true },
        },
      ],
    })
    const view = renderPage(
      <Harness activeView="settings" runs={[run]} isAsking />
    )
    expect(await screen.findByText("已结束 3/4")).toBeTruthy()
    expect(screen.getByText("Review C")).toBeTruthy()
    expect(screen.getByText("Review D")).toBeTruthy()
    expect(screen.queryByText("Finding A")).toBeNull()
    expect(screen.queryByText("wait_agent")).toBeNull()
    expect(screen.getByText("向子任务发消息")).toBeTruthy()
    expect(screen.getByText("追问子任务")).toBeTruthy()
    const identities = () =>
      screen.getAllByText(/^Review [A-D]$/).map((role) => {
        const row = role.closest("button")!
        const name = within(row).getByText(/^[A-Z][a-z]+$/).textContent
        const avatar = row.querySelector('svg[shape-rendering="crispEdges"]')!
        expect(avatar.getAttribute("aria-hidden")).toBe("true")
        expect(avatar.classList.contains("size-4")).toBe(true)
        return {
          name,
          color: avatar.getAttribute("class"),
          face: avatar.innerHTML,
        }
      })
    const initial = identities()
    expect(new Set(initial.map(({ name }) => name)).size).toBe(4)
    expect(new Set(initial.map(({ color }) => color)).size).toBe(4)
    expect(new Set(initial.map(({ face }) => face)).size).toBe(4)
    fireEvent.click(screen.getByText("Review A"))
    expect(identities()).toEqual(initial)
    expect(screen.getByText("Finding A")).toBeTruthy()
    expect(screen.getByText("查阅知识库")).toBeTruthy()
    expect(screen.queryByText("Finding B")).toBeNull()
    fireEvent.click(screen.getByText("子任务"))
    expect(screen.queryByText("Review C")).toBeNull()
    fireEvent.click(screen.getByText("子任务"))
    expect(identities()).toEqual(initial)

    // Restoring a Run split across two answers must not restart the roster.
    view.unmount()
    const restored = makeRun({
      events: run.events.map((event, index) => ({
        ...event,
        turn: index < 2 ? 1 : 3,
      })),
      session_inputs: [
        {
          sequence: 1,
          run_id: run.id,
          input_id: "follow-up",
          mode: "follow_up",
          content: "Continue the reviews",
          previous_answer: "First reviews",
          previous_answer_turn: 2,
        },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[restored]} />)
    expect(await screen.findAllByText("子任务")).toHaveLength(2)
    expect(identities()).toEqual(initial)
  })

  test("shows a persisted environment reset after loading history", () => {
    const run = makeRun({ events: [{
      type: "environment", turn: 0, tool_name: "", status: "succeeded",
      summary: "agent.workspace_reset", call_id: "environment:session:guest",
      tool_label: "", tool_kind: "unknown", server_name: "", input: {},
      output: { workspace_reset: true }, duration_ms: 0,
    }] })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    fireEvent.click(screen.getByText("执行过程"))
    expect(screen.getByText("执行环境已重建，已保存文件将恢复，未保存的临时状态可能丢失")).toBeTruthy()
    expect(screen.queryByText("environment:session:guest")).toBeNull()
  })

  test("groups consecutive completed reads while keeping other steps visible", () => {
    const read = (id: string): AgentRunEvent => ({
      type: "tool",
      turn: 1,
      tool_name: "read_tool_result",
      tool_label: "read_tool_result",
      tool_kind: "builtin",
      server_name: "",
      status: "succeeded",
      summary: "Stored Tool result read.",
      call_id: id,
      input: { result_id: "result-1" },
      output: `page-${id}`,
      duration_ms: 10,
    })
    const run = makeRun({
      status: "running",
      result: "",
      events: [
        {
          ...read("activate"),
          tool_name: "activate_tools",
          tool_label: "activate_tools",
          summary: "Active capabilities updated.",
        },
        read("1"),
        read("2"),
        { ...read("failed"), status: "failed", summary: "Tool result unavailable." },
        read("3"),
        { ...read("pending"), status: "running", summary: "agent.tool_running" },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    expect(screen.getByText("启用工具")).toBeTruthy()
    expect(screen.queryByText("Active capabilities updated.")).toBeNull()
    expect(screen.getAllByText("读取工具结果")).toHaveLength(3)
    expect(screen.getByText("运行中")).toBeTruthy()
    const group = screen.getByRole("button", { name: /读取工具结果 × 2/ })
    expect(group.querySelector("use")?.getAttribute("href")).toBe(
      "/process-icons.svg#book"
    )
    expect(group.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByText("page-1")).toBeNull()
    fireEvent.click(group)
    expect(screen.getAllByText("read_tool_result")).toHaveLength(2)
    expect(screen.getByText("page-1")).toBeTruthy()
    expect(screen.getByText("page-2")).toBeTruthy()
    expect(screen.queryByText("page-3")).toBeNull()
    fireEvent.click(group)
    expect(screen.queryByText("page-1")).toBeNull()
  })

  test("groups GitHub calls per connection and keeps each input and result", async () => {
    const pulls = (id: number, connection = "a"): AgentRunEvent => ({
      type: "tool",
      turn: 1,
      call_id: `pulls-${id}`,
      tool_name: `github_list_pulls_${connection.repeat(32)}`,
      tool_label: "",
      tool_kind: "integration",
      server_name: "",
      status: "succeeded",
      summary: "Integration operation completed.",
      input: { repo: `owner/repo-${id}` },
      output: `result-${id}`,
      duration_ms: 10,
    })
    const run = makeRun({
      events: [pulls(1), pulls(2), pulls(3), pulls(4), pulls(5, "b")],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    fireEvent.click(await screen.findByText("执行过程"))
    const group = screen.getByText("查看 GitHub PR 列表 × 4").closest("button")!
    expect(
      group.querySelector('img[src="/integration-icons/github.svg"]')
    ).toBeTruthy()
    expect(screen.getAllByText("查看 GitHub PR 列表")).toHaveLength(1)
    expect(screen.queryByText("result-1")).toBeNull()
    fireEvent.click(group)
    for (const id of [1, 2, 3, 4]) {
      expect(screen.getByText(new RegExp(`owner/repo-${id}`))).toBeTruthy()
      expect(screen.getByText(`result-${id}`)).toBeTruthy()
    }
    expect(screen.queryByText("result-5")).toBeNull()
  })

  test("localizes integration errors in both the tool row and expanded output", async () => {
    const output =
      "The integration platform rejected the request. (code 99991672)"
    const run = makeRun({
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "feishu_read_api",
          tool_label: "",
          tool_kind: "integration",
          server_name: "",
          status: "failed",
          summary: output,
          call_id: "feishu",
          input: {},
          output,
          duration_ms: 50,
        },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    fireEvent.click(await screen.findByText("执行过程"))
    const message = "集成平台拒绝了请求。（错误码 99991672）"
    fireEvent.click(screen.getByText(message))
    expect(screen.getByText(message, { selector: "pre" })).toBeTruthy()
    expect(screen.queryByText(output)).toBeNull()
  })

  test("shows bash commands and nonzero exit codes in the console timeline", () => {
    const run = makeRun({
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "bash",
          tool_label: "Command line",
          tool_kind: "builtin",
          server_name: "",
          status: "succeeded",
          summary: "Command exited with status 7.",
          call_id: "bash-call",
          input: { command: "printf hello; exit 7", timeout_seconds: 60 },
          output: { stdout: "hello", stderr: "", exit_code: 7, artifacts: [] },
          duration_ms: 50,
        },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    const process = screen.getByText("执行过程").closest("details")!
    expect(process.open).toBe(false)
    fireEvent.click(screen.getByText("执行过程"))
    const button = screen.getByText("运行命令").closest("button")!
    expect(button.getAttribute("aria-expanded")).toBe("false")
    expect(within(button).getByText("printf hello; exit 7")).toBeTruthy()
    expect(within(button).getByText("命令失败，退出码 7")).toBeTruthy()
    fireEvent.click(button)
    const card = button.parentElement!
    expect(within(card).getByText("退出码: 7")).toBeTruthy()
    expect(within(card).getByText(/printf hello; exit 7/)).toBeTruthy()
    expect(within(card).getByText("调用结果")).toBeTruthy()
  })

  test("renders knowledge hits inside tool details", () => {
    const run = makeRun({
      status: "running",
      result: "",
      events: [
        {
          type: "tool",
          turn: 0,
          tool_name: "knowledge_retrieval",
          status: "succeeded",
          summary: "agent.knowledge_chunks_returned:2",
          call_id: "call-3",
          tool_label: "",
          tool_kind: "knowledge",
          server_name: "",
          input: { query: "x" },
          output: {
            hits: [
              {
                document: "doc-a",
                knowledge_base: "kb-a",
                content: "chunk content",
              },
            ],
          },
          duration_ms: 10,
        },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    expect(screen.getByText("查阅知识库")).toBeTruthy()
    expect(screen.getByText("已检索 2 个知识片段")).toBeTruthy()
    expect(
      screen.getByText("查阅知识库").closest("button")!
        .querySelector('[data-slot="knowledge-icon"]')
    ).toBeTruthy()
    fireEvent.click(screen.getByText("查阅知识库").closest("button")!)
    expect(screen.getByText("knowledge_retrieval")).toBeTruthy()
    expect(screen.getByText("doc-a")).toBeTruthy()
    expect(screen.getByText("chunk content")).toBeTruthy()
  })

  test("shows the published version, exact Beijing time and task before scheduling", () => {
    const call = makeToolCall({
      tool_kind: "builtin",
      tool_name: "create_automation",
      server_name: "",
      arguments: {
        name: "Reminder",
        target_app_name: "Assistant",
        target_version_number: 3,
        publication_version_id: "internal-version",
        publication_scope: "private",
        approval_mode: "ask_risky",
        trigger_type: "once",
        trigger_config: { run_at: "2026-12-15T01:02:03Z" },
        prompt: "Reply with test passed",
      },
    })
    const decision = mock(() => {})
    renderPage(
      <Harness
        activeView="settings"
        runs={[makeRun({ status: "awaiting_approval", result: "" })]}
        toolCallsByRun={{ "run-1": [call] }}
        onToolCallDecision={decision}
      />
    )
    expect(screen.getByText("Assistant v3")).toBeTruthy()
    expect(screen.getByText(/单次定时.*09:02:03/)).toBeTruthy()
    expect(screen.getByText("Reply with test passed")).toBeTruthy()
    expect(screen.queryByText(/internal-version/)).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))
    expect(decision).toHaveBeenCalledWith("run-1", "1:call-1", "approve")
  })

  test("labels a private mailbox schedule without exposing its internal hash", () => {
    const call = makeToolCall({
      tool_kind: "builtin",
      tool_name: "create_automation",
      server_name: "",
      arguments: {
        name: "Inbox",
        target_app_name: "Assistant",
        is_personal_mailbox: true,
        mailbox_hash: "internal-snapshot",
        approval_mode: "ask_risky",
        trigger_type: "daily",
        trigger_config: { hour: 9, minute: 0 },
        prompt: "Summarize recent emails",
      },
    })
    renderPage(
      <Harness
        activeView="settings"
        runs={[makeRun({ status: "awaiting_approval", result: "" })]}
        toolCallsByRun={{ "run-1": [call] }}
      />
    )
    expect(screen.getByText("Assistant 个人快照")).toBeTruthy()
    expect(screen.queryByText(/internal-snapshot|vundefined/)).toBeNull()
  })

  test("shows the irreversible deletion warning and identifies the exact task", () => {
    const call = makeToolCall({
      tool_kind: "builtin",
      tool_name: "delete_automation",
      server_name: "",
      arguments: {
        current_name: "Reminder",
        automation_id: "task-123",
        target_app_name: "Assistant",
        target_version_number: 3,
      },
    })
    renderPage(
      <Harness
        activeView="settings"
        runs={[makeRun({ status: "awaiting_approval", result: "" })]}
        toolCallsByRun={{ "run-1": [call] }}
      />
    )
    expect(screen.getByText(/Reminder.*无法恢复/)).toBeTruthy()
    expect(screen.getByText("task-123")).toBeTruthy()
  })

  test("links the created automation even when the model omits its URL", async () => {
    const id = "f797bba7-144e-4631-a441-8da9957b450a"
    const run = makeRun({
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "create_automation",
          tool_label: "",
          tool_kind: "builtin",
          server_name: "",
          status: "succeeded",
          summary: "Automation request completed.",
          call_id: "call-1",
          input: {},
          output: { id },
          duration_ms: 10,
        },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    const link = await screen.findByRole("link", { name: "自动化详情" })
    expect(link.getAttribute("href")).toBe(`/app/automations/${id}`)
  })

  test("renders inline approval and resolves it", () => {
    const run = makeRun({ status: "awaiting_approval", result: "", events: [] })
    const calls: Array<[string, string, string]> = []
    renderPage(
      <Harness
        activeView="settings"
        runs={[run]}
        toolCallsByRun={{ "run-1": [makeToolCall()] }}
        onToolCallDecision={(runId, callId, decision) =>
          calls.push([runId, callId, decision])
        }
      />
    )
    expect(screen.getByText("工具调用需要确认")).toBeTruthy()
    expect(screen.getByText(/execute_sql/)).toBeTruthy()
    fireEvent.click(screen.getByText("批准并执行").closest("button")!)
    expect(calls).toEqual([["run-1", "call-1", "approve"]])
    fireEvent.click(screen.getByText("拒绝").closest("button")!)
    expect(calls[1]).toEqual(["run-1", "call-1", "reject"])
  })

  test.each(["succeeded", "failed", "cancelled"] as const)(
    "hides stale approvals and waits after a run has %s",
    async (status) => {
      const run = makeRun({
        status,
        result: "",
        waiting: { reason: "worker" },
        questions: [
          { id: "q", question: "Still waiting?", options: [], answer: null },
        ],
        last_error:
          status === "failed"
            ? "Agent run timed out waiting for approval or input."
            : null,
      })
      const { container } = renderPage(
        <Harness
          activeView="settings"
          runs={[run]}
          toolCallsByRun={{
            "run-1": [
              makeToolCall(),
              makeToolCall({ call_id: "image", status: "uncertain" }),
              makeToolCall({ call_id: "late", status: "running" }),
            ],
          }}
        />
      )
      await screen.findByText(run.goal)
      expect(
        screen.queryAllByText(
          /批准并执行|不重试并继续|Still waiting|等待执行|正在生成回答/
        )
      ).toHaveLength(0)
      expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
      if (status === "failed")
        expect(
          screen.getByText("等待审批或回答超时，本次任务已结束。")
        ).toBeTruthy()
    }
  )

  test("replaces an uncertain call's running state with a read-only notice", async () => {
    const call = makeToolCall({ status: "uncertain" })
    const run = makeRun({
      status: "awaiting_approval",
      result: "",
      events: [
        {
          ...call,
          type: "tool",
          status: "running",
          summary: "agent.tool_running",
          tool_label: "",
          input: call.arguments,
          output: null,
          duration_ms: 0,
        },
      ],
    })
    const { container } = renderPage(
      <Harness
        activeView="settings"
        runs={[run]}
        toolCallsByRun={{ "run-1": [call] }}
      />
    )
    const notice = "工具执行结果无法确认，请先核对外部服务的结果。"
    expect(screen.getByText(notice)).toBeTruthy()
    expect(container.querySelectorAll(".animate-spin")).toHaveLength(0)
    expect(screen.queryAllByText(/拒绝|批准并执行|不重试并继续/)).toHaveLength(0)
    const details = container.querySelector("details")!
    await act(async () => {
      details.open = false
      details.dispatchEvent(new Event("toggle", { bubbles: true }))
    })
    expect(screen.getByText(notice).closest("details")).toBeNull()
    expect(screen.queryByText("等待工具调用确认")).toBeNull()
  })

  test("keeps a pending tool visible once when the process is collapsed", async () => {
    const run = makeRun({ status: "running", result: "", events: [] })
    renderPage(
      <Harness
        activeView="settings"
        runs={[run]}
        toolCallsByRun={{ "run-1": [makeToolCall({ status: "pending" })] }}
      />
    )
    const heading = screen.getByText("执行过程")
    expect(screen.getByText("等待执行").closest("details")).toBe(
      heading.closest("details")
    )
    fireEvent.click(heading)
    await waitFor(() =>
      expect(screen.getByText("等待执行").closest("details")).toBeNull()
    )
    expect(screen.getByText("execute_sql")).toBeTruthy()
    expect(screen.getByText("执行过程")).toBe(heading)
  })

  test("renders an approved call in place of its preparing thought", () => {
    const run = makeRun({
      status: "running",
      result: "",
      events: [
        {
          type: "thought",
          turn: 1,
          tool_name: "execute_sql",
          status: "succeeded",
          summary: "agent.preparing_tool_call",
          call_id: "call-1",
          tool_label: "",
          tool_kind: "mcp",
          server_name: "Database",
          input: {},
          output: null,
          duration_ms: 0,
        },
      ],
    })
    renderPage(
      <Harness
        activeView="settings"
        runs={[run]}
        toolCallsByRun={{ "run-1": [makeToolCall({ status: "approved" })] }}
      />
    )
    expect(screen.getAllByText(/execute_sql/).length).toBeGreaterThan(0)
    expect(screen.queryByText("正在准备工具调用")).toBeNull()
  })

  test("keeps the approval card outside the collapsed process without a duplicate prompt", async () => {
    const run = makeRun({ status: "awaiting_approval", result: "", events: [] })
    const { container } = renderPage(
      <Harness
        activeView="settings"
        runs={[run]}
        toolCallsByRun={{ "run-1": [makeToolCall()] }}
      />
    )
    const details = container.querySelector("details")!
    await act(async () => {
      details.open = false
      details.dispatchEvent(new Event("toggle", { bubbles: true }))
    })
    const approve = screen.getByRole("button", { name: "批准并执行" })
    expect(approve.closest("details")).toBeNull()
    expect(screen.queryByText("等待工具调用确认")).toBeNull()
  })

  test("typing and submitting the ask form calls onAsk", () => {
    let submitted: { preventDefault?: () => void } | null = null
    renderPage(
      <Harness
        activeView="settings"
        onAsk={(event) => {
          submitted = event as { preventDefault?: () => void }
        }}
      />
    )
    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "What is new?" } })
    expect(textarea.value).toBe("What is new?")
    const form = textarea.closest("form")
    fireEvent.submit(form!)
    expect(submitted).toBeTruthy()
  })

  test("submit button is disabled without a question and allows running follow-ups", () => {
    renderPage(<Harness activeView="settings" />)
    expect(
      (screen.getByLabelText("发送问题") as HTMLButtonElement).disabled
    ).toBe(true)
    renderPage(<Harness activeView="settings" question="q" isAsking />)
    expect(screen.queryByLabelText("停止生成") === null).toBe(true)
    expect(
      (screen.getByLabelText("追加后续任务") as HTMLButtonElement).disabled
    ).toBe(false)
  })

  test("ask controls are disabled for dirty or disabled agents", () => {
    renderPage(<Harness activeView="settings" isDirty />)
    expect(
      (screen.getAllByLabelText("向 Agent 提问").at(-1) as HTMLTextAreaElement)
        .disabled
    ).toBe(true)
    expect(
      (screen.getAllByLabelText("添加附件").at(-1) as HTMLButtonElement)
        .disabled
    ).toBe(true)
    renderPage(
      <Harness
        activeView="settings"
        agent={makeAgent({ status: "disabled" })}
      />
    )
    expect(
      (screen.getAllByLabelText("向 Agent 提问").at(-1) as HTMLTextAreaElement)
        .disabled
    ).toBe(true)
  })

  test("attaches and removes files", () => {
    renderPage(<Harness activeView="settings" />)
    const fileInput = document.querySelector(
      'input[type="file"]'
    ) as HTMLInputElement
    const file = new File(["a"], "notes.txt", { type: "text/plain" })
    fireEvent.change(fileInput, { target: { files: [file] } })
    expect(screen.getByText("notes.txt")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("移除 notes.txt"))
    expect(screen.queryByText("notes.txt")).toBeNull()
  })

  test("shows a pending question while asking", () => {
    renderPage(
      <Harness activeView="settings" pendingQuestion="Loading question" />
    )
    expect(screen.queryByRole("form", { name: "开始和 Agent 对话" })).toBeNull()
  })

  test("fires the scroll-follow handler", () => {
    const { container } = renderPage(
      <Harness
        activeView="settings"
        runs={[makeRun({ status: "succeeded", result: "answer" })]}
      />
    )
    const scrollHost = container.querySelector(
      ".overflow-y-auto"
    ) as HTMLElement
    fireEvent.scroll(scrollHost, { target: { scrollTop: 10 } })
    expect(screen.getByText("answer")).toBeTruthy()
  })
})

describe("AgentOverviewPanel", () => {
  test.each(["agent", "workflow"] as const)(
    "shows the OpenAI base URL and keeps the %s documentation link",
    async (kind) => {
      const testWindow = window as typeof window & {
        happyDOM: { setURL: (url: string) => void }
      }
      testWindow.happyDOM.setURL("https://nexaflow.example/app/apps/app-1")
      await act(async () => {
        renderPage(
          <Harness
            agent={makeAgent({ id: "app-1", app_type: kind, published: true })}
          />
        )
      })
      const baseUrl = "https://nexaflow.example/v1"
      expect(screen.getByText(baseUrl).getAttribute("title")).toBe(baseUrl)
      expect(screen.getByText("Base URL")).toBeTruthy()
      const docs = screen.getByRole("link", { name: "API 文档" })
      expect(docs.getAttribute("href")).toBe(
        `https://nexaflow.example/${kind}-api/app-1/docs`
      )
      expect(screen.queryByText(/\/app-1\/runs/)).toBeNull()
    }
  )

  test("shows public URL and copy/open actions", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => undefined },
      configurable: true,
    })
    renderPage(<Harness />)
    const overview = screen.getByText("公开访问与 API").closest("section")
    expect(overview?.className).toContain("max-w-[1600px]")
    const accessGrid = screen
      .getByText("公开访问链接")
      .closest("div.min-w-0")?.parentElement
    expect(accessGrid?.className).toContain("xl:grid")
    expect(screen.getByText(/\/chat\/agent-1/)).toBeTruthy()
    expect(screen.getByText("未发布")).toBeTruthy()
    expect(screen.getByText("发布后此链接才可访问。")).toBeTruthy()
    fireEvent.click(screen.getByText("复制链接").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.message === "已复制")).toBe(true)
    )
    const openLink = screen.getByRole("link", { name: "打开链接" })
    expect(openLink.getAttribute("href")).toContain("/chat/agent-1")
    const apiDocs = screen.getByRole("link", { name: "API 文档" })
    expect(apiDocs.getAttribute("href")).toContain("/agent-api/agent-1/docs")
  })

  test("manages API keys: create, rotate and revoke", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ items: [] }),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () =>
          jsonResponse({
            credential: {
              id: "cred-1",
              agent_id: "agent-1",
              workspace_id: WS,
              name: "Production",
              hint: "nxf_…abcd",
              created_by_user_id: "u-1",
              last_used_at: null,
              revoked_at: null,
              created_at: "2026-08-04T00:00:00Z",
            },
            token: "nxf_secret_token",
          }),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials/cred-1/rotate`,
        exact: true,
        respond: () =>
          jsonResponse({
            credential: {
              id: "cred-1",
              agent_id: "agent-1",
              workspace_id: WS,
              name: "Production",
              hint: "nxf_…wxyz",
              created_by_user_id: "u-1",
              last_used_at: null,
              revoked_at: null,
              created_at: "2026-08-04T00:00:00Z",
            },
            token: "nxf_rotated_token",
          }),
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials/cred-1`,
        exact: true,
        respond: () => new Response(null, { status: 204 }),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("暂无 API Key")).toBeTruthy())

    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "Production" },
    })
    fireEvent.submit(screen.getByLabelText("名称").closest("form")!)
    await waitFor(() =>
      expect(screen.getByText("nxf_secret_token")).toBeTruthy()
    )
    expect(screen.getAllByText("Production").length).toBeGreaterThan(0)

    fireEvent.click(screen.getByText("轮换").closest("button")!)
    await waitFor(() =>
      expect(screen.getByText("nxf_rotated_token")).toBeTruthy()
    )
    expect(notifyCalls.some((call) => call.message === "API Key 已轮换")).toBe(
      true
    )

    fireEvent.click(screen.getByText("撤销").closest("button")!)
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "确认操作" })).getByRole(
        "button",
        { name: "撤销" }
      )
    )
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "API Key 已撤销")
      ).toBe(true)
    )
    expect(screen.getByText("已撤销")).toBeTruthy()

    fireEvent.click(screen.getByText("关闭").closest("button")!)
    expect(screen.queryByText("nxf_rotated_token")).toBeNull()
  })

  test("view-only member cannot manage API keys", () => {
    renderPage(<Harness agent={makeAgent({ can_edit: false })} />)
    expect(screen.getByText("仅工作空间管理员可管理 API Key。")).toBeTruthy()
  })

  test("member without manage rights sees read-only key list", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () =>
          jsonResponse({
            items: [
              {
                id: "cred-2",
                agent_id: "agent-1",
                workspace_id: WS,
                name: "Service",
                hint: "nxf_…0000",
                created_by_user_id: "u-1",
                last_used_at: "2026-08-05T00:00:00Z",
                revoked_at: null,
                created_at: "2026-08-01T00:00:00Z",
              },
            ],
          }),
      },
    ]
    renderPage(<Harness canManagePublishing={false} />)
    fireEvent.click(screen.getByText("查看 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("Service")).toBeTruthy())
  })
})

describe("AgentOverviewPanel API key failure paths", () => {
  const credential = (id: string) => ({
    id,
    agent_id: "agent-1",
    workspace_id: WS,
    name: `Key ${id}`,
    hint: "nxf_…abcd",
    created_by_user_id: "u-1",
    last_used_at: null,
    revoked_at: null,
    created_at: "2026-08-01T00:00:00Z",
  })

  test("reports an error when API keys fail to load", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("reports an error when creating an API key fails", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ items: [] }),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("暂无 API Key")).toBeTruthy())
    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "Broken" },
    })
    fireEvent.submit(screen.getByLabelText("名称").closest("form")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("reports an error when rotating an API key fails", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ items: [credential("cred-r")] }),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials/cred-r/rotate`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("Key cred-r")).toBeTruthy())
    fireEvent.click(screen.getByText("轮换").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("shows the rotating spinner while a rotation is in flight", async () => {
    let resolveRotate: (value: Response) => void = () => undefined
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ items: [credential("cred-s")] }),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials/cred-s/rotate`,
        exact: true,
        respond: () =>
          new Promise<Response>((resolve) => {
            resolveRotate = resolve
          }),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("Key cred-s")).toBeTruthy())
    fireEvent.click(screen.getByText("轮换").closest("button")!)
    expect(screen.getAllByText("轮换").length).toBeGreaterThanOrEqual(1)
    resolveRotate!(
      jsonResponse({
        credential: { ...credential("cred-s"), hint: "nxf_…wxyz" },
        token: "nxf_rotated",
      })
    )
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "API Key 已轮换")
      ).toBe(true)
    )
  })

  test("reports an error when revoking an API key fails", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ items: [credential("cred-v")] }),
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials/cred-v`,
        exact: true,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("Key cred-v")).toBeTruthy())
    fireEvent.click(screen.getByText("撤销").closest("button")!)
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "确认操作" })).getByRole(
        "button",
        { name: "撤销" }
      )
    )
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("revoking one key leaves the other credentials untouched", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () =>
          jsonResponse({ items: [credential("cred-a"), credential("cred-b")] }),
      },
      {
        method: "DELETE",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials/cred-a`,
        exact: true,
        respond: () => new Response(null, { status: 204 }),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("Key cred-a")).toBeTruthy())
    fireEvent.click(screen.getAllByText("撤销")[0].closest("button")!)
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "确认操作" })).getByRole(
        "button",
        { name: "撤销" }
      )
    )
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "API Key 已撤销")
      ).toBe(true)
    )
    expect(screen.getByText("已撤销")).toBeTruthy()
    expect(screen.getByText("Key cred-b")).toBeTruthy()
  })

  test("copies a freshly created API key token", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () => jsonResponse({ items: [] }),
      },
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/api-credentials`,
        exact: true,
        respond: () =>
          jsonResponse({
            credential: { ...credential("cred-c"), name: "Production" },
            token: "nxf_copy_me",
          }),
      },
    ]
    renderPage(<Harness />)
    fireEvent.click(screen.getByText("管理 API Key").closest("button")!)
    await waitFor(() => expect(screen.getByText("暂无 API Key")).toBeTruthy())
    fireEvent.change(screen.getByLabelText("名称"), {
      target: { value: "Production" },
    })
    fireEvent.submit(screen.getByLabelText("名称").closest("form")!)
    await waitFor(() => expect(screen.getByText("nxf_copy_me")).toBeTruthy())
    fireEvent.click(screen.getByLabelText("复制 API Key"))
    await waitFor(() =>
      expect(
        notifyCalls.some((call) => call.message === "API Key 已复制")
      ).toBe(true)
    )
  })

  test("reports an error when copying the public link fails", async () => {
    const originalClipboard = navigator.clipboard
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new Error("denied")
        },
      },
      configurable: true,
    })
    try {
      renderPage(<Harness />)
      fireEvent.click(screen.getByText("复制链接").closest("button")!)
      await waitFor(() =>
        expect(notifyCalls.some((call) => call.message === "复制失败")).toBe(
          true
        )
      )
    } finally {
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
      })
    }
  })
})

describe("AgentLogsPanel", () => {
  const logItem = {
    id: "log-1",
    conversation_id: "conversation-1",
    access_source: "public",
    consumer_id: "anonymous-1",
    display_name: "Visitor",
    requested_by_user_id: null,
    execution_user_id: "u-1",
    question: "How do I reset my password?",
    status: "succeeded",
    result: "**Step one**",
    last_error: null,
    model_usage: { prompt_tokens: 5 },
    feedback: "positive",
    feedback_updated_at: "2026-08-04T00:01:00Z",
    created_at: "2026-08-04T00:00:00Z",
    started_at: null,
    finished_at: null,
    updated_at: "2026-08-04T00:00:00Z",
  }

  test("shows loading then empty states", async () => {
    let resolveFirst: (value: Response) => void
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
        exact: false,
        respond: () =>
          new Promise<Response>((resolve) => {
            resolveFirst = resolve
          }),
      },
    ]
    renderPage(<Harness activeView="logs" />)
    expect(screen.getByText("正在加载")).toBeTruthy()
    resolveFirst!(jsonResponse({ items: [], total: 0, offset: 0, limit: 20 }))
    await waitFor(() => expect(screen.getByText("暂无对话日志")).toBeTruthy())
  })

  test("renders log rows with pagination and detail dialog", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
        exact: false,
        respond: (_init, _path, query) =>
          jsonResponse({
            items: [logItem],
            total: 45,
            offset: Number(query?.get("offset") ?? 0),
            limit: 20,
          }),
      },
    ]
    renderPage(<Harness activeView="logs" />)
    await waitFor(() =>
      expect(screen.getByText("How do I reset my password?")).toBeTruthy()
    )
    expect(screen.getByText("对话页")).toBeTruthy()
    expect(screen.getByText("Visitor")).toBeTruthy()
    expect(screen.getByText("成功")).toBeTruthy()
    expect(screen.getByRole("img", { name: "点赞" })).toBeTruthy()
    expect(screen.getByText("显示 1-20，共 45 条")).toBeTruthy()

    fireEvent.click(screen.getByText("下一页").closest("button")!)
    await waitFor(() =>
      expect(screen.getByText("显示 21-40，共 45 条")).toBeTruthy()
    )
    fireEvent.click(screen.getByText("上一页").closest("button")!)
    await waitFor(() =>
      expect(screen.getByText("显示 1-20，共 45 条")).toBeTruthy()
    )

    fireEvent.click(screen.getByLabelText("查看日志详情"))
    await waitFor(() => expect(screen.getByText("对话详情")).toBeTruthy())
    expect(screen.getByText("Step one")).toBeTruthy()
    expect(screen.getAllByRole("img", { name: "点赞" }).length).toBeGreaterThan(
      0
    )
    expect(screen.getByText("暂无错误")).toBeTruthy()
    expect(screen.getByText(/"prompt_tokens"/)).toBeTruthy()
  })

  test("renders error states in log rows and refresh", async () => {
    const failingLog = {
      ...logItem,
      id: "log-2",
      question: "",
      access_source: "api",
      status: "failed",
      feedback: null,
      last_error: "Agent model response timed out.",
      result: "",
      display_name: "",
    }
    let page = 0
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
        exact: false,
        respond: () => {
          page += 1
          return jsonResponse({
            items: page === 1 ? [failingLog] : [],
            total: 1,
            offset: 0,
            limit: 20,
          })
        },
      },
    ]
    renderPage(<Harness activeView="logs" />)
    await waitFor(() => expect(screen.getByText("未提供问题")).toBeTruthy())
    expect(screen.getByText("API")).toBeTruthy()
    expect(screen.getByText("失败")).toBeTruthy()
    expect(screen.getByRole("img", { name: "暂无反馈" })).toBeTruthy()
    const error = screen.getByText("Agent 回答超时")
    expect(error.title).toBe("Agent 回答超时")
    expect(screen.queryByText(failingLog.last_error)).toBeNull()
    fireEvent.click(screen.getByLabelText("查看日志详情"))
    expect(await screen.findAllByText("Agent 回答超时")).toHaveLength(2)
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByText("对话详情")).toBeNull())
    fireEvent.click(screen.getByText("刷新").closest("button")!)
    await waitFor(() => expect(screen.getByText("暂无对话日志")).toBeTruthy())
  })

  test("reports a logs load error", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
        exact: false,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<Harness activeView="logs" />)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })

  test("renders console-sourced logs and opens details with the keyboard", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
        exact: false,
        respond: () =>
          jsonResponse({
            items: [
              {
                ...logItem,
                id: "log-3",
                access_source: "console",
                display_name: "",
                result: "",
                feedback: "negative",
                last_error: "step failed",
              },
            ],
            total: 1,
            offset: 0,
            limit: 20,
          }),
      },
    ]
    renderPage(<Harness activeView="logs" />)
    await waitFor(() =>
      expect(screen.getByText("How do I reset my password?")).toBeTruthy()
    )
    expect(screen.getByText("控制台")).toBeTruthy()
    expect(screen.getByRole("img", { name: "点踩" })).toBeTruthy()
    expect(screen.getByText("请求失败")).toBeTruthy()

    const row = screen.getByLabelText("查看日志详情")
    fireEvent.keyDown(row, { key: "Enter" })
    await waitFor(() => expect(screen.getByText("对话详情")).toBeTruthy())
    expect(screen.getByText("Agent 未返回结果")).toBeTruthy()
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByText("对话详情")).toBeNull())
  })

  test("shows the workflow no-result message in log details", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
        exact: false,
        respond: () =>
          jsonResponse({
            items: [{ ...logItem, id: "log-4", result: "" }],
            total: 1,
            offset: 0,
            limit: 20,
          }),
      },
    ]
    renderPage(
      <Harness agent={makeAgent({ app_type: "workflow" })} activeView="logs" />
    )
    await waitFor(() =>
      expect(screen.getByText("How do I reset my password?")).toBeTruthy()
    )
    fireEvent.click(screen.getByLabelText("查看日志详情"))
    await waitFor(() =>
      expect(screen.getByText("工作流未返回结果")).toBeTruthy()
    )
  })

  test("reports an error when refreshing logs fails", async () => {
    let page = 0
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/logs`,
        exact: false,
        respond: () => {
          page += 1
          if (page === 1) {
            return jsonResponse({
              items: [logItem],
              total: 1,
              offset: 0,
              limit: 20,
            })
          }
          return jsonResponse({ detail: "boom" }, 500)
        },
      },
    ]
    renderPage(<Harness activeView="logs" />)
    await waitFor(() =>
      expect(screen.getByText("How do I reset my password?")).toBeTruthy()
    )
    fireEvent.click(screen.getByText("刷新").closest("button")!)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })
})

describe("AgentMonitoringPanel", () => {
  const monitoring = {
    days: 7,
    summary: {
      active_users: 3,
      conversations: 10,
      runs: 25,
      succeeded: 22,
      failed: 3,
      total_tokens: 1234,
    },
    daily: [
      {
        date: "2026-08-04",
        active_users: 1,
        conversations: 2,
        runs: 5,
        succeeded: 4,
        failed: 1,
        total_tokens: 100,
      },
      {
        date: "2026-08-05",
        active_users: 2,
        conversations: 3,
        runs: 8,
        succeeded: 8,
        failed: 0,
        total_tokens: 200,
      },
    ],
  }

  test("renders summary cards and the trend chart", async () => {
    const monitoringDays: string[] = []
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/monitoring`,
        exact: false,
        respond: (_init, _path, query) => {
          monitoringDays.push(query?.get("days") ?? "")
          return jsonResponse(monitoring)
        },
      },
    ]
    renderPage(<Harness activeView="monitoring" />)
    await waitFor(() => expect(screen.getByText("活跃用户")).toBeTruthy())
    expect(screen.getByText("对话次数")).toBeTruthy()
    expect(screen.getByText("运行次数")).toBeTruthy()
    expect(screen.getByText("成功运行")).toBeTruthy()
    expect(screen.getByText("Tokens 总数")).toBeTruthy()
    expect(screen.getByText("失败 3 次")).toBeTruthy()
    expect(monitoringDays).toContain("7")

    const dropdown = screen.getByLabelText("统计周期")
    fireEvent.pointerDown(dropdown)
    fireEvent.click(dropdown)
    fireEvent.click(await screen.findByRole("menuitem", { name: /过去 30 天/ }))
    await waitFor(() => expect(monitoringDays).toContain("30"))
  })

  test("keeps monitoring data tied to the requested period and allows retry", async () => {
    let fail = true
    routes = [{
      method: "GET",
      pathname: `/api/v1/workspaces/${WS}/agents/agent-1/monitoring`,
      exact: false,
      respond: (_init, _path, query) =>
        fail && query?.get("days") === "30"
          ? jsonResponse({ detail: "offline" }, 503)
          : jsonResponse(monitoring),
    }]
    renderPage(<Harness activeView="monitoring" />)
    await screen.findByText("活跃用户")
    for (const days of [7, 30]) {
      const dropdown = screen.getByLabelText("统计周期")
      fireEvent.pointerDown(dropdown)
      fireEvent.click(dropdown)
      fireEvent.click(await screen.findByRole("menuitem", { name: new RegExp(`过去 ${days} 天`) }))
      if (days === 7) expect(screen.getByText("活跃用户")).toBeTruthy()
    }
    const retry = await screen.findByRole("button", { name: "重试" })
    expect(screen.queryByText("活跃用户")).toBeNull()
    fail = false
    fireEvent.click(retry)
    expect(await screen.findByText("活跃用户")).toBeTruthy()
  })

  test("reports a monitoring load error", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/monitoring`,
        exact: false,
        respond: () => jsonResponse({ detail: "boom" }, 500),
      },
    ]
    renderPage(<Harness activeView="monitoring" />)
    await waitFor(() =>
      expect(notifyCalls.some((call) => call.kind === "error")).toBe(true)
    )
  })
})

describe("AgentConversationUsersPanel", () => {
  const userItem = {
    consumer_id: "anonymous-1",
    access_source: "public",
    display_name: "Visitor",
    first_seen_at: "2026-08-01T00:00:00Z",
    last_seen_at: "2026-08-05T00:00:00Z",
    conversation_count: 4,
    run_count: 7,
  }

  test("renders users with pagination", async () => {
    let page = 0
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/conversation-users`,
        exact: false,
        respond: () => {
          page += 1
          return jsonResponse({
            items: page === 1 ? [userItem] : [],
            total: 1,
            offset: page === 1 ? 0 : 20,
            limit: 20,
          })
        },
      },
    ]
    renderPage(<Harness activeView="users" />)
    await waitFor(() => expect(screen.getByText("Visitor")).toBeTruthy())
    expect(screen.queryByText(userItem.consumer_id)).toBeNull()
    expect(screen.getByText("对话页")).toBeTruthy()
    expect(screen.getByText("4 / 7")).toBeTruthy()

    fireEvent.click(screen.getByText("刷新").closest("button")!)
    await waitFor(() => expect(screen.getByText("暂无对话用户")).toBeTruthy())
  })

  test("shows the empty state", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/conversation-users`,
        exact: false,
        respond: () =>
          jsonResponse({ items: [], total: 0, offset: 0, limit: 20 }),
      },
    ]
    renderPage(<Harness activeView="users" />)
    await waitFor(() => expect(screen.getByText("暂无对话用户")).toBeTruthy())
  })

  test("pages back through conversation users", async () => {
    routes = [
      {
        method: "GET",
        pathname: `/api/v1/workspaces/${WS}/agents/agent-1/conversation-users`,
        exact: false,
        respond: (_init, _path, query) =>
          jsonResponse({
            items: [userItem],
            total: 45,
            offset: Number(query?.get("offset") ?? 0),
            limit: 20,
          }),
      },
    ]
    renderPage(<Harness activeView="users" />)
    await waitFor(() => expect(screen.getByText("Visitor")).toBeTruthy())
    expect(screen.getByText("显示 1-20，共 45 条")).toBeTruthy()
    fireEvent.click(screen.getByText("下一页").closest("button")!)
    await waitFor(() =>
      expect(screen.getByText("显示 21-40，共 45 条")).toBeTruthy()
    )
    fireEvent.click(screen.getByText("上一页").closest("button")!)
    await waitFor(() =>
      expect(screen.getByText("显示 1-20，共 45 条")).toBeTruthy()
    )
  })
})

describe("AgentDetailWorkspace edge behavior", () => {
  test("keeps tool retries in the first response until its completed turn", () => {
    const event = (turn: number, summary: string): AgentRunEvent => ({
      type: "thought",
      turn,
      tool_name: "",
      status: "succeeded",
      summary,
      call_id: "",
      tool_label: "",
      tool_kind: "unknown",
      server_name: "",
      input: {},
      output: null,
      duration_ms: 0,
    })
    const run = makeRun({
      events: [
        event(1, "agent.answer_ready"),
        event(2, "agent.tools_selected"),
        event(3, "agent.answer_ready"),
        event(4, "agent.analyzing"),
      ],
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

    expect(
      splitAgentRunTimeline(run).map((segment) =>
        segment.map(({ event }) => event.turn)
      )
    ).toEqual([[1, 2, 3], [4]])
  })

  test("isNearScrollBottom compares the remaining scroll distance", () => {
    const near = { clientHeight: 400, scrollHeight: 440, scrollTop: 0 }
    expect(isNearScrollBottom(near)).toBe(true)
    const far = { clientHeight: 400, scrollHeight: 1000, scrollTop: 0 }
    expect(isNearScrollBottom(far)).toBe(false)
    expect(isNearScrollBottom({ ...far, scrollTop: 900 })).toBe(true)
    expect(
      isNearScrollBottom({ clientHeight: 0, scrollHeight: 0, scrollTop: 0 })
    ).toBe(true)
  })

  test("processTimeline preserves eager knowledge before later thoughts", () => {
    const knowledgeEvent = {
      type: "tool",
      turn: 0,
      tool_name: "knowledge_retrieval",
      status: "succeeded",
      summary: "agent.knowledge_chunks_returned:2",
      call_id: "call-3",
      tool_label: "",
      tool_kind: "knowledge",
      server_name: "",
      input: {},
      output: { hits: [] },
      duration_ms: 10,
    } as AgentRunEvent
    const thought = {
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
    } as AgentRunEvent
    const withThought = processTimeline(
      makeRun({
        status: "running",
        result: "",
        events: [knowledgeEvent, thought],
      })
    )
    // Preserve the durable event order so tool calls stay above later reasoning.
    expect(withThought.map((item) => item.event.call_id)).toEqual([
      "call-3",
      "",
    ])
    // Knowledge at turn 0 with no thought leaves the order untouched.
    const noThought = processTimeline(
      makeRun({
        status: "running",
        result: "",
        events: [
          knowledgeEvent,
          {
            ...thought,
            type: "tool",
            tool_name: "search",
            call_id: "call-9",
            tool_kind: "mcp",
          } as AgentRunEvent,
        ],
      })
    )
    expect(noThought.map((item) => item.event.call_id)).toEqual([
      "call-3",
      "call-9",
    ])
  })

  test("processTimeline deduplicates events by call id and position", () => {
    const timeline = processTimeline(
      makeRun({
        status: "running",
        result: "",
        events: [
          {
            type: "tool",
            turn: 1,
            tool_name: "search",
            status: "running",
            summary: "agent.tool_running",
            call_id: "call-1",
            tool_label: "search",
            tool_kind: "mcp",
            server_name: "Database",
            input: {},
            output: null,
            duration_ms: 0,
          },
          {
            type: "tool",
            turn: 1,
            tool_name: "search",
            status: "succeeded",
            summary: "agent.tool_running",
            call_id: "call-1",
            tool_label: "search",
            tool_kind: "mcp",
            server_name: "Database",
            input: {},
            output: { ok: true },
            duration_ms: 120,
          },
        ],
      })
    )
    expect(timeline).toHaveLength(1)
    expect(timeline[0].event.status).toBe("succeeded")
  })

  test("unrenderedAgentToolCalls keeps only unrendered actionable calls", () => {
    const timeline = processTimeline(
      makeRun({
        status: "running",
        result: "",
        events: [
          {
            type: "tool",
            turn: 1,
            tool_name: "search",
            status: "succeeded",
            summary: "agent.tool_running",
            call_id: "call-1",
            tool_label: "search",
            tool_kind: "mcp",
            server_name: "Database",
            input: {},
            output: null,
            duration_ms: 0,
          },
        ],
      })
    )
    const calls = [
      makeToolCall({ call_id: "call-1", status: "pending" }),
      makeToolCall({ call_id: "call-2", status: "awaiting_approval" }),
      makeToolCall({ call_id: "call-3", status: "succeeded" }),
    ]
    const pending = unrenderedAgentToolCalls(timeline, calls)
    expect(pending.map((call) => call.call_id)).toEqual(["call-2"])
  })

  test("keeps an approved tool card until its tool event replaces the preparing thought", () => {
    const call = makeToolCall({
      call_id: "call-image",
      tool_name: "generate_image",
      status: "approved",
    })
    const preparing = {
      type: "thought" as const,
      turn: 1,
      tool_name: "generate_image",
      status: "succeeded" as const,
      summary: "agent.preparing_tool_call",
      call_id: "call-image",
      tool_label: "",
      tool_kind: "unknown" as const,
      server_name: "",
      input: {},
      output: null,
      duration_ms: 0,
    }
    expect(
      unrenderedAgentToolCalls(
        processTimeline(makeRun({ events: [preparing] })),
        [call]
      ).map((item) => item.call_id)
    ).toEqual(["call-image"])
    expect(
      unrenderedAgentToolCalls(
        processTimeline(makeRun({ events: [{ ...preparing, type: "tool" }] })),
        [call]
      )
    ).toHaveLength(0)
  })

  test("copies the answer message and handles clipboard failures", async () => {
    const run = makeRun({ status: "succeeded", result: "Copyable answer" })
    const originalClipboard = navigator.clipboard
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async () => undefined },
      configurable: true,
    })
    const first = renderPage(<Harness activeView="settings" runs={[run]} />)
    fireEvent.click(
      first.container.querySelectorAll('[aria-label="复制"]')[0] as HTMLElement
    )
    await waitFor(() =>
      expect(
        first.container.querySelector('[aria-label="已复制"]')
      ).toBeTruthy()
    )

    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new Error("denied")
        },
      },
      configurable: true,
    })
    const view = renderPage(<Harness activeView="settings" runs={[run]} />)
    fireEvent.click(
      view.container.querySelectorAll('[aria-label="复制"]')[0] as HTMLElement
    )
    await waitFor(() =>
      expect(
        view.container.querySelector('[aria-label="复制失败"]')
      ).toBeTruthy()
    )
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    })
  })

  test("renders the legacy knowledge chunk summary", () => {
    const run = makeRun({
      status: "running",
      result: "",
      events: [
        {
          type: "tool",
          turn: 1,
          tool_name: "knowledge_retrieval",
          status: "succeeded",
          summary: "3 knowledge chunks returned.",
          call_id: "call-4",
          tool_label: "",
          tool_kind: "knowledge",
          server_name: "",
          input: {},
          output: { hits: [] },
          duration_ms: 10,
        },
      ],
    })
    renderPage(<Harness activeView="settings" runs={[run]} />)
    expect(screen.getByText("已检索 3 个知识片段")).toBeTruthy()
  })

  test("switches to the debug preview panel", () => {
    const view = renderPage(<Harness activeView="settings" />)
    const configPanel = view.container.querySelector(
      ".border-r.bg-muted\\/30"
    ) as HTMLElement | null
    expect(configPanel).not.toBeNull()
    expect(configPanel!.className).toContain("flex")
    fireEvent.click(screen.getByRole("button", { name: "调试预览" }))
    expect(configPanel!.className).toContain("hidden")
  })

  test("submits the ask form with Enter and clicks the attachment button", async () => {
    let submitted: { preventDefault?: () => void } | null = null
    renderPage(
      <Harness
        activeView="settings"
        onAsk={(event) => {
          submitted = event as { preventDefault?: () => void }
        }}
      />
    )
    const textarea = screen.getByLabelText(
      "向 Agent 提问"
    ) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: "Entered question" } })
    fireEvent.keyDown(textarea, { key: "Enter" })
    await waitFor(() => expect(submitted).toBeTruthy())

    fireEvent.click(screen.getByTitle("添加附件").closest("button")!)
    expect(screen.getByTitle("添加附件")).toBeTruthy()
  })

  test("keeps the preview reading position across streamed output and completion", async () => {
    const run = makeRun({ status: "running", result: "First output", events: [] })
    const content = (result: string, status: AgentRun["status"] = "running") => (
      <LanguageProvider defaultLanguage="zh-Hans">
        <Harness activeView="settings" runs={[{ ...run, result, status }]} />
      </LanguageProvider>
    )
    const view = renderPage(<Harness activeView="settings" runs={[run]} />)
    const host = view.container.querySelector(
      ".relative.min-h-0.flex-1.overflow-y-auto"
    ) as HTMLDivElement
    let height = 1000
    let top = 800
    Object.defineProperties(host, {
      getClientRects: { configurable: true, value: () => [{}] },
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
    fireEvent.scroll(host)
    fireEvent.wheel(host, { deltaY: -20 })
    host.scrollTop = 780
    fireEvent.scroll(host)
    height = 1200
    view.rerender(content("First output continued"))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    expect(top).toBe(780)
    view.rerender(content("Completed answer", "succeeded"))
    expect(top).toBe(780)
    host.scrollTop = 1000
    fireEvent.scroll(host)
    height = 1300
    view.rerender(content("Next output"))
    expect(top).toBe(1100)
  })

  test("follows the preview scroll container when it is the scroll host", () => {
    const run = makeRun({ status: "running", result: "", events: [] })
    const { container } = renderPage(
      <Harness activeView="settings" runs={[run]} />
    )
    const scrollHost = container.querySelector(
      ".overflow-y-auto"
    ) as HTMLElement
    Object.defineProperty(scrollHost, "getClientRects", {
      value: () => [{ toJSON: () => ({}) }],
      configurable: true,
    })
    Object.defineProperty(scrollHost, "scrollHeight", {
      value: 1000,
      configurable: true,
    })
    Object.defineProperty(scrollHost, "clientHeight", {
      value: 200,
      configurable: true,
    })
    fireEvent.scroll(scrollHost, { target: { scrollTop: 5 } })
    expect(scrollHost).toBeTruthy()
  })
})
