/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"

import {
  AgentConversationUsersPanel,
  AgentLogsPanel,
  AgentOverviewPanel,
} from "@/components/agents/agent-management-panels"
import { UserMemoryPage } from "@/components/agents/agent-memory-page"
import { LanguageProvider, useLanguage } from "@/contexts/language-provider"
import type { Agent, AgentConversationUser, AgentLog } from "@/lib/api/agents"
import type { MemoryProfile, MemoryProject } from "@/lib/api/memories"

import {
  jsonResponse,
  makeSession,
  mockNextLink,
  mockUseSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"

const WS = "ws-1"
const session = makeSession()
mockUseSession(session)
mockNextLink()

const originalMatchMedia = window.matchMedia

function setPhoneMatchMedia(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}

const noopNotify = () => {}

beforeEach(() => {
  session.token = "test-token"
  session.selectedWorkspaceId = WS
  session.isSessionRestored = true
})

afterEach(() => {
  cleanup()
  resetFetch()
  localStorage.clear()
  window.matchMedia = originalMatchMedia
})

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: "agent-1",
    workspace_id: WS,
    name: "Test Agent",
    app_type: "agent",
    description: "desc",
    interaction_config: {
      prologue: "",
      tts_type: "BROWSER",
      file_upload: false,
      file_upload_setting: { file_upload_type: ["document"] },
      user_input_title: "",
    },
    instructions: "Be helpful",
    model_id: "m-1",
    knowledge_base_ids: [],
    tools: [],
    tool_group_count: 0,
    status: "active",
    published: true,
    has_unpublished_changes: false,
    published_by_user_id: "u-1",
    published_at: "2026-08-01T00:00:00Z",
    created_by_user_id: "u-1",
    created_by_name: "Admin",
    created_by_username: "admin",
    can_edit: true,
    created_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    ...overrides,
  }
}

describe("agent-management-panels phone layout, locales & error paths", () => {
  test("AgentLogsPanel renders phone cards with automation source, en/zh-Hant locales, and opens detail dialog", async () => {
    setPhoneMatchMedia(true)
    const logItem: AgentLog = {
      id: "log-1",
      conversation_id: "conv-1",
      question: "Run nightly check",
      result: "All green",
      status: "failed",
      last_error: "Timeout reached",
      access_source: "automation",
      consumer_id: "auto-1",
      display_name: "Nightly Job",
      feedback: "negative",
      model_usage: { total_tokens: 42 },
      created_at: "2026-08-10T01:00:00Z",
    } as unknown as AgentLog

    withFetch(() =>
      jsonResponse({
        items: [
          logItem,
          {
            ...logItem,
            id: "log-2",
            question: "",
            last_error: null,
            display_name: "",
            feedback: "positive",
            access_source: "api",
          },
        ],
        total: 2,
        limit: 20,
        offset: 0,
      })
    )

    const agent = makeAgent()
    function LogsWrapper() {
      const { t } = useLanguage()
      return (
        <AgentLogsPanel
          agent={agent}
          token="tok"
          workspaceId={WS}
          t={t}
          notify={noopNotify}
        />
      )
    }

    render(
      <LanguageProvider defaultLanguage="en">
        <LogsWrapper />
      </LanguageProvider>
    )

    const cards = await screen.findAllByText("Run nightly check")
    const phoneCardBtn = cards
      .map((el) => el.closest("button"))
      .find((btn): btn is HTMLButtonElement => Boolean(btn))
    expect(phoneCardBtn).toBeTruthy()
    expect(screen.getAllByText("Timeout reached").length).toBeGreaterThan(0)
    fireEvent.click(phoneCardBtn!)
    expect(await screen.findByRole("dialog")).toBeTruthy()
    cleanup()

    // Also render in zh-Hant to hit localeFor("zh-Hant")
    render(
      <LanguageProvider defaultLanguage="zh-Hant">
        <LogsWrapper />
      </LanguageProvider>
    )
    expect((await screen.findAllByText("Run nightly check")).length).toBeGreaterThan(0)
  })

  test("AgentConversationUsersPanel renders phone layout and notifies on fetch error", async () => {
    setPhoneMatchMedia(true)
    const userItem: AgentConversationUser = {
      access_source: "automation",
      consumer_id: "auto-consumer",
      display_name: "",
      conversation_count: 3,
      run_count: 9,
      first_seen_at: "2026-08-01T00:00:00Z",
      last_seen_at: "2026-08-10T00:00:00Z",
    }
    let shouldFail = false
    withFetch(() =>
      shouldFail
        ? jsonResponse({ detail: "Users failed" }, 500)
        : jsonResponse({
            items: [
              userItem,
              { ...userItem, consumer_id: "u-2", display_name: "Alice" },
            ],
            total: 2,
            limit: 20,
            offset: 0,
          })
    )

    const notifications: Array<{ kind: string; message: string }> = []
    const notify = (kind: "success" | "error", message: string) => {
      notifications.push({ kind, message })
    }
    const agent = makeAgent()
    function UsersWrapper() {
      const { t } = useLanguage()
      return (
        <AgentConversationUsersPanel
          agent={agent}
          token="tok"
          workspaceId={WS}
          t={t}
          notify={notify}
        />
      )
    }

    renderPage(<UsersWrapper />)
    expect(await screen.findByText("匿名用户")).toBeTruthy()
    expect(screen.getByText("Alice")).toBeTruthy()
    expect(screen.queryByText(userItem.consumer_id)).toBeNull()
    expect(screen.queryByText("u-2")).toBeNull()

    shouldFail = true
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() =>
      expect(notifications.at(-1)).toEqual({
        kind: "error",
        message: "服务暂时不可用，请稍后重试",
      })
    )
  })

  test("shows a persistent failure instead of empty conversation logs", async () => {
    withFetch(() => jsonResponse({}, 503))
    renderPage(<AgentLogsPanel agent={makeAgent()} workspaceId={WS} token="test-token" t={(key) => key} notify={noopNotify} />)
    await screen.findByRole("alert")
    expect(screen.queryByText("暂无对话日志")).toBeNull()
  })

  test("AgentOverviewPanel notifies on revoke API key error", async () => {
    withFetch((url, init) => {
      if (init?.method === "DELETE") {
        return jsonResponse({ detail: "Cannot revoke" }, 500)
      }
      if (url.includes("/api-credentials")) {
        return jsonResponse({
          items: [
            {
              id: "cred-1",
              name: "Prod Key",
              hint: "nf_1234",
              created_at: "2026-08-01T00:00:00Z",
              last_used_at: null,
              revoked_at: null,
            },
          ],
        })
      }
      return jsonResponse({})
    })

    const notifications: Array<{ kind: string; message: string }> = []
    const notify = (kind: "success" | "error", message: string) => {
      notifications.push({ kind, message })
    }
    const agent = makeAgent()
    function OverviewWrapper() {
      const { t } = useLanguage()
      return (
        <AgentOverviewPanel
          agent={agent}
          token="tok"
          workspaceId={WS}
          canViewCredentials
          canManageCredentials
          t={t}
          notify={notify}
        />
      )
    }

    renderPage(<OverviewWrapper />)
    fireEvent.click(screen.getByRole("button", { name: "管理 API Key" }))
    const revokeBtn = await screen.findByRole("button", { name: "撤销" })
    fireEvent.click(revokeBtn)
    const confirmDialog = await screen.findByRole("dialog", { name: "确认操作" })
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "撤销" }))
    await waitFor(() =>
      expect(notifications.at(-1)).toEqual({
        kind: "error",
        message: "服务暂时不可用，请稍后重试",
      })
    )
  })
})

describe("UserMemoryPage uncovered branches", () => {
  const projects: MemoryProject[] = [
    { id: "proj-1", name: "Apollo" } as MemoryProject,
  ]

  function makeProfile(): MemoryProfile {
    return {
      enabled: true,
      automatic: true,
      items: [
        {
          id: "mem-1",
          category: "preference",
          key: "Language",
          content: "Prefer concise replies",
          origin: "manual",
          project_id: "proj-1",
          agent_id: "agent-1",
          agent_name: "Helper",
          access_source: "console",
          source_quote: "Remember I like concise answers",
          source_agent_id: "agent-1",
          source_conversation_id: null,
          expires_at: "2020-01-01T00:00:00Z",
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z",
        },
        {
          id: "mem-2",
          category: "project",
          key: "Milestone",
          content: "Ship Q4",
          origin: "auto",
          project_id: "proj-1",
          agent_id: null,
          agent_name: null,
          access_source: "public",
          source_quote: null,
          source_agent_id: null,
          source_conversation_id: null,
          expires_at: "2099-01-01T00:00:00Z",
          created_at: "2026-08-01T00:00:00Z",
          updated_at: "2026-08-01T00:00:00Z",
        },
      ],
    } as unknown as MemoryProfile
  }

  test("shows login link when unauthenticated", () => {
    session.token = ""
    session.isSessionRestored = true
    renderPage(<UserMemoryPage />)
    expect(screen.getByText("请先登录")).toBeTruthy()
  })

  test("uses cachedState, renders expiry & unavailable source, searches, creates with project/expiry choices, and handles mutation error", async () => {
    withFetch((url, init) => {
      if (url.includes("/projects")) return jsonResponse({ items: projects })
      if (init?.method === "POST" || init?.method === "PUT" || init?.method === "PATCH") {
        return jsonResponse({ detail: "Save failed" }, 500)
      }
      if (url.includes("/interest-topics")) return jsonResponse({ items: [] })
      return jsonResponse(makeProfile())
    })

    const cached = {
      token: session.getToken,
      userId: session.me.user.id,
      workspaceId: WS,
      profile: makeProfile(),
      projects,
    }
    const states: unknown[] = []
    const onStateChange = (next: unknown) => {
      states.push(next)
    }

    renderPage(
      <UserMemoryPage cachedState={cached} onStateChange={onStateChange} />
    )

    // Expired badge, non-expired badge, and console source unavailable text
    expect(await screen.findByText(/已过期/)).toBeTruthy()
    expect(screen.getByText(/到期/)).toBeTruthy()
    expect(screen.getByText("来源对话不可用")).toBeTruthy()
    expect(states.length).toBeGreaterThan(0)

    // Search filters by project name
    const search = screen.getByPlaceholderText(/搜索/)
    fireEvent.change(search, { target: { value: "Apollo" } })
    expect(screen.getByText("Language")).toBeTruthy()
    fireEvent.change(search, { target: { value: "" } })

    // Filter by category "项目记忆" and open create dialog -> hits openCreateDialog project branch
    const group = screen.getByRole("group", { name: "记忆分类" })
    fireEvent.click(within(group).getByRole("button", { name: /项目记忆/ }))
    fireEvent.click(screen.getByRole("button", { name: "添加记忆" }))
    const dialog = await screen.findByRole("dialog", { name: "添加记忆" })
    fireEvent.change(within(dialog).getByLabelText("记忆主题"), {
      target: { value: "New key" },
    })
    fireEvent.change(within(dialog).getByLabelText("记忆内容"), {
      target: { value: "New content" },
    })

    // Switch category from 项目记忆 -> 明确背景, then switch scope Apollo -> 个人记忆 -> Apollo
    const projCatTrigger = within(dialog).getByRole("button", { name: "项目记忆" })
    fireEvent.pointerDown(projCatTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "明确背景" }))

    const scopeTrigger = within(dialog).getByRole("button", { name: "Apollo" })
    fireEvent.pointerDown(scopeTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "个人记忆" }))

    // Switch category back to 项目记忆 to trigger auto-selecting projects[0].id
    const bgCatTrigger = within(dialog).getByRole("button", { name: "明确背景" })
    fireEvent.pointerDown(bgCatTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "项目记忆" }))

    // Re-pick scope Apollo directly
    const apolloTrigger = within(dialog).getByRole("button", { name: "Apollo" })
    fireEvent.pointerDown(apolloTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "Apollo" }))

    // Expiry dropdown -> 30 天, then 长期保留
    const expiryTrigger = within(dialog).getByRole("button", { name: "长期保留" })
    fireEvent.pointerDown(expiryTrigger)
    fireEvent.click(await screen.findByRole("menuitem", { name: "30 天" }))
    const chosenExpiry = within(dialog)
      .getAllByRole("button")
      .find((b) => /\d{4}/.test(b.textContent ?? ""))!
    fireEvent.pointerDown(chosenExpiry)
    fireEvent.click(await screen.findByRole("menuitem", { name: "长期保留" }))

    // Submit fails -> hits mutate catch branch
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    expect(await screen.findByText("服务暂时不可用，请稍后重试")).toBeTruthy()

    // Close dialog via Escape -> hits Dialog onOpenChange
    fireEvent.keyDown(document.body, { key: "Escape" })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  })
})
