/* @jsxImportSource react */
import * as React from "react"
import { afterEach, beforeEach, expect, mock, test } from "bun:test"

import { ToolsCatalogTabs } from "@/components/tools/catalog-tabs"
import { ToolPicker } from "@/components/tools/tool-picker"
import { IntegrationOAuthCallbackPage } from "@/components/tools/integration-oauth-callback"
import { InlineToolApproval } from "@/components/agents/inline-tool-approval"
import {
  IntegrationsCatalog,
  IntegrationsPage,
} from "@/components/tools/integrations-page"
import { LanguageProvider } from "@/contexts/language-provider"
import type { Integration } from "@/lib/api/integrations"
import type { AgentIntegration, AgentToolCall } from "@/lib/api/agents"
import type { ToolSummary } from "@/lib/api/tools"
import { translate } from "./helpers/translations"
import {  type Language, type TFunction } from "@/i18n"
import { integrationToolName } from "@/lib/integrations"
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
  screen,
  waitFor,
  withFetch,
  within,
} from "./helpers/dom"
import { sseFrame, sseResponse, sseStreamResponse } from "./helpers/run-stream"

const workspace = "11111111-1111-4111-8111-111111111111"
const state = `${workspace}.dida.${"s".repeat(43)}`
const feishuState = state.replace("dida", "feishu")
const feishuPath = `/api/v1/workspaces/${workspace}/integrations/feishu`
const navigation = { search: "", pathname: "/app/tools/integrations" }
const notifications: Array<[string, string]> = []
const session = makeSession({
  selectedWorkspaceId: workspace,
  notify: (kind: string, message: string) =>
    notifications.push([kind, message]),
})
mockUseSession(session)
mockNextNavigation(navigation)
mockNextImage()
mockNextLink()
const originalAssign = window.location.assign
const originalOpen = window.open
const originalTimeout = globalThis.setTimeout
const requests: Array<{ url: string; method: string; body: unknown }> = []
let installations: Integration[]

beforeEach(() => {
  installations = ["dida", "feishu", "tencent_meeting", "github", "notion", "mailbox"].map(
    (provider) => ({
      provider,
      status: "disconnected",
      configured: true,
      expires_at: null,
      source_id: null,
    })
  ) as Integration[]
  requests.length = 0
  notifications.length = 0
  navigation.search = ""
  session.selectedWorkspaceId = workspace
  window.location.assign = mock(() => {})
  window.open = mock(() => null)
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? "GET"
    requests.push({
      url,
      method,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    })
    if (url.endsWith("/integrations/weixin"))
      return jsonResponse({
        agents: [],
        agent_id: null,
        status: "disconnected",
        last_error: null,
      })
    if (url.endsWith("/mailbox/connect")) {
      const mailbox = installations.find(
        (entry) => entry.provider === "mailbox"
      )!
      mailbox.status = "connected"
      mailbox.mailbox_email = JSON.parse(String(init?.body)).email
      return jsonResponse(mailbox)
    }
    if (url.endsWith("/authorize"))
      return jsonResponse({
        authorization_url:
          "https://dida365.com/oauth/authorize?client_id=application",
        state,
        mode: "redirect",
        poll_seconds: 5,
      })
    if (url === `${feishuPath}/reauthorize`)
      return jsonResponse({
        authorization_url: "https://accounts.feishu.cn/device",
        state: feishuState,
        mode: "device",
        phase: "login",
        poll_seconds: 5,
      })
    if (url === `${feishuPath}/callback`) return jsonResponse(installations[1])
    if (url.endsWith("/callback"))
      return jsonResponse({
        ...installations[0],
        status: "connected",
        source_id: "source",
      })
    if (method === "DELETE") {
      const provider = url.split("/").at(-1)
      installations = installations.map((entry) =>
        entry.provider === provider
          ? { ...entry, status: "disconnected", source_id: null }
          : entry
      )
      return jsonResponse(
        installations.find((entry) => entry.provider === provider)
      )
    }
    if (url.endsWith("/application"))
      return jsonResponse({
        client_id: "existing-client",
        has_client_secret: true,
        scopes: ["tasks:read", "tasks:write"],
        redirect_uri:
          "https://nexaflow.example/app/tools/integrations/callback",
      })
    if (url.endsWith("/sync"))
      return jsonResponse(
        installations.find((entry) => entry.provider === url.split("/").at(-2))
      )
    return jsonResponse(installations)
  }) as typeof fetch
})

afterEach(() => {
  cleanup()
  window.location.assign = originalAssign
  window.open = originalOpen
  globalThis.setTimeout = originalTimeout
})

function catalog() {
  return renderPage(
    <IntegrationsCatalog token="token" workspaceId={workspace} />
  )
}

async function card(name = "滴答清单") {
  return await screen.findByRole("article", { name })
}

test("places a stable integration link to the right of MCP without authorizing anything by default", async () => {
  const changed = mock(() => {})
  const view = renderPage(
    <ToolsCatalogTabs activeKind="builtin" onKindChange={changed} />
  )
  const controls = Array.from(
    screen.getByRole("group", { name: "工具" }).children
  )
  expect(controls.map((control) => control.textContent)).toEqual([
    "技能",
    "MCP",
    "集成",
  ])
  expect(screen.getByRole("link", { name: "集成" }).getAttribute("href")).toBe(
    "/app/tools/integrations"
  )
  fireEvent.click(screen.getByRole("button", { name: "MCP" }))
  expect(changed).toHaveBeenCalledWith("mcp")
  view.unmount()
  catalog()
  await card()
  expect(screen.getAllByText("未安装")).toHaveLength(6)
  expect(screen.queryByRole("button", { name: "重新授权" })).toBeNull()
  expect(requests[0]?.url).toBe(`/api/v1/workspaces/${workspace}/integrations`)
  expect(requests.every((request) => request.method === "GET")).toBe(true)
})

test("missing OpenSandbox blocks CLI installation and updates but allows uninstall", async () => {
  for (const entry of installations)
    entry.configured = entry.provider === "mailbox"
  installations[1]!.status = "connected"
  installations[2]!.status = "reauthorization_required"
  catalog()
  const dida = within(await card())
  const feishu = within(await card("飞书"))
  const meeting = within(await card("腾讯会议"))
  expect(
    screen.getByText("微信和邮箱可直接连接。其他集成需要管理员启用 OpenSandbox。")
  ).toBeTruthy()
  expect(
    within(await card("邮箱"))
      .getByRole("button", { name: "安装" })
      .hasAttribute("disabled")
  ).toBe(false)
  for (const button of [
    dida.getByRole("button", { name: "安装" }),
    feishu.getByRole("button", { name: "更新工具" }),
    feishu.getByRole("button", { name: "重新授权" }),
    meeting.getByRole("button", { name: "重新认证" }),
  ]) {
    expect(button.hasAttribute("disabled")).toBe(true)
    fireEvent.click(button)
  }
  expect(requests.every((request) => request.method === "GET")).toBe(true)
  expect(
    meeting.getByRole("button", { name: "卸载" }).hasAttribute("disabled")
  ).toBe(false)
  fireEvent.click(feishu.getByRole("button", { name: "卸载" }))
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "卸载",
    })
  )
  await waitFor(() => expect(feishu.getByText("未安装")).toBeTruthy())
  expect(
    feishu.getByRole("button", { name: "安装" }).hasAttribute("disabled")
  ).toBe(true)
})

function fillMailboxField(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

async function openMailbox(email: string) {
  const mailbox = within(await card("邮箱"))
  fireEvent.click(mailbox.getByRole("button", { name: "安装" }))
  await screen.findByRole("dialog", { name: "绑定邮箱" })
  expect(screen.getByText(/邮件和附件内容可能会发送给所选模型/)).toBeTruthy()
  fillMailboxField("邮箱地址", email)
  return mailbox
}

test.each(["qq.com", "foxmail.com", "163.com", "126.com"])(
  "connects %s with TLS presets and no OAuth",
  async (suffix) => {
    catalog()
    const email = `user@${suffix}`
    const mailbox = await openMailbox(email)
    const domain = suffix === "foxmail.com" ? "qq.com" : suffix
    expect(screen.queryByLabelText("IMAP 主机")).toBeNull()
    const link = screen.getByRole("link", { name: "获取授权码" })
    expect(link.getAttribute("href")).toBe(`https://mail.${domain}/`)
    expect(link.getAttribute("target")).toBe("_blank")
    expect(link.getAttribute("rel")).toBe("noopener noreferrer")
    expect(
      screen.getByText(domain === "qq.com" ? /登录 QQ 邮箱/ : /POP\/SMTP\/IMAP/)
    ).toBeTruthy()
    expect(screen.getByLabelText("邮箱授权码").getAttribute("type")).toBe(
      "password"
    )
    fillMailboxField("邮箱授权码", "test-code")
    fireEvent.click(screen.getByRole("button", { name: "验证并绑定" }))
    await mailbox.findByText(email)
    expect(requests.slice(2)).toEqual([
      {
        url: `/api/v1/workspaces/${workspace}/integrations/mailbox/connect`,
        method: "POST",
        body: {
          email,
          password: "test-code",
          imap_host: `imap.${domain}`,
          smtp_host: `smtp.${domain}`,
          smtp_port: 465,
        },
      },
    ])
    expect(window.open).not.toHaveBeenCalled()
    expect(window.location.assign).not.toHaveBeenCalled()
    expect(notifications).toEqual([["success", "邮箱已绑定"]])
    expect(screen.queryByRole("dialog")).toBeNull()
    fireEvent.click(mailbox.getByRole("button", { name: "重新绑定" }))
    expect(screen.getByDisplayValue(email)).toBeTruthy()
    expect(
      screen.getByRole("link", { name: "获取授权码" }).getAttribute("href")
    ).toBe(`https://mail.${domain}/`)
    expect(
      (screen.getByLabelText("邮箱授权码") as HTMLInputElement).value
    ).toBe("")
    expect(screen.getByText(/需再次授权 Agent 使用此邮箱/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(requests).toHaveLength(3)
  }
)

test("updates the authorization link only for recognized mailbox domains", async () => {
  catalog()
  await openMailbox("")
  const link = () => screen.queryByRole("link", { name: "获取授权码" })
  expect(link()).toBeNull()
  fillMailboxField("邮箱地址", "user@QQ.COM")
  expect(link()?.getAttribute("href")).toBe("https://mail.qq.com/")
  fillMailboxField("邮箱地址", "user@126.com")
  expect(link()?.getAttribute("href")).toBe("https://mail.126.com/")
  for (const email of ["user@qq.com@example.com", "user@163.com.example"]) {
    fillMailboxField("邮箱地址", email)
    expect(link()).toBeNull()
    expect(screen.getByText(/生成客户端授权码或应用专用密码/)).toBeTruthy()
  }
  expect(requests).toHaveLength(2)
})

test("custom servers support STARTTLS and changing a server clears the code", async () => {
  catalog()
  const mailbox = await openMailbox("user@163.com.example")
  fillMailboxField("IMAP 主机", "imap.example.org")
  fillMailboxField("邮箱授权码", "stale")
  fillMailboxField("SMTP 主机", "smtp.example.org")
  expect((screen.getByLabelText("邮箱授权码") as HTMLInputElement).value).toBe(
    ""
  )
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "SMTP 端口和加密方式" })
  )
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "587 · STARTTLS" })
  )
  fillMailboxField("邮箱授权码", "new-code")
  fireEvent.click(screen.getByRole("button", { name: "验证并绑定" }))
  await mailbox.findByText("已安装")
  expect(requests.at(-1)?.body).toEqual({
    email: "user@163.com.example",
    password: "new-code",
    imap_host: "imap.example.org",
    smtp_host: "smtp.example.org",
    smtp_port: 587,
  })
  fireEvent.click(mailbox.getByRole("button", { name: "更新工具" }))
  await waitFor(() => expect(requests.at(-1)?.url).toEndWith("/mailbox/sync"))
  fireEvent.click(mailbox.getByRole("button", { name: "卸载" }))
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "卸载",
    })
  )
  await mailbox.findByText("未安装")
  expect(mailbox.queryByText("user@163.com.example")).toBeNull()
})

test("failed verification clears the code and leaves the existing account in place", async () => {
  const mailbox = installations.find((entry) => entry.provider === "mailbox")!
  mailbox.status = "connected"
  mailbox.mailbox_email = "existing@qq.com"
  catalog()
  const entry = within(await card("邮箱"))
  fireEvent.click(entry.getByRole("button", { name: "重新绑定" }))
  withFetch(() => jsonResponse({ detail: "Mailbox verification failed." }, 400))
  fillMailboxField("邮箱地址", "new@qq.com")
  fillMailboxField("邮箱授权码", "test-code")
  fireEvent.click(screen.getByRole("button", { name: "验证并绑定" }))
  expect((await screen.findByRole("alert")).textContent).toContain(
    "邮箱验证失败"
  )
  expect((screen.getByLabelText("邮箱授权码") as HTMLInputElement).value).toBe(
    ""
  )
  fireEvent.click(screen.getByRole("button", { name: "取消" }))
  expect(entry.getByText("existing@qq.com")).toBeTruthy()
})

test("switching workspaces aborts verification and ignores late account data", async () => {
  const view = renderPage(<IntegrationsPage />)
  await openMailbox("user@qq.com")
  let finish!: (response: Response) => void
  let signal: AbortSignal | null | undefined
  const fetch = globalThis.fetch
  globalThis.fetch = ((input, init) =>
    String(input).endsWith("/mailbox/connect")
      ? new Promise<Response>((resolve) => {
          signal = init?.signal
          finish = resolve
        })
      : fetch(input, init)) as typeof fetch
  fillMailboxField("邮箱授权码", "test-code")
  fireEvent.click(screen.getByRole("button", { name: "验证并绑定" }))
  expect(
    screen
      .getByRole("button", { name: "正在验证邮箱…" })
      .hasAttribute("disabled")
  ).toBe(true)
  session.selectedWorkspaceId = "other"
  view.rerender(
    <LanguageProvider defaultLanguage="zh-Hans">
      <IntegrationsPage />
    </LanguageProvider>
  )
  expect(signal?.aborted).toBe(true)
  finish(
    jsonResponse({
      provider: "mailbox",
      status: "connected",
      mailbox_email: "user@qq.com",
    })
  )
  await card("邮箱")
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.queryByText("user@qq.com")).toBeNull()
  expect(notifications).toEqual([])
})

test("preparing one integration leaves another install available, even across a search", async () => {
  const fetch = globalThis.fetch
  const started = new Map<string, AbortSignal>()
  let finish!: (response: Response) => void
  globalThis.fetch = ((input, init) => {
    if (!String(input).endsWith("/authorize")) return fetch(input, init)
    const provider = String(input).split("/").at(-2)!
    expect(new Headers(init?.headers).get("Accept")).toBe("text/event-stream")
    started.set(provider, init!.signal!)
    return new Promise<Response>((resolve) => {
      if (provider === "github") finish = resolve
    })
  }) as typeof fetch
  catalog()
  const github = within(await card("GitHub"))
  const notion = within(await card("Notion"))
  fireEvent.click(github.getByRole("button", { name: "安装" }))
  expect(
    notion.getByRole("button", { name: "安装" }).hasAttribute("disabled")
  ).toBe(false)
  fireEvent.click(notion.getByRole("button", { name: "安装" }))
  expect([...started.keys()]).toEqual(["github", "notion"])
  const search = screen.getByRole("searchbox")
  fireEvent.change(search, { target: { value: "Notion" } })
  expect(screen.queryByRole("article", { name: "GitHub" })).toBeNull()
  fireEvent.click(notion.getByRole("button", { name: "取消" }))
  expect(started.get("notion")?.aborted).toBe(true)
  expect(started.get("github")?.aborted).toBe(false)
  finish(
    sseResponse([{ type: "complete", authorization: githubAuthorization }])
  )
  fireEvent.change(search, { target: { value: "" } })
  const restored = within(await card("GitHub"))
  await restored.findByText("待授权")
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(restored.getByRole("button", { name: "查看授权" }))
  expect(await screen.findByText(githubAuthorization.user_code)).toBeTruthy()
})

test("streams each install stage and keeps a terminal server error on the same card", async () => {
  const fetch = globalThis.fetch
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const response = sseStreamResponse(
    new ReadableStream({
      start(controller) {
        stream = controller
      },
    })
  )
  const send = (event: unknown) =>
    stream.enqueue(new TextEncoder().encode(sseFrame(event)))
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith("/authorize")
      ? response
      : fetch(input, init)) as typeof fetch
  catalog()
  const github = within(await card("GitHub"))
  fireEvent.click(github.getByRole("button", { name: "安装" }))
  send({ type: "progress", stage: "waiting" })
  await github.findByText("沙箱繁忙，正在等待空位…")
  send({ type: "keep-alive" })
  send({ type: "progress", stage: "download" })
  await github.findByText("正在下载并验证安装包…")
  send({
    type: "error",
    status: 503,
    detail:
      "Integration CLI verification failed. Check the package and execution image.",
  })
  await github.findByText("安装失败")
  expect(github.getByRole("alert").textContent).toContain("校验")
  expect(github.queryByRole("status")).toBeNull()
  expect(
    github.getByRole("button", { name: "安装" }).hasAttribute("disabled")
  ).toBe(false)
})

test("an interrupted installation stream does not replay the authorization POST", async () => {
  const fetch = globalThis.fetch
  const install = mock(() =>
    sseResponse([{ type: "progress", stage: "cache" }])
  )
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith("/authorize")
      ? install()
      : fetch(input, init)) as typeof fetch
  catalog()
  const github = within(await card("GitHub"))
  fireEvent.click(github.getByRole("button", { name: "安装" }))
  await github.findByText("暂时无法连接集成服务，请稍后重试。")
  expect(install).toHaveBeenCalledTimes(1)
})

test("a stalled installer times out, aborts the request and allows another attempt", async () => {
  const fetch = globalThis.fetch
  let signal: AbortSignal | undefined
  globalThis.fetch = ((input, init) => {
    if (!String(input).endsWith("/authorize")) return fetch(input, init)
    signal = init?.signal ?? undefined
    return new Promise<Response>(() => {})
  }) as typeof fetch
  globalThis.setTimeout = ((callback: () => void, delay?: number) =>
    originalTimeout(
      callback,
      delay === 270_000 ? 5 : delay
    )) as typeof setTimeout
  catalog()
  const github = within(await card("GitHub"))
  fireEvent.click(github.getByRole("button", { name: "安装" }))
  await github.findByText("安装准备超时，请重试。")
  expect(signal?.aborted).toBe(true)
  expect(github.queryByRole("status")).toBeNull()
  expect(
    github.getByRole("button", { name: "安装" }).hasAttribute("disabled")
  ).toBe(false)
})

test("an authorization error remains visible on its card after the notification", async () => {
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith("/authorize")
      ? jsonResponse(
          {
            detail: "Integration authorization failed. Please authorize again.",
          },
          502
        )
      : fetch(input, init)) as typeof fetch
  catalog()
  const github = within(await card("GitHub"))
  fireEvent.click(github.getByRole("button", { name: "安装" }))
  await waitFor(() => expect(notifications).toHaveLength(1))
  expect(github.queryByRole("alert")?.textContent).toContain("平台授权失败")
})

test("CLI installation progress appears before OAuth and clears on failure", async () => {
  let finish!: (response: Response) => void
  const fetch = globalThis.fetch
  globalThis.fetch = ((input, init) =>
    String(input).endsWith("/authorize")
      ? new Promise<Response>((resolve) => {
          finish = resolve
        })
      : fetch(input, init)) as typeof fetch
  const popup = {
    document: document.implementation.createHTMLDocument(),
    close: mock(() => {}),
  }
  window.open = mock(() => popup as unknown as Window)
  catalog()
  const feishu = within(await card("飞书"))
  fireEvent.click(feishu.getByRole("button", { name: "安装" }))
  const message = "正在安装并验证 CLI…"
  expect(feishu.getByRole("status").textContent).toBe(message)
  const loading = within(popup.document.body)
  expect(popup.document.querySelector("h1")?.textContent).toBe("正在准备飞书")
  expect(popup.document.querySelector('[role="status"]')).toBeTruthy()
  expect(
    loading.getByText("准备完成后将自动跳转至登录授权页面，请保持此窗口打开。")
  ).toBeTruthy()
  expect(popup.document.title).toBe("安装 飞书")
  expect(popup.document.querySelector("img")?.src).toEndWith("/feishu.svg")
  expect(screen.queryByRole("dialog")).toBeNull()
  finish(
    jsonResponse(
      {
        detail:
          "Integration CLI installation failed. Check the sandbox image and network configuration.",
      },
      502
    )
  )
  await waitFor(() =>
    expect(notifications).toEqual([
      ["error", "飞书：集成 CLI 安装失败，请检查沙箱镜像和网络配置。"],
    ])
  )
  expect(popup.close).toHaveBeenCalledTimes(1)
  expect(feishu.queryByRole("status")).toBeNull()
  expect(
    feishu.getByRole("button", { name: "安装" }).hasAttribute("disabled")
  ).toBe(false)
})

test("Dida keeps the catalog open and stays pending until a verified callback", async () => {
  const popup = {
    location: { href: "" },
    close: mock(() => {}),
    opener: window,
  }
  window.open = mock(() => popup as unknown as Window)
  catalog()
  const dida = within(await card())
  fireEvent.click(dida.getByRole("button", { name: "安装" }))
  const dialog = within(
    await screen.findByRole("dialog", { name: "安装 滴答清单" })
  )
  expect(window.location.assign).not.toHaveBeenCalled()
  expect(popup.opener).toBeNull()
  expect(popup.location.href).toBe(
    "https://dida365.com/oauth/authorize?client_id=application"
  )
  expect(requests.filter((request) => request.method === "POST")).toHaveLength(
    1
  )
  expect(requests.find((request) => request.method === "POST")?.url).toBe(
    `/api/v1/workspaces/${workspace}/integrations/dida/authorize`
  )
  fireEvent.click(dialog.getByRole("button", { name: "收起" }))
  expect(dida.getByText("待授权")).toBeTruthy()
  expect(screen.queryByText("已安装")).toBeNull()
})

test("an authorization failure leaves installation state unchanged", async () => {
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith("/authorize")
      ? jsonResponse(
          {
            detail: "Integration authorization failed. Please authorize again.",
          },
          502
        )
      : fetch(input, init)) as typeof fetch
  catalog()
  fireEvent.click(within(await card()).getByRole("button", { name: "安装" }))
  await waitFor(() =>
    expect(notifications).toEqual([
      ["error", "滴答清单：平台授权失败，请重新安装。"],
    ])
  )
  expect(window.location.assign).not.toHaveBeenCalled()
  expect(
    within(await card())
      .getByRole("button", { name: "安装" })
      .hasAttribute("disabled")
  ).toBe(false)
})

test("reload reads the persisted installation and uninstall waits for confirmation and server success", async () => {
  installations[0] = {
    ...installations[0]!,
    status: "connected",
    source_id: "source",
  }
  const view = catalog()
  expect(within(await card()).getByText("已安装")).toBeTruthy()
  view.unmount()
  catalog()
  fireEvent.click(within(await card()).getByRole("button", { name: "卸载" }))
  const dialog = await screen.findByRole("dialog", { name: "卸载 滴答清单？" })
  expect(requests.some((request) => request.method === "DELETE")).toBe(false)
  fireEvent.click(within(dialog).getByRole("button", { name: "卸载" }))
  await waitFor(() =>
    expect(
      within(screen.getByRole("article", { name: "滴答清单" })).getByText(
        "未安装"
      )
    ).toBeTruthy()
  )
  expect(
    requests.filter((request) => request.method === "DELETE")
  ).toHaveLength(1)
})

test("failed uninstall keeps the existing installation visible", async () => {
  installations[0] = {
    ...installations[0]!,
    status: "connected",
    source_id: "source",
  }
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    init?.method === "DELETE"
      ? jsonResponse({ detail: "Integration response was unavailable." }, 502)
      : fetch(input, init)) as typeof fetch
  catalog()
  fireEvent.click(within(await card()).getByRole("button", { name: "卸载" }))
  fireEvent.click(
    within(await screen.findByRole("dialog")).getByRole("button", {
      name: "卸载",
    })
  )
  await waitFor(() => expect(notifications.length).toBe(1))
  expect(within(await card()).getByText("已安装")).toBeTruthy()
})

test("Dida installs without application credentials for both members and administrators", async () => {
  for (const canConfigure of [false, true]) {
    session.me.user.is_global_admin = canConfigure
    const view = catalog()
    const dida = within(await card())
    expect(dida.queryByRole("button", { name: "配置 滴答清单" })).toBeNull()
    fireEvent.click(dida.getByRole("button", { name: "安装" }))
    const link = await screen.findByRole("link", { name: "前往授权" })
    expect(link.getAttribute("href")).toBe(
      "https://dida365.com/oauth/authorize?client_id=application"
    )
    expect(link.getAttribute("rel")).toBe("noopener noreferrer")
    expect(window.location.assign).not.toHaveBeenCalled()
    expect(screen.queryByLabelText("应用 Client ID")).toBeNull()
    expect(screen.queryByLabelText("应用 Client Secret")).toBeNull()
    view.unmount()
  }
  expect(notifications).toEqual([])
  expect(requests.filter((request) => request.method === "POST")).toHaveLength(
    2
  )
  expect(requests.some((request) => request.url.endsWith("/application"))).toBe(
    false
  )
})

test("cancelling Feishu reauthorization keeps the current connection", async () => {
  for (const entry of installations) entry.status = "connected"
  catalog()
  const feishu = within(await card("飞书"))
  expect(screen.getAllByRole("button", { name: "重新授权" })).toHaveLength(1)
  fireEvent.click(feishu.getByRole("button", { name: "重新授权" }))
  const dialog = await screen.findByRole("dialog", { name: "重新授权飞书" })
  expect(requests.at(-1)).toEqual({
    url: `${feishuPath}/reauthorize`,
    method: "POST",
    body: null,
  })
  expect(
    within(dialog).getByText(/原先连接.*云空间文件清单.*搜索文档.*保留原连接/)
  ).toBeTruthy()
  expect(
    within(dialog).getByRole("link", { name: "前往授权" }).getAttribute("href")
  ).toBe("https://accounts.feishu.cn/device")
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      url: `${feishuPath}/cancel`,
      method: "POST",
      body: { state: feishuState },
    })
  )
  expect(requests.some((request) => request.method === "DELETE")).toBe(false)
  expect(feishu.getByText("已安装")).toBeTruthy()
  expect(notifications).toEqual([])
})

test.each([
  [null, "success", "飞书已重新授权"],
  [
    "Use the originally connected Feishu account. The existing connection was kept.",
    "error",
    "请使用原先连接的飞书账号。已保留原连接。",
  ],
  [
    "Feishu did not grant the requested permissions. The existing connection was kept.",
    "error",
    "飞书未授予所需权限。已保留原连接。",
  ],
])(
  "Feishu reauthorization waits for the new grant despite connected status: %s",
  async (detail, kind, message) => {
    installations[1]!.status = "connected"
    installations[1]!.authorization_pending = true
    const fetch = globalThis.fetch
    globalThis.fetch = (async (input, init) =>
      detail &&
      !installations[1]!.authorization_pending &&
      String(input).endsWith("/feishu/callback")
        ? jsonResponse({ detail }, 502)
        : fetch(input, init)) as typeof fetch
    const popup = {
      document: document.implementation.createHTMLDocument(),
      location: { href: "about:blank" },
      closed: false,
      close: mock(() => {}),
    }
    window.open = mock(() => popup as unknown as Window)
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((
      callback: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) =>
      realSetTimeout(
        callback,
        delay === 5000 && String(callback).includes("poll") ? 15 : delay,
        ...args
      )) as typeof setTimeout
    try {
      catalog()
      const feishu = within(await card("飞书"))
      fireEvent.click(feishu.getByRole("button", { name: "重新授权" }))
      await screen.findByRole("dialog", { name: "重新授权飞书" })
      expect(popup.document.title).toBe("重新授权飞书")
      expect(popup.location.href).toBe("https://accounts.feishu.cn/device")
      await waitFor(() =>
        expect(
          requests.filter((item) => item.url.endsWith("/callback")).length
        ).toBeGreaterThanOrEqual(2)
      )
      expect(requests.at(-1)).toEqual({
        url: `${feishuPath}/callback`,
        method: "POST",
        body: { state: feishuState },
      })
      expect(notifications).toEqual([])
      expect(popup.close).not.toHaveBeenCalled()
      installations[1]!.authorization_pending = false
      await waitFor(() =>
        expect(notifications).toEqual([[kind, kind === "error" ? `飞书：${message}` : message]])
      )
      expect(popup.close).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(feishu.getByText("已安装")).toBeTruthy()
      expect(
        feishu
          .getByRole("button", { name: "重新授权" })
          .hasAttribute("disabled")
      ).toBe(false)
      expect(requests.some((request) => request.method === "DELETE")).toBe(
        false
      )
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
  }
)

test("Feishu opens the official personal-app flow without application configuration", async () => {
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith("/feishu/authorize")
      ? jsonResponse({
          authorization_url: "https://open.feishu.cn/page/cli?user_code=code",
          state: state.replace("dida", "feishu"),
          mode: "device",
          phase: "application",
          poll_seconds: 5,
          expires_in: 600,
        })
      : fetch(input, init)) as typeof fetch
  catalog()
  fireEvent.click(
    within(await card("飞书")).getByRole("button", { name: "安装" })
  )
  expect(
    await screen.findByText(
      "请在飞书或 Lark 页面创建个人应用，完成后继续授权你的账号。无需填写应用凭据。"
    )
  ).toBeTruthy()
  expect(screen.queryByLabelText("应用 Client ID")).toBeNull()
  expect(screen.queryByRole("button", { name: "配置 飞书" })).toBeNull()
  expect(
    screen.getByRole("link", { name: "前往授权" }).getAttribute("href")
  ).toBe("https://open.feishu.cn/page/cli?user_code=code")
  expect(window.location.assign).not.toHaveBeenCalled()
  expect(screen.queryByText("已安装")).toBeNull()
  expect(requests.some((request) => request.url.endsWith("/application"))).toBe(
    false
  )
})

test("Feishu advances from personal-app setup to user login before installing", async () => {
  const fetch = globalThis.fetch
  const realSetTimeout = globalThis.setTimeout
  const popup = {
    document: document.implementation.createHTMLDocument(),
    location: { href: "about:blank" },
    closed: false,
    close: mock(() => {}),
    focus: mock(() => {}),
    opener: window,
  }
  window.open = mock(() => popup as unknown as Window)
  let finishLogin = false
  let polls = 0
  const feishuState = state.replace("dida", "feishu")
  const login = {
    authorization_url: "https://accounts.feishu.cn/device",
    state: feishuState,
    mode: "device",
    phase: "login",
    poll_seconds: 5,
    expires_in: 240,
  }
  globalThis.setTimeout = ((
    callback: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) =>
    realSetTimeout(
      callback,
      delay === 5000 && String(callback).includes("poll") ? 15 : delay,
      ...args
    )) as typeof setTimeout
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    if (url.endsWith("/feishu/authorize"))
      return jsonResponse({
        ...login,
        phase: "application",
        authorization_url: "https://open.feishu.cn/page/cli?user_code=visible",
      })
    if (url.endsWith("/feishu/callback")) {
      polls += 1
      return jsonResponse({
        ...installations[1],
        status: finishLogin ? "connected" : "disconnected",
        authorization: polls === 1 ? login : null,
      })
    }
    return fetch(input, init)
  }) as typeof fetch
  try {
    catalog()
    fireEvent.click(
      within(await card("飞书")).getByRole("button", { name: "安装" })
    )
    await screen.findByText(
      "个人应用已创建，请继续登录飞书或 Lark 并授权个人数据访问。不支持豆包账号。"
    )
    expect(popup.opener).toBe(window)
    expect(popup.location.href).toBe("https://accounts.feishu.cn/device")
    expect(
      screen.getByRole("link", { name: "前往授权" }).getAttribute("href")
    ).toBe(login.authorization_url)
    expect(
      within(
        screen.getByRole("article", { name: "飞书", hidden: true })
      ).getByText("待授权")
    ).toBeTruthy()
    finishLogin = true
    await waitFor(() =>
      expect(
        within(screen.getByRole("article", { name: "飞书" })).getByText(
          "已安装"
        )
      ).toBeTruthy()
    )
    expect(notifications).toContainEqual(["success", "已安装 飞书"])
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(window.location.assign).not.toHaveBeenCalled()
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
})

test("Feishu keeps the second authorization link when the platform isolates its window", async () => {
  const fetch = globalThis.fetch
  const realSetTimeout = globalThis.setTimeout
  const popup = {
    document: document.implementation.createHTMLDocument(),
    location: {
      get href() {
        return "https://open.feishu.cn/page/cli?user_code=visible"
      },
      set href(url: string) {
        if (url.startsWith("https://accounts.feishu.cn"))
          throw new DOMException("Blocked navigation", "SecurityError")
      },
    },
    closed: false,
    close: mock(() => {}),
    opener: null,
  }
  window.open = mock(() => popup as unknown as Window)
  let finishLogin = false
  let polls = 0
  const feishuState = state.replace("dida", "feishu")
  const login = {
    authorization_url: "https://accounts.feishu.cn/device",
    state: feishuState,
    mode: "device",
    phase: "login",
    poll_seconds: 5,
    expires_in: 240,
  }
  globalThis.setTimeout = ((
    callback: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) =>
    realSetTimeout(
      callback,
      delay === 5000 && String(callback).includes("poll") ? 15 : delay,
      ...args
    )) as typeof setTimeout
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    if (url.endsWith("/feishu/authorize"))
      return jsonResponse({
        ...login,
        phase: "application",
        authorization_url: "https://open.feishu.cn/page/cli?user_code=visible",
      })
    if (url.endsWith("/feishu/callback")) {
      polls += 1
      return jsonResponse({
        ...installations[1],
        status: finishLogin ? "connected" : "disconnected",
        authorization: polls === 1 ? login : null,
      })
    }
    return fetch(input, init)
  }) as typeof fetch
  try {
    catalog()
    fireEvent.click(
      within(await card("飞书")).getByRole("button", { name: "安装" })
    )
    await screen.findByText(
      "个人应用已创建，请继续登录飞书或 Lark 并授权个人数据访问。不支持豆包账号。"
    )
    expect(popup.location.href).toContain("https://open.feishu.cn/page/cli")
    expect(
      screen.getByRole("link", { name: "前往授权" }).getAttribute("href")
    ).toBe(login.authorization_url)
    expect(
      within(
        screen.getByRole("article", { name: "飞书", hidden: true })
      ).getByText("待授权")
    ).toBeTruthy()
    finishLogin = true
    await waitFor(() =>
      expect(
        within(screen.getByRole("article", { name: "飞书" })).getByText(
          "已安装"
        )
      ).toBeTruthy()
    )
    expect(notifications).toContainEqual(["success", "已安装 飞书"])
    expect(notifications.some(([kind]) => kind === "error")).toBe(false)
    expect(window.location.assign).not.toHaveBeenCalled()
  } finally {
    globalThis.setTimeout = realSetTimeout
  }
})

test("a completed request from the previous workspace cannot redirect the current account context", async () => {
  let resolveAuthorization!: (response: Response) => void
  const fetch = globalThis.fetch
  globalThis.fetch = ((input, init) =>
    String(input).endsWith("/authorize")
      ? new Promise<Response>((resolve) => {
          resolveAuthorization = resolve
        })
      : fetch(input, init)) as typeof fetch
  const view = renderPage(<IntegrationsPage />)
  fireEvent.click(within(await card()).getByRole("button", { name: "安装" }))
  session.selectedWorkspaceId = "22222222-2222-4222-8222-222222222222"
  view.rerender(
    <LanguageProvider defaultLanguage="zh-Hans">
      <IntegrationsPage />
    </LanguageProvider>
  )
  await card()
  resolveAuthorization(
    jsonResponse({
      authorization_url: "https://dida365.com/oauth/authorize",
      state,
      mode: "redirect",
      poll_seconds: 5,
    })
  )
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(window.location.assign).not.toHaveBeenCalled()
})

const githubAuthorization = {
  authorization_url: "https://github.com/login/device",
  state: state.replace("dida", "github"),
  mode: "device",
  user_code: "ABCD-1234",
  poll_seconds: 5,
}

const notionAuthorization = {
  authorization_url:
    "https://app.notion.com/workers/cli-login?verificationCode=ABC-123",
  state: state.replace("dida", "notion"),
  mode: "device",
  user_code: "ABC-123",
  poll_seconds: 5,
}

test("switches between simultaneous authorizations and cancels only the selected one", async () => {
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) => {
    if (!String(input).endsWith("/authorize")) return fetch(input, init)
    const authorization = String(input).endsWith("/github/authorize")
      ? githubAuthorization
      : notionAuthorization
    return sseResponse([{ type: "complete", authorization }])
  }) as typeof fetch
  catalog()
  const github = within(await card("GitHub"))
  const notion = within(await card("Notion"))
  fireEvent.click(github.getByRole("button", { name: "安装" }))
  await screen.findByText(githubAuthorization.user_code)
  fireEvent.click(screen.getByRole("button", { name: "收起" }))
  fireEvent.click(notion.getByRole("button", { name: "安装" }))
  await screen.findByText(notionAuthorization.user_code)
  expect(screen.queryByText(githubAuthorization.user_code)).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "收起" }))
  fireEvent.click(github.getByRole("button", { name: "查看授权" }))
  const active = within(screen.getByRole("dialog"))
  expect(active.getByText(githubAuthorization.user_code)).toBeTruthy()
  fireEvent.click(active.getByRole("button", { name: "取消" }))
  expect(requests.filter(({ method }) => method === "POST")).toEqual([
    {
      method: "POST",
      url: `/api/v1/workspaces/${workspace}/integrations/github/cancel`,
      body: { state: githubAuthorization.state },
    },
  ])
  expect(notion.getByText("待授权")).toBeTruthy()
  expect(github.getByText("未安装")).toBeTruthy()
})

test("a lost callback response retries only the same state and updates the collapsed card", async () => {
  const fetch = globalThis.fetch
  const polls: unknown[] = []
  globalThis.fetch = (async (input, init) => {
    if (!String(input).endsWith("/github/callback")) return fetch(input, init)
    polls.push(JSON.parse(String(init?.body)))
    if (polls.length === 1) throw new TypeError("Failed to fetch")
    return jsonResponse({ ...installations[3], status: "connected" })
  }) as typeof fetch
  globalThis.setTimeout = ((callback: () => void, delay?: number) =>
    originalTimeout(
      callback,
      delay === 5000 && String(callback).includes("poll") ? 60 : delay
    )) as typeof setTimeout
  await startDeviceLogin("GitHub", githubAuthorization)
  fireEvent.click(await screen.findByRole("button", { name: "收起" }))
  const github = within(await card("GitHub"))
  await github.findByText("连接中断，正在重新查询授权结果…")
  await github.findByText("已安装")
  expect(polls).toEqual(Array(2).fill({ state: githubAuthorization.state }))
  expect(notifications).toEqual([["success", "已安装 GitHub"]])
})

test.each([true, false])(
  "a suspended tab checks saved state when authorization expires (connected %s)",
  async (connected) => {
    const fetch = globalThis.fetch
    let checks = 0
    globalThis.fetch = (async (input, init) => {
      if (String(input).endsWith("/integrations") && ++checks > 1 && connected)
        return jsonResponse([{ ...installations[3], status: "connected" }])
      return fetch(input, init)
    }) as typeof fetch
    await startDeviceLogin("GitHub", { ...githubAuthorization, expires_in: 0 })
    const github = within(await card("GitHub"))
    await github.findByText(connected ? "已安装" : "授权已超时，请重新安装。")
    expect(checks).toBe(2)
    expect(github.queryByRole("status")).toBeNull()
  }
)

async function startDeviceLogin(
  name: "GitHub" | "Notion",
  authorization: typeof githubAuthorization & { expires_in?: number }
) {
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith(`/${name.toLowerCase()}/authorize`)
      ? jsonResponse(authorization)
      : fetch(input, init)) as typeof fetch
  catalog()
  fireEvent.click(
    within(await card(name)).getByRole("button", { name: "安装" })
  )
}

test("GitHub shows a copyable device code before navigation and clears it on cancellation", async () => {
  await startDeviceLogin("GitHub", githubAuthorization)
  const dialog = within(
    await screen.findByRole("dialog", { name: "安装 GitHub" })
  )
  expect(dialog.getByText("ABCD-1234")).toBeTruthy()
  expect(dialog.getByText(/GitHub CLI 申请的权限/)).toBeTruthy()
  expect(dialog.getByRole("button", { name: "复制一次性代码" })).toBeTruthy()
  const link = dialog.getByRole("link", { name: "前往授权" })
  expect(link.getAttribute("href")).toBe("https://github.com/login/device")
  expect(link.getAttribute("rel")).toBe("noopener noreferrer")
  expect(window.open).not.toHaveBeenCalled()
  expect(window.location.assign).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole("button", { name: "取消" }))
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      url: `/api/v1/workspaces/${workspace}/integrations/github/cancel`,
      method: "POST",
      body: { state: githubAuthorization.state },
    })
  )
  expect(screen.queryByText("ABCD-1234")).toBeNull()
})

test.each([
  { user_code: "" },
  { user_code: "ABCD-1234-too-long" },
  { authorization_url: "https://github.com/login/device?code=ABCD-1234" },
  { authorization_url: "https://github.com/other" },
  { mode: "redirect" },
])("GitHub refuses an invalid device challenge %j", async (change) => {
  await startDeviceLogin("GitHub", { ...githubAuthorization, ...change })
  await waitFor(() =>
    expect(notifications).toEqual([
      ["error", "GitHub：平台返回的授权信息无效，请重新安装。"],
    ])
  )
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(window.open).not.toHaveBeenCalled()
})

test("Notion asks the full workspace member to compare the codes without entering one", async () => {
  await startDeviceLogin("Notion", notionAuthorization)
  const dialog = within(
    await screen.findByRole("dialog", { name: "安装 Notion" })
  )
  expect(dialog.getByText("ABC-123")).toBeTruthy()
  expect(dialog.getByText(/核对 Notion.*无需输入代码/)).toBeTruthy()
  expect(dialog.queryByRole("button", { name: "复制一次性代码" })).toBeNull()
  expect(dialog.getByRole("link").getAttribute("href")).toBe(
    notionAuthorization.authorization_url
  )
  expect(window.open).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole("button", { name: "取消" }))
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      url: `/api/v1/workspaces/${workspace}/integrations/notion/cancel`,
      method: "POST",
      body: { state: notionAuthorization.state },
    })
  )
  expect(screen.queryByText("ABC-123")).toBeNull()
})

test.each([
  { user_code: "ABC-124" },
  { user_code: "ABCD-1234" },
  { authorization_url: notionAuthorization.authorization_url + "&extra=1" },
  { authorization_url: "https://app.notion.com/login?verificationCode=ABC-123" },
])("Notion refuses a mismatched or invalid challenge %j", async (change) => {
  await startDeviceLogin("Notion", { ...notionAuthorization, ...change })
  await waitFor(() =>
    expect(notifications).toEqual([
      ["error", "Notion：平台返回的授权信息无效，请重新安装。"],
    ])
  )
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(window.open).not.toHaveBeenCalled()
})

test("device authorization is pending until the provider confirms it, and can be cancelled", async () => {
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith("/authorize")
      ? jsonResponse({
          authorization_url:
            "https://meeting.tencent.com/marketplace/tencentmeeting-cli-auth.html?code=user-code",
          state: `${workspace}.tencent_meeting.${"s".repeat(43)}`,
          mode: "device",
          poll_seconds: 5,
        })
      : fetch(input, init)) as typeof fetch
  catalog()
  fireEvent.click(
    within(await card("腾讯会议")).getByRole("button", { name: "安装" })
  )
  const dialog = await screen.findByRole("dialog", { name: "安装 腾讯会议" })
  expect(within(dialog).getByText("等待平台授权")).toBeTruthy()
  expect(screen.queryByText("正在安装并验证 CLI…")).toBeNull()
  expect(
    within(dialog).getByRole("link", { name: "前往授权" }).getAttribute("rel")
  ).toBe("noopener noreferrer")
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }))
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      url: `/api/v1/workspaces/${workspace}/integrations/tencent_meeting/cancel`,
      method: "POST",
      body: { state: `${workspace}.tencent_meeting.${"s".repeat(43)}` },
    })
  )
  expect(requests.some((request) => request.method === "DELETE")).toBe(false)
  expect(within(await card("腾讯会议")).getByText("未安装")).toBeTruthy()
  expect(requests.some((request) => request.url.endsWith("/callback"))).toBe(
    false
  )
})

test("the callback exchanges a code once under StrictMode and removes it from the URL", async () => {
  navigation.search = `state=${state}&code=temporary-code`
  window.history.replaceState(
    null,
    "",
    `/app/tools/integrations/callback?${navigation.search}`
  )
  renderPage(
    <React.StrictMode>
      <IntegrationOAuthCallbackPage />
    </React.StrictMode>
  )
  await screen.findByText("授权完成，集成已安装。")
  expect(
    requests.filter((request) => request.url.endsWith("/callback"))
  ).toHaveLength(1)
  expect(window.location.search).toBe("")
  expect(
    screen.getByRole("link", { name: "返回集成" }).getAttribute("href")
  ).toBe("/app/tools/integrations")
})

test("denied platform authorization never reports an installation or exchanges a code", async () => {
  navigation.search = `state=${state}&error=access_denied`
  renderPage(<IntegrationOAuthCallbackPage />)
  await screen.findByRole("alert")
  expect(screen.queryByText("授权完成，集成已安装。")).toBeNull()
  expect(requests).toEqual([
    {
      method: "POST",
      url: `/api/v1/workspaces/${workspace}/integrations/dida/cancel`,
      body: { state },
    },
  ])
})

test("a malformed callback never cancels another login", async () => {
  navigation.search = `state=${feishuState}&error=access_denied`
  renderPage(<IntegrationOAuthCallbackPage />)
  await screen.findByRole("alert")
  expect(requests).toHaveLength(0)
})

test("search matches translated integration names", async () => {
  catalog()
  await card()
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "飞书" } })
  expect(screen.getAllByRole("article")).toHaveLength(1)
  expect(screen.getByRole("article", { name: "飞书" })).toBeTruthy()
})

test.each([
  {
    provider: "dida",
    name: "Dida365",
    label: "滴答清单",
    operations: ["list_projects", "create_task"],
    icon: "/integration-icons/dida.png",
  },
  {
    provider: "github",
    name: "GitHub",
    label: "GitHub",
    operations: ["list_repos", "create_issue"],
    icon: "/integration-icons/github.svg",
  },
  {
    provider: "notion",
    name: "Notion",
    label: "Notion",
    operations: ["search", "append_paragraph"],
    icon: "/integration-icons/notion.svg",
  },
  {
    provider: "mailbox",
    name: "Mailbox",
    label: "邮箱",
    operations: ["read_email", "send_email"],
    icon: "/integration-icons/mailbox.svg",
  },
])("selects allowed operations independently of an installed account", async ({
  provider,
  name,
  label,
  operations,
  icon,
}) => {
  const tools: ToolSummary[] = operations.map(
    (operation, index) => ({
      id: `operation-${index}`,
      workspace_id: workspace,
      kind: "integration",
      function_name: `${provider}_${operation}_${"a".repeat(32)}`,
      display_name: `${name}: ${operation}`,
      description: "Provider operation",
      current_version_id: `version-${index}`,
      status: "active",
      availability: "available",
      source: {
        id: "source",
        name,
        kind: "integration",
        transport: null,
      },
      created_by_user_id: "u-1",
      permission: "owner",
      can_view: true,
      can_use: true,
      can_manage: true,
    })
  )
  withFetch((url) => url.endsWith(`/workspaces/${workspace}/integrations/catalog`)
    ? jsonResponse([{
        provider,
        operations: operations.map((name, index) => ({
          name, description: "", write: index === 1,
        })),
      }])
    : jsonResponse(tools)
  )
  const changed = mock(() => {})
  const scopesChanged = mock(() => {})
  renderPage(
    <ToolPicker
      open
      onOpenChange={() => {}}
      token="token"
      workspaceId={workspace}
      value={[]}
      onChange={changed}
      onIntegrationsChange={scopesChanged}
    />
  )
  const checkbox = await screen.findByRole("checkbox", { name: label })
  expect(screen.getAllByRole("checkbox")).toHaveLength(1)
  expect(document.querySelector(`img[src="${icon}"]`)).toBeTruthy()
  fireEvent.click(checkbox)
  expect(scopesChanged).toHaveBeenCalledWith([{ provider, operations }])
  expect(changed).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "仅选只读操作" }))
  expect(scopesChanged).toHaveBeenLastCalledWith([{ provider, operations: [operations[0]] }])
  expect(screen.queryByText(tools[1]!.display_name)).toBeNull()
})

test("recovers the operation catalog and clears only the selected provider", async () => {
  let offline = true
  withFetch((url) => {
    if (!url.endsWith("/integrations/catalog")) return jsonResponse([])
    if (offline) return jsonResponse({ detail: "offline" }, 503)
    return jsonResponse([
      {
        provider: "github",
        operations: [{ name: "list_repos", write: false, description: "" }],
      },
      {
        provider: "mailbox",
        operations: [
          { name: "read_email", write: false, description: "" },
          { name: "move_email", write: true, description: "" },
        ],
      },
    ])
  })
  function Picker() {
    const [value, setValue] = React.useState<AgentIntegration[]>([
      { provider: "github", operations: ["list_repos"] },
    ])
    return (
      <ToolPicker
        open
        onOpenChange={() => {}}
        token="token"
        workspaceId={workspace}
        value={[]}
        onChange={() => {}}
        integrations={value}
        onIntegrationsChange={setValue}
      />
    )
  }
  renderPage(<Picker />)
  expect((await screen.findByRole("alert")).textContent).toContain("集成加载失败")
  offline = false
  fireEvent.click(screen.getByRole("button", { name: "重试" }))
  const github = await screen.findByRole("checkbox", { name: "GitHub" })
  const mailbox = screen.getByRole("checkbox", { name: "邮箱" })
  fireEvent.keyDown(github, { key: "ArrowDown" })
  expect(document.activeElement).toBe(mailbox)
  fireEvent.keyDown(mailbox, { key: "Enter" })
  expect(screen.getByText("已选择 2 个工具")).toBeTruthy()
  fireEvent.click(screen.getByRole("checkbox", { name: "移动邮件" }))
  expect((mailbox as HTMLInputElement).indeterminate).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "清空" }))
  expect(screen.getByText("已选择 1 个工具")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "全选" }))
  fireEvent.click(mailbox)
  expect((github as HTMLInputElement).checked).toBe(true)
  expect((mailbox as HTMLInputElement).checked).toBe(false)
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "移动邮件" } })
  expect(screen.queryByRole("checkbox", { name: "GitHub" })).toBeNull()
  expect(screen.getByRole("checkbox", { name: "邮箱" })).toBeTruthy()
})

test("integration operation labels follow all three interface languages", () => {
  for (const [language, expected] of [
    ["zh-Hans", "执行飞书操作"],
    ["zh-Hant", "執行飛書操作"],
    ["en", "Perform Feishu operation"],
  ] as const) {
    const t: TFunction = (key, values) =>
      translate(language as Language, key, values)
    expect(integrationToolName(`feishu_write_api_${"a".repeat(32)}`, t)).toBe(
      expected
    )
  }
})

test("GitHub, Notion and mailbox reads and writes have localized labels", () => {
  for (const [name, hans, hant, en] of [
    ["mailbox_read_email", "阅读邮件", "閱讀郵件", "Read email"],
    ["mailbox_send_email", "发送邮件", "傳送郵件", "Send email"],
    [
      "github_list_runs",
      "查看 GitHub Actions 运行记录",
      "檢視 GitHub Actions 執行記錄",
      "List GitHub Actions runs",
    ],
    ["github_add_comment", "发表 GitHub 评论", "發表 GitHub 留言", "Post GitHub comment"],
    ["notion_search", "搜索 Notion 工作区", "搜尋 Notion 工作空間", "Search Notion workspace"],
    ["notion_append_paragraph", "追加 Notion 段落", "追加 Notion 段落", "Append Notion paragraph"],
  ]) {
    for (const [language, expected] of [
      ["zh-Hans", hans],
      ["zh-Hant", hant],
      ["en", en],
    ] as const) {
      const t: TFunction = (key, values) => translate(language, key, values)
      expect(integrationToolName(`${name}_${"a".repeat(32)}`, t)).toBe(expected)
    }
  }
})

test("Dida CLI capabilities use translated names for every business area", () => {
  for (const [operation, hans, hant, en] of [
    ["update_task", "更新滴答任务", "更新滴答任務", "Update Dida365 task"],
    [
      "get_project_data",
      "读取滴答清单数据",
      "讀取滴答清單資料",
      "Read Dida365 list data",
    ],
    [
      "list_project_groups",
      "查看滴答清单文件夹",
      "檢視滴答清單資料夾",
      "List Dida365 folders",
    ],
    ["rename_tag", "重命名滴答标签", "重新命名滴答標籤", "Rename Dida365 tag"],
    [
      "create_habit_checkin",
      "滴答习惯打卡",
      "滴答習慣打卡",
      "Check in to Dida365 habit",
    ],
    [
      "create_focus",
      "创建滴答专注记录",
      "建立滴答專注記錄",
      "Create Dida365 focus record",
    ],
    [
      "query_calendar_events",
      "查询滴答日历事件",
      "查詢滴答日曆事件",
      "Query Dida365 calendar events",
    ],
    [
      "list_countdowns",
      "查看滴答倒数日",
      "檢視滴答倒數日",
      "List Dida365 countdowns",
    ],
  ]) {
    for (const [language, expected] of [
      ["zh-Hans", hans],
      ["zh-Hant", hant],
      ["en", en],
    ] as const) {
      const t: TFunction = (key, values) => translate(language, key, values)
      expect(
        integrationToolName(`dida_${operation}_${"a".repeat(32)}`, t)
      ).toBe(expected)
    }
  }
})

test("installed Dida accounts replace the old catalog without repeating authorization", async () => {
  installations[0] = {
    ...installations[0]!,
    status: "connected",
    source_id: "dida-source",
  }
  catalog()
  const dida = within(await card())
  expect(
    dida.getByText("管理任务、清单和标签，记录习惯与专注，查询日历和倒数日。")
  ).toBeTruthy()
  fireEvent.click(dida.getByRole("button", { name: "更新工具" }))
  await waitFor(() =>
    expect(notifications).toEqual([
      ["success", "集成工具已更新"],
    ])
  )
  expect(requests.filter((request) => request.method === "POST")).toEqual([
    {
      url: `/api/v1/workspaces/${workspace}/integrations/dida/sync`,
      method: "POST",
      body: null,
    },
  ])
  expect(dida.getByText("已安装")).toBeTruthy()
  expect(window.open).not.toHaveBeenCalled()
  expect(window.location.assign).not.toHaveBeenCalled()
})

test("installed Tencent accounts can update tools without starting platform authorization", async () => {
  installations[2] = {
    ...installations[2]!,
    status: "connected",
    source_id: "tencent-source",
  }
  catalog()
  const meeting = within(await card("腾讯会议"))
  expect(
    meeting.getByText(
      "管理会议、受邀成员和录制，读取纪要、转写及参会报告，查询通讯录并执行会中控制。"
    )
  ).toBeTruthy()
  fireEvent.click(meeting.getByRole("button", { name: "更新工具" }))
  await waitFor(() =>
    expect(notifications).toEqual([
      ["success", "集成工具已更新"],
    ])
  )
  expect(requests.filter((request) => request.method === "POST")).toEqual([
    {
      url: `/api/v1/workspaces/${workspace}/integrations/tencent_meeting/sync`,
      method: "POST",
      body: null,
    },
  ])
  expect(meeting.getByText("已安装")).toBeTruthy()
  expect(window.open).not.toHaveBeenCalled()
  expect(window.location.assign).not.toHaveBeenCalled()
  expect(
    within(await card("滴答清单")).queryByRole("button", { name: "更新工具" })
  ).toBeNull()
})

test("failed catalog updates preserve the account and show a translated error", async () => {
  installations[2] = {
    ...installations[2]!,
    status: "connected",
    source_id: "tencent-source",
  }
  const fetch = globalThis.fetch
  globalThis.fetch = (async (input, init) =>
    String(input).endsWith("/sync")
      ? jsonResponse(
          {
            detail:
              "Integration is not installed for this user. Please install again.",
          },
          409
        )
      : fetch(input, init)) as typeof fetch
  catalog()
  const meeting = within(await card("腾讯会议"))
  fireEvent.click(meeting.getByRole("button", { name: "更新工具" }))
  await waitFor(() =>
    expect(notifications).toEqual([
      ["error", "当前用户尚未安装此集成，请重新安装。"],
    ])
  )
  expect(meeting.getByText("已安装")).toBeTruthy()
  expect(
    meeting.getByRole("button", { name: "更新工具" }).hasAttribute("disabled")
  ).toBe(false)
})

test("approval cards localize integration names and authorization errors while preserving the call ID", () => {
  const call: AgentToolCall = {
    call_id: "approval-call",
    turn: 1,
    tool_name: `tencent_meeting_list_meetings_${"a".repeat(32)}`,
    tool_kind: "integration",
    server_name: "Tencent Meeting",
    arguments: {},
    status: "awaiting_approval",
    approval_required: true,
    last_error: "Integration authorization expired. Please install again.",
    approved_at: null,
    started_at: null,
    finished_at: null,
  }
  for (const language of ["zh-Hans", "zh-Hant", "en"] as const) {
    const t: TFunction = (key, values) => translate(language, key, values)
    const decision = mock(() => {})
    const view = renderPage(
      <InlineToolApproval
        runId="run"
        call={call}
        resolvingCallId={null}
        onDecision={decision}
        t={t}
      />
    )
    expect(
      screen.getByText(`${t("查看腾讯会议列表")} @ ${t("腾讯会议")}`)
    ).toBeTruthy()
    expect(screen.queryByText(call.tool_name, { exact: false })).toBeNull()
    expect(screen.getByText(t("集成授权已过期，请重新认证。"))).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: t("批准并执行") }))
    expect(decision).toHaveBeenCalledWith("approval-call", "approve")
    view.unmount()
  }
})

test("Feishu chat requires a separate confirmation and can be disabled without uninstalling", async () => {
  installations[1]!.status = "connected"
  const api = globalThis.fetch
  let bound = false
  let disabled = false
  let selection: unknown
  withFetch((url, init) => {
    if (url.endsWith("/feishu/chat/authorize")) {
      selection = JSON.parse(String(init?.body))
      return jsonResponse({
        authorization_url: "https://open.feishu.cn/page/cli?user_code=bot",
        state: feishuState,
        mode: "device",
        poll_seconds: 5,
        phase: "chat",
      })
    }
    if (url.endsWith("/feishu/chat")) {
      if (init?.method === "DELETE") {
        disabled = true
        return new Response(null, { status: 204 })
      }
      return jsonResponse({
        agents: [{ id: "published", name: "Team assistant" }],
        allow_groups: bound,
        agent_id: bound ? "published" : null,
        online: bound,
      })
    }
    if (url.endsWith("/feishu/callback")) bound = true
    return api(url, init)
  })
  const original = globalThis.setTimeout
  globalThis.setTimeout = ((
    call: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) =>
    original(
      call,
      delay === 5000 && String(call).includes("poll") ? 50 : delay,
      ...args
    )) as typeof setTimeout
  try {
    catalog()
    const feishu = within(await card("飞书"))
    fireEvent.click(feishu.getByRole("button", { name: "飞书对话" }))
    const dialog = within(
      await screen.findByRole("dialog", { name: "飞书对话" })
    )
    const group = await dialog.findByRole("checkbox")
    expect((group as HTMLInputElement).checked).toBe(false)
    expect(
      dialog.getByText(/默认开启「完全访问」，仅使用发布版模型和知识库/)
    ).toBeTruthy()
    expect(dialog.getByText("Team assistant")).toBeTruthy()
    fireEvent.click(group)
    fireEvent.click(dialog.getByRole("button", { name: "确认并授权" }))
    expect(
      (await dialog.findByRole("link", { name: "前往授权" })).getAttribute(
        "href"
      )
    ).toContain("user_code=bot")
    expect(selection).toEqual({ agent_id: "published", allow_groups: true })
    await dialog.findByText("已连接")
    fireEvent.click(dialog.getByRole("button", { name: "关闭飞书对话" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(disabled).toBe(true)
    expect(feishu.getByText("已安装")).toBeTruthy()
    expect(notifications).toEqual([
      ["success", "飞书对话设置已保存"],
      ["success", "飞书对话已关闭"],
    ])
  } finally {
    globalThis.setTimeout = original
  }
})

test("Feishu chat handles an empty list and lets the owner cancel a pending change", async () => {
  installations[1]!.status = "connected"
  let agents: { id: string; name: string }[] = []
  const api = globalThis.fetch
  withFetch((url, init) => {
    if (url.endsWith("/feishu/chat"))
      return jsonResponse({
        agents,
        allow_groups: false,
        agent_id: null,
        online: false,
      })
    if (url.endsWith("/feishu/chat/authorize"))
      return jsonResponse({
        authorization_url: "https://open.feishu.cn/page/cli?user_code=bot",
        state: feishuState,
        mode: "device",
        poll_seconds: 5,
        phase: "chat",
      })
    return api(url, init)
  })
  catalog()
  const open = within(await card("飞书")).getByRole("button", {
    name: "飞书对话",
  })
  fireEvent.click(open)
  await screen.findByText("暂无可绑定的 Agent，请先发布一个 Agent。")
  expect(screen.queryByRole("button", { name: "确认并授权" })).toBeNull()
  fireEvent.click(
    within(screen.getByRole("dialog")).getAllByRole("button", {
      name: "关闭",
    })[0]!
  )
  agents = [{ id: "agent", name: "Assistant" }]
  fireEvent.click(open)
  fireEvent.click(await screen.findByRole("button", { name: "确认并授权" }))
  await screen.findByText("等待平台授权")
  fireEvent.click(screen.getByRole("button", { name: "取消" }))
  await waitFor(() =>
    expect(requests.at(-1)).toEqual({
      url: feishuPath + "/cancel",
      method: "POST",
      body: { state: feishuState },
    })
  )
})

test("Feishu chat can retry a load and close a binding with an unavailable Agent", async () => {
  installations[1]!.status = "connected"
  const api = globalThis.fetch
  let loads = 0
  let deletes = 0
  withFetch((url, init) => {
    if (!url.endsWith("/feishu/chat")) return api(url, init)
    if (init?.method === "DELETE") {
      return ++deletes === 1
        ? jsonResponse({ detail: "Forbidden" }, 403)
        : new Response(null, { status: 204 })
    }
    return ++loads === 1
      ? jsonResponse({ detail: "Forbidden" }, 403)
      : jsonResponse({
          agents: [],
          agent_id: "unpublished",
          online: false,
          allow_groups: false,
        })
  })
  catalog()
  const feishu = within(await card("飞书"))
  fireEvent.click(feishu.getByRole("button", { name: "飞书对话" }))
  const dialog = within(await screen.findByRole("dialog", { name: "飞书对话" }))
  fireEvent.click(await dialog.findByText("刷新"))
  await dialog.findByText("此 Agent 未发布或不可访问。")
  expect(dialog.queryByRole("alert")).toBeNull()
  fireEvent.click(dialog.getByText("关闭飞书对话"))
  await dialog.findByRole("alert")
  expect(notifications).toEqual([])
  fireEvent.click(dialog.getByText("关闭飞书对话"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(notifications).toEqual([["success", "飞书对话已关闭"]])
})

test("Feishu status refresh preserves unsaved group preferences", async () => {
  installations[1]!.status = "connected"
  const api = globalThis.fetch
  const online = Promise.withResolvers<Response>()
  const settings = {
    agents: [{ id: "published", name: "Team assistant" }],
    agent_id: "published",
    allow_groups: false,
    online: false,
  }
  let loads = 0
  withFetch((url, init) => {
    if (!url.endsWith("/feishu/chat")) return api(url, init)
    return ++loads === 1 ? jsonResponse(settings) : online.promise
  })
  catalog()
  const feishu = within(await card("飞书"))
  const original = globalThis.setTimeout
  globalThis.setTimeout = ((
    callback: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) =>
    original(callback, delay === 5000 ? 10 : delay, ...args)) as typeof setTimeout
  try {
    await React.act(async () => {
      fireEvent.click(feishu.getByRole("button", { name: "飞书对话" }))
    })
  } finally {
    globalThis.setTimeout = original
  }
  const dialog = within(screen.getByRole("dialog", { name: "飞书对话" }))
  await dialog.findByText(/机器人尚未连接/)
  fireEvent.click(dialog.getByRole("checkbox"))
  online.resolve(jsonResponse({ ...settings, online: true }))
  await dialog.findByText("已连接")
  expect((dialog.getByRole("checkbox") as HTMLInputElement).checked).toBe(true)
  expect(loads).toBe(2)
})
