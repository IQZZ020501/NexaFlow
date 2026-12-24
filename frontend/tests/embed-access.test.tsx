/* @jsxImportSource react */
import { afterEach, beforeEach, expect, mock, test } from "bun:test"
import { NextRequest } from "next/server"
import type { EmbedSession } from "@/lib/api/embed-chat"
import { defaultInteractionConfig } from "@/lib/interaction-config"
import { authorizeEmbed } from "@/lib/embed-login"
import { proxy } from "@/proxy"
import {
  cleanup,
  jsonResponse,
  makeSession,
  mockNextNavigation,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"

const portal = "https://portal.example"
const service = "https://app.example"
const account = makeSession()
const replace = mock((href: string) => href)
mockNextNavigation({ replace })
mockUseSession(account)
const { EmbedLogin } = await import("@/components/apps/embed-login")
const login = <EmbedLogin applicationId="one" origin={portal} />
const session: EmbedSession = {
  token: "scoped",
  profile: {
    id: "one",
    name: "Assistant",
    description: "",
    interaction_config: defaultInteractionConfig(),
  },
  app_type: "agent",
}
const originalFetch = globalThis.fetch
const originalOpener = Object.getOwnPropertyDescriptor(window, "opener")
const originalOpen = window.open

beforeEach(() => {
  const testWindow = window as unknown as {
    happyDOM: { setURL: (url: string) => void }
  }
  testWindow.happyDOM.setURL(
    `${service}/embed-auth/one?origin=${encodeURIComponent(portal)}`
  )
  account.token = "test-token"
  replace.mockClear()
})

afterEach(() => {
  cleanup()
  globalThis.fetch = originalFetch
  window.open = originalOpen
  if (originalOpener) Object.defineProperty(window, "opener", originalOpener)
  else Reflect.deleteProperty(window, "opener")
})

test("only a matching policy grants the referrer's exact origin, without forwarding cookies", async () => {
  const path = `${service}/embed/one`
  const checks: string[] = []
  withFetch((url, init) => {
    checks.push(new URL(url).pathname + new URL(url).search)
    expect(init?.headers).toBeUndefined()
    expect(init?.cache).toBe("no-store")
    return jsonResponse({ enabled: true, allowed_origins: [portal] })
  })
  function frameRequest(referer = portal + "/private?q=1") {
    const request = new NextRequest(path)
    // happy-dom strips browser-managed headers during Request construction.
    request.headers.set("referer", referer)
    request.headers.set("cookie", "private=1")
    return request
  }
  const allowed = await proxy(frameRequest())
  expect(checks).toEqual([
    "/api/v1/embed/one/policy?origin=https%3A%2F%2Fportal.example",
  ])
  expect(allowed.headers.get("Content-Security-Policy")).toContain(
    `frame-ancestors ${portal};`
  )
  expect(allowed.headers.get("Cache-Control")).toContain("no-store")
  for (const ref of [
    "",
    "invalid",
    "https://elsewhere.example",
    portal + ":8888",
  ]) {
    const response = await proxy(frameRequest(ref))
    expect(response.headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'"
    )
  }
  for (const response of [
    jsonResponse({}, 404),
    jsonResponse({ enabled: false, allowed_origins: [portal] }),
  ]) {
    withFetch(() => response)
    const blocked = await proxy(frameRequest())
    expect(blocked.headers.get("Content-Security-Policy")).toContain(
      "frame-ancestors 'none'"
    )
  }
})

test("login popup only returns a frame session to the exact same-origin opener", async () => {
  const send = mock((data: unknown, origin: string) => ({ data, origin }))
  Object.defineProperty(window, "opener", {
    configurable: true,
    value: { location: { pathname: "/embed/one" }, postMessage: send },
  })
  withFetch((url, init) => {
    expect(url).toBe("/api/v1/embed/one/session")
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer test-token"
    )
    expect(JSON.parse(String(init?.body))).toEqual({ origin: portal })
    return jsonResponse(session)
  })
  renderPage(login)
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      { type: "nexaflow:embed-login", applicationId: "one", session },
      service
    )
  )
})

test("login preserves the popup destination and refuses the wrong opener", async () => {
  account.isAuthenticated = false
  Object.defineProperty(window, "opener", {
    configurable: true,
    value: { location: { pathname: "/embed/one" } },
  })
  renderPage(login)
  await waitFor(() =>
    expect(replace).toHaveBeenCalledWith(
      `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`
    )
  )
  cleanup()
  Object.defineProperty(window, "opener", {
    configurable: true,
    value: {
      get location() {
        throw new Error("cross-origin")
      },
    },
  })
  renderPage(login)
  await screen.findByText("无法登录，请允许弹出窗口后重试。")
  expect(replace).toHaveBeenCalledTimes(1)
})

test("only the opened popup can complete the frame's login", async () => {
  const close = mock(() => {})
  const popup = { closed: false, close } as unknown as Window
  window.open = mock(() => popup)
  const result = authorizeEmbed("one", portal)
  const post = (origin: string, source: Window, applicationId: string) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        origin,
        source,
        data: { type: "nexaflow:embed-login", applicationId, session },
      })
    )
  post(portal, popup, "one")
  post(service, window, "one")
  post(service, popup, "other")
  expect(close).not.toHaveBeenCalled()
  post(service, popup, "one")
  expect(await result).toEqual(session)
  expect(close).toHaveBeenCalledTimes(1)
  window.open = mock(() => null)
  await expect(authorizeEmbed("one", portal)).rejects.toThrow()
})
