/* @jsxImportSource react */
import { afterEach, beforeEach, expect, test } from "bun:test"
import { act, fireEvent, within } from "@testing-library/react"
import { useState } from "react"

import { EnterpriseIdentityPage } from "@/components/system/enterprise-identity-page"
import {
  cleanup,
  jsonResponse,
  makeSession,
  mockUseSession,
  renderPage,
  resetFetch,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"

const workspaces = [
  {
    id: "ws-1",
    name: "Workspace A",
    description: "",
    status: "active" as const,
    is_default: false,
  },
  {
    id: "ws-2",
    name: "Workspace B",
    description: "",
    status: "active" as const,
    is_default: false,
  },
]
const notifications: Array<[string, string]> = []
const session = makeSession({
  workspaces,
  selectedWorkspaceId: "ws-1",
  notify: (kind: string, message: string) =>
    notifications.push([kind, message]),
})
const sessionState = session as typeof session & { selectedWorkspaceId: string }
mockUseSession(session)

function connection(workspaceId: string, name: string) {
  return {
    id: `connection-${workspaceId}`,
    workspace_id: workspaceId,
    provider: "feishu",
    name,
    client_id: `client-${workspaceId}`,
    tenant_id: `tenant-${workspaceId}`,
    agent_id: null,
    enabled: true,
    has_client_secret: true,
    client_secret_hint: "****cret",
    callback_url: `https://nexaflow.example/callback/${workspaceId}`,
    login_url: `https://nexaflow.example/login?workspace=${workspaceId}`,
    updated_at: "2026-09-06T00:00:00Z",
  }
}

function payloadFor(url: string, workspaceId: string, name: string) {
  if (url.includes("/connections")) {
    return jsonResponse([connection(workspaceId, name)])
  }
  return jsonResponse([])
}

function WorkspaceSwitchHarness() {
  const [, setRevision] = useState(0)
  return (
    <>
      <button
        type="button"
        onClick={() => {
          sessionState.selectedWorkspaceId = "ws-2"
          setRevision((current) => current + 1)
        }}
      >
        switch workspace
      </button>
      <EnterpriseIdentityPage />
    </>
  )
}

beforeEach(() => {
  sessionState.selectedWorkspaceId = "ws-1"
  notifications.length = 0
})

afterEach(() => {
  cleanup()
  resetFetch()
})

test("discards stale provider settings after switching workspaces", async () => {
  const resolveWorkspaceA: Array<() => void> = []
  withFetch((url) => {
    if (url.includes("ws-1")) {
      return new Promise<Response>((resolve) => {
        resolveWorkspaceA.push(() =>
          resolve(payloadFor(url, "ws-1", "Feishu A"))
        )
      })
    }
    if (url.includes("ws-2")) {
      return payloadFor(url, "ws-2", "Feishu B")
    }
    throw new Error(`Unexpected request: ${url}`)
  })

  renderPage(<WorkspaceSwitchHarness />)
  await waitFor(() => expect(resolveWorkspaceA).toHaveLength(1))

  await act(async () => {
    screen.getByRole("button", { name: "switch workspace" }).click()
  })
  await waitFor(() => expect(screen.getByDisplayValue("Feishu B")).toBeTruthy())

  await act(async () => {
    resolveWorkspaceA.forEach((resolve) => resolve())
    await Promise.resolve()
  })

  expect(screen.getByDisplayValue("Feishu B")).toBeTruthy()
  expect(screen.queryByDisplayValue("Feishu A")).toBeNull()
  expect(screen.getByLabelText("企业 ID")).toBeTruthy()
})

test("saves the configured Feishu tenant key", async () => {
  let savedBody: Record<string, unknown> | undefined
  withFetch((url, init) => {
    if (init?.method === "PUT") {
      savedBody = JSON.parse(String(init.body)) as Record<string, unknown>
      return jsonResponse(connection("ws-1", "Feishu A"))
    }
    return payloadFor(url, "ws-1", "Feishu A")
  })

  renderPage(<EnterpriseIdentityPage />)
  await waitFor(() => expect(screen.getByDisplayValue("Feishu A")).toBeTruthy())

  await act(async () => {
    screen.getAllByRole("button", { name: "保存" })[0]?.click()
  })
  await waitFor(() => expect(savedBody).toBeDefined())

  expect(savedBody).toHaveProperty("tenant_id", "tenant-ws-1")
})

test("shows one provider form and switches it from the dropdown", async () => {
  withFetch((url) => payloadFor(url, "ws-1", "Feishu A"))

  renderPage(<EnterpriseIdentityPage />)
  await waitFor(() => expect(screen.getByDisplayValue("Feishu A")).toBeTruthy())

  expect(screen.getAllByText("显示名称")).toHaveLength(1)
  expect(screen.getAllByRole("button", { name: "保存" })).toHaveLength(1)

  fireEvent.pointerDown(screen.getByRole("button", { name: "选择登录平台" }))
  fireEvent.click(
    within(await screen.findByRole("menu")).getByRole("menuitem", {
      name: "钉钉",
    })
  )

  expect(screen.getByDisplayValue("钉钉")).toBeTruthy()
  expect(screen.getByLabelText("企业 ID")).toBeTruthy()
  expect(screen.queryByDisplayValue("Feishu A")).toBeNull()
})

test("saves an OIDC issuer, shows its redirect URI and protects existing secrets", async () => {
  const issuer = "http://keycloak.internal:8080/realms/company"
  const callback =
    "https://app.example.org/api/v1/auth/enterprise/callback/oidc"
  const saved = {
    ...connection("ws-1", "Team SSO"),
    provider: "oidc",
    issuer_url: issuer,
    client_id: "web-client",
    callback_url: callback,
  }
  const bodies: unknown[] = []
  withFetch((url, init) => {
    if (init?.method === "PUT") {
      expect(url).toEndWith("/ws-1/connections/oidc")
      bodies.push(JSON.parse(String(init.body)))
      return jsonResponse(saved)
    }
    return jsonResponse(
      url.endsWith("/connections") && bodies.length ? [saved] : []
    )
  })
  renderPage(<EnterpriseIdentityPage />)
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: "选择登录平台" })
  )
  fireEvent.click(
    within(await screen.findByRole("menu")).getByRole("menuitem", {
      name: "通用 OIDC",
    })
  )
  expect(screen.getByText(/首次企业登录会创建独立的普通成员账号/)).toBeTruthy()
  expect(screen.queryByLabelText("企业 ID")).toBeNull()
  expect(screen.queryByText("获取应用凭证")).toBeNull()
  const save = () =>
    screen.getByRole("button", { name: "保存" }) as HTMLButtonElement
  const enter = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  expect(save().disabled).toBeTrue()
  enter("显示名称", "Team SSO")
  expect(screen.getByText(/支持内网域名和 IP/)).toBeTruthy()
  enter("Issuer URL", issuer)
  expect(screen.getByText(/HTTP 会明文传输/)).toBeTruthy()
  enter("Client ID", "web-client")
  enter("Client Secret", "test-secret")
  fireEvent.click(save())
  await screen.findByText(callback)
  expect(bodies).toEqual([
    {
      name: "Team SSO",
      issuer_url: issuer,
      client_id: "web-client",
      client_secret: "test-secret",
      enabled: true,
    },
  ])
  expect(
    (screen.getByLabelText("Client Secret") as HTMLInputElement).value
  ).toBe("")
  expect(save().disabled).toBeFalse()
  enter("Issuer URL", "https://id.example.org/realms/company")
  expect(screen.queryByText(/HTTP 会明文传输/)).toBeNull()
  expect(screen.getByText(/下次登录将创建新账号/)).toBeTruthy()
  expect(save().disabled).toBeTrue()
  enter("Client Secret", "rotated")
  expect(save().disabled).toBeFalse()
})

test("notifies after copying enterprise login addresses", async () => {
  const originalClipboard = navigator.clipboard
  const written: string[] = []
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (value: string) => void written.push(value),
    },
    configurable: true,
  })
  withFetch((url) => payloadFor(url, "ws-1", "Feishu A"))

  try {
    renderPage(<EnterpriseIdentityPage />)
    await waitFor(() =>
      expect(screen.getByLabelText("复制回调地址")).toBeTruthy()
    )
    expect(
      screen.getByText(
        "回调由系统自动处理。将此地址复制到开放平台的重定向 URL，扫码确认后会自动返回 NexaFlow。"
      )
    ).toBeTruthy()

    fireEvent.click(screen.getByLabelText("复制回调地址"))

    await waitFor(() =>
      expect(notifications).toContainEqual(["success", "已复制"])
    )
    expect(written).toEqual(["https://nexaflow.example/callback/ws-1"])

    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new Error("denied")
        },
      },
      configurable: true,
    })
    fireEvent.click(screen.getByLabelText("复制登录地址"))
    await waitFor(() =>
      expect(notifications).toContainEqual(["error", "复制失败"])
    )
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    })
  }
})

test("copies the WeCom callback domain with its port", async () => {
  const originalClipboard = navigator.clipboard
  const written: string[] = []
  Object.defineProperty(navigator, "clipboard", {
    value: {
      writeText: async (value: string) => void written.push(value),
    },
    configurable: true,
  })
  withFetch((url) =>
    jsonResponse(
      url.includes("/connections")
        ? [
            {
              ...connection("ws-1", "Company WeCom"),
              provider: "wecom",
              client_id: "ww-corp",
              tenant_id: "ww-corp",
              agent_id: "1000002",
              callback_url:
                "https://nexaflow.example:8443/api/v1/auth/enterprise/callback/wecom",
            },
          ]
        : []
    )
  )

  try {
    renderPage(<EnterpriseIdentityPage />)
    await screen.findByRole("button", { name: "选择登录平台" })
    fireEvent.pointerDown(screen.getByRole("button", { name: "选择登录平台" }))
    fireEvent.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", {
        name: "企业微信",
      })
    )
    await waitFor(() =>
      expect(screen.getByDisplayValue("Company WeCom")).toBeTruthy()
    )

    expect(screen.getByText("授权回调域")).toBeTruthy()
    expect(screen.getByText("nexaflow.example:8443")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("复制授权回调域"))
    await waitFor(() => expect(written).toEqual(["nexaflow.example:8443"]))
    expect(notifications).toContainEqual(["success", "已复制"])
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    })
  }
})
