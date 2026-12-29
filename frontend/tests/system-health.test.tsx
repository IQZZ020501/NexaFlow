/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { act } from "@testing-library/react"

import { SystemGovernancePage } from "@/components/system/system-governance-page"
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
  setFetch,
  waitFor,
  withFetch,
  within,
} from "./helpers/dom"

const notifications: Array<[string, string]> = []
const session = makeSession({
  notify: (kind: string, message: string) => notifications.push([kind, message]),
})
mockUseSession(session)
mockNextNavigation({ pathname: "/system/operations" })
mockNextLink()

const originalSetInterval = window.setInterval
const originalClearInterval = window.clearInterval
let intervalHandler: (() => void) | null = null
let intervalDelay = 0

const health = {
  status: "degraded",
  components: {
    database: { status: "ok", detail: null },
    redis: { status: "error", detail: "timeout" },
    qdrant: { status: "not_configured", detail: null },
    storage: { status: "error", detail: "unavailable" },
    worker: { status: "ok", detail: null },
  },
  pending_tasks: 2,
  failed_logs_24h: 3,
  checked_at: "2026-08-20T12:00:00Z",
}

function healthCard(label: string) {
  const card = screen.getByText(label).parentElement
  if (!card) throw new Error(`Missing health card: ${label}`)
  return within(card)
}

function logPage(message: string) {
  const response = jsonResponse([
    {
      id: message,
      level: "info",
      event: "request.completed",
      message,
      created_at: health.checked_at,
    },
  ])
  response.headers.set("X-Total-Count", "21")
  return response
}

beforeEach(() => {
  notifications.length = 0
  const testWindow = window as typeof window & {
    happyDOM: { setURL: (url: string) => void }
  }
  testWindow.happyDOM.setURL("https://nexaflow.example/system/operations")
  intervalHandler = null
  intervalDelay = 0
  window.setInterval = ((handler: TimerHandler, delay?: number) => {
    if (typeof handler === "function" && delay === 30_000) {
      intervalHandler = () => handler()
      intervalDelay = delay
      return -30_000
    }
    return Reflect.apply(originalSetInterval, window, [handler, delay])
  }) as typeof window.setInterval
  window.clearInterval = ((id?: number) => {
    if (id === -30_000) intervalHandler = null
    else Reflect.apply(originalClearInterval, window, [id])
  }) as typeof window.clearInterval
})

afterEach(() => {
  cleanup()
  resetFetch()
  window.setInterval = originalSetInterval
  window.clearInterval = originalClearInterval
})

describe("system health", () => {
  test("renders live component states and refreshes health every 30 seconds", async () => {
    let healthRequests = 0
    withFetch((url) => {
      if (url === "/api/v1/admin/governance/health") {
        healthRequests += 1
        return jsonResponse(health)
      }
      if (url.startsWith("/api/v1/admin/system-logs")) return jsonResponse([])
      throw new Error(`Unexpected request: ${url}`)
    })

    renderPage(<SystemGovernancePage section="operations" />)

    await waitFor(() => expect(healthCard("Redis").getByText("异常")).toBeTruthy())
    expect(healthCard("数据库").getByText("正常")).toBeTruthy()
    expect(healthCard("向量数据库").getByText("未配置")).toBeTruthy()
    expect(healthCard("文件存储").getByText("服务不可用")).toBeTruthy()
    expect(healthCard("后台 Worker").getByText("正常")).toBeTruthy()
    expect(screen.queryByText("图谱任务")).toBeNull()
    expect(healthCard("Redis").getByText("检查超时")).toBeTruthy()
    expect(screen.getByText(/最后检查：/)).toBeTruthy()
    expect(screen.getByText(/每 30 秒自动刷新/)).toBeTruthy()
    expect(screen.getByText("资源授权")).toBeTruthy()
    expect(intervalDelay).toBe(30_000)

    await act(async () => {
      intervalHandler?.()
      await Promise.resolve()
    })
    await waitFor(() => expect(healthRequests).toBe(2))

    setFetch(() => jsonResponse([]))
    fireEvent.click(screen.getByText("资源授权"))
    fireEvent.click(screen.getByRole("link", { name: "工具" }))
    expect(window.location.pathname).toBe("/system/permissions")
    expect(window.location.search).toBe("?type=tools")
    expect(intervalHandler).toBeNull()
  })

  test("keeps the desktop navigation constrained while only the content scrolls", async () => {
    withFetch((url) => {
      if (url === "/api/v1/admin/governance/health") {
        return jsonResponse(health)
      }
      if (url.startsWith("/api/v1/admin/system-logs")) {
        return jsonResponse([])
      }
      throw new Error(`Unexpected request: ${url}`)
    })

    renderPage(<SystemGovernancePage section="operations" />)

    await waitFor(() =>
      expect(healthCard("数据库").getByText("正常")).toBeTruthy()
    )
    const navigation = screen.getByRole("tablist", { name: "系统管理" })
    expect(
      within(navigation).getByRole("tab", { name: "记忆" }).getAttribute("href")
    ).toBe("/system/memories")
    const scrollContainer = navigation.parentElement
    const sidebar = scrollContainer?.parentElement
    const layout = sidebar?.parentElement
    const content = document.getElementById("system-panel-operations")
    if (!scrollContainer || !sidebar || !layout || !content) {
      throw new Error("Missing constrained system layout")
    }

    expect(sidebar.tagName).toBe("ASIDE")
    expect(layout.contains(content)).toBe(true)
    expect(layout.classList.contains("lg:h-[calc(100svh-9.25rem)]")).toBe(
      true
    )
    expect(layout.classList.contains("lg:min-h-0")).toBe(true)
    expect(sidebar.classList.contains("lg:sticky")).toBe(true)
    expect(sidebar.classList.contains("lg:h-full")).toBe(true)
    expect(scrollContainer.classList.contains("lg:h-full")).toBe(true)
    expect(content.classList.contains("lg:h-full")).toBe(true)
    expect(content.classList.contains("lg:min-h-0")).toBe(true)
    expect(content.classList.contains("lg:overflow-y-auto")).toBe(true)
    expect(content.classList.contains("lg:overscroll-contain")).toBe(true)
  })

  test("keeps confirmed health, filters and the current log page on return", async () => {
    const refresh = Promise.withResolvers<Response>()
    const refreshHealth = Promise.withResolvers<Response>()
    const requests: string[] = []
    withFetch((url) => {
      if (url.endsWith("/health")) return jsonResponse(health)
      if (url.includes("offset=20")) return logPage("second page")
      return logPage(
        url.includes("search=filtered") ? "filtered" : "first page"
      )
    })
    renderPage(<SystemGovernancePage section="operations" />)
    await screen.findByText("first page")
    fireEvent.change(screen.getByPlaceholderText("搜索日志"), {
      target: { value: "filtered" },
    })
    await screen.findByText("filtered")
    fireEvent.click(screen.getByRole("button", { name: "下一页" }))
    await screen.findByText("second page")
    fireEvent.click(screen.getByRole("tab", { name: "团队" }))
    expect(screen.queryByText("second page")).toBeNull()

    setFetch((url) => {
      if (url.endsWith("/health")) return refreshHealth.promise
      requests.push(url)
      return refresh.promise
    })
    fireEvent.click(screen.getByRole("link", { name: "系统运行" }))
    expect(healthCard("Redis").getByText("检查超时")).toBeTruthy()
    expect(screen.getByDisplayValue("filtered")).toBeTruthy()
    expect(screen.getByText("second page")).toBeTruthy()
    expect(
      screen.getByRole("button", { name: "2" }).getAttribute("aria-current")
    ).toBe("page")
    expect(requests).toHaveLength(1)
    expect(requests[0]).toContain("offset=20")
    expect(requests[0]).toContain("search=filtered")
    await act(async () => {
      refresh.resolve(logPage("updated"))
    })
    expect(screen.getByText("updated")).toBeTruthy()
    await act(async () => {
      refreshHealth.resolve(jsonResponse(health))
    })
  })

  test("does not mistake failed log requests for an empty page", async () => {
    withFetch((url) => url.endsWith("/health") ? jsonResponse(health) : jsonResponse({}, 503))
    renderPage(<SystemGovernancePage section="operations" />)
    await screen.findByRole("alert")
    expect(screen.queryByText("暂无运行日志")).toBeNull()
    withFetch((url) => url.endsWith("/health") ? jsonResponse(health) : logPage("recovered"))
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(await screen.findByText("recovered")).toBeTruthy()
    withFetch((url) => url.endsWith("/health") ? jsonResponse(health) : jsonResponse({}, 503))
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await screen.findByRole("alert")
    expect(screen.getByText("recovered")).toBeTruthy()
  })

  test("keeps confirmed empty logs and ignores late responses after leaving", async () => {
    const stale = Promise.withResolvers<Response>()
    const fresh = Promise.withResolvers<Response>()
    let requests = 0
    withFetch((url) => {
      if (url.endsWith("/health")) return jsonResponse(health)
      requests += 1
      if (requests === 1) return jsonResponse([])
      return requests === 2 ? stale.promise : fresh.promise
    })
    renderPage(<SystemGovernancePage section="operations" />)
    await screen.findByText("暂无运行日志")
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    expect(screen.getByText("暂无运行日志")).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "团队" }))
    fireEvent.click(screen.getByRole("link", { name: "系统运行" }))
    expect(requests).toBe(3)
    expect(screen.getByText("暂无运行日志")).toBeTruthy()
    await act(async () => {
      fresh.resolve(logPage("latest"))
      stale.resolve(jsonResponse({ detail: "obsolete" }, 503))
    })
    expect(screen.getByText("latest")).toBeTruthy()
    expect(notifications).toEqual([])
  })

  test("clears stale health when a refresh cannot reach the endpoint", async () => {
    withFetch((url) => {
      if (url === "/api/v1/admin/governance/health") return jsonResponse(health)
      if (url.startsWith("/api/v1/admin/system-logs")) return jsonResponse([])
      throw new Error(`Unexpected request: ${url}`)
    })
    renderPage(<SystemGovernancePage section="operations" />)
    await waitFor(() => expect(healthCard("数据库").getByText("正常")).toBeTruthy())

    setFetch((url) => {
      if (url === "/api/v1/admin/governance/health") {
        return jsonResponse({ detail: "unavailable" }, 503)
      }
      if (url.startsWith("/api/v1/admin/system-logs")) return jsonResponse([])
      throw new Error(`Unexpected request: ${url}`)
    })
    fireEvent.click(screen.getByRole("button", { name: "刷新" }))

    await waitFor(() => expect(healthCard("数据库").getByText("未知")).toBeTruthy())
    for (const label of ["Redis", "向量数据库", "文件存储", "后台 Worker"]) {
      expect(healthCard(label).getByText("未知")).toBeTruthy()
    }
    expect(notifications.length).toBe(1)
  })

  test("ignores an older health result after a newer refresh fails", async () => {
    let healthRequests = 0
    let resolveOlderHealth: ((response: Response) => void) | null = null
    withFetch((url) => {
      if (url === "/api/v1/admin/governance/health") {
        healthRequests += 1
        if (healthRequests === 1) return jsonResponse(health)
        if (healthRequests === 2) {
          return new Promise<Response>((resolve) => {
            resolveOlderHealth = resolve
          })
        }
        return jsonResponse({ detail: "unavailable" }, 503)
      }
      if (url.startsWith("/api/v1/admin/system-logs")) return jsonResponse([])
      throw new Error(`Unexpected request: ${url}`)
    })

    renderPage(<SystemGovernancePage section="operations" />)
    await waitFor(() => expect(healthCard("数据库").getByText("正常")).toBeTruthy())

    await act(async () => {
      intervalHandler?.()
      await Promise.resolve()
    })
    await waitFor(() => expect(healthRequests).toBe(2))

    fireEvent.click(screen.getByRole("button", { name: "刷新" }))
    await waitFor(() => expect(healthRequests).toBe(3))
    await waitFor(() => expect(healthCard("数据库").getByText("未知")).toBeTruthy())
    expect(notifications).toContainEqual(["error", "服务暂时不可用，请稍后重试"])

    await act(async () => {
      resolveOlderHealth?.(jsonResponse(health))
      await Promise.resolve()
    })
    await waitFor(() => expect(healthCard("数据库").getByText("未知")).toBeTruthy())
  })
})
