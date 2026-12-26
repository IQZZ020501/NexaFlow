/* @jsxImportSource react */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"

import { LanguageProvider, useLanguage } from "@/contexts/language-provider"
import { SessionProvider, useSession } from "@/contexts/session-context"
import { ThemeProvider, useTheme } from "@/contexts/theme-provider"
import {
  cleanup,
  fireEvent,
  jsonResponse,
  render,
  resetFetch,
  screen,
  waitFor,
  withFetch,
} from "./helpers/dom"

const nav = { pathname: "/auth/complete" }
mock.module("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({
    push: () => undefined,
    replace: () => undefined,
    back: () => undefined,
    forward: () => undefined,
    prefetch: () => undefined,
    refresh: () => undefined,
  }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}))

beforeEach(() => {
  localStorage.clear()
  nav.pathname = "/auth/complete"
})

afterEach(() => {
  cleanup()
  resetFetch()
})

describe("ThemeProvider & LanguageProvider coverage", () => {
  test("ThemeProvider handles storage exceptions, syncThemeColorMeta, and storage events for all keys", () => {
    const meta = document.createElement("meta")
    meta.name = "theme-color"
    meta.content = "#000000"
    document.head.appendChild(meta)

    function Probe() {
      const theme = useTheme()
      return (
        <div>
          <span data-testid="state">
            {`${theme.palette}|${theme.font}|${theme.radius}|${theme.density}|${theme.sidebar}|${theme.layout}|${theme.contentWidth}`}
          </span>
          <button type="button" onClick={() => theme.setTheme("dark")}>
            dark
          </button>
        </div>
      )
    }

    const v1 = render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    )

    // Dispatch storage events for font, radius, density, sidebar, layout, contentWidth (valid + invalid)
    const keys = [
      ["nexaflow.theme.font", "inter"],
      ["nexaflow.theme.font", "invalid"],
      ["nexaflow.theme.radius", "lg"],
      ["nexaflow.theme.radius", "invalid"],
      ["nexaflow.theme.density", "compact"],
      ["nexaflow.theme.density", "invalid"],
      ["nexaflow.theme.sidebar", "tint"],
      ["nexaflow.theme.sidebar", "invalid"],
      ["nexaflow.theme.layout", "inset"],
      ["nexaflow.theme.layout", "invalid"],
      ["nexaflow.theme.content-width", "wide"],
      ["nexaflow.theme.content-width", "invalid"],
    ] as const
    for (const [key, newValue] of keys) {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue }))
    }

    // Trigger setTheme while localStorage throws -> exercises read/write catch paths
    const origLocalStorage = globalThis.localStorage
    const throwingStorage = {
      ...origLocalStorage,
      getItem: () => {
        throw new Error("blocked")
      },
      setItem: () => {
        throw new Error("quota")
      },
      removeItem: () => {
        throw new Error("blocked")
      },
      clear: () => undefined,
      key: () => null,
      length: 0,
    } as unknown as Storage
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: throwingStorage,
    })
    try {
      fireEvent.click(screen.getByRole("button", { name: "dark" }))
      v1.unmount()

      // Mount ThemeProvider & LanguageProvider while localStorage.getItem throws
      const v2 = render(
        <ThemeProvider>
          <LanguageProvider defaultLanguage="zh-Hans">
            <span>ok</span>
          </LanguageProvider>
        </ThemeProvider>
      )
      expect(screen.getByText("ok")).toBeTruthy()
      v2.unmount()
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        writable: true,
        value: origLocalStorage,
      })
      meta.remove()
    }
  })

  test("LanguageProvider switches language", async () => {
    function LangProbe() {
      const { language, setLanguage } = useLanguage()
      return (
        <button type="button" onClick={() => setLanguage("en")}>
          {language}
        </button>
      )
    }
    render(
      <LanguageProvider defaultLanguage="zh-Hans">
        <LangProbe />
      </LanguageProvider>
    )
    fireEvent.click(screen.getByRole("button"))
    await waitFor(() =>
      expect(screen.getByRole("button").textContent).toBe("en")
    )
  })
})

describe("SessionProvider coverage", () => {
  test("restores /auth/complete with workspace query, handles workspace switching/updates, and handles load errors", async () => {
    const happyDom = (
      window as unknown as { happyDOM?: { setURL: (url: string) => void } }
    ).happyDOM
    happyDom?.setURL("https://app.test/auth/complete?workspace=ws-2")

    const ws1 = {
      id: "ws-1",
      name: "WS 1",
      description: "",
      status: "active",
      is_default: false,
    }
    const ws2 = {
      id: "ws-2",
      name: "WS 2",
      description: "",
      status: "active",
      is_default: false,
    }
    const wsDisabled = {
      id: "ws-3",
      name: "WS 3",
      description: "",
      status: "disabled",
      is_default: false,
    }
    const user = {
      id: "u-1",
      username: "admin",
      email: "a@b.c",
      name: "Admin",
      is_global_admin: true,
      must_change_password: false,
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
      workspaces: [
        { id: "ws-1", name: "WS 1", is_default: false, role: "admin" },
        { id: "ws-2", name: "WS 2", is_default: false, role: "admin" },
        { id: "ws-3", name: "WS 3", is_default: false, role: "admin" },
      ],
      teams: [],
    }

    withFetch((url) => {
      if (url.includes("/auth/refresh")) {
        return jsonResponse({
          access_token: "restored-tok",
          must_change_password: false,
          expires_in: 3600,
        })
      }
      if (url.includes("/auth/me")) {
        return jsonResponse({
          user,
          memberships: [
            { workspace_id: "ws-1", role: "admin" },
            { workspace_id: "ws-2", role: "admin" },
            { workspace_id: "ws-3", role: "admin" },
          ],
        })
      }
      if (url.includes("/workspaces/ws-")) return jsonResponse([])
      if (url.includes("/workspaces")) return jsonResponse([ws1, ws2, wsDisabled])
      return jsonResponse([])
    })

    let ctx!: ReturnType<typeof useSession>
    function Probe() {
      ctx = useSession()
      return <div data-testid="ws">{ctx.selectedWorkspaceId ?? "none"}</div>
    }

    const v1 = render(
      <LanguageProvider defaultLanguage="zh-Hans">
        <SessionProvider>
          <Probe />
        </SessionProvider>
      </LanguageProvider>
    )

    await waitFor(() => expect(screen.getByTestId("ws").textContent).toBe("ws-2"))

    // selectWorkspace / switchWorkspace with disabled & missing workspace -> ignored
    ctx.selectWorkspace("ws-3")
    ctx.selectWorkspace("missing")
    ctx.switchWorkspace("ws-3")
    ctx.switchWorkspace("ws-2") // already selected

    // workspaceUpdated disabling active ws-2 -> falls back to active ws-1
    ctx.workspaceUpdated({ ...ws2, status: "disabled" })
    await waitFor(() => expect(screen.getByTestId("ws").textContent).toBe("ws-1"))

    // workspaceUpdated disabling ws-1 as well -> no active workspace left -> clears selected workspace
    ctx.workspaceUpdated({ ...ws1, status: "disabled" })
    await waitFor(() => expect(screen.getByTestId("ws").textContent).toBe("none"))
    v1.unmount()

    // Now test must_change_password=true with listWorkspaces returning 403 (line 464)
    nav.pathname = "/app/apps"
    happyDom?.setURL("https://app.test/app/apps")
    withFetch((url) => {
      if (url.includes("/auth/refresh")) {
        return jsonResponse({
          access_token: "tok-pwd",
          must_change_password: true,
          expires_in: 3600,
        })
      }
      if (url.includes("/auth/me")) {
        return jsonResponse({
          user: { ...user, must_change_password: true },
          memberships: [],
        })
      }
      if (url.includes("/workspaces")) return jsonResponse({ detail: "Forbidden" }, 403)
      return jsonResponse([])
    })

    const v2 = render(
      <LanguageProvider defaultLanguage="zh-Hans">
        <SessionProvider>
          <Probe />
        </SessionProvider>
      </LanguageProvider>
    )
    await waitFor(() => expect(ctx.mustChangePassword).toBe(true))
    v2.unmount()

    // Test loadSession 500 error (lines 505-506)
    withFetch((url) => {
      if (url.includes("/auth/refresh")) {
        return jsonResponse({
          access_token: "tok-err",
          must_change_password: false,
          expires_in: 3600,
        })
      }
      return jsonResponse({ detail: "DB down" }, 500)
    })
    const v3 = render(
      <LanguageProvider defaultLanguage="zh-Hans">
        <SessionProvider>
          <Probe />
        </SessionProvider>
      </LanguageProvider>
    )
    await waitFor(() => expect(ctx.sessionError).toBeTruthy())
    v3.unmount()
  })
})
