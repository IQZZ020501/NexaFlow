/* @jsxImportSource react */
import { afterEach, beforeEach, expect, test } from "bun:test"
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { UserMemoryPage } from "@/components/agents/agent-memory-page"
import type { MemoryProfile } from "@/lib/api/memories"
import {
  jsonResponse,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  withFetch,
} from "./helpers/dom"

const base = "/api/v1/workspaces/ws-1/memories"
const originalFetch = globalThis.fetch
mockUseSession()
mockNextNavigation()

let profile: MemoryProfile
let projects: { id: string; name: string; archived: boolean; agent_id: string }[]
let requests: { url: string; method: string; body: unknown }[]
let loadFails: boolean

beforeEach(() => {
  window.localStorage.clear()
  projects = []
  profile = {
    enabled: true,
    automatic: false,
    items: [
      {
        id: "memory-1",
        key: "language",
        content: "Prefer concise Chinese",
        category: "preference",
        project_id: "",
        agent_id: "",
        agent_name: "",
        access_source: "",
        expires_at: null,
        origin: "explicit",
        source_run_id: "run-1",
        source_quote: "Please remember: concise Chinese",
        source_conversation_id: "conversation-1",
        source_agent_id: "agent-1",
        updated_at: "2026-11-19T10:00:00Z",
      },
    ],
  }
  requests = []
  loadFails = false
  withFetch((url, init) => {
    const method = init?.method ?? "GET"
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    requests.push({ url, method, body })
    if (url.endsWith("/projects")) return jsonResponse({ items: projects })
    if (url === base && method === "GET") {
      return loadFails
        ? jsonResponse({ detail: "Unavailable" }, 503)
        : jsonResponse(profile)
    }
    if (url === base + "/preferences") {
      profile = { ...profile, ...body }
      return jsonResponse(profile)
    }
    if (url === base + "/memory-1" && method === "PUT") {
      profile.items = [
        {
          ...profile.items[0]!,
          ...body,
          origin: "manual",
          source_quote: "",
          source_run_id: null,
          source_conversation_id: null,
          source_agent_id: null,
        },
      ]
      return jsonResponse(profile)
    }
    if (url === base + "/memory-1" && method === "DELETE") {
      profile.items = profile.items.filter((item) => item.id !== "memory-1")
      return new Response(null, { status: 204 })
    }
    if (url === base && method === "DELETE") {
      profile.items = []
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unhandled memory request: ${method} ${url}`)
  })
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
})

test("shows source-backed memories and controls personalization preferences", async () => {
  renderPage(<UserMemoryPage />)
  await screen.findByText("Prefer concise Chinese")
  expect(
    screen
      .getByRole("link", { name: "打开来源对话", hidden: true })
      .getAttribute("href")
  ).toContain("conversation_id=conversation-1")
  fireEvent.click(screen.getByLabelText(/^自动记忆/))
  await waitFor(() => expect(profile.automatic).toBe(true))
  await waitFor(() =>
    expect(
      (screen.getByLabelText(/^使用长期记忆/) as HTMLInputElement).disabled
    ).toBe(false)
  )
  fireEvent.click(screen.getByLabelText(/^使用长期记忆/))
  await waitFor(() => expect(profile.enabled).toBe(false))
  await waitFor(() =>
    expect(
      (screen.getByLabelText(/^自动记忆/) as HTMLInputElement).disabled
    ).toBe(true)
  )
  expect(
    requests
      .filter(({ url }) => url.endsWith("/preferences"))
      .map(({ body }) => body)
  ).toEqual([
    { enabled: true, automatic: true },
    { enabled: false, automatic: true },
  ])
})

test("edits a memory and clears all only after confirmation", async () => {
  renderPage(<UserMemoryPage />)
  fireEvent.click(
    await screen.findByRole("button", { name: "编辑记忆：language" })
  )
  const editor = screen.getByRole("dialog", { name: "编辑记忆" })
  fireEvent.change(within(editor).getByLabelText("记忆内容"), {
    target: { value: "Prefer detailed Chinese" },
  })
  fireEvent.click(within(editor).getByRole("button", { name: "保存" }))
  await screen.findByText("Prefer detailed Chinese")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(screen.getByRole("button", { name: "清空全部记忆" }))
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "取消" })
  )
  expect(requests.some(({ method }) => method === "DELETE")).toBe(false)
  fireEvent.click(screen.getByRole("button", { name: "清空全部记忆" }))
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "确认" })
  )
  await screen.findByText(
    "暂无长期记忆，可以手动添加，或在对话中明确要求记住。"
  )
  expect(screen.queryByText("Prefer detailed Chinese")).toBeNull()
})

test("recovers from a failed profile load", async () => {
  loadFails = true
  renderPage(<UserMemoryPage />)
  await screen.findByRole("alert")
  loadFails = false
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  await screen.findByText("Prefer concise Chinese")
  expect(screen.queryByRole("alert")).toBeNull()
})

test("keeps the memory draft open when dropdown triggers are clicked twice", async () => {
  const user = userEvent.setup()
  renderPage(<UserMemoryPage />)
  await user.click(await screen.findByRole("button", { name: "添加记忆" }))
  const editor = screen.getByRole("dialog", { name: "添加记忆" })
  fireEvent.change(within(editor).getByLabelText("记忆主题"), {
    target: { value: "Working preferences" },
  })
  fireEvent.change(within(editor).getByLabelText("记忆内容"), {
    target: { value: "Keep this unsaved draft" },
  })

  for (const name of ["沟通与工作偏好", "个人记忆"]) {
    const trigger = within(editor).getByRole("button", { name })
    await user.click(trigger)
    expect(await screen.findByRole("menu")).toBeTruthy()
    await user.click(trigger)
    expect(screen.getByRole("dialog", { name: "添加记忆" })).toBe(editor)
    expect(screen.queryByRole("menu")).toBeNull()
    expect(
      (within(editor).getByLabelText("记忆主题") as HTMLInputElement).value
    ).toBe("Working preferences")
    expect(
      (within(editor).getByLabelText("记忆内容") as HTMLTextAreaElement).value
    ).toBe("Keep this unsaved draft")
  }
})

test("keeps memory drafts while selecting items and dismisses menus before the dialog", async () => {
  const user = userEvent.setup()
  renderPage(<UserMemoryPage />)
  await user.click(await screen.findByRole("button", { name: "添加记忆" }))
  const editor = screen.getByRole("dialog", { name: "添加记忆" })
  const subject = within(editor).getByLabelText("记忆主题") as HTMLInputElement
  await user.type(subject, "Keep draft")

  await user.click(within(editor).getByRole("button", { name: "沟通与工作偏好" }))
  await user.click(await screen.findByRole("menuitem", { name: "明确背景" }))
  expect(screen.getByRole("dialog", { name: "添加记忆" })).toBe(editor)
  expect(subject.value).toBe("Keep draft")

  const category = within(editor).getByRole("button", { name: "明确背景" })
  await user.click(category)
  await user.click(subject)
  expect(screen.queryByRole("menu")).toBeNull()
  expect(screen.getByRole("dialog", { name: "添加记忆" })).toBe(editor)

  await user.click(category)
  await user.keyboard("{Escape}")
  expect(screen.queryByRole("menu")).toBeNull()
  expect(screen.getByRole("dialog", { name: "添加记忆" })).toBe(editor)
  expect(subject.value).toBe("Keep draft")
  await user.keyboard("{Escape}")
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("filters memories by category, origin, project, and search and preselects active category", async () => {
  projects = [
    { id: "proj-1", name: "Apollo", archived: false, agent_id: "agent-1" },
  ]
  profile = {
    enabled: false,
    automatic: true,
    items: [
      ...profile.items,
      {
        id: "memory-2",
        key: "thesis",
        content: "Finish graduate thesis outline",
        category: "goal",
        project_id: "",
        agent_id: "",
        agent_name: "",
        access_source: "",
        expires_at: "2020-01-01T00:00:00Z",
        origin: "automatic",
        source_run_id: null,
        source_quote: "",
        source_conversation_id: null,
        source_agent_id: null,
        updated_at: "2026-11-19T10:00:00Z",
      },
      {
        id: "memory-3",
        key: "deploy-note",
        content: "Use staging cluster for Apollo",
        category: "project",
        project_id: "proj-1",
        agent_id: "",
        agent_name: "",
        access_source: "",
        expires_at: null,
        origin: "manual",
        source_run_id: null,
        source_quote: "",
        source_conversation_id: null,
        source_agent_id: null,
        updated_at: "2026-11-19T10:00:00Z",
      },
    ],
  }

  renderPage(<UserMemoryPage />)
  await screen.findByText("Finish graduate thesis outline")
  expect(
    screen.getByText("长期记忆已暂停，不会参与回答或更新。")
  ).toBeTruthy()

  // Category segmented filter + pre-selected category in create dialog.
  const categoryBar = screen.getByRole("group", { name: "记忆分类" })
  fireEvent.click(within(categoryBar).getByRole("button", { name: /长期目标/ }))
  expect(screen.getByText("Finish graduate thesis outline")).toBeTruthy()
  expect(screen.queryByText("Prefer concise Chinese")).toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "添加记忆" }))
  const dialog = screen.getByRole("dialog", { name: "添加记忆" })
  expect(within(dialog).getByRole("button", { name: "长期目标" })).toBeTruthy()
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))

  // Reset to all, then filter by origin and project.
  fireEvent.click(within(categoryBar).getByRole("button", { name: /全部/ }))
  fireEvent.pointerDown(screen.getByRole("button", { name: "筛选记忆来源" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "手动添加或编辑" }))
  expect(screen.getByText("Use staging cluster for Apollo")).toBeTruthy()
  expect(screen.queryByText("Finish graduate thesis outline")).toBeNull()

  fireEvent.pointerDown(screen.getByRole("button", { name: "筛选项目" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Apollo" }))
  expect(screen.getByText("Use staging cluster for Apollo")).toBeTruthy()

  // Search empty match state.
  fireEvent.change(screen.getByRole("textbox", { name: "搜索记忆" }), {
    target: { value: "no-such-memory" },
  })
  expect(screen.getByText("暂无匹配的记忆")).toBeTruthy()
})

test("keeps project progress tied to its Agent and channel when edited", async () => {
  projects = [
    { id: "proj-1", name: "Apollo", archived: false, agent_id: "agent-1" },
  ]
  profile.items[0] = {
    ...profile.items[0]!,
    category: "progress",
    project_id: "proj-1",
    agent_id: "agent-1",
    agent_name: "Analyst",
    access_source: "public",
    key: "report",
    content: "Prepared the report",
    origin: "automatic",
    source_quote: "The report is ready",
  }
  renderPage(<UserMemoryPage />)
  const row = await screen.findByRole("article")
  expect(within(row).getByText("Analyst · 公开对话 · Apollo")).toBeTruthy()
  expect(
    within(row)
      .getByRole("link", { name: "打开来源对话", hidden: true })
      .getAttribute("href")
  ).toBe("/chat/agent-1/projects/proj-1?conversation_id=conversation-1")

  fireEvent.click(within(row).getByRole("button", { name: "编辑记忆：report" }))
  const editor = within(screen.getByRole("dialog"))
  expect(editor.getByText("项目进度")).toBeTruthy()
  expect(editor.getByText("Analyst · 公开对话 · Apollo")).toBeTruthy()
  expect(editor.queryByRole("button", { name: "项目进度" })).toBeNull()
  expect(editor.queryByRole("button", { name: /Apollo/ })).toBeNull()
  fireEvent.change(editor.getByLabelText("记忆主题"), {
    target: { value: "outline" },
  })
  fireEvent.change(editor.getByLabelText("记忆内容"), {
    target: { value: "Prepared the outline" },
  })
  fireEvent.click(editor.getByRole("button", { name: "保存" }))
  await screen.findByText("Prepared the outline")
  expect(screen.getByText("手动编辑")).toBeTruthy()
  expect(screen.getByText("Analyst · 公开对话 · Apollo")).toBeTruthy()
  expect(screen.queryByText("查看记忆来源")).toBeNull()
  expect(requests.find(({ method }) => method === "PUT")?.body).toEqual({
    category: "progress",
    key: "outline",
    content: "Prepared the outline",
    project_id: "proj-1",
    expires_at: null,
  })
})

test("searches Agent memories and limits new entries to manual categories", async () => {
  const user = userEvent.setup()
  const task = {
    ...profile.items[0]!,
    origin: "automatic" as const,
    source_conversation_id: null,
    source_agent_id: null,
    source_quote: "Headers detected on row four",
    agent_id: "agent-2",
    agent_name: "Analyst",
    access_source: "console" as const,
  }
  profile.items = [
    { ...task, category: "experience", key: "headers", content: "Skip 3 rows" },
    {
      ...task,
      id: "memory-2",
      category: "episode",
      key: "spreadsheet",
      agent_id: "agent-3",
      agent_name: "",
      content: "Parsed a spreadsheet",
    },
  ]
  renderPage(<UserMemoryPage />)
  await screen.findByText("Skip 3 rows")
  expect(screen.getByText("Analyst · 控制台")).toBeTruthy()
  expect(screen.getByText(/agent-3 · 控制台/)).toBeTruthy()
  expect(screen.queryByText("打开来源对话")).toBeNull()
  expect(screen.getAllByText("来源对话不可用")).toHaveLength(2)
  const search = screen.getByRole("textbox", { name: "搜索记忆" })
  fireEvent.change(search, { target: { value: "analyst" } })
  expect(screen.queryByText("Parsed a spreadsheet")).toBeNull()
  expect(screen.getByText("Skip 3 rows")).toBeTruthy()
  fireEvent.change(search, { target: { value: "" } })
  const bar = within(screen.getByRole("group", { name: "记忆分类" }))
  fireEvent.click(bar.getByRole("button", { name: /历史任务/ }))
  expect(screen.getByText("Parsed a spreadsheet")).toBeTruthy()
  expect(screen.queryByText("Skip 3 rows")).toBeNull()
  fireEvent.click(bar.getByRole("button", { name: /Agent 经验/ }))
  fireEvent.click(screen.getByRole("button", { name: "添加记忆" }))
  const editor = within(screen.getByRole("dialog"))
  await user.click(editor.getByRole("button", { name: "沟通与工作偏好" }))
  const menu = within(await screen.findByRole("menu"))
  expect(menu.queryByText(/Agent 经验|项目进度|历史任务/)).toBeNull()
  await user.keyboard("{Escape}")
  await user.click(editor.getByRole("button", { name: "取消" }))
  fireEvent.click(screen.getByRole("button", { name: "删除记忆：headers" }))
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "确认" })
  )
  await screen.findByText("暂无匹配的记忆")
  expect(profile.items.map((item) => item.category)).toEqual(["episode"])
})
