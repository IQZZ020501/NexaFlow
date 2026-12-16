/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"
import { act } from "@testing-library/react"

import { SystemShell } from "@/components/system/system-shell"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  makeSession,
  mockNextLink,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  withFetch,
} from "./helpers/dom"

mockUseSession(makeSession())
mockNextLink()
mockNextNavigation()

afterEach(() => {
  cleanup()
  resetFetch()
})

const settings = [
  {
    section: "email",
    label: "SMTP 邮件",
    path: "/smtp",
    password: "SMTP 密码",
    response: (host: string) => ({
      host,
      port: 587,
      username: "mailer",
      security: "starttls",
      from_email: "mailer@example.com",
      from_name: "Mailer",
      enabled: true,
      timeout_seconds: 10,
      site_url: "https://example.com",
      configured: true,
      has_password: true,
    }),
  },
  {
    section: "identity",
    label: "企业登录",
    path: "/connections",
    password: "应用密钥",
    response: (name: string) => [
      {
        workspace_id: "ws-1",
        provider: "feishu",
        name,
        client_id: "app",
        tenant_id: "org",
        enabled: true,
        callback_url: "https://example.com/callback",
        login_url: "https://example.com/login",
      },
    ],
  },
  {
    section: "security-center",
    label: "安全中心",
    path: "/network-policy",
    password: null,
    response: (domain: string) => ({
      revision: 1,
      rules: [{ domain, action: "ask" }],
      execution_enabled: false,
      command_network: "offline",
      package_domains: { python: [], node: [] },
      deployment_egress: [],
      integration_domains: {},
    }),
  },
] as const

for (const { section, label, path, response, password } of settings) {
  test(`restores only confirmed settings and ignores a late response for ${label}`, async () => {
    const testWindow = window as typeof window & {
      happyDOM: { setURL: (url: string) => void }
    }
    testWindow.happyDOM.setURL(`https://nexaflow.example/system/${section}`)
    let pending: ((value: string, status?: number) => void) | undefined
    let first = true
    withFetch((url) => {
      if (!url.endsWith(path)) return jsonResponse([])
      if (first) {
        first = false
        return jsonResponse(response("saved.example.com"))
      }
      return new Promise<Response>((resolve) => {
        pending = (value, status) =>
          resolve(jsonResponse(response(value), status))
      })
    })

    renderPage(<SystemShell activeTab={section} />)
    const input = await screen.findByDisplayValue("saved.example.com")
    fireEvent.change(input, { target: { value: "draft.example.com" } })
    if (password) {
      fireEvent.change(screen.getByLabelText(password), {
        target: { value: "draft secret" },
      })
    }
    function returnToPanel() {
      fireEvent.click(screen.getByRole("tab", { name: "团队" }))
      expect(screen.queryByDisplayValue("draft.example.com")).toBeNull()
      fireEvent.click(screen.getByRole("link", { name: label }))
      expect(
        screen
          .getByDisplayValue("saved.example.com")
          .closest("[inert], [disabled]")
      ).toBeTruthy()
      if (password) {
        expect(
          (screen.getByLabelText(password) as HTMLInputElement).value
        ).toBe("")
      }
    }

    returnToPanel()
    const late = pending
    expect(late).toBeDefined()
    returnToPanel()
    await act(async () => pending?.("updated.example.com"))
    expect(
      screen
        .getByDisplayValue("updated.example.com")
        .closest("[inert], [disabled]")
    ).toBeNull()
    await act(async () => late?.("stale.example.com"))
    expect(screen.getByDisplayValue("updated.example.com")).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "团队" }))
    fireEvent.click(screen.getByRole("link", { name: label }))
    expect(screen.getByDisplayValue("updated.example.com")).toBeTruthy()
    await act(async () => pending?.("denied.example.com", 403))
    expect(screen.getByRole("alert")).toBeTruthy()
    expect(screen.queryByDisplayValue("updated.example.com")).toBeNull()
    expect(screen.queryByDisplayValue("denied.example.com")).toBeNull()
  })
}
