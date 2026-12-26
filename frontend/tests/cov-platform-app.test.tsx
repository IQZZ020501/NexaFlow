/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import * as React from "react"

import { useConfirmDialog } from "@/components/app/confirm-dialog"
import { DateTimeField } from "@/components/app/date-time-field"
import { MobileTabBar } from "@/components/app/mobile-tab-bar"
import { PageMetadata } from "@/components/app/page-metadata"
import {
  PrimaryNavigation,
  usePrimaryNavigation,
} from "@/components/app/primary-navigation"
import { SessionGate } from "@/components/app/session-gate"
import { TopBar } from "@/components/app/top-bar"
import { ThemeProvider } from "@/contexts/theme-provider"
import {
  cleanup,
  fireEvent,
  makeSession,
  mockUseSession,
  renderPage,
  screen,
  waitFor,
} from "./helpers/dom"

const session = makeSession()
const nav = {
  pathname: "/app/apps",
  replace: mock(() => undefined),
  push: mock(() => undefined),
}

mockUseSession(session)

mock.module("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({
    push: nav.push,
    replace: nav.replace,
    back: () => undefined,
    forward: () => undefined,
    prefetch: () => undefined,
    refresh: () => undefined,
  }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}))

mock.module("next/link", () => ({
  default: ({
    children,
    onNavigate,
    onClick,
    ...props
  }: Record<string, unknown> & {
    children?: React.ReactNode
    onNavigate?: () => void
    onClick?: (e: React.MouseEvent<HTMLAnchorElement>) => void
  }) => (
    <a
      href={(props.href as string) ?? "#"}
      {...props}
      onClick={(e) => {
        e.preventDefault()
        onNavigate?.()
        onClick?.(e)
      }}
    >
      {children}
    </a>
  ),
}))

mock.module("@/contexts/message-center-context", () => ({
  useMessageCenter: () => ({
    unreadCount: 0,
    isOpen: false,
    setOpen: () => undefined,
  }),
}))

beforeEach(() => {
  Object.assign(session, makeSession())
  nav.pathname = "/app/apps"
  nav.replace.mockClear()
  nav.push.mockClear()
})

afterEach(() => {
  cleanup()
})

describe("MobileTabBar & PrimaryNavigation coverage", () => {
  test("renders bottom tabs on phone viewport including analytics for admins and calls beginNavigation", () => {
    const origMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query.includes("639.98px"),
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia

    const origScrollY = Object.getOwnPropertyDescriptor(window, "scrollY")
    Object.defineProperty(window, "scrollY", { configurable: true, value: 240 })

    try {
      // Default context hook without PrimaryNavigation provider (covers line 7)
      function DefaultNavProbe() {
        const begin = usePrimaryNavigation()
        return (
          <button type="button" onClick={() => begin("/app/tools")}>
            probe
          </button>
        )
      }
      const p = renderPage(<DefaultNavProbe />)
      fireEvent.click(screen.getByRole("button", { name: "probe" }))
      p.unmount()

      const view = renderPage(
        <PrimaryNavigation>
          <MobileTabBar />
        </PrimaryNavigation>
      )
      const navEl = screen.getByRole("navigation", { name: "主导航" })
      expect(navEl).toBeTruthy()
      const appsLink = screen.getByRole("link", { name: "应用" })
      expect(appsLink.getAttribute("aria-current")).toBe("page")
      const analyticsLink = screen.getByRole("link", { name: "数据大屏" })
      expect(analyticsLink.getAttribute("href")).toBe("/system/analytics")

      // Clicking a different tab calls beginNavigation with scrollY > 0 -> replaceState
      fireEvent.click(analyticsLink)
      expect(window.history.state?.workspaceScroll?.top).toBe(240)

      // Dispatch popstate with null/0 scroll to exercise fallback branch
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }))

      // Non-admin user hides analytics tab
      session.me.user.is_global_admin = false
      session.me.user.workspaces = []
      session.me.memberships = [{ workspace_id: "ws-1", role: "member" }]
      view.unmount()
      renderPage(
        <PrimaryNavigation>
          <MobileTabBar />
        </PrimaryNavigation>
      )
      expect(screen.queryByRole("link", { name: "数据大屏" })).toBeNull()
    } finally {
      window.matchMedia = origMatchMedia
      if (origScrollY) Object.defineProperty(window, "scrollY", origScrollY)
    }
  })
})

describe("DateTimeField coverage", () => {
  test("handles invalid calendar dates, month navigation, time inputs with Enter/blur, Today, Clear, and Done", async () => {
    function Harness() {
      const [value, setValue] = React.useState("2026-02-31T10:00")
      return (
        <div>
          <span data-testid="val">{value}</span>
          <DateTimeField
            id="dt"
            label="开始时间"
            description="选择时间"
            value={value}
            onChange={setValue}
            clearable
          />
        </div>
      )
    }

    renderPage(<Harness />)
    // Open popover
    const trigger = screen.getByRole("button", { name: /开始时间/ })
    fireEvent.click(trigger)

    // Navigate prev & next month
    fireEvent.click(await screen.findByRole("button", { name: "上个月" }))
    fireEvent.click(screen.getByRole("button", { name: "下个月" }))

    // Click 今天
    fireEvent.click(screen.getByRole("button", { name: "今天" }))
    expect(screen.getByTestId("val").textContent).toMatch(/^\d{4}-\d{2}-\d{2}T/)

    // Edit hour and minute, press Enter and blur
    const hourInput = screen.getByLabelText("小时")
    const minInput = screen.getByLabelText("分钟")
    fireEvent.change(hourInput, { target: { value: "09" } })
    fireEvent.keyDown(hourInput, { key: "Enter" })
    fireEvent.change(minInput, { target: { value: "45" } })
    fireEvent.keyDown(minInput, { key: "Enter" })
    fireEvent.blur(minInput)
    expect(screen.getByTestId("val").textContent).toContain("T09:45")

    // Clear and Done
    fireEvent.click(screen.getByRole("button", { name: "清除" }))
    expect(screen.getByTestId("val").textContent).toBe("")
    fireEvent.click(screen.getByRole("button", { name: "完成" }))
  })
})

describe("SessionGate, PageMetadata, TopBar, ConfirmDialog coverage", () => {
  test("SessionGate handles loading, unauthenticated redirect, missing me error card, and mustChangePassword", async () => {
    // 1. Not restored -> loading bar
    Object.assign(session, makeSession({ isSessionRestored: false }))
    const v1 = renderPage(
      <SessionGate>
        <div>secret</div>
      </SessionGate>
    )
    expect(screen.getByRole("status").textContent).toBe("正在加载")
    expect(screen.queryByText("secret")).toBeNull()
    v1.unmount()

    // 2. Restored but unauthenticated -> redirects to /login and renders null
    Object.assign(
      session,
      makeSession({ token: "", isSessionRestored: true, me: null })
    )
    const v2 = renderPage(
      <SessionGate>
        <div>secret</div>
      </SessionGate>
    )
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/login"))
    expect(v2.container.innerHTML).toBe("")
    v2.unmount()

    // 3. Authenticated token but me is null -> error card with logout button
    const logout = mock(() => undefined)
    Object.assign(
      session,
      makeSession({
        me: null,
        sessionError: "Network down",
        logout,
      })
    )
    const v3 = renderPage(
      <SessionGate>
        <div>secret</div>
      </SessionGate>
    )
    expect(screen.getByText("无法加载账号")).toBeTruthy()
    expect(screen.getByText("Network down")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "重新登录" }))
    expect(logout).toHaveBeenCalled()
    v3.unmount()

    // 4. Authenticated + mustChangePassword -> renders children + ChangePasswordDialog
    Object.assign(session, makeSession({ mustChangePassword: true }))
    renderPage(
      <SessionGate>
        <div>protected-body</div>
      </SessionGate>
    )
    expect(screen.getByText("protected-body")).toBeTruthy()
    expect(screen.getByText("修改初始密码")).toBeTruthy()
  })

  test("PageMetadata renders titles and og:image on private vs public routes", () => {
    nav.pathname = "/app/apps"
    const v1 = renderPage(<PageMetadata />)
    expect(document.head.querySelector("title")?.textContent).toContain("NexaFlow")
    expect(document.head.querySelector('meta[property="og:image"]')).toBeTruthy()
    v1.unmount()

    nav.pathname = "/chat/public-app"
    const v2 = renderPage(<PageMetadata />)
    expect(document.head.querySelector('meta[property="og:image"]')).toBeNull()
    v2.unmount()

    nav.pathname = "/unknown-route"
    const v3 = renderPage(<PageMetadata />)
    expect(document.head.querySelector("title")?.textContent).toBe("NexaFlow")
    v3.unmount()
  })

  test("TopBar returns null when me is absent and ConfirmDialog handles Escape close", async () => {
    Object.assign(session, makeSession({ me: null }))
    const top = renderPage(
      <ThemeProvider>
        <TopBar />
      </ThemeProvider>
    )
    expect(top.container.innerHTML).toBe("")
    top.unmount()

    let resolved: boolean | undefined
    function ConfirmHarness() {
      const [confirm, dialog] = useConfirmDialog()
      return (
        <>
          <button
            type="button"
            onClick={() => {
              void confirm({ description: "Proceed?" }).then((v) => {
                resolved = v
              })
            }}
          >
            ask
          </button>
          {dialog}
        </>
      )
    }
    renderPage(<ConfirmHarness />)
    fireEvent.click(screen.getByRole("button", { name: "ask" }))
    const dlg = await screen.findByRole("dialog")
    fireEvent.keyDown(dlg, { key: "Escape" })
    await waitFor(() => expect(resolved).toBe(false))
  })
})
