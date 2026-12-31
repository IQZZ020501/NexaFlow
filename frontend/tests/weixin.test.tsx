/* @jsxImportSource react */
import { afterEach, expect, test } from "bun:test"

import { IntegrationsCatalog } from "@/components/tools/integrations-page"
import { WeixinDialog } from "@/components/tools/weixin-dialog"
import {
  cleanup,
  fireEvent,
  jsonResponse,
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

mockUseSession()
mockNextNavigation()
mockNextImage()
mockNextLink()
afterEach(cleanup)

const base = "/api/v1/workspaces/ws-1/integrations"
const settings = {
  agents: [
    { id: "one", name: "Notes" },
    { id: "two", name: "Files" },
  ],
  agent_id: null,
  status: "disconnected",
  last_error: null,
}

function dialog(targetAgentId?: string, onClose = () => {}) {
  return renderPage(
    <WeixinDialog
      token="test"
      workspaceId="ws-1"
      targetAgentId={targetAgentId}
      onClose={onClose}
    />
  )
}

test("an unavailable chat target never falls back to another Agent", async () => {
  const calls: string[] = []
  withFetch((url) => {
    calls.push(url)
    return jsonResponse(settings)
  })
  dialog("unpublished")
  await screen.findByText("此 Agent 未发布或不可访问。")
  expect(calls).toEqual([base + "/weixin"])
  expect(screen.queryByText("获取微信二维码")).toBeNull()
  expect(screen.queryByText("断开连接")).toBeNull()
})

test("retrying settings keeps the binding visible if disconnect fails", async () => {
  let loaded = false
  withFetch((_url, init) => {
    if (!loaded || init?.method === "DELETE") {
      loaded = true
      return jsonResponse({ detail: "Weixin service unavailable." }, 503)
    }
    return jsonResponse({
      ...settings,
      agent_id: "one",
      status: "connected",
      last_error: "delivery",
    })
  })
  dialog()
  fireEvent.click(await screen.findByRole("button", { name: "重试" }))
  await screen.findByText("上次回复可能未送达，请在网页查看对话。")
  fireEvent.click(screen.getByText("断开连接"))
  const confirm = await screen.findByRole("dialog", { name: "断开微信连接？" })
  fireEvent.click(within(confirm).getByText("断开连接"))
  await screen.findByText("微信服务暂时不可用，请检查网络后重试。")
  expect(screen.getByText(/已连接到 Notes/)).toBeTruthy()
  expect(screen.getByText("断开连接").hasAttribute("disabled")).toBe(false)
  expect(screen.queryByText("获取微信二维码")).toBeNull()
})

test("a paused binding stays connected without starting a new QR login", async () => {
  const calls: string[] = []
  withFetch((url) => {
    calls.push(url)
    return jsonResponse({
      ...settings,
      status: "connected",
      agent_id: "one",
      last_error: "paused",
    })
  })
  dialog("one")
  await screen.findByText(/微信对话已暂停/)
  expect(screen.getByText(/恢复访问后会自动继续/)).toBeTruthy()
  expect(screen.getByRole("button", { name: "断开连接" })).toBeTruthy()
  expect(screen.queryByText("获取微信二维码")).toBeNull()
  expect(calls).toEqual([base + "/weixin"])
})

test("a channel with a missing publication can still be disconnected", async () => {
  withFetch(() =>
    jsonResponse({
      ...settings,
      status: "connected",
      agent_id: "unpublished",
      last_error: "network",
    })
  )
  dialog()
  await screen.findByText(/微信对话已暂停/)
  expect(screen.getByText("微信连接暂时中断，系统将自动重试。")).toBeTruthy()
  expect(screen.getByRole("button", { name: "断开连接" })).toBeTruthy()
})

test("a polling error cancels the old QR before another attempt", async () => {
  const cancelled: unknown[] = []
  let attempt = 0
  withFetch((url, init) => {
    if (url.endsWith("/qr"))
      return jsonResponse({ state: String(++attempt), content: "qr" })
    if (url.endsWith("/poll"))
      return attempt === 1
        ? jsonResponse({ detail: "Weixin service unavailable." }, 503)
        : jsonResponse({ status: "connected" })
    if (url.endsWith("/cancel")) {
      cancelled.push(JSON.parse(String(init?.body)))
      return new Response(null, { status: 204 })
    }
    return jsonResponse(settings)
  })
  dialog()
  fireEvent.click(await screen.findByText("获取微信二维码"))
  await screen.findByRole("alert")
  expect(screen.queryByAltText("微信绑定二维码")).toBeNull()
  expect(cancelled).toEqual([{ state: "1" }])
  fireEvent.click(screen.getByText("获取微信二维码"))
  await screen.findByText(/已连接到 Notes/)
  expect(attempt).toBe(2)
})

test("already connected to this Agent does not request a QR, even after disconnect", async () => {
  const calls: string[] = []
  let closed = false
  withFetch((url, init) => {
    calls.push((init?.method ?? "GET") + " " + url)
    if (init?.method === "DELETE") return new Response(null, { status: 204 })
    return jsonResponse({ ...settings, status: "connected", agent_id: "two" })
  })
  dialog("two", () => {
    closed = true
  })
  await screen.findByText(/已连接到 Files/)
  fireEvent.click(screen.getByText("断开连接"))
  const confirm = await screen.findByRole("dialog", { name: "断开微信连接？" })
  fireEvent.click(within(confirm).getByText("断开连接"))
  await waitFor(() => expect(closed).toBe(true))
  expect(calls).toEqual([
    "GET " + base + "/weixin",
    "DELETE " + base + "/weixin",
  ])
})

test("a previous binding stays active until confirmed, then only the current chat gets a QR", async () => {
  let connected = true
  const requests: string[] = []
  withFetch((url, init) => {
    if (init?.method === "DELETE") {
      connected = false
      return new Response(null, { status: 204 })
    }
    if (url.endsWith("/qr")) {
      requests.push(JSON.parse(String(init?.body)).agent_id)
      return jsonResponse({ state: "new", content: "qr" })
    }
    if (url.endsWith("/poll")) return jsonResponse({ status: "connected" })
    return jsonResponse(
      connected
        ? { ...settings, status: "connected", agent_id: "one" }
        : settings
    )
  })
  dialog("two")
  await screen.findByText(/微信已连接到「Notes」/)
  fireEvent.click(screen.getByText("断开连接"))
  const confirm = await screen.findByRole("dialog", { name: "断开微信连接？" })
  fireEvent.click(within(confirm).getByText("取消"))
  expect(connected).toBe(true)
  expect(requests).toEqual([])
  fireEvent.click(screen.getByText("断开连接"))
  const retry = await screen.findByRole("dialog", { name: "断开微信连接？" })
  fireEvent.click(within(retry).getByText("断开连接"))
  await screen.findByText(/已连接到 Files/)
  expect(connected).toBe(false)
  expect(requests).toEqual(["two"])
})

test("Weixin shows progress while loading, fetching the QR code and waiting for confirmation", async () => {
  const config = Promise.withResolvers<Response>()
  const qr = Promise.withResolvers<Response>()
  const poll = Promise.withResolvers<Response>()
  withFetch((url) => {
    if (url.endsWith("/qr")) return qr.promise
    if (url.endsWith("/poll")) return poll.promise
    if (url.endsWith("/cancel")) return new Response(null, { status: 204 })
    return config.promise
  })
  dialog()
  expect(screen.getByRole("status").querySelector(".animate-spin")).toBeTruthy()
  config.resolve(jsonResponse(settings))
  fireEvent.click(await screen.findByText("获取微信二维码"))
  expect(screen.getByRole("status").textContent).toContain(
    "正在获取微信二维码…"
  )
  expect(screen.queryByAltText("微信绑定二维码")).toBeNull()
  expect(screen.getByRole("button", { name: "取消" })).toBeTruthy()
  qr.resolve(jsonResponse({ state: "private-state", content: "qr" }))
  const code = await screen.findByAltText("微信绑定二维码")
  expect(screen.getByRole("status").textContent).toContain("请用本人微信扫码")
  expect(code.className).not.toContain("animate-")
  poll.resolve(jsonResponse({ status: "scanned" }))
  await screen.findByText("已扫码，请在微信中确认。")
  expect(screen.getByAltText("微信绑定二维码")).toBe(code)
  expect(screen.getByRole("status").querySelector("svg")).toBeTruthy()
})

test("the Weixin card reflects the saved connection and a confirmed disconnect", async () => {
  let connected = true
  withFetch((url, init) => {
    if (url === base) return jsonResponse([])
    if (init?.method === "DELETE") {
      connected = false
      return new Response(null, { status: 204 })
    }
    return jsonResponse(
      connected
        ? { ...settings, status: "connected", agent_id: "one" }
        : settings
    )
  })
  renderPage(<IntegrationsCatalog token="test" workspaceId="ws-1" />)
  const card = within(await screen.findByRole("article", { name: "微信" }))
  await card.findByText("已接入")
  fireEvent.click(card.getByRole("button", { name: "微信对话" }))
  fireEvent.click(await screen.findByText("断开连接"))
  const confirm = await screen.findByRole("dialog", { name: "断开微信连接？" })
  expect(card.getByText("已接入")).toBeTruthy()
  fireEvent.click(within(confirm).getByText("断开连接"))
  await card.findByText("对话渠道")
  expect(card.queryByText("已接入")).toBeNull()
})

test("the Weixin card shows a new binding only after confirmation", async () => {
  const poll = Promise.withResolvers<Response>()
  withFetch((url) => {
    if (url === base) return jsonResponse([])
    if (url.endsWith("/qr")) return jsonResponse({ state: "s", content: "qr" })
    if (url.endsWith("/poll")) return poll.promise
    return jsonResponse({ ...settings, status: "reauthorization_required" })
  })
  renderPage(<IntegrationsCatalog token="test" workspaceId="ws-1" />)
  const card = within(await screen.findByRole("article", { name: "微信" }))
  fireEvent.click(card.getByRole("button", { name: "微信对话" }))
  await screen.findByText("微信授权已失效，请重新扫码。")
  expect(screen.getByText(/自动跟随最新发布版本/)).toBeTruthy()
  expect(
    await screen.findByText(/默认开启「完全访问」，已授权的工具会自动运行/)
  ).toBeTruthy()
  fireEvent.click(await screen.findByText("获取微信二维码"))
  await screen.findByAltText("微信绑定二维码")
  expect(card.getByText("对话渠道")).toBeTruthy()
  poll.resolve(jsonResponse({ status: "connected" }))
  await screen.findByText(/已连接到 Notes/)
  expect(card.getByText("已接入")).toBeTruthy()
})

test("Weixin is a searchable channel and only starts a QR login on request", async () => {
  const calls: string[] = []
  let pending: AbortSignal | null | undefined
  withFetch((url, init) => {
    calls.push(url)
    if (url === base) return jsonResponse([])
    if (url.endsWith("/qr")) {
      expect(JSON.parse(String(init?.body))).toEqual({ agent_id: "two" })
      return jsonResponse({ state: "private-state", content: "demo-code" })
    }
    if (url.endsWith("/poll")) {
      pending = init?.signal
      return new Promise<Response>(() => {})
    }
    if (url.endsWith("/cancel")) {
      expect(JSON.parse(String(init?.body))).toEqual({ state: "private-state" })
      return new Response(null, { status: 204 })
    }
    return jsonResponse(settings)
  })
  renderPage(<IntegrationsCatalog token="test" workspaceId="ws-1" />)
  await screen.findByRole("article", { name: "微信" })
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "iLink" },
  })
  expect(screen.getAllByRole("article")).toHaveLength(1)
  expect(calls).toEqual([base, base + "/weixin"])
  fireEvent.click(screen.getByRole("button", { name: "微信对话" }))
  const select = await screen.findByRole("button", {
    name: "绑定已发布的 Agent",
  })
  fireEvent.pointerDown(select)
  fireEvent.click(await screen.findByRole("menuitem", { name: "Files" }))
  expect(calls).toEqual([base, base + "/weixin", base + "/weixin"])
  fireEvent.click(screen.getByRole("button", { name: "获取微信二维码" }))
  const qr = await screen.findByAltText("微信绑定二维码")
  expect(qr.getAttribute("src")).toStartWith("data:image/svg+xml,")
  expect(qr.getAttribute("src")).not.toContain("demo-code")
  expect(document.body.textContent).not.toContain("private-state")
  fireEvent.click(screen.getByRole("button", { name: "取消" }))
  await waitFor(() => expect(calls.at(-1)).toBe(base + "/weixin/cancel"))
  expect(pending?.aborted).toBe(true)
})

test("PIN confirmation, success and owner-confirmed disconnection", async () => {
  const verifying = Promise.withResolvers<Response>()
  const disconnecting = Promise.withResolvers<Response>()
  let deleted = false
  let pin = ""
  withFetch((url, init) => {
    if (init?.method === "DELETE") {
      deleted = true
      return disconnecting.promise
    }
    if (url.endsWith("/qr")) return jsonResponse({ state: "s", content: "qr" })
    if (url.endsWith("/poll")) {
      pin = JSON.parse(String(init?.body)).pin ?? ""
      return pin === "0123"
        ? verifying.promise
        : jsonResponse({ status: "pin" })
    }
    return jsonResponse(settings)
  })
  dialog()
  fireEvent.click(await screen.findByText("获取微信二维码"))
  const input = (await screen.findByLabelText(
    "输入微信显示的验证码"
  )) as HTMLInputElement
  expect(input.type).toBe("password")
  fireEvent.change(input, { target: { value: "1111" } })
  fireEvent.submit(input.form!)
  await screen.findByText("验证码不正确，请核对手机上的数字。")
  expect(input.value).toBe("")
  fireEvent.change(input, { target: { value: "0123" } })
  fireEvent.submit(input.form!)
  const submit = screen.getByRole("button", { name: "正在验证…" })
  expect(submit.getAttribute("aria-busy")).toBe("true")
  expect(input.disabled).toBe(true)
  verifying.resolve(jsonResponse({ status: "connected" }))
  await screen.findByText(/已连接到 Notes/)
  expect(pin).toBe("0123")
  fireEvent.click(screen.getByText("断开连接"))
  const confirm = await screen.findByRole("dialog", { name: "断开微信连接？" })
  expect(deleted).toBe(false)
  fireEvent.click(within(confirm).getByText("断开连接"))
  const button = await screen.findByRole("button", { name: "正在断开…" })
  expect(button.hasAttribute("disabled")).toBe(true)
  disconnecting.resolve(new Response(null, { status: 204 }))
  await screen.findByText("获取微信二维码")
  expect(deleted).toBe(true)
})

test("QR expiry, blocked network and missing publications provide recovery", async () => {
  let login = 0
  withFetch((url) => {
    if (url.endsWith("/qr")) {
      return ++login === 1
        ? jsonResponse({ state: "s", content: "qr" })
        : jsonResponse({ detail: "Weixin connection blocked." }, 403)
    }
    if (url.endsWith("/poll")) return jsonResponse({ status: "expired" })
    return jsonResponse(settings)
  })
  const view = dialog()
  fireEvent.click(await screen.findByText("获取微信二维码"))
  await screen.findByText("二维码已失效，请重新获取。")
  fireEvent.click(screen.getByText("获取微信二维码"))
  await screen.findByText("网络策略禁止连接微信，请联系管理员。")
  view.unmount()
  withFetch(() => jsonResponse({ ...settings, agents: [] }))
  dialog()
  await screen.findByText("暂无可绑定的 Agent，请先发布一个 Agent。")
  expect(screen.queryByText("获取微信二维码")).toBeNull()
})
