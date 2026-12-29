/* @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import { embedForeground } from "@/lib/embed-color"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  renderPage,
  screen,
  waitFor,
  withFetch,
  type FetchHandler,
} from "./helpers/dom"

const origin = "https://docs.example.org"
const root = "/api/v1/embed/app"
const policy = {
  access_mode: "anonymous",
  allowed_origins: [origin],
  show_history: false,
  allow_uploads: false,
}
const session = {
  token: "frame-only",
  app_type: "agent",
  profile: {
    id: "app",
    name: "Assistant",
    description: "Welcome",
    interaction_config: defaultInteractionConfig(),
  },
}
const authorize = mock(async () => session)
mock.module("@/lib/embed-login", () => ({ authorizeEmbed: authorize }))
const { EmbedChat } = await import("@/components/apps/embed-chat")
const run = {
  id: "run",
  conversation_id: "chat",
  question: "First",
  result: "Reply",
  status: "succeeded",
}
const originalFetch = globalThis.fetch
const top = Object.getOwnPropertyDescriptor(window, "top")
const referrer = Object.getOwnPropertyDescriptor(document, "referrer")
function frame(site = origin) {
  Object.defineProperty(window, "top", { value: {}, configurable: true })
  Object.defineProperty(document, "referrer", {
    value: site,
    configurable: true,
  })
}
function mount() {
  return renderPage(
    <EmbedChat applicationId="app" theme="dark" color="#00ff00" />
  )
}

function respond(handler: FetchHandler, config = policy, visitor = session) {
  const requests: Array<[string, RequestInit | undefined]> = []
  withFetch((url, init) => {
    requests.push([url, init])
    if (url === `${root}/policy?origin=${encodeURIComponent(origin)}`)
      return jsonResponse(config)
    if (url === `${root}/session`) return jsonResponse(visitor)
    return handler(url, init)
  })
  return requests
}

async function ask(value = "First") {
  const input = await screen.findByLabelText("请输入问题")
  fireEvent.change(input, { target: { value } })
  fireEvent.click(screen.getByRole("button", { name: "发送问题" }))
}

beforeEach(() => {
  frame(origin + "/articles?q=1")
  sessionStorage.clear()
  authorize.mockClear()
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  if (top) Object.defineProperty(window, "top", top)
  else Reflect.deleteProperty(window, "top")
  if (referrer) Object.defineProperty(document, "referrer", referrer)
  else Reflect.deleteProperty(document, "referrer")
})

test("refuses top-level and unapproved frames before issuing a token", async () => {
  const requests = respond(() => jsonResponse({}), {
    ...policy,
    allowed_origins: [],
  })
  Object.defineProperty(window, "top", { value: window, configurable: true })
  mount()
  await screen.findByRole("alert")
  expect(requests).toHaveLength(0)
  frame("")
  fireEvent.click(screen.getByText("重试"))
  await screen.findByRole("alert")
  expect(requests).toHaveLength(0)
  frame()
  fireEvent.click(screen.getByText("重试"))
  await screen.findByRole("alert")
  expect(requests).toHaveLength(1)
  expect(requests[0][0]).toContain("/policy?")
})

test.each(["agent", "workflow"] as const)(
  "uses a saved prologue only for workflows in an embedded %s chat",
  async (app_type) => {
    respond(() => jsonResponse({}), policy, {
      ...session,
      app_type,
      profile: {
        ...session.profile,
        interaction_config: {
          ...defaultInteractionConfig(),
          prologue: "Legacy greeting",
        },
      },
    })
    mount()
    const log = await screen.findByRole("log")
    expect(log.textContent).toBe(
      app_type === "workflow" ? "Legacy greeting" : session.profile.description
    )
  }
)

test.each([undefined, "#012345"])("renders published Agent appearance with snippet override %s", async (color) => {
  respond(() => jsonResponse({}), policy, {
    ...session,
    profile: {
      ...session.profile,
      interaction_config: {
        ...defaultInteractionConfig(),
        appearance: { primary_color: "#aa22cc", welcome_message: "New greeting" },
      },
    },
  })
  renderPage(<EmbedChat applicationId="app" theme="auto" color={color} />)
  const greeting = await screen.findByText("New greeting")
  const style = greeting.closest("section")!.style
  expect(style.getPropertyValue("--primary")).toBe(color ?? "#aa22cc")
  expect(style.getPropertyValue("--primary-foreground")).toBe("#ffffff")
})

test("isolates anonymous credentials, sends turns, starts a new chat and resumes a visitor", async () => {
  const requests = respond(() =>
    jsonResponse({ ...run, id: crypto.randomUUID() })
  )
  const view = mount()
  await screen.findByText("Welcome")
  expect(document.documentElement.classList.contains("dark")).toBeTrue()
  expect(embedForeground("#ffffff")).toBe("#000000")
  expect(embedForeground("#2563eb")).toBe("#ffffff")
  expect(screen.queryByTitle("打开历史记录")).toBeNull()
  expect(screen.queryByTitle("添加附件")).toBeNull()
  expect(JSON.parse(String(requests[1][1]?.body))).toEqual({ origin })
  expect(new Headers(requests[1][1]?.headers).has("authorization")).toBeFalse()
  await ask()
  await screen.findByText("Reply")
  await ask("Next")
  await waitFor(() => expect(screen.getAllByText("Reply")).toHaveLength(2))
  fireEvent.click(screen.getByTitle("新建对话"))
  await ask()
  await screen.findByText("Reply")
  expect(
    requests
      .slice(2)
      .map(([, init]) => JSON.parse(String(init?.body)).conversation_id)
  ).toEqual([null, "chat", null])
  for (const [url, init] of requests.slice(2)) {
    expect(url).toBe(`${root}/runs`)
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer frame-only"
    )
  }
  expect(requests.every(([, init]) => init?.credentials === "omit")).toBeTrue()
  view.unmount()
  mount()
  await screen.findByText("Welcome")
  expect(JSON.parse(String(requests.at(-1)?.[1]?.body))).toEqual({
    origin,
    previous_token: "frame-only",
  })
})

test("prompts for login, handles blocked popups and does not persist login tokens", async () => {
  authorize.mockRejectedValueOnce(new Error("popup blocked"))
  const requests = respond(() => jsonResponse({}, 401), {
    ...policy,
    access_mode: "login",
  })
  mount()
  fireEvent.click(await screen.findByRole("button", { name: "登录" }))
  await screen.findByRole("alert")
  fireEvent.click(screen.getByRole("button", { name: "登录" }))
  await screen.findByText("Welcome")
  expect(authorize).toHaveBeenCalledWith("app", origin)
  expect(requests).toHaveLength(1)
  expect(sessionStorage.length).toBe(0)
  await ask()
  expect((await screen.findByRole("alert")).textContent).toContain("失效")
  fireEvent.click(screen.getByText("重试"))
  await screen.findByRole("button", { name: "登录" })
})

test("loads distinct conversations on demand and reopens turns in order", async () => {
  const newest = { ...run, id: "next", question: "Next", result: "New reply" }
  const requests = respond(() => jsonResponse({ items: [newest, run] }), {
    ...policy,
    show_history: true,
  })
  mount()
  fireEvent.click(await screen.findByTitle("打开历史记录"))
  await screen.findByText("Next")
  expect(screen.queryByText("First")).toBeNull()
  fireEvent.click(screen.getByText("Next"))
  expect((await screen.findByRole("log")).textContent).toBe(
    "FirstReplyNextNew reply"
  )
  expect(requests.slice(2).map(([url]) => url)).toEqual([
    `${root}/runs`,
    `${root}/runs?conversation_id=chat`,
  ])
})

test("validates attachments and attaches only uploaded ids to the run, then stops it", async () => {
  const requests = respond(
    (url) => {
      if (url.endsWith("/uploads"))
        return jsonResponse({ items: [{ id: "file" }] })
      return jsonResponse({
        ...run,
        status: url.endsWith("/cancel") ? "cancelled" : "running",
      })
    },
    { ...policy, allow_uploads: true }
  )
  mount()
  fireEvent.click(await screen.findByTitle("添加附件"))
  const picker = screen.getByLabelText("选择文件")
  expect(picker.getAttribute("accept")).not.toContain(".zip")
  fireEvent.change(picker, {
    target: { files: [new File(["zip"], "files.ZIP")] },
  })
  await screen.findByRole("alert")
  fireEvent.change(picker, {
    target: { files: [new File(["abc"], "notes.txt")] },
  })
  await screen.findByText("notes.txt")
  fireEvent.click(screen.getByRole("button", { name: /移除 notes.txt/ }))
  expect(screen.queryByText("notes.txt")).toBeNull()
  fireEvent.change(picker, {
    target: { files: [new File(["abc"], "notes.txt")] },
  })
  await ask()
  fireEvent.click(await screen.findByRole("button", { name: "停止生成" }))
  await screen.findByText("已取消")
  const body = requests[2][1]?.body
  expect(body).toBeInstanceOf(FormData)
  expect((body as FormData).getAll("files")).toHaveLength(1)
  expect(JSON.parse(String(requests[3]?.[1]?.body)).file_ids).toEqual(["file"])
  expect(requests[4][0]).toBe(`${root}/runs/run/cancel`)
})

test("resumes a workflow form and polls the running turn to completion", async () => {
  const workflow = {
    id: "wf",
    conversation_id: "c",
    inputs: { question: "First" },
    outputs: {},
    status: "awaiting_input",
    pending_form: {
      runtime_node_id: "node",
      content: "Question: {{ form }}",
      fields: [
        { name: "City", type: "input", variable: "city", is_required: true },
      ],
    },
  }
  let submitted = false
  const requests = respond(
    (url) => {
      if (url.endsWith("/runs"))
        return jsonResponse({ ...workflow, pending_form: null })
      if (url.endsWith("/form")) {
        submitted = true
        return jsonResponse({
          ...workflow,
          pending_form: null,
          status: "running",
        })
      }
      if (url.endsWith("/wf") && submitted)
        return jsonResponse({
          ...workflow,
          pending_form: null,
          status: "succeeded",
          outputs: { answer: "Complete" },
        })
      return jsonResponse(workflow)
    },
    { ...policy, allow_uploads: true },
    { ...session, app_type: "workflow" }
  )
  mount()
  await ask()
  expect(screen.queryByTitle("添加附件")).toBeNull()
  fireEvent.change(await screen.findByRole("textbox", { name: /City/ }), {
    target: { value: "London" },
  })
  fireEvent.click(screen.getByText("提交表单"))
  await screen.findByText("Complete")
  expect(JSON.parse(String(requests[4][1]?.body))).toEqual({
    runtime_node_id: "node",
    form_data: { city: "London" },
  })
  expect(requests[3][0]).toBe(`${root}/runs/wf`)
  expect(requests[5][0]).toBe(`${root}/runs/wf`)
})

test("works when session storage is blocked and preserves drafts on an empty history", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      throw new Error("blocked")
    },
  })
  try {
    const visitor = {
      ...session,
      app_type: "workflow",
      profile: {
        ...session.profile,
        description: "",
        interaction_config: {
          ...defaultInteractionConfig(),
          file_upload: true,
          file_upload_setting: { file_upload_type: ["image"] as ["image"] },
        },
      },
    }
    const requests = respond(
      (_, init) =>
        init?.method === "POST"
          ? jsonResponse({
              id: "w",
              conversation_id: "c",
              inputs: {},
              outputs: {},
              status: "succeeded",
            })
          : jsonResponse({ items: [] }),
      { ...policy, show_history: true, allow_uploads: true },
      visitor
    )
    mount()
    await screen.findByText("你好！有什么可以帮你？")
    const input = screen.getByLabelText("请输入问题")
    expect(
      screen.getByLabelText("选择文件").getAttribute("accept")
    ).not.toContain(".docx")
    fireEvent.change(input, { target: { value: "Draft" } })
    fireEvent.click(screen.getByTitle("打开历史记录"))
    await screen.findByText("暂无历史记录")
    fireEvent.click(screen.getByTitle("返回"))
    const draft = screen.getByDisplayValue("Draft")
    fireEvent.keyDown(draft, { key: "Enter", shiftKey: true })
    expect(requests).toHaveLength(3)
    fireEvent.keyDown(draft, { key: "Enter" })
    await screen.findByText("已完成")
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original)
    else Reflect.deleteProperty(globalThis, "sessionStorage")
  }
})

test("retries a failed status read without submitting a second run", async () => {
  let reads = 0
  const requests = respond((url) => {
    if (url.endsWith("/runs"))
      return jsonResponse({
        ...run,
        status: "queued",
        waiting: { reason: "model_capacity" },
      })
    if (!reads++) return jsonResponse({}, 503)
    return jsonResponse({ ...run, status: "failed" })
  })
  mount()
  await ask()
  await screen.findByText("等待模型调用名额")
  await screen.findByRole("alert")
  fireEvent.click(screen.getByText("重试"))
  await screen.findByText("回答失败，请稍后重试。")
  expect(requests.filter(([url]) => url.endsWith("/runs"))).toHaveLength(1)
})

test("handles policy errors before establishing any session", async () => {
  withFetch(() => jsonResponse({}, 404))
  mount()
  await screen.findByRole("alert")
  expect(screen.queryByRole("log")).toBeNull()
})
