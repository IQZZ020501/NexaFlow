/* @jsxImportSource react */
/**
 * Targeted DOM coverage for EnterpriseIdentityPage and SmtpSettingsPage.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"

import { EnterpriseIdentityPage } from "@/components/system/enterprise-identity-page"
import { SmtpSettingsPage } from "@/components/system/smtp-settings-page"
import type { Workspace } from "@/lib/api/system"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  within,
  withFetch,
} from "./helpers/dom"

const activeWorkspaces: Workspace[] = [
  {
    id: "ws-1",
    name: "Workspace A",
    description: "",
    status: "active",
    is_default: false,
  },
]
const notifications: Array<[string, string]> = []
const session = makeSession({
  workspaces: activeWorkspaces,
  selectedWorkspaceId: "ws-1",
  notify: (kind: string, message: string) =>
    notifications.push([kind, message]),
})
const sessionState = session as unknown as {
  workspaces: Workspace[]
  selectedWorkspaceId: string | null
  token: string | null
}

mockUseSession(session)
mockNextNavigation()

beforeEach(() => {
  notifications.length = 0
  sessionState.workspaces = activeWorkspaces
  sessionState.selectedWorkspaceId = "ws-1"
  sessionState.token = "test-token"
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("EnterpriseIdentityPage coverage", () => {
  test("renders empty workspace message when no active workspaces exist", () => {
    sessionState.workspaces = [
      {
        id: "ws-arch",
        name: "Archived",
        description: "",
        status: "archived",
        is_default: false,
      },
    ]
    withFetch(() => jsonResponse([]))
    renderPage(<EnterpriseIdentityPage />)
    expect(screen.getByText("暂无可管理工作空间")).toBeTruthy()
  })

  test("handles load error, refresh, editing fields, saving with secret/agentId, save error, and binding/unbinding identities", async () => {
    let failLoad = true
    let failSave = false
    let failBind = false
    let lastSaveBody: Record<string, unknown> | null = null
    let lastBindBody: Record<string, unknown> | null = null

    let identities = [
      {
        id: "id-1",
        workspace_id: "ws-1",
        provider: "feishu",
        subject_id: "ou_123",
        display_name: "Alice Feishu",
        email: "alice@feishu.cn",
        user_id: null as string | null,
      },
      {
        id: "id-2",
        workspace_id: "ws-1",
        provider: "dingtalk",
        subject_id: "dt_456",
        display_name: "",
        email: "",
        user_id: "u-1",
      },
      {
        id: "id-3",
        workspace_id: "ws-1",
        provider: "wecom",
        subject_id: "wc_789",
        display_name: "WeCom User",
        email: "wc@corp.cn",
        user_id: null,
      },
    ]

    const members = [
      {
        user: {
          id: "u-1",
          username: "alice",
          email: "alice@app.local",
          name: "Alice",
          is_global_admin: false,
          must_change_password: false,
          is_active: true,
          created_at: "2026-08-01T00:00:00Z",
          workspaces: [],
          teams: [],
        },
        role: "member",
      },
    ]

    withFetch((url, init) => {
      const method = init?.method ?? "GET"
      if (failLoad && method === "GET") {
        return jsonResponse({ detail: "identity load failed" }, 500)
      }
      if (method === "GET" && url.includes("/connections")) {
        return jsonResponse([
          {
            id: "conn-1",
            workspace_id: "ws-1",
            provider: "feishu",
            name: "Feishu App",
            client_id: "cli_1",
            tenant_id: "ten_1",
            agent_id: null,
            enabled: true,
            has_client_secret: false,
            client_secret_hint: null,
            callback_url: "https://nexaflow.example/callback/feishu",
            login_url: "https://nexaflow.example/login?ws=ws-1",
            updated_at: "2026-09-01T00:00:00Z",
          },
        ])
      }
      if (method === "GET" && url.includes("/identities")) {
        return jsonResponse(identities)
      }
      if (method === "GET" && url.includes("/members")) {
        return jsonResponse(members)
      }
      if (method === "PUT" && url.includes("/connections/")) {
        if (failSave) {
          return jsonResponse({ detail: "save failed" }, 400)
        }
        lastSaveBody = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >
        return jsonResponse({
          id: "conn-saved",
          workspace_id: "ws-1",
          provider: url.endsWith("wecom") ? "wecom" : "feishu",
          name: String(lastSaveBody.name ?? ""),
          client_id: String(lastSaveBody.client_id ?? ""),
          tenant_id: String(lastSaveBody.tenant_id ?? ""),
          agent_id: (lastSaveBody.agent_id as string | null) ?? null,
          enabled: Boolean(lastSaveBody.enabled),
          has_client_secret: true,
          client_secret_hint: "****5678",
          callback_url: "https://nexaflow.example/callback/ok",
          login_url: "https://nexaflow.example/login?ws=ws-1",
          updated_at: "2026-09-01T00:00:00Z",
        })
      }
      if (method === "PUT" && url.includes("/identities/")) {
        if (failBind) {
          return jsonResponse({ detail: "bind failed" }, 400)
        }
        lastBindBody = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >
        const match = url.match(/\/identities\/([^/]+)\/binding/)
        const targetId = match?.[1] ?? ""
        const target = identities.find((item) => item.id === targetId)!
        const updated = {
          ...target,
          user_id: (lastBindBody.user_id as string | null) ?? null,
        }
        identities = identities.map((item) =>
          item.id === targetId ? updated : item
        )
        return jsonResponse(updated)
      }
      return jsonResponse([])
    })

    const snapshots: unknown[] = []
    renderPage(
      <EnterpriseIdentityPage onSnapshot={(snap) => snapshots.push(snap)} />
    )

    // Load error displays alert
    expect(await screen.findByRole("alert")).toBeTruthy()
    expect(notifications.some(([k]) => k === "error")).toBe(true)

    // Refresh succeeds
    failLoad = false
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(await screen.findByDisplayValue("Feishu App")).toBeTruthy()
    expect(screen.getByText("Alice Feishu")).toBeTruthy()
    expect(screen.getByText("dt_456")).toBeTruthy()
    expect(screen.getByText("WeCom User")).toBeTruthy()

    // Edit Feishu fields (name, clientId, secret, tenantId, enabled checkbox)
    fireEvent.change(screen.getByLabelText("显示名称"), {
      target: { value: "Feishu Updated" },
    })
    fireEvent.change(screen.getByLabelText("应用 ID"), {
      target: { value: "cli_new" },
    })
    fireEvent.change(screen.getByLabelText("应用密钥"), {
      target: { value: "sec_12345678" },
    })
    fireEvent.change(screen.getByLabelText("企业 ID"), {
      target: { value: "ten_new" },
    })
    fireEvent.click(screen.getByLabelText("启用企业登录"))

    // Save error
    const errBeforeSave = notifications.filter(([k]) => k === "error").length
    failSave = true
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBeforeSave
      )
    )

    // Switch to WeCom and edit agent_id, then save successfully
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择登录平台" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "企业微信",
      })
    )
    fireEvent.change(screen.getByLabelText("应用 Agent ID"), {
      target: { value: "1000099" },
    })
    fireEvent.change(screen.getByLabelText("企业 ID"), {
      target: { value: "ww_corp_1" },
    })
    fireEvent.change(screen.getByLabelText("应用密钥"), {
      target: { value: "wecom_secret" },
    })

    failSave = false
    fireEvent.click(screen.getByRole("button", { name: "保存" }))
    await waitFor(() =>
      expect(lastSaveBody).toMatchObject({
        tenant_id: "ww_corp_1",
        agent_id: "1000099",
        client_secret: "wecom_secret",
      })
    )
    expect(notifications).toContainEqual(["success", "企业登录配置已保存"])

    // Bind identity 1 to Alice (success)
    const bindButtons = screen.getAllByRole("button", {
      name: "绑定 NexaFlow 成员",
    })
    fireEvent.pointerDown(bindButtons[0]!)
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Alice (alice)")
    )
    await waitFor(() => expect(lastBindBody).toEqual({ user_id: "u-1" }))
    expect(notifications).toContainEqual(["success", "企业身份已绑定"])

    // Unbind identity 2 (success)
    fireEvent.pointerDown(bindButtons[1]!)
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("停用此身份")
    )
    await waitFor(() => expect(lastBindBody).toEqual({ user_id: null }))
    expect(notifications).toContainEqual(["success", "企业身份已解除绑定"])

    // Bind error
    const errBeforeBind = notifications.filter(([k]) => k === "error").length
    failBind = true
    fireEvent.pointerDown(bindButtons[2]!)
    fireEvent.click(
      within(await screen.findByRole("menu")).getByText("Alice (alice)")
    )
    await waitFor(() =>
      expect(notifications.filter(([k]) => k === "error").length).toBeGreaterThan(
        errBeforeBind
      )
    )
    expect(snapshots.length).toBeGreaterThan(0)
  })
})

describe("SmtpSettingsPage remaining edge branches", () => {
  test("validates invalid port and toggles clearPassword checkbox", async () => {
    withFetch((url) => {
      if (url.includes("smtp")) {
        return jsonResponse({
          host: "smtp.example.com",
          port: 587,
          username: "mailer",
          has_password: true,
          password_hint: "****word",
          security: "starttls",
          from_email: "noreply@example.com",
          from_name: "NexaFlow",
          site_url: "https://nexaflow.example",
          enabled: true,
          timeout_seconds: 15,
          updated_at: "2026-09-01T00:00:00Z",
        })
      }
      return jsonResponse({})
    })

    renderPage(<SmtpSettingsPage />)
    expect(await screen.findByDisplayValue("smtp.example.com")).toBeTruthy()

    // Toggle clearPassword checkbox on and off
    const clearCheckbox = screen.getByLabelText(
      "清除已保存的密码"
    ) as HTMLInputElement
    fireEvent.click(clearCheckbox)
    expect(clearCheckbox.checked).toBe(true)
    fireEvent.click(clearCheckbox)
    expect(clearCheckbox.checked).toBe(false)

    // Invalid port -> hits lines 155-156
    const portInput = screen.getByLabelText("端口") as HTMLInputElement
    fireEvent.change(portInput, { target: { value: "0" } })
    const form = portInput.closest("form")!
    form.reportValidity = () => true
    fireEvent.submit(form)
    expect(await screen.findByText("端口必须是 1 到 65535 之间的整数")).toBeTruthy()
  })
})
