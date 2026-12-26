/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"

import { PublicAgentChat } from "@/components/agents/public-agent-chat"
import { PublicWorkflowChat } from "@/components/workflows/public-workflow-chat"
import {
  jsonResponse,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  withFetch,
} from "./helpers/dom"

mockUseSession()
mockNextNavigation()
afterEach(() => {
  cleanup()
  resetFetch()
})

const timestamp = "2026-12-01T09:00:00Z"

function renderHistory(
  kind: "agent" | "workflow",
  {
    inProject = false,
    running = false,
    failFirstUpdate = false,
    nextStatus = "succeeded",
  } = {}
) {
  const testWindow = window as unknown as {
    happyDOM: { setURL: (url: string) => void }
  }
  testWindow.happyDOM.setURL("https://nexaflow.example/chat/app-1")
  const agent = kind === "agent"
  const base = `/api/v1/public/${kind}s/app-1`
  const project = {
    id: "project-1",
    name: "调研项目",
    instructions: "",
    archived: false,
    created_at: timestamp,
    updated_at: timestamp,
  }
  function conversation(id: string, question: string, status = "succeeded") {
    return {
      conversation_id: id,
      title: null,
      pinned: false,
      status,
      run_count: 1,
      created_at: timestamp,
      updated_at: timestamp,
      ...(agent
        ? { question, result: "", project_id: inProject ? project.id : null }
        : { inputs: { question }, outputs: {} }),
    }
  }
  const target = conversation(
    "target",
    "汇总上月销量",
    running ? (agent ? "running_v2" : "running") : "succeeded"
  )
  const items = [conversation("recent", "最近一次讨论"), target]
  if (!inProject)
    items.push(
      conversation(
        "approve",
        "发送报告",
        agent ? "awaiting_approval_v2" : "awaiting_approval"
      ),
      conversation(
        "input",
        "补充信息",
        agent ? "awaiting_input_v2" : "awaiting_input"
      )
    )
  const patches: unknown[] = []
  withFetch((url, init) => {
    if (url === base + "/profile")
      return jsonResponse({
        id: "app-1",
        name: "业务助手",
        description: "",
        interaction_config: {},
      })
    if (url === base + "/projects")
      return jsonResponse({ items: inProject ? [project] : [] })
    if (url === base + "/conversations") return jsonResponse({ items })
    if (url === base + "/conversations?conversation_id=target")
      return jsonResponse({ items: [{ ...target, status: nextStatus }] })
    if (url.startsWith(base + "/runs?")) {
      const id = new URL(url, window.location.href).searchParams.get(
        "conversation_id"
      )
      if (id !== "approve") return jsonResponse({ items: [], total: 0 })
      const run = {
        ...conversation("approve", "发送报告"),
        id: "run-1",
        error: null,
        progress: [],
        started_at: timestamp,
        finished_at: timestamp,
        ...(agent ? { result: "已发送" } : { outputs: { answer: "已发送" } }),
      }
      return jsonResponse({ items: [run], total: 1 })
    }
    if (url === base + "/conversations/target" && init?.method === "PATCH") {
      const patch = JSON.parse(String(init.body))
      patches.push(patch)
      if (failFirstUpdate && patches.length === 1)
        return jsonResponse({ detail: "无法修改对话" }, 409)
      Object.assign(target, patch)
      return jsonResponse({ title: target.title, pinned: target.pinned })
    }
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`)
  })
  renderPage(
    agent ? (
      <PublicAgentChat agentId="app-1" />
    ) : (
      <PublicWorkflowChat workflowId="app-1" />
    )
  )
  return patches
}

function row(name: string) {
  return within(screen.getByRole("button", { name }).parentElement!)
}

async function selectAction(name: string, action: string) {
  const trigger = row(name).getByRole("button", { name: "更多" })
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
  const menu = within(await screen.findByRole("menu"))
  fireEvent.click(menu.getByRole("menuitem", { name: action }))
}

async function openRenameDialog() {
  await selectAction("汇总上月销量", "重命名")
  const dialog = within(
    await screen.findByRole("dialog", { name: "重命名对话" })
  )
  const input = dialog.getByRole("textbox", {
    name: "对话名称",
  }) as HTMLInputElement
  const save = dialog.getByRole("button", { name: "保存" }) as HTMLButtonElement
  return { dialog, input, save }
}

function historyOrder() {
  return screen
    .getAllByRole("button", {
      name: /^(发送报告|补充信息|最近一次讨论|汇总上月销量|营销月报)$/,
    })
    .map((button) => button.textContent)
}

for (const kind of ["agent", "workflow"] as const) {
  test(`groups ${kind} conversations waiting for the user above regular history`, async () => {
    renderHistory(kind)
    await screen.findByRole("button", { name: "发送报告" })
    const pending = within(screen.getByRole("region", { name: "需要处理" }))
    expect(pending.getByText("2")).toBeTruthy()
    expect(row("发送报告").getByText("等待审批")).toBeTruthy()
    expect(
      row("补充信息").getByText(kind === "agent" ? "等待回答" : "等待填写表单")
    ).toBeTruthy()
    expect(historyOrder()).toEqual([
      "发送报告",
      "补充信息",
      "最近一次讨论",
      "汇总上月销量",
    ])
    fireEvent.change(screen.getByLabelText("搜索历史记录"), {
      target: { value: "销量" },
    })
    expect(screen.queryByText("需要处理")).toBeNull()
    expect(historyOrder()).toEqual(["汇总上月销量"])
  })

  test(`marks the completed background ${kind} reply as unread until opened`, async () => {
    renderHistory(kind, { running: true })
    await screen.findByRole("status", { name: "正在生成回答" })
    expect(screen.queryByLabelText("未读")).toBeNull()
    fireEvent(document, new Event("visibilitychange"))
    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "正在生成回答" })).toBeNull()
    )
    expect(row("汇总上月销量").getByLabelText("未读")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "汇总上月销量" }))
    await waitFor(() => expect(screen.queryByLabelText("未读")).toBeNull())
    fireEvent.click(screen.getByRole("button", { name: "最近一次讨论" }))
    await waitFor(() => expect(screen.queryByLabelText("未读")).toBeNull())
  })

  test(`renames ${kind} chats in mobile history and moves a resolved approval out of pending`, async () => {
    const patches = renderHistory(kind)
    await screen.findByRole("button", { name: "汇总上月销量" })
    fireEvent.click(screen.getByLabelText("打开历史记录"))
    const drawer = within(
      await screen.findByRole("dialog", { name: "历史记录" })
    )
    const { input, save } = await openRenameDialog()
    fireEvent.change(input, { target: { value: "营销月报" } })
    fireEvent.click(save)
    await drawer.findByRole("button", { name: "营销月报" })
    expect(patches).toEqual([{ title: "营销月报" }])
    const pending = within(drawer.getByRole("region", { name: "需要处理" }))
    fireEvent.click(pending.getByRole("button", { name: "发送报告" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await waitFor(() => {
      const remaining = within(screen.getByRole("region", { name: "需要处理" }))
      expect(remaining.getByText("1")).toBeTruthy()
      expect(remaining.queryByRole("button", { name: "发送报告" })).toBeNull()
    })
    expect(
      screen
        .getByRole("button", { name: "发送报告" })
        .getAttribute("aria-current")
    ).toBe("page")
    expect(screen.getByRole("button", { name: "营销月报" })).toBeTruthy()
  })

  test(`pins, renames and unpins ${kind} chats without losing the original question`, async () => {
    const patches = renderHistory(kind)
    await screen.findByRole("button", { name: "汇总上月销量" })
    await selectAction("汇总上月销量", "置顶对话")
    await waitFor(() =>
      expect(historyOrder()).toEqual([
        "发送报告",
        "补充信息",
        "汇总上月销量",
        "最近一次讨论",
      ])
    )
    const { input, save } = await openRenameDialog()
    fireEvent.change(input, { target: { value: "  营销月报  " } })
    fireEvent.click(save)
    await screen.findByRole("button", { name: "营销月报" })
    const search = screen.getByLabelText("搜索历史记录")
    for (const value of ["营销", "销量"]) {
      fireEvent.change(search, { target: { value } })
      expect(historyOrder()).toEqual(["营销月报"])
    }
    fireEvent.change(search, { target: { value: "" } })
    await selectAction("营销月报", "取消置顶")
    await waitFor(() =>
      expect(historyOrder()).toEqual([
        "发送报告",
        "补充信息",
        "最近一次讨论",
        "营销月报",
      ])
    )
    expect(patches).toEqual([
      { pinned: true },
      { title: "营销月报" },
      { pinned: false },
    ])
  })
}

test("keeps a rejected rename editable and retries without changing the displayed title early", async () => {
  const patches = renderHistory("agent", { failFirstUpdate: true })
  await screen.findByRole("button", { name: "汇总上月销量" })
  const { dialog, input, save } = await openRenameDialog()
  expect(input.value).toBe("汇总上月销量")
  fireEvent.change(input, { target: { value: "  " } })
  expect(save.disabled).toBe(true)
  fireEvent.change(input, { target: { value: "营销月报" } })
  fireEvent.click(save)
  await dialog.findByRole("alert")
  expect(input.value).toBe("营销月报")
  expect(screen.getByText("汇总上月销量")).toBeTruthy()
  fireEvent.click(save)
  await screen.findByRole("button", { name: "营销月报" })
  expect(patches).toEqual([{ title: "营销月报" }, { title: "营销月报" }])
})

test("keeps pinned project chats inside their project", async () => {
  renderHistory("agent", { inProject: true })
  fireEvent.click(await screen.findByRole("button", { name: "展开项目" }))
  expect(historyOrder()).toEqual(["最近一次讨论", "汇总上月销量"])
  await selectAction("汇总上月销量", "置顶对话")
  await waitFor(() =>
    expect(historyOrder()).toEqual(["汇总上月销量", "最近一次讨论"])
  )
  fireEvent.click(screen.getByRole("button", { name: "收起项目" }))
  expect(screen.queryByRole("button", { name: "汇总上月销量" })).toBeNull()
})

test("keeps a rename draft while a running chat moves into the attention group", async () => {
  renderHistory("agent", { running: true, nextStatus: "awaiting_input_v2" })
  await screen.findByRole("status", { name: "正在生成回答" })
  const { input, save } = await openRenameDialog()
  fireEvent.change(input, { target: { value: "营销月报" } })
  fireEvent(document, new Event("visibilitychange"))
  await waitFor(() =>
    expect(screen.queryByRole("status", { name: "正在生成回答" })).toBeNull()
  )
  expect(screen.getByRole("textbox", { name: "对话名称" })).toBe(input)
  expect(input.value).toBe("营销月报")
  fireEvent.click(save)
  await screen.findByRole("button", { name: "营销月报" })
  expect(row("营销月报").getByText("等待回答")).toBeTruthy()
})
