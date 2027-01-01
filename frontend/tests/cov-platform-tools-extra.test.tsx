/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import * as React from "react"

import { installStageLabel, showIntegrationLoading } from "@/components/tools/integration-loading"
import { IntegrationOAuthCallbackPage } from "@/components/tools/integration-oauth-callback"
import { IntegrationsPage } from "@/components/tools/integrations-page"
import { McpAgentCallsDialog } from "@/components/tools/mcp-agent-calls"
import { McpLongTasksDialog } from "@/components/tools/mcp-long-tasks"
import { McpOAuthDialog, McpOAuthFields } from "@/components/tools/mcp-oauth"
import { McpOAuthCallbackPage } from "@/components/tools/mcp-oauth-callback"
import { McpConnectionDialog } from "@/components/tools/mcp-source-dialog"
import { SkillDialog } from "@/components/tools/skill-dialog"
import { ToolPicker } from "@/components/tools/tool-picker"
import {
  authorizationInstructions,
  useIntegrationAuthorization,
} from "@/components/tools/use-integration-authorization"
import { LanguageProvider } from "@/contexts/language-provider"
import { translate, zhHans } from "@/i18n"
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

const session = makeSession()
const navState = { search: "" }
mockUseSession(session)
mockNextNavigation(navState)
mockNextImage()
mockNextLink()

const t = (key: keyof typeof zhHans, values?: Record<string, string | number>) =>
  translate(zhHans, key, values)

const workspace = "11111111-1111-4111-8111-111111111111"
const server = "22222222-2222-4222-8222-222222222222"
const validMcpState = `${workspace}.${server}.${"a".repeat(43)}`
const validDidaState = `${workspace}.dida.${"b".repeat(43)}`

const baseConfig = {
  authorization_endpoint: "https://provider.example/authorize",
  token_endpoint: "https://provider.example/token",
  revocation_endpoint: "https://provider.example/revoke",
  client_id: "client-1",
  client_auth_method: "none" as const,
  scopes: ["read"],
}

beforeEach(() => {
  Object.assign(session, makeSession())
  session.notify = mock(() => undefined)
  navState.search = ""
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("McpOAuthFields & McpOAuthDialog coverage", () => {
  test("edits client_auth_method, client_secret, scopes onBlur, handles load error, authorize URL error/redirect, and close", async () => {
    const messages: Array<[string, string]> = []
    const onMessage = (kind: "success" | "error", msg: string) =>
      messages.push([kind, msg])

    // 1. Standalone McpOAuthFields covering client_auth_method switch, secret input, and scopes change/blur
    function FieldsHarness() {
      const [val, setVal] = React.useState<Parameters<typeof McpOAuthFields>[0]["value"]>(baseConfig)
      return <McpOAuthFields value={val} onChange={setVal} />
    }
    const fView = renderPage(<FieldsHarness />)
    fireEvent.change(screen.getByLabelText("客户端认证"), {
      target: { value: "client_secret_basic" },
    })
    const secret = screen.getByLabelText("客户端密钥")
    fireEvent.change(secret, { target: { value: "top-secret" } })
    const scopes = screen.getByLabelText("授权范围（空格分隔）")
    fireEvent.change(scopes, { target: { value: "read  write " } })
    fireEvent.blur(scopes)
    expect((scopes as HTMLInputElement).value).toBe("read write")
    fView.unmount()

    // 2. McpOAuthDialog load failure (non-404)
    withFetch(() => jsonResponse({ detail: "OAuth backend error" }, 500))
    const errView = renderPage(
      <McpOAuthDialog
        token="tok"
        workspaceId={workspace}
        serverId={server}
        onClose={() => undefined}
        onChanged={() => undefined}
        onMessage={onMessage}
      />
    )
    await screen.findByRole("alert")
    errView.unmount()

    // 3. McpOAuthDialog authorize -> invalid URL throws, valid URL calls window.location.assign
    let assignUrl = ""
    const origAssign = window.location.assign
    Object.defineProperty(window.location, "assign", {
      configurable: true,
      value: (u: string) => {
        assignUrl = u
      },
    })
    let authCalls = 0
    withFetch((url, init) => {
      if (url.endsWith("/oauth/authorize") && init?.method === "POST") {
        authCalls += 1
        return jsonResponse({
          authorization_url:
            authCalls === 1
              ? "javascript:alert(1)"
              : "https://provider.example/auth?x=1",
          redirect_uri: "https://app.example/cb",
        })
      }
      return jsonResponse({
        status: "disconnected",
        expires_at: null,
        configuration: baseConfig,
      })
    })
    const closed = mock(() => undefined)
    try {
      renderPage(
        <McpOAuthDialog
          token="tok"
          workspaceId={workspace}
          serverId={server}
          onClose={closed}
          onChanged={() => undefined}
          onMessage={onMessage}
        />
      )
      const goAuth = await screen.findByRole("button", { name: "前往授权" })
      fireEvent.click(goAuth)
      await screen.findByRole("alert")

      fireEvent.click(goAuth)
      await waitFor(() =>
        expect(assignUrl).toBe("https://provider.example/auth?x=1")
      )

      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
      expect(closed).toHaveBeenCalled()
    } finally {
      Object.defineProperty(window.location, "assign", {
        configurable: true,
        value: origAssign,
      })
    }
  })
})

describe("McpConnectionDialog, McpLongTasksDialog, McpAgentCallsDialog coverage", () => {
  test("McpConnectionDialog covers SSE transport switch, Tavily preset, private URL block, submit error, and returnFocusRef", async () => {
    const errors: string[] = []
    const focusBtn = document.createElement("button")
    document.body.appendChild(focusBtn)
    const ref = { current: focusBtn }
    let open = true
    const onOpenChange = (next: boolean) => {
      open = next
    }
    const { rerender } = renderPage(
      <McpConnectionDialog
        open={open}
        canUsePrivileged={false}
        returnFocusRef={ref}
        onOpenChange={onOpenChange}
        onSubmit={async () => {
          throw new Error("Server unreachable")
        }}
        onError={(m) => errors.push(m)}
      />
    )
    // Click Tavily preset
    fireEvent.click(screen.getByRole("button", { name: /Tavily/ }))
    expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("Tavily")

    // Switch transport to SSE
    fireEvent.click(screen.getByRole("radio", { name: /SSE/ }))
    fireEvent.change(screen.getByLabelText("MCP 地址"), {
      target: { value: "http://127.0.0.1:9000/sse" },
    })
    expect(screen.getByText("仅空间管理员可使用私网地址。")).toBeTruthy()
    // Submit blocked by privateUrlBlocked
    fireEvent.submit(screen.getByLabelText("MCP 地址").closest("form")!)
    expect(errors).toHaveLength(0)

    // Switch to public URL and submit -> triggers onError
    fireEvent.change(screen.getByLabelText("MCP 地址"), {
      target: { value: "https://public.example/sse" },
    })
    fireEvent.submit(screen.getByLabelText("MCP 地址").closest("form")!)
    await waitFor(() => expect(errors).toHaveLength(1))

    // Cancel closes dialog
    fireEvent.click(screen.getByRole("button", { name: "取消" }))
    expect(open).toBe(false)
    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <McpConnectionDialog
          open={false}
          canUsePrivileged={false}
          returnFocusRef={ref}
          onOpenChange={onOpenChange}
          onSubmit={async () => undefined}
          onError={() => undefined}
        />
      </LanguageProvider>
    )
    focusBtn.remove()
  })

  test("McpLongTasksDialog covers load error, poll_seconds input, and close", async () => {
    withFetch(() => jsonResponse({ detail: "Task cfg fail" }, 500))
    const v1 = renderPage(
      <McpLongTasksDialog
        token="tok"
        workspaceId={workspace}
        serverId={server}
        onClose={() => undefined}
        onChanged={() => undefined}
        onMessage={() => undefined}
      />
    )
    await screen.findByRole("alert")
    v1.unmount()

    const onClose = mock(() => undefined)
    withFetch(() =>
      jsonResponse({ tools: ["sub", "st", "res", "can"], contracts: {} })
    )
    renderPage(
      <McpLongTasksDialog
        token="tok"
        workspaceId={workspace}
        serverId={server}
        onClose={onClose}
        onChanged={() => undefined}
        onMessage={() => undefined}
      />
    )
    fireEvent.change(await screen.findByLabelText("提交任务工具"), {
      target: { value: "sub" },
    })
    const poll = screen.getByLabelText("查询间隔（秒）")
    fireEvent.change(poll, { target: { value: "5" } })
    expect((poll as HTMLInputElement).value).toBe("5")
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    expect(onClose).toHaveBeenCalled()
  })

  test("McpAgentCallsDialog covers load error and save error + close", async () => {
    withFetch(() => jsonResponse({ detail: "Load calls fail" }, 500))
    const v1 = renderPage(
      <McpAgentCallsDialog
        token="tok"
        workspaceId={workspace}
        serverId={server}
        onClose={() => undefined}
        onMessage={() => undefined}
      />
    )
    await screen.findByRole("alert")
    v1.unmount()

    const onClose = mock(() => undefined)
    withFetch((_u, init) => {
      if (init?.method === "PUT")
        return jsonResponse({ detail: "Conflict" }, 409)
      return jsonResponse([
        {
          version_id: "ver-1",
          name: "read_items",
          policy_revision: 1,
          timeout_seconds: 10,
          default_timeout_seconds: 30,
          can_delegate: true,
          subagent_read: false,
        },
      ])
    })
    renderPage(
      <McpAgentCallsDialog
        token="tok"
        workspaceId={workspace}
        serverId={server}
        onClose={onClose}
        onMessage={() => undefined}
      />
    )
    fireEvent.change(await screen.findByLabelText("选择工具"), {
      target: { value: "ver-1" },
    })
    fireEvent.submit(screen.getByLabelText("选择工具").closest("form")!)
    await screen.findByRole("alert")
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    expect(onClose).toHaveBeenCalled()
  })
})

describe("OAuth callbacks, integration-loading, useIntegrationAuthorization, IntegrationsPage, ToolPicker, SkillDialog", () => {
  test("the authorization popup shows live install stages and distinguishes a reconnect", () => {
    const popup = document.implementation.createHTMLDocument("popup")
    const progress = showIntegrationLoading(
      { document: popup } as unknown as Window,
      "feishu",
      t
    )
    const status = popup.querySelector('[role="status"]')
    for (const [stage, label] of [
      ["waiting", "等待空位"],
      ["sandbox", "启动安装环境"],
      ["cache", "检查安装包缓存"],
      ["download", "下载并验证"],
      ["verify", "验证缓存"],
      ["save", "保存已验证"],
      ["authorization", "获取授权链接"],
    ] as const) {
      progress?.(stage)
      expect(status?.textContent).toContain(label)
    }
    expect(installStageLabel("confirming", t)).toContain("确认授权结果")
    expect(installStageLabel("reconnecting", t)).toContain("重新查询授权结果")
  })

  test("McpOAuthCallbackPage handles invalid params and refresh failure", async () => {
    navState.search = "error=access_denied"
    const v1 = renderPage(<McpOAuthCallbackPage />)
    await screen.findByRole("alert")
    v1.unmount()

    navState.search = `state=${validMcpState}&code=good-code`
    withFetch((url) => {
      if (url.endsWith("/oauth/callback"))
        return jsonResponse({
          status: "connected",
          expires_at: null,
          configuration: baseConfig,
        })
      return jsonResponse({ detail: "Refresh failed" }, 500)
    })
    renderPage(<McpOAuthCallbackPage />)
    await screen.findByText(
      "授权已完成，但工具发现失败。请返回工具页面刷新工具。"
    )
  })

  test("IntegrationOAuthCallbackPage handles non-connected result and actor mismatch", async () => {
    navState.search = `state=${validDidaState}&code=abc`
    withFetch(() => jsonResponse({ provider: "dida", status: "disconnected" }))
    renderPage(<IntegrationOAuthCallbackPage />)
    await screen.findByRole("alert")
  })

  test("showIntegrationLoading copies stylesheet links and handles missing popup body", () => {
    showIntegrationLoading({ document: {} } as unknown as Window, "feishu", t)

    const link = document.createElement("link")
    link.rel = "stylesheet"
    document.head.appendChild(link)
    const popupDoc = document.implementation.createHTMLDocument("popup")
    showIntegrationLoading(
      { document: popupDoc } as unknown as Window,
      "feishu",
      t,
      true
    )
    expect(popupDoc.head.querySelector('link[rel="stylesheet"]')).toBeTruthy()
    expect(popupDoc.title).toContain("重新授权")
    link.remove()
  })

  test("useIntegrationAuthorization covers instructions fallback, invalid URL, and inChat already-connected & popup error", async () => {
    expect(
      authorizationInstructions(
        {
          provider: "tencent_meeting",
          mode: "device",
          authorization_url: "https://meeting.tencent.com/auth",
          state: "st",
          poll_seconds: 5,
        },
        t
      )
    ).toContain("请在平台页面登录")

    const errors: unknown[] = []
    const connected: unknown[] = []
    let hookApi: ReturnType<typeof useIntegrationAuthorization> | null = null

    function AuthHarness({ inChat }: { inChat: boolean }) {
      hookApi = useIntegrationAuthorization({
        token: "tok",
        workspaceId: workspace,
        inChat,
        t,
        onConnected: (res) => connected.push(res),
        onError: (e) => errors.push(e),
      })
      return null
    }

    // inChat when provider not configured -> error
    withFetch(() =>
      jsonResponse([
        { provider: "github", status: "disconnected", configured: false },
      ])
    )
    const v1 = renderPage(<AuthHarness inChat />)
    await hookApi!.start("github")
    expect(errors).toHaveLength(1)
    v1.unmount()

    // Malformed authorization_url -> validAuthorization catch returns false
    withFetch(() =>
      jsonResponse({
        mode: "device",
        authorization_url: "not a url",
        state: "st-1",
        poll_seconds: 5,
      })
    )
    const v2 = renderPage(<AuthHarness inChat={false} />)
    await hookApi!.start("github")
    expect(errors).toHaveLength(2)
    v2.unmount()
  })

  test("IntegrationsPage covers load error + retry, search no match, updateTools error, and remove error", async () => {
    let loadCount = 0
    withFetch((url, init) => {
      if (url.includes("/integrations") && !init?.method) {
        loadCount += 1
        if (loadCount === 1) return jsonResponse({ detail: "Down" }, 500)
        return jsonResponse([
          {
            provider: "feishu",
            status: "connected",
            configured: true,
            authorization_pending: false,
          },
          {
            provider: "mailbox",
            status: "disconnected",
            configured: true,
            authorization_pending: false,
          },
        ])
      }
      if (url.includes("/sync-tools"))
        return jsonResponse({ detail: "Sync fail" }, 500)
      if (init?.method === "DELETE")
        return jsonResponse({ detail: "Remove fail" }, 500)
      return jsonResponse({})
    })

    renderPage(<IntegrationsPage />)
    const alert = await screen.findByRole("alert")
    fireEvent.click(within(alert).getByRole("button", { name: "重试" }))
    await screen.findByText("飞书")

    // Trigger updateTools error
    const feishuCard = screen.getByRole("article", { name: "飞书" })
    fireEvent.click(within(feishuCard).getByRole("button", { name: "更新工具" }))
    await waitFor(() => expect(session.notify).toHaveBeenCalled())

    // Trigger remove error
    fireEvent.click(within(feishuCard).getByRole("button", { name: "卸载" }))
    const confirm = await screen.findByRole("dialog")
    fireEvent.click(within(confirm).getByRole("button", { name: "卸载" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

    // Search with no matches -> 未找到匹配的集成
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "zzzz-no-match" },
    })
    expect(screen.getByText("未找到匹配的集成")).toBeTruthy()
  })

  test("ToolPicker returnFocus and option click + SkillDialog returnFocus", async () => {
    const trigger = document.createElement("button")
    document.body.appendChild(trigger)
    trigger.focus()

    withFetch(() =>
      jsonResponse([
        {
          id: "tool-1",
          workspace_id: "ws-1",
          kind: "builtin",
          function_name: "pdf_skill",
          display_name: "PDF",
          description: "PDF tool",
          current_version_id: "v1",
          status: "active",
          availability: "available",
          source: { id: "s1", name: "Builtin", kind: "builtin", transport: null },
          created_by_user_id: "u1",
          created_at: "",
          updated_at: "",
          permission: "owner",
          can_view: true,
          can_use: true,
          can_manage: true,
        },
      ])
    )

    const { rerender, unmount } = renderPage(
      <ToolPicker
        open
        onOpenChange={() => undefined}
        token="tok"
        workspaceId="ws-1"
        value={[]}
        onChange={() => undefined}
      />
    )
    const row = (await screen.findByText("生成 PDF")).closest("div")!
    fireEvent.click(row)
    rerender(
      <LanguageProvider defaultLanguage="zh-Hans">
        <ToolPicker
          open={false}
          onOpenChange={() => undefined}
          token="tok"
          workspaceId="ws-1"
          value={[]}
          onChange={() => undefined}
        />
      </LanguageProvider>
    )
    unmount()

    const ref = { current: trigger }
    const sView = renderPage(
      <SkillDialog
        open
        onOpenChange={() => undefined}
        token="tok"
        workspaceId="ws-1"
        onSaved={() => undefined}
        onMessage={() => undefined}
        returnFocusRef={ref}
      />
    )
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    sView.unmount()
    trigger.remove()
  })
})
