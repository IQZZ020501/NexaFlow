import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const readSource = (path: string) =>
  readFileSync(join(import.meta.dir, path), "utf8")

describe("App Router scroll candidates", () => {
  test("uses thin scrollbars on the page and nested scroll containers", () => {
    const styles = readSource("../src/app/globals.css")
    expect(styles).toMatch(/\*\s*\{[^}]*scrollbar-width:\s*thin;/)
    expect(styles).toMatch(/scrollbar-color:[^;]+ transparent;/)
  })

  test("reserves the workspace scrollbar width only once when menus lock scrolling", () => {
    const styles = readSource("../src/app/globals.css")
    expect(styles).toMatch(
      /html:has\(\.theme-page-main\)\s*\{\s*scrollbar-gutter:\s*stable;/
    )
    expect(styles).toMatch(
      /html:has\(\.theme-page-main\) body\[data-scroll-locked\]\s*\{\s*margin-right:\s*0 !important;/
    )
  })

  test("renders normal route content before fixed progress indicators", () => {
    const providersSource = readSource("../src/contexts/app-providers.tsx")
    expect(providersSource.indexOf("{children}")).toBeLessThan(
      providersSource.indexOf("<TopProgress />")
    )

    const sessionGateSource = readSource("../src/components/app/session-gate.tsx")
    const loadingBranch = sessionGateSource.slice(
      sessionGateSource.indexOf("if (!isSessionRestored")
    )
    expect(loadingBranch.indexOf('<main className="min-h-svh')).toBeLessThan(
      loadingBranch.indexOf("<TopLoadingBar")
    )

    const agentsPageSource = readSource("../src/components/agents/agents-page.tsx")
    expect(
      agentsPageSource.indexOf('<div className="flex flex-col gap-4')
    ).toBeLessThan(agentsPageSource.indexOf("<TopLoadingBar"))
  })
})
