/* @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { AgentFilePicker } from "@/components/agents/agent-file-picker"
import type { TFunction } from "@/i18n"
import type {
  AgentIntegration,
  AgentIntegrationSelection,
} from "@/lib/api/agents"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"
import { translate } from "./helpers/translations"

const t: TFunction = (key, values) => translate("zh-Hans", key, values)
const session = makeSession()
mockUseSession(session)
const fetchBefore = globalThis.fetch
const base = "/api/v1/workspaces/ws-1/integrations"
const calls: string[] = []
const choices: AgentIntegrationSelection[] = []
const onSubmit = mock(() => {})
const mail = { provider: "mailbox", configured: true, status: "disconnected" }
const github = { provider: "github", configured: true, status: "connected" }
const enabled: AgentIntegration[] = [
  {
    provider: "mailbox",
    operations: ["read_email", "list_emails", "list_folders", "search_emails"],
  },
  { provider: "github", operations: ["get_repo"] },
  { provider: "dida", operations: [] },
]

beforeEach(() => {
  choices.length = calls.length = 0
  onSubmit.mockClear()
  withFetch((url) => {
    calls.push(url)
    return jsonResponse([mail, github])
  })
})
afterEach(() => {
  cleanup()
  globalThis.fetch = fetchBefore
})

function compose(integrations = enabled) {
  renderPage(
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <textarea
        className="bui-prompt-input"
        aria-label="message"
        defaultValue="read messages"
      />
      <AgentFilePicker
        t={t}
        disabled={false}
        onFiles={() => {}}
        integrationWorkspaceId="ws-1"
        integrations={integrations}
        selectedIntegration={{ provider: "mailbox", operation: "read_email" }}
        onIntegrationChange={(choice) => {
          if (choice) choices.push(choice)
        }}
      />
    </form>
  )
  fireEvent.keyDown(screen.getByRole("button"), { key: "ArrowDown" })
}

async function open(name: string) {
  compose()
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  await screen.findByRole("dialog", { name })
}

test("the plus menu lists only declared services with icons and operation summaries, not account data", async () => {
  compose()
  const mailbox = await screen.findByRole("menuitem", { name: "邮箱" })
  expect(screen.getByText("添加")).toBeTruthy()
  expect(screen.getByText("集成")).toBeTruthy()
  expect(screen.getAllByRole("menuitem")).toHaveLength(4)
  expect(mailbox.textContent).toContain("阅读邮件")
  expect(mailbox.textContent).toContain("4 项操作")
  expect(
    mailbox.querySelector('img[src="/integration-icons/mailbox.svg"]')
  ).toBeTruthy()
  expect(mailbox.hasAttribute("data-current")).toBe(true)
  expect(screen.queryByText("滴答清单")).toBeNull()
  expect(
    screen.getByRole("menuitem", { name: "GitHub" }).textContent
  ).toContain("读取 GitHub 仓库详情")
  expect(calls).toEqual([])
  fireEvent.click(mailbox)
  await screen.findByText("指定操作（可选）")
  expect(screen.queryByText("发送邮件")).toBeNull()
  const read = screen.getByRole("button", { name: "阅读邮件" })
  expect(read.getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(read)
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByLabelText("message"))
  )
  expect(choices).toEqual([{ provider: "mailbox", operation: "read_email" }])
  expect(calls).toEqual([base])
  expect(onSubmit).not.toHaveBeenCalled()
})

test("empty scopes preserve the standalone file menu", async () => {
  compose([])
  await screen.findByRole("menuitem", { name: "选择文件" })
  expect(screen.getAllByRole("menuitem")).toHaveLength(2)
  expect(screen.queryByText("集成")).toBeNull()
  expect(calls).toEqual([])
})

test("a connected provider is selectable without signing in again", async () => {
  await open("GitHub")
  await screen.findByText(/已连接/)
  expect(screen.queryByText("连接账号")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "本次使用GitHub" }))
  expect(choices).toEqual([{ provider: "github" }])
  expect(calls).toEqual([base])
})

test("mailbox binding submits only the secure form and leaves the message and Agent consent untouched", async () => {
  withFetch((url, init) => {
    calls.push(url)
    if (url === base) return jsonResponse([mail])
    expect(url).toBe(base + "/mailbox/connect")
    expect(JSON.parse(String(init?.body)).password).toBe("code")
    return jsonResponse({
      ...mail,
      status: "connected",
      mailbox_email: "member@qq.com",
    })
  })
  await open("邮箱")
  fireEvent.click(await screen.findByRole("button", { name: "绑定邮箱" }))
  fireEvent.change(screen.getByLabelText("邮箱地址"), {
    target: { value: "member@qq.com" },
  })
  fireEvent.change(screen.getByLabelText("邮箱授权码"), {
    target: { value: "code" },
  })
  expect(screen.queryByText("验证并授权")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "验证并绑定" }))
  await screen.findByText("member@qq.com")
  expect(screen.getByDisplayValue("read messages")).toBeTruthy()
  expect(choices).toEqual([])
  expect(calls).toEqual([base, base + "/mailbox/connect"])
  expect(onSubmit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "关闭" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("a personal CLI account can be connected or cancelled without granting Agent access", async () => {
  withFetch((url) => {
    calls.push(url)
    if (url === base)
      return jsonResponse([{ ...github, status: "disconnected" }])
    if (url.endsWith("/cancel")) return new Response(null, { status: 204 })
    return jsonResponse({
      mode: "device",
      state: "attempt",
      poll_seconds: 5,
      user_code: "DCBA-4321",
      authorization_url: "https://github.com/login/device",
    })
  })
  await open("GitHub")
  fireEvent.click(await screen.findByRole("button", { name: "连接账号" }))
  await screen.findByText("DCBA-4321")
  expect(
    screen.getByRole("link", { name: "前往授权" }).getAttribute("rel")
  ).toBe("noopener noreferrer")
  expect(
    screen
      .getByRole("button", { name: "本次使用GitHub" })
      .hasAttribute("disabled")
  ).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "取消" }))
  await waitFor(() => expect(calls.at(-1)).toBe(base + "/github/cancel"))
  expect(screen.queryByText("DCBA-4321")).toBeNull()
  expect(choices).toEqual([])
})

test("failed lookups can retry and an unavailable CLI provider cannot be selected", async () => {
  withFetch((url) => {
    calls.push(url)
    if (calls.length === 1) return jsonResponse({}, 503)
    if (calls.length === 2) return jsonResponse([])
    return jsonResponse([{ ...github, configured: false }])
  })
  await open("GitHub")
  fireEvent.click(await screen.findByRole("button", { name: "重试" }))
  await screen.findByText("所选集成工具不可用，请重新选择。")
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  await screen.findByText(/OpenSandbox/)
  expect(screen.queryByRole("button", { name: "本次使用GitHub" })).toBeNull()
  expect(choices).toEqual([])
})
