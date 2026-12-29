/* @jsxImportSource react */
import { afterEach, describe, expect, test } from "bun:test"
import { act } from "@testing-library/react"

import { AutomationDetailPage } from "@/components/automations/automation-detail-page"
import { AutomationFormDialog } from "@/components/automations/automation-form-dialog"
import { AutomationsPage } from "@/components/automations/automations-page"
import type {
  Automation,
  AutomationExecutionDetail,
} from "@/lib/api/automations"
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
let currentSearch = ""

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
const session = makeSession()
mockUseSession(session)

function sampleAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: "auto-1",
    workspace_id: "ws-1",
    owner_user_id: "u-1",
    name: "每日日报机器人",
    description: "每天早上生成日报并归档",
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
    latest_execution: {
      id: "exec-1",
      automation_id: "auto-1",
      workspace_id: "ws-1",
      trigger_source: "schedule",
      dedup_key: "daily:1:2026-11-24T01:00:00Z",
      config_revision: 1,
      scheduled_at: "2026-11-24T01:00:00Z",
      received_at: "2026-11-24T01:00:01Z",
      dispatched_at: "2026-11-24T01:00:02Z",
      dispatch_status: "dispatched",
      skip_reason: null,
      run_id: "run-1",
      run_status: "succeeded",
      missed_count_before: 0,
      created_at: "2026-11-24T01:00:01Z",
      updated_at: "2026-11-24T01:00:05Z",
    },
    created_at: "2026-11-20T00:00:00Z",
    updated_at: "2026-11-24T01:00:05Z",
    ...overrides,
  }
}

function sampleExecutionDetail(
  overrides: Partial<AutomationExecutionDetail> = {}
): AutomationExecutionDetail {
  return {
    id: "exec-1",
    automation_id: "auto-1",
    workspace_id: "ws-1",
    trigger_source: "schedule",
    dedup_key: "daily:1:2026-11-24T01:00:00Z",
    config_revision: 1,
    scheduled_at: "2026-11-24T01:00:00Z",
    received_at: "2026-11-24T01:00:01Z",
    dispatched_at: "2026-11-24T01:00:02Z",
    dispatch_status: "dispatched",
    skip_reason: null,
    run_id: "run-1",
    run_status: "awaiting_approval",
    missed_count_before: 2,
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
      status: "awaiting_approval",
      plan: [],
      events: [],
      result: "日报初稿已完成。",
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
    tool_calls: [
      {
        call_id: "call-1",
        turn: 1,
        tool_name: "send_report",
        tool_kind: "builtin",
        server_name: "",
        arguments: { target: "team" },
        status: "awaiting_approval",
        approval_required: true,
        last_error: null,
        approved_at: null,
        started_at: null,
        finished_at: null,
      },
    ],
    artifacts: [
      {
        artifact_id: "art-1",
        format: "csv",
        filename: "daily-report.csv",
        media_type: "text/csv",
        download_url: "/api/v1/artifacts/art-1/content",
        expires_at: "2026-11-25T01:00:00Z",
        size_bytes: 2048,
        relative_path: "reports/daily-report.csv",
      },
    ],
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  resetFetch()
  pushCalls.length = 0
  replaceCalls.length = 0
  currentSearch = ""
  session.selectedWorkspaceId = "ws-1"
})

describe("Automations UI", () => {
  test("explains a missing workspace on both the list and a deep link", () => {
    Object.assign(session, { selectedWorkspaceId: null })
    const list = renderPage(<AutomationsPage />)
    expect(screen.getByRole("status").textContent).toContain("当前没有可用工作空间")
    expect(screen.queryByRole("button", { name: "创建自动化" })).toBeNull()
    list.unmount()
    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(screen.getByRole("status").textContent).toContain("联系管理员加入工作空间")
  })

  test("keeps the automation and its latest execution independently linked on the resource card", async () => {
    const task = sampleAutomation({
      name: "归档通知",
      description: "",
      target_app_type: "workflow",
      target_app_name: "Archive",
      trigger_type: "webhook",
      trigger_config: {},
      next_run_at: null,
    })
    withFetch(() =>
      jsonResponse({ items: [task], total: 1, limit: 50, offset: 0 })
    )
    renderPage(<AutomationsPage />)

    const card = within(await screen.findByRole("article", { name: task.name }))
    expect(
      card.getByRole("link", { name: task.name }).getAttribute("href")
    ).toBe("/app/automations/auto-1")
    expect(card.getByText(/Archive/).textContent).toContain(
      "工作流 · Archive v2"
    )
    expect(card.getByText("Webhook 事件")).toBeTruthy()
    expect(card.queryByText("下次执行时间")).toBeNull()
    expect(card.getByText("已成功").closest("a")?.getAttribute("href")).toBe(
      "/app/automations/auto-1?execution=exec-1"
    )
  })

  test("shows a load error without suggesting the workspace is empty", async () => {
    withFetch(() => jsonResponse({ detail: "Request failed" }, 500))
    renderPage(<AutomationsPage />)
    await screen.findByRole("alert")
    expect(screen.queryByText("暂无自动化")).toBeNull()
    expect(
      screen.getByRole("button", { name: "刷新" }).hasAttribute("disabled")
    ).toBe(false)
  })

  test("localizes skip reasons in the list and execution details", async () => {
    const reason = "Skipped because a previous run is still active."
    const detail = sampleExecutionDetail({
      dispatch_status: "skipped",
      skip_reason: reason,
      run_id: null,
      run_status: null,
      agent_run: null,
      workflow_run: null,
      tool_calls: [],
      artifacts: [],
    })
    const automation = sampleAutomation({
      latest_execution: detail,
      has_active_execution: true,
    })
    withFetch((url) => {
      if (url.endsWith("/automations?limit=50&offset=0")) {
        return jsonResponse({
          items: [automation],
          total: 1,
          limit: 50,
          offset: 0,
        })
      }
      if (url.endsWith("/automations/auto-1")) return jsonResponse(automation)
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      return jsonResponse([])
    })
    renderPage(<AutomationsPage />)
    expect(await screen.findByText("上一次任务尚未结束，本次已跳过")).toBeTruthy()
    expect(screen.queryByText(reason)).toBeNull()
    const execute = screen.getByRole("button", { name: "立即执行" })
    expect(execute.hasAttribute("disabled")).toBe(true)
    expect(execute.getAttribute("aria-description")).toBe(
      "该自动化已有未完成的任务"
    )
    const remove = screen.getByRole("button", { name: "删除自动化" })
    expect(remove.hasAttribute("disabled")).toBe(true)
    expect(remove.getAttribute("aria-description")).toContain("未完成")

    cleanup()
    currentSearch = "?execution=exec-1"
    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(
      await screen.findAllByText("上一次任务尚未结束，本次已跳过")
    ).toHaveLength(2)
    expect(screen.queryByText(reason)).toBeNull()
  })

  test("keeps prior automations manageable after the Agent's publication scope changes", async () => {
    const task = sampleAutomation({
      publication_scope: "workspace",
      publication_scope_changed: true,
      trigger_type: "webhook",
      webhook_url: "https://example.test/api/v1/hooks/automations/old-hook",
    })
    withFetch((url) => {
      if (url.includes("/automations?"))
        return jsonResponse({ items: [task], total: 1, limit: 50, offset: 0 })
      if (url.endsWith("/automations/auto-1"))
        return jsonResponse({ ...task, status: "paused" })
      if (url.includes("/executions?"))
        return jsonResponse({ items: [], total: 0, limit: 50, offset: 0 })
      return jsonResponse({}, 404)
    })
    const disabled = (name: string) =>
      screen.getByRole("button", { name }).hasAttribute("disabled")
    renderPage(<AutomationsPage />)
    await screen.findByText(/Agent 的发布范围已变更/)
    expect(disabled("立即执行")).toBe(true)
    expect(disabled("编辑")).toBe(true)
    expect(disabled("暂停")).toBe(false)
    expect(disabled("删除自动化")).toBe(false)

    cleanup()
    renderPage(<AutomationDetailPage automationId="auto-1" />)
    await screen.findByText(/Agent 的发布范围已变更/)
    expect(disabled("立即执行")).toBe(true)
    expect(disabled("编辑")).toBe(true)
    expect(disabled("恢复")).toBe(true)
    expect(disabled("删除自动化")).toBe(false)
    fireEvent.click(screen.getByRole("tab", { name: "配置与接入" }))
    expect(disabled("编辑配置")).toBe(true)
    expect(screen.queryByText("Webhook URL")).toBeNull()
    expect(screen.queryByText("轮换密钥")).toBeNull()
    expect(screen.queryByText(/old-hook/)).toBeNull()
  })

  test("blocks manual execution until a paused automation is resumed", async () => {
    const initial = sampleAutomation()
    let pausedState = initial
    let executions = 0

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.endsWith("/automations?limit=50&offset=0") && method === "GET") {
        return jsonResponse({
          items: [pausedState],
          total: 1,
          limit: 50,
          offset: 0,
        })
      }
      if (url.endsWith("/automations/auto-1/pause") && method === "POST") {
        pausedState = { ...pausedState, status: "paused" }
        return jsonResponse(pausedState)
      }
      if (url.endsWith("/automations/auto-1/resume") && method === "POST") {
        pausedState = initial
        return jsonResponse(pausedState)
      }
      if (url.endsWith("/automations/auto-1/execute") && method === "POST") {
        executions++
        return jsonResponse(sampleExecutionDetail({ id: "exec-now" }))
      }
      return jsonResponse({ detail: `Unhandled ${method} ${url}` }, 404)
    })

    renderPage(<AutomationsPage />)

    expect(await screen.findByText("每日日报机器人")).toBeTruthy()
    const app = screen.getByText(/Helper Agent/)
    expect(app.textContent).toBe("Agent · Helper Agent")
    expect(app.title).toBe("Agent · Helper Agent")
    expect(screen.getByText("每天定时")).toBeTruthy()
    expect(screen.getByText("已启用")).toBeTruthy()
    expect(screen.getByText("下次执行时间")).toBeTruthy()
    expect(screen.getByText("已成功")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "暂停" }))
    await waitFor(() => expect(screen.getByText("已暂停")).toBeTruthy())
    expect(screen.queryByText("下次执行时间")).toBeNull()
    expect(screen.getByText("每天定时 · 09:00")).toBeTruthy()

    const execute = screen.getByRole("button", { name: "立即执行" })
    expect(execute.hasAttribute("disabled")).toBe(true)
    expect(execute.getAttribute("aria-description")).toBe(
      "自动化已暂停，请恢复后再执行"
    )
    fireEvent.click(execute)
    expect(executions).toBe(0)
    fireEvent.click(screen.getByRole("button", { name: "恢复" }))
    await waitFor(() => expect(execute.hasAttribute("disabled")).toBe(false))
    fireEvent.click(execute)
    await waitFor(() =>
      expect(pushCalls).toContain("/app/automations/auto-1?execution=exec-now")
    )
    expect(executions).toBe(1)
  })

  test("shows a loading status on first load and keeps results during refresh", async () => {
    const initial = Promise.withResolvers<Response>()
    const refresh = Promise.withResolvers<Response>()
    let requests = 0
    withFetch(() => (++requests === 1 ? initial.promise : refresh.promise))
    renderPage(<AutomationsPage />)
    const title = screen.getByRole("heading", { level: 1, name: "自动化" })
    expect(title.classList.contains("text-2xl")).toBe(true)
    expect(title.closest("header")?.parentElement?.className).not.toMatch(
      /max-w-6xl|px-\d|py-\d/
    )
    expect(screen.getByRole("status").textContent).toContain("正在加载")
    expect(screen.queryByText("暂无自动化")).toBeNull()
    initial.resolve(
      jsonResponse({
        items: [sampleAutomation()],
        total: 1,
        limit: 50,
        offset: 0,
      })
    )
    await screen.findByText("每日日报机器人")
    expect(screen.queryByRole("status")).toBeNull()

    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() => expect(requests).toBe(2))
    expect(screen.getByText("每日日报机器人")).toBeTruthy()
    expect(screen.queryByRole("status")).toBeNull()
    refresh.resolve(jsonResponse({ items: [], total: 0, limit: 50, offset: 0 }))
    await screen.findByText("暂无自动化")
  })

  test("waits for the full detail header before placing the execution history", async () => {
    const header = Promise.withResolvers<Response>()
    withFetch((url) =>
      url.endsWith("/automations/auto-1")
        ? header.promise
        : jsonResponse({ items: [], total: 0, limit: 50, offset: 0 })
    )
    renderPage(<AutomationDetailPage />)
    expect(screen.getByRole("status").textContent).toContain("正在加载")
    expect(screen.queryByRole("heading", { name: "执行历史" })).toBeNull()
    header.resolve(jsonResponse(sampleAutomation()))
    await screen.findByRole("heading", { name: "每日日报机器人" })
    expect(screen.getByRole("heading", { name: "执行历史" })).toBeTruthy()
  })

  test("keeps the refresh button named when its text is hidden", async () => {
    withFetch(() => jsonResponse({ items: [], total: 0, limit: 50, offset: 0 }))
    renderPage(<AutomationsPage />)
    const refresh = screen.getByRole("button", { name: "刷新" })
    await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(false))
    expect(refresh.getAttribute("aria-label")).toBe("刷新")
  })

  test("fits the page size menu to its trigger and applies the selected limit", async () => {
    const requests: string[] = []
    withFetch((url) => {
      requests.push(url)
      return jsonResponse({ items: [sampleAutomation()], total: 1 })
    })
    renderPage(<AutomationsPage />)
    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "每页 50 条" })
    )
    const menu = await screen.findByRole("menu")
    expect(menu.classList.contains("min-w-56")).toBe(false)
    expect(menu.className).toContain("--radix-dropdown-menu-trigger-width")
    fireEvent.click(within(menu).getByRole("menuitem", { name: "每页 100 条" }))
    await waitFor(() =>
      expect(requests.at(-1)).toContain("/automations?limit=100&offset=0")
    )
  })

  test("confirms the selected automation and returns from an empty last page", async () => {
    const deleted: string[] = []
    withFetch((url, init) => {
      if (init?.method === "DELETE") {
        deleted.push(url)
        return new Response(null, { status: 204 })
      }
      const offset = Number(
        new URL(url, "http://localhost").searchParams.get("offset")
      )
      const item = offset
        ? sampleAutomation({ id: "last", name: "月报", status: "paused" })
        : sampleAutomation()
      return jsonResponse({
        items: offset && deleted.length ? [] : [item],
        total: 51 - deleted.length,
        limit: 50,
        offset,
      })
    })
    renderPage(<AutomationsPage />)
    await screen.findByText("每日日报机器人")
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("月报")
    const remove = screen.getByRole("button", { name: "删除自动化" })
    fireEvent.click(remove)
    const dialog = await screen.findByRole("dialog", { name: "删除自动化" })
    expect(within(dialog).getByText(/月报/).textContent).toContain("执行记录")
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
    expect(deleted).toEqual([])

    fireEvent.click(remove)
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "删除",
      })
    )
    await screen.findByText("每日日报机器人")
    expect(deleted).toEqual(["/api/v1/workspaces/ws-1/automations/last"])
    expect(screen.queryByText("月报")).toBeNull()
    expect(
      screen.getByRole("button", { name: "下一页" }).hasAttribute("disabled")
    ).toBe(true)
  })

  test("returns to the list only after deleting a completed automation", async () => {
    const result = Promise.withResolvers<Response>()
    const cancelled = sampleExecutionDetail({
      dispatch_status: "pending_dispatch",
      run_status: "cancelled",
      agent_run: null,
      tool_calls: [],
    })
    let requested = false
    withFetch((url, init) => {
      if (url.endsWith("/automations/auto-1")) {
        if (init?.method === "DELETE") {
          requested = true
          return result.promise
        }
        return jsonResponse(sampleAutomation({ status: "completed" }))
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(cancelled)
      return jsonResponse({
        items: [cancelled],
        total: 1,
        limit: 50,
        offset: 0,
      })
    })
    renderPage(<AutomationDetailPage />)
    await waitFor(() => expect(screen.getAllByText("已取消")).toHaveLength(2))
    expect(screen.queryByText("待派发")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "删除自动化" }))
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))
    await waitFor(() => expect(requested).toBe(true))
    expect(replaceCalls).toEqual([])
    expect(
      screen.getByRole("button", { name: "立即执行" }).hasAttribute("disabled")
    ).toBe(true)
    await act(async () => result.resolve(new Response(null, { status: 204 })))
    await waitFor(() => expect(replaceCalls).toEqual(["/app/automations"]))
  })

  test("keeps the automation and refreshes when a run starts during deletion", async () => {
    let active = false
    withFetch((_url, init) => {
      if (init?.method === "DELETE") {
        active = true
        return jsonResponse(
          {
            detail:
              "An active execution is already running for this automation.",
          },
          409
        )
      }
      return jsonResponse({
        items: [sampleAutomation({ has_active_execution: active })],
        total: 1,
        offset: 0,
        limit: 50,
      })
    })
    renderPage(<AutomationsPage />)
    const remove = await screen.findByRole("button", { name: "删除自动化" })
    fireEvent.click(remove)
    const dialog = await screen.findByRole("dialog")
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }))
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "立即执行" })
          .hasAttribute("disabled")
      ).toBe(true)
    )
    expect(screen.getByText("每日日报机器人")).toBeTruthy()
    expect(remove.hasAttribute("disabled")).toBe(true)
  })

  test("creates from the list with only an active published app and a text prompt", async () => {
    const submitted: Array<Record<string, unknown>> = []
    const app = {
      id: "app-1",
      name: "Helper Agent",
      app_type: "agent",
      published: true,
      status: "active",
      current_published_version_id: "ver-1",
    }
    withFetch((url, init) => {
      if (url.includes("/agents?")) {
        return jsonResponse([
          app,
          { ...app, id: "draft", name: "Draft", published: false },
          { ...app, id: "disabled", name: "Disabled", status: "inactive" },
          { ...app, id: "wf-1", name: "Daily report", app_type: "workflow" },
        ])
      }
      if (url.endsWith("/automations") && init?.method === "POST") {
        submitted.push(JSON.parse(String(init.body)))
        return jsonResponse(sampleAutomation())
      }
      return jsonResponse({ items: [], total: 0, limit: 50, offset: 0 })
    })
    renderPage(<AutomationsPage />)
    fireEvent.click(screen.getAllByRole("button", { name: "创建自动化" })[0])
    const dialog = within(await screen.findByRole("dialog"))
    expect(
      dialog.queryAllByText(/^(发布版本|输入模式|JSON 载荷)$/).length
    ).toBe(0)
    const picker = dialog.getByLabelText("选择目标应用")
    await waitFor(() => expect(picker.textContent).toContain("Helper Agent"))
    fireEvent.pointerDown(picker)
    const workflow = await screen.findByRole("menuitem", {
      name: /Daily report/,
    })
    expect(screen.getAllByRole("menuitem")).toHaveLength(2)
    fireEvent.click(workflow)
    fireEvent.change(dialog.getByLabelText("名称"), {
      target: { value: "日报" },
    })
    fireEvent.change(dialog.getByLabelText("任务提示词"), {
      target: { value: "总结今天的进度" },
    })
    fireEvent.click(dialog.getByRole("button", { name: "创建" }))
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).toMatchObject({
      target_app_id: "wf-1",
      input_config: { mode: "text", text: "总结今天的进度" },
    })
    expect(submitted[0]).not.toHaveProperty("publication_version_id")
    expect(submitted[0]).not.toHaveProperty("workflow_version_id")
    expect(submitted[0].input_config).not.toHaveProperty("json_payload")
  })

  test("schedules a personal mailbox draft without publishing or enabling webhooks", async () => {
    const mail = {
      id: "mail-1",
      name: "早间简报",
      app_type: "agent",
      can_edit: true,
      status: "active",
      published: false,
      is_personal_mailbox: true,
    }
    const submitted: Array<Record<string, unknown>> = []
    withFetch((url, init) => {
      if (url.includes("/agents?"))
        return jsonResponse([
          mail,
          { ...mail, id: "disabled", status: "disabled" },
          { ...mail, id: "draft", is_personal_mailbox: false },
          { ...mail, id: "readonly", can_edit: false },
          {
            ...mail,
            id: "published",
            name: "Published",
            published: true,
            is_personal_mailbox: false,
          },
        ])
      if (url.endsWith("/automations") && init?.method === "POST") {
        submitted.push(JSON.parse(String(init.body)))
        return jsonResponse(sampleAutomation({ is_personal_mailbox: true }))
      }
      return jsonResponse({ items: [], total: 0 })
    })
    renderPage(<AutomationsPage />)
    fireEvent.click(screen.getAllByRole("button", { name: "创建自动化" })[0])
    const dialog = within(await screen.findByRole("dialog"))
    const picker = dialog.getByLabelText("选择目标应用")
    await waitFor(() => expect(picker.textContent).toContain("Published"))
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Webhook 事件" })
    )
    fireEvent.pointerDown(picker)
    const item = await screen.findByRole("menuitem", {
      name: "早间简报（个人邮箱）",
    })
    expect(screen.getAllByRole("menuitem")).toHaveLength(2)
    fireEvent.click(item)
    expect(dialog.getByText(/仅本人可用/)).toBeTruthy()
    expect(dialog.getByLabelText("触发方式").textContent).toContain("每天定时")
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    const daily = await screen.findByRole("menuitem", { name: "每天定时" })
    expect(screen.queryByRole("menuitem", { name: "Webhook 事件" })).toBeNull()
    fireEvent.click(daily)
    fireEvent.change(dialog.getByLabelText("名称"), {
      target: { value: "每天读信" },
    })
    fireEvent.change(dialog.getByLabelText("任务提示词"), {
      target: { value: "总结未读邮件" },
    })
    fireEvent.click(dialog.getByRole("button", { name: "创建" }))
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).toMatchObject({
      target_app_id: "mail-1",
      trigger_type: "daily",
      approval_mode: "ask_risky",
      input_config: { mode: "text", text: "总结未读邮件" },
    })
    expect(submitted[0]).not.toHaveProperty("publication_version_id")
  })

  test("only offers owned private versions and limits them to schedules", async () => {
    const app = {
      app_type: "agent",
      status: "active",
      published: true,
      can_edit: true,
      publication_scope: "private",
    }
    withFetch((url) =>
      url.includes("/agents?")
        ? jsonResponse([
            { ...app, id: "private", name: "Mine" },
            { ...app, id: "shared", name: "Shared", can_edit: false },
            {
              ...app,
              id: "workspace",
              name: "Workspace",
              is_personal_mailbox: true,
              publication_scope: "workspace",
            },
          ])
        : jsonResponse({ items: [], total: 0 })
    )
    renderPage(<AutomationsPage />)
    fireEvent.click(screen.getAllByRole("button", { name: "创建自动化" })[0])
    const dialog = within(await screen.findByRole("dialog"))
    const picker = dialog.getByLabelText("选择目标应用")
    await waitFor(() => expect(picker.textContent).toContain("Mine（私有）"))
    expect(dialog.getByText(/私有 Agent 仅可由本人/)).toBeTruthy()
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    const daily = await screen.findByRole("menuitem", { name: "每天定时" })
    expect(screen.queryByRole("menuitem", { name: "Webhook 事件" })).toBeNull()
    fireEvent.click(daily)
    fireEvent.pointerDown(picker)
    const other = await screen.findByRole("menuitem", { name: /Workspace/ })
    expect(screen.queryByRole("menuitem", { name: /Shared/ })).toBeNull()
    fireEvent.click(other)
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    expect(await screen.findByRole("menuitem", { name: "Webhook 事件" })).toBeTruthy()
  })

  test("uses the published integration scope when switching from webhook to a member Agent", async () => {
    const app = {
      app_type: "agent",
      status: "active",
      published: true,
      publication_scope: "workspace",
      can_edit: false,
    }
    withFetch(() =>
      jsonResponse([
        { ...app, id: "plain", name: "Plain", has_published_integrations: false },
        {
          ...app,
          id: "personal",
          name: "Personal",
          has_published_integrations: true,
        },
      ])
    )
    renderPage(
      <AutomationFormDialog
        open
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    )
    const dialog = within(await screen.findByRole("dialog"))
    const picker = dialog.getByLabelText("选择目标应用")
    await waitFor(() => expect(picker.textContent).toContain("Plain"))
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    fireEvent.click(await screen.findByRole("menuitem", { name: "Webhook 事件" }))
    fireEvent.pointerDown(picker)
    fireEvent.click(await screen.findByRole("menuitem", { name: /Personal/ }))
    expect(dialog.getByText(/请先在已发布的 Agent 对话中授权/)).toBeTruthy()
    expect(dialog.getByLabelText("触发方式").textContent).toContain("每天定时")
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    await screen.findByRole("menuitem", { name: "每天定时" })
    expect(screen.queryByRole("menuitem", { name: "Webhook 事件" })).toBeNull()
  })

  test("disallows webhooks for a schedule pinned to a member’s integration grants", async () => {
    renderPage(
      <AutomationFormDialog
        open
        automation={sampleAutomation({
          publication_scope: "workspace",
          has_personal_integrations: true,
        })}
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    )
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByText(/使用个人集成的 Agent 不支持 Webhook/)).toBeTruthy()
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    await screen.findByRole("menuitem", { name: "每天定时" })
    expect(screen.queryByRole("menuitem", { name: "Webhook 事件" })).toBeNull()
  })

  test("disallows webhooks when editing a published private Agent task", async () => {
    renderPage(
      <AutomationFormDialog
        open
        automation={sampleAutomation({ publication_scope: "private" })}
        onOpenChange={() => undefined}
        onSaved={() => undefined}
      />
    )
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByText(/私有 Agent 仅可由本人/)).toBeTruthy()
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    await screen.findByRole("menuitem", { name: "每天定时" })
    expect(screen.queryByRole("menuitem", { name: "Webhook 事件" })).toBeNull()
  })

  test("keeps private snapshots labeled and schedule-only when viewing or editing", async () => {
    const task = sampleAutomation({
      is_personal_mailbox: true,
      publication_scope: null,
    })
    const detail = sampleExecutionDetail({
      frozen_input: { goal: "总结未读邮件" },
    })
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) return jsonResponse(task)
      if (url.includes("/executions?"))
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })
    renderPage(<AutomationDetailPage />)
    expect(await screen.findByText("个人快照")).toBeTruthy()
    expect(screen.queryByText(/已发布版本/)).toBeNull()
    expect(
      within(screen.getByRole("banner")).getByText(/Helper Agent 个人快照/)
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "配置与接入" }))
    expect(
      screen.getByText(/Helper Agent 个人快照/, { selector: "a span" })
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "编辑配置" }))
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByText(/仅本人可用/)).toBeTruthy()
    fireEvent.pointerDown(dialog.getByLabelText("触发方式"))
    await screen.findByRole("menuitem", { name: "每天定时" })
    expect(screen.queryByRole("menuitem", { name: "Webhook 事件" })).toBeNull()
  })

  test("uses the linked workflow directly and discloses the one-time webhook secret", async () => {
    currentSearch = "?create=1&app_id=wf-1"
    let createdBody: Record<string, unknown> | null = null

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (url.endsWith("/agents/wf-1"))
        return jsonResponse({
          id: "wf-1",
          status: "active",
          app_type: "workflow",
          published: true,
        })
      if (url.endsWith("/automations?limit=50&offset=0")) {
        return jsonResponse({ items: [], total: 0, limit: 50, offset: 0 })
      }
      if (url.endsWith("/workspaces/ws-1/automations") && method === "POST") {
        createdBody = JSON.parse(String(init?.body ?? "{}"))
        return jsonResponse({
          ...sampleAutomation({
            id: "auto-hook",
            name: String(createdBody?.name ?? "Webhook Task"),
            trigger_type: "webhook",
            webhook_hook_id: "hook-1",
            webhook_url: "https://example.test/api/v1/hooks/automations/hook-1",
            webhook_secret_hint: "whsec_...1234",
          }),
          webhook_secret: "whsec_secret_once_9999",
        })
      }
      return jsonResponse({ items: [], total: 0 }, 200)
    })

    renderPage(<AutomationsPage />)

    const dialog = await screen.findByRole("dialog")
    fireEvent.change(within(dialog).getByLabelText("名称"), {
      target: { value: "GitHub Push Webhook" },
    })

    fireEvent.pointerDown(within(dialog).getByLabelText("触发方式"))
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Webhook 事件" })
    )

    fireEvent.change(within(dialog).getByLabelText("任务提示词"), {
      target: { value: "总结本次事件" },
    })

    expect(
      within(dialog).queryAllByText(/^(目标应用|发布版本|输入模式)$/).length
    ).toBe(0)

    fireEvent.click(within(dialog).getByRole("button", { name: "创建" }))

    await waitFor(() => expect(createdBody).not.toBeNull())
    const submitted = createdBody as Record<string, unknown> | null
    expect(submitted?.target_app_id).toBe("wf-1")
    expect(submitted).not.toHaveProperty("publication_version_id")
    expect(submitted).not.toHaveProperty("workflow_version_id")
    expect(submitted?.trigger_type).toBe("webhook")

    expect(await screen.findByText("whsec_secret_once_9999")).toBeTruthy()
  })

  test("renders execution detail, approves pending tool call, submits workflow form, and downloads artifact with Bearer auth", async () => {
    currentSearch = "?execution=exec-1"
    const detail = sampleExecutionDetail({
      agent_run: null,
      workflow_nodes: [
        {
          id: "n1",
          node_id: "start",
          node_type: "start",
          node_title: "收集日报",
          status: "succeeded",
          duration_ms: 120,
        },
        {
          id: "n2",
          node_id: "node-form-1",
          node_type: "form-node",
          node_title: "确认环境",
          status: "awaiting_input",
          duration_ms: null,
        },
      ],
      workflow_run: {
        id: "wrun-1",
        conversation_id: "conv-1",
        workspace_id: "ws-1",
        agent_id: "app-2",
        requested_by_user_id: "u-1",
        status: "awaiting_input",
        source: "published",
        definition_revision: 1,
        version_number: 1,
        graph_hash: "h",
        inputs: {},
        outputs: {},
        max_steps: 20,
        max_model_tokens: 4000,
        step_count: 1,
        token_usage: 0,
        last_error: null,
        trace_id: "trace-w",
        started_at: "2026-11-24T01:00:03Z",
        finished_at: null,
        created_at: "2026-11-24T01:00:01Z",
        updated_at: "2026-11-24T01:00:05Z",
        pending_form: {
          runtime_node_id: "node-form-1",
          content: "请补充审批备注",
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
    })
    let currentDetail = detail
    const approvalRequests: boolean[] = []
    const formPayloads: Array<Record<string, unknown>> = []
    let artifactAuthHeader: string | null = null

    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    URL.createObjectURL = () => "blob:mock-url"
    URL.revokeObjectURL = () => undefined

    try {
      withFetch((url, init) => {
        const method = init?.method ?? "GET"
        if (
          url.endsWith("/workspaces/ws-1/automations/auto-1") &&
          method === "GET"
        ) {
          return jsonResponse(
            sampleAutomation({
              trigger_type: "webhook",
              webhook_url:
                "https://example.test/api/v1/hooks/automations/hook-1",
              webhook_secret_hint: "whsec_...1234",
            })
          )
        }
        if (
          url.includes(
            "/workspaces/ws-1/automations/auto-1/executions?limit=50"
          )
        ) {
          return jsonResponse({
            items: [currentDetail],
            total: 1,
            limit: 50,
            offset: 0,
          })
        }
        if (
          url.endsWith(
            "/workspaces/ws-1/automations/auto-1/executions/exec-1"
          ) &&
          method === "GET"
        ) {
          return jsonResponse(currentDetail)
        }
        if (url.endsWith("/tool-calls/call-1/approval") && method === "POST") {
          const parsed = JSON.parse(String(init?.body ?? "{}"))
          approvalRequests.push(Boolean(parsed.approve))
          currentDetail = {
            ...detail,
            run_status: "awaiting_input",
            tool_calls: [
              {
                ...detail.tool_calls[0]!,
                status: "succeeded",
              },
            ],
          }
          return jsonResponse(currentDetail)
        }
        if (url.endsWith("/executions/exec-1/form") && method === "POST") {
          formPayloads.push(JSON.parse(String(init?.body ?? "{}")))
          currentDetail = sampleExecutionDetail({
            run_status: "succeeded",
            tool_calls: [],
            workflow_run: null,
          })
          return jsonResponse(currentDetail)
        }
        if (url.endsWith("/api/v1/artifacts/art-1/content")) {
          const headers = new Headers(init?.headers)
          artifactAuthHeader = headers.get("Authorization")
          return new Response("col1,col2\n1,2\n", {
            status: 200,
            headers: { "Content-Type": "text/csv" },
          })
        }
        return jsonResponse({ detail: `Unhandled ${method} ${url}` }, 404)
      })

      renderPage(<AutomationDetailPage />)

      expect(await screen.findByText("停机恢复跳过 2 次过期调度")).toBeTruthy()
      expect(screen.getByText("daily-report.csv")).toBeTruthy()
      expect(screen.queryByText("whsec_...1234")).toBeNull()
      expect(screen.queryByText("任务正在执行中")).toBeNull()
      fireEvent.click(screen.getByRole("tab", { name: /执行过程/ }))
      const nodes = within(screen.getByRole("list", { name: "节点执行记录" }))
      expect(nodes.getByText("收集日报")).toBeTruthy()
      expect(nodes.getByText("120 毫秒")).toBeTruthy()
      expect(nodes.getByText("确认环境")).toBeTruthy()
      expect(nodes.getByText("等待填写表单")).toBeTruthy()
      fireEvent.click(screen.getByRole("tab", { name: "结果与产物" }))

      fireEvent.click(screen.getByRole("button", { name: "批准并执行" }))
      await waitFor(() =>
        expect(screen.getAllByText("等待填写表单")).toHaveLength(2)
      )
      expect(approvalRequests).toEqual([true])
      expect(screen.queryByText("任务正在执行中")).toBeNull()

      fireEvent.change(screen.getByLabelText(/备注/), {
        target: { value: "同意继续" },
      })
      fireEvent.click(screen.getByRole("button", { name: "提交表单" }))
      await waitFor(() => expect(screen.getAllByText("已成功")).toHaveLength(2))
      expect(formPayloads).toEqual([
        { runtime_node_id: "node-form-1", form_data: { note: "同意继续" } },
      ])

      fireEvent.click(screen.getByRole("button", { name: "下载产物" }))
      await waitFor(() => expect(artifactAuthHeader).toBe("Bearer test-token"))
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })
  test("preserves Sunday as ISO weekday seven when editing a weekly schedule", async () => {
    const automation = sampleAutomation({
      trigger_type: "weekly",
      trigger_config: { weekdays: [7], hour: 9, minute: 0 },
    })
    const submitted: Array<Record<string, unknown>> = []
    withFetch((url, init) => {
      if (url.includes("/automations?") && (init?.method ?? "GET") === "GET") {
        return jsonResponse({
          items: [automation],
          total: 1,
          limit: 50,
          offset: 0,
        })
      }
      if (url.endsWith("/automations/auto-1") && init?.method === "PATCH") {
        submitted.push(JSON.parse(String(init.body)))
        return jsonResponse(automation)
      }
      return jsonResponse({}, 404)
    })
    renderPage(<AutomationsPage />)
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }))
    const dialog = await screen.findByRole("dialog")
    expect(
      within(dialog)
        .getByRole("button", { name: "周日" })
        .getAttribute("aria-pressed")
    ).toBe("true")
    fireEvent.click(within(dialog).getByRole("button", { name: "周一" }))
    expect(
      within(dialog).queryAllByText(/^(目标应用|发布版本|输入模式)$/).length
    ).toBe(0)
    fireEvent.change(within(dialog).getByLabelText("任务提示词"), {
      target: { value: "更新简报" },
    })
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }))
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0]).not.toHaveProperty("target_app_id")
    expect(submitted[0]).not.toHaveProperty("publication_version_id")
    expect(submitted[0]).not.toHaveProperty("workflow_version_id")
    expect(submitted[0].input_config).toMatchObject({
      mode: "text",
      text: "更新简报",
    })
    expect(
      (submitted[0].trigger_config as { weekdays: number[] }).weekdays
    ).toEqual([1, 7])
  })

  test("keeps legacy workflow input when editing without a JSON editor", async () => {
    const automation = sampleAutomation({
      target_app_type: "workflow",
      publication_version_id: null,
      workflow_version_id: "wf-ver-1",
      input_config: {
        mode: "json",
        text: "",
        json_payload: { region: "华东", filters: [1, 2] },
        webhook_input_path: null,
        webhook_prompt_template: null,
      },
    })
    const submitted: Array<Record<string, unknown>> = []
    withFetch((_, init) => {
      if (init?.method === "PATCH")
        submitted.push(JSON.parse(String(init.body)))
      return jsonResponse(automation)
    })
    renderPage(
      <AutomationFormDialog
        open
        automation={automation}
        onOpenChange={() => {}}
        onSaved={() => {}}
      />
    )
    const dialog = within(await screen.findByRole("dialog"))
    expect(
      dialog.queryAllByText(/^(输入模式|结构化 JSON|JSON 载荷)$/).length
    ).toBe(0)
    fireEvent.change(dialog.getByLabelText("名称"), {
      target: { value: "周报" },
    })
    fireEvent.click(dialog.getByRole("button", { name: "保存" }))
    await waitFor(() => expect(submitted).toHaveLength(1))
    expect(submitted[0].input_config).toEqual(automation.input_config)
    expect(submitted[0]).not.toHaveProperty("workflow_version_id")
  })

  test("switches between executions and configuration tabs without losing selection", async () => {
    currentSearch = "?execution=exec-1"
    const detail = sampleExecutionDetail()
    const automation = sampleAutomation({
      trigger_type: "webhook",
      webhook_url: "https://example.test/api/v1/hooks/automations/hook-1",
      webhook_secret_hint: "whsec_...1234",
      input_config: {
        mode: "text",
        text: "总结本次推送变更",
        json_payload: {},
        webhook_input_path: "data.message",
        webhook_prompt_template: "请分析：{{data.message}}",
      },
    })

    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) return jsonResponse(automation)
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByText("日报初稿已完成。")).toBeTruthy()
    expect(screen.queryByText("Webhook URL")).toBeNull()
    expect(screen.queryByText("轮换密钥")).toBeNull()

    const config = screen.getByRole("tab", { name: "配置与接入" })
    expect(config.tabIndex).toBe(-1)
    fireEvent.keyDown(screen.getByRole("tab", { name: /执行记录/ }), { key: "ArrowRight" })
    expect(document.activeElement === config).toBe(true)
    expect(config.tabIndex).toBe(0)
    expect(await screen.findByText("运行策略")).toBeTruthy()
    expect(screen.getByText("Webhook URL")).toBeTruthy()
    expect(screen.getByRole("button", { name: "轮换密钥" })).toBeTruthy()
    expect(screen.getByText("按策略自动执行")).toBeTruthy()
    expect(screen.getByText("总结本次推送变更")).toBeTruthy()
    expect(screen.getByText(/hmac\.new/)).toBeTruthy()

    fireEvent.click(screen.getByRole("tab", { name: /执行记录/ }))
    expect(await screen.findByText("日报初稿已完成。")).toBeTruthy()
  })

  test("switches inspector sub-tabs to show expandable tool call inputs and errors", async () => {
    currentSearch = "?execution=exec-1"
    const detail = sampleExecutionDetail({
      run_status: "failed",
      agent_run: {
        ...sampleExecutionDetail().agent_run!,
        status: "failed",
        events: [1, 2].map((turn) => ({
          type: "tool",
          turn,
          call_id: `read-${turn}`,
          tool_name: "read_tool_result",
          tool_kind: "builtin",
          tool_label: "",
          server_name: "",
          status: "succeeded",
          summary: "Stored Tool result read.",
          input: { result_id: "result-1" },
          output: `page-${turn}`,
          duration_ms: 20,
        })),
      },
      tool_calls: [
        {
          call_id: "call-fail-1",
          turn: 1,
          tool_name: "bash",
          tool_kind: "builtin",
          server_name: "",
          arguments: { command: "cat report.txt" },
          status: "failed",
          approval_required: false,
          last_error: "Tool invocation deadline expired.",
          approved_at: null,
          started_at: "2026-11-24T01:00:03Z",
          finished_at: "2026-11-24T01:00:04Z",
        },
      ],
    })
    const automation = sampleAutomation()

    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) return jsonResponse(automation)
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByText("日报初稿已完成。")).toBeTruthy()

    fireEvent.click(screen.getByRole("tab", { name: /执行过程/ }))
    const toolRowTrigger = await screen.findByRole("button", {
      name: /运行命令/,
    })
    fireEvent.click(screen.getByText("读取工具结果 × 2"))
    expect(screen.getByText("page-1")).toBeTruthy()
    expect(screen.getByText("page-2")).toBeTruthy()
    fireEvent.click(toolRowTrigger)
    expect(await screen.findByText(/工具执行已超时/)).toBeTruthy()
    expect(screen.getByText(/cat report\.txt/)).toBeTruthy()
  })

  test("shows the current schedule separately from the selected run's input and version", async () => {
    const detail = sampleExecutionDetail({
      frozen_input: { goal: "旧版周报", json_payload: { region: "华东" } },
      frozen_config: { target_version_number: 1 },
      agent_run: null,
    })
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1"))
        return jsonResponse(sampleAutomation())
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })
    renderPage(<AutomationDetailPage />)
    expect(await screen.findByText("待审批操作")).toBeTruthy()
    const header = screen.getByRole("banner")
    expect(within(header).getByText(/Helper Agent v2/)).toBeTruthy()
    expect(within(header).getByText(/每天定时.*09:00/)).toBeTruthy()
    expect(within(header).getByText(/下次执行.*09:00/)).toBeTruthy()
    expect(screen.queryByText("任务正在执行中")).toBeNull()
    expect(
      screen.getByRole("button", { name: "立即执行" }).hasAttribute("disabled")
    ).toBe(true)
    expect(screen.getByRole("button", { name: "复制运行 ID" })).toBeTruthy()
    expect(screen.queryByText(/Run: run-1/)).toBeNull()
    const summary = screen.getByText("本次执行输入").closest("summary")!
    expect(summary.closest("details")?.open).toBe(false)
    fireEvent.click(summary)
    expect(screen.getByText("旧版周报")).toBeTruthy()
    expect(screen.getByText("已发布版本 v1")).toBeTruthy()
    expect(screen.getByText(/华东/)).toBeTruthy()
  })

  test("keeps paused and off-page active runs from being triggered again", async () => {
    let paused = true
    let active = false
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return jsonResponse(
          sampleAutomation({
            status: paused ? "paused" : "active",
            has_active_execution: active,
          })
        )
      }
      if (url.includes("/executions?")) {
        return jsonResponse({
          items: [],
          total: 0,
          limit: 50,
          offset: 0,
        })
      }
      return jsonResponse({}, 404)
    })
    renderPage(<AutomationDetailPage />)
    const execute = await screen.findByRole("button", { name: "立即执行" })
    expect(execute.hasAttribute("disabled")).toBe(true)
    const remove = screen.getByRole("button", { name: "删除自动化" })
    expect(remove.hasAttribute("disabled")).toBe(false)
    paused = false
    active = true
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await screen.findByRole("button", { name: "暂停" })
    expect(execute.hasAttribute("disabled")).toBe(true)
    expect(remove.hasAttribute("disabled")).toBe(true)
    active = false
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() => expect(execute.hasAttribute("disabled")).toBe(false))
    expect(remove.hasAttribute("disabled")).toBe(false)
  })

  test("filters the entire history before pagination and selects a matching record", async () => {
    const okExec = {
      ...sampleExecutionDetail({
        id: "exec-ok",
        run_status: "succeeded",
        scheduled_at: "2026-11-24T01:00:00Z",
      }),
    }
    const approvalExec = {
      ...sampleExecutionDetail({
        id: "exec-wait",
        run_status: "awaiting_approval",
        scheduled_at: "2026-11-24T02:00:00Z",
      }),
    }
    const failedExec = {
      ...sampleExecutionDetail({
        id: "exec-fail",
        run_status: "failed",
        scheduled_at: "2026-11-24T03:00:00Z",
      }),
    }

    const queries: string[] = []
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return jsonResponse(sampleAutomation({ has_active_execution: true }))
      }
      if (url.includes("/executions?")) {
        const params = new URL(url, "http://localhost").searchParams
        const filter = params.get("filter") ?? "all"
        const offset = Number(params.get("offset"))
        queries.push(`${filter}:${offset}`)
        const items =
          filter === "needs_action"
            ? [approvalExec]
            : filter === "failed" || offset
              ? [failedExec]
              : [okExec]
        return jsonResponse({
          items,
          counts: { all: 52, needs_action: 1, failed: 1 },
          total: filter === "all" ? 52 : 1,
          limit: 50,
          offset,
        })
      }
      if (url.endsWith("/executions/exec-ok")) return jsonResponse(okExec)
      if (url.endsWith("/executions/exec-wait"))
        return jsonResponse(approvalExec)
      if (url.endsWith("/executions/exec-fail")) return jsonResponse(failedExec)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    await screen.findByText("共 52 条")
    const sidebar = screen.getByText("执行历史").closest("aside")!
    expect(within(sidebar).getByText("已成功")).toBeTruthy()
    expect(
      within(sidebar).getByRole("button", { name: /待处理 1/ })
    ).toBeTruthy()
    fireEvent.click(within(sidebar).getByRole("button", { name: "下一页" }))
    await within(sidebar).findByText("已失败")

    fireEvent.click(within(sidebar).getByRole("button", { name: /待处理/ }))
    expect(await within(sidebar).findByText("待审批")).toBeTruthy()
    await waitFor(() => expect(screen.getAllByText("待审批")).toHaveLength(2))
    expect(within(sidebar).getByText("共 1 条")).toBeTruthy()
    expect(
      within(sidebar)
        .getByRole("button", { name: "下一页" })
        .hasAttribute("disabled")
    ).toBe(true)
    expect(within(sidebar).queryByText("已成功")).toBeNull()
    expect(within(sidebar).queryByText("已失败")).toBeNull()

    fireEvent.click(within(sidebar).getByRole("button", { name: /^失败/ }))
    expect(await within(sidebar).findByText("已失败")).toBeTruthy()
    expect(within(sidebar).queryByText("待审批")).toBeNull()

    fireEvent.click(within(sidebar).getByRole("button", { name: "全部" }))
    expect(await within(sidebar).findByText("已成功")).toBeTruthy()
    await waitFor(() => expect(screen.getAllByText("已成功")).toHaveLength(2))
    expect(queries).toEqual([
      "all:0",
      "all:50",
      "needs_action:0",
      "failed:0",
      "all:0",
    ])
  })

  test("keeps the new filter and selection when an approval finishes later", async () => {
    const approval = Promise.withResolvers<Response>()
    const pending = sampleExecutionDetail()
    const failed = sampleExecutionDetail({
      id: "failed",
      run_status: "failed",
      agent_run: null,
      tool_calls: [],
      artifacts: [],
      frozen_input: { goal: "检查失败的周报" },
    })
    const filters: string[] = []
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1"))
        return jsonResponse(sampleAutomation())
      if (url.includes("/executions?")) {
        const filter =
          new URL(url, "http://localhost").searchParams.get("filter") ?? "all"
        filters.push(filter)
        const items = filter === "failed" ? [failed] : [pending, failed]
        return jsonResponse({
          items,
          total: items.length,
          offset: 0,
          limit: 50,
        })
      }
      if (url.endsWith("/executions/failed")) return jsonResponse(failed)
      if (url.endsWith("/executions/exec-1")) return jsonResponse(pending)
      if (url.endsWith("/approval")) return approval.promise
      return jsonResponse({}, 404)
    })
    renderPage(<AutomationDetailPage />)
    fireEvent.click(await screen.findByRole("button", { name: "批准并执行" }))
    fireEvent.click(screen.getByRole("button", { name: "失败" }))
    await screen.findByText("检查失败的周报")
    await act(async () => {
      approval.resolve(
        jsonResponse({ ...pending, run_status: "running", tool_calls: [] })
      )
    })
    await waitFor(() => expect(filters).toEqual(["all", "failed", "failed"]))
    expect(screen.getByText("检查失败的周报")).toBeTruthy()
  })

  test("ignores stale history and returns to the new run after manual execution", async () => {
    const late = Promise.withResolvers<Response>()
    let pending = false
    let created = false
    const active = sampleExecutionDetail({
      id: "manual",
      run_status: "running",
      agent_run: null,
      tool_calls: [],
      artifacts: [],
    })
    const page = {
      items: [],
      total: 0,
      limit: 50,
      offset: 0,
    }
    withFetch((url) => {
      if (url.endsWith("/automations/auto-1"))
        return jsonResponse(sampleAutomation({ has_active_execution: created }))
      if (url.includes("filter=needs_action")) {
        pending = true
        return late.promise
      }
      if (url.includes("filter=failed")) return jsonResponse(page)
      if (url.includes("/executions?")) {
        return jsonResponse(
          created ? { ...page, items: [active], total: 1 } : page
        )
      }
      if (url.endsWith("/execute")) {
        created = true
        return jsonResponse(active)
      }
      if (url.endsWith("/executions/manual")) return jsonResponse(active)
      return jsonResponse({}, 404)
    })
    renderPage(<AutomationDetailPage />)
    await screen.findByText("暂无执行记录")
    fireEvent.click(screen.getByRole("button", { name: "待处理" }))
    await waitFor(() => expect(pending).toBe(true))
    fireEvent.click(screen.getByRole("button", { name: "失败" }))
    await screen.findByText("没有符合条件的执行记录")
    await act(async () => {
      late.resolve(
        jsonResponse({
          ...page,
          items: [sampleExecutionDetail()],
          total: 1,
        })
      )
    })
    fireEvent.click(screen.getByRole("button", { name: "立即执行" }))
    await screen.findByText("任务正在执行中")
    await waitFor(() => expect(screen.getAllByText("运行中")).toHaveLength(2))
    expect(
      screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")
    ).toBe("true")
    expect(replaceCalls).toContain("/app/automations/auto-1?execution=manual")
  })

  test("renders preview button alongside download button for previewable artifacts", async () => {
    currentSearch = "?execution=exec-1"
    const detail = sampleExecutionDetail({
      artifacts: [
        {
          artifact_id: "11111111-1111-4111-8111-111111111111",
          format: "pdf",
          filename: "briefing.pdf",
          media_type: "application/pdf",
          download_url:
            "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/content",
          expires_at: "2026-11-25T01:00:00Z",
          size_bytes: 4096,
          relative_path: "reports/briefing.pdf",
        },
        {
          artifact_id: "22222222-2222-4222-8222-222222222222",
          format: "md",
          filename: "notes.md",
          media_type: "text/markdown; charset=utf-8",
          download_url:
            "/api/v1/artifacts/22222222-2222-4222-8222-222222222222/content",
          expires_at: "2026-11-25T01:00:00Z",
          size_bytes: 128,
          relative_path: "reports/notes.md",
        },
      ],
    })

    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return jsonResponse(sampleAutomation())
      }
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByText("briefing.pdf")).toBeTruthy()
    expect(screen.getByText("notes.md")).toBeTruthy()
    expect(
      document.querySelector('use[href="/file-icons.svg#text"]')
    ).toBeTruthy()
    expect(
      document.querySelector('use[href="/file-icons.svg#pdf"]')
    ).toBeTruthy()
    expect(screen.getAllByRole("button", { name: "预览" })).toHaveLength(2)
    expect(screen.getAllByRole("button", { name: "下载产物" })).toHaveLength(2)
  })

  test("renders clickable markdown, inline-code, bare URLs, and quick-jump project link cards", async () => {
    currentSearch = "?execution=exec-1"
    const base = sampleExecutionDetail()
    const detail = sampleExecutionDetail({
      agent_run: {
        ...base.agent_run!,
        result: [
          "### 今日热门项目",
          "- [awesome-agent](https://github.com/acme/awesome-agent) —— 开源 Agent 框架",
          "- 代码地址：`https://github.com/acme/runtime-kit`",
          "- 官方文档见 https://docs.acme.dev/guide/start。",
        ].join("\n"),
      },
    })

    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return jsonResponse(sampleAutomation())
      }
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByText("相关链接")).toBeTruthy()

    const links = screen.getAllByRole("link", { name: /awesome-agent/i })
    expect(links.length).toBeGreaterThanOrEqual(2)
    for (const anchor of links) {
      expect(anchor.getAttribute("href")).toBe(
        "https://github.com/acme/awesome-agent"
      )
      expect(anchor.getAttribute("target")).toBe("_blank")
    }

    const runtimeLinks = screen.getAllByRole("link", { name: /runtime-kit/i })
    expect(runtimeLinks.length).toBeGreaterThanOrEqual(2)
    expect(runtimeLinks[0]!.getAttribute("href")).toBe(
      "https://github.com/acme/runtime-kit"
    )

    const docLinks = screen.getAllByRole("link", {
      name: /docs\.acme\.dev\/guide\/start/i,
    })
    expect(docLinks.length).toBeGreaterThanOrEqual(2)
    expect(docLinks[0]!.getAttribute("href")).toBe(
      "https://docs.acme.dev/guide/start"
    )
  })

  test("upgrades plain-text domain citations when matching URLs exist in run events", async () => {
    currentSearch = "?execution=exec-1"
    const base = sampleExecutionDetail()
    const detail = sampleExecutionDetail({
      agent_run: {
        ...base.agent_run!,
        result:
          "- Google 发布 Gemini 4 Neon，定位为前沿级智能（blog.google）。\n- 未检索到的站点（unknown.example）保持原文。",
        events: [
          {
            type: "tool",
            turn: 1,
            tool_name: "tavily_search",
            status: "succeeded",
            summary: "搜索网页",
            call_id: "call-search-1",
            tool_label: "搜索网页",
            tool_kind: "builtin",
            server_name: "",
            input: { query: "Gemini 4 Neon" },
            output: {
              results: [
                {
                  title: "Gemini 4 Neon Announcement",
                  url: "https://blog.google/technology/ai/gemini-4-neon/",
                },
              ],
            },
            duration_ms: 320,
          },
        ],
      },
    })

    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return jsonResponse(sampleAutomation())
      }
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByText("相关链接")).toBeTruthy()

    const blogLinks = screen.getAllByRole("link", { name: /blog\.google/i })
    expect(blogLinks.length).toBeGreaterThanOrEqual(2)
    expect(blogLinks[0]!.getAttribute("href")).toBe(
      "https://blog.google/technology/ai/gemini-4-neon/"
    )
    expect(screen.queryByRole("link", { name: /unknown\.example/i })).toBeNull()
  })

  test("makes GitHub-style owner/repo project names directly clickable without matching non-repo pairs", async () => {
    currentSearch = "?execution=exec-1"
    const base = sampleExecutionDetail()
    const detail = sampleExecutionDetail({
      agent_run: {
        ...base.agent_run!,
        result: [
          "- **dream-num/univer** — TypeScript, 31.1k star。",
          "- **GoogleChrome/modern-web-guidance-src** — TypeScript, 9.9k。",
          "- **meta/astryx** — TypeScript, 31.8k。",
          "- **acme/demo-app** — 自托管项目。",
          "- 交互模式支持 **UI/UX** 与 **Agent/Workflow** 协同。",
        ].join("\n"),
        events: [
          {
            type: "tool",
            turn: 1,
            tool_name: "tavily_search",
            status: "succeeded",
            summary: "搜索网页",
            call_id: "call-repo-1",
            tool_label: "搜索网页",
            tool_kind: "builtin",
            server_name: "",
            input: { query: "acme demo-app" },
            output: {
              results: [
                {
                  title: "acme/demo-app",
                  url: "https://gitlab.com/acme/demo-app",
                },
              ],
            },
            duration_ms: 210,
          },
        ],
      },
    })

    withFetch((url) => {
      if (url.endsWith("/automations/auto-1")) {
        return jsonResponse(sampleAutomation())
      }
      if (url.includes("/executions?")) {
        return jsonResponse({ items: [detail], total: 1, limit: 50, offset: 0 })
      }
      if (url.endsWith("/executions/exec-1")) return jsonResponse(detail)
      return jsonResponse({}, 404)
    })

    renderPage(<AutomationDetailPage automationId="auto-1" />)
    expect(await screen.findByText("相关链接")).toBeTruthy()

    const univerLinks = screen.getAllByRole("link", {
      name: /dream-num\/univer/i,
    })
    expect(univerLinks.length).toBeGreaterThanOrEqual(2)
    expect(univerLinks[0]!.getAttribute("href")).toBe(
      "https://github.com/dream-num/univer"
    )
    expect(univerLinks[0]!.getAttribute("target")).toBe("_blank")

    const chromeLinks = screen.getAllByRole("link", {
      name: /GoogleChrome\/modern-web-guidance-src/i,
    })
    expect(chromeLinks[0]!.getAttribute("href")).toBe(
      "https://github.com/GoogleChrome/modern-web-guidance-src"
    )

    const astryxLinks = screen.getAllByRole("link", {
      name: /meta\/astryx/i,
    })
    expect(astryxLinks[0]!.getAttribute("href")).toBe(
      "https://github.com/meta/astryx"
    )

    const gitlabLinks = screen.getAllByRole("link", {
      name: /acme\/demo-app/i,
    })
    expect(gitlabLinks[0]!.getAttribute("href")).toBe(
      "https://gitlab.com/acme/demo-app"
    )

    expect(screen.queryByRole("link", { name: /UI\/UX/i })).toBeNull()
    expect(screen.queryByRole("link", { name: /Agent\/Workflow/i })).toBeNull()
  })
})
