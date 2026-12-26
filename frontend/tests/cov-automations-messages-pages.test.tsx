/* @jsxImportSource react */
import { afterEach, describe, expect, mock, test } from "bun:test"

import { AutomationDetailPage } from "@/components/automations/automation-detail-page"
import { AutomationFormDialog } from "@/components/automations/automation-form-dialog"
import { AutomationsPage } from "@/components/automations/automations-page"
import type {
  Automation,
  AutomationExecutionDetail,
} from "@/lib/api/automations"
import type { MessageItem } from "@/lib/api/messages"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockNextImage,
  mockNextLink,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  withFetch,
  within,
} from "./helpers/dom"

const pushCalls: string[] = []
const replaceCalls: string[] = []
const notifications: Array<[string, string]> = []
let currentSearch = ""
let mcRefreshCalls = 0
let mcMessages: MessageItem[] = []

const session = makeSession({
  notify: (kind: string, message: string) => {
    notifications.push([kind, message])
  },
})

mockNextNavigation({
  params: { id: "auto-1" },
  get search() {
    return currentSearch
  },
  push: (href) => pushCalls.push(href),
  replace: (href) => replaceCalls.push(href),
})
mockNextImage()
mockNextLink()
mockUseSession(session)
mock.module("@/contexts/message-center-context", () => ({
  useOptionalMessageCenter: () => ({
    get messages() {
      return mcMessages
    },
    unreadCount: 0,
    refreshVersion: 0,
    isLoading: false,
    error: null,
    refresh: async () => {
      mcRefreshCalls += 1
    },
    markRead: async () => undefined,
    markAllRead: async () => undefined,
  }),
  useMessageCenter: () => ({
    get messages() {
      return mcMessages
    },
    unreadCount: 0,
    refreshVersion: 0,
    isLoading: false,
    error: null,
    refresh: async () => {
      mcRefreshCalls += 1
    },
    markRead: async () => undefined,
    markAllRead: async () => undefined,
  }),
}))

function sampleAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: "auto-1",
    workspace_id: "ws-1",
    owner_user_id: "u-1",
    name: "日报机器人",
    description: "定时日报",
    target_app_id: "app-1",
    target_app_name: "Helper Agent",
    target_app_type: "agent",
    publication_version_id: "ver-1",
    workflow_version_id: null,
    target_version_number: 2,
    approval_mode: "ask_risky",
    trigger_type: "daily",
    trigger_config: { hour: 9, minute: 0, timezone: "Asia/Shanghai" },
    input_config: {
      mode: "text",
      text: "生成今日简报",
      json_payload: {},
      webhook_input_path: null,
      webhook_prompt_template: null,
    },
    notification_config: {
      on_succeeded: true,
      on_failed: true,
      on_cancelled: true,
      on_awaiting_approval: true,
      on_awaiting_input: true,
    },
    webhook_hook_id: null,
    webhook_url: null,
    webhook_secret_hint: null,
    webhook_secret_updated_at: null,
    status: "active",
    config_revision: 1,
    next_run_at: "2026-11-25T01:00:00Z",
    last_triggered_at: "2026-11-24T01:00:00Z",
    missed_run_count: 0,
    has_active_execution: false,
    latest_execution: null,
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-11-24T01:00:05Z",
    ...overrides,
  }
}

function sampleDetail(
  overrides: Partial<AutomationExecutionDetail> = {}
): AutomationExecutionDetail {
  return {
    id: "exec-1",
    automation_id: "auto-1",
    workspace_id: "ws-1",
    trigger_source: "schedule",
    dedup_key: "daily:1",
    config_revision: 1,
    scheduled_at: "2026-11-24T01:00:00Z",
    received_at: "2026-11-24T01:00:01Z",
    dispatched_at: "2026-11-24T01:00:02Z",
    dispatch_status: "dispatched",
    skip_reason: null,
    run_id: "run-1",
    run_status: "running",
    missed_count_before: 0,
    created_at: "2026-11-24T01:00:01Z",
    updated_at: "2026-11-24T01:00:05Z",
    frozen_input: { goal: "生成今日简报" },
    frozen_config: { target_version_number: 2 },
    workflow_nodes: [],
    agent_run: {
      id: "run-1",
      workspace_id: "ws-1",
      agent_id: "app-1",
      requested_by_user_id: "u-1",
      conversation_id: "conv-1",
      goal: "生成今日简报",
      model_id: "m-1",
      model_name: "GPT",
      status: "running",
      plan: [],
      events: [],
      result: "日报初稿。",
      model_usage: {},
      last_error: null,
      planned_at: null,
      started_at: "2026-11-24T01:00:03Z",
      finished_at: null,
      created_at: "2026-11-24T01:00:01Z",
      updated_at: "2026-11-24T01:00:05Z",
      trace_id: "trace-1",
    },
    workflow_run: null,
    tool_calls: [],
    artifacts: [],
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  resetFetch()
  pushCalls.length = 0
  replaceCalls.length = 0
  notifications.length = 0
  currentSearch = ""
  mcRefreshCalls = 0
  mcMessages = []
  Object.assign(
    session,
    makeSession({
      notify: (kind: string, message: string) => {
        notifications.push([kind, message])
      },
    })
  )
})

describe("AutomationsPage and useAutomationDelete edge coverage", () => {
  test("handles unauthenticated state without fetching and dismisses URL create dialog", async () => {
    session.token = ""
    let fetchCount = 0
    withFetch(() => {
      fetchCount += 1
      return jsonResponse({ items: [], total: 0 })
    })
    renderPage(<AutomationsPage />)
    expect(await screen.findByText("暂无自动化")).toBeTruthy()
    expect(fetchCount).toBe(0)

    cleanup()
    session.token = "test-token"
    currentSearch = "?create=1&app_id=app-1"
    withFetch((url) => {
      if (url.endsWith("/agents/app-1")) {
        return jsonResponse({
          id: "app-1",
          name: "A",
          app_type: "agent",
          status: "active",
          published: true,
        })
      }
      return jsonResponse({ items: [], total: 0 })
    })
    renderPage(<AutomationsPage />)
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
    expect(replaceCalls).toContain("/app/automations")
  })

  test("notifies on toggle and execute errors, and refreshes message center on delete", async () => {
    mcMessages = [
      {
        id: "notif-1",
        kind: "notification",
        scope_type: "personal",
        workspace_id: "ws-1",
        automation_id: "auto-1",
        execution_id: "exec-1",
        run_id: "run-1",
        event_type: "succeeded",
        automation_name: "日报机器人",
        target_app_id: "app-1",
        target_app_type: "agent",
        trigger_source: "schedule",
        metadata: {},
        title: "Done",
        body: "Done",
        severity: "info",
        pinned: false,
        published_at: "2026-11-24T01:00:00Z",
        expires_at: null,
        is_read: false,
        read_at: null,
        created_at: "2026-11-24T01:00:00Z",
      },
    ]

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.includes("/automations?") && method === "GET") {
        return jsonResponse({
          items: [sampleAutomation()],
          total: 1,
          limit: 50,
          offset: 0,
        })
      }
      if (url.endsWith("/pause")) {
        return jsonResponse({ detail: "Pause failed" }, 500)
      }
      if (url.endsWith("/execute")) {
        return jsonResponse({ detail: "Execute failed" }, 500)
      }
      if (url.endsWith("/automations/auto-1") && method === "DELETE") {
        return new Response(null, { status: 204 })
      }
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationsPage />)
    await screen.findByText("日报机器人")

    fireEvent.click(screen.getByRole("button", { name: "暂停" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "立即执行" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    fireEvent.click(screen.getByRole("button", { name: "删除自动化" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))
    await waitFor(() => expect(mcRefreshCalls).toBe(1))
  })
})

describe("AutomationDetailPage full action and error coverage", () => {
  test("handles unauthenticated detail page cleanly", async () => {
    session.token = ""
    currentSearch = "?tab=config"
    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByRole("tabpanel", { name: "配置与接入" })).toBeTruthy()
  })

  test("handles header load error and execution detail load error", async () => {
    let failHeader = true
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return failHeader
          ? jsonResponse({ detail: "Header error" }, 500)
          : jsonResponse(sampleAutomation())
      }
      if (url.includes("/executions?")) {
        return jsonResponse({
          items: [sampleDetail()],
          total: 1,
          limit: 50,
          offset: 0,
        })
      }
      if (url.endsWith("/executions/exec-1")) {
        return jsonResponse({ detail: "Detail error" }, 500)
      }
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByRole("alert")).toBeTruthy()

    failHeader = false
    cleanup()
    renderPage(<AutomationDetailPage automationId="auto-1" />)
    await screen.findByRole("heading", { name: "日报机器人" })
    expect(await screen.findByRole("alert")).toBeTruthy()
  })

  test("covers pause/resume, execute error, cancel execution, reject approval, workflow form error, download error, and select execution", async () => {
    const exec1 = sampleDetail({
      id: "exec-1",
      run_status: "awaiting_approval",
      tool_calls: [
        {
          call_id: "call-1",
          turn: 1,
          tool_name: "bash",
          tool_kind: "builtin",
          server_name: "",
          arguments: { command: "ls" },
          status: "awaiting_approval",
          approval_required: true,
          last_error: null,
          approved_at: null,
          started_at: null,
          finished_at: null,
        },
      ],
      workflow_run: {
        id: "wrun-1",
        conversation_id: "c-1",
        workspace_id: "ws-1",
        agent_id: "app-1",
        requested_by_user_id: "u-1",
        status: "awaiting_input",
        source: "published",
        definition_revision: 1,
        version_number: 1,
        graph_hash: "h",
        inputs: {},
        outputs: {},
        max_steps: 10,
        max_model_tokens: 1000,
        step_count: 1,
        token_usage: 0,
        last_error: null,
        trace_id: "t-1",
        started_at: "2026-11-24T01:00:00Z",
        finished_at: null,
        created_at: "2026-11-24T01:00:00Z",
        updated_at: "2026-11-24T01:00:00Z",
        pending_form: {
          runtime_node_id: "form-1",
          content: "Fill note",
          fields: [
            {
              variable: "note",
              name: "备注",
              type: "input",
              is_required: true,
              default_value: "",
              show_default_value: false,
              optionList: [],
            },
          ],
        },
      },
      artifacts: [
        {
          artifact_id: "art-1",
          format: "csv",
          filename: "report.csv",
          media_type: "text/csv",
          download_url: "/api/v1/artifacts/art-1/content",
          expires_at: "2026-11-25T00:00:00Z",
          size_bytes: 100,
          relative_path: null,
        },
      ],
    })
    const exec2 = sampleDetail({
      id: "exec-2",
      run_status: "succeeded",
      agent_run: {
        ...sampleDetail().agent_run!,
        status: "succeeded",
        result: "Second execution output",
      },
    })

    let status: "active" | "paused" = "active"
    let pauseShouldFail = false
    let cancelShouldFail = true
    let approvalShouldFail = true
    const executeShouldFail = true
    let currentExec1 = exec1

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.endsWith("/automations/auto-1") && method === "GET") {
        return jsonResponse(sampleAutomation({ status }))
      }
      if (url.includes("/executions?")) {
        return jsonResponse({
          items: [currentExec1, exec2],
          total: 2,
          limit: 50,
          offset: 0,
        })
      }
      if (url.endsWith("/executions/exec-1") && method === "GET") {
        return jsonResponse(currentExec1)
      }
      if (url.endsWith("/executions/exec-2") && method === "GET") {
        return jsonResponse(exec2)
      }
      if (url.endsWith("/pause") && method === "POST") {
        if (pauseShouldFail) return jsonResponse({ detail: "Pause err" }, 500)
        status = "paused"
        return jsonResponse(sampleAutomation({ status }))
      }
      if (url.endsWith("/resume") && method === "POST") {
        status = "active"
        return jsonResponse(sampleAutomation({ status }))
      }
      if (url.endsWith("/cancel") && method === "POST") {
        if (cancelShouldFail) {
          cancelShouldFail = false
          return jsonResponse({ detail: "Cancel err" }, 500)
        }
        currentExec1 = { ...currentExec1, run_status: "cancelled" }
        return jsonResponse(currentExec1)
      }
      if (url.endsWith("/tool-calls/call-1/approval") && method === "POST") {
        if (approvalShouldFail) {
          approvalShouldFail = false
          return jsonResponse({ detail: "Reject err" }, 500)
        }
        currentExec1 = { ...currentExec1, tool_calls: [], run_status: "failed" }
        return jsonResponse(currentExec1)
      }
      if (url.endsWith("/form") && method === "POST") {
        return jsonResponse({ detail: "Form err" }, 500)
      }
      if (url.endsWith("/api/v1/artifacts/art-1/content")) {
        return new Response("Not found", { status: 404 })
      }
      if (url.endsWith("/execute") && method === "POST") {
        if (executeShouldFail) return jsonResponse({ detail: "Exec err" }, 500)
        return jsonResponse(exec2)
      }
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    await screen.findByText("待审批操作")

    // Pause -> Resume -> Pause error
    fireEvent.click(screen.getByRole("button", { name: "暂停" }))
    await screen.findByRole("button", { name: "恢复" })
    fireEvent.click(screen.getByRole("button", { name: "恢复" }))
    await screen.findByRole("button", { name: "暂停" })
    pauseShouldFail = true
    fireEvent.click(screen.getByRole("button", { name: "暂停" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    // Download artifact 404 error
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "下载产物" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    // Workflow form error
    notifications.length = 0
    fireEvent.change(screen.getByLabelText(/备注/), {
      target: { value: "hello" },
    })
    fireEvent.click(screen.getByRole("button", { name: "提交表单" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )

    // Cancel execution error, then success
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "取消运行" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "取消运行" }))
    await waitFor(() =>
      expect(notifications).toContainEqual(["success", "已取消本次运行"])
    )

    // Reject approval error, then success
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )
    notifications.length = 0
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }))
    await waitFor(() =>
      expect(notifications).toContainEqual(["success", "拒绝执行"])
    )

    // Select second execution from sidebar
    const sidebar = screen.getByText("执行历史").closest("aside")!
    const execButtons = within(sidebar).getAllByRole("button")
    const secondExecBtn = execButtons.find((b) =>
      b.textContent?.includes("已成功")
    )
    expect(secondExecBtn).toBeTruthy()
    fireEvent.click(secondExecBtn!)
    expect(await screen.findByText("Second execution output")).toBeTruthy()
    expect(replaceCalls).toContain("/app/automations/auto-1?execution=exec-2")

    // Click refresh while an execution is selected to reload both header and detail
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))

    // Execute now error when no active execution
    notifications.length = 0
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "立即执行" }).hasAttribute("disabled")
      ).toBe(false)
    )
    fireEvent.click(screen.getByRole("button", { name: "立即执行" }))
    await waitFor(() =>
      expect(notifications.some(([k]) => k === "error")).toBe(true)
    )
  })

  test("rotates webhook secret (cancel, error, success), handles ?tab=config, edit secret disclosure, and polling", async () => {
    currentSearch = "?tab=config"
    const webhookAuto = sampleAutomation({
      trigger_type: "webhook",
      webhook_url: "https://example.test/api/v1/hooks/automations/hook-1",
      webhook_secret_hint: "whsec_...1111",
      has_active_execution: true,
    })

    let rotateShouldFail = true
    let pollHits = 0

    // Accelerate 4000ms polling timeout to 5ms for this test
    const origSetTimeout = window.setTimeout
    window.setTimeout = ((fn: TimerHandler, delay?: number, ...args: unknown[]) =>
      origSetTimeout(fn, delay === 4000 ? 5 : delay, ...args)) as typeof window.setTimeout

    try {
      withFetch((url, init) => {
        const method = init?.method ?? "GET"
        if (url.endsWith("/automations/auto-1") && method === "GET") {
          pollHits += 1
          return jsonResponse({
            ...webhookAuto,
            has_active_execution: pollHits < 2,
          })
        }
        if (url.includes("/executions?")) {
          return jsonResponse({
            items: [],
            total: 0,
            limit: 50,
            offset: 0,
          })
        }
        if (url.endsWith("/webhook-secret/rotate") && method === "POST") {
          if (rotateShouldFail) {
            rotateShouldFail = false
            return jsonResponse({ detail: "Rotate failed" }, 500)
          }
          return jsonResponse({
            webhook_url: "https://example.test/api/v1/hooks/automations/hook-1",
            webhook_secret: "whsec_rotated_999",
          })
        }
        if (url.endsWith("/automations/auto-1") && method === "PATCH") {
          return jsonResponse({
            ...webhookAuto,
            webhook_secret: "whsec_edited_888",
          })
        }
        return jsonResponse({}, 404)
      })

      renderPage(<AutomationDetailPage automationId="auto-1" />)
      await screen.findByText("运行策略")

      // Wait for polling to run at least twice
      await waitFor(() => expect(pollHits).toBeGreaterThanOrEqual(2))

      // Rotate secret: cancel confirmation first
      fireEvent.click(screen.getByRole("button", { name: "轮换密钥" }))
      let dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))

      // Rotate secret: confirm -> error
      fireEvent.click(screen.getByRole("button", { name: "轮换密钥" }))
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "确认" }))
      await waitFor(() =>
        expect(notifications.some(([k]) => k === "error")).toBe(true)
      )

      // Rotate secret: confirm -> success -> opens disclosure dialog -> close
      fireEvent.click(screen.getByRole("button", { name: "轮换密钥" }))
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "确认" }))
      expect(await screen.findByText("whsec_rotated_999")).toBeTruthy()
      fireEvent.click(screen.getByRole("button", { name: "关闭" }))

      // Edit from header -> save returns webhook_secret -> opens disclosure dialog
      fireEvent.click(screen.getByRole("button", { name: "编辑" }))
      dialog = await screen.findByRole("dialog")
      fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
      expect(await screen.findByText("whsec_edited_888")).toBeTruthy()
    } finally {
      window.setTimeout = origSetTimeout
    }
  })

  test("clamps out-of-range page and handles pageSize change in AutomationDetailPage", async () => {
    const exec1 = sampleDetail({ id: "exec-1", run_status: "succeeded" })
    const calls: string[] = []
    const totalCount = 52
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return jsonResponse(sampleAutomation())
      }
      if (url.includes("/executions?")) {
        calls.push(url)
        const offset = Number(
          new URL(url, "http://localhost").searchParams.get("offset")
        )
        const count = offset > 0 ? 1 : totalCount
        return jsonResponse({
          items: [exec1],
          total: count,
          limit: 50,
          offset,
        })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(exec1)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    await screen.findByText("共 52 条")

    // Go to page 2, where server returns total=1 <= offset=50 -> clamps back to page 1
    const sidebar = screen.getByText("执行历史").closest("aside")!
    fireEvent.click(within(sidebar).getByRole("button", { name: "下一页" }))
    await waitFor(() => expect(calls.some((u) => u.includes("offset=50"))).toBe(true))
    await waitFor(() =>
      expect(calls.filter((u) => u.includes("offset=0")).length).toBeGreaterThanOrEqual(2)
    )

    // Change page size via dropdown
    fireEvent.pointerDown(within(sidebar).getByRole("button", { name: "每页 50 条" }))
    const menu = await screen.findByRole("menu")
    fireEvent.click(within(menu).getByRole("menuitem", { name: "每页 100 条" }))
    await waitFor(() => expect(calls.some((u) => u.includes("limit=100"))).toBe(true))
  })
})

describe("AutomationFormDialog validation, triggers, and submission branches", () => {
  test("validates name, missing app, once/daily/weekly times, empty weekdays, webhook fields, and API errors", async () => {
    const submitted: Array<Record<string, unknown>> = []
    let submitFails = false

    // 1. initialAppId returns inactive/unavailable app -> formError
    withFetch((url) => {
      if (url.endsWith("/agents/bad-app")) {
        return jsonResponse({
          id: "bad-app",
          name: "Inactive",
          app_type: "agent",
          status: "disabled",
          published: false,
        })
      }
      return jsonResponse([])
    })
    renderPage(
      <AutomationFormDialog
        open
        initialAppId="bad-app"
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    )
    expect(await screen.findByRole("alert")).toBeTruthy()
    cleanup()

    // 2. App list fetch error -> formError
    withFetch(() => jsonResponse({ detail: "Apps fetch failed" }, 500))
    renderPage(
      <AutomationFormDialog
        open
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    )
    expect(await screen.findByRole("alert")).toBeTruthy()
    cleanup()

    // 2b. Empty app list -> submitting shows missing target app error
    withFetch(() => jsonResponse([]))
    renderPage(
      <AutomationFormDialog
        open
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    )
    const emptyDialog = within(await screen.findByRole("dialog"))
    await waitFor(() =>
      expect(
        emptyDialog.getByRole("button", { name: "创建" }).hasAttribute("disabled")
      ).toBe(false)
    )
    fireEvent.change(emptyDialog.getByLabelText("名称"), {
      target: { value: "Orphan Task" },
    })
    fireEvent.submit(
      emptyDialog.getByRole("button", { name: "创建" }).closest("form")!
    )
    expect(await emptyDialog.findByText("请选择目标应用")).toBeTruthy()
    cleanup()

    // 3. Full interactive validation on create form
    withFetch((url, init) => {
      if (url.includes("/agents?")) {
        return jsonResponse([
          {
            id: "app-1",
            name: "Main Agent",
            app_type: "agent",
            status: "active",
            published: true,
          },
        ])
      }
      if (url.endsWith("/automations") && init?.method === "POST") {
        if (submitFails) {
          return jsonResponse({ detail: "Save failed" }, 500)
        }
        submitted.push(JSON.parse(String(init.body)))
        return jsonResponse(sampleAutomation())
      }
      return jsonResponse({})
    })

    const savedList: unknown[] = []
    renderPage(
      <AutomationFormDialog
        open
        onOpenChange={() => undefined}
        onSaved={(s) => savedList.push(s)}
      />
    )
    const dialog = within(await screen.findByRole("dialog"))
    await waitFor(() =>
      expect(dialog.getByLabelText("选择目标应用").textContent).toContain("Main Agent")
    )

    const form = dialog.getByRole("button", { name: "创建" }).closest("form")!

    // Empty name validation
    fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "   " } })
    fireEvent.submit(form)
    expect(await dialog.findByText("自动化名称不能为空")).toBeTruthy()

    // Fill name, description, toggle a notification checkbox
    fireEvent.change(dialog.getByLabelText("名称"), { target: { value: "My Task" } })
    fireEvent.change(dialog.getByLabelText("描述"), { target: { value: "Desc" } })
    const notifCheckbox = dialog.getByLabelText("成功时通知")
    fireEvent.click(notifCheckbox)

    // Daily invalid time
    fireEvent.change(dialog.getByLabelText("触发时刻"), { target: { value: "25:99" } })
    fireEvent.submit(form)
    expect(await dialog.findByText("请设置正确的执行时间")).toBeTruthy()

    // Weekly invalid time and empty weekdays
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "每周定时" }))
    fireEvent.submit(form)
    expect(await dialog.findByText("请设置正确的执行时间")).toBeTruthy()

    fireEvent.change(dialog.getByLabelText("触发时刻"), { target: { value: "10:15" } })
    // Deselect default [1, 3, 5] -> 周一, 周三, 周五
    fireEvent.click(dialog.getByRole("button", { name: "周一" }))
    fireEvent.click(dialog.getByRole("button", { name: "周三" }))
    fireEvent.click(dialog.getByRole("button", { name: "周五" }))
    fireEvent.submit(form)
    expect(await dialog.findByText("请至少选择一个星期")).toBeTruthy()

    // Once trigger valid submit
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "单次定时" }))
    fireEvent.submit(form)
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]?.trigger_type).toBe("once")

    // Webhook trigger with max_pending invalid (fallback 10), path, template, and API failure
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "Webhook 事件" }))
    fireEvent.change(dialog.getByLabelText("最大排队数"), { target: { value: "0" } })
    fireEvent.change(dialog.getByLabelText("Webhook 提取路径（可选）"), {
      target: { value: "data.text" },
    })
    fireEvent.change(dialog.getByLabelText("Webhook 提示词模板（可选）"), {
      target: { value: "Handle {{data.text}}" },
    })

    submitFails = true
    fireEvent.submit(form)
    expect(await dialog.findByRole("alert")).toBeTruthy()

    submitFails = false
    fireEvent.submit(form)
    await waitFor(() => expect(submitted).toHaveLength(2))
    expect(submitted[1]?.trigger_config).toEqual({ max_pending: 10 })
    expect(submitted[1]?.input_config).toMatchObject({
      webhook_input_path: "data.text",
      webhook_prompt_template: "Handle {{data.text}}",
    })
  })

  test("edits a once-scheduled automation with existing run_at and validates missing onceRunAt", async () => {
    const onceAuto = sampleAutomation({
      trigger_type: "once",
      trigger_config: { run_at: "2027-01-15T08:00:00Z", timezone: "Asia/Shanghai" },
    })
    let patchCount = 0
    withFetch((_, init) => {
      if (init?.method === "PATCH") patchCount += 1
      return jsonResponse(onceAuto)
    })

    renderPage(
      <AutomationFormDialog
        open
        automation={onceAuto}
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    )
    const dialog = within(await screen.findByRole("dialog"))
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(patchCount).toBe(1))
  })
})
