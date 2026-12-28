/* @jsxImportSource react */
import * as React from "react"
import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import {
  AgentQuestions,
  AnsweredQuestionStep,
  useAgentQuestions,
  type AnswerQuestion,
} from "@/components/agents/agent-questions"
import type { TFunction } from "@/i18n"
import { questionSteps } from "@/lib/agent-questions"
import type { AgentQuestion } from "@/lib/api/agents"
import type { IntegrationProvider } from "@/lib/api/integrations"
import { builtinToolDisplayName } from "@/lib/tool-display"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockUseSession,
  render,
  renderPage,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)
const session = makeSession()
mockUseSession(session)
const originalOpen = window.open
const realTimer = globalThis.setTimeout
const base = "/api/v1/workspaces/ws-1/integrations"
const calls: string[] = []
const answers = mock<AnswerQuestion>(async () => {})
const popup = {
  document: document.implementation.createHTMLDocument(),
  closed: false,
  opener: null,
  location: { href: "about:blank" },
  focus: mock(() => {}),
  close: mock(() => {}),
}

function question(provider: IntegrationProvider): AgentQuestion {
  return {
    id: "q1",
    turn: 2,
    question: provider,
    options: ["connect", "cancel"],
    integration: provider,
    answer: null,
  }
}

function view(provider: IntegrationProvider, inConsole = true) {
  return (
    <AgentQuestions
      run={{
        id: "r1",
        status: "awaiting_input",
        requested_by_user_id: "u-1",
        workspace_id: "ws-1",
        questions: [question(provider)],
      }}
      t={t}
      inConsole={inConsole}
      onAnswer={answers}
    />
  )
}

function scopedView(
  provider: IntegrationProvider,
  overrides: Partial<AgentQuestion> = {},
  inConsole = false
) {
  return (
    <AgentQuestions
      run={{
        id: "r1",
        status: "awaiting_input",
        ...(inConsole
          ? { requested_by_user_id: "u-1", workspace_id: "ws-1" }
          : {}),
        questions: [
          {
            ...question(provider),
            consumer_id: "u-1",
            workspace_id: "ws-1",
            operations: ["read_email", "create_draft"],
            ...overrides,
          },
        ],
      }}
      t={t}
      inConsole={inConsole}
      onAnswer={answers}
    />
  )
}

function allow() {
  fireEvent.click(screen.getByRole("button", { name: "允许并继续" }))
}

async function skip() {
  await React.act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "跳过并继续" }))
  })
}

beforeEach(() => {
  session.selectedWorkspaceId = "ws-1"
  session.me.user.id = "u-1"
  popup.location.href = "about:blank"
  popup.close.mockClear()
  window.open = mock(() => popup as unknown as Window)
  answers.mockClear()
  calls.length = 0
  globalThis.setTimeout = ((
    fn: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) =>
    realTimer(
      fn,
      delay === 5000 && String(fn).includes("poll") ? 15 : delay,
      ...args
    )) as typeof setTimeout
  withFetch((url) => {
    calls.push(url)
    return jsonResponse([], 403)
  })
})

afterEach(() => {
  cleanup()
  window.open = originalOpen
  globalThis.setTimeout = realTimer
})

test("accepts text alone with or without suggested answers and clears drafts between questions", async () => {
  const prompt = (id: string, options: string[]) => (
    <AgentQuestions
      run={{
        id: "r1",
        status: "awaiting_input",
        questions: [{ id, question: "面向谁？", options, answer: null }],
      }}
      t={t}
      onAnswer={answers}
    />
  )
  const page = render(prompt("q1", ["同事", "客户"]))
  const input = screen.getByRole("textbox", { name: "输入你的想法" })
  const submit = screen.getByRole("button", {
    name: "提交回答",
  }) as HTMLButtonElement
  fireEvent.change(input, { target: { value: "  \n " } })
  expect(submit.disabled).toBe(true)
  fireEvent.change(input, { target: { value: " 合作伙伴 " } })
  fireEvent.click(submit)
  await waitFor(() =>
    expect(answers.mock.calls).toEqual([["r1", "q1", "合作伙伴"]])
  )

  page.rerender(prompt("q2", []))
  expect(screen.queryByRole("checkbox")).toBeNull()
  const next = screen.getByRole("textbox") as HTMLTextAreaElement
  expect(next.value).toBe("")
  fireEvent.change(next, { target: { value: "所有人" } })
  fireEvent.click(screen.getByRole("button", { name: "提交回答" }))
  await waitFor(() =>
    expect(answers.mock.calls[1]).toEqual(["r1", "q2", "所有人"])
  )
})

test("counts the selected answers and separators toward the limit without dropping text", async () => {
  render(
    <AgentQuestions
      run={{
        id: "r1",
        status: "awaiting_input",
        questions: [
          {
            id: "q1",
            question: "格式？",
            options: ["PDF", "Word"],
            answer: null,
          },
        ],
      }}
      t={t}
      onAnswer={answers}
    />
  )
  const input = screen.getByRole("textbox") as HTMLTextAreaElement
  const submit = screen.getByRole("button", {
    name: "提交回答",
  }) as HTMLButtonElement
  const text = "字".repeat(3995)
  fireEvent.change(input, { target: { value: text } })
  fireEvent.click(screen.getByRole("checkbox", { name: "1、PDF" }))
  expect(submit.disabled).toBe(false)
  fireEvent.click(screen.getByRole("checkbox", { name: "2、Word" }))
  expect(submit.disabled).toBe(true)
  expect(screen.getByRole("alert").textContent).toContain("4000")
  expect(input.getAttribute("aria-describedby")).toBe(
    screen.getByRole("alert").id
  )
  expect(input.value).toBe(text)
  fireEvent.submit(submit.form!)
  expect(answers).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: "" } })
  expect(screen.queryByRole("alert")).toBeNull()
  expect(input.hasAttribute("aria-describedby")).toBe(false)
  fireEvent.click(submit)
  await waitFor(() =>
    expect(answers.mock.calls).toEqual([["r1", "q1", "PDF\nWord"]])
  )
})

test("only the requesting user in the current console workspace can see consent", async () => {
  const page = render(view("dida", false))
  expect(screen.queryByRole("button")).toBeNull()
  session.selectedWorkspaceId = "ws-2"
  page.rerender(view("dida"))
  expect(screen.queryByRole("button")).toBeNull()
  session.selectedWorkspaceId = "ws-1"
  session.me.user.id = "u-2"
  page.rerender(view("dida"))
  expect(screen.queryByRole("button")).toBeNull()
  session.me.user.id = "u-1"
  page.rerender(view("dida"))
  expect(screen.getByRole("heading").textContent).toBe(
    "允许本次任务使用滴答清单吗？"
  )
  expect(screen.getByText(/工具调用仍遵循本次对话的审批设置/)).toBeTruthy()
  expect(screen.queryByRole("checkbox")).toBeNull()
  expect(screen.queryByRole("textbox")).toBeNull()
  await skip()
  expect(answers.mock.calls).toEqual([["r1", "q1", "cancel"]])
  expect(calls).toEqual([])
})

test("unscoped mailbox prompts cannot ask for authorization", () => {
  render(view("mailbox"))
  expect(screen.queryByRole("button")).toBeNull()
  expect(screen.queryByLabelText("邮箱授权码")).toBeNull()
  expect(calls).toEqual([])
})

test("member consent requires a matching user, known workspace and nonempty scope", () => {
  const page = render(scopedView("mailbox", { consumer_id: "someone-else" }))
  expect(screen.queryByRole("button")).toBeNull()
  page.rerender(scopedView("mailbox", { workspace_id: "ws-other" }))
  expect(screen.queryByRole("button")).toBeNull()
  page.rerender(scopedView("mailbox", { operations: [] }))
  expect(screen.queryByRole("button")).toBeNull()
  page.rerender(scopedView("mailbox", { consumer_id: "u-2" }, true))
  expect(screen.queryByRole("button")).toBeNull()
  page.rerender(scopedView("mailbox", { workspace_id: "ws-2" }, true))
  expect(screen.queryByRole("button")).toBeNull()
  expect(calls).toEqual([])
})

test("member CLI consent uses the chat workspace and pins the account generation", async () => {
  session.selectedWorkspaceId = "ws-2"
  withFetch((url) => {
    calls.push(url)
    return jsonResponse([
      {
        provider: "github",
        configured: true,
        status: "connected",
        generation: 7,
      },
    ])
  })
  render(scopedView("github", { operations: ["list_repos"] }))
  expect(screen.getByText(/Test Workspace/)).toBeTruthy()
  expect(screen.getByText("查看 GitHub 仓库列表")).toBeTruthy()
  expect(screen.queryByText("创建 GitHub Issue")).toBeNull()
  allow()
  await waitFor(() =>
    expect(answers.mock.calls).toEqual([["r1", "q1", "connect", 7]])
  )
  expect(calls).toEqual([base])
  expect(window.open).not.toHaveBeenCalled()
})

test.each([true, false])(
  "mailbox binding resumes only with a verified connection (console %p)",
  async (inConsole) => {
    withFetch((url, init) => {
      calls.push(url)
      if (url === base)
        return jsonResponse([{ provider: "mailbox", status: "disconnected" }])
      expect(url).toBe(base + "/mailbox/connect")
      expect(JSON.parse(String(init?.body)).password).toBe("app-code")
      return jsonResponse({
        provider: "mailbox",
        status: "connected",
        generation: 5,
      })
    })
    renderPage(scopedView("mailbox", {}, inConsole))
    expect(screen.getByText("阅读邮件")).toBeTruthy()
    expect(screen.getByText("创建邮件草稿")).toBeTruthy()
    expect(screen.queryByText("发送邮件")).toBeNull()
    expect(screen.getByText(/需你逐次批准/)).toBeTruthy()
    const bind = await screen.findByRole("button", { name: "绑定邮箱" })
    fireEvent.click(bind)
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(answers).not.toHaveBeenCalled()
    fireEvent.click(bind)
    fireEvent.change(screen.getByLabelText("邮箱地址"), {
      target: { value: "member@qq.com" },
    })
    fireEvent.change(screen.getByLabelText("邮箱授权码"), {
      target: { value: "app-code" },
    })
    fireEvent.click(screen.getByRole("button", { name: "验证并授权" }))
    await waitFor(() =>
      expect(answers.mock.calls).toEqual([["r1", "q1", "connect", 5]])
    )
    expect(calls).toEqual([base, base + "/mailbox/connect"])
    expect(screen.queryByLabelText("邮箱授权码")).toBeNull()
  }
)

test("mailbox status failures allow retry or skip without stale access", async () => {
  withFetch((url) => {
    calls.push(url)
    if (calls.length === 1) return jsonResponse({}, 503)
    if (calls.length === 2) return jsonResponse([])
    return jsonResponse([{ provider: "mailbox", status: "connected" }])
  })
  render(scopedView("mailbox"))
  fireEvent.click(await screen.findByRole("button", { name: "重试" }))
  await screen.findByText("未找到匹配的集成")
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  await screen.findByRole("button", { name: "允许并继续" })
  allow()
  await screen.findByText("集成连接已变更，请重新确认账号。")
  expect(answers).not.toHaveBeenCalled()
  await skip()
  expect(answers.mock.calls).toEqual([["r1", "q1", "cancel"]])
})

test("free-form drafts and unknown decisions cannot grant integration access", () => {
  function Harness() {
    const [runs, setRuns] = React.useState([
      { id: "r1", status: "awaiting_input", questions: [question("feishu")] },
    ])
    const { answerDraft, answerQuestion } = useAgentQuestions(
      runs,
      setRuns,
      React.useRef(false),
      React.useRef(null),
      async (...args) => {
        await answers(...args)
        return { ...question("feishu"), answer: args[2] }
      },
      () => {}
    )
    return (
      <button
        onClick={() => {
          answerDraft("connect")
          answerDraft("cancel")
          void answerQuestion("r1", "q1", "something else")
        }}
      >
        submit
      </button>
    )
  }
  render(<Harness />)
  fireEvent.click(screen.getByRole("button"))
  expect(answers).not.toHaveBeenCalled()
})

test("an existing connection only needs one explicit confirmation", async () => {
  withFetch((url) => {
    calls.push(url)
    return jsonResponse([
      { provider: "feishu", configured: true, status: "connected" },
    ])
  })
  render(view("feishu"))
  expect(calls).toHaveLength(0)
  allow()
  allow()
  await waitFor(() =>
    expect(answers.mock.calls).toEqual([["r1", "q1", "connect"]])
  )
  expect(calls).toEqual([base])
  expect(window.open).not.toHaveBeenCalled()
})

test("Dida opens a separate window and checks the callback result without passing codes into chat", async () => {
  let installed = false
  const authUrl = "https://dida365.com/oauth/authorize?state=private"
  withFetch((url, init) => {
    calls.push(url)
    if (url === base + "/dida/callback") {
      expect(init?.body).toBe(JSON.stringify({ state: "private" }))
      return jsonResponse({
        provider: "dida",
        configured: true,
        status: installed ? "connected" : "disconnected",
      })
    }
    if (url === base)
      return jsonResponse([
        { provider: "feishu", configured: true, status: "connected" },
        {
          provider: "dida",
          configured: true,
          status: installed ? "connected" : "reauthorization_required",
        },
      ])
    return jsonResponse({
      mode: "redirect",
      authorization_url: authUrl,
      poll_seconds: 5,
      state: "private",
    })
  })
  render(view("dida"))
  allow()
  await screen.findByText("等待平台授权")
  expect(popup.location.href).toBe(authUrl)
  expect(screen.getByRole("link").getAttribute("rel")).toBe(
    "noopener noreferrer"
  )
  expect(answers).not.toHaveBeenCalled()
  installed = true
  await waitFor(() =>
    expect(answers.mock.calls).toEqual([["r1", "q1", "connect"]])
  )
  expect(calls[1]).toBe(base + "/dida/authorize")
  expect(calls.slice(2).every((url) => url === base + "/dida/callback")).toBe(true)
  expect(popup.close).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole("link")).toBeNull()
})

test("Feishu advances from application registration to login even with popups blocked", async () => {
  window.open = mock(() => null)
  const step = { mode: "device", state: "private", poll_seconds: 5 }
  let confirmed = false
  withFetch((url, init) => {
    const entry = {
      provider: "feishu",
      configured: true,
      status: "disconnected",
    }
    if (url === base) return jsonResponse([entry])
    if (url.endsWith("/authorize"))
      return jsonResponse({
        ...step,
        phase: "application",
        authorization_url: "https://open.feishu.cn/page/cli",
      })
    calls.push(String(init?.body))
    if (calls.length === 1)
      return jsonResponse({
        ...entry,
        authorization: {
          ...step,
          phase: "login",
          authorization_url: "https://accounts.feishu.cn/device",
        },
      })
    return jsonResponse({
      ...entry,
      status: confirmed ? "connected" : "disconnected",
    })
  })
  render(view("feishu"))
  allow()
  await screen.findByText(/请在飞书或 Lark 页面创建个人应用/)
  await screen.findByText(/个人应用已创建/)
  expect(screen.getByRole("link").getAttribute("href")).toBe(
    "https://accounts.feishu.cn/device"
  )
  expect(answers).not.toHaveBeenCalled()
  confirmed = true
  await waitFor(() =>
    expect(answers.mock.calls).toEqual([["r1", "q1", "connect"]])
  )
  expect(
    calls.every((body) => body === JSON.stringify({ state: "private" }))
  ).toBe(true)
})

test.each([
  {
    provider: "github" as const,
    code: "DCBA-4321",
    link: "https://github.com/login/device",
  },
  {
    provider: "notion" as const,
    code: "CBA-321",
    link: "https://app.notion.com/workers/cli-login?verificationCode=CBA-321",
  },
])("device consent shows the code and submits only the confirmed decision", async ({
  provider,
  code,
  link,
}) => {
  const entry = { provider, configured: true, status: "disconnected" }
  let confirmed = false
  withFetch((url, init) => {
    if (url === base) return jsonResponse([entry])
    if (url.endsWith("/authorize"))
      return jsonResponse({
        mode: "device",
        state: "mine",
        poll_seconds: 5,
        user_code: code,
        authorization_url: link,
      })
    calls.push(String(init?.body))
    return jsonResponse(confirmed ? { ...entry, status: "connected" } : entry)
  })
  render(view(provider))
  if (provider === "notion")
    expect(screen.getByText(/Notion 工作区正式成员/)).toBeTruthy()
  allow()
  await screen.findByText(code)
  expect(screen.getByRole("link").getAttribute("href")).toBe(link)
  expect(window.open).not.toHaveBeenCalled()
  expect(answers).not.toHaveBeenCalled()
  confirmed = true
  await waitFor(() =>
    expect(answers.mock.calls).toEqual([["r1", "q1", "connect"]])
  )
  expect(calls.length).toBeGreaterThan(0)
  expect(
    calls.every((body) => body === JSON.stringify({ state: "mine" }))
  ).toBe(true)
  expect(screen.queryByText(code)).toBeNull()
})

test("GitHub consent clears an expired code and does not grant access", async () => {
  withFetch((url) => {
    if (url === base)
      return jsonResponse([
        { provider: "github", configured: true, status: "disconnected" },
      ])
    calls.push(url)
    return jsonResponse({
      mode: "device",
      state: "mine",
      poll_seconds: 5,
      expires_in: 0,
      user_code: "DCBA-4321",
      authorization_url: "https://github.com/login/device",
    })
  })
  render(view("github"))
  allow()
  await screen.findByText("授权已超时，请重新安装。")
  expect(screen.queryByText("DCBA-4321")).toBeNull()
  expect(calls).toEqual([base + "/github/authorize"])
  expect(answers).not.toHaveBeenCalled()
})

test("skipping while a device callback is in flight never uninstalls or grants access", async () => {
  let finish!: (value: Response) => void
  const provider = "tencent_meeting"
  withFetch((url, init) => {
    calls.push((init?.method ?? "GET") + " " + url)
    if (url === base)
      return jsonResponse([
        { provider, configured: true, status: "disconnected" },
      ])
    if (url.endsWith("/authorize"))
      return jsonResponse({
        mode: "device",
        state: "mine",
        poll_seconds: 5,
        authorization_url: "https://meeting.tencent.com/authorize",
      })
    if (url.endsWith("/callback"))
      return new Promise((resolve) => {
        finish = resolve
      })
    calls.push(String(init?.body))
    return new Response(null, { status: 204 })
  })
  render(view(provider))
  allow()
  await waitFor(() => expect(finish).toBeFunction())
  await skip()
  finish(jsonResponse({ provider, status: "connected" }))
  await new Promise((resolve) => realTimer(resolve, 30))
  expect(answers.mock.calls).toEqual([["r1", "q1", "cancel"]])
  expect(calls.slice(-2)).toEqual([
    "POST " + base + "/tencent_meeting/cancel",
    '{"state":"mine"}',
  ])
  expect(popup.close).toHaveBeenCalledTimes(1)
})

test("skipping a cold install cancels the late state without opening a provider page", async () => {
  let finish!: (response: Response) => void
  withFetch((url, init) => {
    if (url === base)
      return jsonResponse([
        { provider: "dida", configured: true, status: "disconnected" },
      ])
    if (url.endsWith("/authorize"))
      return new Promise((resolve) => {
        finish = resolve
      })
    calls.push(url, String(init?.body))
    return new Response(null, { status: 204 })
  })
  render(view("dida"))
  allow()
  await waitFor(() => expect(finish).toBeFunction())
  await skip()
  finish(
    jsonResponse({
      mode: "redirect",
      authorization_url: "https://dida365.com/oauth/authorize",
      state: "late",
      poll_seconds: 5,
    })
  )
  await waitFor(() =>
    expect(calls).toEqual([base + "/dida/cancel", '{"state":"late"}'])
  )
  expect(answers.mock.calls).toEqual([["r1", "q1", "cancel"]])
  expect(popup.location.href).toBe("about:blank")
})

test("a changed state or unexpected origin cannot advance Feishu authorization", async () => {
  const step = {
    mode: "device",
    authorization_url: "https://open.feishu.cn/page/cli",
    state: "mine",
    poll_seconds: 5,
  }
  let next = { ...step, state: "other" }
  withFetch((url) => {
    const entry = {
      provider: "feishu",
      configured: true,
      status: "disconnected",
    }
    if (url === base) return jsonResponse([entry])
    if (url.endsWith("/authorize")) return jsonResponse(step)
    return jsonResponse({ ...entry, authorization: next })
  })
  render(view("feishu"))
  for (const invalid of [
    { ...step, state: "other" },
    { ...step, authorization_url: "https://unknown.example/authorize" },
  ]) {
    next = invalid
    allow()
    await screen.findByRole("alert")
    expect(screen.queryByRole("link")).toBeNull()
    expect(popup.location.href).toBe(step.authorization_url)
    expect(answers).not.toHaveBeenCalled()
  }
})

test("switching workspaces while checking a connection cannot resume the old task", async () => {
  let finish!: (value: Response) => void
  withFetch(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const page = render(view("feishu"))
  allow()
  session.selectedWorkspaceId = "ws-2"
  page.rerender(view("feishu"))
  finish(
    jsonResponse([
      { provider: "feishu", configured: true, status: "connected" },
    ])
  )
  await new Promise((resolve) => realTimer(resolve, 20))
  expect(answers).not.toHaveBeenCalled()
  expect(window.open).not.toHaveBeenCalled()
})

test("unsafe authorization URLs and unavailable installations allow retry or skip", async () => {
  let configured = false
  withFetch((url) =>
    url === base
      ? jsonResponse([{ provider: "dida", configured, status: "disconnected" }])
      : jsonResponse({
          mode: "redirect",
          authorization_url: "javascript:void(0)",
        })
  )
  render(view("dida"))
  allow()
  expect((await screen.findByRole("alert")).textContent).toContain(
    "OpenSandbox"
  )
  configured = true
  allow()
  expect((await screen.findByRole("alert")).textContent).toContain(
    "平台返回的授权信息无效"
  )
  expect(screen.queryByRole("link")).toBeNull()
  expect(answers).not.toHaveBeenCalled()
  await skip()
  expect(answers.mock.calls).toEqual([["r1", "q1", "cancel"]])
})

test("one localized history entry replaces each connection event without hiding ordinary questions", () => {
  const decision = { ...question("tencent_meeting"), answer: "connect" }
  const normal = {
    ...question("dida"),
    id: "q2",
    integration: null,
    answer: "a",
  }
  const calls = ["connect_integration", "ask_user"].map((tool_name) => ({
    type: "tool",
    turn: 2,
    status: "succeeded",
    tool_name,
  }))
  expect(questionSteps(calls, calls, [normal, decision])).toEqual([
    decision,
    normal,
  ])
  expect(builtinToolDisplayName("connect_integration", t)).toBe("连接集成")
  const page = render(<AnsweredQuestionStep question={decision} t={t} />)
  const allowed = screen.getByRole("button", { name: "已允许使用腾讯会议" })
  expect(
    allowed.querySelector('img[src="/integration-icons/tencent-meeting.png"]')
  ).toBeTruthy()
  fireEvent.click(allowed)
  expect(screen.getByText("允许本次任务使用腾讯会议吗？")).toBeTruthy()
  page.rerender(
    <AnsweredQuestionStep question={{ ...decision, answer: "cancel" }} t={t} />
  )
  expect(screen.getByRole("button", { name: "已跳过腾讯会议" })).toBeTruthy()
})
